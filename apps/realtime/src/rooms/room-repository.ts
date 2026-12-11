import { and, asc, count, desc, eq, isNotNull, isNull, max, notInArray } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import {
  type ParticipantRow,
  ROOM_ROW_ID,
  type RoomRow,
  type RoundRow,
  completedCommand,
  participant,
  room,
  type roomSchema,
  round,
  roundParticipant,
  vote,
} from "./room-schema";

export type RoomDatabase = DrizzleSqliteDODatabase<typeof roomSchema>;
type Tx = Parameters<Parameters<RoomDatabase["transaction"]>[0]>[0];
export type RoomDb = RoomDatabase | Tx;
export const MAX_COMPLETED_COMMANDS = 512;

export interface RosterRow {
  participantId: string;
  joinedAt: number;
  voteValue: string | null;
}

/**
 * Synchronous data access for one Room Durable Object's SQLite database. Every method accepts an
 * optional transaction handle so services can compose several statements atomically.
 */
export class RoomRepository {
  constructor(readonly db: RoomDatabase) {}

  transaction<T>(fn: (tx: Tx) => T): T {
    return this.db.transaction(fn);
  }

  hasCompletedCommand(participantId: string, requestId: string, db: RoomDb = this.db): boolean {
    return db
      .select({ sequence: completedCommand.sequence })
      .from(completedCommand)
      .where(and(eq(completedCommand.participantId, participantId), eq(completedCommand.requestId, requestId)))
      .get() !== undefined;
  }

  recordCompletedCommand(participantId: string, requestId: string, db: RoomDb): void {
    db.insert(completedCommand).values({ participantId, requestId }).run();
    const retained = db
      .select({ sequence: completedCommand.sequence })
      .from(completedCommand)
      .orderBy(desc(completedCommand.sequence))
      .limit(MAX_COMPLETED_COMMANDS);
    db.delete(completedCommand).where(notInArray(completedCommand.sequence, retained)).run();
  }

  getRoom(db: RoomDb = this.db): RoomRow | undefined {
    return db.select().from(room).where(eq(room.id, ROOM_ROW_ID)).get();
  }

  insertRoom(values: Omit<typeof room.$inferInsert, "id">, db: RoomDb = this.db): void {
    db.insert(room)
      .values({ ...values, id: ROOM_ROW_ID })
      .run();
  }

  updateRoom(values: Partial<Omit<RoomRow, "id">>, db: RoomDb = this.db): void {
    db.update(room).set(values).where(eq(room.id, ROOM_ROW_ID)).run();
  }

  deleteRoomRow(db: RoomDb = this.db): void {
    db.delete(room).where(eq(room.id, ROOM_ROW_ID)).run();
  }

  /** Deletes all round, vote and participant rows (the Room row is left for the caller to handle). */
  deleteApplicationRows(db: RoomDb = this.db): void {
    db.update(room).set({ currentRoundId: null }).where(eq(room.id, ROOM_ROW_ID)).run();
    db.delete(completedCommand).run();
    db.delete(vote).run();
    db.delete(roundParticipant).run();
    db.delete(round).run();
    db.delete(participant).run();
  }

  getParticipant(participantId: string, db: RoomDb = this.db): ParticipantRow | undefined {
    return db.select().from(participant).where(eq(participant.id, participantId)).get();
  }

  insertParticipant(values: typeof participant.$inferInsert, db: RoomDb = this.db): void {
    db.insert(participant).values(values).run();
  }

  updateParticipant(participantId: string, values: Partial<Omit<ParticipantRow, "id">>, db: RoomDb = this.db): void {
    db.update(participant).set(values).where(eq(participant.id, participantId)).run();
  }

  countActiveParticipants(db: RoomDb = this.db): number {
    const row = db.select({ value: count() }).from(participant).where(isNull(participant.leftAt)).get();
    return row?.value ?? 0;
  }

  /** Participants who have left, most recently departed first. */
  listLeftParticipants(db: RoomDb = this.db): ParticipantRow[] {
    return db
      .select()
      .from(participant)
      .where(isNotNull(participant.leftAt))
      .orderBy(desc(participant.leftAt), desc(participant.joinedAt))
      .all();
  }

  listActiveParticipants(db: RoomDb = this.db): ParticipantRow[] {
    return db
      .select()
      .from(participant)
      .where(isNull(participant.leftAt))
      .orderBy(asc(participant.joinedAt), asc(participant.id))
      .all();
  }

  /** Participants who have not left, plus left participants still on the given round's roster. */
  listVisibleParticipants(currentRoundId: string | null, db: RoomDb = this.db): ParticipantRow[] {
    const active = this.listActiveParticipants(db);
    if (!currentRoundId) return active;
    const rosterLeft = db
      .select({ participant })
      .from(roundParticipant)
      .innerJoin(participant, eq(participant.id, roundParticipant.participantId))
      .where(eq(roundParticipant.roundId, currentRoundId))
      .all()
      .map((row) => row.participant)
      .filter((row) => row.leftAt !== null);
    return [...active, ...rosterLeft].sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
  }

  getRound(roundId: string, db: RoomDb = this.db): RoundRow | undefined {
    return db.select().from(round).where(eq(round.id, roundId)).get();
  }

  getCurrentRound(db: RoomDb = this.db): RoundRow | undefined {
    const current = this.getRoom(db)?.currentRoundId;
    return current ? this.getRound(current, db) : undefined;
  }

  nextRoundNumber(db: RoomDb = this.db): number {
    const row = db.select({ value: max(round.roundNumber) }).from(round).get();
    return (row?.value ?? 0) + 1;
  }

  latestRound(db: RoomDb = this.db): RoundRow | undefined {
    return db.select().from(round).orderBy(desc(round.roundNumber)).limit(1).get();
  }

  insertRound(values: typeof round.$inferInsert, db: RoomDb = this.db): void {
    db.insert(round).values(values).run();
  }

  updateRound(roundId: string, values: Partial<Omit<RoundRow, "id">>, db: RoomDb = this.db): void {
    db.update(round).set(values).where(eq(round.id, roundId)).run();
  }

  addRoundParticipants(roundId: string, participantIds: readonly string[], addedAt: number, db: RoomDb = this.db): void {
    if (participantIds.length === 0) return;
    db.insert(roundParticipant)
      .values(participantIds.map((participantId) => ({ roundId, participantId, addedAt })))
      .onConflictDoNothing()
      .run();
  }

  removeRoundParticipant(roundId: string, participantId: string, db: RoomDb = this.db): void {
    db.delete(roundParticipant)
      .where(and(eq(roundParticipant.roundId, roundId), eq(roundParticipant.participantId, participantId)))
      .run();
  }

  isInRoster(roundId: string, participantId: string, db: RoomDb = this.db): boolean {
    const row = db
      .select({ participantId: roundParticipant.participantId })
      .from(roundParticipant)
      .where(and(eq(roundParticipant.roundId, roundId), eq(roundParticipant.participantId, participantId)))
      .get();
    return row !== undefined;
  }

  /** Roster for a round with each participant's vote (if any), ordered by join time. */
  listRoster(roundId: string, db: RoomDb = this.db): RosterRow[] {
    return db
      .select({ participantId: roundParticipant.participantId, joinedAt: participant.joinedAt, voteValue: vote.value })
      .from(roundParticipant)
      .innerJoin(participant, eq(participant.id, roundParticipant.participantId))
      .leftJoin(vote, and(eq(vote.roundId, roundParticipant.roundId), eq(vote.participantId, roundParticipant.participantId)))
      .where(eq(roundParticipant.roundId, roundId))
      .orderBy(asc(participant.joinedAt), asc(participant.id))
      .all();
  }

  getVote(roundId: string, participantId: string, db: RoomDb = this.db): string | null {
    const row = db
      .select({ value: vote.value })
      .from(vote)
      .where(and(eq(vote.roundId, roundId), eq(vote.participantId, participantId)))
      .get();
    return row?.value ?? null;
  }

  upsertVote(roundId: string, participantId: string, value: string, submittedAt: number, db: RoomDb = this.db): void {
    db.insert(vote)
      .values({ roundId, participantId, value, submittedAt })
      .onConflictDoUpdate({ target: [vote.roundId, vote.participantId], set: { value, submittedAt } })
      .run();
  }

  countVotes(roundId: string, db: RoomDb = this.db): number {
    const row = db.select({ value: count() }).from(vote).where(eq(vote.roundId, roundId)).get();
    return row?.value ?? 0;
  }
}
