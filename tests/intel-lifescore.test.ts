import { describe, it, expect } from 'vitest';
import { computeLifeScore, periodBounds, ROUTINE_KINDS, type LifeScoreInput, type LifeScore } from '../src/domain/lifeScore';
import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../src/data/defaults';
import { addDays, dow } from '../src/lib/date';
import type { EntryReason, EntryStatus, LearningLog, ReadingSession, RoutineEntry, SettingsData, Workout } from '../src/data/tables';
import { entry, version, vacation } from './helpers';

// Week of Mon 2026-12-14 … Sun 2026-12-20; "today" is Wed 2026-12-16.
const MON = '2026-12-14';
const TODAY = '2026-12-16';
const V = [version('rv:default', '2026-01-01', DEFAULT_ACTIVITIES)];
const env = { user_id: 'u', created_at: '', updated_at: null, client_updated_at: '', deleted_at: null };
const S = (p: Partial<SettingsData> = {}): SettingsData => ({ ...DEFAULT_SETTINGS, ...p });

function day(date: string, status: EntryStatus, over: Record<string, EntryStatus | [EntryStatus, EntryReason]> = {}): RoutineEntry[] {
  return DEFAULT_ACTIVITIES.filter((a) => a.days.includes(dow(date))).map((a) => {
    const o = over[a.id];
    return Array.isArray(o) ? entry(date, a.id, o[0], o[1]) : entry(date, a.id, o ?? status);
  });
}
const days = (from: string, n: number, status: EntryStatus, over: Record<string, EntryStatus | [EntryStatus, EntryReason]> = {}) => Array.from({ length: n }, (_, i) => day(addDays(from, i), status, over)).flat();
const run = (p: Partial<LifeScoreInput>): LifeScore => computeLifeScore({ from: MON, to: addDays(MON, 6), today: TODAY, nowMin: 23 * 60, settings: S(), versions: V, ...p });
const cat = (s: LifeScore, k: string) => s.categories.find((c) => c.key === k)!;
const workout = (d: string): Workout => ({ ...env, id: `wo_${d}`, local_date: d, type: 'push', title: null, duration_min: 60, exercises: [], notes: null });
const learn = (d: string, min: number): LearningLog => ({ ...env, id: `ll_${d}_${min}`, local_date: d, topic: 't', category: 'GRC', duration_min: min, resources: null, notes: null, takeaways: null, practical: null, status: 'completed' });
const pages = (d: string, n: number): ReadingSession => ({ ...env, id: `rs_${d}_${n}`, book_id: 'b', local_date: d, start_page: 0, end_page: n, pages: n, duration_min: null, note: null });

describe('Life Score', () => {
  it('weights are normalised over eligible categories only', () => {
    // Everything completed Mon–Tue; today (Wed) nothing yet. No logs → cyber/growth/reading by completion.
    const s = run({ entries: days(MON, 2, 'completed') });
    const elig = s.categories.filter((c) => c.score !== null);
    expect(elig.reduce((a, c) => a + c.weight, 0)).toBeCloseTo(1, 10);
    for (const c of s.categories.filter((x) => x.score === null)) expect(c.weight).toBe(0);
    const manual = elig.reduce((a, c) => a + c.weight * (c.score ?? 0), 0);
    expect(Math.abs((s.score ?? 0) - manual)).toBeLessThanOrEqual(0.5);
  });

  it('missing data is excluded, never invented', () => {
    const noLearn = [version('rv:x', '2026-01-01', DEFAULT_ACTIVITIES.filter((a) => a.kind !== 'cyber' && a.kind !== 'growth'))];
    const s = run({ versions: noLearn, entries: days(MON, 2, 'completed') });
    expect(cat(s, 'cyber').score).toBeNull();
    expect(cat(s, 'growth').score).toBeNull();
    expect(s.coverage).toBeCloseTo((30 + 20 + 15) / 100, 10);
  });

  it('no artificial 100: no data → null everywhere', () => {
    const s = run({ entries: [], versions: [] });
    expect(s.score).toBeNull();
    expect(s.coverage).toBe(0);
    expect(s.categories.every((c) => c.score === null && c.weight === 0)).toBe(true);
    // Missing data is never a failure: days with nothing recorded are not scored (not 0, not 100).
    const none = run({ entries: [], nowMin: 23 * 60, today: TODAY });
    expect(none.score).toBeNull();
    expect(cat(none, 'routine').score).toBeNull();
    // Once something is recorded that day, closed windows still pending count as misses: 0, not 100.
    const engaged = run({ entries: [entry(TODAY, 'gym', 'completed')], nowMin: 23 * 60, today: TODAY });
    expect(cat(engaged, 'routine').score).toBe(0);
  });

  it('rest, vacation and exempt days are excluded', () => {
    const base = days(MON, 1, 'completed');
    const rest = day('2026-12-15', 'not_applicable');
    const s = run({ entries: [...base, ...rest], today: '2026-12-15', nowMin: 23 * 60 + 59 });
    expect(cat(s, 'routine').score).toBe(100);
    const vac = run({ entries: base, vacations: [vacation('2026-12-15', '2026-12-15')], today: '2026-12-15', nowMin: 1439 });
    expect(cat(vac, 'routine').score).toBe(100);
    const gymRest = run({ entries: [...base, ...day('2026-12-15', 'completed', { gym: ['not_applicable', 'rest'] })], today: '2026-12-15', nowMin: 1439 });
    expect(cat(gymRest, 'fitness').expected).toBeCloseTo(cat(run({ entries: base, today: MON, nowMin: 1439 }), 'fitness').expected!, 5);
  });

  it('target changes take effect', () => {
    const entries = days(MON, 3, 'completed', { gym: 'skipped' });
    const workouts = [workout(MON)];
    const hi = run({ entries, workouts, settings: S({ gym: { weeklyTarget: 5, monthlyTarget: 26 } }) });
    const lo = run({ entries, workouts, settings: S({ gym: { weeklyTarget: 5, monthlyTarget: 9 } }) });
    expect(cat(lo, 'fitness').score!).toBeGreaterThan(cat(hi, 'fitness').score!);
    const logs = [learn(MON, 60), learn('2026-12-15', 60)];
    const c1 = run({ entries, learningLogs: logs, settings: S({ learning: { ...DEFAULT_SETTINGS.learning, cyberWeeklyMin: 420 } }) });
    const c2 = run({ entries, learningLogs: logs, settings: S({ learning: { ...DEFAULT_SETTINGS.learning, cyberWeeklyMin: 210 } }) });
    expect(cat(c1, 'cyber').mode).toBe('target');
    expect(cat(c2, 'cyber').score!).toBeGreaterThan(cat(c1, 'cyber').score!);
    expect(cat(c2, 'cyber').score).toBe(100); // 120 min vs 3 days × 30 = 90 → capped
  });

  it('historical corrections change the score', () => {
    const before = days(MON, 2, 'completed', { walk: 'skipped' });
    const after = before.map((e) => (e.local_date === MON && e.activity_id === 'walk' ? entry(MON, 'walk', 'completed') : e));
    expect(cat(run({ entries: after }), 'routine').score!).toBeGreaterThan(cat(run({ entries: before }), 'routine').score!);
  });

  it('zero denominators are safe', () => {
    const entries = days(MON, 2, 'completed');
    const s = run({ entries, readingSessions: [pages(MON, 20)], settings: S({ gym: { weeklyTarget: 0, monthlyTarget: 0 }, reading: { ...DEFAULT_SETTINGS.reading, dailyPages: 0 } }) });
    expect(cat(s, 'fitness').score).toBeNull();
    expect(cat(s, 'reading').mode).toBe('completion'); // no page target → falls back to the read activity
    const zeroW = run({ entries, settings: S({ lifeScore: { enabled: true, weights: { routine: 0, fitness: 0, cyber: 0, reading: 0, growth: 0 } } }) });
    expect(zeroW.score).toBeNull();
    expect(zeroW.coverage).toBe(0);
    for (const c of [...s.categories, ...zeroW.categories]) expect(Number.isNaN(c.weight) || Number.isNaN(c.score as number)).toBe(false);
    const empty = computeLifeScore({ from: '2026-12-20', to: '2026-12-10' });
    expect(empty.score).toBeNull();
  });

  it('partial periods use only elapsed days; today counts only closed windows or completions', () => {
    const entries = days(MON, 2, 'completed');
    const morning = run({ entries, nowMin: 8 * 60 }); // Wed 08:00: nothing of today counts
    expect(cat(morning, 'routine').score).toBe(100);
    // Wed 11:00 with something recorded today: walk/sleep still pending → counted as missed.
    const afterOffice = run({ entries: [...entries, entry(TODAY, 'gym', 'completed')], nowMin: 11 * 60 });
    expect(cat(afterOffice, 'routine').score!).toBeLessThan(100);
    const early = run({ entries: [...entries, entry(TODAY, 'walk', 'completed')], nowMin: 7 * 60 });
    expect(cat(early, 'routine').actual).toBe(cat(morning, 'routine').actual! + 1);
    const bounds = periodBounds('week', TODAY);
    expect(bounds).toEqual({ from: MON, to: '2026-12-20' });
    expect(periodBounds('month', TODAY, 1)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('bounds stay within 0–100 even with extra sessions', () => {
    const workouts = Array.from({ length: 7 }, (_, i) => workout(addDays(MON, i - 3)));
    const s = run({ entries: days(MON, 3, 'completed'), workouts, readingSessions: [pages(MON, 500)], learningLogs: [learn(MON, 5000)], settings: S({ learning: { ...DEFAULT_SETTINGS.learning, cyberWeeklyMin: 60 } }) });
    for (const c of s.categories) {
      if (c.score === null) continue;
      expect(c.score).toBeGreaterThanOrEqual(0);
      expect(c.score).toBeLessThanOrEqual(100);
    }
    expect(s.score!).toBeLessThanOrEqual(100);
    expect(s.score!).toBeGreaterThanOrEqual(0);
  });

  it('no double counting: gym, read, cyber and growth never enter routine discipline', () => {
    const entries = days(MON, 2, 'skipped', { gym: 'completed', read: 'completed', cyber: 'completed', growth: 'completed' });
    const s = run({ entries, nowMin: 8 * 60 }); // today's windows still open
    const r = cat(s, 'routine');
    expect(r.score).toBe(0);
    const perDay = DEFAULT_ACTIVITIES.filter((a) => ROUTINE_KINDS.has(a.kind)).length;
    expect(r.expected).toBe(perDay * 2);
    expect(cat(s, 'cyber').score).toBe(100);
    expect(cat(s, 'reading').score).toBe(100);
    expect(cat(s, 'fitness').actual).toBe(2);
  });

  it('gym is found by kind (D-23) and a workout counts once with its checklist tick', () => {
    const custom = [version('rv:k', '2026-01-01', DEFAULT_ACTIVITIES.map((a) => (a.kind === 'gym' ? { ...a, id: 'c_lift' } : a)))];
    const entries = [entry(MON, 'c_lift', 'completed'), entry('2026-12-15', 'c_lift', 'completed')];
    const s = run({ versions: custom, entries, workouts: [workout(MON)] });
    expect(cat(s, 'fitness').actual).toBe(2);
  });
});
