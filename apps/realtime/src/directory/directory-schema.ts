import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const REGISTRATION_STATUSES = ["reserved", "active"] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

/**
 * Directory of registered rooms. Stores only the keyed HMAC of each room code, never the raw code,
 * and never passwords, participants, credentials, or votes.
 */
export const roomRegistration = sqliteTable(
  "RoomRegistration",
  {
    codeHash: text().primaryKey(),
    roomObjectId: text().notNull(),
    status: text({ enum: REGISTRATION_STATUSES }).notNull(),
    createdAt: integer().notNull(),
    reservationExpiresAt: integer(),
  },
  (table) => [
    index("RoomRegistration_status_reservationExpiresAt_idx").on(table.status, table.reservationExpiresAt),
    check("RoomRegistration_status_check", sql`${table.status} IN ('reserved', 'active')`),
  ],
);

export type RoomRegistrationRow = typeof roomRegistration.$inferSelect;

export const directorySchema = { roomRegistration };
