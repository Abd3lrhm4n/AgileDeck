import { fromBase64Url, randomBytes, timingSafeEqual, toBase64Url, utf8 } from "./encoding";

/**
 * Room password verifier using PBKDF2-HMAC-SHA-256 via Web Crypto.
 *
 * Production Cloudflare Workers reject PBKDF2 iteration counts above 100,000 (enforced by the isolate
 * limit enforcer; local workerd does not apply it), so the spec's 600,000-iteration fallback is not
 * deployable. 100,000 is the production maximum. The algorithm and parameters are encoded in
 * `passwordKdf` so verifiers can be upgraded later (for example, to Argon2id) without breaking rooms.
 */
export const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const KDF_PATTERN = /^pbkdf2-sha256:i=(\d+):v1$/u;

export function currentPasswordKdf(): string {
  return `pbkdf2-sha256:i=${PBKDF2_ITERATIONS}:v1`;
}

export interface PasswordVerifier {
  salt: string;
  hash: string;
  kdf: string;
}

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", utf8(password.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, HASH_BYTES * 8);
  return new Uint8Array(bits);
}

export async function createPasswordVerifier(password: string): Promise<PasswordVerifier> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return { salt: toBase64Url(salt), hash: toBase64Url(hash), kdf: currentPasswordKdf() };
}

export async function verifyPassword(password: string, verifier: PasswordVerifier): Promise<boolean> {
  const match = KDF_PATTERN.exec(verifier.kdf);
  if (!match) return false;
  const iterations = Number(match[1]);
  const expected = fromBase64Url(verifier.hash);
  const actual = await pbkdf2(password, fromBase64Url(verifier.salt), iterations);
  return timingSafeEqual(actual, expected);
}
