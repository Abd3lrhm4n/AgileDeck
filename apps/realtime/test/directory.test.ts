import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { roomObjectName } from "../src/security/room-code";
import { codeHashOf, createRoom, directoryStub, roomStub, sql } from "./helpers";

function randomHash(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomCode(): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 10);
}

function registration(codeHash: string) {
  return runInDurableObject(directoryStub(), (_instance, state) =>
    state.storage.sql
      .exec<{ codeHash: string; roomObjectId: string; status: string; reservationExpiresAt: number | null }>(
        "SELECT codeHash, roomObjectId, status, reservationExpiresAt FROM RoomRegistration WHERE codeHash = ?",
        codeHash,
      )
      .toArray()[0],
  );
}

function expireReservation(codeHash: string) {
  return runInDurableObject(directoryStub(), (_instance, state) => {
    state.storage.sql.exec("UPDATE RoomRegistration SET reservationExpiresAt = ? WHERE codeHash = ?", Date.now() - 1, codeHash);
  });
}

describe("room directory", () => {
  it("reserves a code hash once and activates it", async () => {
    const directory = directoryStub();
    const hash = randomHash();
    expect(await directory.reserve(hash, "room-a")).toBe(true);
    expect(await directory.reserve(hash, "room-b")).toBe(false);
    expect(await directory.isActive(hash)).toBe(false);

    expect(await directory.activate(hash)).toBe(true);
    expect(await directory.activate(hash)).toBe(true);
    expect(await directory.isActive(hash)).toBe(true);
    expect(await directory.reserve(hash, "room-c")).toBe(false);

    const row = await registration(hash);
    expect(row).toMatchObject({ roomObjectId: "room-a", status: "active", reservationExpiresAt: null });
  });

  it("releases only reservations, never active registrations", async () => {
    const directory = directoryStub();
    const reserved = randomHash();
    await directory.reserve(reserved, "room-a");
    await directory.release(reserved);
    expect(await registration(reserved)).toBeUndefined();
    expect(await directory.reserve(reserved, "room-b")).toBe(true);

    const active = randomHash();
    await directory.reserve(active, "room-a");
    await directory.activate(active);
    await directory.release(active);
    expect(await directory.isActive(active)).toBe(true);
  });

  it("refuses to activate an expired reservation", async () => {
    const directory = directoryStub();
    const hash = randomHash();
    await directory.reserve(hash, "room-a");
    await expireReservation(hash);
    expect(await directory.activate(hash)).toBe(false);
    expect(await directory.isActive(hash)).toBe(false);
  });

  it("unregisters only the matching room object", async () => {
    const directory = directoryStub();
    const hash = randomHash();
    await directory.reserve(hash, "room-a");
    await directory.activate(hash);
    await directory.unregister(hash, "room-other");
    expect(await directory.isActive(hash)).toBe(true);
    await directory.unregister(hash, "room-a");
    expect(await directory.isActive(hash)).toBe(false);
    await directory.unregister(hash, "room-a");
    expect(await directory.reserve(hash, "room-b")).toBe(true);
  });

  it("cleans up abandoned reservations and their partially initialized rooms", async () => {
    const roomCode = randomCode();
    const hash = await codeHashOf(roomCode);
    const roomId = env.ROOMS.idFromName(roomObjectName(roomCode));
    const directory = directoryStub();
    expect(await directory.reserve(hash, roomId.toString())).toBe(true);
    await roomStub(roomCode).initialize({ codeHash: hash, displayName: "Ghost", password: null, deckValues: ["1", "2"] });
    expect(await sql(roomCode, "SELECT id FROM Room")).toHaveLength(1);

    await expireReservation(hash);
    expect(await runDurableObjectAlarm(directory)).toBe(true);

    expect(await registration(hash)).toBeUndefined();
    expect(await sql(roomCode, "SELECT id FROM Room")).toHaveLength(0);
    expect(await sql(roomCode, "SELECT id FROM Participant")).toHaveLength(0);
  });

  it("stores only the keyed hash of the room code", async () => {
    const room = await createRoom({ password: "hunter2-hunter2" });
    const hash = await codeHashOf(room.roomCode);
    const row = await registration(hash);
    expect(row?.status).toBe("active");

    const directoryDump = await runInDurableObject(directoryStub(), (_instance, state) =>
      JSON.stringify(state.storage.sql.exec("SELECT * FROM RoomRegistration").toArray()),
    );
    expect(directoryDump).not.toContain(room.roomCode);

    const [roomRow] = await sql<{ directoryCodeHash: string; passwordHash: string; passwordSalt: string }>(
      room.roomCode,
      "SELECT directoryCodeHash, passwordHash, passwordSalt FROM Room",
    );
    expect(roomRow?.directoryCodeHash).toBe(hash);
    const roomDump = JSON.stringify(await sql(room.roomCode, "SELECT * FROM Room"));
    expect(roomDump).not.toContain(room.roomCode);
    expect(roomDump).not.toContain("hunter2-hunter2");
    const participantDump = JSON.stringify(await sql(room.roomCode, "SELECT * FROM Participant"));
    expect(participantDump).not.toContain(room.reconnectToken);
  });

  it("backs off after failed reservation cleanup instead of retrying an expired deadline immediately", async () => {
    const directory = directoryStub();
    const hash = randomHash();
    // An invalid object ID deterministically makes the cleanup RPC fail.
    await directory.reserve(hash, "invalid-object-id");
    try {
      await expireReservation(hash);
      const before = Date.now();

      expect(await runDurableObjectAlarm(directory)).toBe(true);

      expect(await registration(hash)).toBeDefined();
      const alarm = await runInDurableObject(directory, (_instance, state) => state.storage.getAlarm());
      expect(alarm).toBeGreaterThanOrEqual(before + 30_000);
      expect(alarm).toBeLessThanOrEqual(Date.now() + 30_000);
    } finally {
      await directory.release(hash);
    }
  });
});
