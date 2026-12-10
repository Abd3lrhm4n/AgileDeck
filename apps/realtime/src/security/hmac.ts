import { toHex, utf8 } from "./encoding";

const keyCache = new Map<string, Promise<CryptoKey>>();

function importHmacKey(secret: string): Promise<CryptoKey> {
  let key = keyCache.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keyCache.set(secret, key);
  }
  return key;
}

export class MissingSecretError extends Error {
  constructor() {
    super("ROOM_CODE_HASH_SECRET is not configured.");
    this.name = "MissingSecretError";
  }
}

/** Keyed hash of the exact, case-sensitive room code: HMAC-SHA-256(ROOM_CODE_HASH_SECRET, roomCode). */
export async function hashRoomCode(secret: string | undefined, roomCode: string): Promise<string> {
  if (!secret || secret.length < 32) throw new MissingSecretError();
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, utf8(roomCode));
  return toHex(signature);
}
