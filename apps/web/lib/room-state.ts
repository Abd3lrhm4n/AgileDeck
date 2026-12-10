import type { PublicParticipant, RosterEntry, RoundView, ServerEvent } from "@scrum-poker/contracts";
import type { RoomState } from "@/types/room";

function withRoster(round: RoundView, roster: RosterEntry[]): RoundView {
  return {
    ...round,
    roster,
    eligibleCount: roster.length,
    submittedCount: roster.filter((entry) => entry.hasVoted).length,
  };
}

/** Participants who left stay visible only while they are on the current round's roster. */
function withoutDeparted(participants: PublicParticipant[], round: RoundView | null): PublicParticipant[] {
  const onRoster = new Set(round?.roster.map((entry) => entry.participantId) ?? []);
  return participants.filter((participant) => !participant.hasLeft || onRoster.has(participant.id));
}

function upsertParticipant(participants: PublicParticipant[], participant: PublicParticipant): PublicParticipant[] {
  const index = participants.findIndex((existing) => existing.id === participant.id);
  if (index === -1) return [...participants, participant];
  return participants.map((existing, i) => (i === index ? participant : existing));
}

function updateParticipant(
  participants: PublicParticipant[],
  participantId: string,
  update: (participant: PublicParticipant) => PublicParticipant,
): PublicParticipant[] {
  return participants.map((participant) => (participant.id === participantId ? update(participant) : participant));
}

/**
 * Applies one server event to the room state. Pure, so the same incremental rules the Room Durable
 * Object uses can be unit-tested without a socket. A `room.snapshot` always replaces local state.
 */
export function applyRoomEvent(state: RoomState | null, event: ServerEvent): RoomState | null {
  if (event.type === "room.snapshot") {
    const { room, selfParticipantId, participants, currentRound, myVote } = event.payload;
    return { room, selfParticipantId, participants, currentRound, myVote };
  }
  if (!state) return state;

  switch (event.type) {
    case "participant.joined": {
      const { participant, currentRound: joinedRound } = event.payload;
      let currentRound = state.currentRound;
      if (
        currentRound &&
        joinedRound?.roundId === currentRound.id &&
        !currentRound.roster.some((entry) => entry.participantId === participant.id)
      ) {
        currentRound = withRoster(currentRound, [
          ...currentRound.roster,
          { participantId: participant.id, hasVoted: joinedRound.hasVoted },
        ]);
        if (currentRound.cards) {
          // After a reveal the joiner gets an empty card, matching the server's roster-ordered cards.
          currentRound = { ...currentRound, cards: [...currentRound.cards, { participantId: participant.id, value: null }] };
        }
      }
      return { ...state, participants: upsertParticipant(state.participants, participant), currentRound };
    }

    case "participant.presenceChanged": {
      const { participantId, isOnline } = event.payload;
      return {
        ...state,
        participants: updateParticipant(state.participants, participantId, (p) => ({ ...p, isOnline })),
      };
    }

    case "participant.updated":
      return { ...state, participants: upsertParticipant(state.participants, event.payload.participant) };

    case "participant.left": {
      const { participantId } = event.payload;
      const round = state.currentRound;
      const entry = round?.roster.find((candidate) => candidate.participantId === participantId);
      // A submitted card, or any card on a revealed round, stays on the round after its owner leaves.
      if (round && entry && (round.status !== "voting" || entry.hasVoted)) {
        return {
          ...state,
          participants: updateParticipant(state.participants, participantId, (p) => ({
            ...p,
            hasLeft: true,
            isOnline: false,
          })),
        };
      }
      return {
        ...state,
        participants: state.participants.filter((participant) => participant.id !== participantId),
        currentRound:
          round && entry
            ? withRoster(
                round,
                round.roster.filter((candidate) => candidate.participantId !== participantId),
              )
            : round,
      };
    }

    case "participant.voteStatusChanged": {
      const { roundId, participantId, hasVoted } = event.payload;
      const round = state.currentRound;
      if (!round || round.id !== roundId) return state;
      return {
        ...state,
        currentRound: withRoster(
          round,
          round.roster.map((entry) => (entry.participantId === participantId ? { ...entry, hasVoted } : entry)),
        ),
      };
    }

    case "vote.progress": {
      const { roundId, eligibleCount, submittedCount } = event.payload;
      const round = state.currentRound;
      if (!round || round.id !== roundId) return state;
      return { ...state, currentRound: { ...round, eligibleCount, submittedCount } };
    }

    case "round.started":
    case "round.revealed": {
      const round = event.payload.round;
      return {
        ...state,
        currentRound: round,
        myVote: null,
        participants: withoutDeparted(state.participants, round),
      };
    }

    case "round.cancelled": {
      if (state.currentRound?.id !== event.payload.roundId) return state;
      return {
        ...state,
        currentRound: null,
        myVote: null,
        participants: withoutDeparted(state.participants, null),
      };
    }

    default:
      return state;
  }
}

/** Records the participant's own vote once the server has acknowledged it. */
export function withMyVote(state: RoomState, roundId: string, value: string): RoomState {
  const round = state.currentRound;
  if (!round || round.id !== roundId || round.status !== "voting") return state;
  return { ...state, myVote: value };
}

export function findParticipant(state: RoomState, participantId: string): PublicParticipant | undefined {
  return state.participants.find((participant) => participant.id === participantId);
}

export function isOnCurrentRoster(state: RoomState, participantId: string): boolean {
  return state.currentRound?.roster.some((entry) => entry.participantId === participantId) ?? false;
}
