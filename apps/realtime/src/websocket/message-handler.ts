import {
  CloseCode,
  ErrorCode,
  type ClientEvent,
  type ClientEventOf,
  createServerEvent,
  parseClientEvent,
} from "@scrum-poker/contracts";
import type { ParticipantService } from "../participants/participant-service";
import type { RoomService } from "../rooms/room-service";
import type { PasswordAttemptGuard } from "../security/password-attempts";
import { verifyPassword } from "../security/password";
import { generateReconnectToken, hashReconnectToken } from "../security/tokens";
import { timingSafeEqualStrings } from "../security/encoding";
import { DomainError, isDomainError, publicMessage } from "../shared/errors";
import { logEvent } from "../shared/log";
import type { VotingService } from "../voting/voting-service";
import type { Broadcaster } from "./broadcaster";
import {
  type ParticipantAttachment,
  type SocketAttachment,
  WS_OPEN,
  closeCodeForError,
  closeSocket,
  isOversized,
  participantAttachment,
  readAttachment,
  sendAck,
  sendError,
  sendEvent,
} from "./protocol";

export interface MessageHandlerDeps {
  rooms: RoomService;
  participants: ParticipantService;
  voting: VotingService;
  broadcaster: Broadcaster;
  passwordGuard: PasswordAttemptGuard;
  /** Called once a pending socket authenticates: clears the handshake timer and room expiry alarm. */
  onAuthenticated(socketId: string): Promise<void>;
}

/** Routes validated client events to room services and emits the resulting server events. */
export class MessageHandler {
  constructor(private readonly deps: MessageHandlerDeps) {}

  async handle(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const attachment = readAttachment(ws);
    if (!attachment) {
      closeSocket(ws, CloseCode.PROTOCOL_ERROR, "Unknown connection.");
      return;
    }
    if (typeof raw === "string" && isOversized(raw)) {
      sendError(ws, ErrorCode.INVALID_MESSAGE, undefined, "Message is too large.");
      closeSocket(ws, CloseCode.MESSAGE_TOO_BIG, "Message too large.");
      return;
    }

    const parsed = parseClientEvent(raw);
    if (!parsed.ok) {
      sendError(ws, parsed.code, parsed.requestId, parsed.message);
      if (parsed.code === ErrorCode.UNSUPPORTED_PROTOCOL_VERSION) {
        closeSocket(ws, CloseCode.PROTOCOL_ERROR, "Unsupported protocol version.");
      }
      return;
    }

    const event = parsed.event;
    try {
      if (attachment.kind === "pending") await this.handleHandshake(ws, attachment, event);
      else this.handleCommand(ws, attachment, event);
    } catch (error) {
      this.handleFailure(ws, error, event.requestId);
    }
  }

  private handleFailure(ws: WebSocket, error: unknown, requestId: string | undefined): void {
    if (isDomainError(error)) {
      sendError(ws, error.code, requestId, error.message);
      const closeCode = closeCodeForError(error.code);
      if (closeCode !== null) closeSocket(ws, closeCode, publicMessage(error.code));
      return;
    }
    logEvent("room.command_failed", { error: error instanceof Error ? error.name : "unknown" });
    sendError(ws, ErrorCode.INTERNAL_ERROR, requestId);
  }

  private async handleHandshake(
    ws: WebSocket,
    attachment: Extract<SocketAttachment, { kind: "pending" }>,
    event: ClientEvent,
  ): Promise<void> {
    switch (event.type) {
      case "session.join":
        return this.join(ws, attachment, event);
      case "session.resume":
        return this.resume(ws, attachment, event);
      default:
        throw new DomainError(ErrorCode.INVALID_SESSION);
    }
  }

  /** True if the socket is still open and still unauthenticated after an `await`. */
  private stillPending(ws: WebSocket): boolean {
    return ws.readyState === WS_OPEN && readAttachment(ws)?.kind === "pending";
  }

  private async join(
    ws: WebSocket,
    attachment: Extract<SocketAttachment, { kind: "pending" }>,
    event: ClientEventOf<"session.join">,
  ): Promise<void> {
    const { rooms, participants, voting, broadcaster, passwordGuard } = this.deps;
    const room = rooms.requireActiveRoom();
    const verifier = rooms.passwordVerifier(room);
    if (verifier) {
      if (passwordGuard.isLocked(Date.now())) throw new DomainError(ErrorCode.RATE_LIMITED);
      const password = event.payload.password;
      if (password === null) throw new DomainError(ErrorCode.ROOM_PASSWORD_REQUIRED);
      if (!(await verifyPassword(password, verifier))) {
        await passwordGuard.recordFailure(room.directoryCodeHash, Date.now());
        throw new DomainError(ErrorCode.INVALID_ROOM_PASSWORD);
      }
    }

    const reconnectToken = generateReconnectToken();
    const reconnectTokenHash = await hashReconnectToken(reconnectToken);
    if (!this.stillPending(ws)) return;

    // Everything below is synchronous: no other event can interleave with the capacity check and insert.
    const now = Date.now();
    const result = participants.join({
      participantId: crypto.randomUUID(),
      displayName: event.payload.displayName,
      reconnectTokenHash,
      now,
    });
    const participantId = result.participant.id;
    ws.serializeAttachment(participantAttachment(attachment.socketId, participantId, now));

    const online = broadcaster.onlineParticipantIds();
    sendEvent(ws, createServerEvent("session.ready", { participantId, resumed: false, reconnectToken }));
    sendEvent(ws, createServerEvent("room.snapshot", rooms.buildSnapshot(participantId, online)));
    sendAck(ws, event.requestId);
    broadcaster.broadcast(
      createServerEvent("participant.joined", {
        participant: rooms.toPublicParticipant(result.participant, online),
        currentRound: result.currentRound
          ? { roundId: result.currentRound.roundId, hasVoted: result.currentRound.hasVoted }
          : null,
      }),
      attachment.socketId,
    );
    if (result.currentRound) {
      broadcaster.broadcast(
        createServerEvent("vote.progress", voting.progress(result.currentRound.roundId)),
        attachment.socketId,
      );
    }
    logEvent(result.rejoined ? "room.participant_rejoined" : "room.participant_joined");
    await this.deps.onAuthenticated(attachment.socketId);
  }

  private async resume(
    ws: WebSocket,
    attachment: Extract<SocketAttachment, { kind: "pending" }>,
    event: ClientEventOf<"session.resume">,
  ): Promise<void> {
    const { rooms, participants, broadcaster } = this.deps;
    const { participantId, reconnectToken } = event.payload;
    const participant = participants.findResumable(participantId);
    const tokenHash = await hashReconnectToken(reconnectToken);
    if (!participant.reconnectTokenHash || !timingSafeEqualStrings(tokenHash, participant.reconnectTokenHash)) {
      throw new DomainError(ErrorCode.INVALID_RECONNECT_TOKEN);
    }
    if (!this.stillPending(ws)) return;

    const now = Date.now();
    participants.completeResume(participantId, tokenHash, now);
    const previousSockets = broadcaster.socketsFor(participantId);
    ws.serializeAttachment(participantAttachment(attachment.socketId, participantId, now));
    // One active session per participant: the newest connection replaces older ones.
    for (const previous of previousSockets) {
      closeSocket(previous, CloseCode.SESSION_REPLACED, "Session replaced by a newer connection.");
    }

    const online = broadcaster.onlineParticipantIds();
    sendEvent(ws, createServerEvent("session.ready", { participantId, resumed: true }));
    sendEvent(ws, createServerEvent("room.snapshot", rooms.buildSnapshot(participantId, online)));
    sendAck(ws, event.requestId);
    if (previousSockets.length === 0) {
      broadcaster.broadcast(
        createServerEvent("participant.presenceChanged", { participantId, isOnline: true }),
        attachment.socketId,
      );
    }
    logEvent("room.participant_resumed");
    await this.deps.onAuthenticated(attachment.socketId);
  }

  private handleCommand(ws: WebSocket, attachment: ParticipantAttachment, event: ClientEvent): void {
    const { rooms, participants } = this.deps;
    const participantId = attachment.participantId;

    if (event.type === "session.join" || event.type === "session.resume") {
      throw new DomainError(ErrorCode.INVALID_SESSION, "This connection is already authenticated.");
    }
    rooms.requireActiveRoom();
    participants.requireActiveParticipant(participantId);

    const notify = rooms.executeCommand(participantId, event.requestId, () => this.applyCommand(ws, attachment, event));
    // Both the business state and retry receipt are committed before any success is sent.
    sendAck(ws, event.requestId);
    notify?.();
  }

  private applyCommand(
    ws: WebSocket,
    attachment: ParticipantAttachment,
    event: Exclude<ClientEvent, ClientEventOf<"session.join"> | ClientEventOf<"session.resume">>,
  ): () => void {
    const { rooms, participants, voting, broadcaster } = this.deps;
    const participantId = attachment.participantId;
    const now = Date.now();
    switch (event.type) {
      case "participant.rename": {
        const updated = participants.rename(participantId, event.payload.displayName, now);
        return () =>
          broadcaster.broadcast(
            createServerEvent("participant.updated", {
              participant: rooms.toPublicParticipant(updated, broadcaster.onlineParticipantIds()),
            }),
          );
      }
      case "participant.leave": {
        const result = participants.leave(participantId, now);
        return () => {
          broadcaster.broadcast(createServerEvent("participant.left", { participantId }), attachment.socketId);
          if (result.removedFromRoster && result.currentRoundId) {
            broadcaster.broadcast(createServerEvent("vote.progress", voting.progress(result.currentRoundId)));
          }
          for (const socket of [ws, ...broadcaster.socketsFor(participantId, attachment.socketId)]) {
            closeSocket(socket, CloseCode.LEFT_ROOM, "Left the room.");
          }
          logEvent("room.participant_left");
        };
      }
      case "vote.cast": {
        const result = voting.castVote(participantId, event.payload.value, now);
        return () => {
          if (result.statusChanged) {
            broadcaster.broadcast(
              createServerEvent("participant.voteStatusChanged", {
                roundId: result.roundId,
                participantId,
                hasVoted: true,
              }),
            );
            broadcaster.broadcast(createServerEvent("vote.progress", result.progress));
          }
        };
      }
      case "round.start": {
        const round = voting.startRound(event.payload.title, now, crypto.randomUUID());
        return () => broadcaster.broadcast(createServerEvent("round.started", { round: rooms.buildRoundView(round) }));
      }
      case "round.reveal": {
        const round = voting.revealRound(now);
        return () => broadcaster.broadcast(createServerEvent("round.revealed", { round: rooms.buildRoundView(round) }));
      }
      case "round.cancel": {
        const round = voting.cancelRound(now);
        return () => broadcaster.broadcast(createServerEvent("round.cancelled", { roundId: round.id }));
      }
    }
  }
}
