import { CloseCode, ErrorCode, type ClientEventInput } from "@scrum-poker/contracts";
import { env } from "cloudflare:workers";
import { evictDurableObject, listDurableObjectIds, runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { roomObjectName } from "../src/security/room-code";
import {
  type Session,
  type TestSocket,
  codeHashOf,
  createAndConnect,
  createRoom,
  directoryStub,
  joinRoom,
  openSocket,
  resumeSession,
  roomStub,
  sql,
  waitUntil,
} from "./helpers";

const T_SHIRT_DECK = ["XS", "S", "M", "L", "XL"];
let requestCounter = 0;

async function request(socket: TestSocket, type: ClientEventInput["type"], payload: Record<string, unknown> = {}) {
  const requestId = `req-${++requestCounter}`;
  socket.command(type, payload, requestId);
  return socket.next("command.ack", (event) => event.payload.requestId === requestId);
}

async function requestFails(
  socket: TestSocket,
  type: ClientEventInput["type"],
  payload: Record<string, unknown>,
  code: ErrorCode,
): Promise<void> {
  const requestId = `req-${++requestCounter}`;
  socket.command(type, payload, requestId);
  const error = await socket.next("error", (event) => event.payload.requestId === requestId);
  expect(error.payload.code).toBe(code);
}

async function expectTerminal(socket: TestSocket, code: ErrorCode, closeCode: number): Promise<void> {
  const error = await socket.next("error");
  expect(error.payload.code).toBe(code);
  expect((await socket.closed).code).toBe(closeCode);
}

function closeAll(...sessions: Session[]): void {
  for (const session of sessions) session.socket.close();
}

describe("session handshake", () => {
  it("resumes the creator with the creation credential, which is never rotated", async () => {
    const room = await createRoom({ displayName: "Alice" });
    for (let attempt = 0; attempt < 3; attempt++) {
      const socket = await openSocket(room.roomCode);
      socket.command("session.resume", { participantId: room.participantId, reconnectToken: room.reconnectToken });
      const ready = await socket.next("session.ready");
      expect(ready.payload).toEqual({ participantId: room.participantId, resumed: true });
      const snapshot = await socket.next("room.snapshot");
      expect(snapshot.payload.selfParticipantId).toBe(room.participantId);
      expect(snapshot.payload.participants).toEqual([
        expect.objectContaining({ id: room.participantId, displayName: "Alice", isOnline: true, hasLeft: false }),
      ]);
      expect(snapshot.payload.room.capacity).toBe(5);
      socket.close();
      await socket.closed;
    }
  });

  it("joins a room without a password and announces the new participant to others", async () => {
    const { room, creator } = await createAndConnect();
    const bob = await joinRoom(room.roomCode, "Bob");
    expect(bob.reconnectToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(bob.snapshot.participants.map((p) => p.displayName)).toEqual(["Creator", "Bob"]);

    const joined = await creator.socket.next("participant.joined");
    expect(joined.payload).toEqual({
      participant: expect.objectContaining({ id: bob.participantId, displayName: "Bob", isOnline: true }),
      currentRound: null,
    });
    await bob.socket.expectNone("participant.joined");

    const rejoined = await resumeSession(room.roomCode, bob.participantId, bob.reconnectToken);
    expect(rejoined.snapshot.selfParticipantId).toBe(bob.participantId);
    closeAll(creator, bob, rejoined);
  });

  it("requires the correct room password before admitting a participant", async () => {
    const { room, creator } = await createAndConnect({ password: "open sesame" });
    const socket = await openSocket(room.roomCode);
    await requestFails(socket, "session.join", { displayName: "Eve", password: null }, ErrorCode.ROOM_PASSWORD_REQUIRED);
    await requestFails(socket, "session.join", { displayName: "Eve", password: "wrong" }, ErrorCode.INVALID_ROOM_PASSWORD);
    socket.command("session.join", { displayName: "Bob", password: "open sesame" });
    const ready = await socket.next("session.ready");
    expect(ready.payload.resumed).toBe(false);
    expect(ready.payload.reconnectToken).toBeDefined();
    await creator.socket.next("participant.joined");
    await creator.socket.expectNone("participant.joined");
    socket.close();
    creator.socket.close();
  });

  it("locks the room for password attempts after repeated failures", async () => {
    const room = await createRoom({ password: "correct password" });
    for (let attempt = 0; attempt < 6; attempt++) {
      const socket = await openSocket(room.roomCode);
      await requestFails(socket, "session.join", { displayName: "Eve", password: `guess-${attempt}` }, ErrorCode.INVALID_ROOM_PASSWORD);
      socket.close();
    }
    const socket = await openSocket(room.roomCode);
    await requestFails(socket, "session.join", { displayName: "Bob", password: "correct password" }, ErrorCode.RATE_LIMITED);
    socket.close();
  });

  it("rejects unknown room codes at the edge without instantiating a room object", async () => {
    const unknown = "Zz_-unknwn";
    const socket = await openSocket(unknown);
    await expectTerminal(socket, ErrorCode.ROOM_UNAVAILABLE, CloseCode.ROOM_UNAVAILABLE);
    const target = env.ROOMS.idFromName(roomObjectName(unknown)).toString();
    const ids = (await listDurableObjectIds(env.ROOMS)).map((id) => id.toString());
    expect(ids).not.toContain(target);
  });

  it("rejects malformed room codes", async () => {
    for (const code of ["short", "elevenchars", "bad.code!!"]) {
      const socket = await openSocket(encodeURIComponent(code));
      await expectTerminal(socket, ErrorCode.INVALID_ROOM_CODE, CloseCode.ROOM_UNAVAILABLE);
    }
  });

  it("rejects commands before authentication and closes idle handshakes", async () => {
    const { room, creator } = await createAndConnect({ deckValues: T_SHIRT_DECK });
    const socket = await openSocket(room.roomCode);
    await requestFails(socket, "vote.cast", { value: "M" }, ErrorCode.INVALID_SESSION);
    await requestFails(socket, "round.start", {}, ErrorCode.INVALID_SESSION);
    const timeout = await socket.next("error", () => true, 3000);
    expect(timeout.payload.code).toBe(ErrorCode.INVALID_SESSION);
    expect((await socket.closed).code).toBe(CloseCode.HANDSHAKE_TIMEOUT);
    await creator.socket.expectNone("participant.joined");
    creator.socket.close();
  });

  it("rejects invalid reconnect credentials", async () => {
    const room = await createRoom();
    const wrongToken = await openSocket(room.roomCode);
    wrongToken.command("session.resume", { participantId: room.participantId, reconnectToken: "A".repeat(43) });
    await expectTerminal(wrongToken, ErrorCode.INVALID_RECONNECT_TOKEN, CloseCode.INVALID_SESSION);

    const unknownParticipant = await openSocket(room.roomCode);
    unknownParticipant.command("session.resume", { participantId: crypto.randomUUID(), reconnectToken: room.reconnectToken });
    await expectTerminal(unknownParticipant, ErrorCode.PARTICIPANT_NOT_FOUND, CloseCode.INVALID_SESSION);
  });

  it("enforces room capacity", async () => {
    const { room, creator } = await createAndConnect();
    const members: Session[] = [];
    for (let i = 1; i <= 4; i++) members.push(await joinRoom(room.roomCode, `Member ${i}`));
    const overflow = await openSocket(room.roomCode);
    overflow.command("session.join", { displayName: "Overflow", password: null });
    await expectTerminal(overflow, ErrorCode.ROOM_CAPACITY_REACHED, CloseCode.ROOM_CAPACITY_REACHED);

    await request(members[0]!.socket, "participant.leave");
    const replacement = await joinRoom(room.roomCode, "Replacement");
    expect(replacement.snapshot.participants.filter((p) => !p.hasLeft)).toHaveLength(5);
    closeAll(creator, replacement, ...members);
  });
});

describe("voting rounds", () => {
  it("hides votes until reveal and lets every participant control rounds", async () => {
    const { room, creator } = await createAndConnect({ deckValues: T_SHIRT_DECK });
    const bob = await joinRoom(room.roomCode, "Bob");
    await creator.socket.next("participant.joined");

    // A non-creator starts the round: the creator has no special permissions.
    await request(bob.socket, "round.start", { title: "Login page" });
    const started = await creator.socket.next("round.started");
    expect(started.payload.round).toMatchObject({ roundNumber: 1, title: "Login page", status: "voting", eligibleCount: 2, cards: null });
    await bob.socket.next("round.started");

    await request(creator.socket, "vote.cast", { value: "XL" });
    const status = await bob.socket.next("participant.voteStatusChanged");
    expect(status.payload).toEqual({ roundId: started.payload.round.id, participantId: room.participantId, hasVoted: true });
    const progress = await bob.socket.next("vote.progress");
    expect(progress.payload).toEqual({ roundId: started.payload.round.id, eligibleCount: 2, submittedCount: 1 });

    const leaked = bob.socket.history.filter((event) => event.type !== "room.snapshot");
    expect(JSON.stringify(leaked)).not.toContain("XL");

    // A late snapshot (reconnect) shows who voted but not what.
    const bobAgain = await resumeSession(room.roomCode, bob.participantId, bob.reconnectToken);
    expect(bobAgain.snapshot.currentRound?.roster).toEqual([
      { participantId: room.participantId, hasVoted: true },
      { participantId: bob.participantId, hasVoted: false },
    ]);
    expect(bobAgain.snapshot.currentRound?.cards).toBeNull();
    expect(bobAgain.snapshot.myVote).toBeNull();
    expect(JSON.stringify({ ...bobAgain.snapshot, room: null })).not.toContain("XL");

    await request(bobAgain.socket, "round.reveal");
    const revealed = await creator.socket.next("round.revealed");
    expect(revealed.payload.round.cards).toEqual([
      { participantId: room.participantId, value: "XL" },
      { participantId: bob.participantId, value: null },
    ]);
    await requestFails(bobAgain.socket, "vote.cast", { value: "S" }, ErrorCode.ROUND_ALREADY_REVEALED);
    await requestFails(creator.socket, "round.reveal", {}, ErrorCode.ROUND_ALREADY_REVEALED);
    await requestFails(creator.socket, "round.cancel", {}, ErrorCode.ROUND_ALREADY_REVEALED);

    await request(creator.socket, "round.start", { title: null });
    const second = await bobAgain.socket.next("round.started");
    expect(second.payload.round.roundNumber).toBe(2);
    await requestFails(bobAgain.socket, "round.start", {}, ErrorCode.ROUND_IN_PROGRESS);
    await request(bobAgain.socket, "round.cancel");
    expect((await creator.socket.next("round.cancelled")).payload.roundId).toBe(second.payload.round.id);
    await requestFails(creator.socket, "vote.cast", { value: "S" }, ErrorCode.ROUND_NOT_FOUND);
    closeAll(creator, bobAgain);
  });

  it("restores the participant's own hidden vote after reconnecting", async () => {
    const { room, creator } = await createAndConnect({ deckValues: T_SHIRT_DECK });
    await request(creator.socket, "round.start");
    await request(creator.socket, "vote.cast", { value: "M" });
    creator.socket.close();
    await creator.socket.closed;
    const again = await resumeSession(room.roomCode, room.participantId, room.reconnectToken);
    expect(again.snapshot.myVote).toBe("M");
    expect(again.snapshot.currentRound?.submittedCount).toBe(1);
    again.socket.close();
  });

  it("replaces votes silently, validates values and ignores duplicate request ids", async () => {
    const { room, creator } = await createAndConnect({ deckValues: T_SHIRT_DECK });
    const bob = await joinRoom(room.roomCode, "Bob");
    await request(creator.socket, "round.start");
    await bob.socket.next("round.started");

    await request(creator.socket, "vote.cast", { value: "S" });
    await bob.socket.next("participant.voteStatusChanged");
    await request(creator.socket, "vote.cast", { value: "L" });
    await bob.socket.expectNone("participant.voteStatusChanged");
    await requestFails(creator.socket, "vote.cast", { value: "XXL" }, ErrorCode.INVALID_VOTE_VALUE);

    creator.socket.command("vote.cast", { value: "M" }, "dup-1");
    await creator.socket.next("command.ack", (event) => event.payload.requestId === "dup-1");
    await evictDurableObject(roomStub(room.roomCode));
    creator.socket.command("vote.cast", { value: "XS" }, "dup-1");
    await creator.socket.next("command.ack", (event) => event.payload.requestId === "dup-1");

    await request(bob.socket, "round.reveal");
    const revealed = await bob.socket.next("round.revealed");
    expect(revealed.payload.round.cards?.find((card) => card.participantId === room.participantId)?.value).toBe("M");
    closeAll(creator, bob);
  });

  it("adds late joiners to the current round, with an empty card after reveal", async () => {
    const { room, creator } = await createAndConnect({ deckValues: T_SHIRT_DECK });
    await request(creator.socket, "round.start");
    await request(creator.socket, "vote.cast", { value: "L" });

    const late = await joinRoom(room.roomCode, "Late");
    expect(late.snapshot.currentRound).toMatchObject({ eligibleCount: 2, submittedCount: 1, cards: null });
    const joined = await creator.socket.next("participant.joined");
    expect(joined.payload.currentRound).toEqual({ roundId: late.snapshot.currentRound?.id, hasVoted: false });
    const progress = await creator.socket.next("vote.progress", (event) => event.payload.eligibleCount === 2);
    expect(progress.payload).toMatchObject({ roundId: late.snapshot.currentRound?.id, submittedCount: 1 });

    await request(creator.socket, "round.reveal");
    const afterReveal = await joinRoom(room.roomCode, "After");
    expect(afterReveal.snapshot.currentRound?.cards).toEqual([
      { participantId: room.participantId, value: "L" },
      { participantId: late.participantId, value: null },
      { participantId: afterReveal.participantId, value: null },
    ]);
    closeAll(creator, late, afterReveal);
  });

  it("does not create another round when a command is retried after hibernation and reconnect", async () => {
    const { room, creator } = await createAndConnect();
    try {
      creator.socket.command("round.start", {}, "start-once");
      await creator.socket.next("command.ack", (event) => event.payload.requestId === "start-once");
      await request(creator.socket, "round.cancel");

      await evictDurableObject(roomStub(room.roomCode));
      const resumed = await resumeSession(room.roomCode, room.participantId, room.reconnectToken);
      try {
        resumed.socket.command("round.start", {}, "start-once");
        await resumed.socket.next("command.ack", (event) => event.payload.requestId === "start-once");
        expect(await sql(room.roomCode, "SELECT id FROM Round")).toHaveLength(1);
        expect(await sql(room.roomCode, "SELECT currentRoundId FROM Room")).toEqual([{ currentRoundId: null }]);
        await resumed.socket.expectNone("round.started");
      } finally {
        resumed.socket.close();
      }
    } finally {
      creator.socket.close();
    }
  });
});

describe("participants and sessions", () => {
  it("replaces an older session of the same participant without flapping presence", async () => {
    const { room, creator } = await createAndConnect();
    const bob = await joinRoom(room.roomCode, "Bob");
    await creator.socket.next("participant.joined");

    const newer = await resumeSession(room.roomCode, bob.participantId, bob.reconnectToken);
    expect((await bob.socket.closed).code).toBe(CloseCode.SESSION_REPLACED);
    await creator.socket.expectNone("participant.presenceChanged", 300);
    await request(newer.socket, "participant.rename", { displayName: "Robert" });
    expect((await creator.socket.next("participant.updated")).payload.participant.displayName).toBe("Robert");
    closeAll(creator, newer);
  });

  it("broadcasts presence when a participant disconnects and resumes", async () => {
    const { room, creator } = await createAndConnect();
    const bob = await joinRoom(room.roomCode, "Bob");
    bob.socket.close();
    const offline = await creator.socket.next("participant.presenceChanged");
    expect(offline.payload).toEqual({ participantId: bob.participantId, isOnline: false });

    const back = await resumeSession(room.roomCode, bob.participantId, bob.reconnectToken);
    const online = await creator.socket.next("participant.presenceChanged");
    expect(online.payload).toEqual({ participantId: bob.participantId, isOnline: true });
    expect(back.snapshot.participants.find((p) => p.id === room.participantId)?.isOnline).toBe(true);
    closeAll(creator, back);
  });

  it("leaving revokes the reconnect credential and drops an unvoted card", async () => {
    const { room, creator } = await createAndConnect({ deckValues: T_SHIRT_DECK });
    const bob = await joinRoom(room.roomCode, "Bob");
    await request(creator.socket, "round.start");
    await request(bob.socket, "participant.leave");
    expect((await bob.socket.closed).code).toBe(CloseCode.LEFT_ROOM);

    expect((await creator.socket.next("participant.left")).payload.participantId).toBe(bob.participantId);
    expect((await creator.socket.next("vote.progress")).payload).toMatchObject({ eligibleCount: 1, submittedCount: 0 });
    await creator.socket.expectNone("participant.presenceChanged");

    const retry = await openSocket(room.roomCode);
    retry.command("session.resume", { participantId: bob.participantId, reconnectToken: bob.reconnectToken });
    await expectTerminal(retry, ErrorCode.NOT_A_ROOM_PARTICIPANT, CloseCode.INVALID_SESSION);
    const [row] = await sql<{ reconnectTokenHash: string | null; leftAt: number | null }>(
      room.roomCode,
      "SELECT reconnectTokenHash, leftAt FROM Participant WHERE id = ?",
      bob.participantId,
    );
    expect(row?.reconnectTokenHash).toBeNull();
    expect(row?.leftAt).not.toBeNull();
    creator.socket.close();
  });

  it("rejoining with the same name brings back the departed participant", async () => {
    const { room, creator } = await createAndConnect({ deckValues: T_SHIRT_DECK });
    const bob = await joinRoom(room.roomCode, "Bob");
    await request(creator.socket, "round.start");
    await request(bob.socket, "vote.cast", { value: "M" });
    await request(bob.socket, "participant.leave");
    await creator.socket.next("participant.left");

    const again = await joinRoom(room.roomCode, "Bob");
    expect(again.participantId).toBe(bob.participantId);
    expect(again.snapshot.myVote).toBe("M");
    expect(again.snapshot.participants.filter((p) => p.displayName === "Bob")).toHaveLength(1);
    const joined = await creator.socket.next("participant.joined", (event) => event.payload.currentRound !== null);
    expect(joined.payload.participant).toMatchObject({ id: bob.participantId, hasLeft: false });
    expect(joined.payload.currentRound).toMatchObject({ hasVoted: true });
    const rows = await sql<{ id: string }>(room.roomCode, "SELECT id FROM Participant WHERE displayName = 'Bob'");
    expect(rows).toHaveLength(1);
    closeAll(creator, again);
  });

  it("keeps working after the room object hibernates", async () => {
    const { room, creator } = await createAndConnect({ deckValues: T_SHIRT_DECK });
    const bob = await joinRoom(room.roomCode, "Bob");
    await creator.socket.next("participant.joined");
    await request(creator.socket, "round.start");
    await bob.socket.next("round.started");

    await evictDurableObject(roomStub(room.roomCode));

    await request(bob.socket, "vote.cast", { value: "S" });
    expect((await creator.socket.next("participant.voteStatusChanged")).payload.participantId).toBe(bob.participantId);
    await request(creator.socket, "round.reveal");
    const revealed = await bob.socket.next("round.revealed");
    expect(revealed.payload.round.cards).toEqual([
      { participantId: room.participantId, value: null },
      { participantId: bob.participantId, value: "S" },
    ]);
    closeAll(creator, bob);
  });

  it("enforces handshake deadlines for pending sockets that survive hibernation", async () => {
    const { room, creator } = await createAndConnect();
    const pending = await openSocket(room.roomCode);
    await evictDurableObject(roomStub(room.roomCode));
    await new Promise((resolve) => setTimeout(resolve, 1700));
    await request(creator.socket, "participant.rename", { displayName: "Wake up" });
    expect((await pending.closed).code).toBe(CloseCode.HANDSHAKE_TIMEOUT);
    creator.socket.close();
  });
});

describe("protocol validation", () => {
  it("reports malformed and unknown messages without closing the socket", async () => {
    const room = await createRoom();
    const socket = await openSocket(room.roomCode);
    socket.sendRaw("{not json");
    expect((await socket.next("error")).payload.code).toBe(ErrorCode.INVALID_MESSAGE);
    socket.send({ version: 1, type: "room.destroy", payload: {} });
    expect((await socket.next("error")).payload.code).toBe(ErrorCode.INVALID_MESSAGE);
    socket.sendRaw(new TextEncoder().encode("binary").buffer as ArrayBuffer);
    expect((await socket.next("error")).payload.code).toBe(ErrorCode.INVALID_MESSAGE);
    socket.send({ version: 1, type: "session.join", requestId: "r-bad", payload: { displayName: "", password: null } });
    const invalid = await socket.next("error");
    expect(invalid.payload).toMatchObject({ code: ErrorCode.INVALID_MESSAGE, requestId: "r-bad" });

    socket.command("session.join", { displayName: "Valid", password: null });
    await socket.next("session.ready");
    await requestFails(socket, "session.join", { displayName: "Again", password: null }, ErrorCode.INVALID_SESSION);
    socket.close();
  });

  it("closes the socket for unsupported protocol versions", async () => {
    const room = await createRoom();
    const socket = await openSocket(room.roomCode);
    socket.send({ version: 2, type: "session.join", payload: { displayName: "Future", password: null } });
    await expectTerminal(socket, ErrorCode.UNSUPPORTED_PROTOCOL_VERSION, CloseCode.PROTOCOL_ERROR);
  });

  it("closes the socket for oversized messages", async () => {
    const room = await createRoom();
    const socket = await openSocket(room.roomCode);
    socket.sendRaw(JSON.stringify({ version: 1, type: "session.join", payload: { displayName: "x".repeat(17 * 1024) } }));
    await expectTerminal(socket, ErrorCode.INVALID_MESSAGE, CloseCode.MESSAGE_TOO_BIG);
  });
});

describe("room retention", () => {
  async function waitForEmptyDeadline(roomCode: string): Promise<void> {
    await waitUntil(
      async () => (await sql<{ expiresAt: number | null }>(roomCode, "SELECT expiresAt FROM Room"))[0]?.expiresAt != null,
      4000,
      "room to become empty",
    );
  }

  async function forceDeadlinePassed(roomCode: string): Promise<void> {
    await sql(roomCode, "UPDATE Room SET expiresAt = ?, emptySinceAt = ?", Date.now() - 1, Date.now() - 2);
  }

  it("expires an empty room after retention, deletes its data and unregisters the code", async () => {
    const { room, creator } = await createAndConnect({ password: "pw" });
    await request(creator.socket, "round.start");
    creator.socket.close();
    await waitForEmptyDeadline(room.roomCode);
    await forceDeadlinePassed(room.roomCode);

    expect(await runDurableObjectAlarm(roomStub(room.roomCode))).toBe(true);

    const [tombstone] = await sql<{ status: string; passwordHash: string | null }>(room.roomCode, "SELECT status, passwordHash FROM Room");
    expect(tombstone).toEqual({ status: "expired", passwordHash: null });
    expect(await sql(room.roomCode, "SELECT id FROM Participant")).toEqual([]);
    expect(await sql(room.roomCode, "SELECT id FROM Round")).toEqual([]);
    expect(await sql(room.roomCode, "SELECT sequence FROM CompletedCommand")).toEqual([]);
    expect(await directoryStub().isActive(await codeHashOf(room.roomCode))).toBe(false);

    const late = await openSocket(room.roomCode);
    await expectTerminal(late, ErrorCode.ROOM_UNAVAILABLE, CloseCode.ROOM_UNAVAILABLE);
  });

  it("expires a room whose creator never connected", async () => {
    const room = await createRoom();
    await forceDeadlinePassed(room.roomCode);
    expect(await runDurableObjectAlarm(roomStub(room.roomCode))).toBe(true);
    expect(await directoryStub().isActive(await codeHashOf(room.roomCode))).toBe(false);
  });

  it("does not expire a room while a participant is connected", async () => {
    const { room, creator } = await createAndConnect();
    const bob = await joinRoom(room.roomCode, "Bob");
    bob.socket.close();
    await creator.socket.next("participant.presenceChanged");
    const [row] = await sql<{ expiresAt: number | null }>(room.roomCode, "SELECT expiresAt FROM Room");
    expect(row?.expiresAt).toBeNull();
    expect(await runDurableObjectAlarm(roomStub(room.roomCode))).toBe(false);
    creator.socket.close();
  });

  it("expires a stale room on access even before its alarm runs", async () => {
    const { room, creator } = await createAndConnect();
    creator.socket.close();
    await waitForEmptyDeadline(room.roomCode);
    await forceDeadlinePassed(room.roomCode);

    const socket = await openSocket(room.roomCode);
    await expectTerminal(socket, ErrorCode.ROOM_UNAVAILABLE, CloseCode.ROOM_UNAVAILABLE);
    expect(await directoryStub().isActive(await codeHashOf(room.roomCode))).toBe(false);
    const resumed = await openSocket(room.roomCode);
    await expectTerminal(resumed, ErrorCode.ROOM_UNAVAILABLE, CloseCode.ROOM_UNAVAILABLE);
  });

  it("cancels the expiry deadline when a participant reconnects", async () => {
    const { room, creator } = await createAndConnect();
    creator.socket.close();
    await waitForEmptyDeadline(room.roomCode);
    const again = await resumeSession(room.roomCode, room.participantId, room.reconnectToken);
    const [row] = await sql<{ expiresAt: number | null; emptySinceAt: number | null }>(
      room.roomCode,
      "SELECT expiresAt, emptySinceAt FROM Room",
    );
    expect(row).toEqual({ expiresAt: null, emptySinceAt: null });
    again.socket.close();
  });
});
