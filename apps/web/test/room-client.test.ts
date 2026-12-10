import {
  CloseCode,
  ErrorCode,
  PROTOCOL_VERSION,
  type ServerEventType,
  type ServerPayload,
  createServerEvent,
} from "@scrum-poker/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeError } from "@/lib/error-messages";
import {
  CreateRoomError,
  RATE_LIMITED_MIN_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  RoomConnection,
  type SessionStore,
  createRoom,
  reconnectDelay,
} from "@/lib/room-client";
import type { StoredSession } from "@/lib/session-storage";
import { ROOM_CODE, participant, publicRoom, votingRound } from "./fixtures";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  readonly sent: Array<{ type: string; requestId: string; payload: Record<string, unknown>; version: number }> = [];
  closedWith: { code: number; reason: string } | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  static latest(): FakeWebSocket {
    const socket = FakeWebSocket.instances.at(-1);
    if (!socket) throw new Error("No socket was created.");
    return socket;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000, reason = ""): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }

  lastSent() {
    const message = this.sent.at(-1);
    if (!message) throw new Error("Nothing was sent.");
    return message;
  }

  // Server-side helpers
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  emit<T extends ServerEventType>(type: T, payload: ServerPayload<T>): void {
    this.onmessage?.({ data: JSON.stringify(createServerEvent(type, payload)) });
  }

  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

class MemorySessionStore implements SessionStore {
  readonly sessions = new Map<string, StoredSession>();
  load(roomCode: string) {
    return this.sessions.get(roomCode) ?? null;
  }
  save(roomCode: string, session: StoredSession) {
    this.sessions.set(roomCode, session);
  }
  clear(roomCode: string) {
    this.sessions.delete(roomCode);
  }
}

const SESSION: StoredSession = { participantId: "alice", reconnectToken: "token-alice" };

function snapshotPayload(overrides: Partial<ServerPayload<"room.snapshot">> = {}): ServerPayload<"room.snapshot"> {
  return {
    room: publicRoom(),
    selfParticipantId: "alice",
    participants: [participant("alice"), participant("bob")],
    currentRound: votingRound([
      ["alice", false],
      ["bob", false],
    ]),
    myVote: null,
    ...overrides,
  };
}

let sessionStore: MemorySessionStore;
let requestCounter: number;

function createConnection(): RoomConnection {
  return new RoomConnection({
    roomCode: ROOM_CODE,
    socketUrl: "ws://realtime.test/v1/rooms/x/ws",
    createSocket: (url) => new FakeWebSocket(url) as unknown as WebSocket,
    sessionStore,
    random: () => 0.5,
    createRequestId: () => `req-${++requestCounter}`,
  });
}

/** Starts a connection that resumes the stored session and completes the handshake. */
function connectedResume(): { connection: RoomConnection; socket: FakeWebSocket } {
  sessionStore.save(ROOM_CODE, SESSION);
  const connection = createConnection();
  connection.start();
  vi.advanceTimersByTime(0);
  const socket = FakeWebSocket.latest();
  socket.open();
  socket.emit("session.ready", { participantId: "alice", resumed: true });
  socket.emit("room.snapshot", snapshotPayload());
  return { connection, socket };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  sessionStore = new MemorySessionStore();
  requestCounter = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reconnectDelay", () => {
  it("backs off exponentially with jitter and a cap", () => {
    expect(reconnectDelay(1, () => 0)).toBe(250);
    expect(reconnectDelay(1, () => 1)).toBe(500);
    expect(reconnectDelay(3, () => 1)).toBe(2_000);
    expect(reconnectDelay(20, () => 1)).toBe(RECONNECT_MAX_DELAY_MS);
    expect(reconnectDelay(20, () => 0)).toBe(RECONNECT_MAX_DELAY_MS / 2);
    expect(reconnectDelay(1, () => 0, RATE_LIMITED_MIN_DELAY_MS)).toBe(RATE_LIMITED_MIN_DELAY_MS);
  });
});

describe("RoomConnection", () => {
  it("waits for a join when there is no stored session", () => {
    const connection = createConnection();
    connection.start();
    expect(connection.getState().status).toBe("initializing");
    vi.advanceTimersByTime(0);
    expect(connection.getState().status).toBe("idle");
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it("does not open a socket when stopped before the deferred start (React Strict Mode)", () => {
    sessionStore.save(ROOM_CODE, SESSION);
    const connection = createConnection();
    connection.start();
    connection.stop();
    connection.start();
    vi.advanceTimersByTime(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("joins, stores the reconnect token and applies the snapshot", () => {
    const connection = createConnection();
    const listener = vi.fn();
    connection.subscribe(listener);
    connection.start();
    vi.advanceTimersByTime(0);

    connection.join("Alice", null);
    expect(connection.getState()).toMatchObject({ status: "connecting", intent: "join" });

    const socket = FakeWebSocket.latest();
    socket.open();
    expect(socket.lastSent()).toEqual({
      version: PROTOCOL_VERSION,
      type: "session.join",
      requestId: "req-1",
      payload: { displayName: "Alice", password: null },
    });

    socket.emit("session.ready", { participantId: "alice", resumed: false, reconnectToken: "token-alice" });
    socket.emit("room.snapshot", snapshotPayload());

    expect(sessionStore.load(ROOM_CODE)).toEqual(SESSION);
    expect(connection.getState()).toMatchObject({ status: "connected", intent: "resume" });
    expect(connection.getState().room?.participants).toHaveLength(2);
    expect(listener).toHaveBeenCalled();
  });

  it("resumes a stored session without sending the token anywhere but the handshake", () => {
    const { connection, socket } = connectedResume();
    expect(socket.url).not.toContain("token");
    expect(socket.sent[0]).toEqual({
      version: PROTOCOL_VERSION,
      type: "session.resume",
      requestId: "req-1",
      payload: { participantId: "alice", reconnectToken: "token-alice" },
    });
    expect(connection.getState().status).toBe("connected");
  });

  it("asks for a password and retries the join on a fresh socket", () => {
    const connection = createConnection();
    connection.start();
    vi.advanceTimersByTime(0);
    connection.join("Alice", null);
    const first = FakeWebSocket.latest();
    first.open();
    first.emit("error", { code: ErrorCode.ROOM_PASSWORD_REQUIRED, message: "x", requestId: "req-1" });

    expect(first.closedWith?.code).toBe(CloseCode.NORMAL);
    expect(connection.getState()).toMatchObject({ status: "idle", passwordRequired: true, joinError: null });

    connection.join("Alice", "wrong");
    const second = FakeWebSocket.latest();
    expect(second).not.toBe(first);
    second.open();
    expect(second.lastSent().payload).toEqual({ displayName: "Alice", password: "wrong" });
    second.emit("error", { code: ErrorCode.INVALID_ROOM_PASSWORD, message: "x", requestId: "req-2" });
    expect(connection.getState()).toMatchObject({
      status: "idle",
      passwordRequired: true,
      joinError: describeError(ErrorCode.INVALID_ROOM_PASSWORD),
    });
  });

  it("does not retry a join that failed to connect", () => {
    const connection = createConnection();
    connection.start();
    vi.advanceTimersByTime(0);
    connection.join("Alice", null);
    FakeWebSocket.latest().serverClose(1006);

    expect(connection.getState()).toMatchObject({ status: "idle", intent: null });
    expect(connection.getState().joinError).toMatch(/could not connect/i);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("reconnects a resumable session with backoff after an unexpected close", () => {
    const { connection, socket } = connectedResume();
    socket.serverClose(1006);

    expect(connection.getState()).toMatchObject({ status: "reconnecting", reconnectAttempt: 1 });
    expect(connection.getState().room).not.toBeNull();

    vi.advanceTimersByTime(374);
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    const next = FakeWebSocket.latest();
    next.open();
    expect(next.lastSent().type).toBe("session.resume");
    next.emit("session.ready", { participantId: "alice", resumed: true });
    expect(connection.getState()).toMatchObject({ status: "connected", reconnectAttempt: 0 });
  });

  it("waits at least five seconds before reconnecting after a rate limit", () => {
    const { socket } = connectedResume();
    socket.serverClose(CloseCode.RATE_LIMITED);
    vi.advanceTimersByTime(RATE_LIMITED_MIN_DELAY_MS - 1);
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("retries immediately on request while reconnecting", () => {
    const { connection, socket } = connectedResume();
    socket.serverClose(1006);
    connection.reconnect();
    expect(FakeWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it.each([
    { code: CloseCode.LEFT_ROOM, reason: "left", keepsSession: false },
    { code: CloseCode.SESSION_REPLACED, reason: "replaced", keepsSession: true },
    { code: CloseCode.ROOM_UNAVAILABLE, reason: "room-unavailable", keepsSession: false },
    { code: CloseCode.ROOM_CAPACITY_REACHED, reason: "room-full", keepsSession: true },
    { code: CloseCode.PROTOCOL_ERROR, reason: "protocol", keepsSession: true },
  ])("stops reconnecting after close code $code", ({ code, reason, keepsSession }) => {
    const { connection, socket } = connectedResume();
    socket.serverClose(code);

    expect(connection.getState()).toMatchObject({ status: "closed", closedReason: reason, room: null });
    expect(sessionStore.load(ROOM_CODE) !== null).toBe(keepsSession);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("treats a terminal error followed by a generic close as terminal", () => {
    const { connection, socket } = connectedResume();
    socket.emit("error", { code: ErrorCode.ROOM_EXPIRED, message: "x" });
    socket.serverClose(1011);
    expect(connection.getState()).toMatchObject({ status: "closed", closedReason: "room-unavailable" });
    expect(sessionStore.load(ROOM_CODE)).toBeNull();
  });

  it("forgets an invalid session and offers the join form", () => {
    sessionStore.save(ROOM_CODE, SESSION);
    const connection = createConnection();
    connection.start();
    vi.advanceTimersByTime(0);
    const socket = FakeWebSocket.latest();
    socket.open();
    socket.emit("error", { code: ErrorCode.INVALID_RECONNECT_TOKEN, message: "x", requestId: "req-1" });
    socket.serverClose(CloseCode.INVALID_SESSION);

    expect(sessionStore.load(ROOM_CODE)).toBeNull();
    expect(connection.getState()).toMatchObject({
      status: "idle",
      intent: null,
      joinError: describeError(ErrorCode.INVALID_RECONNECT_TOKEN),
    });
  });

  it("takes the session back after another tab replaced it", () => {
    const { connection, socket } = connectedResume();
    socket.serverClose(CloseCode.SESSION_REPLACED);
    connection.reconnect();

    const next = FakeWebSocket.latest();
    expect(next).not.toBe(socket);
    next.open();
    expect(next.lastSent()).toMatchObject({ type: "session.resume" });
    expect(connection.getState().status).toBe("connecting");
  });

  it("tracks a vote until the server acknowledges it", () => {
    const { connection, socket } = connectedResume();
    connection.castVote("5");

    expect(socket.lastSent()).toMatchObject({ type: "vote.cast", payload: { value: "5" } });
    expect(connection.getState()).toMatchObject({ pendingVote: "5", inFlight: ["vote.cast"] });
    expect(connection.getState().room?.myVote).toBeNull();

    socket.emit("command.ack", { requestId: socket.lastSent().requestId, success: true });
    expect(connection.getState()).toMatchObject({ pendingVote: null, inFlight: [] });
    expect(connection.getState().room?.myVote).toBe("5");
  });

  it("shows a command error and drops the pending vote when a vote is rejected", () => {
    const { connection, socket } = connectedResume();
    connection.castVote("5");
    socket.emit("error", {
      code: ErrorCode.ROUND_NOT_VOTING,
      message: "x",
      requestId: socket.lastSent().requestId,
    });
    expect(connection.getState()).toMatchObject({
      pendingVote: null,
      inFlight: [],
      commandError: { code: ErrorCode.ROUND_NOT_VOTING, message: describeError(ErrorCode.ROUND_NOT_VOTING) },
    });

    connection.dismissCommandError();
    expect(connection.getState().commandError).toBeNull();
  });

  it("sends round commands with request ids", () => {
    const { connection, socket } = connectedResume();
    connection.startRound("Checkout");
    expect(socket.lastSent()).toMatchObject({ type: "round.start", payload: { title: "Checkout" } });
    connection.revealRound();
    expect(socket.lastSent()).toMatchObject({ type: "round.reveal", payload: {} });
    connection.cancelRound();
    expect(socket.lastSent()).toMatchObject({ type: "round.cancel", payload: {} });
    connection.rename("Alicia");
    expect(socket.lastSent()).toMatchObject({ type: "participant.rename", payload: { displayName: "Alicia" } });
    expect(new Set(socket.sent.map((message) => message.requestId)).size).toBe(socket.sent.length);
    expect(connection.getState().inFlight).toEqual(["round.start", "round.reveal", "round.cancel", "participant.rename"]);
  });

  it("does not send commands while disconnected", () => {
    const { connection, socket } = connectedResume();
    socket.serverClose(1006);
    connection.castVote("5");
    connection.startRound(null);
    expect(socket.sent).toHaveLength(1);
    expect(connection.getState().pendingVote).toBeNull();
  });

  it("clears the stored session when leaving and returns to the join form on request", () => {
    const { connection, socket } = connectedResume();
    connection.leave();
    socket.emit("command.ack", { requestId: socket.lastSent().requestId, success: true });
    expect(sessionStore.load(ROOM_CODE)).toBeNull();

    socket.serverClose(CloseCode.LEFT_ROOM);
    expect(connection.getState()).toMatchObject({ status: "closed", closedReason: "left" });

    connection.showJoinForm();
    expect(connection.getState()).toMatchObject({ status: "idle", closedReason: null, room: null });
  });

  it("ignores malformed server messages", () => {
    const { connection, socket } = connectedResume();
    const before = connection.getState();
    socket.onmessage?.({ data: "not json" });
    socket.onmessage?.({ data: JSON.stringify({ version: 99, type: "room.snapshot", payload: {} }) });
    expect(connection.getState()).toBe(before);
  });

  it("stops cleanly and ignores events from the detached socket", () => {
    const { connection, socket } = connectedResume();
    connection.stop();
    expect(socket.closedWith?.code).toBe(CloseCode.NORMAL);
    expect(connection.getState().status).toBe("reconnecting");
    expect(socket.onmessage).toBeNull();

    connection.start();
    vi.advanceTimersByTime(0);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});

describe("createRoom", () => {
  const request = { displayName: "Alice", password: null };

  it("posts without credentials or referrer and parses the response", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ roomCode: ROOM_CODE, participantId: "p1", reconnectToken: "t1", websocketUrl: "/ws" }, { status: 201 }),
    );
    const response = await createRoom(request, { endpoint: "http://realtime.test/v1/rooms", fetch: fetchMock });

    expect(response.roomCode).toBe(ROOM_CODE);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://realtime.test/v1/rooms",
      expect.objectContaining({ method: "POST", credentials: "omit", referrerPolicy: "no-referrer" }),
    );
  });

  it("maps error responses and the retry-after header", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        { error: { code: ErrorCode.RATE_LIMITED, message: "slow down" } },
        { status: 429, headers: { "retry-after": "30" } },
      ),
    );
    const error = await createRoom(request, { endpoint: "http://x", fetch: fetchMock }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CreateRoomError);
    expect(error).toMatchObject({
      code: ErrorCode.RATE_LIMITED,
      message: describeError(ErrorCode.RATE_LIMITED),
      retryAfterSeconds: 30,
    });
  });

  it("reports network failures and malformed responses", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(createRoom(request, { endpoint: "http://x", fetch: offline })).rejects.toMatchObject({
      code: "NETWORK_ERROR",
    });

    const malformed = vi.fn(async () => Response.json({ roomCode: 1 }, { status: 201 }));
    await expect(createRoom(request, { endpoint: "http://x", fetch: malformed })).rejects.toMatchObject({
      code: ErrorCode.INTERNAL_ERROR,
    });
  });
});
