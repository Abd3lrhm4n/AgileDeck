const DEFAULT_REALTIME_URL = "http://localhost:8787";

/** Public base URL of the Realtime Worker. `NEXT_PUBLIC_*` values are inlined at build time. */
export const REALTIME_URL = process.env.NEXT_PUBLIC_REALTIME_URL || DEFAULT_REALTIME_URL;

export function createRoomEndpoint(base: string = REALTIME_URL): string {
  return new URL("/v1/rooms", base).toString();
}

export function roomSocketUrl(roomCode: string, base: string = REALTIME_URL): string {
  const url = new URL(`/v1/rooms/${encodeURIComponent(roomCode)}/socket`, base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}
