import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { describe, expect, it } from "vitest";
import roomMigrations from "../drizzle/room-migrations/migrations.js";
import { ParticipantService } from "../src/participants/participant-service";
import { MAX_COMPLETED_COMMANDS, RoomRepository } from "../src/rooms/room-repository";
import { completedCommand, roomSchema } from "../src/rooms/room-schema";
import { RoomService } from "../src/rooms/room-service";
import { type RuntimeConfig, readConfig } from "../src/shared/config";
import { isDomainError } from "../src/shared/errors";
import { VotingService } from "../src/voting/voting-service";

const DECK = ["1", "2", "3", "5", "8", "?"];
const RETENTION = 60_000;
const T0 = 1_000_000;

interface Services {
  repo: RoomRepository;
  rooms: RoomService;
  participants: ParticipantService;
  voting: VotingService;
  join(id: string, now?: number): void;
}

/** Runs `fn` against real Durable Object SQLite storage in a fresh room with creator `creator`. */
function withRoom(fn: (services: Services) => void, overrides: Partial<RuntimeConfig> = {}): Promise<void> {
  const stub = env.ROOMS.get(env.ROOMS.newUniqueId());
  return runInDurableObject(stub, (_instance, state) => {
    const repo = new RoomRepository(drizzle(state.storage, { schema: roomSchema }));
    const config: RuntimeConfig = { ...readConfig(env), roomCapacity: 4, emptyRoomRetentionMs: RETENTION, ...overrides };
    const rooms = new RoomService(repo, config);
    const participants = new ParticipantService(repo, rooms, config);
    const voting = new VotingService(repo, rooms);
    rooms.initialize({
      codeHash: "hash-1",
      deckValues: DECK,
      passwordVerifier: { salt: "salt", hash: "verifier-hash", kdf: "pbkdf2-sha256:i=100000:v1" },
      creator: { participantId: "creator", displayName: "Creator", reconnectTokenHash: "creator-token-hash" },
      now: T0,
    });
    const join = (id: string, now = T0 + 10) =>
      void participants.join({ participantId: id, displayName: id, reconnectTokenHash: `${id}-token-hash`, now });
    fn({ repo, rooms, participants, voting, join });
  });
}

function expectDomainError(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(isDomainError(error) ? error.code : error).toBe(code);
    return;
  }
  throw new Error(`Expected DomainError ${code}`);
}

const online = (...ids: string[]) => new Set(ids);

describe("room migrations", () => {
  it("adds command receipts to an existing database without losing its participants or votes", async () => {
    const stub = env.ROOMS.get(env.ROOMS.newUniqueId());
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAll();
      const db = drizzle(state.storage, { schema: roomSchema });
      await migrate(db, {
        ...roomMigrations,
        journal: { entries: roomMigrations.journal.entries.slice(0, 1) },
      });
      expect(state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'CompletedCommand'").toArray())
        .toEqual([]);
      const repo = new RoomRepository(db);
      const rooms = new RoomService(repo, readConfig(env));
      const voting = new VotingService(repo, rooms);
      rooms.initialize({
        codeHash: "existing-room",
        deckValues: DECK,
        passwordVerifier: null,
        creator: { participantId: "creator", displayName: "Creator", reconnectTokenHash: "original-token-hash" },
        now: T0,
      });
      voting.startRound("Existing round", T0 + 1, "round-1");
      voting.castVote("creator", "5", T0 + 2);

      await migrate(db, roomMigrations);
      await migrate(db, roomMigrations);

      expect(repo.getParticipant("creator")?.reconnectTokenHash).toBe("original-token-hash");
      expect(rooms.buildSnapshot("creator", online("creator"))).toMatchObject({
        myVote: "5",
        currentRound: { id: "round-1", title: "Existing round", submittedCount: 1, cards: null },
      });
      rooms.executeCommand("creator", "new-command", () => voting.castVote("creator", "8", T0 + 3));
      expect(repo.getVote("round-1", "creator")).toBe("8");
      expect(repo.hasCompletedCommand("creator", "new-command")).toBe(true);
    });
  });
});

describe("RoomService", () => {
  it("initializes the room with its creator as an ordinary participant and a retention deadline", () =>
    withRoom(({ rooms, repo }) => {
      const room = rooms.requireActiveRoom();
      expect(room).toMatchObject({ status: "active", directoryCodeHash: "hash-1", emptySinceAt: T0, expiresAt: T0 + RETENTION });
      expect(repo.listActiveParticipants().map((p) => p.id)).toEqual(["creator"]);
      expect(() =>
        rooms.initialize({
          codeHash: "hash-1",
          deckValues: DECK,
          passwordVerifier: null,
          creator: { participantId: "x", displayName: "x", reconnectTokenHash: "x" },
          now: T0,
        }),
      ).toThrow();
    }));

  it("builds snapshots without secrets, verifiers, token hashes or hidden votes", () =>
    withRoom(({ rooms, voting, join }) => {
      join("bob");
      voting.startRound("Story", T0 + 20, "round-1");
      voting.castVote("creator", "5", T0 + 30);
      voting.castVote("bob", "8", T0 + 31);

      const snapshot = rooms.buildSnapshot("bob", online("bob"));
      const serialized = JSON.stringify(snapshot);
      for (const secret of ["verifier-hash", "salt", "token-hash", "hash-1", "pbkdf2"]) {
        expect(serialized).not.toContain(secret);
      }
      expect(snapshot.room).toMatchObject({ passwordRequired: true, deckValues: DECK, capacity: 4 });
      expect(snapshot.myVote).toBe("8");
      expect(snapshot.currentRound?.cards).toBeNull();
      expect(snapshot.currentRound?.roster).toEqual([
        { participantId: "creator", hasVoted: true },
        { participantId: "bob", hasVoted: true },
      ]);
      const withoutDeck = JSON.stringify({ ...snapshot, room: { ...snapshot.room, deckValues: [] } });
      expect(withoutDeck).not.toContain('"5"');
      expect(withoutDeck).toContain('"myVote":"8"');
      expect(snapshot.participants.map((p) => [p.id, p.isOnline])).toEqual([
        ["creator", false],
        ["bob", true],
      ]);
    }));

  it("tracks occupancy and expires only when due and nobody is connected", () =>
    withRoom(({ rooms, repo, voting }) => {
      rooms.markOccupied(T0 + 5);
      expect(rooms.requireActiveRoom()).toMatchObject({ emptySinceAt: null, expiresAt: null });
      expect(rooms.expireIfDue(T0 + 10 * RETENTION, false)).toEqual({ expired: false, nextCheckAt: null });

      voting.startRound(null, T0 + 6, "round-1");
      voting.castVote("creator", "3", T0 + 7);
      const expiresAt = rooms.markEmpty(T0 + 100);
      expect(expiresAt).toBe(T0 + 100 + RETENTION);
      expect(rooms.isUnavailable(expiresAt - 1)).toBe(false);
      expect(rooms.isUnavailable(expiresAt)).toBe(true);

      expect(rooms.expireIfDue(expiresAt - 1, false)).toEqual({ expired: false, nextCheckAt: expiresAt });
      expect(rooms.expireIfDue(expiresAt, true)).toEqual({ expired: false, nextCheckAt: null });
      expect(rooms.requireActiveRoom().expiresAt).toBeNull();

      rooms.markEmpty(T0 + 200);
      expect(rooms.expireIfDue(T0 + 200 + RETENTION, false)).toEqual({ expired: true, codeHash: "hash-1" });
      expect(rooms.getRoom()).toMatchObject({ status: "expired", passwordHash: null, passwordSalt: null, currentRoundId: null });
      expect(repo.listActiveParticipants()).toEqual([]);
      expect(repo.getRound("round-1")).toBeUndefined();
      expectDomainError(() => rooms.buildSnapshot("creator", online()), "ROOM_UNAVAILABLE");
      expect(rooms.expireIfDue(T0 + 999 * RETENTION, false)).toEqual({ expired: true, codeHash: "hash-1" });
    }));

  it("replaces an expired tombstone when the same object is initialized again", () =>
    withRoom(({ rooms, repo }) => {
      rooms.expireIfDue(T0 + RETENTION, false);
      rooms.initialize({
        codeHash: "hash-2",
        deckValues: ["a", "b"],
        passwordVerifier: null,
        creator: { participantId: "new", displayName: "New", reconnectTokenHash: "new-hash" },
        now: T0 + 2 * RETENTION,
      });
      expect(rooms.requireActiveRoom()).toMatchObject({ directoryCodeHash: "hash-2", passwordHash: null });
      expect(repo.listActiveParticipants().map((p) => p.id)).toEqual(["new"]);
    }));

  it("discards an abandoned initialization only for the matching code hash", () =>
    withRoom(({ rooms }) => {
      expect(rooms.discardAbandonedInitialization("other-hash")).toBe(false);
      expect(rooms.getRoom()).toBeDefined();
      expect(rooms.discardAbandonedInitialization("hash-1")).toBe(true);
      expect(rooms.getRoom()).toBeUndefined();
      expect(rooms.discardAbandonedInitialization("hash-1")).toBe(false);
    }));

  it("rolls back business state and retry receipts together when a command fails", () =>
    withRoom(({ rooms, repo, voting }) => {
      expect(() => rooms.executeCommand("creator", "start", () => {
        voting.startRound(null, T0 + 1, "round-1");
        throw new Error("Command failed");
      })).toThrow("Command failed");
      expect(repo.getRound("round-1")).toBeUndefined();
      expect(repo.hasCompletedCommand("creator", "start")).toBe(false);

      expect(rooms.executeCommand("creator", "start", () => voting.startRound(null, T0 + 2, "round-1"))?.id)
        .toBe("round-1");
      expect(repo.hasCompletedCommand("creator", "start")).toBe(true);
    }));

  it("scopes duplicate request IDs to the participant", () =>
    withRoom(({ rooms, participants, join }) => {
      join("bob");
      rooms.executeCommand("creator", "rename", () => participants.rename("creator", "Alice", T0 + 20));
      expect(rooms.executeCommand("creator", "rename", () => participants.rename("creator", "Other", T0 + 21)))
        .toBeUndefined();
      rooms.executeCommand("bob", "rename", () => participants.rename("bob", "Robert", T0 + 22));
      expect(participants.findIfPresent("creator")?.displayName).toBe("Alice");
      expect(participants.findIfPresent("bob")?.displayName).toBe("Robert");
    }));

  it("bounds durable receipts to the most recent commands and deletes them on expiry", () =>
    withRoom(({ rooms, repo }) => {
      for (let index = 0; index <= MAX_COMPLETED_COMMANDS; index++) {
        rooms.executeCommand("creator", `command-${index}`, () => rooms.touch(T0 + index));
      }
      expect(repo.db.select().from(completedCommand).all()).toHaveLength(MAX_COMPLETED_COMMANDS);
      expect(repo.hasCompletedCommand("creator", "command-0")).toBe(false);
      expect(repo.hasCompletedCommand("creator", "command-1")).toBe(true);
      expect(repo.hasCompletedCommand("creator", `command-${MAX_COMPLETED_COMMANDS}`)).toBe(true);
      rooms.expireIfDue(T0 + RETENTION, false);
      expect(repo.db.select().from(completedCommand).all()).toEqual([]);
    }));
});

describe("ParticipantService", () => {
  it("enforces capacity atomically, counting only participants who have not left", () =>
    withRoom(({ participants, join, repo }) => {
      join("a");
      join("b");
      join("c");
      expectDomainError(() => join("d"), "ROOM_CAPACITY_REACHED");
      expect(repo.countActiveParticipants()).toBe(4);
      participants.leave("a", T0 + 50);
      join("d");
      expect(repo.countActiveParticipants()).toBe(4);
    }));

  it("distinguishes unknown and departed participants on resume and never rotates tokens", () =>
    withRoom(({ participants, join }) => {
      join("bob");
      expectDomainError(() => participants.findResumable("nobody"), "PARTICIPANT_NOT_FOUND");
      expect(participants.findResumable("bob").reconnectTokenHash).toBe("bob-token-hash");
      expectDomainError(() => participants.completeResume("bob", "wrong-hash", T0 + 20), "INVALID_RECONNECT_TOKEN");
      participants.completeResume("bob", "bob-token-hash", T0 + 20);
      expect(participants.findResumable("bob").reconnectTokenHash).toBe("bob-token-hash");

      participants.leave("bob", T0 + 30);
      expectDomainError(() => participants.findResumable("bob"), "NOT_A_ROOM_PARTICIPANT");
      expectDomainError(() => participants.completeResume("bob", "bob-token-hash", T0 + 40), "INVALID_RECONNECT_TOKEN");
      expectDomainError(() => participants.rename("bob", "Robert", T0 + 40), "NOT_A_ROOM_PARTICIPANT");
      expectDomainError(() => participants.leave("bob", T0 + 40), "NOT_A_ROOM_PARTICIPANT");
    }));

  it("renames participants", () =>
    withRoom(({ participants }) => {
      expect(participants.rename("creator", "Renamed", T0 + 1).displayName).toBe("Renamed");
      expect(participants.requireActiveParticipant("creator").displayName).toBe("Renamed");
    }));

  it("adds late joiners to a voting round and, after reveal, gives them an empty card", () =>
    withRoom(({ rooms, voting, participants, join }) => {
      voting.startRound(null, T0 + 1, "round-1");
      voting.castVote("creator", "3", T0 + 2);
      const late = participants.join({ participantId: "late", displayName: "Late", reconnectTokenHash: "h", now: T0 + 3 });
      expect(late.currentRound).toEqual({ roundId: "round-1", status: "voting", hasVoted: false });
      expect(voting.progress("round-1")).toEqual({ roundId: "round-1", eligibleCount: 2, submittedCount: 1 });
      voting.castVote("late", "5", T0 + 4);

      voting.revealRound(T0 + 5);
      join("after-reveal", T0 + 6);
      const round = rooms.buildSnapshot("after-reveal", online()).currentRound;
      expect(round?.cards).toEqual([
        { participantId: "creator", value: "3" },
        { participantId: "late", value: "5" },
        { participantId: "after-reveal", value: null },
      ]);
      expectDomainError(() => voting.castVote("after-reveal", "1", T0 + 7), "ROUND_ALREADY_REVEALED");
    }));

  it("drops a non-voter's empty card when leaving a voting round but keeps a voter's card", () =>
    withRoom(({ rooms, voting, participants, join }) => {
      join("voter");
      join("idle");
      voting.startRound(null, T0 + 20, "round-1");
      voting.castVote("voter", "8", T0 + 21);

      const idleLeave = participants.leave("idle", T0 + 22);
      expect(idleLeave).toMatchObject({ removedFromRoster: true, remainsOnRoster: false, currentRoundId: "round-1" });
      const voterLeave = participants.leave("voter", T0 + 23);
      expect(voterLeave).toMatchObject({ removedFromRoster: false, remainsOnRoster: true });
      expect(voterLeave.participant.reconnectTokenHash).toBeNull();

      expect(voting.progress("round-1")).toEqual({ roundId: "round-1", eligibleCount: 2, submittedCount: 1 });
      const snapshot = rooms.buildSnapshot("creator", online("creator"));
      expect(snapshot.participants.map((p) => [p.id, p.hasLeft])).toEqual([
        ["creator", false],
        ["voter", true],
      ]);
      expectDomainError(() => voting.castVote("idle", "1", T0 + 24), "NOT_ELIGIBLE_FOR_ROUND");

      voting.revealRound(T0 + 25);
      expect(rooms.buildSnapshot("creator", online()).currentRound?.cards).toEqual([
        { participantId: "creator", value: null },
        { participantId: "voter", value: "8" },
      ]);
    }));
});

describe("rejoining with the same name", () => {
  const joinAs = (participants: ParticipantService, id: string, displayName: string, now: number) =>
    participants.join({ participantId: id, displayName, reconnectTokenHash: `${id}-token-hash`, now });

  it("reactivates the departed participant instead of adding a duplicate, keeping their card", () =>
    withRoom(({ rooms, voting, participants }) => {
      joinAs(participants, "bob", "Bob", T0 + 1);
      voting.startRound(null, T0 + 2, "round-1");
      voting.castVote("bob", "8", T0 + 3);
      participants.leave("bob", T0 + 4);

      const result = joinAs(participants, "bob-again", "bob", T0 + 5);
      expect(result.rejoined).toBe(true);
      expect(result.participant).toMatchObject({ id: "bob", displayName: "bob", joinedAt: T0 + 1, leftAt: null });
      expect(result.currentRound).toEqual({ roundId: "round-1", status: "voting", hasVoted: true });
      expect(participants.findResumable("bob").reconnectTokenHash).toBe("bob-again-token-hash");

      const snapshot = rooms.buildSnapshot("bob", online("creator", "bob"));
      expect(snapshot.participants.map((p) => [p.id, p.displayName, p.hasLeft])).toEqual([
        ["creator", "Creator", false],
        ["bob", "bob", false],
      ]);
      expect(snapshot.myVote).toBe("8");
      expect(voting.progress("round-1")).toEqual({ roundId: "round-1", eligibleCount: 2, submittedCount: 1 });
    }));

  it("puts a rejoining participant whose empty card was dropped back on the voting round", () =>
    withRoom(({ voting, participants }) => {
      joinAs(participants, "bob", "Bob", T0 + 1);
      voting.startRound(null, T0 + 2, "round-1");
      participants.leave("bob", T0 + 3);
      expect(voting.progress("round-1").eligibleCount).toBe(1);

      expect(joinAs(participants, "bob-again", "Bob", T0 + 4).currentRound).toMatchObject({ hasVoted: false });
      expect(voting.progress("round-1").eligibleCount).toBe(2);
    }));

  it("creates a new participant when the name belongs to someone still in the room", () =>
    withRoom(({ repo, participants }) => {
      joinAs(participants, "bob", "Bob", T0 + 1);
      const second = joinAs(participants, "bob-2", "Bob", T0 + 2);
      expect(second.rejoined).toBe(false);
      expect(second.participant.id).toBe("bob-2");
      expect(repo.countActiveParticipants()).toBe(3);
    }));

  it("reactivates the most recently departed participant when several share the name", () =>
    withRoom(({ participants }) => {
      joinAs(participants, "bob-1", "Bob", T0 + 1);
      joinAs(participants, "bob-2", "Bob", T0 + 2);
      participants.leave("bob-2", T0 + 3);
      participants.leave("bob-1", T0 + 4);
      expect(joinAs(participants, "bob-3", "Bob", T0 + 5).participant.id).toBe("bob-1");
    }));
});

describe("VotingService", () => {
  it("starts rounds for every non-departed participant, including offline ones", () =>
    withRoom(({ voting, participants, rooms, join }) => {
      join("offline");
      join("gone");
      participants.leave("gone", T0 + 15);
      const round = voting.startRound("First story", T0 + 20, "round-1");
      expect(round).toMatchObject({ roundNumber: 1, status: "voting", title: "First story" });
      expect(rooms.buildRoundView(round).roster.map((entry) => entry.participantId)).toEqual(["creator", "offline"]);
      expectDomainError(() => voting.startRound(null, T0 + 21, "round-2"), "ROUND_IN_PROGRESS");
    }));

  it("validates votes, replaces earlier votes and reports progress", () =>
    withRoom(({ voting, repo, join }) => {
      join("bob");
      expectDomainError(() => voting.castVote("creator", "3", T0 + 20), "ROUND_NOT_FOUND");
      voting.startRound(null, T0 + 20, "round-1");
      expectDomainError(() => voting.castVote("creator", "4", T0 + 21), "INVALID_VOTE_VALUE");
      expectDomainError(() => voting.castVote("stranger", "3", T0 + 21), "NOT_ELIGIBLE_FOR_ROUND");

      const first = voting.castVote("creator", "3", T0 + 21);
      expect(first).toMatchObject({ statusChanged: true, progress: { eligibleCount: 2, submittedCount: 1 } });
      const replaced = voting.castVote("creator", "?", T0 + 22);
      expect(replaced).toMatchObject({ statusChanged: false, progress: { eligibleCount: 2, submittedCount: 1 } });
      expect(repo.getVote("round-1", "creator")).toBe("?");
    }));

  it("reveals once, with empty cards for non-voters, and makes the result immutable", () =>
    withRoom(({ voting, rooms, join }) => {
      join("bob");
      voting.startRound(null, T0 + 20, "round-1");
      voting.castVote("creator", "2", T0 + 21);
      const revealed = voting.revealRound(T0 + 22);
      expect(revealed).toMatchObject({ status: "revealed", revealedAt: T0 + 22 });
      const view = rooms.buildRoundView(revealed);
      expect(view.cards).toEqual([
        { participantId: "creator", value: "2" },
        { participantId: "bob", value: null },
      ]);
      expect(view).toMatchObject({ eligibleCount: 2, submittedCount: 1 });

      expectDomainError(() => voting.revealRound(T0 + 23), "ROUND_ALREADY_REVEALED");
      expectDomainError(() => voting.cancelRound(T0 + 23), "ROUND_ALREADY_REVEALED");
      expectDomainError(() => voting.castVote("bob", "3", T0 + 23), "ROUND_ALREADY_REVEALED");
      expect(rooms.buildSnapshot("creator", online()).myVote).toBeNull();

      const next = voting.startRound(null, T0 + 30, "round-2");
      expect(next.roundNumber).toBe(2);
      expect(rooms.buildRoundView(revealed).cards?.[0]).toEqual({ participantId: "creator", value: "2" });
    }));

  it("cancels a voting round so no current round remains", () =>
    withRoom(({ voting, rooms, repo }) => {
      expectDomainError(() => voting.cancelRound(T0 + 1), "ROUND_NOT_FOUND");
      voting.startRound(null, T0 + 20, "round-1");
      voting.castVote("creator", "1", T0 + 21);
      expect(voting.cancelRound(T0 + 22).status).toBe("cancelled");
      expect(rooms.requireActiveRoom().currentRoundId).toBeNull();
      expect(rooms.buildSnapshot("creator", online()).currentRound).toBeNull();
      expect(repo.getRound("round-1")?.status).toBe("cancelled");
      expectDomainError(() => voting.castVote("creator", "1", T0 + 23), "ROUND_NOT_FOUND");
      expectDomainError(() => voting.revealRound(T0 + 23), "ROUND_NOT_FOUND");
      expect(voting.startRound(null, T0 + 24, "round-2").roundNumber).toBe(2);
    }));
});
