import { CloseCode, ErrorCode, createServerEvent } from "@scrum-poker/contracts";
import { DurableObject } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import roomMigrations from "../../drizzle/room-migrations/migrations.js";
import { getDirectory } from "../directory/directory-client";
import type { Env } from "../env";
import { ParticipantService } from "../participants/participant-service";
import { PasswordAttemptGuard } from "../security/password-attempts";
import { createPasswordVerifier } from "../security/password";
import { generateReconnectToken, hashReconnectToken } from "../security/tokens";
import { type RuntimeConfig, UNREGISTER_RETRY_MS, readConfig } from "../shared/config";
import { logEvent } from "../shared/log";
import { VotingService } from "../voting/voting-service";
import { Broadcaster } from "../websocket/broadcaster";
import { MessageHandler } from "../websocket/message-handler";
import {
  MAX_PENDING_SOCKETS,
  closeSocket,
  pendingAttachment,
  readAttachment,
  rejectWebSocket,
  sendError,
} from "../websocket/protocol";
import { type RoomDatabase, RoomRepository } from "./room-repository";
import { roomSchema } from "./room-schema";
import { RoomService } from "./room-service";

export interface InitializeRoomRequest {
  codeHash: string;
  displayName: string;
  password: string | null;
  deckValues: string[];
}

export interface InitializeRoomResponse {
  participantId: string;
  reconnectToken: string;
}

/**
 * One instance per room. Orchestrates room services, persistence (SQLite via Drizzle) and
 * hibernatable WebSockets. Business rules live in the services, not here.
 */
export class RoomDurableObject extends DurableObject<Env> {
  private readonly config: RuntimeConfig;
  private readonly db: RoomDatabase;
  private readonly rooms: RoomService;
  private readonly participants: ParticipantService;
  private readonly voting: VotingService;
  private readonly broadcaster: Broadcaster;
  private readonly handler: MessageHandler;
  /** Handshake timers exist only while a socket is unauthenticated, so they never block hibernation for participants. */
  private readonly handshakeTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.config = readConfig(env);
    this.db = drizzle(ctx.storage, { schema: roomSchema });
    const repo = new RoomRepository(this.db);
    this.rooms = new RoomService(repo, this.config);
    this.participants = new ParticipantService(repo, this.rooms, this.config);
    this.voting = new VotingService(repo, this.rooms);
    this.broadcaster = new Broadcaster(ctx);
    this.handler = new MessageHandler({
      rooms: this.rooms,
      participants: this.participants,
      voting: this.voting,
      broadcaster: this.broadcaster,
      passwordGuard: new PasswordAttemptGuard(env.PASSWORD_FAILURE_LIMITER),
      onAuthenticated: (socketId) => this.onAuthenticated(socketId),
    });
    // Startup barrier: no request or socket event may query an unmigrated schema.
    void ctx.blockConcurrencyWhile(async () => {
      await migrate(this.db, roomMigrations);
    });
  }

  /** RPC from the Worker during room creation. Receives the code hash, never the raw room code. */
  async initialize(input: InitializeRoomRequest): Promise<InitializeRoomResponse> {
    const passwordVerifier = input.password ? await createPasswordVerifier(input.password) : null;
    const reconnectToken = generateReconnectToken();
    const reconnectTokenHash = await hashReconnectToken(reconnectToken);
    const participantId = crypto.randomUUID();
    const now = Date.now();
    this.rooms.initialize({
      codeHash: input.codeHash,
      deckValues: input.deckValues,
      passwordVerifier,
      creator: { participantId, displayName: input.displayName, reconnectTokenHash },
      now,
    });
    await this.ctx.storage.setAlarm(now + this.config.emptyRoomRetentionMs);
    return { participantId, reconnectToken };
  }

  /** RPC used when a directory reservation was never activated. Idempotent. */
  async discardAbandonedInitialization(codeHash: string): Promise<boolean> {
    if (this.broadcaster.participants().length > 0) return false;
    const discarded = this.rooms.discardAbandonedInitialization(codeHash);
    if (discarded) {
      await this.ctx.storage.deleteAlarm();
      this.closePendingSockets(ErrorCode.ROOM_UNAVAILABLE, CloseCode.ROOM_UNAVAILABLE);
    }
    return discarded;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade.", { status: 426 });
    }
    const now = Date.now();
    this.sweepPendingSockets(now);

    if (this.rooms.isUnavailable(now)) {
      const room = this.rooms.getRoom();
      if (room?.status === "active") await this.expireRoom(now);
      return rejectWebSocket(ErrorCode.ROOM_UNAVAILABLE, CloseCode.ROOM_UNAVAILABLE);
    }
    if (this.broadcaster.pending().length >= MAX_PENDING_SOCKETS) {
      return rejectWebSocket(ErrorCode.RATE_LIMITED, CloseCode.RATE_LIMITED);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const attachment = pendingAttachment(now);
    server.serializeAttachment(attachment);
    this.startHandshakeTimer(server, attachment.socketId, this.config.handshakeTimeoutMs);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.sweepPendingSockets(Date.now());
    await this.handler.handle(ws, message);
  }

  override async webSocketClose(ws: WebSocket, code: number, _reason: string, _wasClean: boolean): Promise<void> {
    await this.handleDisconnect(ws);
    closeSocket(ws, code >= 3000 && code <= 4999 ? code : 1000, "Closing.");
  }

  override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    await this.handleDisconnect(ws);
  }

  /** Room expiry and directory-unregistration retries. Idempotent: re-checks sockets and deadlines. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    this.sweepPendingSockets(now);
    const room = this.rooms.getRoom();
    if (!room) return;
    if (room.status === "expired") {
      await this.unregisterFromDirectory(room.directoryCodeHash);
      return;
    }
    await this.expireRoom(now);
  }

  private async expireRoom(now: number): Promise<void> {
    const result = this.rooms.expireIfDue(now, this.broadcaster.participants().length > 0);
    if (!result.expired) {
      if (result.nextCheckAt !== null) await this.ctx.storage.setAlarm(result.nextCheckAt);
      return;
    }
    logEvent("room.expired");
    this.closePendingSockets(ErrorCode.ROOM_UNAVAILABLE, CloseCode.ROOM_UNAVAILABLE);
    await this.unregisterFromDirectory(result.codeHash);
  }

  private async unregisterFromDirectory(codeHash: string): Promise<void> {
    try {
      await getDirectory(this.env).unregister(codeHash, this.ctx.id.toString());
      await this.ctx.storage.deleteAlarm();
    } catch (error) {
      logEvent("room.unregister_failed", { error: error instanceof Error ? error.name : "unknown" });
      await this.ctx.storage.setAlarm(Date.now() + UNREGISTER_RETRY_MS);
    }
  }

  private async onAuthenticated(socketId: string): Promise<void> {
    this.clearHandshakeTimer(socketId);
    await this.ctx.storage.deleteAlarm();
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const attachment = readAttachment(ws);
    if (!attachment) return;
    this.clearHandshakeTimer(attachment.socketId);
    if (attachment.kind !== "participant") return;

    const room = this.rooms.getRoom();
    if (!room || room.status !== "active") return;
    const now = Date.now();
    const { participantId, socketId } = attachment;
    const participant = this.participants.findIfPresent(participantId);
    const stillConnected = this.broadcaster.socketsFor(participantId, socketId).length > 0;
    if (participant && participant.leftAt === null && !stillConnected) {
      this.participants.recordSeen(participantId, now);
      this.broadcaster.broadcast(
        createServerEvent("participant.presenceChanged", { participantId, isOnline: false }),
        socketId,
      );
    }
    if (this.broadcaster.participants(socketId).length === 0) {
      const expiresAt = this.rooms.markEmpty(now);
      await this.ctx.storage.setAlarm(expiresAt);
    }
  }

  private startHandshakeTimer(ws: WebSocket, socketId: string, delayMs: number): void {
    this.clearHandshakeTimer(socketId);
    const timer = setTimeout(
      () => {
        this.handshakeTimers.delete(socketId);
        if (readAttachment(ws)?.kind !== "pending") return;
        sendError(ws, ErrorCode.INVALID_SESSION, undefined, "Session handshake timed out.");
        closeSocket(ws, CloseCode.HANDSHAKE_TIMEOUT, "Handshake timeout.");
      },
      Math.max(0, delayMs),
    );
    this.handshakeTimers.set(socketId, timer);
  }

  private clearHandshakeTimer(socketId: string): void {
    const timer = this.handshakeTimers.get(socketId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.handshakeTimers.delete(socketId);
    }
  }

  /** Re-arms or enforces handshake deadlines for pending sockets that survived an object restart. */
  private sweepPendingSockets(now: number): void {
    for (const { ws, attachment } of this.broadcaster.pending()) {
      if (this.handshakeTimers.has(attachment.socketId)) continue;
      const remaining = attachment.connectedAt + this.config.handshakeTimeoutMs - now;
      if (remaining <= 0) {
        sendError(ws, ErrorCode.INVALID_SESSION, undefined, "Session handshake timed out.");
        closeSocket(ws, CloseCode.HANDSHAKE_TIMEOUT, "Handshake timeout.");
      } else {
        this.startHandshakeTimer(ws, attachment.socketId, remaining);
      }
    }
  }

  private closePendingSockets(code: ErrorCode, closeCode: number): void {
    for (const { ws } of this.broadcaster.pending()) {
      this.clearHandshakeTimer(readAttachment(ws)?.socketId ?? "");
      sendError(ws, code);
      closeSocket(ws, closeCode, "Room unavailable.");
    }
  }
}
