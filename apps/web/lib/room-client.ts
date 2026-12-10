import {
  CloseCode,
  ErrorCode,
  PROTOCOL_VERSION,
  type ClientEventType,
  type ClientPayloadInput,
  type CreateRoomRequest,
  type CreateRoomResponse,
  type ServerEvent,
  type ServerPayload,
  createRoomResponseSchema,
  httpErrorResponseSchema,
  parseServerEvent,
} from "@scrum-poker/contracts";
import type { ClosedReason, ConnectionState } from "@/types/room";
import { createRoomEndpoint, roomSocketUrl } from "./config";
import { describeError } from "./error-messages";
import { applyRoomEvent, withMyVote } from "./room-state";
import { type StoredSession, clearSession, loadSession, saveSession } from "./session-storage";

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

export class CreateRoomError extends Error {
  constructor(
    readonly code: ErrorCode | "NETWORK_ERROR",
    message: string,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "CreateRoomError";
  }
}

export interface CreateRoomOptions {
  endpoint?: string;
  fetch?: typeof fetch;
}

export async function createRoom(request: CreateRoomRequest, options: CreateRoomOptions = {}): Promise<CreateRoomResponse> {
  const fetchImpl = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(options.endpoint ?? createRoomEndpoint(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
  } catch {
    throw new CreateRoomError("NETWORK_ERROR", "Could not reach the server. Check your connection and try again.");
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = httpErrorResponseSchema.safeParse(body);
    const code = parsed.success ? parsed.data.error.code : ErrorCode.INTERNAL_ERROR;
    const message = parsed.success && code === ErrorCode.INVALID_MESSAGE ? parsed.data.error.message : describeError(code);
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new CreateRoomError(code, message, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null);
  }

  const parsed = createRoomResponseSchema.safeParse(body);
  if (!parsed.success) throw new CreateRoomError(ErrorCode.INTERNAL_ERROR, describeError(ErrorCode.INTERNAL_ERROR));
  return parsed.data;
}

// ---------------------------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------------------------

const SOCKET_OPEN = 1;
export const RECONNECT_BASE_DELAY_MS = 500;
export const RECONNECT_MAX_DELAY_MS = 30_000;
export const RATE_LIMITED_MIN_DELAY_MS = 5_000;

/** Exponential backoff with "equal jitter": half fixed, half random, capped at 30 seconds. */
export function reconnectDelay(attempt: number, random: () => number = Math.random, minimum = 0): number {
  const ceiling = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1));
  return Math.max(minimum, Math.round(ceiling / 2 + random() * (ceiling / 2)));
}

export const INITIAL_CONNECTION_STATE: ConnectionState = Object.freeze({
  status: "initializing",
  intent: null,
  room: null,
  passwordRequired: false,
  joinError: null,
  commandError: null,
  closedReason: null,
  reconnectAttempt: 0,
  nextRetryAt: null,
  pendingVote: null,
  inFlight: [],
});

const ROOM_UNAVAILABLE_ERRORS: readonly ErrorCode[] = [
  ErrorCode.ROOM_NOT_FOUND,
  ErrorCode.ROOM_UNAVAILABLE,
  ErrorCode.ROOM_EXPIRED,
  ErrorCode.INVALID_ROOM_CODE,
];
const INVALID_SESSION_ERRORS: readonly ErrorCode[] = [
  ErrorCode.INVALID_RECONNECT_TOKEN,
  ErrorCode.PARTICIPANT_NOT_FOUND,
  ErrorCode.NOT_A_ROOM_PARTICIPANT,
];

type Intent =
  | { kind: "join"; displayName: string; password: string | null }
  | { kind: "resume"; session: StoredSession };

interface PendingCommand {
  type: ClientEventType;
  roundId?: string;
  value?: string;
}

export interface SessionStore {
  load(roomCode: string): StoredSession | null;
  save(roomCode: string, session: StoredSession): void;
  clear(roomCode: string): void;
}

const browserSessionStore: SessionStore = {
  load: (roomCode) => loadSession(roomCode),
  save: (roomCode, session) => saveSession(roomCode, session),
  clear: (roomCode) => clearSession(roomCode),
};

export interface RoomConnectionOptions {
  roomCode: string;
  socketUrl?: string;
  createSocket?: (url: string) => WebSocket;
  sessionStore?: SessionStore;
  random?: () => number;
  createRequestId?: () => string;
}

function defaultRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  // randomUUID is unavailable outside secure contexts (for example plain HTTP on a LAN address).
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Owns one room's WebSocket lifecycle outside React: handshake, event parsing and validation,
 * incremental state, command acknowledgements, and reconnection with backoff. UI components
 * subscribe to immutable `ConnectionState` snapshots and call the command methods.
 */
export class RoomConnection {
  readonly roomCode: string;
  private readonly socketUrl: string;
  private readonly createSocket: (url: string) => WebSocket;
  private readonly sessionStore: SessionStore;
  private readonly random: () => number;
  private readonly createRequestId: () => string;

  private state: ConnectionState = INITIAL_CONNECTION_STATE;
  private readonly listeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private intent: Intent | null = null;
  private handshakeRequestId: string | null = null;
  private latestVoteRequestId: string | null = null;
  private readonly pending = new Map<string, PendingCommand>();
  /** An `error` event not tied to a command, kept to explain the close that follows it. */
  private connectionError: ErrorCode | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private commandErrorSequence = 0;
  private started = false;

  constructor(options: RoomConnectionOptions) {
    this.roomCode = options.roomCode;
    this.socketUrl = options.socketUrl ?? roomSocketUrl(options.roomCode);
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url));
    this.sessionStore = options.sessionStore ?? browserSessionStore;
    this.random = options.random ?? Math.random;
    this.createRequestId = options.createRequestId ?? defaultRequestId;
  }

  readonly getState = (): ConnectionState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Resumes a stored session for this room, or waits for `join` when there is none. */
  start(): void {
    if (this.started) return;
    this.started = true;
    // Deferred so React Strict Mode's mount/unmount/mount cycle does not open and abandon a socket.
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      if (this.state.status === "closed") return;
      if (!this.intent) {
        const session = this.sessionStore.load(this.roomCode);
        if (session) this.intent = { kind: "resume", session };
      }
      if (this.intent?.kind === "resume") this.open();
      else this.setState({ status: "idle" });
    }, 0);
  }

  /** Closes the socket and cancels timers. A later `start` resumes the same session. */
  stop(): void {
    this.started = false;
    if (this.startTimer !== null) clearTimeout(this.startTimer);
    this.startTimer = null;
    this.clearRetryTimer();
    this.detachSocket(CloseCode.NORMAL, "Client stopped.");
    this.pending.clear();
    if (this.state.status === "connecting" || this.state.status === "connected" || this.state.status === "reconnecting") {
      this.setState({ status: this.intent?.kind === "resume" ? "reconnecting" : "idle", inFlight: [], pendingVote: null });
    }
  }

  join(displayName: string, password: string | null): void {
    if (this.state.status === "connecting" || this.state.status === "connected") return;
    this.intent = { kind: "join", displayName, password };
    this.attempt = 0;
    this.setState({ joinError: null, closedReason: null });
    this.open();
  }

  /** Retries immediately while reconnecting, or takes the session back after another tab replaced it. */
  reconnect(): void {
    if (this.intent?.kind !== "resume") return;
    const canReconnect =
      this.state.status === "reconnecting" || (this.state.status === "closed" && this.state.closedReason === "replaced");
    if (!canReconnect) return;
    if (this.state.status === "closed") this.attempt = 0;
    this.setState({ closedReason: null });
    this.open();
  }

  castVote(value: string): void {
    const roundId = this.state.room?.currentRound?.id;
    if (!roundId) return;
    const requestId = this.sendCommand("vote.cast", { value }, { roundId, value });
    if (requestId) {
      this.latestVoteRequestId = requestId;
      this.setState({ pendingVote: value });
    }
  }

  startRound(title: string | null): void {
    this.sendCommand("round.start", { title });
  }

  revealRound(): void {
    this.sendCommand("round.reveal", {});
  }

  cancelRound(): void {
    this.sendCommand("round.cancel", {});
  }

  rename(displayName: string): void {
    this.sendCommand("participant.rename", { displayName });
  }

  leave(): void {
    this.sendCommand("participant.leave", {});
  }

  dismissCommandError(): void {
    if (this.state.commandError) this.setState({ commandError: null });
  }

  /** Returns to the join form after leaving or finding the room full. */
  showJoinForm(): void {
    const reason = this.state.closedReason;
    if (this.state.status !== "closed" || (reason !== "left" && reason !== "room-full")) return;
    this.intent = null;
    this.setState({ status: "idle", closedReason: null, joinError: null, room: null });
  }

  // -------------------------------------------------------------------------------------------

  private setState(patch: Partial<ConnectionState>): void {
    this.state = { ...this.state, ...patch, intent: this.intent?.kind ?? null };
    for (const listener of this.listeners) listener();
  }

  private open(): void {
    this.clearRetryTimer();
    this.detachSocket(CloseCode.NORMAL, "Reconnecting.");
    const intent = this.intent;
    if (!intent) return;

    this.connectionError = null;
    const handshakeRequestId = this.createRequestId();
    this.handshakeRequestId = handshakeRequestId;
    this.setState({ status: this.attempt > 0 ? "reconnecting" : "connecting", nextRetryAt: null });

    let socket: WebSocket;
    try {
      socket = this.createSocket(this.socketUrl);
    } catch {
      this.handleClose(1006);
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      const handshake =
        intent.kind === "join"
          ? {
              version: PROTOCOL_VERSION,
              type: "session.join",
              requestId: handshakeRequestId,
              payload: { displayName: intent.displayName, password: intent.password },
            }
          : {
              version: PROTOCOL_VERSION,
              type: "session.resume",
              requestId: handshakeRequestId,
              payload: { participantId: intent.session.participantId, reconnectToken: intent.session.reconnectToken },
            };
      socket.send(JSON.stringify(handshake));
    };
    socket.onmessage = (event: MessageEvent) => {
      if (this.socket === socket) this.handleMessage(event.data);
    };
    socket.onclose = (event: CloseEvent) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.handleClose(event.code);
    };
    // A `close` event always follows `error`; reconnection is decided there.
    socket.onerror = () => {};
  }

  private detachSocket(code: number, reason: string): void {
    const socket = this.socket;
    if (!socket) return;
    this.socket = null;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private handleMessage(data: unknown): void {
    const parsed = parseServerEvent(data);
    if (!parsed.ok) return;
    const event: ServerEvent = parsed.event;
    switch (event.type) {
      case "session.ready":
        this.handleReady(event.payload);
        return;
      case "command.ack":
        this.handleAck(event.payload.requestId);
        return;
      case "error":
        this.handleError(event.payload);
        return;
      default: {
        const clearsPendingVote =
          event.type === "room.snapshot" ||
          event.type === "round.started" ||
          event.type === "round.revealed" ||
          event.type === "round.cancelled";
        this.setState({
          room: applyRoomEvent(this.state.room, event),
          ...(clearsPendingVote ? { pendingVote: null } : {}),
        });
      }
    }
  }

  private handleReady(payload: ServerPayload<"session.ready">): void {
    if (payload.reconnectToken !== undefined) {
      const session = { participantId: payload.participantId, reconnectToken: payload.reconnectToken };
      this.sessionStore.save(this.roomCode, session);
      this.intent = { kind: "resume", session };
    }
    this.attempt = 0;
    this.handshakeRequestId = null;
    this.setState({
      status: "connected",
      passwordRequired: false,
      joinError: null,
      closedReason: null,
      reconnectAttempt: 0,
      nextRetryAt: null,
    });
  }

  private inFlightTypes(): ClientEventType[] {
    return [...new Set([...this.pending.values()].map((command) => command.type))];
  }

  private handleAck(requestId: string): void {
    const command = this.pending.get(requestId);
    if (!command) return;
    this.pending.delete(requestId);
    const patch: Partial<ConnectionState> = { inFlight: this.inFlightTypes() };
    if (command.type === "vote.cast" && command.roundId !== undefined && command.value !== undefined) {
      if (this.state.room) patch.room = withMyVote(this.state.room, command.roundId, command.value);
      if (requestId === this.latestVoteRequestId) patch.pendingVote = null;
    }
    if (command.type === "participant.leave") this.sessionStore.clear(this.roomCode);
    this.setState(patch);
  }

  private handleError(payload: ServerPayload<"error">): void {
    const { code, requestId } = payload;
    if (requestId !== undefined && requestId === this.handshakeRequestId) {
      this.handleHandshakeError(code);
      return;
    }
    const command = requestId === undefined ? undefined : this.pending.get(requestId);
    if (requestId !== undefined && command) {
      this.pending.delete(requestId);
      this.setState({
        inFlight: this.inFlightTypes(),
        commandError: { id: ++this.commandErrorSequence, code, message: describeError(code) },
        ...(command.type === "vote.cast" && requestId === this.latestVoteRequestId ? { pendingVote: null } : {}),
      });
      return;
    }
    this.connectionError = code;
  }

  private handleHandshakeError(code: ErrorCode): void {
    const recoverableJoinError =
      this.intent?.kind === "join" &&
      (code === ErrorCode.ROOM_PASSWORD_REQUIRED ||
        code === ErrorCode.INVALID_ROOM_PASSWORD ||
        code === ErrorCode.RATE_LIMITED);
    if (!recoverableJoinError) {
      // The server closes the socket next; its close code decides what happens.
      this.connectionError = code;
      return;
    }
    // The server keeps the socket pending, but typing a password can outlast the handshake timeout,
    // so this socket is closed and the next attempt uses a fresh connection.
    this.handshakeRequestId = null;
    this.detachSocket(CloseCode.NORMAL, "Join cancelled.");
    this.setState({
      status: "idle",
      passwordRequired: this.state.passwordRequired || code !== ErrorCode.RATE_LIMITED,
      joinError: code === ErrorCode.ROOM_PASSWORD_REQUIRED ? null : describeError(code),
    });
  }

  private closedReasonFor(code: number, error: ErrorCode | null): ClosedReason | "invalid-session" | null {
    if (code === CloseCode.LEFT_ROOM) return "left";
    if (code === CloseCode.SESSION_REPLACED) return "replaced";
    if (code === CloseCode.ROOM_UNAVAILABLE || (error !== null && ROOM_UNAVAILABLE_ERRORS.includes(error))) {
      return "room-unavailable";
    }
    if (code === CloseCode.ROOM_CAPACITY_REACHED || error === ErrorCode.ROOM_CAPACITY_REACHED) return "room-full";
    if (code === CloseCode.INVALID_SESSION || (error !== null && INVALID_SESSION_ERRORS.includes(error))) {
      return "invalid-session";
    }
    if (code === CloseCode.PROTOCOL_ERROR || error === ErrorCode.UNSUPPORTED_PROTOCOL_VERSION) return "protocol";
    return null;
  }

  private handleClose(code: number): void {
    const error = this.connectionError;
    this.connectionError = null;
    this.handshakeRequestId = null;
    this.pending.clear();
    const cleared: Partial<ConnectionState> = { inFlight: [], pendingVote: null, nextRetryAt: null };

    const reason = this.closedReasonFor(code, error);
    if (reason === "invalid-session") {
      this.sessionStore.clear(this.roomCode);
      this.intent = null;
      this.setState({
        ...cleared,
        status: "idle",
        room: null,
        joinError: describeError(error ?? ErrorCode.INVALID_RECONNECT_TOKEN),
      });
      return;
    }
    if (reason !== null) {
      if (reason === "left" || reason === "room-unavailable") this.sessionStore.clear(this.roomCode);
      if (reason !== "replaced") this.intent = null;
      this.setState({ ...cleared, status: "closed", closedReason: reason, room: null });
      return;
    }

    if (this.intent?.kind === "resume") {
      this.scheduleReconnect(code === CloseCode.RATE_LIMITED || error === ErrorCode.RATE_LIMITED, cleared);
      return;
    }
    // A join that never completed is not retried automatically: it is not idempotent.
    this.intent = null;
    this.setState({
      ...cleared,
      status: "idle",
      joinError:
        error === ErrorCode.RATE_LIMITED
          ? describeError(ErrorCode.RATE_LIMITED)
          : "Could not connect to the room. Check your connection and try again.",
    });
  }

  private scheduleReconnect(rateLimited: boolean, patch: Partial<ConnectionState>): void {
    this.attempt++;
    const delay = reconnectDelay(this.attempt, this.random, rateLimited ? RATE_LIMITED_MIN_DELAY_MS : 0);
    this.setState({ ...patch, status: "reconnecting", reconnectAttempt: this.attempt, nextRetryAt: Date.now() + delay });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }

  private sendCommand<T extends ClientEventType>(
    type: T,
    payload: ClientPayloadInput<T>,
    details: Omit<PendingCommand, "type"> = {},
  ): string | null {
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN || this.state.status !== "connected") return null;
    const requestId = this.createRequestId();
    try {
      socket.send(JSON.stringify({ version: PROTOCOL_VERSION, type, requestId, payload }));
    } catch {
      return null;
    }
    this.pending.set(requestId, { type, ...details });
    this.setState({ inFlight: this.inFlightTypes() });
    return requestId;
  }
}
