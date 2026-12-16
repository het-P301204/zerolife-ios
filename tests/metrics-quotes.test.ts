import { describe, it, expect } from 'vitest';
import { weightStats, gymDays, countIn, sleepDuration, expenseStats, gymStreaks } from '../src/domain/metrics';
import { buildPool, quoteOfDay, nextFromBag, type Quote, type GitaCurated } from '../src/domain/quotes';
import { DEFAULT_SETTINGS } from '../src/data/defaults';
import { entry } from './helpers';
import type { WeightLog, Workout, SleepLog, Expense } from '../src/data/tables';

const env = { user_id: 'u', created_at: '', updated_at: '', client_updated_at: '', deleted_at: null };

describe('weight', () => {
  const logs = [
    { ...env, id: 'w1', local_date: '2026-12-01', weight_kg: 90, note: null },
    { ...env, id: 'w2', local_date: '2026-12-10', weight_kg: 87, note: null },
  ] as WeightLog[];
  it('progress toward a loss goal uses only real logs', () => {
    const s = weightStats(logs, { mode: 'loss', startKg: 90, targetKg: 80, startDate: null, targetDate: null }, '2026-12-15');
    expect(s.current).toBe(87);
    expect(s.change).toBe(-3);
    expect(s.progress).toBeCloseTo(0.3);
    expect(s.remaining).toBe(7);
  });
  it('no goal configured → no fabricated progress', () => {
    expect(weightStats(logs, { mode: 'loss', startKg: null, targetKg: null, startDate: null, targetDate: null }, '2026-12-15').progress).toBeNull();
    expect(weightStats([], DEFAULT_SETTINGS.weightGoal, '2026-12-15').current).toBeNull();
  });
});

describe('gym is a single source of truth', () => {
  it('routine completion ∪ workouts, counted once per day', () => {
    const entries = [entry('2026-12-01', 'gym', 'completed'), entry('2026-12-02', 'gym', 'skipped'), entry('2026-12-03', 'gym', 'completed')];
    const workouts = [{ ...env, id: 'k1', local_date: '2026-12-03' }, { ...env, id: 'k2', local_date: '2026-12-04' }] as unknown as Workout[];
    const days = gymDays(entries, workouts);
    expect([...days].sort()).toEqual(['2026-12-01', '2026-12-03', '2026-12-04']);
    expect(countIn(days, '2026-12-02', '2026-12-31')).toBe(2);
  });
  it('rest days do not break the gym streak', () => {
    const days = new Set(['2026-12-12', '2026-12-14', '2026-12-15']);
    expect(gymStreaks(days, '2026-12-15', (d) => d === '2026-12-13').current).toBe(3);
  });
});

describe('sleep & expenses', () => {
  it('sleep duration from bed and wake instants', () => {
    const l = { ...env, id: 's', local_date: '2026-12-15', bedtime: '2026-12-14T17:45:00.000Z', wake_time: '2026-12-15T01:45:00.000Z', duration_min: null, quality: null, note: null } as SleepLog;
    expect(sleepDuration(l)).toBe(480);
  });
  it('budget maths stays in integer paise', () => {
    const xs = [
      { ...env, id: 'e1', local_date: '2026-12-01', amount_minor: 1999 },
      { ...env, id: 'e2', local_date: '2026-12-15', amount_minor: 10001 },
      { ...env, id: 'e3', local_date: '2026-11-30', amount_minor: 99999 },
    ] as unknown as Expense[];
    const s = expenseStats(xs, '2026-12-15', 100000);
    expect(s.month).toBe(12000);
    expect(s.today).toBe(10001);
    expect(s.remaining).toBe(88000);
    expect(Number.isInteger(s.projected)).toBe(true);
  });
});

describe('quotes', () => {
  const general: Quote[] = Array.from({ length: 50 }, (_, i) => ({ id: `q_${i}`, t: `quote ${i}`, c: i % 2 ? 'discipline' : 'life_purpose' }));
  const gita: GitaCurated[] = [{ id: 'g:2.47', ch: 2, v: 47, cats: ['focus_on_actions'], essence: 'Act without clinging to results.', interp: { en: '', hi: '', gu: '' } }];
  const prefs = { ...DEFAULT_SETTINGS.quotes, hidden: ['q_0'] };
  it('pools respect mode and hidden quotes', () => {
    expect(buildPool('mixed', prefs, general, gita)).toHaveLength(50);
    expect(buildPool('gita', prefs, general, gita).map((q) => q.id)).toEqual(['g:2.47']);
    expect(buildPool('gym_discipline', prefs, general, gita).every((q) => q.c === 'discipline' || q.c === 'gita')).toBe(true);
  });
  it('quote of the day is stable for a date', () => {
    const pool = buildPool('mixed', prefs, general, gita);
    expect(quoteOfDay(pool, '2026-12-15')).toBe(quoteOfDay(pool, '2026-12-15'));
  });
  it('shuffle bag never repeats until the pool has cycled, and persists', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const pool = buildPool('general', prefs, general, gita);
    const seen = new Set<string>();
    for (let i = 0; i < pool.length; i++) seen.add(nextFromBag(pool, storage)!.id);
    expect(seen.size).toBe(pool.length);
    const nextCycle = new Set<string>();
    for (let i = 0; i < pool.length; i++) nextCycle.add(nextFromBag(pool, storage)!.id);
    expect(nextCycle.size).toBe(pool.length);
  });
});
