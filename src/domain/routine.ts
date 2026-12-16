/**
 * Routine engine — pure functions shared by the UI, tests and (mirrored) the widget.
 * Rules are specified in docs/CONTRACTS.md §2.
 */
import type { ActivityDef, ISODate, RoutineEntry, RoutineVersion, Vacation, EntryStatus } from '../data/tables';
import { addDays, dow, hmToMinutes } from '../lib/date';
import { tsMs } from '../lib/util';

export interface DayActivity extends ActivityDef {
  status: EntryStatus;
  entry: RoutineEntry | null;
}

export interface DaySummary {
  date: ISODate;
  /** eligible = scheduled − not_applicable */
  e: number;
  c: number;
  skipped: number;
  vacation: boolean;
  tracked: boolean; // a routine version exists for the date
}

export const entryId = (date: ISODate, activityId: string) => `re:${date}:${activityId}`;

/** Versions sorted newest-first for fast lookup. */
export function sortVersions(versions: RoutineVersion[]): RoutineVersion[] {
  // Newest effective date first; same date → most recently edited wins (seeded defaults carry an ancient stamp).
  return versions
    .filter((v) => !v.deleted_at)
    .sort((a, b) => (a.effective_from !== b.effective_from ? (a.effective_from < b.effective_from ? 1 : -1) : tsMs(b.client_updated_at) - tsMs(a.client_updated_at) || (a.id < b.id ? 1 : -1)));
}

export function versionFor(date: ISODate, sortedDesc: RoutineVersion[]): RoutineVersion | null {
  for (const v of sortedDesc) if (v.effective_from <= date) return v;
  return null;
}

export function isVacation(date: ISODate, vacations: Vacation[]): boolean {
  return vacations.some((v) => !v.deleted_at && v.start_date <= date && date <= v.end_date);
}

export function scheduledFor(date: ISODate, sortedDesc: RoutineVersion[], vacations: Vacation[]): ActivityDef[] {
  if (isVacation(date, vacations)) return [];
  const v = versionFor(date, sortedDesc);
  if (!v) return [];
  const d = dow(date);
  return v.activities.filter((a) => a.days.includes(d));
}

export type EntryIndex = Map<string, RoutineEntry>;
export function indexEntries(entries: RoutineEntry[]): EntryIndex {
  const m: EntryIndex = new Map();
  for (const e of entries) if (!e.deleted_at) m.set(entryId(e.local_date, e.activity_id), e);
  return m;
}

export function dayActivities(date: ISODate, sortedDesc: RoutineVersion[], vacations: Vacation[], idx: EntryIndex): DayActivity[] {
  return scheduledFor(date, sortedDesc, vacations).map((a) => {
    const entry = idx.get(entryId(date, a.id)) ?? null;
    return { ...a, entry, status: entry?.status ?? 'pending' };
  });
}

export function summarize(date: ISODate, acts: DayActivity[], vacation: boolean, tracked: boolean): DaySummary {
  let e = 0;
  let c = 0;
  let skipped = 0;
  for (const a of acts) {
    if (a.status === 'not_applicable') continue;
    e++;
    if (a.status === 'completed') c++;
    if (a.status === 'skipped') skipped++;
  }
  return { date, e, c, skipped, vacation, tracked };
}

export function daySummaries(from: ISODate, to: ISODate, versions: RoutineVersion[], vacations: Vacation[], idx: EntryIndex): DaySummary[] {
  const sorted = sortVersions(versions);
  const out: DaySummary[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const vac = isVacation(d, vacations);
    const tracked = versionFor(d, sorted) !== null;
    out.push(summarize(d, dayActivities(d, sorted, vacations, idx), vac, tracked));
  }
  return out;
}

export const qualifies = (s: DaySummary, threshold: number) => s.e > 0 && s.c / s.e >= threshold - 1e-9;

/**
 * Current streak: walk back from today. Today counts only if it already qualifies
 * (a pending today never breaks it); e = 0 days (rest/vacation/untracked) are skipped.
 */
export function currentStreak(summaries: DaySummary[], today: ISODate, threshold: number): number {
  const byDate = new Map(summaries.map((s) => [s.date, s]));
  let streak = 0;
  const first = summaries[0]?.date ?? today;
  const t = byDate.get(today);
  if (t && qualifies(t, threshold)) streak = 1;
  let d = addDays(today, -1);
  while (d >= first) {
    const s = byDate.get(d);
    if (!s || s.e === 0) {
      d = addDays(d, -1);
      continue;
    }
    if (!qualifies(s, threshold)) break;
    streak++;
    d = addDays(d, -1);
  }
  return streak;
}

export function longestStreak(summaries: DaySummary[], threshold: number, today: ISODate): number {
  let best = 0;
  let run = 0;
  for (const s of summaries) {
    if (s.e === 0) continue;
    if (qualifies(s, threshold)) {
      run++;
      best = Math.max(best, run);
    } else if (s.date !== today) run = 0;
  }
  return best;
}

/** Consistency over a range = completed / eligible, ignoring today if it is still in progress. */
export function consistency(summaries: DaySummary[], today: ISODate): { rate: number | null; e: number; c: number } {
  let e = 0;
  let c = 0;
  for (const s of summaries) {
    if (s.date === today) {
      // count today's completions but not its pending items
      c += s.c;
      e += s.c;
      continue;
    }
    e += s.e;
    c += s.c;
  }
  return { rate: e ? c / e : null, e, c };
}

/** Per-activity streak: consecutive eligible days completed; unscheduled / n/a days skipped. */
export function activityStreak(activityId: string, today: ISODate, days: number, versions: RoutineVersion[], vacations: Vacation[], idx: EntryIndex) {
  const sorted = sortVersions(versions);
  let streak = 0;
  let best = 0;
  let run = 0;
  const start = addDays(today, -days);
  const statuses: { date: ISODate; status: EntryStatus | 'unscheduled' }[] = [];
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const sched = scheduledFor(d, sorted, vacations).some((a) => a.id === activityId);
    const st: EntryStatus | 'unscheduled' = sched ? (idx.get(entryId(d, activityId))?.status ?? 'pending') : 'unscheduled';
    statuses.push({ date: d, status: st });
    if (st === 'unscheduled' || st === 'not_applicable') continue;
    if (st === 'completed') {
      run++;
      best = Math.max(best, run);
    } else if (d !== today) run = 0;
  }
  for (let i = statuses.length - 1; i >= 0; i--) {
    const { date, status } = statuses[i];
    if (status === 'unscheduled' || status === 'not_applicable') continue;
    if (status === 'completed') streak++;
    else if (date === today && status === 'pending') continue;
    else break;
  }
  let done = 0;
  let elig = 0;
  for (const s of statuses) {
    if (s.status === 'unscheduled' || s.status === 'not_applicable') continue;
    if (s.date === today && s.status === 'pending') continue;
    elig++;
    if (s.status === 'completed') done++;
  }
  return { streak, best, rate: elig ? done / elig : null, statuses };
}

/** Is this activity's block still ahead of us today (evening before office end)? */
export function isLater(a: ActivityDef, nowMinutes: number, officeEnd: string, officeEnabled: boolean): boolean {
  return officeEnabled && a.block === 'evening' && nowMinutes < hmToMinutes(officeEnd);
}

/** The two cards the Daily Discipline view shows: first two pending activities in routine order. */
export function nextCards(acts: DayActivity[], n = 2): DayActivity[] {
  return acts.filter((a) => a.status === 'pending').slice(0, n);
}
