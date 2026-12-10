const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** Human-readable retention period, for example "24 hours" or "90 minutes". */
export function formatDuration(ms: number): string {
  if (ms >= HOUR_MS && ms % HOUR_MS === 0) return plural(ms / HOUR_MS, "hour");
  if (ms >= MINUTE_MS) return plural(Math.round(ms / MINUTE_MS), "minute");
  return plural(Math.max(1, Math.round(ms / 1000)), "second");
}
