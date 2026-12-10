import { createServerEvent } from "@scrum-poker/contracts";
import { describe, expect, it } from "vitest";
import { applyRoomEvent, findParticipant, isOnCurrentRoster, withMyVote } from "@/lib/room-state";
import { participant, publicRoom, roomState, votingRound } from "./fixtures";

describe("applyRoomEvent", () => {
  it("replaces state with a snapshot, even without prior state", () => {
    const snapshot = createServerEvent("room.snapshot", {
      room: publicRoom({ passwordRequired: true }),
      selfParticipantId: "bob",
      participants: [participant("bob")],
      currentRound: votingRound([["bob", true]]),
      myVote: "5",
    });

    expect(applyRoomEvent(null, snapshot)).toEqual({
      room: publicRoom({ passwordRequired: true }),
      selfParticipantId: "bob",
      participants: [participant("bob")],
      currentRound: votingRound([["bob", true]]),
      myVote: "5",
    });
    expect(applyRoomEvent(roomState(), snapshot)?.selfParticipantId).toBe("bob");
  });

  it("ignores incremental events before the first snapshot", () => {
    const event = createServerEvent("participant.presenceChanged", { participantId: "bob", isOnline: false });
    expect(applyRoomEvent(null, event)).toBeNull();
  });

  it("adds a joining participant and puts them on the current round roster", () => {
    const state = roomState({ currentRound: votingRound([["alice", true], ["bob", false]]) });
    const next = applyRoomEvent(
      state,
      createServerEvent("participant.joined", {
        participant: participant("carol"),
        currentRound: { roundId: "round-1", hasVoted: false },
      }),
    );

    expect(next?.participants.map((p) => p.id)).toEqual(["alice", "bob", "carol"]);
    expect(next?.currentRound?.roster).toContainEqual({ participantId: "carol", hasVoted: false });
    expect(next?.currentRound?.eligibleCount).toBe(3);
    expect(next?.currentRound?.submittedCount).toBe(1);
  });

  it("gives a participant who joins after the reveal an empty card", () => {
    const revealed = votingRound([["alice", true]], {
      status: "revealed",
      revealedAt: 20,
      cards: [{ participantId: "alice", value: "3" }],
    });
    const next = applyRoomEvent(
      roomState({ currentRound: revealed }),
      createServerEvent("participant.joined", {
        participant: participant("carol"),
        currentRound: { roundId: "round-1", hasVoted: false },
      }),
    );

    expect(next?.currentRound?.roster).toEqual([
      { participantId: "alice", hasVoted: true },
      { participantId: "carol", hasVoted: false },
    ]);
    expect(next?.currentRound?.cards).toEqual([
      { participantId: "alice", value: "3" },
      { participantId: "carol", value: null },
    ]);
  });

  it("does not add a joining participant to a different round's roster", () => {
    const state = roomState({ currentRound: votingRound([["alice", false]]) });
    const next = applyRoomEvent(
      state,
      createServerEvent("participant.joined", {
        participant: participant("carol"),
        currentRound: { roundId: "other-round", hasVoted: false },
      }),
    );
    expect(next?.currentRound?.roster).toHaveLength(1);
  });

  it("does not duplicate a rejoining participant", () => {
    const state = roomState({ currentRound: votingRound([["alice", false], ["bob", true]]) });
    const next = applyRoomEvent(
      state,
      createServerEvent("participant.joined", {
        participant: participant("bob", { displayName: "Bobby" }),
        currentRound: { roundId: "round-1", hasVoted: true },
      }),
    );
    expect(next?.participants).toHaveLength(2);
    expect(findParticipant(next!, "bob")?.displayName).toBe("Bobby");
    expect(next?.currentRound?.roster).toHaveLength(2);
  });

  it("updates presence and renames", () => {
    let state = applyRoomEvent(
      roomState(),
      createServerEvent("participant.presenceChanged", { participantId: "bob", isOnline: false }),
    );
    expect(findParticipant(state!, "bob")?.isOnline).toBe(false);

    state = applyRoomEvent(
      state,
      createServerEvent("participant.updated", { participant: participant("bob", { displayName: "Robert" }) }),
    );
    expect(findParticipant(state!, "bob")?.displayName).toBe("Robert");
  });

  it("keeps a departed participant who already voted, marked as left", () => {
    const state = roomState({ currentRound: votingRound([["alice", false], ["bob", true]]) });
    const next = applyRoomEvent(state, createServerEvent("participant.left", { participantId: "bob" }));

    expect(findParticipant(next!, "bob")).toMatchObject({ hasLeft: true, isOnline: false });
    expect(next?.currentRound?.roster).toHaveLength(2);
    expect(next?.currentRound?.submittedCount).toBe(1);
  });

  it("removes a departed participant who had not voted from the participants and the roster", () => {
    const state = roomState({ currentRound: votingRound([["alice", true], ["bob", false]]) });
    const next = applyRoomEvent(state, createServerEvent("participant.left", { participantId: "bob" }));

    expect(findParticipant(next!, "bob")).toBeUndefined();
    expect(next?.currentRound?.roster).toEqual([{ participantId: "alice", hasVoted: true }]);
    expect(next?.currentRound?.eligibleCount).toBe(1);
    expect(next?.currentRound?.submittedCount).toBe(1);
  });

  it("keeps a departed participant on a revealed round even without a vote", () => {
    const revealed = votingRound([["alice", true], ["bob", false]], {
      status: "revealed",
      revealedAt: 20,
      cards: [
        { participantId: "alice", value: "3" },
        { participantId: "bob", value: null },
      ],
    });
    const next = applyRoomEvent(
      roomState({ currentRound: revealed }),
      createServerEvent("participant.left", { participantId: "bob" }),
    );
    expect(findParticipant(next!, "bob")?.hasLeft).toBe(true);
  });

  it("removes a departed participant when there is no round", () => {
    const next = applyRoomEvent(roomState(), createServerEvent("participant.left", { participantId: "bob" }));
    expect(next?.participants.map((p) => p.id)).toEqual(["alice"]);
  });

  it("tracks vote status changes and recomputes counts", () => {
    const state = roomState({ currentRound: votingRound([["alice", false], ["bob", false]]) });
    const next = applyRoomEvent(
      state,
      createServerEvent("participant.voteStatusChanged", { roundId: "round-1", participantId: "bob", hasVoted: true }),
    );
    expect(next?.currentRound?.roster).toContainEqual({ participantId: "bob", hasVoted: true });
    expect(next?.currentRound?.submittedCount).toBe(1);

    const stale = applyRoomEvent(
      state,
      createServerEvent("participant.voteStatusChanged", { roundId: "old", participantId: "bob", hasVoted: true }),
    );
    expect(stale).toBe(state);
  });

  it("applies authoritative vote progress counts", () => {
    const state = roomState({ currentRound: votingRound([["alice", false], ["bob", false]]) });
    const next = applyRoomEvent(
      state,
      createServerEvent("vote.progress", { roundId: "round-1", eligibleCount: 2, submittedCount: 2 }),
    );
    expect(next?.currentRound).toMatchObject({ eligibleCount: 2, submittedCount: 2 });
  });

  it("replaces the round on start and reveal, clears my vote and prunes departed participants", () => {
    const state = roomState({
      participants: [participant("alice"), participant("bob", { hasLeft: true, isOnline: false })],
      currentRound: votingRound([["alice", true], ["bob", true]]),
      myVote: "5",
    });

    const revealed = votingRound([["alice", true], ["bob", true]], {
      status: "revealed",
      revealedAt: 20,
      cards: [
        { participantId: "alice", value: "5" },
        { participantId: "bob", value: "8" },
      ],
    });
    const afterReveal = applyRoomEvent(state, createServerEvent("round.revealed", { round: revealed }));
    expect(afterReveal?.currentRound?.cards).toHaveLength(2);
    expect(afterReveal?.myVote).toBeNull();
    expect(findParticipant(afterReveal!, "bob")).toBeDefined();

    const next = votingRound([["alice", false]], { id: "round-2", roundNumber: 2, title: "Login page" });
    const afterStart = applyRoomEvent(afterReveal, createServerEvent("round.started", { round: next }));
    expect(afterStart?.currentRound).toEqual(next);
    expect(findParticipant(afterStart!, "bob")).toBeUndefined();
  });

  it("clears the round on cancel and ignores a cancel for another round", () => {
    const state = roomState({
      participants: [participant("alice"), participant("bob", { hasLeft: true, isOnline: false })],
      currentRound: votingRound([["alice", true], ["bob", true]]),
      myVote: "3",
    });

    expect(applyRoomEvent(state, createServerEvent("round.cancelled", { roundId: "other" }))).toBe(state);

    const next = applyRoomEvent(state, createServerEvent("round.cancelled", { roundId: "round-1" }));
    expect(next?.currentRound).toBeNull();
    expect(next?.myVote).toBeNull();
    expect(next?.participants.map((p) => p.id)).toEqual(["alice"]);
  });
});

describe("withMyVote", () => {
  it("records a vote only for the current voting round", () => {
    const state = roomState({ currentRound: votingRound([["alice", false]]) });
    expect(withMyVote(state, "round-1", "8").myVote).toBe("8");
    expect(withMyVote(state, "round-0", "8")).toBe(state);

    const revealed = roomState({ currentRound: votingRound([["alice", true]], { status: "revealed", cards: [] }) });
    expect(withMyVote(revealed, "round-1", "8")).toBe(revealed);
  });
});

describe("isOnCurrentRoster", () => {
  it("reports roster membership", () => {
    const state = roomState({ currentRound: votingRound([["alice", false]]) });
    expect(isOnCurrentRoster(state, "alice")).toBe(true);
    expect(isOnCurrentRoster(state, "bob")).toBe(false);
    expect(isOnCurrentRoster(roomState(), "alice")).toBe(false);
  });
});
