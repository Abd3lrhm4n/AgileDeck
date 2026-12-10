import type { ErrorCode } from "@scrum-poker/contracts";
import { publicMessage } from "../shared/errors";

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export function jsonResponse(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...headers } });
}

export function errorResponse(
  code: ErrorCode,
  status: number,
  headers: Record<string, string> = {},
  message: string = publicMessage(code),
): Response {
  return jsonResponse({ error: { code, message } }, status, headers);
}

/** Best-effort coarse source signal for rate-limit keys. Never logged. */
export function sourceKey(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}
