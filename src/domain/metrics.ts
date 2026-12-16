/** Pure metric calculations for weight, expenses, reading, gym, sleep, water and learning. */
import type { ActivityKind, Book, Expense, ISODate, ReadingSession, RoutineEntry, RoutineVersion, SettingsData, SleepLog, WaterLog, WeightLog, Workout, LearningLog, GrowthLog } from '../data/tables';
import { addDays, startOfMonth, endOfMonth, startOfWeek, startOfYear, diffDays, daysInMonth } from '../lib/date';
import { clamp, sum } from '../lib/util';

/* ─── Activity identity (D-23) ─── */
/**
 * Every activity id that has ever had `kind` in any routine version, plus the default id (the
 * kind's own name). Module statistics use this so a renamed or custom activity of the same kind
 * still counts, and history recorded under an earlier version's id is not lost.
 */
export function kindIds(versions: RoutineVersion[], kind: ActivityKind): Set<string> {
  const ids = new Set<string>([kind]);
  for (const v of versions) if (!v.deleted_at) for (const a of v.activities ?? []) if (a.kind === kind) ids.add(a.id);
  return ids;
}
const GYM_IDS = new Set(['gym']);
const READ_IDS = new Set(['read']);

/* ─── Weight ─── */
/** Width of the maintain band in kg: within ±MAINTAIN_BAND_KG of the target counts toward 100 %. */
export const MAINTAIN_BAND_KG = 2;

/**
 * The single weight-progress rule (V2_CONTRACTS §H), shared with the SQL snapshot and the widget.
 * Returns 0..1, or null when a value is missing or a loss/gain goal has no positive span.
 */
export function weightProgress(mode: SettingsData['weightGoal']['mode'], start: number | null, current: number | null, target: number | null): number | null {
  if (current === null || target === null || !Number.isFinite(current) || !Number.isFinite(target)) return null;
  if (mode === 'maintain') return clamp(1 - Math.abs(current - target) / MAINTAIN_BAND_KG);
  if (start === null || !Number.isFinite(start)) return null;
  const span = mode === 'loss' ? start - target : target - start;
  if (span <= 0) return null;
  return clamp((mode === 'loss' ? start - current : current - start) / span);
}
export function sortedWeights(logs: WeightLog[]): WeightLog[] {
  return logs.filter((l) => !l.deleted_at).sort((a, b) => (a.local_date === b.local_date ? (a.client_updated_at < b.client_updated_at ? -1 : 1) : a.local_date < b.local_date ? -1 : 1));
}

/** One value per day (latest entry of the day). */
export function dailyWeights(logs: WeightLog[]): { date: ISODate; kg: number }[] {
  const m = new Map<ISODate, number>();
  for (const l of sortedWeights(logs)) m.set(l.local_date, Number(l.weight_kg));
  return [...m.entries()].map(([date, kg]) => ({ date, kg }));
}

/** Rolling average over the trailing `window` days ending at each point (smooths daily fluctuation). */
export function rollingTrend(points: { date: ISODate; kg: number }[], window = 7): { date: ISODate; kg: number }[] {
  return points.map((p) => {
    const from = addDays(p.date, -(window - 1));
    const inWin = points.filter((q) => q.date >= from && q.date <= p.date);
    return { date: p.date, kg: sum(inWin.map((q) => q.kg)) / inWin.length };
  });
}

export interface WeightStats {
  current: number | null;
  currentDate: ISODate | null;
  start: number | null;
  target: number | null;
  change: number | null; // current − start (negative = lost)
  prev: number | null; // the weigh-in before the latest one (by date)
  prevDate: ISODate | null;
  remaining: number | null; // distance to target (absolute)
  progress: number | null; // 0..1 toward the goal; null if goal not configured
  weekAvg: number | null;
  monthAvg: number | null;
  trend: number | null; // latest 7-day average
}

export function weightStats(logs: WeightLog[], goal: SettingsData['weightGoal'], today: ISODate): WeightStats {
  const pts = dailyWeights(logs);
  const last = pts[pts.length - 1];
  const current = last?.kg ?? null;
  const start = goal.startKg ?? pts[0]?.kg ?? null;
  const target = goal.targetKg;
  const progress = weightProgress(goal.mode, start, current, target);
  const avg = (from: ISODate) => {
    const xs = pts.filter((p) => p.date >= from && p.date <= today).map((p) => p.kg);
    return xs.length ? sum(xs) / xs.length : null;
  };
  const trendPts = rollingTrend(pts);
  return {
    current,
    currentDate: last?.date ?? null,
    start,
    target,
    change: current !== null && start !== null ? current - start : null,
    prev: pts.length > 1 ? pts[pts.length - 2].kg : null,
    prevDate: pts.length > 1 ? pts[pts.length - 2].date : null,
    remaining: current !== null && target !== null ? Math.abs(current - target) : null,
    progress,
    weekAvg: avg(addDays(today, -6)),
    monthAvg: avg(addDays(today, -29)),
    trend: trendPts.length ? trendPts[trendPts.length - 1].kg : null,
  };
}

/* ─── Expenses ─── */
export function liveExpenses(xs: Expense[]) {
  return xs.filter((x) => !x.deleted_at);
}
/** Signed value of one row: refunds subtract (V2_CONTRACTS §H, all totals are net). */
export function netMinor(x: Expense): number {
  const v = Number(x.amount_minor);
  return x.is_refund ? -v : v;
}
/** Net spend (expenses minus refunds) between two dates, inclusive. */
export function spendBetween(xs: Expense[], from: ISODate, to: ISODate): number {
  let s = 0;
  for (const x of xs) if (!x.deleted_at && x.local_date >= from && x.local_date <= to) s += netMinor(x);
  return s;
}
export function expenseStats(xs: Expense[], today: ISODate, budgetMinor: number | null) {
  const month = spendBetween(xs, startOfMonth(today), today);
  const dayOfMonth = Number(today.slice(8, 10));
  return {
    today: spendBetween(xs, today, today),
    week: spendBetween(xs, startOfWeek(today), today),
    month,
    year: spendBetween(xs, startOfYear(today), today),
    dailyAvg: Math.round(Math.max(0, month) / dayOfMonth),
    budget: budgetMinor,
    remaining: budgetMinor !== null ? budgetMinor - month : null,
    utilization: budgetMinor ? month / budgetMinor : null,
    projected: Math.round((Math.max(0, month) / dayOfMonth) * daysInMonth(today)),
  };
}
export function byCategory(xs: Expense[], from: ISODate, to: ISODate): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of xs) {
    if (x.deleted_at || x.local_date < from || x.local_date > to) continue;
    m.set(x.category_id, (m.get(x.category_id) ?? 0) + netMinor(x));
  }
  return m;
}
export function dailySpendSeries(xs: Expense[], to: ISODate, days: number): { date: ISODate; v: number }[] {
  const out: { date: ISODate; v: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(to, -i);
    out.push({ date: d, v: spendBetween(xs, d, d) });
  }
  return out;
}
export function monthlySpendSeries(xs: Expense[], today: ISODate, months: number): { month: ISODate; v: number }[] {
  const out: { month: ISODate; v: number }[] = [];
  let m = startOfMonth(today);
  for (let i = 0; i < months; i++) {
    out.unshift({ month: m, v: spendBetween(xs, m, endOfMonth(m)) });
    m = startOfMonth(addDays(m, -1));
  }
  return out;
}

/* ─── Reading ─── */
export function primaryBook(books: Book[], primaryId: string | null): Book | null {
  const live = books.filter((b) => !b.deleted_at);
  if (primaryId) {
    const p = live.find((b) => b.id === primaryId && b.status === 'reading');
    if (p) return p;
  }
  return live.filter((b) => b.status === 'reading').sort((a, b) => (a.client_updated_at < b.client_updated_at ? 1 : -1))[0] ?? null;
}
export function bookProgress(b: Book): number | null {
  if (!b.total_pages) return null;
  return clamp(b.current_page / b.total_pages);
}
export function pagesOn(sessions: ReadingSession[], date: ISODate): number {
  return sum(sessions.filter((s) => !s.deleted_at && s.local_date === date).map((s) => s.pages));
}
export function pagesBetween(sessions: ReadingSession[], from: ISODate, to: ISODate): number {
  return sum(sessions.filter((s) => !s.deleted_at && s.local_date >= from && s.local_date <= to).map((s) => s.pages));
}
/** Estimated finish date from the trailing 14-day reading pace; null when there's no pace yet. */
export function estimateFinish(b: Book, sessions: ReadingSession[], today: ISODate): ISODate | null {
  if (!b.total_pages || b.current_page >= b.total_pages) return null;
  const pace = pagesBetween(sessions.filter((s) => s.book_id === b.id), addDays(today, -13), today) / 14;
  if (pace <= 0) return null;
  return addDays(today, Math.ceil((b.total_pages - b.current_page) / pace));
}
export function readingStreak(sessions: ReadingSession[], entries: RoutineEntry[], today: ISODate, readIds: Set<string> = READ_IDS): number {
  const days = new Set<string>();
  for (const s of sessions) if (!s.deleted_at && s.pages > 0) days.add(s.local_date);
  for (const e of entries) if (!e.deleted_at && readIds.has(e.activity_id) && e.status === 'completed') days.add(e.local_date);
  let n = days.has(today) ? 1 : 0;
  for (let d = addDays(today, -1); days.has(d); d = addDays(d, -1)) n++;
  return n;
}

/* ─── Gym (single source of truth: routine entry `gym` ∪ workouts) ─── */
export type GymDayStatus = 'went' | 'skipped' | 'rest' | 'sick' | 'pending' | 'none';

export function gymDayStatus(date: ISODate, entries: Map<string, RoutineEntry>, workouts: Workout[], scheduled: boolean, gymIds: Set<string> = GYM_IDS): GymDayStatus {
  let e: RoutineEntry | undefined;
  for (const id of gymIds) {
    const x = entries.get(`re:${date}:${id}`);
    if (x && !x.deleted_at && (!e || x.status === 'completed' || (e.status === 'pending' && x.status !== 'pending'))) e = x;
  }
  if (e?.status === 'completed' || workouts.some((w) => !w.deleted_at && w.local_date === date)) return 'went';
  if (e?.status === 'skipped') return 'skipped';
  if (e?.status === 'not_applicable') return e.reason === 'sick' ? 'sick' : 'rest';
  if (!scheduled) return 'rest';
  return 'pending';
}

export function gymDays(entries: RoutineEntry[], workouts: Workout[], gymIds: Set<string> = GYM_IDS): Set<ISODate> {
  const s = new Set<ISODate>();
  for (const e of entries) if (!e.deleted_at && gymIds.has(e.activity_id) && e.status === 'completed') s.add(e.local_date);
  for (const w of workouts) if (!w.deleted_at) s.add(w.local_date);
  return s;
}
export function countIn(days: Set<ISODate>, from: ISODate, to: ISODate) {
  let n = 0;
  for (const d of days) if (d >= from && d <= to) n++;
  return n;
}
/**
 * Attendance over [from, to] (D-06): the share of scheduled, non-rest days that were attended.
 * The numerator is a subset of the denominator, so the result is 0..1; null when nothing was due.
 * Unscheduled extra sessions are reported separately as `extra`.
 */
export function gymAttendance(days: Set<ISODate>, from: ISODate, to: ISODate, isScheduled: (d: ISODate) => boolean, isRest: (d: ISODate) => boolean, today?: ISODate) {
  let due = 0;
  let attended = 0;
  let extra = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const went = days.has(d);
    if (d === today && !went) continue; // today is still open: never counted as missed
    if (isScheduled(d) && (went || !isRest(d))) {
      due++;
      if (went) attended++;
    } else if (went) extra++;
  }
  return { due, attended, extra, rate: due ? attended / due : null };
}
export function gymStreaks(days: Set<ISODate>, today: ISODate, isRestDay: (d: ISODate) => boolean) {
  let current = 0;
  let d = days.has(today) ? today : addDays(today, -1);
  for (let i = 0; i < 800; i++) {
    if (days.has(d)) current++;
    else if (!isRestDay(d)) break;
    d = addDays(d, -1);
  }
  const sorted = [...days].sort();
  let best = 0;
  let run = 0;
  let prev: ISODate | null = null;
  for (const x of sorted) {
    if (prev) {
      let gapOk = true;
      for (let g = addDays(prev, 1); g < x; g = addDays(g, 1)) if (!isRestDay(g)) gapOk = false;
      run = gapOk ? run + 1 : 1;
    } else run = 1;
    best = Math.max(best, run);
    prev = x;
  }
  return { current, best };
}
export interface PR {
  exercise: string;
  kg: number;
  reps: number | null;
  date: ISODate;
}
export function personalRecords(workouts: Workout[]): PR[] {
  const best = new Map<string, PR>();
  for (const w of workouts) {
    if (w.deleted_at) continue;
    for (const ex of w.exercises ?? []) {
      const key = ex.name.trim().toLowerCase();
      if (!key) continue;
      for (const s of ex.sets) {
        if (s.kg === null || s.kg === undefined) continue;
        const cur = best.get(key);
        if (!cur || s.kg > cur.kg || (s.kg === cur.kg && (s.reps ?? 0) > (cur.reps ?? 0))) best.set(key, { exercise: ex.name.trim(), kg: s.kg, reps: s.reps, date: w.local_date });
      }
    }
  }
  return [...best.values()].sort((a, b) => b.kg - a.kg);
}

/* ─── Sleep ─── */
export function sleepDuration(l: SleepLog): number | null {
  if (l.duration_min) return l.duration_min;
  if (l.bedtime && l.wake_time) {
    const m = (Date.parse(l.wake_time) - Date.parse(l.bedtime)) / 60000;
    return m > 0 && m < 1440 ? Math.round(m) : null;
  }
  return null;
}
export function avgSleep(logs: SleepLog[], from: ISODate, to: ISODate): number | null {
  const xs = logs.filter((l) => !l.deleted_at && l.local_date >= from && l.local_date <= to).map(sleepDuration).filter((x): x is number => x !== null);
  return xs.length ? sum(xs) / xs.length : null;
}

/* ─── Water ─── */
export function waterOn(logs: WaterLog[], date: ISODate): number {
  return sum(logs.filter((l) => !l.deleted_at && l.local_date === date).map((l) => l.ml));
}

/* ─── Learning & growth ─── */
export function minutesBetween(logs: (LearningLog | GrowthLog)[], from: ISODate, to: ISODate): number {
  return sum(logs.filter((l) => !l.deleted_at && l.local_date >= from && l.local_date <= to).map((l) => l.duration_min ?? 0));
}
export function dayStreak(dates: Set<ISODate>, today: ISODate): number {
  let n = dates.has(today) ? 1 : 0;
  for (let d = addDays(today, -1); dates.has(d); d = addDays(d, -1)) n++;
  return n;
}
export function longestDayStreak(dates: Set<ISODate>): number {
  const sorted = [...dates].sort();
  let best = 0;
  let run = 0;
  let prev: ISODate | null = null;
  for (const d of sorted) {
    run = prev && diffDays(d, prev) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}
