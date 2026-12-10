import { ErrorCode } from "@scrum-poker/contracts";
import type { Env } from "./env";
import { handleCreateRoom } from "./http/create-room";
import { corsHeaders, handlePreflight } from "./http/cors";
import { errorResponse, jsonResponse } from "./http/responses";
import { handleRoomSocket } from "./http/socket-route";
import { logEvent, redactPath } from "./shared/log";

export { RoomDirectoryDurableObject } from "./directory/room-directory-durable-object";
export { RoomDurableObject } from "./rooms/room-durable-object";

const SOCKET_ROUTE = /^\/v1\/rooms\/([^/]+)\/socket$/u;

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/v1/rooms") {
        if (request.method === "OPTIONS") return handlePreflight(request, env);
        if (request.method === "POST") return await handleCreateRoom(request, env);
        return errorResponse(ErrorCode.INVALID_MESSAGE, 405, { Allow: "POST, OPTIONS", ...corsHeaders(request, env) }, "Method not allowed.");
      }

      const socketMatch = SOCKET_ROUTE.exec(url.pathname);
      if (socketMatch) {
        if (request.method !== "GET") return errorResponse(ErrorCode.INVALID_MESSAGE, 405, { Allow: "GET" }, "Method not allowed.");
        return await handleRoomSocket(request, env, socketMatch[1] ?? "");
      }

      if (url.pathname === "/health") return jsonResponse({ ok: true }, 200);
      return errorResponse(ErrorCode.INVALID_MESSAGE, 404, {}, "Not found.");
    } catch (error) {
      logEvent("http.unhandled_error", {
        path: redactPath(url.pathname),
        error: error instanceof Error ? error.name : "unknown",
      });
      return errorResponse(ErrorCode.INTERNAL_ERROR, 500);
    }
  },
} satisfies ExportedHandler<Env>;
