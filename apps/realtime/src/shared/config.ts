import { DEFAULT_DECK } from "@scrum-poker/contracts";
import type { Env } from "../env";

export const DEFAULT_ROOM_CAPACITY = 20;
export const DEFAULT_EMPTY_ROOM_RETENTION_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
export const DEFAULT_RESERVATION_TTL_MS = 60_000;
/** Retry interval when an expired room cannot unregister from the directory yet. */
export const UNREGISTER_RETRY_MS = 60_000;
export const MAX_ROOM_CODE_ATTEMPTS = 5;

export interface RuntimeConfig {
  roomCapacity: number;
  emptyRoomRetentionMs: number;
  handshakeTimeoutMs: number;
  reservationTtlMs: number;
  defaultDeck: readonly string[];
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function readConfig(env: Partial<Env>): RuntimeConfig {
  return {
    roomCapacity: positiveInt(env.ROOM_CAPACITY, DEFAULT_ROOM_CAPACITY),
    emptyRoomRetentionMs: positiveInt(env.EMPTY_ROOM_RETENTION_MS, DEFAULT_EMPTY_ROOM_RETENTION_MS),
    handshakeTimeoutMs: positiveInt(env.HANDSHAKE_TIMEOUT_MS, DEFAULT_HANDSHAKE_TIMEOUT_MS),
    reservationTtlMs: positiveInt(env.RESERVATION_TTL_MS, DEFAULT_RESERVATION_TTL_MS),
    defaultDeck: DEFAULT_DECK,
  };
}
