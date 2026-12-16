/**
 * Smart reminder eligibility (docs/V2_CONTRACTS.md §E). `dueReminders` is pure and mirrors the
 * Shortcuts SQL exactly; both run the vectors in docs/fixtures/reminder-cases.json.
 *
 * The app helpers below (`reminderInputFor`, delivered log) gather the input from the store.
 */
import type { ActivityKind, EntryStatus, ISODate, RoutineBlock, SettingsData } from '../data/tables';
import { DEFAULT_TZ, dow, zonedParts } from '../lib/date';
import { parseHM } from './windows';

export interface ReminderDue {
  key: string;
  title: string;
  body: string; // encouraging, never guilt-based; no private values
  /** Configured "HH:MM" (extra; the due list is ordered by it). */
  time?: string;
}

/** Today's scheduled activity as the rules need it (unscheduled activities are absent). */
export interface ReminderActivity {
  id: string;
  kind: ActivityKind | string;
  block: RoutineBlock | string;
  status: EntryStatus;
}

/** Input of `dueReminders` — identical to the `input` object of every fixture case. */
export interface ReminderInput {
  [k: string]: unknown;
  /** IANA zone for the local date / weekday / HH:MM of `now` (default Asia/Kolkata). */
  tz?: string;
  reminders: Pick<SettingsData['reminders'], 'enabled' | 'quietStart' | 'quietEnd' | 'officeQuiet' | 'maxPerDay' | 'items'>;
  office: SettingsData['office'];
  /** Today falls inside a vacation. */
  vacation: boolean;
  activities: ReminderActivity[];
  /** Keys already delivered on the local date of `now`. */
  delivered: string[];
  /** Non-activity keys whose action is already done today (weight logged, water target met). */
  done?: string[];
}

type KeyRule = { block?: RoutineBlock; kind?: ActivityKind; weekdays?: number[] };
/** Key → linked activity (fixture `key_map`). Unlisted keys are daily with no linked activity. */
export const REMINDER_KEY_MAP: Record<string, KeyRule> = {
  morning: { block: 'morning' },
  reading: { kind: 'read' },
  cyber: { kind: 'cyber' },
  growth: { kind: 'growth' },
  gym: { kind: 'gym' },
  bedtime: { kind: 'bedtime' },
  goals: { weekdays: [0] },
  weekly: { weekdays: [0] },
};

/** Short, kind copy. No numbers, names or private values (bodies may surface on a lock screen). */
export const REMINDER_COPY: Record<string, { title: string; body: string }> = {
  morning: { title: 'Morning routine', body: 'A calm start: pick one small thing and begin.' },
  reading: { title: 'Reading time', body: 'A few pages is a lovely way to start.' },
  cyber: { title: 'Cybersecurity learning', body: 'A short, focused session keeps the momentum going.' },
  growth: { title: 'Self-improvement', body: 'A small practice today quietly adds up.' },
  gym: { title: 'Gym time', body: 'Show up for yourself. A light session still counts.' },
  weight: { title: 'Weigh-in', body: 'A quick log keeps your trend honest. No judgement, just data.' },
  water: { title: 'Hydration', body: 'A glass of water is a kind thing to do for yourself.' },
  bedtime: { title: 'Wind down', body: "Screens down soon. Tomorrow's you will thank you." },
  goals: { title: 'Goal check-in', body: 'A quick look at your goals keeps them close.' },
  tasks: { title: 'Plan today', body: 'Choose what matters most today.' },
  motivation: { title: "Today's wisdom", body: 'A fresh thought is waiting for you.' },
  weekly: { title: 'Weekly review', body: 'Look back kindly, then plan the week ahead.' },
};
const FALLBACK_COPY = { title: 'ZeroLife', body: 'A gentle nudge for something you planned today.' };

/** [start, end) window on the clock that may wrap past midnight; start == end means "no window". */
function inWindow(t: number, start: number | null, end: number | null): boolean {
  if (start === null || end === null || start === end) return false;
  return start < end ? t >= start && t < end : t >= start || t < end;
}

/** Keys due at `now` under the seven §E rules, ordered by configured time then key, capped by maxPerDay. */
export function dueReminders(now: Date, input: ReminderInput): ReminderDue[] {
  const r = input?.reminders;
  if (!r || r.enabled !== true || !r.items || typeof r.items !== 'object') return [];
  const p = zonedParts(now, input.tz || DEFAULT_TZ);
  const t = p.hour * 60 + p.minute;
  const weekday = dow(p.date);

  // Rule 7 (capacity) first: nothing to do once the cap is reached.
  const delivered = new Set((input.delivered ?? []).filter((k) => typeof k === 'string'));
  const cap = Number.isFinite(r.maxPerDay) ? Math.floor(r.maxPerDay) : 0;
  const room = cap - delivered.size;
  if (room <= 0) return [];
  // Rule 3 (vacation part) and rule 4 apply to every key.
  if (input.vacation) return [];
  if (inWindow(t, parseHM(r.quietStart), parseHM(r.quietEnd))) return [];
  const office = input.office;
  const officeBlocks = r.officeQuiet === true && office?.enabled === true && inWindow(t, parseHM(office.start), parseHM(office.end));
  const done = new Set(input.done ?? []);
  const acts = Array.isArray(input.activities) ? input.activities : [];

  const due: { key: string; at: number; time: string }[] = [];
  for (const [key, item] of Object.entries(r.items)) {
    if (!item || item.on !== true) continue; // rule 1
    const at = parseHM(item.time);
    if (at === null || at > t) continue; // rule 2
    if (officeBlocks && key !== 'bedtime') continue; // rule 5
    if (delivered.has(key)) continue; // rule 6
    const rule = REMINDER_KEY_MAP[key];
    if (rule?.weekdays && !rule.weekdays.includes(weekday)) continue; // rule 3: weekly keys
    if (rule?.kind || rule?.block) {
      // rule 3: a matching scheduled activity that is still open
      const open = acts.some((a) => a.status === 'pending' && (rule.kind ? a.kind === rule.kind : a.block === rule.block));
      if (!open) continue;
    } else if (done.has(key)) continue;
    due.push({ key, at, time: item.time });
  }
  due.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return due.slice(0, room).map(({ key, time }) => ({ key, time, ...(REMINDER_COPY[key] ?? FALLBACK_COPY) }));
}

/* ─── App helpers (store-backed) ─── */

export interface ReminderStoreView {
  settings: SettingsData;
  date: ISODate;
  vacation: boolean;
  activities: ReminderActivity[];
  weightLogged: boolean;
  waterMl: number;
}

/** Build the rule input from data the caller already holds (kept free of store imports for the SQL parity tests). */
export function reminderInputFrom(view: ReminderStoreView, delivered: string[]): ReminderInput {
  const done: string[] = [];
  if (view.weightLogged) done.push('weight');
  if (view.settings.water.dailyMl > 0 && view.waterMl >= view.settings.water.dailyMl) done.push('water');
  return {
    tz: view.settings.timezone,
    reminders: view.settings.reminders,
    office: view.settings.office,
    vacation: view.vacation,
    activities: view.activities,
    delivered,
    done,
  };
}

/** Device-local delivered log (meta key `remindersDelivered`): only today's keys are kept, so it is bounded. */
export interface DeliveredLog {
  date: ISODate;
  keys: string[];
}
export function deliveredFor(log: DeliveredLog | null | undefined, date: ISODate): string[] {
  return log && log.date === date && Array.isArray(log.keys) ? log.keys : [];
}
export function withDelivered(log: DeliveredLog | null | undefined, date: ISODate, keys: string[]): DeliveredLog {
  const cur = deliveredFor(log, date);
  return { date, keys: [...new Set([...cur, ...keys])].slice(0, 50) };
}
