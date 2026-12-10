import {
  type CreateRoomResponse,
  DEFAULT_DECK,
  ErrorCode,
  MAX_MESSAGE_BYTES,
  createRoomRequestSchema,
} from "@scrum-poker/contracts";
import { getDirectory } from "../directory/directory-client";
import type { Env } from "../env";
import { MissingSecretError, hashRoomCode } from "../security/hmac";
import { generateRoomCode, roomObjectName } from "../security/room-code";
import { MAX_ROOM_CODE_ATTEMPTS } from "../shared/config";
import { logEvent } from "../shared/log";
import { corsHeaders, isOriginAllowed } from "./cors";
import { errorResponse, jsonResponse, sourceKey } from "./responses";

export function websocketUrlFor(requestUrl: string, roomCode: string): string {
  const url = new URL(requestUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `/v1/rooms/${roomCode}/socket`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

async function readJsonBody(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; status: number }> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_MESSAGE_BYTES) return { ok: false, status: 413 };
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_MESSAGE_BYTES) return { ok: false, status: 413 };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400 };
  }
}

/**
 * POST /v1/rooms. Reserves a random code hash in the directory, initializes the Room Durable Object
 * with the hash (never the raw code), then activates the reservation. Any failure releases the
 * reservation so no code stays permanently reserved.
 */
export async function handleCreateRoom(request: Request, env: Env): Promise<Response> {
  const cors = corsHeaders(request, env);
  const origin = request.headers.get("Origin");
  if (origin && !isOriginAllowed(origin, env)) return errorResponse(ErrorCode.INVALID_MESSAGE, 403, {}, "Origin not allowed.");

  if (env.CREATE_ROOM_LIMITER) {
    const { success } = await env.CREATE_ROOM_LIMITER.limit({ key: `create:${sourceKey(request)}` });
    if (!success) return errorResponse(ErrorCode.RATE_LIMITED, 429, { ...cors, "Retry-After": "60" });
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return errorResponse(ErrorCode.INVALID_MESSAGE, body.status, cors, body.status === 413 ? "Request is too large." : undefined);
  }
  const parsed = createRoomRequestSchema.safeParse(body.value);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.join(".") || "body";
    return errorResponse(ErrorCode.INVALID_MESSAGE, 400, cors, `Invalid field: ${path}.`);
  }
  const { displayName, password } = parsed.data;
  const deckValues = parsed.data.deckValues ?? [...DEFAULT_DECK];

  try {
    const directory = getDirectory(env);
    let reserved: { roomCode: string; codeHash: string; roomId: DurableObjectId } | null = null;
    for (let attempt = 0; attempt < MAX_ROOM_CODE_ATTEMPTS && !reserved; attempt++) {
      const roomCode = generateRoomCode();
      const codeHash = await hashRoomCode(env.ROOM_CODE_HASH_SECRET, roomCode);
      const roomId = env.ROOMS.idFromName(roomObjectName(roomCode));
      if (await directory.reserve(codeHash, roomId.toString())) reserved = { roomCode, codeHash, roomId };
    }
    if (!reserved) {
      logEvent("room.create_code_exhausted");
      return errorResponse(ErrorCode.INTERNAL_ERROR, 503, cors);
    }

    const roomStub = env.ROOMS.get(reserved.roomId);
    let created: { participantId: string; reconnectToken: string };
    try {
      created = await roomStub.initialize({ codeHash: reserved.codeHash, displayName, password, deckValues });
    } catch (error) {
      logEvent("room.create_initialize_failed", { error: error instanceof Error ? error.name : "unknown" });
      await directory.release(reserved.codeHash).catch(() => undefined);
      return errorResponse(ErrorCode.INTERNAL_ERROR, 503, cors);
    }

    const activated = await directory.activate(reserved.codeHash).catch(() => false);
    if (!activated) {
      logEvent("room.create_activation_failed");
      await roomStub.discardAbandonedInitialization(reserved.codeHash).catch(() => false);
      await directory.release(reserved.codeHash).catch(() => undefined);
      return errorResponse(ErrorCode.INTERNAL_ERROR, 503, cors);
    }

    logEvent("room.created", { passwordProtected: password !== null });
    const response: CreateRoomResponse = {
      roomCode: reserved.roomCode,
      participantId: created.participantId,
      reconnectToken: created.reconnectToken,
      websocketUrl: websocketUrlFor(request.url, reserved.roomCode),
    };
    return jsonResponse(response, 201, cors);
  } catch (error) {
    if (error instanceof MissingSecretError) logEvent("config.missing_room_code_secret");
    else logEvent("room.create_failed", { error: error instanceof Error ? error.name : "unknown" });
    return errorResponse(ErrorCode.INTERNAL_ERROR, 500, cors);
  }
}
