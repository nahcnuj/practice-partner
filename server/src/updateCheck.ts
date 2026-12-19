// Pure timing rules for the update check, shared by the server action
// and the client scheduler. No SDK, database, or DOM imports here:
// both bundles can use the same "when do we look for a release?" rules.

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const DAILY_CHECK_HOUR = 9;

export interface UpdateCheckTiming {
  /** Manual check and the forced open/daily check always look. */
  force: boolean;
  lastCheckedAt: string | null;
  /** A failed look is retried on the next open instead of waiting 6h. */
  checkError?: string | null;
  nowMs?: number;
  intervalMs?: number;
}

/** Whether this call should actually fetch version.json. */
export function shouldRunUpdateCheck(input: UpdateCheckTiming): boolean {
  if (input.force) return true;
  if (input.checkError) return true;
  if (!input.lastCheckedAt) return true;
  const parsed = Date.parse(input.lastCheckedAt);
  if (!Number.isFinite(parsed)) return true;
  const now = input.nowMs ?? Date.now();
  return now - parsed >= (input.intervalMs ?? UPDATE_CHECK_INTERVAL_MS);
}

/**
 * Milliseconds until the next local morning check (9:00 by default).
 * The client also checks on open, so a Space that was closed at 9:00
 * catches up the moment it is opened.
 */
export function msUntilNextDailyCheck(now: Date, hour = DAILY_CHECK_HOUR): number {
  const next = new Date(now.getTime());
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}
