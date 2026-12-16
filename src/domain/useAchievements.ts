/**
 * Achievement unlocks, evaluated app-wide (D-19) so the unlock time is when the milestone was
 * reached, not when the Achievements screen was first opened.
 *
 * Battery: no timers while idle and no re-renders. The sync subscribes to the tables the rules read
 * and evaluates once, two seconds after the last burst of writes.
 */
import { useEffect, useMemo } from 'react';
import { store, useTable } from '../data/store';
import { getSettings, tz, useSettings } from '../data/actions';
import { ACH_TABLES, evaluate, newlyUnlocked, type AchievementCtx, type AchievementState } from './achievements';
import { daySummaries, indexEntries } from './routine';
import { addDays, todayISO } from '../lib/date';

/** Same 730-day window the streak hooks and the snapshot use (V2_CONTRACTS §H). */
const WINDOW_DAYS = 730;

function contextFor(t: AchievementCtx['t'], today: string): AchievementCtx {
  const s = getSettings();
  const sums = daySummaries(addDays(today, -WINDOW_DAYS), today, t.routine_versions, store.all('vacations'), indexEntries(t.routine_entries));
  return { t, sums, today, threshold: s.streakThreshold, budgetMinor: s.expenses.monthlyBudgetMinor, waterMl: s.water.dailyMl };
}

function snapshotTables(): AchievementCtx['t'] {
  return Object.fromEntries(ACH_TABLES.map((k) => [k, store.all(k)])) as AchievementCtx['t'];
}

/** Stores every achievement that has reached its target and is not stored yet. Returns the new keys. */
export function syncAchievements(now: Date = new Date()): string[] {
  if (!getSettings().achievementsEnabled) return [];
  const states = evaluate(contextFor(snapshotTables(), todayISO(tz(), now)));
  const at = now.toISOString();
  const added: string[] = [];
  for (const a of newlyUnlocked(states)) {
    const id = `ach:${a.key}`;
    if (store.getRaw('achievements', id)) continue; // an unlock (even a tombstoned one) is never re-dated
    store.put('achievements', { id, key: a.key, unlocked_at: at });
    added.push(a.key);
  }
  return added;
}

/** Mount once near the app root. Renders nothing and causes no re-renders. */
export function useAchievementSync(delayMs = 2000) {
  const enabled = useSettings().achievementsEnabled;
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      timer = undefined;
      try {
        syncAchievements();
      } catch {
        /* a broken rule must never break the app; the screen shows progress regardless */
      }
    };
    const schedule = () => {
      if (timer === undefined) timer = setTimeout(run, delayMs);
    };
    const offs = [...ACH_TABLES.filter((t) => t !== 'achievements'), 'vacations', 'settings'].map((t) => store.subscribe(t, schedule));
    schedule();
    return () => {
      offs.forEach((off) => off());
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [enabled, delayMs]);
}

/** Read-only states for the Achievements screen (progress and stored unlock dates). */
export function useAchievements(today: string): AchievementState[] {
  const t: AchievementCtx['t'] = {
    habits: useTable('habits'),
    habit_logs: useTable('habit_logs'),
    routine_versions: useTable('routine_versions'),
    routine_entries: useTable('routine_entries'),
    workouts: useTable('workouts'),
    books: useTable('books'),
    learning_logs: useTable('learning_logs'),
    growth_logs: useTable('growth_logs'),
    gita_progress: useTable('gita_progress'),
    water_logs: useTable('water_logs'),
    journal_entries: useTable('journal_entries'),
    focus_sessions: useTable('focus_sessions'),
    expenses: useTable('expenses'),
    achievements: useTable('achievements'),
  };
  const s = useSettings();
  const vacations = useTable('vacations');
  const deps = [...Object.values(t), vacations, today, s.streakThreshold, s.expenses.monthlyBudgetMinor, s.water.dailyMl];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => evaluate(contextFor(t, today)), deps);
}
