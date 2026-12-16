/**
 * Personal Life Score (docs/V2_CONTRACTS.md §F, method in docs/INTELLIGENCE.md).
 *
 * A 0–100 weighted mean of the categories that have real data in the period. Every category is
 * measured once: routine discipline covers only the routine activities that have no module of
 * their own (sleep, walk, explore, bedtime, custom); gym, cyber, reading and growth are scored by
 * their own category. Vacation, exempt (not_applicable), untracked and future days are excluded,
 * and today only counts what is completed or whose window has closed. No data → null, never 100.
 */
import { useMemo } from 'react';
import type { ActivityKind, GrowthLog, ISODate, LearningLog, LifeScoreWeights, ReadingSession, RoutineEntry, RoutineVersion, SettingsData, Vacation, Workout } from '../data/tables';
import { DEFAULT_SETTINGS } from '../data/defaults';
import { useSettings } from '../data/actions';
import { useTable } from '../data/store';
import { useToday } from './hooks';
import { dayActivities, indexEntries, isVacation, scheduledFor, sortVersions, versionFor, type DayActivity } from './routine';
import { gymAttendance, gymDayStatus, gymDays, kindIds } from './metrics';
import { addDays, addMonths, endOfMonth, localMinutes, startOfMonth, startOfWeek } from '../lib/date';
import { morningEndMin, windowEnded } from './windows';

export type LifeCategory = keyof LifeScoreWeights;
export interface LifeCategoryScore {
  key: LifeCategory;
  label: string;
  color: string; // CSS var or hex
  weight: number; // normalised 0..1 among eligible categories
  score: number | null; // 0..100, null = no eligible data (excluded)
  coverage: number; // 0..1 share of the period with usable data
  /** How the score was measured (extra): checklist completion, or progress against a target. */
  mode?: 'completion' | 'target';
  /** Completed items / gym days / minutes / pages (extra). */
  actual?: number;
  /** Eligible items, or the pro-rated target (extra). */
  expected?: number;
}
export interface LifeScore {
  score: number | null; // 0..100; null when no category is eligible
  coverage: number; // 0..1
  categories: LifeCategoryScore[];
  from: ISODate;
  to: ISODate;
}
export type LifePeriod = 'week' | 'month';

export const LIFE_CATEGORIES: { key: LifeCategory; label: string; color: string }[] = [
  { key: 'routine', label: 'Routine', color: '#C5A4FF' },
  { key: 'fitness', label: 'Fitness', color: '#82E3B1' },
  { key: 'cyber', label: 'Cyber', color: '#83C8FF' },
  { key: 'reading', label: 'Reading', color: '#F8CF85' },
  { key: 'growth', label: 'Growth', color: '#F3A2D7' },
];
/** Routine discipline = activities without a module category (avoids double counting). */
export const ROUTINE_KINDS: ReadonlySet<ActivityKind> = new Set<ActivityKind>(['sleep', 'walk', 'explore', 'bedtime', 'custom']);

export interface LifeScoreInput {
  from: ISODate;
  to: ISODate;
  [k: string]: unknown;
  /** Local today; days after it are excluded (default: `to`). */
  today?: ISODate;
  /** Minutes into today, for closed windows (default 0: only completed items count today). */
  nowMin?: number;
  settings?: Pick<SettingsData, 'lifeScore' | 'gym' | 'reading' | 'learning' | 'office'>;
  versions?: RoutineVersion[];
  vacations?: Vacation[];
  entries?: RoutineEntry[];
  workouts?: Workout[];
  readingSessions?: ReadingSession[];
  learningLogs?: LearningLog[];
  growthLogs?: GrowthLog[];
}

interface Day {
  date: ISODate;
  ok: boolean; // not vacation and a routine version is in force
  acts: DayActivity[];
  rest: boolean; // every scheduled activity exempt
}

type Raw = { score: number | null; coverage: number; mode?: 'completion' | 'target'; actual?: number; expected?: number };
const pct = (a: number, b: number) => Math.max(0, Math.min(100, (a / b) * 100));
const NONE: Raw = { score: null, coverage: 0 };

export function computeLifeScore(input: LifeScoreInput): LifeScore {
  const { from, to } = input;
  const today = input.today ?? to;
  const nowMin = Number.isFinite(input.nowMin) ? Number(input.nowMin) : 0;
  const st = input.settings ?? DEFAULT_SETTINGS;
  const office = st.office;
  const versions = input.versions ?? [];
  const vacations = input.vacations ?? [];
  const entries = input.entries ?? [];
  const sorted = sortVersions(versions);
  const idx = indexEntries(entries);
  const end = to < today ? to : today;

  const days: Day[] = [];
  for (let d = from; d <= end && days.length < 400; d = addDays(d, 1)) {
    const ok = !isVacation(d, vacations) && versionFor(d, sorted) !== null;
    const acts = ok ? dayActivities(d, sorted, vacations, idx) : [];
    days.push({ date: d, ok, acts, rest: acts.length > 0 && acts.every((a) => a.status === 'not_applicable') });
  }
  // Missing data is never a failure: a day counts only when something was recorded on it (any
  // routine entry that is not pending, or any workout, reading, learning or growth log). Days the
  // app was not used, including a fresh install, therefore lower coverage instead of the score.
  const recorded = new Set<ISODate>();
  for (const e of entries) if (!e.deleted_at && e.status !== 'pending') recorded.add(e.local_date);
  for (const xs of [input.workouts, input.readingSessions, input.learningLogs, input.growthLogs] as { local_date: ISODate; deleted_at?: string | null }[][]) {
    for (const x of xs ?? []) if (!x.deleted_at) recorded.add(x.local_date);
  }
  const okDays = days.filter((d) => d.ok && recorded.has(d.date));
  const share = (n: number) => (okDays.length ? Math.min(1, n / okDays.length) : 0);

  /** An activity counts on its day when it is not exempt and (past day | completed | window closed). */
  const counted = (a: DayActivity, d: ISODate) => a.status !== 'not_applicable' && (d < today || a.status === 'completed' || windowEnded(a, d, today, nowMin, office));

  /** Checklist completion rate over activities matching `pick`. */
  const completion = (pick: (a: DayActivity) => boolean): Raw => {
    let done = 0;
    let total = 0;
    let covered = 0;
    for (const day of okDays) {
      let any = false;
      for (const a of day.acts) {
        if (!pick(a) || !counted(a, day.date)) continue;
        total++;
        any = true;
        if (a.status === 'completed') done++;
      }
      if (any) covered++;
    }
    return total ? { score: pct(done, total), coverage: share(covered), mode: 'completion', actual: done, expected: total } : NONE;
  };

  /** Days on which a per-day target applies for `kind` (rest / exempt / open windows excluded). */
  const targetDays = (kind: ActivityKind, loggedOn: (d: ISODate) => boolean): ISODate[] => {
    const out: ISODate[] = [];
    for (const day of okDays) {
      if (day.rest) continue;
      const a = day.acts.find((x) => x.kind === kind);
      if (a?.status === 'not_applicable') continue;
      if (day.date === today) {
        const closed = a ? windowEnded(a, today, today, nowMin, office) : nowMin >= morningEndMin(office);
        if (!closed && a?.status !== 'completed' && !loggedOn(today)) continue;
      }
      out.push(day.date);
    }
    return out;
  };

  /* Routine discipline */
  const routine = completion((a) => ROUTINE_KINDS.has(a.kind));

  /* Fitness: gym days vs the monthly target pro-rated over scheduled gym days */
  const fitness = ((): Raw => {
    const target = Number(st.gym?.monthlyTarget) || 0;
    if (target <= 0 || !okDays.length) return NONE;
    const workouts = input.workouts ?? [];
    const gymIds = kindIds(versions, 'gym');
    // Shared definitions (metrics.ts): gym day = completed gym-kind entry ∪ workout; attendance over scheduled non-rest days.
    const attendedDays = gymDays(entries, workouts, gymIds);
    const isScheduled = (d: ISODate) => scheduledFor(d, sorted, vacations).some((a) => a.kind === 'gym');
    const isRest = (d: ISODate) => {
      const st2 = gymDayStatus(d, idx, workouts, true, gymIds);
      return st2 === 'rest' || st2 === 'sick';
    };
    let expected = 0;
    let actual = 0;
    let covered = 0;
    // Pro-rate per calendar month: each due day is worth min(1, monthlyTarget / scheduled gym days that month).
    for (let m = startOfMonth(from); m <= end; m = addDays(endOfMonth(m), 1)) {
      const a = m < from ? from : m;
      const b = endOfMonth(m) < end ? endOfMonth(m) : end;
      let scheduledInMonth = 0;
      for (let x = m, last = endOfMonth(m); x <= last; x = addDays(x, 1)) if (scheduledFor(x, sorted, []).some((y) => y.kind === 'gym')) scheduledInMonth++;
      const att = gymAttendance(attendedDays, a, b, isScheduled, isRest, today);
      if (scheduledInMonth > 0) expected += att.due * Math.min(1, target / scheduledInMonth);
      actual += att.attended + att.extra;
      covered += att.due;
    }
    if (expected <= 0) return NONE;
    return { score: pct(actual, expected), coverage: share(covered), mode: 'target', actual, expected: round2(expected) };
  })();

  /* Cyber / growth: minutes vs pro-rated weekly target, else activity completion */
  const learning = (kind: 'cyber' | 'growth', weekly: number | null | undefined, logs: (LearningLog | GrowthLog)[]): Raw => {
    const target = Number(weekly) || 0;
    if (target > 0) {
      const perDay = new Map<ISODate, number>();
      for (const l of logs) {
        if (l.deleted_at || l.local_date < from || l.local_date > end) continue;
        perDay.set(l.local_date, (perDay.get(l.local_date) ?? 0) + Math.max(0, Number(l.duration_min) || 0));
      }
      const elig = targetDays(kind, (d) => (perDay.get(d) ?? 0) > 0);
      const expected = (target * elig.length) / 7;
      if (expected > 0) {
        let minutes = 0;
        for (const v of perDay.values()) minutes += v;
        return { score: pct(minutes, expected), coverage: share(elig.length), mode: 'target', actual: minutes, expected: round2(expected) };
      }
    }
    return completion((a) => a.kind === kind);
  };
  const cyber = learning('cyber', st.learning?.cyberWeeklyMin, input.learningLogs ?? []);
  const growth = learning('growth', st.learning?.growthWeeklyMin, input.growthLogs ?? []);

  /* Reading: pages vs pro-rated daily pages when sessions exist, else read completion */
  const reading = ((): Raw => {
    const daily = Number(st.reading?.dailyPages) || 0;
    const perDay = new Map<ISODate, number>();
    for (const s of input.readingSessions ?? []) {
      if (s.deleted_at || s.local_date < from || s.local_date > end) continue;
      perDay.set(s.local_date, (perDay.get(s.local_date) ?? 0) + Math.max(0, Number(s.pages) || 0));
    }
    if (daily > 0 && perDay.size) {
      const elig = targetDays('read', (d) => (perDay.get(d) ?? 0) > 0);
      const expected = daily * elig.length;
      if (expected > 0) {
        let pages = 0;
        for (const v of perDay.values()) pages += v;
        return { score: pct(pages, expected), coverage: share(elig.length), mode: 'target', actual: pages, expected };
      }
    }
    return completion((a) => a.kind === 'read');
  })();

  const raw: Record<LifeCategory, Raw> = { routine, fitness, cyber, reading, growth };
  const w = (k: LifeCategory) => {
    const v = Number(st.lifeScore?.weights?.[k]);
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  const totalW = LIFE_CATEGORIES.reduce((a, c) => a + w(c.key), 0);
  const eligW = LIFE_CATEGORIES.reduce((a, c) => a + (raw[c.key].score !== null ? w(c.key) : 0), 0);
  let sum = 0;
  const categories: LifeCategoryScore[] = LIFE_CATEGORIES.map((c) => {
    const r = raw[c.key];
    const weight = r.score !== null && eligW > 0 ? w(c.key) / eligW : 0;
    if (r.score !== null) sum += weight * r.score;
    return {
      key: c.key,
      label: c.label,
      color: c.color,
      weight,
      score: r.score === null ? null : Math.round(r.score),
      coverage: r.coverage,
      ...(r.mode ? { mode: r.mode, actual: r.actual, expected: r.expected } : {}),
    };
  });
  return {
    score: eligW > 0 ? Math.max(0, Math.min(100, Math.round(sum))) : null,
    coverage: totalW > 0 ? eligW / totalW : 0,
    categories,
    from,
    to,
  };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Bounds of a week (Monday-based) or calendar month, `offset` periods back from the one containing `today`. */
export function periodBounds(period: LifePeriod, today: ISODate, offset = 0): { from: ISODate; to: ISODate } {
  const n = Math.trunc(Number(offset) || 0);
  if (period === 'week') {
    const from = addDays(startOfWeek(today), -7 * n);
    return { from, to: addDays(from, 6) };
  }
  const from = addMonths(startOfMonth(today), -n);
  return { from, to: endOfMonth(from) };
}

/**
 * Current (`offset` periods back, 0 = this period) and previous period. Memoised on the table
 * arrays (stable until a table changes), settings, today and whether the morning window has closed.
 */
export function useLifeScore(period: LifePeriod, offset = 0): { current: LifeScore; previous: LifeScore | null } {
  const today = useToday();
  const s = useSettings();
  const versions = useTable('routine_versions');
  const vacations = useTable('vacations');
  const entries = useTable('routine_entries');
  const workouts = useTable('workouts');
  const readingSessions = useTable('reading_sessions');
  const learningLogs = useTable('learning_logs');
  const growthLogs = useTable('growth_logs');
  const morningEnd = morningEndMin(s.office);
  const pastMorning = localMinutes(s.timezone) >= morningEnd;
  const nowMin = pastMorning ? morningEnd : 0; // the only boundary inside today that changes what counts
  return useMemo(() => {
    const base = { today, nowMin, settings: s, versions, vacations, entries, workouts, readingSessions, learningLogs, growthLogs };
    const cur = periodBounds(period, today, offset);
    const prev = periodBounds(period, today, offset + 1);
    return { current: computeLifeScore({ ...base, ...cur }), previous: computeLifeScore({ ...base, ...prev }) };
  }, [period, offset, today, nowMin, s, versions, vacations, entries, workouts, readingSessions, learningLogs, growthLogs]);
}
