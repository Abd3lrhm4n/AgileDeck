import { CloseCode, ErrorCode, isValidRoomCode } from "@scrum-poker/contracts";
import { getDirectory } from "../directory/directory-client";
import type { Env } from "../env";
import { hashRoomCode } from "../security/hmac";
import { roomObjectName } from "../security/room-code";
import { logEvent } from "../shared/log";
import { rejectWebSocket } from "../websocket/protocol";
import { isOriginAllowed } from "./cors";
import { errorResponse, sourceKey } from "./responses";

/**
 * GET /v1/rooms/:roomCode/socket. Validates the code format, applies edge rate limits, and checks the
 * Room Directory before any Room Durable Object is invoked. Unknown codes are rejected here, so they
 * never instantiate a room object. Missing and expired rooms get the same generic response.
 */
export async function handleRoomSocket(request: Request, env: Env, roomCode: string): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse(ErrorCode.INVALID_MESSAGE, 426, {}, "Expected a WebSocket upgrade.");
  }
  const origin = request.headers.get("Origin");
  if (origin && !isOriginAllowed(origin, env)) return new Response("Origin not allowed.", { status: 403 });

  if (!isValidRoomCode(roomCode)) return rejectWebSocket(ErrorCode.INVALID_ROOM_CODE, CloseCode.ROOM_UNAVAILABLE);

  const limiter = env.ROOM_LOOKUP_LIMITER;
  if (limiter && !(await limiter.limit({ key: `lookup:source:${sourceKey(request)}` })).success) {
    return rejectWebSocket(ErrorCode.RATE_LIMITED, CloseCode.RATE_LIMITED);
  }

  let codeHash: string;
  let active: boolean;
  try {
    codeHash = await hashRoomCode(env.ROOM_CODE_HASH_SECRET, roomCode);
    if (limiter && !(await limiter.limit({ key: `lookup:code:${codeHash.slice(0, 32)}` })).success) {
      return rejectWebSocket(ErrorCode.RATE_LIMITED, CloseCode.RATE_LIMITED);
    }
    active = await getDirectory(env).isActive(codeHash);
  } catch (error) {
    logEvent("room.lookup_failed", { error: error instanceof Error ? error.name : "unknown" });
    return rejectWebSocket(ErrorCode.INTERNAL_ERROR, CloseCode.INTERNAL_ERROR);
  }
  if (!active) return rejectWebSocket(ErrorCode.ROOM_UNAVAILABLE, CloseCode.ROOM_UNAVAILABLE);

  const roomStub = env.ROOMS.get(env.ROOMS.idFromName(roomObjectName(roomCode)));
  // The forwarded URL deliberately omits the room code; the Room Durable Object never needs it.
  return roomStub.fetch(new Request("https://room.internal/socket", request));
}
