import type { PublicParticipant, PublicRoom, RoundView } from "@scrum-poker/contracts";
import { DEFAULT_DECK } from "@scrum-poker/contracts";
import type { RoomState } from "@/types/room";

export const ROOM_CODE = "Ab3dE-6_hJ";

export function participant(id: string, overrides: Partial<PublicParticipant> = {}): PublicParticipant {
  return { id, displayName: id.toUpperCase(), joinedAt: 1, isOnline: true, hasLeft: false, ...overrides };
}

export function votingRound(roster: Array<[string, boolean]>, overrides: Partial<RoundView> = {}): RoundView {
  return {
    id: "round-1",
    roundNumber: 1,
    title: null,
    status: "voting",
    startedAt: 10,
    revealedAt: null,
    roster: roster.map(([participantId, hasVoted]) => ({ participantId, hasVoted })),
    eligibleCount: roster.length,
    submittedCount: roster.filter(([, hasVoted]) => hasVoted).length,
    cards: null,
    ...overrides,
  };
}

export function publicRoom(overrides: Partial<PublicRoom> = {}): PublicRoom {
  return {
    status: "active",
    passwordRequired: false,
    deckValues: [...DEFAULT_DECK],
    createdAt: 1,
    capacity: 50,
    emptyRoomRetentionMs: 86_400_000,
    ...overrides,
  };
}

export function roomState(overrides: Partial<RoomState> = {}): RoomState {
  return {
    room: publicRoom(),
    selfParticipantId: "alice",
    participants: [participant("alice"), participant("bob")],
    currentRound: null,
    myVote: null,
    ...overrides,
  };
}
