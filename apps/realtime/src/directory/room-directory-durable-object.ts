import { DurableObject } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import directoryMigrations from "../../drizzle/directory-migrations/migrations.js";
import type { Env } from "../env";
import { type RuntimeConfig, readConfig } from "../shared/config";
import { logEvent } from "../shared/log";
import { type DirectoryDatabase, DirectoryRepository } from "./directory-repository";
import { directorySchema } from "./directory-schema";

const CLEANUP_BATCH_SIZE = 25;
const CLEANUP_RETRY_MS = 30_000;

/**
 * Control-plane registry of room-code hashes. Consulted before any Room Durable Object is invoked so
 * that unknown room codes never instantiate per-room objects. Live room traffic never passes through it.
 */
export class RoomDirectoryDurableObject extends DurableObject<Env> {
  private readonly db: DirectoryDatabase;
  private readonly repository: DirectoryRepository;
  private readonly config: RuntimeConfig;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.config = readConfig(env);
    this.db = drizzle(ctx.storage, { schema: directorySchema });
    this.repository = new DirectoryRepository(this.db);
    // Startup barrier: no request may query an unmigrated schema.
    void ctx.blockConcurrencyWhile(async () => {
      await migrate(this.db, directoryMigrations);
    });
  }

  async reserve(codeHash: string, roomObjectId: string): Promise<boolean> {
    const now = Date.now();
    const expiresAt = now + this.config.reservationTtlMs;
    const reserved = this.repository.reserve(codeHash, roomObjectId, now, expiresAt);
    if (reserved) await this.scheduleCleanup(expiresAt);
    return reserved;
  }

  async activate(codeHash: string): Promise<boolean> {
    return this.repository.activate(codeHash, Date.now());
  }

  async isActive(codeHash: string): Promise<boolean> {
    return this.repository.isActive(codeHash);
  }

  async release(codeHash: string): Promise<void> {
    this.repository.release(codeHash);
  }

  async unregister(codeHash: string, roomObjectId: string): Promise<void> {
    this.repository.unregister(codeHash, roomObjectId);
  }

  /** Removes abandoned reservations after asking their Room Durable Object to discard partial data. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    let retryNeeded = false;
    for (const registration of this.repository.listExpiredReservations(now, CLEANUP_BATCH_SIZE)) {
      try {
        const roomStub = this.env.ROOMS.get(this.env.ROOMS.idFromString(registration.roomObjectId));
        await roomStub.discardAbandonedInitialization(registration.codeHash);
        this.repository.deleteExpiredReservation(registration.codeHash, now);
        logEvent("directory.reservation_expired");
      } catch (error) {
        retryNeeded = true;
        logEvent("directory.reservation_cleanup_failed", { error: error instanceof Error ? error.name : "unknown" });
      }
    }

    const next = this.repository.nextReservationDeadline();
    if (next !== null) {
      // Failed rows still have past deadlines; do not let those bypass the retry backoff.
      const earliestRetry = Date.now() + (retryNeeded ? CLEANUP_RETRY_MS : 1);
      await this.ctx.storage.setAlarm(Math.max(next, earliestRetry));
    }
  }

  private async scheduleCleanup(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }
}
