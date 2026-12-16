/**
 * Smart Daily Brief (docs/V2_CONTRACTS.md §F, docs/INTELLIGENCE.md).
 *
 * Phases: morning before office start; afternoon during office; evening after office until one
 * hour before `sleep.bedtimeBy`; night after that (00:00–03:59 still belongs to the night).
 * Deterministic, 3–5 items, each with an `href`. During office hours nothing nags; at night only
 * the bedtime item is pending and nothing pushes "finish everything".
 */
import { useEffect, useState } from 'react';
import type { AchievementUnlock, ActivityDef, Book, Goal, ISODate, ReadingSession, SettingsData, SleepLog } from '../data/tables';
import { useSettings } from '../data/actions';
import { useTable } from '../data/store';
import { useDay, useToday } from './hooks';
import type { DayActivity } from './routine';
import { pagesOn, primaryBook, sleepDuration } from './metrics';
import { ACHIEVEMENTS } from './achievements';
import { REMINDER_COPY, REMINDER_KEY_MAP } from './reminders';
import { addDays, diffDays, dow, fmtTimeHM, localMinutes, zonedParts } from '../lib/date';
import { fmtDuration, tsMs } from '../lib/util';
import { eveningMinutes, parseHM } from './windows';

export type BriefPhase = 'morning' | 'afternoon' | 'evening' | 'night';
export interface BriefItem {
  key: string;
  icon: string; // icon key, see ui/icons.tsx
  tone: 'neutral' | 'good' | 'pending' | 'info';
  title: string; // short label, e.g. "Walk"
  value?: string; // compact value, e.g. "7h 40m" or "2 left"
  href?: string; // hash route, e.g. "/routine"
}
export interface DailyBrief {
  phase: BriefPhase;
  items: BriefItem[]; // 3–5 items, most relevant first
}

export const BRIEF_MIN = 3;
export const BRIEF_MAX = 5;
const NIGHT_UNTIL = 4 * 60; // 00:00–03:59 is still last night

/** Phase at `nowMin` (minutes after local midnight). */
export function briefPhase(nowMin: number, office: SettingsData['office'], bedtimeBy: string): BriefPhase {
  const t = nowMin < NIGHT_UNTIL ? nowMin + 1440 : nowMin;
  const night = eveningMinutes(parseHM(bedtimeBy) ?? 23 * 60 + 30) - 60;
  if (t >= night) return 'night';
  const start = office.enabled ? (parseHM(office.start) ?? 630) : 12 * 60;
  const end = office.enabled ? (parseHM(office.end) ?? 1110) : 17 * 60;
  if (t < start) return 'morning';
  if (t < end) return 'afternoon';
  return 'evening';
}

export interface BriefInput {
  today: ISODate;
  nowMin: number;
  settings: Pick<SettingsData, 'office' | 'sleep' | 'reading' | 'reminders' | 'timezone'>;
  /** Today's scheduled activities with status (hooks.useDay). */
  acts: DayActivity[];
  /** Yesterday's, for the after-midnight part of the night. */
  ydayActs?: DayActivity[];
  /** Tomorrow's schedule, for a gentle "tomorrow starts with" filler at night. */
  tomorrowActs?: ActivityDef[];
  vacation: boolean;
  sleepLogs: SleepLog[];
  books: Book[];
  readingSessions: ReadingSession[];
  goals: Goal[];
  achievements: AchievementUnlock[];
}

const OWN_ITEM = new Set(['gym', 'read', 'cyber', 'growth', 'bedtime', 'sleep']);
const short = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const HREF: Record<string, string> = { gym: '/m/gym', read: '/m/reading', cyber: '/m/cyber', growth: '/m/growth', sleep: '/m/sleep', bedtime: '/m/sleep' };

export function computeBrief(input: BriefInput): DailyBrief {
  const s = input.settings;
  const phase = briefPhase(input.nowMin, s.office, s.sleep.bedtimeBy);
  const afterMidnight = input.nowMin < NIGHT_UNTIL;
  // After midnight the night summary is about the day that just ended.
  const day = afterMidnight ? addDays(input.today, -1) : input.today;
  const acts = afterMidnight ? (input.ydayActs ?? []) : input.acts;
  const vacation = afterMidnight ? false : input.vacation;
  const elig = acts.filter((a) => a.status !== 'not_applicable');
  const done = elig.filter((a) => a.status === 'completed');
  const pending = elig.filter((a) => a.status === 'pending');

  /* item builders (each returns null when it has nothing real to say) */
  const lastNight = input.sleepLogs.find((l) => !l.deleted_at && l.local_date === input.today);
  const sleepMin = lastNight ? sleepDuration(lastNight) : null;
  const sleepItem = (): BriefItem | null =>
    sleepMin !== null ? { key: 'sleep', icon: 'moon', tone: sleepMin >= s.sleep.targetHours * 60 ? 'good' : 'neutral', title: 'Sleep', value: fmtDuration(sleepMin), href: '/m/sleep' } : null;
  /** Missing data is shown as missing, never as zero. */
  const sleepMissing = (): BriefItem | null => (sleepMin === null ? { key: 'sleep', icon: 'moon', tone: 'info', title: 'Sleep', value: 'Not logged', href: '/m/sleep' } : null);
  const book = primaryBook(input.books, s.reading.primaryBookId);
  const bookItem = (): BriefItem | null =>
    book ? { key: 'book', icon: 'book', tone: 'neutral', title: short(book.title), value: book.total_pages ? `p. ${book.current_page}/${book.total_pages}` : `p. ${book.current_page}`, href: '/m/reading' } : null;
  const progress = (): BriefItem => {
    if (vacation) return { key: 'progress', icon: 'plane', tone: 'info', title: 'Vacation', value: 'Enjoy the break', href: '/routine' };
    if (!elig.length) return { key: 'progress', icon: 'leaf', tone: 'info', title: 'Rest day', value: 'Recharge', href: '/routine' };
    const all = done.length === elig.length;
    return { key: 'progress', icon: 'check', tone: all ? 'good' : 'neutral', title: 'Today', value: all ? 'All done' : `${done.length}/${elig.length} done`, href: '/routine' };
  };
  const actItem = (a: DayActivity): BriefItem => ({ key: `act:${a.id}`, icon: a.icon, tone: 'pending', title: a.short, href: HREF[a.kind] ?? '/routine' });
  const gym = acts.find((a) => a.kind === 'gym');
  const gymItem = (): BriefItem | null => {
    if (!gym || vacation) return null;
    if (gym.status === 'not_applicable') return { key: 'gym', icon: 'dumbbell', tone: 'info', title: 'Gym', value: 'Rest day', href: '/m/gym' };
    if (gym.status !== 'pending') return null; // completed / skipped: nothing to say
    return { key: 'gym', icon: 'dumbbell', tone: phase === 'evening' ? 'pending' : 'info', title: 'Gym', value: 'Tonight', href: '/m/gym' };
  };
  const pagesToday = pagesOn(input.readingSessions, day);
  const readAct = acts.find((a) => a.kind === 'read');
  const readingItem = (): BriefItem | null => {
    if (!readAct || readAct.status !== 'pending') return null;
    const target = s.reading.dailyPages;
    return { key: 'reading', icon: 'book', tone: 'pending', title: 'Reading', value: target > 0 ? `${pagesToday}/${target} pages` : pagesToday ? `${pagesToday} pages` : undefined, href: '/m/reading' };
  };
  const bedAct = acts.find((a) => a.kind === 'bedtime');
  const bedtimeItem = (tone: BriefItem['tone']): BriefItem | null =>
    bedAct && bedAct.status !== 'pending' ? null : { key: 'bedtime', icon: 'bed', tone, title: 'Bed by', value: fmtTimeHM(s.sleep.bedtimeBy), href: '/m/sleep' };
  const goalsSoon = (): BriefItem[] =>
    input.goals
      .filter((g) => !g.deleted_at && g.status === 'active' && g.target_date && g.target_date >= day && diffDays(g.target_date, day) <= 7)
      .sort((a, b) => (a.target_date! < b.target_date! ? -1 : a.target_date! > b.target_date! ? 1 : a.id < b.id ? -1 : 1))
      .slice(0, 2)
      .map((g) => {
        const n = diffDays(g.target_date!, day);
        return { key: `goal:${g.id}`, icon: 'trophy', tone: 'info', title: short(g.title), value: n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due in ${n} days`, href: '/m/goals' };
      });
  const remindersLater = (): BriefItem[] => {
    const out: { at: number; key: string; time: string }[] = [];
    for (const [key, it] of Object.entries(s.reminders.items ?? {})) {
      const at = parseHM(it?.time);
      if (!it?.on || at === null || at < input.nowMin) continue;
      const rule = REMINDER_KEY_MAP[key];
      if (rule?.weekdays && !rule.weekdays.includes(dow(day))) continue;
      if (rule?.kind || rule?.block) {
        if (vacation || !acts.some((a) => a.status === 'pending' && (rule.kind ? a.kind === rule.kind : a.block === rule.block))) continue;
      }
      out.push({ at, key, time: it.time });
    }
    return out
      .sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1))
      .slice(0, 2)
      .map((r) => ({ key: `reminder:${r.key}`, icon: 'timer', tone: 'info', title: REMINDER_COPY[r.key]?.title ?? r.key, value: fmtTimeHM(r.time), href: '/settings/reminders' }));
  };
  const winsItem = (): BriefItem | null => {
    const wins = done.filter((a) => a.kind !== 'bedtime');
    if (!wins.length) return null;
    return { key: 'wins', icon: 'sparkles', tone: 'good', title: 'Wins', value: short(wins.map((a) => a.short).join(' · '), 32), href: '/routine' };
  };
  const achievementItems = (): BriefItem[] =>
    input.achievements
      .filter((u) => !u.deleted_at && Number.isFinite(tsMs(u.unlocked_at)) && zonedParts(new Date(tsMs(u.unlocked_at)), s.timezone).date === day)
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .slice(0, 2)
      .map((u) => ({ key: `ach:${u.key}`, icon: 'trophy', tone: 'good', title: 'Achievement', value: ACHIEVEMENTS.find((x) => x.key === u.key)?.title ?? 'Unlocked', href: '/m/achievements' }));
  const tomorrowItem = (): BriefItem | null => {
    const first = (input.tomorrowActs ?? []).find((a) => a.block === 'morning' && a.kind !== 'sleep');
    return first ? { key: 'tomorrow', icon: 'sunrise', tone: 'info', title: 'Tomorrow', value: `${first.short} first`, href: '/routine' } : null;
  };

  let items: BriefItem[];
  let fillers: (BriefItem | null)[];
  let pinnedLast: BriefItem | null = null;

  if (phase === 'morning') {
    const head = [sleepItem()].filter(Boolean) as BriefItem[];
    const tail = [bookItem()].filter(Boolean) as BriefItem[];
    const morning = vacation ? [] : pending.filter((a) => a.block === 'morning' && a.kind !== 'sleep');
    const room = BRIEF_MAX - head.length - tail.length;
    const mid = morning.length <= room ? morning.map(actItem) : [{ key: 'morning-left', icon: 'sunrise', tone: 'pending' as const, title: 'Morning', value: `${morning.length} left`, href: '/routine' }];
    items = [...head, ...mid, ...tail];
    fillers = [progress(), gymItem(), sleepMissing(), bedtimeItem('info')];
  } else if (phase === 'afternoon') {
    // Office hours: a calm status, never a to-do push.
    items = [progress(), ...goalsSoon(), ...remindersLater()];
    fillers = [gymItem(), bookItem(), sleepItem(), sleepMissing(), bedtimeItem('info')];
  } else if (phase === 'evening') {
    const rest = vacation ? [] : pending.filter((a) => !OWN_ITEM.has(a.kind));
    const learn = vacation ? [] : pending.filter((a) => a.kind === 'cyber' || a.kind === 'growth').map(actItem);
    items = [gymItem(), readingItem(), ...learn, rest.length ? { key: 'remaining', icon: 'check', tone: 'pending' as const, title: 'Remaining', value: `${rest.length} left`, href: '/routine' } : null].filter(Boolean) as BriefItem[];
    pinnedLast = vacation ? null : bedtimeItem('info');
    fillers = [progress(), winsItem(), bookItem(), sleepItem()];
  } else {
    // Night: celebrate what happened; only bedtime is pending. Unfinished items are not listed.
    items = [progress(), winsItem(), ...achievementItems()].filter(Boolean) as BriefItem[];
    pinnedLast = bedtimeItem('pending');
    fillers = [tomorrowItem(), sleepItem(), bookItem()];
  }

  const max = BRIEF_MAX - (pinnedLast ? 1 : 0);
  items = dedupe(items).slice(0, max);
  // Universal fallbacks: always real (status, a missing-data marker, settings or the library).
  const wisdom: BriefItem = { key: 'wisdom', icon: 'scroll', tone: 'info', title: 'Wisdom', value: "Today's quote", href: '/m/wisdom' };
  fillers = [...fillers, progress(), sleepItem() ?? sleepMissing(), bedtimeItem('info'), tomorrowItem(), wisdom];
  for (const f of fillers) {
    if (items.length + (pinnedLast ? 1 : 0) >= BRIEF_MIN) break;
    if (f && !items.some((x) => x.key === f.key) && f.key !== pinnedLast?.key) items.push(f);
  }
  if (pinnedLast) items.push(pinnedLast);
  if (phase === 'night') items = items.map((it) => (it.key === 'bedtime' || it.tone !== 'pending' ? it : { ...it, tone: 'neutral' }));
  return { phase, items: items.slice(0, BRIEF_MAX) };
}

function dedupe(xs: BriefItem[]): BriefItem[] {
  const seen = new Set<string>();
  return xs.filter((x) => !seen.has(x.key) && (seen.add(x.key), true));
}

/* ─── Memo: recompute only when an input changes (identity for objects, value for primitives) ─── */

export function createBriefMemo(compute: (i: BriefInput) => DailyBrief = computeBrief) {
  let last: { input: BriefInput; out: DailyBrief } | null = null;
  return (input: BriefInput): DailyBrief => {
    if (last && shallowEqual(last.input, input)) return last.out;
    const out = compute(input);
    last = { input, out };
    return out;
  };
}
function shallowEqual(a: BriefInput, b: BriefInput): boolean {
  const ka = Object.keys(a) as (keyof BriefInput)[];
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.is(a[k], b[k]));
}
const sharedMemo = createBriefMemo();

/** Re-render on resume so the phase is current (no timers). */
function useResumeTick(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const on = () => document.visibilityState === 'visible' && setN((x) => x + 1);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return n;
}

export function useDailyBrief(): DailyBrief {
  useResumeTick();
  const today = useToday();
  const s = useSettings();
  const { acts, summary } = useDay(today);
  const { acts: ydayActs } = useDay(addDays(today, -1));
  const { acts: tomorrowActs } = useDay(addDays(today, 1));
  const sleepLogs = useTable('sleep_logs');
  const books = useTable('books');
  const readingSessions = useTable('reading_sessions');
  const goals = useTable('goals');
  const achievements = useTable('achievements');
  return sharedMemo({ today, nowMin: localMinutes(s.timezone), settings: s, acts, ydayActs, tomorrowActs, vacation: summary.vacation, sleepLogs, books, readingSessions, goals, achievements });
}
