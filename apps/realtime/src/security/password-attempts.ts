export const PASSWORD_FAILURE_WINDOW_MS = 60_000;
export const PASSWORD_FAILURE_MAX = 5;

/**
 * Best-effort throttling of failed room-password attempts, keyed by room-code hash.
 * Uses the Workers Rate Limiting binding when configured (approximate, per Cloudflare location) and
 * an in-memory sliding window otherwise. Lockouts are held in memory and are therefore also best-effort.
 */
export class PasswordAttemptGuard {
  private lockedUntil = 0;
  private failures: number[] = [];

  constructor(private readonly limiter: RateLimit | undefined) {}

  isLocked(now: number): boolean {
    return now < this.lockedUntil;
  }

  async recordFailure(key: string, now: number): Promise<void> {
    let exceeded: boolean;
    if (this.limiter) {
      const { success } = await this.limiter.limit({ key: `password:${key}` });
      exceeded = !success;
    } else {
      this.failures = this.failures.filter((at) => at > now - PASSWORD_FAILURE_WINDOW_MS);
      this.failures.push(now);
      exceeded = this.failures.length > PASSWORD_FAILURE_MAX;
    }
    if (exceeded) this.lockedUntil = now + PASSWORD_FAILURE_WINDOW_MS;
  }
}
