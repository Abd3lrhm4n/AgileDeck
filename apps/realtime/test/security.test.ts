import { ROOM_CODE_ALPHABET, ROOM_CODE_PATTERN } from "@scrum-poker/contracts";
import { describe, expect, it } from "vitest";
import { MissingSecretError, hashRoomCode } from "../src/security/hmac";
import { PBKDF2_ITERATIONS, createPasswordVerifier, currentPasswordKdf, verifyPassword } from "../src/security/password";
import { generateRoomCode, roomObjectName } from "../src/security/room-code";
import { generateReconnectToken, hashReconnectToken, reconnectTokenMatches } from "../src/security/tokens";
import { fromBase64Url, timingSafeEqual, toBase64Url } from "../src/security/encoding";

const SECRET = "unit-test-secret-unit-test-secret-0123";

describe("room codes", () => {
  it("generates exactly 10 characters from the 64-character alphabet", () => {
    expect(ROOM_CODE_ALPHABET).toHaveLength(64);
    expect(new Set(ROOM_CODE_ALPHABET).size).toBe(64);
    for (let i = 0; i < 500; i++) {
      const code = generateRoomCode();
      expect(code).toHaveLength(10);
      expect(code).toMatch(ROOM_CODE_PATTERN);
      for (const char of code) expect(ROOM_CODE_ALPHABET).toContain(char);
    }
  });

  it("uses the whole alphabet (both cases, digits, '-' and '_')", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) for (const char of generateRoomCode()) seen.add(char);
    expect(seen.size).toBe(64);
  });

  it("does not repeat codes in practice", () => {
    const codes = new Set(Array.from({ length: 5000 }, () => generateRoomCode()));
    expect(codes.size).toBe(5000);
  });

  it("derives distinct, case-sensitive object names and hashes", async () => {
    expect(roomObjectName("AbCdEfGhIj")).not.toBe(roomObjectName("abcdefghij"));
    const upper = await hashRoomCode(SECRET, "AbCdEfGhIj");
    const lower = await hashRoomCode(SECRET, "abcdefghij");
    expect(upper).not.toBe(lower);
    expect(upper).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashRoomCode(SECRET, "AbCdEfGhIj")).toBe(upper);
  });

  it("keys the hash with the secret and refuses a missing or short secret", async () => {
    const a = await hashRoomCode(SECRET, "AbCdEfGhIj");
    const b = await hashRoomCode(`${SECRET}-other`, "AbCdEfGhIj");
    expect(a).not.toBe(b);
    await expect(hashRoomCode(undefined, "AbCdEfGhIj")).rejects.toBeInstanceOf(MissingSecretError);
    await expect(hashRoomCode("short", "AbCdEfGhIj")).rejects.toBeInstanceOf(MissingSecretError);
  });
});

describe("room passwords", () => {
  it("stores a salted PBKDF2 verifier with a versioned algorithm id", async () => {
    const verifier = await createPasswordVerifier("correct horse");
    expect(verifier.kdf).toBe(currentPasswordKdf());
    expect(verifier.kdf).toBe(`pbkdf2-sha256:i=${PBKDF2_ITERATIONS}:v1`);
    expect(verifier.hash).not.toContain("correct horse");
    expect(fromBase64Url(verifier.salt)).toHaveLength(16);
    expect(fromBase64Url(verifier.hash)).toHaveLength(32);

    const again = await createPasswordVerifier("correct horse");
    expect(again.salt).not.toBe(verifier.salt);
    expect(again.hash).not.toBe(verifier.hash);
  });

  it("verifies the correct password and rejects others", async () => {
    const verifier = await createPasswordVerifier("s3cret-Pässwörd");
    expect(await verifyPassword("s3cret-Pässwörd", verifier)).toBe(true);
    expect(await verifyPassword("s3cret-passwörd", verifier)).toBe(false);
    expect(await verifyPassword("", verifier)).toBe(false);
    expect(await verifyPassword("s3cret-Pässwörd", { ...verifier, kdf: "sha256" })).toBe(false);
  });

  // Spike (spec §11.2): Argon2id is not available in Web Crypto, and production Workers reject PBKDF2
  // iteration counts above 100,000 ("Pbkdf2 failed: iteration counts above 100000 are not supported").
  // The cap is applied by the production isolate limit enforcer; local workerd does not enforce it,
  // so this test pins the configured count to the production maximum and checks it derives correctly.
  it("uses the maximum PBKDF2 iteration count production Workers allow", async () => {
    const PRODUCTION_PBKDF2_MAX = 100_000;
    expect(PBKDF2_ITERATIONS).toBe(PRODUCTION_PBKDF2_MAX);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("pw"), "PBKDF2", false, ["deriveBits"]);
    const started = Date.now();
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(16), iterations: PBKDF2_ITERATIONS },
      key,
      256,
    );
    expect(bits.byteLength).toBe(32);
    console.log(`PBKDF2-SHA-256 x${PBKDF2_ITERATIONS}: ${Date.now() - started} ms`);
  });
});

describe("reconnect tokens", () => {
  it("has at least 256 bits of entropy and is URL-safe", () => {
    const token = generateReconnectToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fromBase64Url(token)).toHaveLength(32);
    expect(generateReconnectToken()).not.toBe(token);
  });

  it("stores only a SHA-256 hash and matches in constant time", async () => {
    const token = generateReconnectToken();
    const hash = await hashReconnectToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(await reconnectTokenMatches(token, hash)).toBe(true);
    expect(await reconnectTokenMatches(`${token}x`, hash)).toBe(false);
    expect(await reconnectTokenMatches(token, null)).toBe(false);
  });

  it("encodes base64url round-trip and compares buffers safely", () => {
    const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255]);
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
    expect(timingSafeEqual(bytes, new Uint8Array(bytes))).toBe(true);
    expect(timingSafeEqual(bytes, new Uint8Array(8))).toBe(false);
    expect(timingSafeEqual(bytes, new Uint8Array(7))).toBe(false);
  });
});
