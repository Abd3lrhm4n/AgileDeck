type LogFields = Record<string, string | number | boolean | null | undefined>;

/**
 * Structured operational log line. Callers must never pass room codes, reconnect tokens,
 * passwords, the HMAC secret, or unrevealed vote values.
 */
export function logEvent(event: string, fields: LogFields = {}): void {
  console.log(JSON.stringify({ event, ...fields }));
}

/** Redacts the room-code path segment so raw codes never reach logs or traces. */
export function redactPath(pathname: string): string {
  return pathname.replace(/^\/v1\/rooms\/[^/]+/u, "/v1/rooms/:roomCode");
}
