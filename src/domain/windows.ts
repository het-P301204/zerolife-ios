/**
 * Activity time windows shared by ZeroWisdom, the Life Score and the Daily Brief
 * (docs/V2_CONTRACTS.md §B "Missed" rules; docs/INTELLIGENCE.md).
 *
 * - A `morning` activity's window closes at office start (default 10:30) on its own date.
 * - `evening` and `anytime` activities close at the end of their date (23:59), so they are
 *   judged on the following day.
 * An open window is never a miss: pending inside its window is simply "not yet".
 */
import type { ActivityDef, ISODate, SettingsData } from '../data/tables';

export const DAY_MIN = 1440;
const DEFAULT_MORNING_END = 10 * 60 + 30;

/** Strict 24-hour "HH:MM" → minutes after midnight; anything else → null (never guessed). */
export function parseHM(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Minute of the day at which the morning block ends (office start, even when office hours are switched off). */
export function morningEndMin(office: Pick<SettingsData['office'], 'start'> | null | undefined): number {
  return parseHM(office?.start) ?? DEFAULT_MORNING_END;
}

/** Minute after local midnight (of the activity's own date) when its window closes. */
export function windowEndMin(a: Pick<ActivityDef, 'block'>, office: Pick<SettingsData['office'], 'start'> | null | undefined): number {
  return a.block === 'morning' ? morningEndMin(office) : DAY_MIN;
}

/** True when the activity's window on `date` has closed by (`today`, `nowMin`). */
export function windowEnded(a: Pick<ActivityDef, 'block'>, date: ISODate, today: ISODate, nowMin: number, office: Pick<SettingsData['office'], 'start'> | null | undefined): boolean {
  if (date < today) return true;
  if (date > today) return false;
  return nowMin >= windowEndMin(a, office);
}

/**
 * Bedtime-style clock times on an evening-anchored axis: times before noon belong to the night
 * after the date (00:30 → 24:30), so "after 23:30" comparisons survive midnight.
 */
export function eveningMinutes(hm: number): number {
  return hm < 12 * 60 ? hm + DAY_MIN : hm;
}
