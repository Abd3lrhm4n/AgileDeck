import { DEFAULT_DECK } from "@scrum-poker/contracts";
import { describe, expect, it } from "vitest";
import { DECK_PRESETS, parseCustomDeck } from "@/lib/decks";
import { extractRoomCode, roomPath, roomShareUrl } from "@/lib/room-link";
import {
  type KeyValueStorage,
  clearSession,
  loadDisplayName,
  loadSession,
  saveDisplayName,
  saveSession,
} from "@/lib/session-storage";
import { ROOM_CODE } from "./fixtures";

class MemoryStorage implements KeyValueStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

const throwingStorage: KeyValueStorage = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
  removeItem: () => {
    throw new Error("denied");
  },
};

describe("session storage", () => {
  it("round-trips a session per room code", () => {
    const storage = new MemoryStorage();
    saveSession(ROOM_CODE, { participantId: "p1", reconnectToken: "secret" }, storage);

    expect(loadSession(ROOM_CODE, storage)).toEqual({ participantId: "p1", reconnectToken: "secret" });
    expect(loadSession("Zz3dE-6_hJ", storage)).toBeNull();

    clearSession(ROOM_CODE, storage);
    expect(loadSession(ROOM_CODE, storage)).toBeNull();
  });

  it("keeps room codes case-sensitive", () => {
    const storage = new MemoryStorage();
    saveSession(ROOM_CODE, { participantId: "p1", reconnectToken: "secret" }, storage);
    expect(loadSession(ROOM_CODE.toLowerCase(), storage)).toBeNull();
  });

  it("discards malformed entries", () => {
    const storage = new MemoryStorage();
    storage.setItem(`scrum-poker:session:${ROOM_CODE}`, JSON.stringify({ participantId: "p1" }));
    expect(loadSession(ROOM_CODE, storage)).toBeNull();
    expect(storage.items.size).toBe(0);

    storage.setItem(`scrum-poker:session:${ROOM_CODE}`, "{not json");
    expect(loadSession(ROOM_CODE, storage)).toBeNull();
  });

  it("tolerates unavailable storage", () => {
    expect(loadSession(ROOM_CODE, null)).toBeNull();
    expect(loadSession(ROOM_CODE, throwingStorage)).toBeNull();
    expect(() => saveSession(ROOM_CODE, { participantId: "p", reconnectToken: "t" }, throwingStorage)).not.toThrow();
    expect(() => clearSession(ROOM_CODE, throwingStorage)).not.toThrow();
    expect(loadDisplayName(throwingStorage)).toBe("");
    expect(() => saveDisplayName("Ann", throwingStorage)).not.toThrow();
  });

  it("remembers the display name preference", () => {
    const storage = new MemoryStorage();
    expect(loadDisplayName(storage)).toBe("");
    saveDisplayName("Ann", storage);
    expect(loadDisplayName(storage)).toBe("Ann");
  });
});

describe("room links", () => {
  it("accepts a bare code and shared URLs without changing case", () => {
    expect(extractRoomCode(`  ${ROOM_CODE} `)).toBe(ROOM_CODE);
    expect(extractRoomCode(`https://poker.example.com/room/${ROOM_CODE}`)).toBe(ROOM_CODE);
    expect(extractRoomCode(`https://poker.example.com/room/${ROOM_CODE}/?x=1#y`)).toBe(ROOM_CODE);
    expect(extractRoomCode(`/room/${ROOM_CODE}`)).toBe(ROOM_CODE);
  });

  it("rejects anything else", () => {
    expect(extractRoomCode("")).toBeNull();
    expect(extractRoomCode("short")).toBeNull();
    expect(extractRoomCode(`${ROOM_CODE}x`)).toBeNull();
    expect(extractRoomCode("Ab3dE-6_h!")).toBeNull();
    expect(extractRoomCode(`https://poker.example.com/other/${ROOM_CODE}`)).toBeNull();
  });

  it("builds paths and share URLs", () => {
    expect(roomPath(ROOM_CODE)).toBe(`/room/${ROOM_CODE}`);
    expect(roomShareUrl("https://poker.example.com", ROOM_CODE)).toBe(`https://poker.example.com/room/${ROOM_CODE}`);
  });
});

describe("decks", () => {
  it("uses the default deck for the first preset and keeps every preset valid", () => {
    expect(DECK_PRESETS[0]?.values).toEqual(DEFAULT_DECK);
    for (const preset of DECK_PRESETS) expect(parseCustomDeck(preset.values.join(",")).ok).toBe(true);
  });

  it("parses a custom deck, trimming and ignoring empty entries", () => {
    expect(parseCustomDeck(" 1, 2 ,, 3 ")).toEqual({ ok: true, values: ["1", "2", "3"] });
  });

  it("explains invalid custom decks", () => {
    expect(parseCustomDeck("1")).toEqual({ ok: false, message: "Add at least 2 card values." });
    expect(parseCustomDeck(Array.from({ length: 21 }, (_, i) => String(i)).join(","))).toEqual({
      ok: false,
      message: "Use at most 20 card values.",
    });
    expect(parseCustomDeck("1,1")).toEqual({ ok: false, message: "Deck values must be unique." });
    expect(parseCustomDeck("1,ninechars")).toEqual({
      ok: false,
      message: "Each card value must be 1–8 visible characters.",
    });
  });
});
