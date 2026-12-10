import type { RoomDirectoryDurableObject } from "./directory/room-directory-durable-object";
import type { RoomDurableObject } from "./rooms/room-durable-object";

export interface Env {
  ROOMS: DurableObjectNamespace<RoomDurableObject>;
  ROOM_DIRECTORY: DurableObjectNamespace<RoomDirectoryDurableObject>;
  /** HMAC key for room-code hashes. Must be identical across all environments sharing a directory. */
  ROOM_CODE_HASH_SECRET: string;
  /** Comma-separated list of allowed browser origins; `*` allows any origin (development only). */
  ALLOWED_ORIGINS?: string;
  ROOM_CAPACITY?: string;
  EMPTY_ROOM_RETENTION_MS?: string;
  HANDSHAKE_TIMEOUT_MS?: string;
  RESERVATION_TTL_MS?: string;
  CREATE_ROOM_LIMITER?: RateLimit;
  ROOM_LOOKUP_LIMITER?: RateLimit;
  PASSWORD_FAILURE_LIMITER?: RateLimit;
}

type AppEnv = Env;

declare global {
  namespace Cloudflare {
    interface Env extends AppEnv {}
  }
}
