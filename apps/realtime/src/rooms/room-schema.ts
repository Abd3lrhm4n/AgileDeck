import { sql } from "drizzle-orm";
import { type AnySQLiteColumn, check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const ROOM_ROW_ID = "room";
export const ROOM_STATUSES = ["active", "expired"] as const;
export const ROUND_STATUSES = ["voting", "revealed", "cancelled"] as const;

export const round = sqliteTable(
  "Round",
  {
    id: text().primaryKey(),
    roundNumber: integer().notNull(),
    title: text(),
    status: text({ enum: ROUND_STATUSES }).notNull(),
    startedAt: integer().notNull(),
    revealedAt: integer(),
  },
  (table) => [
    uniqueIndex("Round_roundNumber_unique").on(table.roundNumber),
    check("Round_status_check", sql`${table.status} IN ('voting', 'revealed', 'cancelled')`),
  ],
);

/**
 * Single-row room table. The raw room code is intentionally not stored; the Durable Object identity
 * and the directory registration are sufficient for routing.
 */
export const room = sqliteTable(
  "Room",
  {
    id: text().primaryKey(),
    directoryCodeHash: text().notNull(),
    createdAt: integer().notNull(),
    status: text({ enum: ROOM_STATUSES }).notNull(),
    passwordSalt: text(),
    passwordHash: text(),
    passwordKdf: text(),
    deckValuesJson: text().notNull(),
    currentRoundId: text().references((): AnySQLiteColumn => round.id),
    lastActivityAt: integer().notNull(),
    emptySinceAt: integer(),
    expiresAt: integer(),
  },
  (table) => [
    check("Room_singleton_check", sql`${table.id} = 'room'`),
    check("Room_status_check", sql`${table.status} IN ('active', 'expired')`),
  ],
);

export const participant = sqliteTable(
  "Participant",
  {
    id: text().primaryKey(),
    displayName: text().notNull(),
    reconnectTokenHash: text(),
    joinedAt: integer().notNull(),
    lastSeenAt: integer(),
    leftAt: integer(),
  },
  (table) => [
    index("Participant_joinedAt_idx").on(table.joinedAt),
    index("Participant_leftAt_idx").on(table.leftAt),
  ],
);

export const roundParticipant = sqliteTable(
  "RoundParticipant",
  {
    roundId: text()
      .notNull()
      .references(() => round.id),
    participantId: text()
      .notNull()
      .references(() => participant.id),
    addedAt: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.roundId, table.participantId] }),
    index("RoundParticipant_roundId_idx").on(table.roundId),
  ],
);

export const vote = sqliteTable(
  "Vote",
  {
    roundId: text()
      .notNull()
      .references(() => round.id),
    participantId: text()
      .notNull()
      .references(() => participant.id),
    value: text().notNull(),
    submittedAt: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.roundId, table.participantId] }), index("Vote_roundId_idx").on(table.roundId)],
);

export const completedCommand = sqliteTable(
  "CompletedCommand",
  {
    sequence: integer().primaryKey({ autoIncrement: true }),
    participantId: text()
      .notNull()
      .references(() => participant.id),
    requestId: text().notNull(),
  },
  (table) => [uniqueIndex("CompletedCommand_participant_request_unique").on(table.participantId, table.requestId)],
);

export type RoomRow = typeof room.$inferSelect;
export type ParticipantRow = typeof participant.$inferSelect;
export type RoundRow = typeof round.$inferSelect;
export type RoundParticipantRow = typeof roundParticipant.$inferSelect;
export type VoteRow = typeof vote.$inferSelect;

export const roomSchema = { room, participant, round, roundParticipant, vote, completedCommand };
