import { randomBytes, timingSafeEqualStrings, toBase64Url, toHex, utf8 } from "./encoding";

/** 32 random bytes = 256 bits of entropy, encoded as 43 base64url characters. */
export function generateReconnectToken(): string {
  return toBase64Url(randomBytes(32));
}

/**
 * A fast hash is appropriate: the token is a high-entropy random secret, not a human-chosen password.
 */
export async function hashReconnectToken(token: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", utf8(token)));
}

export async function reconnectTokenMatches(token: string, storedHash: string | null): Promise<boolean> {
  if (!storedHash) return false;
  return timingSafeEqualStrings(await hashReconnectToken(token), storedHash);
}
