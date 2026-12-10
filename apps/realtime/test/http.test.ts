import { DEFAULT_DECK, ROOM_CODE_PATTERN, createRoomResponseSchema, httpErrorResponseSchema } from "@scrum-poker/contracts";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE_URL, ORIGIN, createAndConnect, createRoomRequest } from "./helpers";

async function errorCodeOf(response: Response): Promise<string> {
  return httpErrorResponseSchema.parse(await response.json()).error.code;
}

describe("POST /v1/rooms", () => {
  it("creates a room and returns the raw code only to the creator", async () => {
    const response = await createRoomRequest({ displayName: "Alice", password: null });
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);

    const body = createRoomResponseSchema.parse(await response.json());
    expect(body.roomCode).toMatch(ROOM_CODE_PATTERN);
    expect(body.websocketUrl).toBe(`wss://realtime.test/v1/rooms/${body.roomCode}/socket`);
    expect(body.reconnectToken.length).toBeGreaterThanOrEqual(43);
  });

  it("uses the default deck unless a valid custom deck is supplied", async () => {
    const standard = await createAndConnect();
    expect(standard.creator.snapshot.room.deckValues).toEqual(DEFAULT_DECK);
    expect(standard.creator.snapshot.room.passwordRequired).toBe(false);
    standard.creator.socket.close();

    const custom = await createAndConnect({ deckValues: ["XS", "S", "M"], password: "pw-for-room" });
    expect(custom.creator.snapshot.room.deckValues).toEqual(["XS", "S", "M"]);
    expect(custom.creator.snapshot.room.passwordRequired).toBe(true);
    custom.creator.socket.close();
  });

  it.each([
    ["missing display name", {}],
    ["blank display name", { displayName: "   " }],
    ["display name too long", { displayName: "x".repeat(25) }],
    ["control characters", { displayName: "bad\u0007name" }],
    ["duplicate deck values", { displayName: "A", deckValues: ["1", "1"] }],
    ["deck too small", { displayName: "A", deckValues: ["1"] }],
    ["password too long", { displayName: "A", password: "p".repeat(129) }],
  ])("rejects invalid input: %s", async (_label, body) => {
    const response = await createRoomRequest(body);
    expect(response.status).toBe(400);
    expect(await errorCodeOf(response)).toBe("INVALID_MESSAGE");
  });

  it("rejects malformed JSON and oversized bodies", async () => {
    const malformed = await createRoomRequest("{not json");
    expect(malformed.status).toBe(400);
    const oversized = await createRoomRequest({ displayName: "A", padding: "x".repeat(17 * 1024) });
    expect(oversized.status).toBe(413);
  });

  it("rejects disallowed origins", async () => {
    const response = await createRoomRequest({ displayName: "A" }, { Origin: "https://evil.example" });
    expect(response.status).toBe(403);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("rate-limits room creation per source", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const response = await createRoomRequest({ displayName: "Spammer" }, { "CF-Connecting-IP": "198.51.100.77" });
      statuses.push(response.status);
      if (response.status === 429) {
        expect(response.headers.get("Retry-After")).toBe("60");
        expect(await errorCodeOf(response)).toBe("RATE_LIMITED");
      } else {
        await response.body?.cancel();
      }
    }
    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });
});

describe("HTTP routing and CORS", () => {
  it("answers preflight only for allowed origins", async () => {
    const allowed = await exports.default.fetch(`${BASE_URL}/v1/rooms`, {
      method: "OPTIONS",
      headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(allowed.headers.get("Access-Control-Allow-Methods")).toContain("POST");

    const denied = await exports.default.fetch(`${BASE_URL}/v1/rooms`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
    });
    expect(denied.status).toBe(403);
  });

  it("returns 405, 404 and health responses", async () => {
    expect((await exports.default.fetch(`${BASE_URL}/v1/rooms`)).status).toBe(405);
    expect((await exports.default.fetch(`${BASE_URL}/nope`)).status).toBe(404);
    const health = await exports.default.fetch(`${BASE_URL}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
  });

  it("requires a WebSocket upgrade and an allowed origin on the socket route", async () => {
    const plain = await exports.default.fetch(`${BASE_URL}/v1/rooms/AAAAAAAAAA/socket`, { headers: { Origin: ORIGIN } });
    expect(plain.status).toBe(426);
    const evil = await exports.default.fetch(`${BASE_URL}/v1/rooms/AAAAAAAAAA/socket`, {
      headers: { Upgrade: "websocket", Origin: "https://evil.example" },
    });
    expect(evil.status).toBe(403);
    const post = await exports.default.fetch(`${BASE_URL}/v1/rooms/AAAAAAAAAA/socket`, { method: "POST" });
    expect(post.status).toBe(405);
  });
});
