/**
 * All user-facing mutations. Cross-module links live here so data is entered once:
 *   - logging a workout completes the day's gym activity,
 *   - a reading session that meets the daily page target completes "Read",
 *   - a sleep log meeting the target completes "Sleep 8h" (wake date) and an on-time
 *     bedtime completes "Bed" (night date),
 *   - a cybersecurity log completes "Cyber", a growth log completes "Grow".
 * Automatic completions only change PENDING activities (manual choices always win) and
 * never create detailed records from a simple checklist tap.
 */
import { useSyncExternalStore } from 'react';
import { store } from './store';
import type { ActivityKind, Book, EntryReason, EntryStatus, ISODate, SettingsData, ActivityDef, Workout, TableMap, Task } from './tables';
import { DEFAULT_SETTINGS, DEFAULT_ACTIVITIES, DEFAULT_CATEGORIES } from './defaults';
import { entryId, scheduledFor, sortVersions } from '../domain/routine';
import { todayISO, addDays, zonedParts, hmToMinutes, diffDays, instantToHM, zonedToInstant } from '../lib/date';
import { uid, opId } from '../lib/util';

/* ─── settings ─── */
function mergeDeep<T>(base: T, over: unknown): T {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return (over ?? base) as T;
  const out = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)?.[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) && v && typeof v === 'object' && !Array.isArray(v) ? mergeDeep(b, v) : v;
  }
  return out as T;
}

let settingsCache: { raw: unknown; merged: SettingsData } | null = null;
export function getSettings(): SettingsData {
  const raw = store.get('settings', 'main')?.data;
  if (settingsCache && settingsCache.raw === raw) return settingsCache.merged;
  const merged = mergeDeep(DEFAULT_SETTINGS, raw ?? {});
  settingsCache = { raw, merged };
  return merged;
}
export function useSettings(): SettingsData {
  return useSyncExternalStore((fn) => store.subscribe('settings', fn), getSettings);
}
export function updateSettings(patch: Partial<SettingsData> | ((s: SettingsData) => Partial<SettingsData>)) {
  const cur = getSettings();
  const p = typeof patch === 'function' ? patch(cur) : patch;
  // Before the first pull on a signed-in device, settings are still the local default: keep the
  // edit local so it can never overwrite the account's settings (security review finding 2).
  if (store.isLocalSeed('settings', 'main')) store.putSeed('settings', { id: 'main', data: mergeDeep(cur, p) });
  else store.put('settings', { id: 'main', data: mergeDeep(cur, p) });
}
export const tz = () => getSettings().timezone || 'Asia/Kolkata';
export const today = () => todayISO(tz());

/**
 * First-run defaults. Seeded rows carry an ancient timestamp so any real edit (from any device) wins.
 * `localOnly` (signed in, before the first successful pull): the defaults are shown on this device but
 * not queued; the sync engine sends them only if the account turns out not to have them (D-01).
 */
export function seedDefaults(opts: { localOnly?: boolean } = {}) {
  store.seed('settings', { id: 'main', data: DEFAULT_SETTINGS }, opts);
  if (!store.all('routine_versions').length) {
    store.seed('routine_versions', { id: 'rv:default', effective_from: today(), activities: DEFAULT_ACTIVITIES }, opts);
  }
  DEFAULT_CATEGORIES.forEach((c, i) => store.seed('expense_categories', { id: c.id, name: c.name, icon: c.icon, color: c.color, sort: i, archived: false }, opts));
}

/* ─── input guards (shared by every form; D-08, D-13) ─── */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar date `YYYY-MM-DD`; with `notFuture`, also not after today in the user's zone. */
export function isValidDate(d: unknown, opts: { notFuture?: boolean } = {}): d is ISODate {
  if (typeof d !== 'string' || !ISO_DATE_RE.test(d)) return false;
  const [y, m, day] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== day || y < 2000 || y > 2100) return false;
  return !opts.notFuture || d <= today();
}
function assertDate(d: unknown, notFuture = true): asserts d is ISODate {
  if (!isValidDate(d, { notFuture })) throw new Error('Invalid date');
}

/* ─── routine ─── */
export function activitiesOn(date: ISODate): ActivityDef[] {
  return scheduledFor(date, sortVersions(store.all('routine_versions')), store.all('vacations'));
}

export function setActivityStatus(date: ISODate, activityId: string, status: EntryStatus, extra: { reason?: EntryReason; note?: string | null; actual_time?: string | null; source?: 'app' | 'auto' } = {}) {
  const id = entryId(date, activityId);
  const prev = store.getRaw('routine_entries', id);
  return store.put('routine_entries', {
    id,
    local_date: date,
    activity_id: activityId,
    status,
    reason: extra.reason !== undefined ? extra.reason : status === 'not_applicable' ? ((prev?.reason as EntryReason) ?? 'other') : null,
    note: extra.note !== undefined ? extra.note : ((prev?.note as string | null) ?? null),
    completed_at: status === 'completed' ? ((prev?.status === 'completed' ? (prev.completed_at as string) : null) ?? new Date().toISOString()) : null,
    actual_time: extra.actual_time !== undefined ? extra.actual_time : ((prev?.actual_time as string | null) ?? null),
    source: extra.source ?? 'app',
    op_id: opId(),
  });
}

/** Complete the activity of a given kind on a date if it is scheduled and still pending. */
export function autoComplete(date: ISODate, kind: ActivityKind) {
  const act = activitiesOn(date).find((a) => a.kind === kind);
  if (!act) return false;
  const cur = store.get('routine_entries', entryId(date, act.id));
  if (cur && cur.status !== 'pending') return false;
  setActivityStatus(date, act.id, 'completed', { source: 'auto' });
  return true;
}

/** Whether the detailed records of a date still justify an automatic completion of `kind`. */
function autoSourceRemains(date: ISODate, kind: ActivityKind): boolean {
  const s = getSettings();
  switch (kind) {
    case 'gym':
      return store.all('workouts').some((w) => w.local_date === date);
    case 'read': {
      const pages = store.all('reading_sessions').filter((r) => r.local_date === date).reduce((a, r) => a + r.pages, 0);
      return s.reading.dailyPages > 0 && pages >= s.reading.dailyPages;
    }
    case 'cyber':
      return store.all('learning_logs').some((l) => l.local_date === date && l.status === 'completed');
    case 'growth':
      return store.all('growth_logs').some((l) => l.local_date === date);
    case 'sleep': {
      const l = store.get('sleep_logs', `sl:${date}`);
      return !!l && l.duration_min !== null && l.duration_min >= s.sleep.targetHours * 60;
    }
    case 'bedtime':
      return store.all('sleep_logs').some((l) => {
        if (!l.bedtime) return false;
        const p = zonedParts(new Date(l.bedtime), s.timezone);
        const mins = p.hour * 60 + p.minute;
        const night = mins < 12 * 60 ? addDays(p.date, -1) : p.date;
        return night === date && mins >= 18 * 60 && mins <= hmToMinutes(s.sleep.bedtimeBy);
      });
    default:
      return false;
  }
}

/**
 * Undo an automatic completion whose source record was deleted or changed (D-09). Only entries the
 * app completed itself (`source: 'auto'`) are touched; a manual choice always stands.
 */
export function reconcileAuto(date: ISODate, kind: ActivityKind) {
  const act = activitiesOn(date).find((a) => a.kind === kind);
  if (!act) return false;
  const cur = store.get('routine_entries', entryId(date, act.id));
  if (!cur || cur.status !== 'completed' || cur.source !== 'auto') return false;
  if (autoSourceRemains(date, kind)) return false;
  setActivityStatus(date, act.id, 'pending', { source: 'auto' });
  return true;
}

/** Replace the routine from today onward. Past days keep the version that applied to them. */
/** Activity ids: 1–64 characters, no control characters (the widget RPCs enforce the same limit). */
export function isValidActivityId(id: unknown): id is string {
  if (typeof id !== 'string' || id.length < 1 || id.length > 64) return false;
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}

export function saveRoutine(activities: ActivityDef[]) {
  if (!activities.every((a) => isValidActivityId(a.id))) throw new Error('Invalid activity id');
  const t = today();
  // Before the first pull, a routine edit stays local: if the account already has a routine it
  // wins, and this edit is dropped rather than superseding it (security review finding 2).
  if (store.isLocalSeed('routine_versions', 'rv:default')) store.putSeed('routine_versions', { id: `rv:${t}`, effective_from: t, activities });
  else store.put('routine_versions', { id: `rv:${t}`, effective_from: t, activities });
}

export function addVacation(start: ISODate, end: ISODate, note: string | null) {
  return store.put('vacations', { id: uid('vac_'), start_date: start, end_date: end, note });
}

/* ─── weight ─── */
export function logWeight(date: ISODate, kg: number, note: string | null = null) {
  assertDate(date);
  if (!Number.isFinite(kg) || kg < 20 || kg > 400) throw new Error('Weight must be between 20 and 400 kg');
  const s = getSettings();
  if (s.weightGoal.startKg === null) updateSettings({ weightGoal: { ...s.weightGoal, startKg: kg, startDate: date } });
  return store.put('weight_logs', { id: uid('w_'), local_date: date, weight_kg: kg, note });
}

/* ─── gym ─── */
export function logWorkout(w: Omit<Workout, keyof import('./tables').Envelope> & { id?: string }) {
  assertDate(w.local_date);
  const row = store.put('workouts', { ...w, id: w.id ?? uid('wo_') });
  autoComplete(w.local_date, 'gym');
  return row;
}
export function setGymDay(date: ISODate, status: 'went' | 'skipped' | 'rest' | 'sick' | 'pending') {
  const act = activitiesOn(date).find((a) => a.kind === 'gym');
  const id = act?.id ?? 'gym';
  if (status === 'went') return setActivityStatus(date, id, 'completed');
  if (status === 'skipped') return setActivityStatus(date, id, 'skipped');
  if (status === 'pending') return setActivityStatus(date, id, 'pending');
  return setActivityStatus(date, id, 'not_applicable', { reason: status });
}

/* ─── reading ─── */
export function addBook(b: Partial<Book> & { title: string }) {
  const books = store.all('books');
  const row = store.put('books', {
    id: uid('bk_'),
    author: null,
    genre: null,
    total_pages: null,
    current_page: 0,
    status: 'reading',
    start_date: today(),
    finish_date: null,
    rating: null,
    notes: null,
    cover_url: null,
    cover_attachment_id: null,
    passages: [],
    sort: books.length,
    ...b,
  });
  if (row.status === 'reading' && !getSettings().reading.primaryBookId) updateSettings({ reading: { ...getSettings().reading, primaryBookId: row.id } });
  return row;
}

/** Record pages read. Validates bounds; updates the book; may complete today's reading activity. */
export function logReading(bookId: string, opts: { pages?: number; toPage?: number; duration_min?: number | null; date?: ISODate; note?: string | null }) {
  const b = store.get('books', bookId);
  if (!b) throw new Error('Book not found');
  const date = opts.date ?? today();
  assertDate(date);
  const MAX_PAGE = 100_000;
  const MAX_PER_ENTRY = 5_000;
  if (opts.pages !== undefined && (!Number.isFinite(opts.pages) || opts.pages < 0 || opts.pages > MAX_PER_ENTRY)) throw new Error(`Pages must be between 0 and ${MAX_PER_ENTRY}`);
  if (opts.toPage !== undefined && (!Number.isFinite(opts.toPage) || opts.toPage < 0 || opts.toPage > MAX_PAGE)) throw new Error('Invalid page number');
  const start = b.current_page;
  let end = opts.toPage ?? start + (opts.pages ?? 0);
  if (end - start > MAX_PER_ENTRY) throw new Error(`At most ${MAX_PER_ENTRY} pages per entry`);
  if (b.total_pages) end = Math.min(end, b.total_pages);
  end = Math.max(0, Math.round(end));
  const pages = Math.max(0, end - start);
  if (pages === 0 && !opts.duration_min) return null;
  store.put('reading_sessions', { id: uid('rs_'), book_id: bookId, local_date: date, start_page: start, end_page: end, pages, duration_min: opts.duration_min ?? null, note: opts.note ?? null });
  const finished = !!b.total_pages && end >= b.total_pages;
  store.patch('books', bookId, { current_page: end, ...(finished ? { status: 'completed', finish_date: date } : {}) });
  const target = getSettings().reading.dailyPages;
  const todayPages = store.all('reading_sessions').filter((s) => s.local_date === date).reduce((a, s) => a + s.pages, 0);
  if (target > 0 && todayPages >= target) autoComplete(date, 'read');
  return { pages, finished };
}

/* ─── expenses ─── */
export function addExpense(x: Omit<TableMap['expenses'], keyof import('./tables').Envelope | 'is_refund'> & { id?: string; is_refund?: boolean }) {
  if (!Number.isInteger(x.amount_minor) || x.amount_minor <= 0 || x.amount_minor > 10_000_000_000) throw new Error('Amount must be positive');
  assertDate(x.local_date);
  return store.put('expenses', { ...x, is_refund: x.is_refund ?? false, id: x.id ?? uid('ex_') });
}

/** Materialise due recurring expenses up to today (idempotent: deterministic ids per occurrence). */
export function applyRecurring() {
  const t = today();
  for (const r of store.all('recurring_expenses')) {
    if (!r.active || !isValidDate(r.next_date)) continue;
    // The anchor day keeps a 31st on the 31st (clamped per month) instead of ratcheting down (D-03).
    const anchor = r.anchor_day ?? Number(r.next_date.slice(8, 10));
    let next = r.next_date;
    let guard = 0;
    while (next <= t && guard++ < 36) {
      const id = `ex_rec_${r.id}_${next}`;
      if (!store.getRaw('expenses', id)) {
        store.put('expenses', { id, local_date: next, amount_minor: r.amount_minor, currency: 'INR', category_id: r.category_id, merchant: r.name, payment_method: r.payment_method, notes: r.is_subscription ? 'Subscription (auto)' : 'Recurring (auto)', receipt_attachment_id: null, recurring_id: r.id, is_refund: false });
      }
      next = advanceCadence(next, r.cadence, anchor);
    }
    if (next !== r.next_date || r.anchor_day == null) store.patch('recurring_expenses', r.id, { next_date: next, anchor_day: anchor });
  }
}
const pad2 = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/**
 * The next occurrence after `d`. Monthly and yearly use `anchorDay` (default: the day of `d`),
 * clamped to the target month's length: Jan 31 → Feb 28 → Mar 31; Feb 29 → Feb 28 in other years.
 */
export function advanceCadence(d: ISODate, cadence: 'weekly' | 'monthly' | 'yearly', anchorDay?: number): ISODate {
  if (cadence === 'weekly') return addDays(d, 7);
  const [y, m, day] = d.split('-').map(Number);
  const anchor = Math.min(31, Math.max(1, anchorDay ?? day));
  const [ny, nm] = cadence === 'yearly' ? [y + 1, m] : m === 12 ? [y + 1, 1] : [y, m + 1];
  return `${ny}-${pad2(nm)}-${pad2(Math.min(anchor, daysIn(ny, nm)))}`;
}

/* ─── tasks (D-07) ─── */
/** Next due date of a recurring task: one period after its due date, moved past today when overdue. */
export function nextTaskDue(t: Pick<Task, 'due_date' | 'recurrence'>, today: ISODate): ISODate | null {
  const cadence = t.recurrence;
  if (cadence === 'none') return null;
  const base = t.due_date ?? today;
  const anchor = Number(base.slice(8, 10));
  const step = (d: ISODate) => (cadence === 'daily' ? addDays(d, 1) : advanceCadence(d, cadence, anchor));
  let next = step(base);
  for (let i = 0; next <= today && i < 1000; i++) next = step(next);
  return next;
}
/** Deterministic id of the occurrence a completion spawns, so undo can find and remove it. */
export function nextTaskId(t: Pick<Task, 'id'>, next: ISODate): string {
  return `${t.id.split('@')[0]}@${next}`;
}
/** Completes a task; a recurring one spawns its next occurrence, with the reminder moved by the same number of days. */
export function completeTask(t: Task, today: ISODate): string | null {
  store.patch('tasks', t.id, { completed_at: new Date().toISOString() });
  const next = nextTaskDue(t, today);
  if (!next) return null;
  const id = nextTaskId(t, next);
  if (store.get('tasks', id) && !store.get('tasks', id)?.deleted_at) return id;
  let reminder_at: string | null = null;
  if (t.reminder_at) {
    const zone = tz();
    const shift = diffDays(next, t.due_date ?? today);
    reminder_at = zonedToInstant(addDays(zonedParts(new Date(t.reminder_at), zone).date, shift), instantToHM(t.reminder_at, zone), zone);
  }
  const { created_at: _c, updated_at: _u, ...rest } = t;
  store.put('tasks', { ...rest, id, due_date: next, completed_at: null, deleted_at: null, reminder_at, subtasks: t.subtasks.map((x) => ({ ...x, done: false })) });
  return id;
}
/** Reopens a completed task and withdraws the open occurrence its completion spawned. */
export function reopenTask(t: Task) {
  const doneOn = t.completed_at ? zonedParts(new Date(t.completed_at), tz()).date : null;
  store.patch('tasks', t.id, { completed_at: null });
  const next = doneOn ? nextTaskDue(t, doneOn) : null;
  if (!next) return;
  const spawned = store.get('tasks', nextTaskId(t, next));
  if (spawned && !spawned.deleted_at && !spawned.completed_at) store.remove('tasks', spawned.id);
}

/* ─── learning, growth ─── */
export function logLearning(row: Omit<TableMap['learning_logs'], keyof import('./tables').Envelope>) {
  assertDate(row.local_date);
  if (row.duration_min !== null && (!Number.isFinite(row.duration_min) || row.duration_min < 0 || row.duration_min > 1440)) throw new Error('Duration must be 0–1440 minutes');
  const r = store.put('learning_logs', { ...row, id: uid('ll_') });
  if (row.status === 'completed') autoComplete(row.local_date, 'cyber');
  return r;
}
export function logGrowth(row: Omit<TableMap['growth_logs'], keyof import('./tables').Envelope>) {
  assertDate(row.local_date);
  if (row.duration_min !== null && (!Number.isFinite(row.duration_min) || row.duration_min < 0 || row.duration_min > 1440)) throw new Error('Duration must be 0–1440 minutes');
  const r = store.put('growth_logs', { ...row, id: uid('gl_') });
  autoComplete(row.local_date, 'growth');
  return r;
}
/** Change a learning log's status and keep "Cyber" in step with it (D-09). */
export function setLearningStatus(id: string, status: 'completed' | 'in_progress') {
  const l = store.patch('learning_logs', id, { status });
  if (!l) return;
  if (status === 'completed') autoComplete(l.local_date, 'cyber');
  else reconcileAuto(l.local_date, 'cyber');
}

/* ─── sleep ─── */
/**
 * Sleep log keyed by wake-up date. Sleep ≥ target completes that morning's "Sleep 8h".
 * A bedtime at or before the configured time (and after 6 PM) completes the previous
 * night's "Bed" activity — tapping "Bed" itself never claims you were asleep.
 */
export function logSleep(wakeDate: ISODate, bedtimeISO: string | null, wakeISO: string | null, quality: number | null, note: string | null) {
  assertDate(wakeDate);
  const s = getSettings();
  let duration: number | null = null;
  if (bedtimeISO && wakeISO) {
    const m = (Date.parse(wakeISO) - Date.parse(bedtimeISO)) / 60000;
    if (m > 0 && m < 1440) duration = Math.round(m);
  }
  store.put('sleep_logs', { id: `sl:${wakeDate}`, local_date: wakeDate, bedtime: bedtimeISO, wake_time: wakeISO, duration_min: duration, quality, note });
  if (duration !== null && duration >= s.sleep.targetHours * 60) autoComplete(wakeDate, 'sleep');
  else reconcileAuto(wakeDate, 'sleep');
  if (bedtimeISO) {
    const p = zonedParts(new Date(bedtimeISO), s.timezone);
    const mins = p.hour * 60 + p.minute;
    const night = mins < 12 * 60 ? addDays(p.date, -1) : p.date;
    const onTime = mins >= 18 * 60 && mins <= hmToMinutes(s.sleep.bedtimeBy);
    const act = activitiesOn(night).find((a) => a.kind === 'bedtime');
    if (act) {
      const hm = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
      const cur = store.get('routine_entries', entryId(night, act.id));
      if (onTime && (!cur || cur.status === 'pending')) setActivityStatus(night, act.id, 'completed', { source: 'auto', actual_time: hm });
      else if (cur) {
        store.patch('routine_entries', cur.id, { actual_time: hm });
        if (!onTime) reconcileAuto(night, 'bedtime');
      }
    }
  }
}

/* ─── water ─── */
export function addWater(ml: number, date: ISODate = today()) {
  if (!(Number.isFinite(ml) && ml > 0 && ml <= 10000)) throw new Error('Invalid amount');
  assertDate(date);
  return store.put('water_logs', { id: uid('wa_'), local_date: date, ml: Math.round(ml) });
}

/* ─── generic ─── */
/** Kinds whose automatic completion depends on rows of a table. */
const AUTO_KINDS: Partial<Record<keyof TableMap, ActivityKind[]>> = {
  workouts: ['gym'],
  reading_sessions: ['read'],
  learning_logs: ['cyber'],
  growth_logs: ['growth'],
  sleep_logs: ['sleep', 'bedtime'],
};

/** Delete a record; automatic routine completions it justified are reverted (D-09). */
export function remove(table: keyof TableMap, id: string) {
  const row = store.get(table, id) as { local_date?: string } | undefined;
  store.remove(table, id);
  const kinds = AUTO_KINDS[table];
  if (!row?.local_date || !kinds) return;
  for (const k of kinds) {
    // A bedtime belongs to the night before the wake date.
    reconcileAuto(k === 'bedtime' ? addDays(row.local_date, -1) : row.local_date, k);
  }
}

/**
 * Undo of `remove`: brings a tombstoned record back (as a new edit, so it syncs) and re-applies the
 * automatic routine completion it justifies. Returns false when there is nothing to restore.
 */
export function restore(table: keyof TableMap, id: string): boolean {
  const raw = store.getRaw(table, id) as ({ local_date?: string; deleted_at?: string | null } & Record<string, unknown>) | undefined;
  if (!raw || !raw.deleted_at) return false;
  store.put(table, { ...raw, id, deleted_at: null } as never);
  const kinds = AUTO_KINDS[table];
  if (raw.local_date && kinds) {
    for (const k of kinds) {
      const d = k === 'bedtime' ? addDays(raw.local_date, -1) : raw.local_date;
      if (autoSourceRemains(d, k)) autoComplete(d, k);
    }
  }
  return true;
}
