import { isValidRoomCode } from "@scrum-poker/contracts";

const ROOM_PATH_PATTERN = /(?:^|\/)room\/([A-Za-z0-9_-]{10})\/?$/;

/**
 * Accepts a bare room code or a shared room URL and returns the exact, case-preserved code.
 * Room codes are case-sensitive, so the input is never upper- or lower-cased.
 */
export function extractRoomCode(input: string): string | null {
  const trimmed = input.trim();
  if (isValidRoomCode(trimmed)) return trimmed;

  let path: string = input.trim();
  try {
    path = new URL(path).pathname;
  } catch {
    // Not an absolute URL; try it as a path such as "/room/<code>".
  }
  const match = ROOM_PATH_PATTERN.exec(path);
  const code = match?.[1];
  return code !== undefined && isValidRoomCode(code) ? code : null;
}

export function roomPath(roomCode: string): string {
  return `/room/${roomCode}`;
}

export function roomShareUrl(origin: string, roomCode: string): string {
  return new URL(roomPath(roomCode), origin).toString();
}
