import { DomainError } from "../shared/errors";
import type { RoomRepository } from "../rooms/room-repository";
import type { RoundRow } from "../rooms/room-schema";
import type { RoomService } from "../rooms/room-service";

export interface VoteProgress {
  roundId: string;
  eligibleCount: number;
  submittedCount: number;
}

export interface CastVoteResult {
  roundId: string;
  /** False when the participant replaced an earlier vote; hasVoted did not change. */
  statusChanged: boolean;
  progress: VoteProgress;
}

/** Round lifecycle and voting. Any authenticated participant may start, reveal or cancel. */
export class VotingService {
  constructor(
    private readonly repo: RoomRepository,
    private readonly rooms: RoomService,
  ) {}

  /** Starts a new round containing every participant who has not explicitly left. */
  startRound(title: string | null, now: number, newRoundId: string): RoundRow {
    return this.repo.transaction((tx) => {
      const room = this.rooms.requireActiveRoom(tx);
      const current = room.currentRoundId ? this.repo.getRound(room.currentRoundId, tx) : undefined;
      if (current?.status === "voting") throw new DomainError("ROUND_IN_PROGRESS");

      const round: RoundRow = {
        id: newRoundId,
        roundNumber: this.repo.nextRoundNumber(tx),
        title,
        status: "voting",
        startedAt: now,
        revealedAt: null,
      };
      this.repo.insertRound(round, tx);
      const members = this.repo.listActiveParticipants(tx).map((participant) => participant.id);
      this.repo.addRoundParticipants(round.id, members, now, tx);
      this.repo.updateRoom({ currentRoundId: round.id, lastActivityAt: now }, tx);
      return round;
    });
  }

  /** Creates or replaces the participant's vote. The vote is persisted before any broadcast. */
  castVote(participantId: string, value: string, now: number): CastVoteResult {
    return this.repo.transaction((tx) => {
      const room = this.rooms.requireActiveRoom(tx);
      const round = room.currentRoundId ? this.repo.getRound(room.currentRoundId, tx) : undefined;
      if (!round) throw new DomainError("ROUND_NOT_FOUND");
      if (round.status === "revealed") throw new DomainError("ROUND_ALREADY_REVEALED");
      if (round.status !== "voting") throw new DomainError("ROUND_NOT_VOTING");
      if (!this.repo.isInRoster(round.id, participantId, tx)) throw new DomainError("NOT_ELIGIBLE_FOR_ROUND");
      if (!this.rooms.deckValues(room).includes(value)) throw new DomainError("INVALID_VOTE_VALUE");

      const hadVote = this.repo.getVote(round.id, participantId, tx) !== null;
      this.repo.upsertVote(round.id, participantId, value, now, tx);
      this.rooms.touch(now, tx);
      return { roundId: round.id, statusChanged: !hadVote, progress: this.progress(round.id, tx) };
    });
  }

  /** Reveals every roster card; participants without a vote get an empty (null) card. */
  revealRound(now: number): RoundRow {
    return this.repo.transaction((tx) => {
      const room = this.rooms.requireActiveRoom(tx);
      const round = room.currentRoundId ? this.repo.getRound(room.currentRoundId, tx) : undefined;
      if (!round) throw new DomainError("ROUND_NOT_FOUND");
      if (round.status === "revealed") throw new DomainError("ROUND_ALREADY_REVEALED");
      if (round.status !== "voting") throw new DomainError("ROUND_NOT_VOTING");
      this.repo.updateRound(round.id, { status: "revealed", revealedAt: now }, tx);
      this.rooms.touch(now, tx);
      return { ...round, status: "revealed", revealedAt: now };
    });
  }

  cancelRound(now: number): RoundRow {
    return this.repo.transaction((tx) => {
      const room = this.rooms.requireActiveRoom(tx);
      const round = room.currentRoundId ? this.repo.getRound(room.currentRoundId, tx) : undefined;
      if (!round) throw new DomainError("ROUND_NOT_FOUND");
      if (round.status === "revealed") throw new DomainError("ROUND_ALREADY_REVEALED");
      if (round.status !== "voting") throw new DomainError("ROUND_NOT_VOTING");
      this.repo.updateRound(round.id, { status: "cancelled" }, tx);
      this.repo.updateRoom({ currentRoundId: null, lastActivityAt: now }, tx);
      return { ...round, status: "cancelled" };
    });
  }

  progress(roundId: string, db?: Parameters<RoomRepository["listRoster"]>[1]): VoteProgress {
    const roster = this.repo.listRoster(roundId, db);
    return {
      roundId,
      eligibleCount: roster.length,
      submittedCount: roster.filter((entry) => entry.voteValue !== null).length,
    };
  }
}
