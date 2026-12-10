import {
  type ClientEventInput,
  type CreateRoomResponse,
  type ServerEvent,
  type ServerEventOf,
  type ServerEventType,
  parseServerEvent,
} from "@scrum-poker/contracts";
import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { hashRoomCode } from "../src/security/hmac";
import { roomObjectName } from "../src/security/room-code";

export const BASE_URL = "https://realtime.test";
export const ORIGIN = "http://localhost:3000";

let ipCounter = 0;
/** A distinct coarse source per call, so edge rate limits do not interfere between tests. */
export function uniqueIp(): string {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

export async function createRoomRequest(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return exports.default.fetch(`${BASE_URL}/v1/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": uniqueIp(), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export async function createRoom(
  body: { displayName?: string; password?: string | null; deckValues?: string[] } = {},
): Promise<CreateRoomResponse> {
  const response = await createRoomRequest({ displayName: "Creator", ...body });
  if (response.status !== 201) throw new Error(`createRoom failed: ${response.status} ${await response.text()}`);
  return (await response.json()) as CreateRoomResponse;
}

export function roomStub(roomCode: string) {
  return env.ROOMS.get(env.ROOMS.idFromName(roomObjectName(roomCode)));
}

export function directoryStub() {
  return env.ROOM_DIRECTORY.get(env.ROOM_DIRECTORY.idFromName("directory"));
}

export function codeHashOf(roomCode: string): Promise<string> {
  return hashRoomCode(env.ROOM_CODE_HASH_SECRET, roomCode);
}

export interface CloseInfo {
  code: number;
  reason: string;
}

/** Client-side WebSocket wrapper with a buffered, awaitable message queue. */
export class TestSocket {
  private readonly buffer: ServerEvent[] = [];
  /** Every event ever received, including consumed ones. */
  readonly history: ServerEvent[] = [];
  private readonly waiters: Array<() => void> = [];
  readonly closed: Promise<CloseInfo>;
  private isClosed = false;

  constructor(readonly ws: WebSocket) {
    ws.accept();
    ws.addEventListener("message", (event) => {
      const parsed = parseServerEvent(event.data);
      if (!parsed.ok) throw new Error(`Invalid server event: ${String(event.data)}`);
      this.buffer.push(parsed.event);
      this.history.push(parsed.event);
      this.notify();
    });
    this.closed = new Promise((resolve) => {
      ws.addEventListener("close", (event) => {
        this.isClosed = true;
        this.notify();
        resolve({ code: event.code, reason: event.reason });
      });
    });
  }

  private notify(): void {
    for (const waiter of this.waiters.splice(0)) waiter();
  }

  send(event: ClientEventInput | Record<string, unknown>): void {
    this.ws.send(JSON.stringify(event));
  }

  sendRaw(data: string | ArrayBuffer): void {
    this.ws.send(data);
  }

  command(type: ClientEventInput["type"], payload: Record<string, unknown> = {}, requestId?: string): void {
    this.send({ version: 1, type, payload, ...(requestId ? { requestId } : {}) } as ClientEventInput);
  }

  /** Resolves with (and consumes) the first buffered or future event of `type` matching `predicate`. */
  async next<T extends ServerEventType>(
    type: T,
    predicate: (event: ServerEventOf<T>) => boolean = () => true,
    timeoutMs = 4000,
  ): Promise<ServerEventOf<T>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.buffer.findIndex((event) => event.type === type && predicate(event as ServerEventOf<T>));
      if (index >= 0) return this.buffer.splice(index, 1)[0] as ServerEventOf<T>;
      const remaining = deadline - Date.now();
      if (remaining <= 0 || this.isClosed) {
        throw new Error(
          `Timed out waiting for ${type}; buffered: ${this.buffer.map((event) => event.type).join(", ") || "none"}${this.isClosed ? " (socket closed)" : ""}`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Asserts that no event of `type` arrives within `ms`. */
  async expectNone(type: ServerEventType, ms = 250): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
    const found = this.buffer.find((event) => event.type === type);
    if (found) throw new Error(`Unexpected ${type}: ${JSON.stringify(found)}`);
  }

  received(): readonly ServerEvent[] {
    return this.buffer;
  }

  clear(): void {
    this.buffer.length = 0;
  }

  close(code = 1000): void {
    try {
      this.ws.close(code, "client closing");
    } catch {
      // already closed
    }
  }
}

export async function openSocket(roomCode: string, headers: Record<string, string> = {}): Promise<TestSocket> {
  const response = await exports.default.fetch(`${BASE_URL}/v1/rooms/${roomCode}/socket`, {
    headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": uniqueIp(), ...headers },
  });
  if (response.status !== 101 || !response.webSocket) {
    throw new Error(`WebSocket upgrade failed: ${response.status} ${await response.text()}`);
  }
  return new TestSocket(response.webSocket);
}

export interface Session {
  socket: TestSocket;
  participantId: string;
  reconnectToken: string;
  snapshot: ServerEventOf<"room.snapshot">["payload"];
}

export async function joinRoom(roomCode: string, displayName: string, password: string | null = null): Promise<Session> {
  const socket = await openSocket(roomCode);
  socket.command("session.join", { displayName, password });
  const ready = await socket.next("session.ready");
  const snapshot = await socket.next("room.snapshot");
  if (!ready.payload.reconnectToken) throw new Error("join did not return a reconnect token");
  return { socket, participantId: ready.payload.participantId, reconnectToken: ready.payload.reconnectToken, snapshot: snapshot.payload };
}

export async function resumeSession(roomCode: string, participantId: string, reconnectToken: string): Promise<Session> {
  const socket = await openSocket(roomCode);
  socket.command("session.resume", { participantId, reconnectToken });
  const ready = await socket.next("session.ready");
  const snapshot = await socket.next("room.snapshot");
  return { socket, participantId: ready.payload.participantId, reconnectToken, snapshot: snapshot.payload };
}

/** Creates a room and connects its creator via `session.resume`, as the browser does. */
export async function createAndConnect(
  body: { displayName?: string; password?: string | null; deckValues?: string[] } = {},
): Promise<{ room: CreateRoomResponse; creator: Session }> {
  const room = await createRoom(body);
  const creator = await resumeSession(room.roomCode, room.participantId, room.reconnectToken);
  return { room, creator };
}

export function sql<T extends Record<string, SqlStorageValue>>(roomCode: string, query: string, ...params: SqlStorageValue[]) {
  return runInDurableObject(roomStub(roomCode), (_instance, state) => state.storage.sql.exec<T>(query, ...params).toArray());
}

export async function waitUntil(check: () => Promise<boolean>, timeoutMs = 4000, message = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${message}`);
}
