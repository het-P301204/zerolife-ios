#!/usr/bin/env node
/**
 * ZeroLife storage simulation (docs/V2_CONTRACTS.md Part H / docs/STORAGE.md).
 *
 * Applies the real migrations to an in-process Postgres (PGlite, WASM), generates
 * realistic single-user data for 1, 3, 5 and 10 years, and measures
 * pg_total_relation_size per table (heap + TOAST + indexes) and the database total.
 * Also times the widget / Shortcuts RPCs on the loaded data (730-day snapshot
 * window) and measures the JSON sizes used for the egress estimate.
 *
 *   node supabase/tests/storage-sim.mjs                 (all horizons)
 *   node supabase/tests/storage-sim.mjs --years 1,10    (selected horizons)
 *   node supabase/tests/storage-sim.mjs --json out.json (also write the raw numbers)
 *
 * Deterministic (seeded PRNG, fixed "today" 2026-12-16). Never contacts a network or
 * any Supabase project. These are PGlite measurements: hosted Postgres adds its own
 * baseline (auth / storage / realtime schemas, WAL, per-row overhead differences).
 */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');
const STANDINS = path.join(HERE, 'supabase-standins.sql');
const USER = '5a000000-0000-4000-8000-0000000000a1';
const TODAY = '2026-12-16';

const args = process.argv.slice(2);
const argVal = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const HORIZONS = (argVal('--years') ?? '1,3,5,10').split(',').map(Number).filter((n) => n > 0);
const JSON_OUT = argVal('--json');

/* ───────────── deterministic helpers ───────────── */
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rnd = mulberry32(42);
const chance = (p) => rnd() < p;
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
/** Poisson-distributed count (Knuth) with mean `l`. */
function poisson(l) {
  const L = Math.exp(-l);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rnd();
  } while (p > L);
  return k - 1;
}
const WORDS = ('focus calm steady practice learn build habit morning evening session progress review notes idea plan small win ' +
  'reading chapter network security packet firewall exploit lab speaking clarity energy walk gym strength rest gratitude family ' +
  'budget market groceries coffee travel book insight discipline patience kindness breathe reflect journal sleep early water').split(' ');
const text = (approxChars) => {
  let s = '';
  while (s.length < approxChars) s += (s ? ' ' : '') + pick(WORDS);
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const at = (d, hh, mm = 0) => `${d}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`;
let seq = 0;
/** Same shape as src/lib/util.ts uid(): prefix + base36 time + 12 random base36 chars. */
const uid = (prefix) => prefix + (1765000000000 + seq++ * 997).toString(36) + Math.floor(rnd() * 36 ** 8).toString(36).padStart(8, '0') + Math.floor(rnd() * 36 ** 4).toString(36).padStart(4, '0');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const ACTS = [
  ['sleep8', 'sleep', 'morning'], ['walk', 'walk', 'morning'], ['read', 'read', 'morning'], ['growth', 'growth', 'morning'],
  ['cyber', 'cyber', 'morning'], ['gym', 'gym', 'evening'], ['explore', 'explore', 'evening'], ['bedtime', 'bedtime', 'evening'],
].map(([id, kind, block]) => ({ id, name: text(28), short: text(8), sub: text(12), icon: kind, block, days: [0, 1, 2, 3, 4, 5, 6], kind }));
const CATS = ['cat_food', 'cat_groceries', 'cat_fuel', 'cat_transport', 'cat_shopping', 'cat_gym', 'cat_education', 'cat_books',
  'cat_entertainment', 'cat_subscriptions', 'cat_bills', 'cat_health', 'cat_travel', 'cat_other'];
const PMS = ['upi', 'upi', 'upi', 'cash', 'debit', 'credit', 'bank'];
const TAGS = ['missed_gym', 'short_sleep', 'all_done', 'long_streak', 'normal', 'over_budget', 'rest_day', 'missed_reading'];

/* ───────────── data generation (one user, `years` years ending TODAY) ───────────── */
function generate(years) {
  rnd = mulberry32(42 + years);
  seq = 0;
  const days = years * 365;
  const first = addDays(TODAY, -(days - 1));
  const T = {};
  const push = (t, row) => (T[t] ??= []).push(row);
  const ts = (d) => at(d, int(6, 22), int(0, 59));

  push('settings', {
    id: 'main', client_updated_at: at(TODAY, 8),
    data: {
      displayName: 'User', timezone: 'Asia/Kolkata', currency: 'INR', onboarded: true, streakThreshold: 0.75,
      office: { start: '10:30', end: '18:30', enabled: true }, weightGoal: { mode: 'loss', startKg: 86, targetKg: 76 },
      gym: { weeklyTarget: 5, monthlyTarget: 22 }, reading: { dailyPages: 10, yearlyBooks: 12, primaryBookId: null },
      expenses: { monthlyBudgetMinor: 2500000 }, water: { dailyMl: 3000 }, sleep: { targetHours: 8, bedtimeBy: '23:30' },
      learning: { topics: Array.from({ length: 12 }, (_, i) => ({ id: `t_cyber_${i}`, name: text(18), module: 'cyber', archived: false, sort: i })) },
      quotes: { mode: 'mixed', categories: ['discipline', 'gratitude'], hidden: Array.from({ length: 20 }, (_, i) => `q:${i}`), favorites: Array.from({ length: 40 }, (_, i) => `q:${100 + i}`), custom: Array.from({ length: 15 }, (_, i) => ({ id: `c${i}`, t: text(90), c: 'custom' })), engine: { contextual: true, mix: { context: 50, pattern: 20, gita: 20, random: 10 }, minRotateMin: 45, maxRotateMin: 120 } },
      widget: { hideWeight: false, hideExpenses: false, hideReadingTitle: false },
      reminders: { enabled: true, quietStart: '23:30', quietEnd: '06:30', officeQuiet: true, maxPerDay: 4, items: { gym: { on: true, time: '19:00' }, bedtime: { on: true, time: '22:45' }, morning: { on: true, time: '07:00' } } },
    },
  });
  for (let v = 0; v < Math.max(1, years * 2); v++) {
    const eff = addDays(first, Math.floor((v * days) / Math.max(1, years * 2)));
    push('routine_versions', { id: `rv:${eff}`, effective_from: eff, activities: ACTS, client_updated_at: at(eff, 9) });
  }
  CATS.forEach((id, i) => push('expense_categories', { id, name: text(10), icon: 'dot', color: '#AB93C4', sort: i, client_updated_at: at(first, 9) }));
  for (let i = 0; i < 6; i++) push('recurring_expenses', { id: uid('rx_'), name: text(14), amount_minor: int(10000, 300000), category_id: pick(CATS), payment_method: pick(PMS), cadence: 'monthly', next_date: addDays(TODAY, int(1, 28)), anchor_day: int(1, 28), is_subscription: chance(0.5), client_updated_at: at(first, 9) });
  for (let i = 0; i < 5; i++) push('habits', { id: `h${i}`, name: text(16), icon: 'dot', color: '#C5EC95', sort: i, client_updated_at: at(first, 9) });

  let bookIdx = 0;
  let bookId = null;
  let bookPage = 0;
  let gitaRead = 0;
  for (let i = 0; i < days; i++) {
    const d = addDays(first, i);
    const wd = dow(d);
    // Routine: 8 entries a day.
    for (const a of ACTS) {
      const r = rnd();
      const status = r < 0.72 ? 'completed' : r < 0.82 ? 'skipped' : r < 0.85 ? 'not_applicable' : 'pending';
      const src = chance(0.1) ? 'widget' : chance(0.05) ? 'auto' : 'app';
      push('routine_entries', {
        id: `re:${d}:${a.id}`, local_date: d, activity_id: a.id, status, reason: status === 'not_applicable' ? pick(['rest', 'sick', 'other']) : null,
        note: chance(0.02) ? text(40) : null, completed_at: status === 'completed' ? ts(d) : null, actual_time: chance(0.2) ? '07:10' : null,
        source: src, op_id: src === 'widget' ? `op_${uid('')}` : uid('op_'), client_updated_at: ts(d),
      });
    }
    if (chance(0.9)) push('weight_logs', { id: uid('wl_'), local_date: d, weight_kg: Math.round((86 - (10 * i) / days + (rnd() - 0.5)) * 100) / 100, note: chance(0.05) ? text(30) : null, client_updated_at: ts(d) });
    for (let k = poisson(3); k > 0; k--) {
      push('expenses', {
        id: uid('ex_'), local_date: d, amount_minor: int(2000, 250000), currency: 'INR', category_id: pick(CATS), merchant: chance(0.6) ? text(12) : null,
        payment_method: pick(PMS), notes: chance(0.1) ? text(30) : null, recurring_id: chance(0.03) ? 'rx_1' : null, is_refund: chance(0.02), client_updated_at: ts(d),
      });
    }
    if (!bookId || bookPage > 300) {
      bookId = `bk_${bookIdx++}`;
      bookPage = 0;
      push('books', {
        id: bookId, title: text(22), author: text(14), genre: text(8), total_pages: int(200, 450), current_page: 0, status: 'completed', start_date: d,
        notes: text(200), cover_url: 'https://covers.example/' + bookId + '.jpg', passages: Array.from({ length: 3 }, (_, j) => ({ id: `p${j}`, text: text(150), page: int(1, 300) })), client_updated_at: ts(d),
      });
    }
    if (chance(0.85)) {
      const pages = int(5, 40);
      push('reading_sessions', { id: uid('rs_'), book_id: bookId, local_date: d, start_page: bookPage, end_page: bookPage + pages, pages, duration_min: int(10, 60), note: chance(0.05) ? text(40) : null, client_updated_at: ts(d) });
      bookPage += pages;
    }
    if (chance(0.75)) push('learning_logs', { id: uid('ll_'), local_date: d, topic: text(30), category: `t_cyber_${int(0, 11)}`, duration_min: int(15, 90), resources: chance(0.5) ? text(50) : null, notes: chance(0.6) ? text(120) : null, takeaways: chance(0.5) ? text(100) : null, practical: chance(0.2) ? text(60) : null, status: 'completed', client_updated_at: ts(d) });
    if (chance(0.65)) push('growth_logs', { id: uid('gl_'), local_date: d, category: `t_growth_${int(0, 7)}`, activity: text(25), duration_min: int(10, 60), notes: chance(0.5) ? text(100) : null, learned: chance(0.4) ? text(80) : null, reflection: chance(0.3) ? text(80) : null, rating: int(1, 5), client_updated_at: ts(d) });
    for (let k = int(4, 8); k > 0; k--) push('water_logs', { id: uid('wa_'), local_date: d, ml: pick([250, 300, 500]), client_updated_at: ts(d) });
    if (chance(0.3)) push('journal_entries', { id: uid('jn_'), local_date: d, title: chance(0.5) ? text(20) : null, body: text(700), mood: int(1, 5), gratitude: [text(40), text(40), text(40)], achievements: chance(0.5) ? [text(40)] : [], tags: [pick(WORDS), pick(WORDS)], client_updated_at: ts(d) });
    // Extras for a heavy-use profile (not in the minimum brief, included so the estimate errs high).
    if (chance(0.95)) push('sleep_logs', { id: `sl:${d}`, local_date: d, bedtime: at(addDays(d, -1), 23, int(0, 59)), wake_time: at(d, 6, int(0, 59)), duration_min: int(360, 510), quality: int(2, 5), client_updated_at: ts(d) });
    if (wd !== 0 && chance(0.8)) push('workouts', { id: uid('wo_'), local_date: d, type: pick(['push', 'pull', 'legs', 'cardio']), title: text(14), duration_min: int(40, 90), exercises: Array.from({ length: 5 }, () => ({ name: text(14), sets: Array.from({ length: 4 }, () => ({ reps: int(6, 12), kg: int(10, 80) })) })), notes: chance(0.2) ? text(40) : null, client_updated_at: ts(d) });
    for (let h = 0; h < 3; h++) if (chance(0.8)) push('habit_logs', { id: `hl:h${h}:${d}`, habit_id: `h${h}`, local_date: d, status: 'done', client_updated_at: ts(d) });
    if (wd >= 1 && wd <= 5) for (let k = int(0, 3); k > 0; k--) push('focus_sessions', { id: uid('fs_'), local_date: d, kind: 'pomodoro', label: chance(0.5) ? text(16) : null, started_at: ts(d), ended_at: ts(d), planned_min: 25, actual_min: 25, completed: true, client_updated_at: ts(d) });
    for (let k = int(0, 3); k > 0; k--) push('tasks', { id: uid('tk_'), title: text(30), notes: chance(0.2) ? text(60) : null, priority: int(1, 4), due_date: d, completed_at: chance(0.8) ? ts(d) : null, client_updated_at: ts(d) });
    if (chance(0.4)) push('events', { id: uid('ev_'), title: text(20), local_date: d, start_time: '18:00', notes: chance(0.3) ? text(40) : null, client_updated_at: ts(d) });
    if (wd === 0) push('body_measurements', { id: uid('bm_'), local_date: d, waist_cm: 88, chest_cm: 100, hips_cm: 98, arm_cm: 34, thigh_cm: 56, neck_cm: 38, body_fat_pct: 18, note: chance(0.2) ? text(30) : null, client_updated_at: ts(d) });
    if (gitaRead < 700 && chance(0.6)) {
      gitaRead++;
      const ch = Math.floor((gitaRead - 1) / 39) + 1; // 18 x 39 slots cover the 700 verses
      const v = ((gitaRead - 1) % 39) + 1;
      push('gita_progress', { id: `gv:${ch}.${v}`, ch, v, read_at: ts(d), favorite: chance(0.1), reflection: chance(0.1) ? text(80) : null, client_updated_at: ts(d) });
    }
  }
  for (let y = 0; y < years; y++) {
    for (let k = 0; k < 10; k++) push('goals', { id: uid('go_'), title: text(24), horizon: pick(['short', 'long']), type: 'numeric', start_value: 0, target_value: 100, current_value: int(0, 100), unit: 'pts', milestones: [{ id: 'm1', title: text(20), done: chance(0.5) }], status: pick(['active', 'achieved']), notes: chance(0.3) ? text(60) : null, client_updated_at: at(addDays(first, y * 365), 9) });
    for (let k = 0; k < 2; k++) push('vacations', { id: uid('vc_'), start_date: addDays(first, y * 365 + 100 + k * 120), end_date: addDays(first, y * 365 + 104 + k * 120), note: text(20), client_updated_at: at(first, 9) });
    for (let k = 0; k < 2; k++) push('certifications', { id: uid('ce_'), name: text(24), issuer: text(12), status: 'planned', client_updated_at: at(first, 9) });
    for (let k = 0; k < 20; k++) push('learning_resources', { id: uid('lr_'), title: text(30), url: 'https://example.org/' + uid(''), category: 'cyber', status: 'todo', client_updated_at: at(first, 9) });
  }
  for (let k = 0; k < Math.min(60, 20 + years * 8); k++) push('achievements', { id: `ach:a${k}`, key: `a${k}`, unlocked_at: at(addDays(first, k * 5), 9), client_updated_at: at(first, 9) });
  // Quote history: bounded rings, 200 app + 200 widget slots (V2 §B), full from the first year on.
  for (const src of ['app', 'widget']) for (let s = 0; s < 200; s++) push('quote_history', { id: `qh:${src}:${s}`, quote_id: `q:${int(1, 3000)}`, shown_at: at(addDays(TODAY, -Math.floor(s / 12)), 9), source: src, tags: [pick(TAGS), pick(TAGS)], client_updated_at: at(TODAY, 9) });
  return T;
}

/** One typical day of changes (new rows + today's routine edits), used for the incremental-pull size. */
function typicalDay() {
  rnd = mulberry32(7);
  const d = TODAY;
  const ts = () => at(d, int(6, 22), int(0, 59));
  const T = {
    routine_entries: ACTS.map((a) => ({ id: `re:${d}:${a.id}`, local_date: d, activity_id: a.id, status: 'completed', completed_at: ts(), source: 'app', op_id: uid('op_'), client_updated_at: at(d, 23, 59) })),
    weight_logs: [{ id: uid('wl_'), local_date: d, weight_kg: 78.4, client_updated_at: ts() }],
    expenses: [0, 1, 2].map(() => ({ id: uid('ex_'), local_date: d, amount_minor: int(2000, 90000), currency: 'INR', category_id: pick(CATS), merchant: text(12), payment_method: 'upi', client_updated_at: ts() })),
    reading_sessions: [{ id: uid('rs_'), book_id: 'bk_0', local_date: d, start_page: 10, end_page: 30, pages: 20, duration_min: 30, client_updated_at: ts() }],
    learning_logs: [{ id: uid('ll_'), local_date: d, topic: text(30), category: 't_cyber_1', duration_min: 45, notes: text(120), status: 'completed', client_updated_at: ts() }],
    growth_logs: [{ id: uid('gl_'), local_date: d, category: 't_growth_1', activity: text(25), duration_min: 20, client_updated_at: ts() }],
    water_logs: [0, 1, 2, 3, 4, 5].map(() => ({ id: uid('wa_'), local_date: d, ml: 300, client_updated_at: ts() })),
    journal_entries: [{ id: uid('jn_'), local_date: d, body: text(700), mood: 4, gratitude: [text(40)], client_updated_at: ts() }],
    habit_logs: [0, 1, 2].map((h) => ({ id: `hl:h${h}:${d}x`, habit_id: `h${h}`, local_date: d, status: 'done', client_updated_at: ts() })),
    tasks: [0, 1].map(() => ({ id: uid('tk_'), title: text(30), priority: 2, due_date: d, client_updated_at: ts() })),
    quote_history: [0, 1].map((k) => ({ id: `qh:app:${k}`, quote_id: `q:${int(1, 3000)}`, shown_at: ts(), source: 'app', tags: ['normal'], client_updated_at: at(d, 23, 59) })),
  };
  return T;
}

/* ───────────── database ───────────── */
let db;
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const val = async (sql, params = []) => Object.values((await q(sql, params))[0] ?? {})[0];

async function freshDb() {
  db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(readFileSync(STANDINS, 'utf8'));
  for (const f of readdirSync(MIGRATIONS_DIR).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  await db.query(`insert into auth.users (id, email) values ($1, 'sim@example.test')`, [USER]);
}

async function load(T) {
  const colsOf = async (t) => (await q(`select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`, [`zerolife_${t}`])).map((r) => r.column_name);
  let total = 0;
  for (const [t, rows] of Object.entries(T)) {
    const valid = new Set(await colsOf(t));
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => valid.has(k));
    const cols = ['user_id', ...keys];
    for (let i = 0; i < rows.length; i += 2000) {
      const chunk = rows.slice(i, i + 2000).map((r) => ({ user_id: USER, ...r }));
      await db.query(
        `insert into public.zerolife_${t} (${cols.join(', ')}) select ${cols.join(', ')} from jsonb_populate_recordset(null::public.zerolife_${t}, $1::jsonb)
         on conflict (user_id, id) do update set ${keys.filter((k) => k !== 'id').map((k) => `${k} = excluded.${k}`).join(', ')}`,
        [JSON.stringify(chunk)],
      );
    }
    total += rows.length;
  }
  return total;
}

/** Server-only rows in their steady state: widget ops pruned at 90 days, Shortcuts ops at 90, reminder log at 30. */
async function loadServerOnly() {
  const wTok = 'zlw_' + 'a'.repeat(64);
  const sTok = 'zlw_' + 'b'.repeat(64);
  const wDev = await val(`insert into public.zerolife_widget_devices (user_id, name, token_hash, expires_at, kind) values ($1, 'iPhone', $2, now() + interval '90 days', 'widget') returning id`, [USER, sha256(wTok)]);
  const sDev = await val(`insert into public.zerolife_widget_devices (user_id, name, token_hash, expires_at, kind) values ($1, 'Shortcuts', $2, now() + interval '90 days', 'shortcuts') returning id`, [USER, sha256(sTok)]);
  await db.query(
    `insert into public.zerolife_widget_ops (user_id, device_id, op_id, kind, local_date, activity_id, prev_status, new_status, result, created_at)
     select $1, $2, 'op_' || g, 'set_status', current_date - (g / 4), 'walk', 'pending', 'completed',
            jsonb_build_object('ok', true, 'activity_id', 'walk', 'status', 'completed', 'prev_status', 'pending', 'day', jsonb_build_object('e', 8, 'c', 5)),
            now() - make_interval(hours => g * 6)
       from generate_series(1, 360) g`,
    [USER, wDev],
  );
  await db.query(
    `insert into public.zerolife_widget_shortcut_ops (user_id, device_id, op_id, action, local_date, result, created_at)
     select $1, $2, 'sc_' || g, 'water', current_date - (g / 2), jsonb_build_object('ok', true, 'action', 'water', 'id', 'sc_' || md5(g::text), 'summary', 'Water logged.', 'local_date', current_date), now() - make_interval(hours => g * 12)
       from generate_series(1, 180) g`,
    [USER, sDev],
  );
  await db.query(`insert into public.zerolife_widget_reminder_log (user_id, local_date, key) select $1, current_date - g, k from generate_series(0, 29) g, unnest(array['gym', 'bedtime', 'morning']) k`, [USER]);
  await db.query(`insert into public.zerolife_widget_counters (user_id, name, value) values ($1, 'quote_widget', 8760)`, [USER]);
  return { wTok, sTok };
}

async function measure() {
  await db.exec('vacuum analyze');
  const rows = await q(`
    select c.relname as table,
           (select count(*) from pg_catalog.pg_class x where false) as dummy,
           pg_table_size(c.oid)::bigint as heap,
           pg_indexes_size(c.oid)::bigint as idx,
           pg_total_relation_size(c.oid)::bigint as total,
           c.reltuples::bigint as est_rows
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'zerolife\\_%'
     order by total desc, c.relname`);
  for (const r of rows) r.rows = Number(await val(`select count(*) from public.${r.table}`));
  const dbTotal = Number(await val(`select pg_database_size(current_database())`));
  return { tables: rows.map(({ dummy, est_rows, ...r }) => ({ ...r, heap: Number(r.heap), idx: Number(r.idx), total: Number(r.total) })), dbTotal };
}

async function timeIt(sql, params, n = 15) {
  const ms = [];
  let last;
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    last = await val(sql, params);
    ms.push(performance.now() - t0);
  }
  ms.sort((a, b) => a - b);
  const bytes = Buffer.byteLength(typeof last === 'string' ? last : JSON.stringify(last));
  return { median_ms: +ms[Math.floor(n / 2)].toFixed(1), p90_ms: +ms[Math.floor(n * 0.9)].toFixed(1), bytes };
}

/** D-18: cost of the routine history window alone (400 vs 730 days). */
async function windowTimings() {
  const w = async (n) => (await timeIt(`select count(*) from zerolife_private.day_summaries($1, $2::date - $3::integer, $2::date)`, [USER, TODAY, n], 10)).median_ms;
  return { days400_ms: await w(400), days730_ms: await w(730) };
}

async function timings(tok) {
  await db.exec(`set role anon`);
  try {
    return {
      snapshot_v1: await timeIt(`select public.zerolife_widget_snapshot($1)::text`, [tok.wTok]),
      snapshot_v2: await timeIt(`select public.zerolife_widget_snapshot_v2($1)::text`, [tok.wTok]),
      overview: await timeIt(`select public.zerolife_shortcut_overview($1)::text`, [tok.sTok], 10),
      reminders: await timeIt(`select public.zerolife_shortcut_reminders($1)::text`, [tok.sTok], 10),
      shortcut_log: await timeIt(`select public.zerolife_shortcut_log($1, 'sim_' || floor(random() * 1e9)::text, 'water', '{"ml": 250}'::jsonb)::text`, [tok.sTok], 10),
    };
  } finally {
    await db.exec('reset role');
  }
}

async function pullSizes() {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USER]);
  await db.exec('set role authenticated');
  try {
    const t0 = performance.now();
    const full = await val(`select public.zerolife_pull('-infinity')::text`);
    const fullMs = performance.now() - t0;
    const empty = await val(`select public.zerolife_pull(now() + interval '1 day')::text`);
    await db.exec('reset role');
    const cursor = await val(`select now()::text`);
    await new Promise((r) => setTimeout(r, 20));
    const dayRows = await load(typicalDay());
    await db.exec('set role authenticated');
    const day = await val(`select public.zerolife_pull($1::timestamptz)::text`, [cursor]);
    return { full_bytes: Buffer.byteLength(full), full_ms: +fullMs.toFixed(0), empty_bytes: Buffer.byteLength(empty), day_rows: dayRows, day_bytes: Buffer.byteLength(day) };
  } finally {
    await db.exec('reset role');
  }
}

/* ───────────── report ───────────── */
const mb = (b) => (b / 1048576).toFixed(2);
const kb = (b) => (b / 1024).toFixed(1);

async function main() {
  const t0 = Date.now();
  const results = { generated_for: TODAY, engine: null, baseline: null, horizons: {} };
  await freshDb();
  results.engine = `${(await val('select version()')).split(' (')[0]} (PGlite)`;
  const base = await measure();
  results.baseline = { dbTotal: base.dbTotal, zerolifeTotal: base.tables.reduce((a, r) => a + r.total, 0) };
  await db.close();
  console.log(`ZeroLife storage simulation — ${results.engine}`);
  console.log(`Empty migrated database: ${mb(base.dbTotal)} MB total (catalogs), ZeroLife tables ${kb(results.baseline.zerolifeTotal)} KB\n`);

  for (const years of HORIZONS) {
    const s = Date.now();
    await freshDb();
    const data = generate(years);
    const inserted = await load(data);
    const tok = await loadServerOnly();
    const m = await measure();
    const zl = m.tables.reduce((a, r) => a + r.total, 0);
    const t = await timings(tok);
    t.history_window = await windowTimings();
    const pulls = await pullSizes();
    await db.close();
    results.horizons[years] = { inserted, zerolifeTotal: zl, dbTotal: m.dbTotal, tables: m.tables, timings: t, pull: pulls };
    console.log(`── ${years} year(s): ${inserted.toLocaleString('en-US')} synced rows; ZeroLife tables ${mb(zl)} MB; database ${mb(m.dbTotal)} MB (${((Date.now() - s) / 1000).toFixed(1)} s)`);
    for (const r of m.tables.slice(0, 8)) console.log(`     ${r.table.padEnd(34)} ${String(r.rows).padStart(7)} rows  ${mb(r.total).padStart(7)} MB  (heap ${mb(r.heap)}, idx ${mb(r.idx)})`);
    console.log(`     snapshot v2 ${t.snapshot_v2.median_ms} ms median / ${t.snapshot_v2.p90_ms} ms p90, ${kb(t.snapshot_v2.bytes)} KB; v1 ${t.snapshot_v1.median_ms} ms; overview ${t.overview.median_ms} ms; reminders ${t.reminders.median_ms} ms; shortcut_log ${t.shortcut_log.median_ms} ms`);
    console.log(`     history window: 400 days ${t.history_window.days400_ms} ms, 730 days ${t.history_window.days730_ms} ms`);
    console.log(`     pull: full ${mb(pulls.full_bytes)} MB in ${pulls.full_ms} ms; nothing changed ${kb(pulls.empty_bytes)} KB; one typical day (${pulls.day_rows} rows) ${kb(pulls.day_bytes)} KB\n`);
  }

  const ys = Object.keys(results.horizons).map(Number).sort((a, b) => a - b);
  if (ys.length > 1) {
    const lo = results.horizons[ys[0]];
    const hi = results.horizons[ys[ys.length - 1]];
    const perYear = (hi.zerolifeTotal - lo.zerolifeTotal) / (ys[ys.length - 1] - ys[0]);
    results.growth_per_year = perYear;
    console.log(`Growth: ~${mb(perYear)} MB of ZeroLife tables per year (${ys[0]} -> ${ys[ys.length - 1]} years)`);
    const growth = hi.tables
      .map((r) => ({ table: r.table, perYear: (r.total - (lo.tables.find((x) => x.table === r.table)?.total ?? 0)) / (ys[ys.length - 1] - ys[0]) }))
      .sort((a, b) => b.perYear - a.perYear)
      .slice(0, 6);
    console.log('Highest-growth tables: ' + growth.map((g) => `${g.table.replace('zerolife_', '')} ${mb(g.perYear)} MB/yr`).join(', '));
  }
  if (JSON_OUT) {
    writeFileSync(JSON_OUT, JSON.stringify(results, null, 2));
    console.log(`\nraw numbers written to ${JSON_OUT}`);
  }
  console.log(`\ndone in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

main().catch((e) => {
  console.error(`storage simulation failed: ${e.message}${e.detail ? ` (${String(e.detail).slice(0, 300)})` : ''}`);
  process.exit(1);
});
