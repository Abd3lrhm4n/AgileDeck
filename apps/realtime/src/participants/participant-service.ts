import { DomainError } from "../shared/errors";
import type { RuntimeConfig } from "../shared/config";
import type { RoomRepository } from "../rooms/room-repository";
import type { ParticipantRow, RoundRow } from "../rooms/room-schema";
import type { RoomService } from "../rooms/room-service";

export interface JoinInput {
  participantId: string;
  displayName: string;
  reconnectTokenHash: string;
  now: number;
}

export interface CurrentRoundMembership {
  roundId: string;
  status: RoundRow["status"];
  hasVoted: boolean;
}

export interface JoinResult {
  participant: ParticipantRow;
  /** True when a departed participant with the same display name was reactivated instead of created. */
  rejoined: boolean;
  /** Set when the participant was added to the current (voting or revealed) round's roster. */
  currentRound: CurrentRoundMembership | null;
}

export interface LeaveResult {
  participant: ParticipantRow;
  /** Current round affected by the leave, if any. */
  currentRoundId: string | null;
  /** True when a non-voter was removed from a voting round's roster (their empty card is dropped). */
  removedFromRoster: boolean;
  /** True when the participant remains visible because their card stays on the current round. */
  remainsOnRoster: boolean;
}

/** Display names are matched case-insensitively; they are already NFC-normalized and trimmed. */
function displayNameKey(displayName: string): string {
  return displayName.toLowerCase();
}

/** Participant membership: join, resume, rename and leave. Every participant has identical permissions. */
export class ParticipantService {
  constructor(
    private readonly repo: RoomRepository,
    private readonly rooms: RoomService,
    private readonly config: RuntimeConfig,
  ) {}

  /**
   * Admits a participant. Joining with the display name of a participant who has left (case-insensitive)
   * reactivates that participant, keeping their identity, join order and any card on the current round,
   * so the room never shows the same person twice. Otherwise a new participant is created.
   * Capacity check, insert and roster update happen in one synchronous transaction so concurrent joins
   * cannot exceed capacity.
   */
  join(input: JoinInput): JoinResult {
    return this.repo.transaction((tx) => {
      const room = this.rooms.requireActiveRoom(tx);
      if (this.repo.countActiveParticipants(tx) >= this.config.roomCapacity) {
        throw new DomainError("ROOM_CAPACITY_REACHED");
      }
      const nameKey = displayNameKey(input.displayName);
      const departed = this.repo.listLeftParticipants(tx).find((row) => displayNameKey(row.displayName) === nameKey);

      let participant: ParticipantRow;
      if (departed) {
        const values = {
          displayName: input.displayName,
          reconnectTokenHash: input.reconnectTokenHash,
          lastSeenAt: input.now,
          leftAt: null,
        };
        this.repo.updateParticipant(departed.id, values, tx);
        participant = { ...departed, ...values };
      } else {
        participant = {
          id: input.participantId,
          displayName: input.displayName,
          reconnectTokenHash: input.reconnectTokenHash,
          joinedAt: input.now,
          lastSeenAt: input.now,
          leftAt: null,
        };
        this.repo.insertParticipant(participant, tx);
      }

      let currentRound: CurrentRoundMembership | null = null;
      const round = room.currentRoundId ? this.repo.getRound(room.currentRoundId, tx) : undefined;
      if (round && (round.status === "voting" || round.status === "revealed")) {
        // Late joiners are always added to the current round; after reveal they get an empty card.
        // A rejoining participant whose card stayed on the round keeps it.
        this.repo.addRoundParticipants(round.id, [participant.id], input.now, tx);
        const hasVoted = this.repo.getVote(round.id, participant.id, tx) !== null;
        currentRound = { roundId: round.id, status: round.status, hasVoted };
      }
      this.rooms.markOccupied(input.now, tx);
      return { participant, rejoined: departed !== undefined, currentRound };
    });
  }

  /** Loads a participant for resumption, distinguishing unknown from departed participants. */
  findResumable(participantId: string): ParticipantRow {
    this.rooms.requireActiveRoom();
    const participant = this.repo.getParticipant(participantId);
    if (!participant) throw new DomainError("PARTICIPANT_NOT_FOUND");
    if (participant.leftAt !== null || participant.reconnectTokenHash === null) {
      throw new DomainError("NOT_A_ROOM_PARTICIPANT");
    }
    return participant;
  }

  /**
   * Completes a resume after the credential was verified asynchronously. Re-validates inside a
   * transaction in case the participant left while the hash was being computed. Never rotates the token.
   */
  completeResume(participantId: string, verifiedTokenHash: string, now: number): ParticipantRow {
    return this.repo.transaction((tx) => {
      this.rooms.requireActiveRoom(tx);
      const participant = this.repo.getParticipant(participantId, tx);
      if (!participant || participant.leftAt !== null || participant.reconnectTokenHash !== verifiedTokenHash) {
        throw new DomainError("INVALID_RECONNECT_TOKEN");
      }
      this.repo.updateParticipant(participantId, { lastSeenAt: now }, tx);
      this.rooms.markOccupied(now, tx);
      return { ...participant, lastSeenAt: now };
    });
  }

  requireActiveParticipant(participantId: string): ParticipantRow {
    const participant = this.repo.getParticipant(participantId);
    if (!participant || participant.leftAt !== null) throw new DomainError("NOT_A_ROOM_PARTICIPANT");
    return participant;
  }

  findIfPresent(participantId: string): ParticipantRow | undefined {
    return this.repo.getParticipant(participantId);
  }

  rename(participantId: string, displayName: string, now: number): ParticipantRow {
    return this.repo.transaction((tx) => {
      const participant = this.repo.getParticipant(participantId, tx);
      if (!participant || participant.leftAt !== null) throw new DomainError("NOT_A_ROOM_PARTICIPANT");
      this.repo.updateParticipant(participantId, { displayName, lastSeenAt: now }, tx);
      this.rooms.touch(now, tx);
      return { ...participant, displayName, lastSeenAt: now };
    });
  }

  /**
   * Marks membership as left and revokes the reconnect credential. Round history is preserved: a card
   * already submitted stays on the round. A non-voter in a voting round is removed from its roster
   * because they no longer belong to the room and have no card to preserve.
   */
  leave(participantId: string, now: number): LeaveResult {
    return this.repo.transaction((tx) => {
      const participant = this.repo.getParticipant(participantId, tx);
      if (!participant || participant.leftAt !== null) throw new DomainError("NOT_A_ROOM_PARTICIPANT");
      this.repo.updateParticipant(participantId, { leftAt: now, reconnectTokenHash: null, lastSeenAt: now }, tx);

      const round = this.repo.getCurrentRound(tx);
      let removedFromRoster = false;
      let remainsOnRoster = false;
      if (round && this.repo.isInRoster(round.id, participantId, tx)) {
        const hasVote = this.repo.getVote(round.id, participantId, tx) !== null;
        if (round.status === "voting" && !hasVote) {
          this.repo.removeRoundParticipant(round.id, participantId, tx);
          removedFromRoster = true;
        } else {
          remainsOnRoster = true;
        }
      }
      this.rooms.touch(now, tx);
      return {
        participant: { ...participant, leftAt: now, reconnectTokenHash: null, lastSeenAt: now },
        currentRoundId: round?.id ?? null,
        removedFromRoster,
        remainsOnRoster,
      };
    });
  }

  recordSeen(participantId: string, now: number): void {
    this.repo.updateParticipant(participantId, { lastSeenAt: now });
  }
}
