import type { PublicParticipant, PublicRoom, RoomSnapshot, RoundView } from "@scrum-poker/contracts";
import type { RuntimeConfig } from "../shared/config";
import { DomainError } from "../shared/errors";
import type { PasswordVerifier } from "../security/password";
import type { RoomDb, RoomRepository } from "./room-repository";
import type { ParticipantRow, RoomRow, RoundRow } from "./room-schema";

export interface InitializeRoomInput {
  codeHash: string;
  deckValues: readonly string[];
  passwordVerifier: PasswordVerifier | null;
  creator: { participantId: string; displayName: string; reconnectTokenHash: string };
  now: number;
}

export type ExpireResult = { expired: true; codeHash: string } | { expired: false; nextCheckAt: number | null };

/** Room lifecycle (creation, retention, expiry) and sanitized read models. */
export class RoomService {
  constructor(
    private readonly repo: RoomRepository,
    private readonly config: RuntimeConfig,
  ) {}

  /**
   * Creates the room and its first participant atomically. The creator is an ordinary participant.
   * The room starts "empty" so that a room whose creator never connects still expires.
   */
  initialize(input: InitializeRoomInput): void {
    this.repo.transaction((tx) => {
      const existing = this.repo.getRoom(tx);
      if (existing?.status === "active") {
        if (existing.directoryCodeHash === input.codeHash) throw new Error("Room is already initialized.");
        throw new Error("Room object belongs to a different code hash.");
      }
      if (existing) {
        // Expired tombstone of an earlier room with the same code: start over cleanly.
        this.repo.deleteApplicationRows(tx);
        this.repo.deleteRoomRow(tx);
      }
      this.repo.insertRoom(
        {
          directoryCodeHash: input.codeHash,
          createdAt: input.now,
          status: "active",
          passwordSalt: input.passwordVerifier?.salt ?? null,
          passwordHash: input.passwordVerifier?.hash ?? null,
          passwordKdf: input.passwordVerifier?.kdf ?? null,
          deckValuesJson: JSON.stringify(input.deckValues),
          currentRoundId: null,
          lastActivityAt: input.now,
          emptySinceAt: input.now,
          expiresAt: input.now + this.config.emptyRoomRetentionMs,
        },
        tx,
      );
      this.repo.insertParticipant(
        {
          id: input.creator.participantId,
          displayName: input.creator.displayName,
          reconnectTokenHash: input.creator.reconnectTokenHash,
          joinedAt: input.now,
          lastSeenAt: null,
          leftAt: null,
        },
        tx,
      );
    });
  }

  getRoom(db?: RoomDb): RoomRow | undefined {
    return this.repo.getRoom(db);
  }

  /** Commits a synchronous command and its bounded retry receipt together, including across hibernation. */
  executeCommand<T>(participantId: string, requestId: string | undefined, execute: () => T): T | undefined {
    return this.repo.transaction((tx) => {
      if (requestId !== undefined && this.repo.hasCompletedCommand(participantId, requestId, tx)) return undefined;
      const result = execute();
      if (requestId !== undefined) this.repo.recordCompletedCommand(participantId, requestId, tx);
      return result;
    });
  }

  requireActiveRoom(db?: RoomDb): RoomRow {
    const room = this.repo.getRoom(db);
    if (!room || room.status !== "active") throw new DomainError("ROOM_UNAVAILABLE");
    return room;
  }

  /** True when the room is unusable: missing, expired, or past its retention deadline. */
  isUnavailable(now: number): boolean {
    const room = this.repo.getRoom();
    return !room || room.status !== "active" || (room.expiresAt !== null && room.expiresAt <= now);
  }

  deckValues(room: RoomRow): string[] {
    return JSON.parse(room.deckValuesJson) as string[];
  }

  passwordVerifier(room: RoomRow): PasswordVerifier | null {
    if (!room.passwordHash || !room.passwordSalt || !room.passwordKdf) return null;
    return { hash: room.passwordHash, salt: room.passwordSalt, kdf: room.passwordKdf };
  }

  /** A participant connected: the room is no longer empty and its retention deadline is cleared. */
  markOccupied(now: number, db?: RoomDb): void {
    this.repo.updateRoom({ emptySinceAt: null, expiresAt: null, lastActivityAt: now }, db);
  }

  /** The last participant socket closed: start the retention deadline. Returns the deadline. */
  markEmpty(now: number): number {
    const expiresAt = now + this.config.emptyRoomRetentionMs;
    this.repo.updateRoom({ emptySinceAt: now, expiresAt });
    return expiresAt;
  }

  touch(now: number, db?: RoomDb): void {
    this.repo.updateRoom({ lastActivityAt: now }, db);
  }

  /**
   * Expires the room when its retention deadline has passed and nobody is connected. Application rows
   * are deleted transactionally; a minimal tombstone is kept so late probes get a clean unavailable response.
   */
  expireIfDue(now: number, hasConnectedParticipants: boolean): ExpireResult {
    return this.repo.transaction((tx) => {
      const room = this.repo.getRoom(tx);
      if (!room) return { expired: false, nextCheckAt: null };
      if (room.status === "expired") return { expired: true, codeHash: room.directoryCodeHash };
      if (hasConnectedParticipants) {
        if (room.expiresAt !== null) this.repo.updateRoom({ emptySinceAt: null, expiresAt: null }, tx);
        return { expired: false, nextCheckAt: null };
      }
      if (room.expiresAt === null) return { expired: false, nextCheckAt: null };
      if (room.expiresAt > now) return { expired: false, nextCheckAt: room.expiresAt };

      this.repo.deleteApplicationRows(tx);
      this.repo.updateRoom(
        {
          status: "expired",
          passwordSalt: null,
          passwordHash: null,
          passwordKdf: null,
          currentRoundId: null,
          emptySinceAt: null,
          expiresAt: null,
          lastActivityAt: now,
        },
        tx,
      );
      return { expired: true, codeHash: room.directoryCodeHash };
    });
  }

  /** Removes a room whose directory reservation was never activated. Idempotent. */
  discardAbandonedInitialization(codeHash: string): boolean {
    return this.repo.transaction((tx) => {
      const room = this.repo.getRoom(tx);
      if (!room || room.directoryCodeHash !== codeHash) return false;
      this.repo.deleteApplicationRows(tx);
      this.repo.deleteRoomRow(tx);
      return true;
    });
  }

  toPublicParticipant(row: ParticipantRow, online: ReadonlySet<string>): PublicParticipant {
    return {
      id: row.id,
      displayName: row.displayName,
      joinedAt: row.joinedAt,
      isOnline: row.leftAt === null && online.has(row.id),
      hasLeft: row.leftAt !== null,
    };
  }

  toPublicRoom(room: RoomRow): PublicRoom {
    return {
      status: room.status,
      passwordRequired: room.passwordHash !== null,
      deckValues: this.deckValues(room),
      createdAt: room.createdAt,
      capacity: this.config.roomCapacity,
      emptyRoomRetentionMs: this.config.emptyRoomRetentionMs,
    };
  }

  /** Public round view. Vote values are included only once the round is revealed. */
  buildRoundView(round: RoundRow, db?: RoomDb): RoundView {
    const roster = this.repo.listRoster(round.id, db);
    const revealed = round.status === "revealed";
    return {
      id: round.id,
      roundNumber: round.roundNumber,
      title: round.title,
      status: round.status,
      startedAt: round.startedAt,
      revealedAt: round.revealedAt,
      roster: roster.map((entry) => ({ participantId: entry.participantId, hasVoted: entry.voteValue !== null })),
      eligibleCount: roster.length,
      submittedCount: roster.filter((entry) => entry.voteValue !== null).length,
      cards: revealed ? roster.map((entry) => ({ participantId: entry.participantId, value: entry.voteValue })) : null,
    };
  }

  /** Full, sanitized state for one participant; never contains verifiers, token hashes or others' hidden votes. */
  buildSnapshot(selfParticipantId: string, online: ReadonlySet<string>): RoomSnapshot {
    const room = this.requireActiveRoom();
    const currentRound = room.currentRoundId ? this.repo.getRound(room.currentRoundId) : undefined;
    const participants = this.repo
      .listVisibleParticipants(currentRound?.id ?? null)
      .map((row) => this.toPublicParticipant(row, online));
    const myVote =
      currentRound?.status === "voting" ? this.repo.getVote(currentRound.id, selfParticipantId) : null;
    return {
      room: this.toPublicRoom(room),
      selfParticipantId,
      participants,
      currentRound: currentRound ? this.buildRoundView(currentRound) : null,
      myVote,
    };
  }
}
