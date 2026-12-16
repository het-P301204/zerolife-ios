/**
 * Export (XLSX / CSV / JSON), complete personal backup and validated restore.
 * Only ZeroLife data is ever included. Downloads happen on-device; nothing is uploaded.
 */
import { store } from '../data/store';
import { TABLES, type TableName } from '../data/tables';
import { COLUMNS } from '../data/columns';
import { buildXlsx, type Column, type SheetSpec } from './xlsx';
import { PAYMENT_METHODS } from '../data/defaults';
import { daySummaries, indexEntries } from '../domain/routine';
import { sleepDuration, kindIds, netMinor } from '../domain/metrics';
import { tz } from '../data/actions';
import { todayISO } from './date';

export type ModuleKey = 'routine' | 'weight' | 'gym' | 'reading' | 'expenses' | 'learning' | 'growth' | 'habits' | 'goals' | 'tasks' | 'sleep' | 'water' | 'focus' | 'journal' | 'calendar';

export const MODULE_LABELS: Record<ModuleKey, string> = {
  routine: 'Daily routine',
  weight: 'Weight & body',
  gym: 'Gym',
  reading: 'Reading',
  expenses: 'Expenses',
  learning: 'Cybersecurity learning',
  growth: 'Self-improvement',
  habits: 'Habits',
  goals: 'Goals',
  tasks: 'Tasks',
  sleep: 'Sleep',
  water: 'Hydration',
  focus: 'Focus',
  journal: 'Journal',
  calendar: 'Calendar events',
};

interface Range {
  from?: string;
  to?: string;
}
const inR = (d: string | null | undefined, r: Range) => !d || ((!r.from || d >= r.from) && (!r.to || d <= r.to));
const C = (header: string, type: Column['type'], width?: number): Column => ({ header, type, width });
/** Tables with no single date are exported whole; with a range, the sheet name says so (D-16). */
const allTime = (name: string, r: Range) => (r.from || r.to ? `${name} (all time)` : name);

export function moduleSheets(mod: ModuleKey, r: Range = {}): SheetSpec[] {
  const all = <T extends TableName>(t: T) => store.all(t);
  switch (mod) {
    case 'routine': {
      const versions = all('routine_versions');
      const nameOf = new Map<string, string>();
      for (const v of versions) for (const a of v.activities) nameOf.set(a.id, a.name);
      const entries = all('routine_entries').filter((e) => inR(e.local_date, r));
      const dates = entries.map((e) => e.local_date).sort();
      // D-16: a bounded range covers every day in it (scheduled days with no entries count as 0 %, as in Insights).
      const from = r.from ?? dates[0];
      const to = r.to ?? dates[dates.length - 1];
      const sums = from && to && from <= to ? daySummaries(from, to, versions, all('vacations'), indexEntries(all('routine_entries'))) : [];
      return [
        { name: 'Daily summary', columns: [C('Date', 'date', 14), C('Eligible', 'int'), C('Completed', 'int'), C('Skipped', 'int'), C('Completion', 'percent'), C('Vacation', 'bool')], rows: sums.filter((s) => s.tracked).map((s) => [s.date, s.e, s.c, s.skipped, s.e ? s.c / s.e : null, s.vacation]) },
        {
          name: 'Activity records',
          columns: [C('Date', 'date', 14), C('Activity', 'text', 32), C('Status', 'text', 16), C('Reason', 'text'), C('Completed at', 'datetime', 20), C('Actual time', 'text'), C('Source', 'text'), C('Note', 'text', 40)],
          rows: entries.sort((a, b) => (a.local_date < b.local_date ? -1 : 1)).map((e) => [e.local_date, nameOf.get(e.activity_id) ?? e.activity_id, e.status.replace('_', ' '), e.reason, e.completed_at, e.actual_time, e.source, e.note]),
        },
      ];
    }
    case 'weight':
      return [
        { name: 'Weight', columns: [C('Date', 'date', 14), C('Weight (kg)', 'number'), C('Note', 'text', 40)], rows: all('weight_logs').filter((x) => inR(x.local_date, r)).sort((a, b) => (a.local_date < b.local_date ? -1 : 1)).map((x) => [x.local_date, Number(x.weight_kg), x.note]) },
        { name: 'Body measurements', columns: [C('Date', 'date', 14), C('Waist cm', 'number'), C('Chest cm', 'number'), C('Hips cm', 'number'), C('Arm cm', 'number'), C('Thigh cm', 'number'), C('Neck cm', 'number'), C('Body fat %', 'number'), C('Has photo', 'bool')], rows: all('body_measurements').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, x.waist_cm, x.chest_cm, x.hips_cm, x.arm_cm, x.thigh_cm, x.neck_cm, x.body_fat_pct, Boolean(x.photo_attachment_id)]) },
      ];
    case 'gym': {
      const w = all('workouts').filter((x) => inR(x.local_date, r));
      // D-16: one row per day, from the routine entry and/or a workout (the app's gym count is the union).
      const ids = kindIds(all('routine_versions'), 'gym');
      const byDay = new Map<string, { status: string; reason: string | null; workout: boolean }>();
      for (const e of all('routine_entries')) {
        if (!ids.has(e.activity_id) || !inR(e.local_date, r) || e.status === 'pending') continue;
        const prev = byDay.get(e.local_date);
        if (!prev || e.status === 'completed') byDay.set(e.local_date, { status: e.status === 'completed' ? 'went' : e.status.replace('_', ' '), reason: e.reason, workout: false });
      }
      for (const x of w) {
        const prev = byDay.get(x.local_date);
        byDay.set(x.local_date, { status: 'went', reason: null, workout: true, ...(prev?.status === 'went' ? { reason: prev.reason } : {}) });
      }
      return [
        { name: 'Attendance', columns: [C('Date', 'date', 14), C('Status', 'text', 16), C('Reason', 'text'), C('Workout logged', 'bool')], rows: [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, v]) => [d, v.status, v.reason, v.workout]) },
        { name: 'Workouts', columns: [C('Date', 'date', 14), C('Type', 'text'), C('Duration (min)', 'int'), C('Exercises', 'int'), C('Notes', 'text', 40)], rows: w.map((x) => [x.local_date, x.type, x.duration_min, x.exercises.length, x.notes]) },
        { name: 'Sets', columns: [C('Date', 'date', 14), C('Exercise', 'text', 28), C('Set', 'int'), C('Reps', 'int'), C('Weight (kg)', 'number')], rows: w.flatMap((x) => x.exercises.flatMap((ex) => ex.sets.map((s, i) => [x.local_date, ex.name, i + 1, s.reps, s.kg]))) },
      ];
    }
    case 'reading': {
      const books = all('books');
      const title = new Map(books.map((b) => [b.id, b.title]));
      return [
        { name: allTime('Books', r), columns: [C('Title', 'text', 34), C('Author', 'text', 22), C('Genre', 'text'), C('Status', 'text'), C('Current page', 'int'), C('Total pages', 'int'), C('Started', 'date', 14), C('Finished', 'date', 14), C('Rating', 'int'), C('Notes', 'text', 40)], rows: books.map((b) => [b.title, b.author, b.genre, b.status, b.current_page, b.total_pages, b.start_date, b.finish_date, b.rating, b.notes]) },
        { name: 'Reading sessions', columns: [C('Date', 'date', 14), C('Book', 'text', 34), C('From page', 'int'), C('To page', 'int'), C('Pages', 'int'), C('Minutes', 'int')], rows: all('reading_sessions').filter((x) => inR(x.local_date, r)).sort((a, b) => (a.local_date < b.local_date ? -1 : 1)).map((x) => [x.local_date, title.get(x.book_id) ?? '', x.start_page, x.end_page, x.pages, x.duration_min]) },
      ];
    }
    case 'expenses': {
      const cats = new Map(all('expense_categories').map((c) => [c.id, c.name]));
      const pm = new Map(PAYMENT_METHODS.map((p) => [p.id, p.label]));
      return [
        { name: 'Expenses', columns: [C('Date', 'date', 14), C('Amount (₹, refunds negative)', 'inr', 18), C('Category', 'text', 16), C('Merchant', 'text', 24), C('Payment method', 'text', 16), C('Notes', 'text', 40), C('Recurring', 'bool'), C('Refund', 'bool')], rows: all('expenses').filter((x) => inR(x.local_date, r)).sort((a, b) => (a.local_date < b.local_date ? -1 : 1)).map((x) => [x.local_date, netMinor(x) / 100, cats.get(x.category_id) ?? x.category_id, x.merchant, pm.get(x.payment_method), x.notes, Boolean(x.recurring_id), Boolean(x.is_refund)]) },
        { name: allTime('Recurring', r), columns: [C('Name', 'text', 24), C('Amount (₹)', 'inr', 16), C('Cadence', 'text'), C('Next date', 'date', 14), C('Subscription', 'bool'), C('Active', 'bool')], rows: all('recurring_expenses').map((x) => [x.name, x.amount_minor / 100, x.cadence, x.next_date, x.is_subscription, x.active]) },
      ];
    }
    case 'learning':
      return [{ name: 'Cybersecurity', columns: [C('Date', 'date', 14), C('Topic', 'text', 34), C('Category', 'text', 20), C('Minutes', 'int'), C('Status', 'text'), C('Resources', 'text', 30), C('Takeaways', 'text', 40), C('Practical', 'text', 30), C('Notes', 'text', 40)], rows: all('learning_logs').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, x.topic, x.category, x.duration_min, x.status, x.resources, x.takeaways, x.practical, x.notes]) }];
    case 'growth':
      return [{ name: 'Self-improvement', columns: [C('Date', 'date', 14), C('Skill', 'text', 22), C('Activity', 'text', 34), C('Minutes', 'int'), C('Rating', 'int'), C('Learned', 'text', 40), C('Reflection', 'text', 40)], rows: all('growth_logs').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, x.category, x.activity, x.duration_min, x.rating, x.learned, x.reflection]) }];
    case 'habits': {
      const names = new Map(all('habits').map((h) => [h.id, h.name]));
      return [{ name: 'Habit log', columns: [C('Date', 'date', 14), C('Habit', 'text', 24), C('Status', 'text'), C('Value', 'number'), C('Note', 'text', 30)], rows: all('habit_logs').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, names.get(x.habit_id) ?? x.habit_id, x.status, x.value, x.note]) }];
    }
    case 'goals':
      return [{ name: allTime('Goals', r), columns: [C('Title', 'text', 30), C('Horizon', 'text'), C('Type', 'text'), C('Start', 'number'), C('Current', 'number'), C('Target', 'number'), C('Unit', 'text'), C('Target date', 'date', 14), C('Milestones done', 'text'), C('Status', 'text')], rows: all('goals').map((g) => [g.title, g.horizon, g.type, g.start_value, g.current_value, g.target_value, g.unit, g.target_date, `${g.milestones.filter((m) => m.done).length}/${g.milestones.length}`, g.status]) }];
    case 'tasks':
      return [{ name: allTime('Tasks', r), columns: [C('Title', 'text', 34), C('Priority', 'int'), C('Due', 'date', 14), C('Recurrence', 'text'), C('Completed', 'datetime', 20), C('Subtasks', 'text'), C('Notes', 'text', 40)], rows: all('tasks').map((t) => [t.title, t.priority, t.due_date, t.recurrence, t.completed_at, `${t.subtasks.filter((s) => s.done).length}/${t.subtasks.length}`, t.notes]) }];
    case 'sleep':
      return [{ name: 'Sleep', columns: [C('Wake date', 'date', 14), C('Bedtime', 'datetime', 20), C('Wake time', 'datetime', 20), C('Duration (h)', 'number'), C('Quality', 'int'), C('Note', 'text', 30)], rows: all('sleep_logs').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, x.bedtime, x.wake_time, sleepDuration(x) !== null ? sleepDuration(x)! / 60 : null, x.quality, x.note]) }];
    case 'water':
      return [{ name: 'Water', columns: [C('Date', 'date', 14), C('Millilitres', 'int'), C('Logged at', 'datetime', 20)], rows: all('water_logs').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, x.ml, x.created_at]) }];
    case 'focus':
      return [{ name: 'Focus', columns: [C('Date', 'date', 14), C('Kind', 'text'), C('Label', 'text', 24), C('Planned (min)', 'int'), C('Actual (min)', 'int'), C('Completed', 'bool'), C('Started', 'datetime', 20)], rows: all('focus_sessions').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, x.kind, x.label, x.planned_min, x.actual_min, x.completed, x.started_at]) }];
    case 'journal':
      return [{ name: 'Journal', columns: [C('Date', 'date', 14), C('Title', 'text', 24), C('Mood', 'int'), C('Entry', 'text', 80), C('Gratitude', 'text', 40), C('Wins', 'text', 40), C('Tags', 'text')], rows: all('journal_entries').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, x.title, x.mood, x.body, x.gratitude.join(' | '), x.achievements.join(' | '), x.tags.join(', ')]) }];
    case 'calendar':
      return [{ name: 'Events', columns: [C('Date', 'date', 14), C('Title', 'text', 30), C('Start', 'text'), C('End', 'text'), C('Notes', 'text', 40)], rows: all('events').filter((x) => inR(x.local_date, r)).map((x) => [x.local_date, x.title, x.start_time, x.end_time, x.notes]) }];
  }
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const stamp = () => todayISO(tz()); // local date, not UTC (D-04)

export function csvOf(s: SheetSpec): string {
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let str = String(v);
    // Formula-injection guard for text only: numbers stay numeric, so −5 exports as -5 (D-14).
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(str)) str = `'${str}`;
    return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  return [s.columns.map((c) => cell(c.header)).join(','), ...s.rows.map((r) => r.map(cell).join(','))].join('\r\n');
}

export async function exportModule(mod: ModuleKey, format: 'xlsx' | 'csv' | 'json', range: Range = {}) {
  const sheets = moduleSheets(mod, range);
  const base = `zerolife-${mod}-${stamp()}`;
  if (format === 'xlsx') download(await buildXlsx(sheets, tz()), `${base}.xlsx`);
  else if (format === 'csv') download(new Blob(['﻿' + sheets.map((s) => (sheets.length > 1 ? `# ${s.name}\r\n` : '') + csvOf(s)).join('\r\n\r\n')], { type: 'text/csv;charset=utf-8' }), `${base}.csv`);
  else download(new Blob([JSON.stringify(Object.fromEntries(sheets.map((s) => [s.name, s.rows.map((r) => Object.fromEntries(s.columns.map((c, i) => [c.header, r[i] ?? null])))])), null, 2)], { type: 'application/json' }), `${base}.json`);
}

/** Monthly / yearly / custom report: every module in one workbook, restricted to the range. */
export async function exportReport(range: Required<Range>, label: string) {
  const mods = Object.keys(MODULE_LABELS) as ModuleKey[];
  const sheets = mods.flatMap((m) => moduleSheets(m, range).map((s) => ({ ...s, name: mods.length > 1 && s.name.length < 20 ? s.name : s.name })));
  download(await buildXlsx(sheets, tz()), `zerolife-report-${label}.xlsx`);
}

/* ─── Backup & restore ─── */
export interface Backup {
  app: 'ZeroLife';
  schema: 1;
  exported_at: string;
  tables: Partial<Record<TableName, Record<string, unknown>[]>>;
}

export function makeBackup(): Backup {
  const tables: Backup['tables'] = {};
  for (const t of TABLES) {
    tables[t] = store.allRaw(t).map((r) => {
       
      const { user_id: _u, ...rest } = r as Record<string, unknown>;
      return rest;
    });
  }
  return { app: 'ZeroLife', schema: 1, exported_at: new Date().toISOString(), tables };
}

export function downloadBackup() {
  download(new Blob([JSON.stringify(makeBackup())], { type: 'application/json' }), `zerolife-backup-${stamp()}.json`);
}

export interface RestoreReport {
  ok: boolean;
  error?: string;
  counts: Record<string, number>;
  skipped: number;
}

/** Validate a backup without applying it. */
export function validateBackup(data: unknown): RestoreReport {
  const counts: Record<string, number> = {};
  let skipped = 0;
  if (!data || typeof data !== 'object') return { ok: false, error: 'Not a JSON object', counts, skipped };
  const b = data as Partial<Backup>;
  if (b.app !== 'ZeroLife' || b.schema !== 1 || !b.tables || typeof b.tables !== 'object') return { ok: false, error: 'This file is not a ZeroLife backup (schema 1).', counts, skipped };
  for (const [t, rows] of Object.entries(b.tables)) {
    if (!(TABLES as string[]).includes(t)) {
      skipped += Array.isArray(rows) ? rows.length : 0;
      continue;
    }
    if (!Array.isArray(rows)) return { ok: false, error: `Table ${t} is malformed`, counts, skipped };
    let n = 0;
    for (const r of rows) {
      if (r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string' && (r as { id: string }).id.length <= 120) n++;
      else skipped++;
    }
    counts[t] = n;
  }
  return { ok: true, counts, skipped };
}

/** Apply a validated backup. Restored rows are stamped now so they become the latest version everywhere. */
export async function restoreBackup(data: Backup): Promise<RestoreReport> {
  const rep = validateBackup(data);
  if (!rep.ok) return rep;
  for (const [t, rows] of Object.entries(data.tables)) {
    if (!(TABLES as string[]).includes(t)) continue;
    for (const r of rows as Record<string, unknown>[]) {
      if (typeof r?.id !== 'string' || r.id.length > 120) continue;
      // Keep only columns the server knows: a field from another app version must not block sync.
      const rest: Record<string, unknown> = {};
      for (const c of COLUMNS[t as TableName]) if (c !== 'user_id' && c !== 'updated_at' && c in r) rest[c] = r[c];
      store.put(t as TableName, rest as never);
    }
  }
  await store.flushWrites();
  return rep;
}
