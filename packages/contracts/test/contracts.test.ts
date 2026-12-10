import { describe, expect, it } from "vitest";
import {
  ErrorCode,
  createRoomRequestSchema,
  displayNameSchema,
  isValidRoomCode,
  parseClientEvent,
  parseServerEvent,
} from "../src/index";

const envelope = (type: string, payload: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, type, payload, ...extra });

describe("room code validation", () => {
  it("accepts exactly 10 URL-safe characters and is case-sensitive", () => {
    expect(isValidRoomCode("7K2m9_Qx4P")).toBe(true);
    expect(isValidRoomCode("abcdefghij")).toBe(true);
    expect(isValidRoomCode("ABCDEFGHIJ")).toBe(true);
    expect(isValidRoomCode("-_-_-_-_-_")).toBe(true);
  });

  it("rejects wrong lengths and characters", () => {
    expect(isValidRoomCode("7K2m9_Qx4")).toBe(false);
    expect(isValidRoomCode("7K2m9_Qx4PP")).toBe(false);
    expect(isValidRoomCode("7K2m9_Qx4!")).toBe(false);
    expect(isValidRoomCode("7K2m9 Qx4P")).toBe(false);
    expect(isValidRoomCode(1234567890)).toBe(false);
  });
});

describe("display names", () => {
  it("trims and collapses whitespace", () => {
    expect(displayNameSchema.parse("  Alex   Smith ")).toBe("Alex Smith");
  });

  it("counts visible characters, not UTF-16 units", () => {
    const family = "👨‍👩‍👧‍👦";
    expect(displayNameSchema.parse(family.repeat(24))).toBe(family.repeat(24));
    expect(displayNameSchema.safeParse(family.repeat(25)).success).toBe(false);
  });

  it("rejects empty, overlong, and control-character names", () => {
    expect(displayNameSchema.safeParse("   ").success).toBe(false);
    expect(displayNameSchema.safeParse("a".repeat(25)).success).toBe(false);
    expect(displayNameSchema.safeParse("bad\u0000name").success).toBe(false);
    expect(displayNameSchema.safeParse("evil\u202Eeman").success).toBe(false);
  });
});

describe("parseClientEvent", () => {
  it("parses a valid vote", () => {
    const result = parseClientEvent(envelope("vote.cast", { value: "8" }, { requestId: "r1" }));
    expect(result).toEqual({
      ok: true,
      event: { version: 1, type: "vote.cast", requestId: "r1", payload: { value: "8" } },
    });
  });

  it("rejects unsupported versions with requestId correlation", () => {
    const result = parseClientEvent(JSON.stringify({ version: 2, type: "vote.cast", requestId: "r2", payload: {} }));
    expect(result).toMatchObject({ ok: false, code: ErrorCode.UNSUPPORTED_PROTOCOL_VERSION, requestId: "r2" });
  });

  it("rejects malformed JSON, unknown types, and missing required fields", () => {
    expect(parseClientEvent("{nope")).toMatchObject({ ok: false, code: ErrorCode.INVALID_MESSAGE });
    expect(parseClientEvent(envelope("room.close", {}))).toMatchObject({ ok: false, code: ErrorCode.INVALID_MESSAGE });
    expect(parseClientEvent(envelope("moderator.transfer", {}))).toMatchObject({ ok: false });
    expect(parseClientEvent(envelope("vote.cast", {}))).toMatchObject({ ok: false, code: ErrorCode.INVALID_MESSAGE });
    expect(parseClientEvent(JSON.stringify({ type: "vote.cast", payload: { value: "1" } }))).toMatchObject({
      ok: false,
      code: ErrorCode.INVALID_MESSAGE,
    });
  });

  it("ignores unknown optional payload fields", () => {
    const result = parseClientEvent(envelope("vote.cast", { value: "3", extra: true }));
    expect(result).toMatchObject({ ok: true, event: { payload: { value: "3" } } });
    if (result.ok) expect(result.event.payload).not.toHaveProperty("extra");
  });

  it("rejects messages above 16 KB", () => {
    const big = envelope("vote.cast", { value: "1", padding: "x".repeat(17 * 1024) });
    expect(parseClientEvent(big)).toMatchObject({ ok: false, code: ErrorCode.INVALID_MESSAGE });
  });

  it("rejects binary frames", () => {
    expect(parseClientEvent(new ArrayBuffer(4))).toMatchObject({ ok: false, code: ErrorCode.INVALID_MESSAGE });
  });

  it("never echoes secret values in validation errors", () => {
    const result = parseClientEvent(
      envelope("session.join", { displayName: "", password: "super-secret-password" }),
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("super-secret-password");
  });

  it("defaults empty payloads and normalizes round titles", () => {
    expect(parseClientEvent(JSON.stringify({ version: 1, type: "round.reveal" }))).toMatchObject({
      ok: true,
      event: { payload: {} },
    });
    expect(parseClientEvent(envelope("round.start", { title: "  Story  42 " }))).toMatchObject({
      ok: true,
      event: { payload: { title: "Story 42" } },
    });
    expect(parseClientEvent(envelope("round.start", {}))).toMatchObject({ ok: true, event: { payload: { title: null } } });
  });

  it("treats an empty join password as no password", () => {
    expect(parseClientEvent(envelope("session.join", { displayName: "Sam", password: "" }))).toMatchObject({
      ok: true,
      event: { payload: { displayName: "Sam", password: null } },
    });
  });
});

describe("createRoomRequestSchema", () => {
  it("accepts a minimal request and rejects duplicate deck values", () => {
    expect(createRoomRequestSchema.parse({ displayName: "Alex" })).toEqual({
      displayName: "Alex",
      password: null,
    });
    expect(createRoomRequestSchema.safeParse({ displayName: "Alex", deckValues: ["1", "1"] }).success).toBe(false);
  });
});

describe("parseServerEvent", () => {
  it("validates server events", () => {
    const ok = parseServerEvent(
      JSON.stringify({ version: 1, type: "vote.progress", payload: { roundId: "r", eligibleCount: 3, submittedCount: 1 } }),
    );
    expect(ok.ok).toBe(true);
    expect(parseServerEvent(JSON.stringify({ version: 1, type: "nope", payload: {} })).ok).toBe(false);
  });
});
