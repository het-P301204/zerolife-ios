/**
 * Achievements: pure definitions + evaluation over local data. Unlocks are stored as
 * `achievement_unlocks` rows with deterministic id `ach:<key>` so they sync idempotently.
 */
import type { TableMap, ISODate } from '../data/tables';
import type { DaySummary } from './routine';
import { qualifies, longestStreak } from './routine';
import { gymDays, kindIds, netMinor } from './metrics';
import { addDays, dow } from '../lib/date';

export const ACH_TABLES = ['habits', 'habit_logs', 'routine_versions', 'routine_entries', 'workouts', 'books', 'learning_logs', 'growth_logs', 'gita_progress', 'water_logs', 'journal_entries', 'focus_sessions', 'expenses', 'achievements'] as const;
export type AchTable = (typeof ACH_TABLES)[number];
export interface AchievementCtx {
  t: { [K in AchTable]: TableMap[K][] };
  sums: DaySummary[];
  today: ISODate;
  threshold: number;
  budgetMinor: number | null;
  waterMl: number;
}
export interface AchievementDef {
  key: string;
  title: string;
  desc: string;
  icon: string; // lucide key in ui/icons
  target: number;
  unit?: string;
  value: (c: AchievementCtx) => number;
}

function habitLongest(c: AchievementCtx): number {
  let best = 0;
  for (const h of c.t.habits) {
    const done = new Map(c.t.habit_logs.filter((l) => l.habit_id === h.id).map((l) => [l.local_date, l.status]));
    let run = 0;
    const first = [...done.keys()].sort()[0];
    if (!first) continue;
    for (let d = first; d <= c.today; d = addDays(d, 1)) {
      if (!h.days.includes(dow(d)) || done.get(d) === 'rest') continue;
      if (done.get(d) === 'done') best = Math.max(best, ++run);
      else if (d !== c.today) run = 0;
    }
  }
  return best;
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { key: 'first_step', title: 'First Step', desc: 'Complete your first routine activity.', icon: 'sparkles', target: 1, value: (c) => (c.t.routine_entries.some((e) => e.status === 'completed') ? 1 : 0) },
  { key: 'week_strong', title: 'Week Strong', desc: 'Reach a 7-day routine streak.', icon: 'flame', target: 7, unit: 'days', value: (c) => longestStreak(c.sums, c.threshold, c.today) },
  { key: 'unstoppable', title: 'Unstoppable', desc: 'Reach a 30-day routine streak.', icon: 'flame', target: 30, unit: 'days', value: (c) => longestStreak(c.sums, c.threshold, c.today) },
  { key: 'iron_discipline', title: 'Iron Discipline', desc: 'Show up at the gym 100 times.', icon: 'dumbbell', target: 100, unit: 'sessions', value: (c) => gymDays(c.t.routine_entries, c.t.workouts, kindIds(c.t.routine_versions, 'gym')).size },
  { key: 'bookworm', title: 'Bookworm', desc: 'Finish 10 books.', icon: 'book', target: 10, unit: 'books', value: (c) => c.t.books.filter((b) => b.status === 'completed').length },
  { key: 'consistency_king', title: 'Consistency King', desc: 'Keep a single habit going for 90 days.', icon: 'crown', target: 90, unit: 'days', value: habitLongest },
  { key: 'lifelong_learner', title: 'Lifelong Learner', desc: 'Log 100 hours of cybersecurity learning.', icon: 'shield', target: 100, unit: 'hours', value: (c) => Math.floor(c.t.learning_logs.filter((l) => l.status === 'completed').reduce((a, l) => a + (l.duration_min ?? 0), 0) / 60) }, // completed sessions only (D-19)
  { key: 'communication_master', title: 'Communication Master', desc: 'Log 100 self-improvement practices.', icon: 'mic', target: 100, unit: 'practices', value: (c) => c.t.growth_logs.length },
  { key: 'student_of_wisdom', title: 'Student of Wisdom', desc: 'Read 100 Bhagavad Gita verses.', icon: 'scroll', target: 100, unit: 'verses', value: (c) => c.t.gita_progress.filter((g) => g.read_at).length },
  { key: 'year_of_growth', title: 'Year of Growth', desc: 'Complete 300 qualifying routine days.', icon: 'trophy', target: 300, unit: 'days', value: (c) => c.sums.filter((s) => s.e > 0 && s.date < c.today && qualifies(s, c.threshold)).length },
  { key: 'hydrated', title: 'Well Hydrated', desc: 'Hit your water target on 30 days.', icon: 'droplet', target: 30, unit: 'days', value: (c) => {
      const by = new Map<string, number>();
      for (const w of c.t.water_logs) by.set(w.local_date, (by.get(w.local_date) ?? 0) + w.ml);
      return [...by.values()].filter((v) => v >= c.waterMl).length;
    } },
  { key: 'reflective', title: 'Reflective Mind', desc: 'Write 30 journal entries.', icon: 'notebook', target: 30, unit: 'entries', value: (c) => c.t.journal_entries.filter((j) => (j.body ?? '').trim() || j.gratitude.length || j.achievements.length).length }, // entries, not distinct days (D-19)
  { key: 'deep_focus', title: 'Deep Focus', desc: 'Complete 50 focus sessions.', icon: 'timer', target: 50, unit: 'sessions', value: (c) => c.t.focus_sessions.filter((f) => f.completed && f.kind !== 'break').length },
  { key: 'mindful_money', title: 'Mindful Money', desc: 'Finish a full calendar month within your current budget.', icon: 'wallet', target: 1, value: (c) => {
      // D-19: only complete months count: before this month and after the first month with any
      // record (that first month is usually partial). Totals are net of refunds.
      if (!c.budgetMinor) return 0;
      const thisMonth = c.today.slice(0, 7);
      const by = new Map<string, number>();
      for (const x of c.t.expenses) by.set(x.local_date.slice(0, 7), (by.get(x.local_date.slice(0, 7)) ?? 0) + netMinor(x));
      const first = [...by.keys()].sort()[0];
      return [...by.entries()].some(([m, v]) => m > first && m < thisMonth && v <= c.budgetMinor!) ? 1 : 0;
    } },
];

export interface AchievementState extends AchievementDef {
  current: number;
  progress: number;
  unlockedAt: string | null;
}
export function evaluate(c: AchievementCtx): AchievementState[] {
  const unlocked = new Map(c.t.achievements.map((u) => [u.key, u.unlocked_at]));
  return ACHIEVEMENTS.map((a) => {
    let current: number;
    try {
      current = a.value(c);
    } catch {
      current = 0;
    }
    return { ...a, current, progress: Math.min(1, current / a.target), unlockedAt: unlocked.get(a.key) ?? null };
  });
}
/** Keys that just crossed their target and are not yet stored. */
export function newlyUnlocked(states: AchievementState[]): AchievementState[] {
  return states.filter((s) => !s.unlockedAt && s.current >= s.target);
}
