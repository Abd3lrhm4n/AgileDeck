import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from "@scrum-poker/contracts";

/**
 * Generates a 10-character room code with 60 bits of entropy using a CSPRNG.
 * The alphabet has exactly 64 symbols, so `byte & 63` maps each byte uniformly (256 is divisible by 64).
 */
export function generateRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = "";
  for (const byte of bytes) code += ROOM_CODE_ALPHABET[byte & 63];
  return code;
}

/** Deterministic Durable Object name for a case-sensitive room code. */
export function roomObjectName(roomCode: string): string {
  return `room:${roomCode}`;
}
