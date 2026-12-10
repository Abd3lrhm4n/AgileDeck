import { and, asc, eq, lte, min } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { type RoomRegistrationRow, type directorySchema, roomRegistration } from "./directory-schema";

export type DirectoryDatabase = DrizzleSqliteDODatabase<typeof directorySchema>;

export class DirectoryRepository {
  constructor(private readonly db: DirectoryDatabase) {}

  find(codeHash: string): RoomRegistrationRow | undefined {
    return this.db.select().from(roomRegistration).where(eq(roomRegistration.codeHash, codeHash)).get();
  }

  /** Atomically reserves a code hash. Returns false if the hash is already reserved or active. */
  reserve(codeHash: string, roomObjectId: string, now: number, reservationExpiresAt: number): boolean {
    return this.db.transaction((tx) => {
      const existing = tx.select().from(roomRegistration).where(eq(roomRegistration.codeHash, codeHash)).get();
      if (existing) return false;
      tx.insert(roomRegistration)
        .values({ codeHash, roomObjectId, status: "reserved", createdAt: now, reservationExpiresAt })
        .run();
      return true;
    });
  }

  /**
   * Marks an unexpired reservation active. Idempotent for already-active registrations. An expired
   * reservation can never be activated, which makes abandoned-reservation cleanup race-free.
   */
  activate(codeHash: string, now: number): boolean {
    return this.db.transaction((tx) => {
      const row = tx.select().from(roomRegistration).where(eq(roomRegistration.codeHash, codeHash)).get();
      if (!row) return false;
      if (row.status === "active") return true;
      if (row.reservationExpiresAt === null || row.reservationExpiresAt <= now) return false;
      tx.update(roomRegistration)
        .set({ status: "active", reservationExpiresAt: null })
        .where(eq(roomRegistration.codeHash, codeHash))
        .run();
      return true;
    });
  }

  isActive(codeHash: string): boolean {
    return this.find(codeHash)?.status === "active";
  }

  /** Releases a reservation that was never activated (failed creation). */
  release(codeHash: string): void {
    this.db
      .delete(roomRegistration)
      .where(and(eq(roomRegistration.codeHash, codeHash), eq(roomRegistration.status, "reserved")))
      .run();
  }

  /** Removes a registration owned by the given Room Durable Object, whatever its status. */
  unregister(codeHash: string, roomObjectId: string): void {
    this.db
      .delete(roomRegistration)
      .where(and(eq(roomRegistration.codeHash, codeHash), eq(roomRegistration.roomObjectId, roomObjectId)))
      .run();
  }

  listExpiredReservations(now: number, limit: number): RoomRegistrationRow[] {
    return this.db
      .select()
      .from(roomRegistration)
      .where(and(eq(roomRegistration.status, "reserved"), lte(roomRegistration.reservationExpiresAt, now)))
      .orderBy(asc(roomRegistration.reservationExpiresAt))
      .limit(limit)
      .all();
  }

  deleteExpiredReservation(codeHash: string, now: number): void {
    this.db
      .delete(roomRegistration)
      .where(
        and(
          eq(roomRegistration.codeHash, codeHash),
          eq(roomRegistration.status, "reserved"),
          lte(roomRegistration.reservationExpiresAt, now),
        ),
      )
      .run();
  }

  nextReservationDeadline(): number | null {
    const row = this.db
      .select({ next: min(roomRegistration.reservationExpiresAt) })
      .from(roomRegistration)
      .where(eq(roomRegistration.status, "reserved"))
      .get();
    return row?.next ?? null;
  }
}
