#!/usr/bin/env node
/**
 * ZeroLife SQL test harness — runs the real migrations in an in-process
 * Postgres (PGlite, WASM) and checks schema, RLS, the envelope guard, pull,
 * storage policies and every widget RPC.
 *
 *   node supabase/tests/run-sql-tests.mjs        (from the project root)
 *
 * Exits non-zero on any failure. Never contacts a network or any Supabase project.
 *
 * Setup:
 *   1. supabase/tests/supabase-standins.sql — TEST-ONLY minimal stand-ins for what
 *      Supabase provides (roles anon/authenticated/service_role, auth.users,
 *      auth.uid() from request.jwt.claim.sub, extensions.pgcrypto, storage stub,
 *      Supabase's default privileges). Never applied to a real project.
 *   2. supabase/migrations/*.sql applied unchanged, in order — twice.
 *
 * Role switching mirrors PostgREST: `set role authenticated|anon` plus the
 * `request.jwt.claim.sub` setting.
 *
 * Dates: the widget logic uses the server clock in the user's time zone
 * (Asia/Kolkata in these tests). Expected dates are computed in SQL with the
 * same expression (`(now() at time zone tz)::date`). To avoid a midnight
 * rollover in the middle of a run, the harness waits until a local midnight
 * that is less than 3 minutes away has passed before starting (documented
 * "date-stability guard"). Tests share state and run in the order declared.
 */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');
const STANDINS = path.join(HERE, 'supabase-standins.sql');
const TABLES_TS = path.join(ROOT, 'src', 'data', 'tables.ts');
const REMINDER_CASES = path.join(ROOT, 'docs', 'fixtures', 'reminder-cases.json');
const TZ = 'Asia/Kolkata';

/* ───────────────────────── tiny runner & assertions ───────────────────────── */

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
class Skip extends Error {}
// eslint-disable-next-line no-unused-vars
const skip = (reason) => {
  throw new Skip(reason);
};

function assert(cond, msg) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
}
/** Canonical JSON (object keys sorted) — jsonb does not preserve key order. */
const canon = (v) =>
  Array.isArray(v)
    ? v.map(canon)
    : v && typeof v === 'object' && !(v instanceof Date)
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
      : v;
function eq(actual, expected, msg) {
  const a = JSON.stringify(canon(actual));
  const e = JSON.stringify(canon(expected));
  if (a !== e) throw new Error(`${msg}\n      expected: ${e}\n      actual:   ${a}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/* ───────────────────────── database helpers ───────────────────────── */

let db;
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];
const val = async (sql, params = []) => {
  const r = await one(sql, params);
  return r === undefined ? undefined : Object.values(r)[0];
};

/** who: null = migration owner (postgres), 'anon', or a user uuid (authenticated). */
async function setRole(who) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [who && who !== 'anon' ? who : '']);
  if (who === 'anon') await db.exec('set role anon');
  else if (who) await db.exec('set role authenticated');
}
async function as(who, fn) {
  await setRole(who);
  try {
    return await fn();
  } finally {
    await setRole(null);
  }
}
async function expectError(fn, pattern, msg) {
  try {
    await fn();
  } catch (e) {
    if (pattern && !pattern.test(e.message)) throw new Error(`${msg}: unexpected error "${e.message}"`);
    return e;
  }
  throw new Error(`${msg}: expected an error but the statement succeeded`);
}

/** PostgREST-style upsert (INSERT ... SELECT FROM jsonb_populate_record ... ON CONFLICT DO UPDATE). */
async function upsert(user, table, row) {
  const full = { user_id: user, ...row };
  const cols = Object.keys(full);
  const upd = cols.filter((c) => c !== 'user_id' && c !== 'id');
  const sql =
    `insert into public.zerolife_${table} (${cols.join(', ')}) ` +
    `select ${cols.join(', ')} from jsonb_populate_record(null::public.zerolife_${table}, $1::jsonb) ` +
    `on conflict (user_id, id) do update set ${upd.map((c) => `${c} = excluded.${c}`).join(', ')}`;
  return as(user, () => db.query(sql, [JSON.stringify(full)]));
}

async function applyMigrations() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    try {
      await db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
    } catch (e) {
      throw new Error(`migration ${f} failed: ${e.message}`);
    }
  }
  return files;
}

/* widget RPC wrappers (called as anon, like the Scriptable widget) */
const snapshot = (token, quote = null, who = 'anon') =>
  as(who, () => val('select public.zerolife_widget_snapshot($1, $2) as r', [token, quote]));
const setStatus = (token, op, date, act, status) =>
  as('anon', () => val('select public.zerolife_widget_set_status($1, $2, $3::date, $4, $5) as r', [token, op, date, act, status]));
/** target === undefined: 3-argument call (p_target_op_id omitted, as PostgREST does when the key is absent). */
const undo = (token, op, date, target) =>
  target === undefined
    ? as('anon', () => val('select public.zerolife_widget_undo($1, $2, $3::date) as r', [token, op, date]))
    : as('anon', () => val('select public.zerolife_widget_undo($1, $2, $3::date, $4) as r', [token, op, date, target]));
const unpair = (token) => as('anon', () => val('select public.zerolife_widget_unpair($1) as r', [token]));
const pair = (code, name = null) => as('anon', () => val('select public.zerolife_pair_device($1, $2) as r', [code, name]));
const createCode = (user, name = null) => as(user, () => val('select public.zerolife_create_pairing_code($1) as r', [name]));
async function pairDevice(user, name) {
  const c = await createCode(user, name);
  assert(c.ok, `create code for ${name}: ${JSON.stringify(c)}`);
  const p = await pair(c.code);
  assert(p.ok, `pair ${name}: ${JSON.stringify(p)}`);
  return p.token;
}

/* v2 RPC wrappers (V2_CONTRACTS §C, §D) */
const snapshot2 = (token, quote = null, tags = null) =>
  as('anon', () => val('select public.zerolife_widget_snapshot_v2($1, $2, $3::text[]) as r', [token, quote, tags]));
/** date === undefined: 4-argument call (p_local_date omitted). payload === undefined: SQL NULL. */
const slog = (token, op, action, payload, date) => {
  const p = payload === undefined ? null : JSON.stringify(payload);
  return date === undefined
    ? as('anon', () => val('select public.zerolife_shortcut_log($1, $2, $3, $4::jsonb) as r', [token, op, action, p]))
    : as('anon', () => val('select public.zerolife_shortcut_log($1, $2, $3, $4::jsonb, $5::date) as r', [token, op, action, p, date]));
};
const overview = (token) => as('anon', () => val('select public.zerolife_shortcut_overview($1) as r', [token]));
const reminders = (token) => as('anon', () => val('select public.zerolife_shortcut_reminders($1) as r', [token]));
const createIntegration = (user, kind, name = null) => as(user, () => val('select public.zerolife_create_integration_code($1, $2) as r', [kind, name]));
async function pairShortcuts(user, name) {
  const c = await createIntegration(user, 'shortcuts', name);
  assert(c.ok, `create shortcuts code for ${name}: ${JSON.stringify(c)}`);
  const p = await pair(c.code);
  assert(p.ok && p.kind === 'shortcuts', `pair shortcuts ${name}: ${JSON.stringify(p)}`);
  return p.token;
}
const deviceIdOf = (token) => val('select id from public.zerolife_widget_devices where token_hash = $1', [sha256(token)]);
/** Ever-increasing client_updated_at (well ahead of the clock) for settings rewrites. */
let futureOffset = 100;
const future = () => new Date(Date.now() + 1000 * futureOffset++).toISOString();

/* ───────────────────────── date helpers (pure, UTC-based) ───────────────────────── */

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const monthStart = (d) => `${d.slice(0, 8)}01`;

/* ───────────────────────── fixtures ───────────────────────── */

const U = {
  A: 'a0000000-0000-4000-8000-00000000000a',
  B: 'b0000000-0000-4000-8000-00000000000b',
  C: 'c0000000-0000-4000-8000-00000000000c',
  D: 'd0000000-0000-4000-8000-00000000000d',
  G: 'e0000000-0000-4000-8000-00000000000e',
  H: 'f0000000-0000-4000-8000-00000000000f',
  R: '80000000-0000-4000-8000-000000000008',
  Q: '90000000-0000-4000-8000-000000000009',
  S1: '10000000-0000-4000-8000-000000000001', // Shortcuts
  W: '20000000-0000-4000-8000-000000000002', // weight progress
  K: '30000000-0000-4000-8000-000000000003', // snapshot v2 / quote ring
  M: '40000000-0000-4000-8000-000000000004', // reminders, v2 columns
};
const ALL = [0, 1, 2, 3, 4, 5, 6];
const MON_SAT = [1, 2, 3, 4, 5, 6];
const act = (id, days = ALL, kind = id) => ({ id, name: `Name ${id}`, short: `Short ${id}`, sub: `Sub ${id}`, icon: 'dot', block: 'morning', days, kind });
const DEFAULT_ACTS = [act('sleep8', ALL, 'sleep'), act('walk'), act('read'), act('growth'), act('cyber'), act('gym', MON_SAT), act('explore'), act('bedtime')];

const SYNCED = [
  'settings', 'routine_versions', 'routine_entries', 'vacations', 'weight_logs', 'body_measurements', 'workouts', 'books',
  'reading_sessions', 'expense_categories', 'expenses', 'recurring_expenses', 'learning_logs', 'learning_resources',
  'certifications', 'growth_logs', 'habits', 'habit_logs', 'goals', 'tasks', 'sleep_logs', 'water_logs', 'focus_sessions',
  'journal_entries', 'events', 'quote_history', 'gita_progress', 'achievements', 'attachments',
];
const WIDGET_TABLES = ['widget_devices', 'widget_pairing_codes', 'widget_ops', 'widget_pair_attempts', 'widget_counters', 'widget_shortcut_ops', 'widget_reminder_log'];
/** Snapshot history look-back in days (V2_CONTRACTS §H D-18). */
const HIST = 730;

/** Shared state across tests (they run in order). */
const S = {
  T: null, // today in Asia/Kolkata (YYYY-MM-DD), from SQL
  model: null, // independent JS model of user A's routine data
  tokens: {},
};

/** Independent re-implementation of CONTRACTS §2 eligibility / day summary. */
function modelDay(M, d) {
  const live = M.versions
    .filter((v) => !v.deleted && v.eff <= d)
    .sort((a, b) => (a.eff !== b.eff ? (a.eff < b.eff ? 1 : -1) : b.cua - a.cua));
  const v = live[0];
  if (!v) return { e: 0, c: 0, acts: [] };
  if (M.vacations.some((x) => !x.deleted && x.s <= d && d <= x.e)) return { e: 0, c: 0, acts: [] };
  const wd = dow(d);
  let e = 0;
  let c = 0;
  const acts = [];
  for (const a of v.acts) {
    if (!a.days.includes(wd)) continue;
    const st = M.entries.get(`${d}|${a.id}`) ?? 'pending';
    acts.push({ id: a.id, status: st });
    if (st !== 'not_applicable') e++;
    if (st === 'completed') c++;
  }
  return { e, c, acts };
}

/* ═════════════════════════════ TESTS ═════════════════════════════ */

test('migrations apply cleanly on an empty database', async () => {
  const files = await applyMigrations();
  eq(files.length, 5, 'five migration files');
});

test('migrations re-apply cleanly (idempotent, non-destructive)', async () => {
  const before = await one(`select
      (select count(*)::int from pg_policies where schemaname in ('public','storage') and policyname like 'zerolife%') as policies,
      (select count(*)::int from pg_trigger where tgname = 'zerolife_envelope_guard') as triggers,
      (select count(*)::int from pg_indexes where schemaname = 'public' and tablename like 'zerolife%') as indexes`);
  await applyMigrations();
  await applyMigrations();
  const after = await one(`select
      (select count(*)::int from pg_policies where schemaname in ('public','storage') and policyname like 'zerolife%') as policies,
      (select count(*)::int from pg_trigger where tgname = 'zerolife_envelope_guard') as triggers,
      (select count(*)::int from pg_indexes where schemaname = 'public' and tablename like 'zerolife%') as indexes`);
  eq(after, before, 'object counts unchanged after re-apply');
  eq(before.policies, 29 * 4 + 4, '4 owner policies per synced table + 4 storage policies');
  eq(before.triggers, 29, 'one envelope trigger per synced table');
});

test('migrations contain no destructive statements', async () => {
  for (const f of readdirSync(MIGRATIONS_DIR).filter((x) => x.endsWith('.sql'))) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8')
      .replace(/--.*$/gm, '')
      .toLowerCase();
    for (const bad of [/\bdrop\s+table\b/, /\bdrop\s+column\b/, /\btruncate\b/, /\bdrop\s+schema\b/, /\battendance\b/]) {
      assert(!bad.test(sql), `${f} must not contain ${bad}`);
    }
  }
});

test('hardening migration: only CREATE OR REPLACE FUNCTION / GRANT / REVOKE, signatures unchanged', async () => {
  const file = readdirSync(MIGRATIONS_DIR).find((f) => f.includes('_zerolife_hardening'));
  assert(file, 'hardening migration present');
  const stmts = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8')
    .replace(/--.*$/gm, '')
    .replace(/\$\$[\s\S]*?\$\$/g, '$$')
    .split(';')
    .map((x) => x.trim().replace(/\s+/g, ' ').toLowerCase())
    .filter(Boolean);
  assert(stmts.length >= 8, 'statements parsed');
  for (const st of stmts) assert(/^(create or replace function|revoke|grant) /.test(st), `only function replacements and grants allowed: "${st.slice(0, 60)}"`);
  const sigs = await q(
    `select p.oid::regprocedure::text sig, p.prosecdef def, p.proconfig::text cfg from pg_proc p
      where p.proname in ('zerolife_widget_snapshot', 'zerolife_widget_set_status') order by 1`,
  );
  eq(sigs, [
    { sig: 'zerolife_widget_set_status(text,text,date,text,text)', def: true, cfg: '{"search_path=\\"\\""}' },
    { sig: 'zerolife_widget_snapshot(text,text)', def: true, cfg: '{"search_path=\\"\\""}' },
  ], 'one overload each, still SECURITY DEFINER with search_path pinned');
});

test('schema: one table per TABLES entry with exactly the TypeScript field names', async () => {
  const src = readFileSync(TABLES_TS, 'utf8');
  const tableList = [...src.match(/export const TABLES: TableName\[\] = \[([\s\S]*?)\];/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  const dated = [...src.match(/export const DATED_TABLES: TableName\[\] = \[([\s\S]*?)\];/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  const mapBody = src.match(/export interface TableMap \{([\s\S]*?)\n\}/)[1];
  const tableMap = Object.fromEntries([...mapBody.matchAll(/^\s*(\w+):\s*(\w+);/gm)].map((m) => [m[1], m[2]]));
  const ifaces = {};
  const re = /export interface (\w+)(?: extends (\w+))? \{/g;
  let m;
  while ((m = re.exec(src))) {
    let i = re.lastIndex;
    let depth = 1;
    const start = i;
    while (depth > 0) {
      const ch = src[i++];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    const fields = [];
    let d = 0;
    for (const line of src.slice(start, i - 1).split('\n')) {
      if (d === 0) {
        const f = line.match(/^\s*(\w+)\??\s*:/);
        if (f) fields.push(f[1]);
      }
      for (const ch of line) {
        if (ch === '{') d++;
        else if (ch === '}') d--;
      }
    }
    ifaces[m[1]] = fields;
  }
  eq(tableList, SYNCED, 'TABLES list matches the harness list');
  const envelope = ifaces.Envelope;
  for (const t of tableList) {
    const expected = [...new Set([...envelope, ...ifaces[tableMap[t]]])].sort();
    const actual = (await q(`select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 order by column_name`, [`zerolife_${t}`])).map((r) => r.column_name);
    eq(actual, expected, `columns of zerolife_${t}`);
    const meta = await one(
      `select c.relrowsecurity as rls,
              (select array_agg(a.attname order by k.ord)::text from unnest(i.indkey) with ordinality k(attnum, ord)
                 join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum) as pk,
              exists (select 1 from pg_indexes x where x.schemaname = 'public' and x.tablename = c.relname and x.indexdef like '%(user_id, updated_at)%') as upd_idx,
              exists (select 1 from pg_indexes x where x.schemaname = 'public' and x.tablename = c.relname and x.indexdef like '%(user_id, local_date)%') as date_idx
         from pg_class c join pg_index i on i.indrelid = c.oid and i.indisprimary
        where c.oid = $1::regclass`,
      [`public.zerolife_${t}`],
    );
    assert(meta.rls, `RLS enabled on ${t}`);
    eq(meta.pk, '{user_id,id}', `primary key of ${t}`);
    assert(meta.upd_idx, `(user_id, updated_at) index on ${t}`);
    eq(meta.date_idx, dated.includes(t), `(user_id, local_date) index on ${t} iff dated`);
  }
});

test('privileges: anon cannot read or write any ZeroLife table', async () => {
  for (const t of [...SYNCED, ...WIDGET_TABLES]) {
    await expectError(() => as('anon', () => q(`select 1 from public.zerolife_${t} limit 1`)), /permission denied/, `anon select ${t}`);
  }
  await expectError(
    () => as('anon', () => q(`insert into public.zerolife_weight_logs (user_id, id, local_date, weight_kg) values ($1, 'x', '2026-01-01', 80)`, [U.A])),
    /permission denied/,
    'anon insert',
  );
});

test('privileges: authenticated has only DML on synced tables and nothing on widget tables', async () => {
  for (const t of SYNCED) {
    const p = await one(
      `select has_table_privilege('authenticated', $1, 'select') s, has_table_privilege('authenticated', $1, 'insert') i,
              has_table_privilege('authenticated', $1, 'update') u, has_table_privilege('authenticated', $1, 'delete') d,
              has_table_privilege('authenticated', $1, 'truncate') tr, has_table_privilege('authenticated', $1, 'trigger') tg,
              has_table_privilege('anon', $1, 'select') anon_s`,
      [`public.zerolife_${t}`],
    );
    eq(p, { s: true, i: true, u: true, d: true, tr: false, tg: false, anon_s: false }, `privileges on ${t}`);
  }
  for (const t of WIDGET_TABLES) {
    for (const role of ['anon', 'authenticated']) {
      const any = await val(
        `select has_table_privilege($1, $2, 'select') or has_table_privilege($1, $2, 'insert') or has_table_privilege($1, $2, 'update') or has_table_privilege($1, $2, 'delete')`,
        [role, `public.zerolife_${t}`],
      );
      eq(any, false, `${role} has no privilege on ${t}`);
    }
    await expectError(() => as(U.A, () => q(`select 1 from public.zerolife_${t}`)), /permission denied/, `authenticated select ${t}`);
  }
  const seqs = await q(
    `select pg_get_serial_sequence('public.zerolife_' || t, 'id') s from unnest($1::text[]) t
      where exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'zerolife_' || t and c.column_name = 'id')`,
    [WIDGET_TABLES],
  );
  eq(seqs.filter((r) => r.s).length, 3, 'identity sequences of widget_ops, widget_pair_attempts and widget_shortcut_ops checked');
  for (const { s } of seqs.filter((r) => r.s)) {
    eq(await val(`select has_sequence_privilege('anon', $1, 'usage') or has_sequence_privilege('authenticated', $1, 'usage')`, [s]), false, `no sequence usage on ${s}`);
  }
});

test('privileges: function grants follow the contract; definer functions pin search_path', async () => {
  const FN = {
    'public.zerolife_pull(timestamptz)': ['authenticated'],
    'public.zerolife_delete_my_data()': ['authenticated'],
    'public.zerolife_create_pairing_code(text)': ['authenticated'],
    'public.zerolife_list_devices()': ['authenticated'],
    'public.zerolife_revoke_device(uuid)': ['authenticated'],
    'public.zerolife_pair_device(text,text)': ['anon', 'authenticated'],
    'public.zerolife_widget_snapshot(text,text)': ['anon', 'authenticated'],
    'public.zerolife_widget_set_status(text,text,date,text,text)': ['anon', 'authenticated'],
    'public.zerolife_widget_undo(text,text,date,text)': ['anon', 'authenticated'],
    'public.zerolife_widget_unpair(text)': ['anon', 'authenticated'],
    'public.zerolife_create_integration_code(text,text)': ['authenticated'],
    'public.zerolife_widget_snapshot_v2(text,text,text[])': ['anon', 'authenticated'],
    'public.zerolife_shortcut_log(text,text,text,jsonb,date)': ['anon', 'authenticated'],
    'public.zerolife_shortcut_overview(text)': ['anon', 'authenticated'],
    'public.zerolife_shortcut_reminders(text)': ['anon', 'authenticated'],
  };
  for (const [fn, roles] of Object.entries(FN)) {
    for (const role of ['anon', 'authenticated']) {
      eq(await val(`select has_function_privilege($1, $2, 'execute')`, [role, fn]), roles.includes(role), `${role} execute ${fn}`);
    }
    const publicExec = await val(
      `select p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')
         from pg_proc p where p.oid = $1::regprocedure`,
      [fn],
    );
    eq(publicExec, false, `PUBLIC has no execute on ${fn}`);
  }
  const priv = await q(
    `select p.oid::regprocedure::text fn, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u
       from pg_proc p where p.pronamespace = 'zerolife_private'::regnamespace`,
  );
  assert(priv.length >= 10, 'private helpers exist');
  for (const r of priv) eq([r.a, r.u], [false, false], `no API execute on ${r.fn}`);
  eq(await val(`select has_schema_privilege('anon', 'zerolife_private', 'usage') or has_schema_privilege('authenticated', 'zerolife_private', 'usage')`), false, 'no usage on zerolife_private');
  const definers = await q(
    `select p.oid::regprocedure::text fn, p.proconfig from pg_proc p
      where p.prosecdef and p.pronamespace in ('public'::regnamespace, 'zerolife_private'::regnamespace)`,
  );
  eq(definers.length, 14, '14 SECURITY DEFINER functions (13 widget/shortcut/account RPCs + delete_my_data)');
  eq(definers.filter((r) => !/^zerolife_/.test(r.fn)).length, 0, 'all definers are zerolife_ functions in public');
  eq(
    await val(`select string_agg(p.oid::regprocedure::text, ' | ') from pg_proc p where p.proname = 'zerolife_widget_undo'`),
    'zerolife_widget_undo(text,text,date,text)',
    'exactly one zerolife_widget_undo (no overload, unambiguous for PostgREST named arguments)',
  );
  for (const r of definers) {
    assert((r.proconfig ?? []).some((c) => c === 'search_path=""' || c === 'search_path='), `${r.fn} has search_path = ''`);
  }
  await expectError(() => as('anon', () => q(`select public.zerolife_pull('-infinity')`)), /permission denied/, 'anon cannot pull');
  await expectError(() => as('anon', () => q(`select public.zerolife_delete_my_data()`)), /permission denied/, 'anon cannot delete');
  await expectError(() => as('anon', () => q(`select public.zerolife_create_pairing_code('x')`)), /permission denied/, 'anon cannot create codes');
  await expectError(() => as('anon', () => q(`select public.zerolife_list_devices()`)), /permission denied/, 'anon cannot list devices');
  await expectError(
    () => as(U.A, () => q(`select * from zerolife_private.day_summaries($1, current_date, current_date)`, [U.A])),
    /permission denied/,
    'authenticated cannot call private helpers',
  );
});

test('setup: users, date-stability guard, fixtures for user A', async () => {
  for (const [k, id] of Object.entries(U)) await db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${k.toLowerCase()}@example.test`]);

  const secs = await val(`select extract(epoch from (date_trunc('day', now() at time zone '${TZ}') + interval '1 day') - (now() at time zone '${TZ}'))::int`);
  if (secs < 180) {
    console.log(`  … waiting ${secs + 5}s for ${TZ} midnight to pass (date-stability guard)`);
    await sleep((secs + 5) * 1000);
  }
  S.T = await val(`select (now() at time zone '${TZ}')::date::text`);
  const T = S.T;

  const settingsA = {
    displayName: 'Het',
    timezone: TZ,
    currency: 'INR',
    streakThreshold: 0.75,
    office: { start: '10:30', end: '18:30', enabled: true },
    weightGoal: { mode: 'loss', startKg: 85, targetKg: 75, startDate: null, targetDate: null },
    gym: { weeklyTarget: 5, monthlyTarget: 22 },
    reading: { dailyPages: 10, yearlyBooks: 12, primaryBookId: 'b1' },
    expenses: { monthlyBudgetMinor: 1500000 },
    quotes: { mode: 'mixed', categories: ['discipline'], hidden: ['q:1'], favorites: ['SECRET-FAV'], custom: [{ id: 'c1', t: 'Discipline is freedom', c: 'x' }], gitaLang: 'en', showSanskrit: true },
    widget: { hideWeight: false, hideExpenses: false, hideReadingTitle: false },
  };
  S.settingsA = settingsA;
  await upsert(U.A, 'settings', { id: 'main', data: settingsA, client_updated_at: new Date().toISOString() });

  const nowIso = new Date().toISOString();
  const tmrDay = (dow(T) + 1) % 7;
  const v2Acts = [act('sleep8', ALL, 'sleep'), act('walk'), act('read'), act('gym', MON_SAT), act('tmr', [tmrDay], 'custom')];
  // Same effective_from: the user's edit (newer client_updated_at) must beat the seeded default,
  // even though the default is written later (newer server updated_at).
  await upsert(U.A, 'routine_versions', { id: `rv:${addDays(T, -300)}`, effective_from: addDays(T, -300), activities: DEFAULT_ACTS, client_updated_at: nowIso });
  await sleep(5);
  await upsert(U.A, 'routine_versions', { id: 'rv:default', effective_from: addDays(T, -300), activities: [act('decoy')], client_updated_at: '2000-01-01T00:00:00Z' });
  await upsert(U.A, 'routine_versions', { id: `rv:${addDays(T, -10)}`, effective_from: addDays(T, -10), activities: v2Acts, client_updated_at: nowIso });
  await upsert(U.A, 'routine_versions', { id: 'rv:deleted', effective_from: addDays(T, -5), activities: [act('decoy')], client_updated_at: nowIso, deleted_at: nowIso });

  await upsert(U.A, 'vacations', { id: 'vac1', start_date: addDays(T, -30), end_date: addDays(T, -28), note: 'SECRET-VAC', client_updated_at: nowIso });
  await upsert(U.A, 'vacations', { id: 'vac2', start_date: addDays(T, -50), end_date: addDays(T, -45), client_updated_at: nowIso, deleted_at: nowIso });

  const lastSunday = addDays(T, -(dow(T) === 0 ? 7 : dow(T)));
  S.lastSunday = lastSunday;
  const entries = [
    [addDays(T, -5), 'walk', 'completed'],
    [addDays(T, -5), 'read', 'completed'],
    [addDays(T, -5), 'sleep8', 'not_applicable', 'sick'],
    [addDays(T, -12), 'cyber', 'completed'],
    [addDays(T, -12), 'explore', 'completed'],
    [addDays(T, -12), 'gym', 'skipped'],
    [addDays(T, -29), 'walk', 'completed'], // vacation day: ignored
    [addDays(T, -2), 'cyber', 'completed'], // cyber not in the newer version: ignored
    [addDays(T, -350), 'walk', 'completed'], // before the first version: ignored
    [lastSunday, 'gym', 'completed'], // gym not scheduled on Sunday: not counted in c
    [T, 'read', 'not_applicable', 'sick', 'SECRET-NOTE'],
  ];
  for (const [d, a, status, reason = null, note = null] of entries) {
    await upsert(U.A, 'routine_entries', { id: `re:${d}:${a}`, local_date: d, activity_id: a, status, reason, note, source: 'app', client_updated_at: nowIso });
  }
  await upsert(U.A, 'routine_entries', { id: `re:${addDays(T, -3)}:read`, local_date: addDays(T, -3), activity_id: 'read', status: 'completed', client_updated_at: nowIso, deleted_at: nowIso });

  // Model of A's routine data (independent from the SQL).
  S.model = {
    versions: [
      { eff: addDays(T, -300), cua: Date.parse(nowIso), acts: DEFAULT_ACTS },
      { eff: addDays(T, -300), cua: Date.parse('2000-01-01T00:00:00Z'), acts: [act('decoy')] },
      { eff: addDays(T, -10), cua: Date.parse(nowIso), acts: v2Acts },
      { eff: addDays(T, -5), cua: Date.parse(nowIso), acts: [act('decoy')], deleted: true },
    ],
    vacations: [
      { s: addDays(T, -30), e: addDays(T, -28) },
      { s: addDays(T, -50), e: addDays(T, -45), deleted: true },
    ],
    entries: new Map(entries.map(([d, a, st]) => [`${d}|${a}`, st])),
  };

  // Other data for A.
  await upsert(U.A, 'weight_logs', { id: 'w1', local_date: addDays(T, -3), weight_kg: 80.5, client_updated_at: nowIso });
  await upsert(U.A, 'weight_logs', { id: 'w2', local_date: addDays(T, -1), weight_kg: 79.4, note: 'SECRET-WNOTE', client_updated_at: nowIso });
  await upsert(U.A, 'weight_logs', { id: 'w3', local_date: T, weight_kg: 70, client_updated_at: nowIso, deleted_at: nowIso });
  const ms = monthStart(T);
  await upsert(U.A, 'expenses', { id: 'x1', local_date: ms, amount_minor: 500000, category_id: 'cat_food', payment_method: 'upi', client_updated_at: nowIso });
  await upsert(U.A, 'expenses', { id: 'x2', local_date: T, amount_minor: 345000, category_id: 'cat_food', payment_method: 'upi', notes: 'SECRET-XNOTE', client_updated_at: nowIso });
  await upsert(U.A, 'expenses', { id: 'x3', local_date: T, amount_minor: 99999, category_id: 'cat_food', payment_method: 'upi', client_updated_at: nowIso, deleted_at: nowIso });
  await upsert(U.A, 'expenses', { id: 'x4', local_date: addDays(ms, -1), amount_minor: 777, category_id: 'cat_food', payment_method: 'cash', client_updated_at: nowIso });
  await upsert(U.A, 'expenses', { id: 'x5', local_date: addDays(T, 1), amount_minor: 1, category_id: 'cat_food', payment_method: 'cash', client_updated_at: nowIso });
  await upsert(U.A, 'books', { id: 'b1', title: 'Atomic Habits', author: 'James Clear', total_pages: 320, current_page: 130, status: 'reading', notes: 'SECRET-BOOK', passages: [{ id: 'p1', text: 'SECRET-PASSAGE', page: 1 }], client_updated_at: '2026-01-01T00:00:00Z' });
  await upsert(U.A, 'books', { id: 'b2', title: 'Other Book', status: 'reading', current_page: 5, client_updated_at: nowIso });
  await upsert(U.A, 'journal_entries', { id: 'j1', local_date: T, body: 'SECRET-JOURNAL', mood: 4, client_updated_at: nowIso });
  await upsert(U.A, 'body_measurements', { id: 'bm1', local_date: T, waist_cm: 88.5, note: 'SECRET-BODY', client_updated_at: nowIso });
  await upsert(U.A, 'attachments', { id: 'att1', kind: 'photo', mime: 'image/jpeg', size: 1234, storage_path: `${U.A}/att1`, client_updated_at: nowIso });

  eq(await val(`select count(*)::int from public.zerolife_routine_versions where user_id = $1`, [U.A]), 4, 'A has 4 versions');
});

test('RLS: user B cannot select, update, delete or insert-as user A', async () => {
  for (const [t, id] of [['weight_logs', 'w1'], ['journal_entries', 'j1'], ['expenses', 'x1'], ['settings', 'main'], ['routine_entries', `re:${addDays(S.T, -5)}:walk`]]) {
    eq(await as(U.A, () => val(`select count(*)::int from public.zerolife_${t} where id = $1`, [id])), 1, `A sees own ${t}`);
    eq(await as(U.B, () => val(`select count(*)::int from public.zerolife_${t}`)), 0, `B sees none of ${t}`);
    const upd = await as(U.B, () => db.query(`update public.zerolife_${t} set deleted_at = now(), client_updated_at = now() + interval '1 day' where id = $1`, [id]));
    eq(upd.affectedRows ?? 0, 0, `B update of A's ${t} affects nothing`);
    const del = await as(U.B, () => db.query(`delete from public.zerolife_${t} where id = $1`, [id]));
    eq(del.affectedRows ?? 0, 0, `B delete of A's ${t} affects nothing`);
    eq(await val(`select count(*)::int from public.zerolife_${t} where user_id = $1 and id = $2 and deleted_at is null`, [U.A, id]), 1, `A's ${t} row intact`);
  }
  await expectError(
    () => as(U.B, () => q(`insert into public.zerolife_weight_logs (user_id, id, local_date, weight_kg) values ($1, 'evil', '2026-01-01', 80)`, [U.A])),
    /row-level security/,
    'B insert with user_id = A',
  );
  await expectError(() => upsert(U.B, 'journal_entries', { user_id: U.A, id: 'j1', local_date: S.T, body: 'overwrite', client_updated_at: '2099-01-01T00:00:00Z' }), /row-level security/, 'B upsert onto A primary key');
  eq(await val(`select body from public.zerolife_journal_entries where user_id = $1 and id = 'j1'`, [U.A]), 'SECRET-JOURNAL', 'A journal untouched');
  eq(await as(U.B, () => val(`select count(*)::int from public.zerolife_widget_devices`).catch(() => 'denied')), 'denied', 'B cannot see devices');
});

test('envelope guard: server updated_at, stale writes ignored, ownership/identity/created_at pinned', async () => {
  const B = U.B;
  await upsert(B, 'weight_logs', { id: 'bw1', local_date: '2026-01-01', weight_kg: 80, created_at: '2025-05-05T00:00:00Z', updated_at: '2000-01-01T00:00:00Z', client_updated_at: '2026-01-01T10:00:00Z' });
  let r = await one(`select weight_kg::float8 kg, updated_at > now() - interval '1 minute' fresh, created_at = '2025-05-05T00:00:00Z' kept, user_id from public.zerolife_weight_logs where user_id = $1 and id = 'bw1'`, [B]);
  eq(r, { kg: 80, fresh: true, kept: true, user_id: B }, 'insert: client updated_at ignored, created_at kept');
  const u0 = await val(`select updated_at::text from public.zerolife_weight_logs where user_id = $1 and id = 'bw1'`, [B]);

  await sleep(5);
  await upsert(B, 'weight_logs', { id: 'bw1', local_date: '2026-01-01', weight_kg: 81, client_updated_at: '2025-12-31T00:00:00Z' });
  r = await one(`select weight_kg::float8 kg, updated_at::text u, client_updated_at = '2026-01-01T10:00:00Z' cua from public.zerolife_weight_logs where user_id = $1 and id = 'bw1'`, [B]);
  eq(r, { kg: 80, u: u0, cua: true }, 'stale write ignored and updated_at unchanged');

  await sleep(5);
  await upsert(B, 'weight_logs', { id: 'bw1', local_date: '2026-01-01', weight_kg: 82, created_at: '2030-01-01T00:00:00Z', client_updated_at: '2026-01-02T00:00:00Z' });
  r = await one(`select weight_kg::float8 kg, updated_at > $2::timestamptz advanced, created_at = '2025-05-05T00:00:00Z' kept from public.zerolife_weight_logs where user_id = $1 and id = 'bw1'`, [B, u0]);
  eq(r, { kg: 82, advanced: true, kept: true }, 'newer write applied, updated_at advanced, created_at preserved');

  // equal client_updated_at is applied (not stale)
  await upsert(B, 'weight_logs', { id: 'bw1', local_date: '2026-01-01', weight_kg: 83, client_updated_at: '2026-01-02T00:00:00Z' });
  eq(await val(`select weight_kg::float8 from public.zerolife_weight_logs where user_id = $1 and id = 'bw1'`, [B]), 83, 'equal client_updated_at applies');

  await as(B, () => q(`update public.zerolife_weight_logs set user_id = $1, client_updated_at = '2026-02-01' where id = 'bw1'`, [U.A]));
  eq(await val(`select user_id from public.zerolife_weight_logs where id = 'bw1'`), B, 'user_id cannot be changed');
  await as(B, () => q(`update public.zerolife_weight_logs set id = 'renamed', client_updated_at = '2026-02-02' where id = 'bw1'`));
  eq(await val(`select count(*)::int from public.zerolife_weight_logs where user_id = $1 and id = 'bw1'`, [B]), 1, 'id cannot be changed');

  // insert without user_id: default auth.uid()
  await as(B, () => q(`insert into public.zerolife_water_logs (id, local_date, ml) values ('bwat1', '2026-01-01', 250)`));
  eq(await val(`select user_id from public.zerolife_water_logs where id = 'bwat1'`), B, 'user_id defaults to auth.uid()');

  // validation
  await expectError(() => upsert(B, 'weight_logs', { id: 'bad', local_date: '2026-01-01', weight_kg: 10 }), /check constraint/, 'weight_kg range');
  await expectError(() => upsert(B, 'books', { id: 'bad', title: 'x', rating: 6 }), /check constraint/, 'rating range');
  await expectError(() => upsert(B, 'books', { id: 'bad', title: 'x', cover_url: 'javascript:alert(1)' }), /check constraint/, 'cover_url https only');
  await expectError(() => upsert(B, 'expenses', { id: 'bad', local_date: '2026-01-01', amount_minor: 0, category_id: 'c' }), /check constraint/, 'amount_minor > 0');
  await expectError(() => upsert(B, 'routine_entries', { id: 'bad', local_date: '2026-01-01', activity_id: 'a', status: 'done' }), /check constraint/, 'status enum');
  await expectError(() => upsert(B, 'tasks', { id: 'bad', title: 'x', priority: 5 }), /check constraint/, 'priority range');
  await expectError(() => upsert(B, 'settings', { id: 'other', data: {} }), /check constraint/, 'settings id = main');
  await expectError(() => upsert(B, 'sleep_logs', { id: 'bad', local_date: '1999-12-31' }), /check constraint/, 'date range');
});

test('pull: only own rows, tombstones included, p_since respected', async () => {
  const B = U.B;
  await upsert(B, 'expenses', { id: 'bx1', local_date: '2026-01-01', amount_minor: 100, category_id: 'c', client_updated_at: '2026-01-01T00:00:00Z' });
  await upsert(B, 'expenses', { id: 'bx2', local_date: '2026-01-01', amount_minor: 200, category_id: 'c', client_updated_at: '2026-01-01T00:00:00Z' });
  await upsert(B, 'expenses', { id: 'bx2', local_date: '2026-01-01', amount_minor: 200, category_id: 'c', client_updated_at: '2026-01-02T00:00:00Z', deleted_at: '2026-01-02T00:00:00Z' });

  const full = await as(B, () => val(`select public.zerolife_pull('-infinity') as r`));
  eq(Object.keys(full.rows).sort(), [...SYNCED].sort(), 'every table key present');
  assert(typeof full.server_time === 'string', 'server_time present');
  const all = Object.values(full.rows).flat();
  assert(all.length >= 4, 'B has rows');
  assert(all.every((r) => r.user_id === B), 'only B rows');
  eq(full.rows.expenses.map((r) => [r.id, r.deleted_at !== null]).sort(), [['bx1', false], ['bx2', true]], 'tombstone included');

  const cursor = await val(`select max(updated_at)::text from public.zerolife_expenses where user_id = $1`, [B]);
  await sleep(5);
  await upsert(B, 'expenses', { id: 'bx1', local_date: '2026-01-01', amount_minor: 150, category_id: 'c', client_updated_at: '2026-01-03T00:00:00Z' });
  const inc = await as(B, () => val(`select public.zerolife_pull($1::timestamptz) as r`, [cursor]));
  eq(inc.rows.expenses.map((r) => [r.id, r.amount_minor]), [['bx1', 150]], 'incremental pull returns only the changed row');
  eq(Object.values(inc.rows).flat().length, 1, 'nothing else changed');

  const nullSince = await as(B, () => val(`select public.zerolife_pull(null) as r`));
  eq(Object.values(nullSince.rows).flat().length, all.length, 'null p_since behaves like -infinity');

  const a = await as(U.A, () => val(`select public.zerolife_pull('-infinity') as r`));
  assert(Object.values(a.rows).flat().every((r) => r.user_id === U.A), 'A pull has only A rows');
  assert(a.rows.weight_logs.some((r) => r.id === 'w3' && r.deleted_at), 'A tombstone (w3) included');
});

test('storage: private bucket and owner-folder policies', async () => {
  const b = await one(`select public, file_size_limit::int lim, allowed_mime_types::text mimes from storage.buckets where id = 'zerolife-private'`);
  eq(b, { public: false, lim: 5242880, mimes: '{image/jpeg,image/png,image/webp,image/heic,application/pdf}' }, 'bucket config');
  await db.query(`insert into storage.buckets (id, name) values ('other-bucket', 'other-bucket') on conflict do nothing`);

  await as(U.A, () => q(`insert into storage.objects (bucket_id, name, owner) values ('zerolife-private', $1, $2)`, [`${U.A}/att1`, U.A]));
  await expectError(() => as(U.A, () => q(`insert into storage.objects (bucket_id, name) values ('zerolife-private', $1)`, [`${U.B}/x`])), /row-level security/, 'A cannot write into B folder');
  await expectError(() => as(U.A, () => q(`insert into storage.objects (bucket_id, name) values ('zerolife-private', 'att-at-root')`)), /row-level security/, 'object must be inside a user folder');
  await expectError(() => as(U.A, () => q(`insert into storage.objects (bucket_id, name) values ('other-bucket', $1)`, [`${U.A}/x`])), /row-level security/, 'policies only cover zerolife-private');
  eq(await as(U.A, () => val(`select count(*)::int from storage.objects`)), 1, 'A sees own object');
  eq(await as(U.B, () => val(`select count(*)::int from storage.objects`)), 0, 'B sees nothing');
  eq(await as('anon', () => val(`select count(*)::int from storage.objects`)), 0, 'anon sees nothing');
  eq((await as(U.B, () => db.query(`update storage.objects set name = $1`, [`${U.B}/stolen`]))).affectedRows ?? 0, 0, 'B cannot update A object');
  eq((await as(U.B, () => db.query(`delete from storage.objects`))).affectedRows ?? 0, 0, 'B cannot delete A object');
  await expectError(() => as(U.A, () => q(`update storage.objects set name = $1`, [`${U.B}/moved`])), /row-level security/, 'A cannot move object into B folder');
});

test('pairing: single-use hashed code, token returned once, only its hash stored', async () => {
  await db.exec('delete from public.zerolife_widget_pair_attempts');
  const c1 = await createCode(U.A, 'iPhone 15');
  assert(c1.ok && /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(c1.code), `code format ${c1.code}`);
  const c2 = await createCode(U.A, 'iPhone 15');
  eq(await val(`select count(*)::int from public.zerolife_widget_pairing_codes where user_id = $1 and used_at is null`, [U.A]), 1, 'previous unused code replaced');
  const raw2 = c2.code.replace('-', '');
  const row = await one(`select to_jsonb(c)::text j, code_hash from public.zerolife_widget_pairing_codes c where user_id = $1`, [U.A]);
  eq(row.code_hash, sha256(raw2), 'code stored as sha256 of the normalised code');
  assert(!row.j.includes(raw2) && !row.j.includes(c2.code), 'no plaintext code stored');

  eq(await pair(c1.code), { ok: false, error: 'invalid_code' }, 'replaced code no longer works');
  const p = await pair(`  ${raw2.slice(0, 4).toLowerCase()} ${raw2.slice(4).toLowerCase()} `);
  assert(p.ok, `pair with normalised code: ${JSON.stringify(p)}`);
  assert(/^zlw_[0-9a-f]{64}$/.test(p.token), 'token format');
  const dev = await one(`select to_jsonb(d)::text j, token_hash, name, user_id, expires_at > now() + interval '89 days' long from public.zerolife_widget_devices d where id = $1`, [p.device_id]);
  eq([dev.token_hash, dev.name, dev.user_id, dev.long], [sha256(p.token), 'iPhone 15', U.A, true], 'device row');
  assert(!dev.j.includes(p.token) && !dev.j.includes(p.token.slice(4)), 'token never stored in clear');
  S.tokens.A = p.token;
  S.deviceA = p.device_id;

  eq(await pair(c2.code), { ok: false, error: 'invalid_code' }, 'code works only once');
  const cB = await createCode(U.B, null);
  await db.query(`update public.zerolife_widget_pairing_codes set expires_at = now() - interval '1 second' where user_id = $1`, [U.B]);
  eq(await pair(cB.code), { ok: false, error: 'invalid_code' }, 'expired code rejected');
  eq(await pair('WRONG-CODE'), { ok: false, error: 'invalid_code' }, 'malformed code rejected');
  eq(await pair('ABCD-EFGH'), { ok: false, error: 'invalid_code' }, 'unknown code rejected');
  eq(await pair(null), { ok: false, error: 'invalid_code' }, 'null code rejected');
  eq(await val(`select string_agg(reason, ',' order by id) from public.zerolife_widget_pair_attempts`), 'unknown,used,expired,malformed,unknown,malformed', 'every failure counted');

  const cBad = await createCode(U.A, 'bad\u0001name');
  eq(cBad, { ok: false, error: 'invalid_input' }, 'control characters rejected in device name');
  eq(await createCode(U.A, 'x'.repeat(101)), { ok: false, error: 'invalid_input' }, 'over-long device name rejected');
});

test('pairing: global limit of 10 failed attempts per 15 minutes', async () => {
  await db.exec('delete from public.zerolife_widget_pair_attempts');
  for (let i = 0; i < 10; i++) eq(await pair('ZZZZ-ZZZZ'), { ok: false, error: 'invalid_code' }, `failed attempt ${i + 1}`);
  const good = await createCode(U.B, 'iPad');
  eq(await pair(good.code), { ok: false, error: 'rate_limited' }, 'locked even with a valid code');
  eq(await val(`select count(*)::int from public.zerolife_widget_pair_attempts`), 10, 'locked attempts are not recorded');
  eq(await val(`select used_at is null from public.zerolife_widget_pairing_codes where user_id = $1 and used_at is null`, [U.B]), true, 'code not consumed while locked');
  // Simulate the window rolling past 15 minutes.
  await db.exec(`update public.zerolife_widget_pair_attempts set attempted_at = now() - interval '16 minutes'`);
  const p = await pair(good.code);
  assert(p.ok, `pairing works again after the window: ${JSON.stringify(p)}`);
  S.tokens.B = p.token;
});

test('devices: list never exposes the hash; revoke is owner-only', async () => {
  const list = await as(U.A, () => val(`select public.zerolife_list_devices() as r`));
  assert(Array.isArray(list) && list.length === 1, 'A has one device');
  eq(Object.keys(list[0]).sort(), ['created_at', 'expires_at', 'id', 'kind', 'last_seen_at', 'name', 'revoked_at'], 'device fields (V2 §D: kind)');
  eq(list[0].kind, 'widget', 'v1 pairing creates a widget device');
  const listB = await as(U.B, () => val(`select public.zerolife_list_devices() as r`));
  assert(listB.every((d) => d.id !== S.deviceA), 'B does not see A devices');
  eq(await as(U.B, () => val(`select public.zerolife_revoke_device($1) as r`, [S.deviceA])), { ok: false, error: 'invalid_input' }, 'B cannot revoke A device');
  eq(await val(`select revoked_at from public.zerolife_widget_devices where id = $1`, [S.deviceA]), null, 'A device still active');
});

test('snapshot: routine, 731-day history from the right versions, metrics, no private data', async () => {
  const T = S.T;
  const s = await snapshot(S.tokens.A);
  assert(s.ok, `snapshot ok: ${JSON.stringify(s).slice(0, 200)}`);
  eq([s.tz, s.date, s.name, s.device.name], [TZ, T, 'Het', 'iPhone 15'], 'header');
  eq(s.routine.vacation, false, 'not a vacation day');
  eq(s.routine.office, { start: '10:30', end: '18:30', enabled: true }, 'office');
  eq(s.routine.streak_threshold, 0.75, 'threshold');

  const today = modelDay(S.model, T);
  eq(s.routine.activities.map((a) => [a.id, a.status]), today.acts.map((a) => [a.id, a.status]), "today's activities in routine order (newest version, weekday filter)");
  assert(!s.routine.activities.some((a) => a.id === 'tmr'), 'activity scheduled for another weekday excluded');
  const readToday = s.routine.activities.find((a) => a.id === 'read');
  eq([readToday.status, readToday.reason], ['not_applicable', 'sick'], 'not_applicable listed with reason');
  eq(Object.keys(s.routine.activities[0]).sort(), ['block', 'icon', 'id', 'kind', 'name', 'reason', 'short', 'status', 'sub'], 'activity fields');

  const h = s.routine.history;
  eq(h.start, addDays(T, -HIST), 'history start (730-day look-back, V2 §H D-18)');
  eq([h.e.length, h.c.length], [HIST + 1, HIST + 1], 'history arrays length 731');
  const exp = Array.from({ length: HIST + 1 }, (_, i) => modelDay(S.model, addDays(T, i - HIST)));
  eq(h.e, exp.map((x) => x.e), 'history e matches the independent model');
  eq(h.c, exp.map((x) => x.c), 'history c matches the independent model');
  const idx = (d) => HIST + (Date.parse(`${d}T00:00:00Z`) - Date.parse(`${T}T00:00:00Z`)) / 86400000;
  // Explicit spot checks of the contract rules.
  eq([h.e[idx(addDays(T, -350))], h.c[idx(addDays(T, -350))]], [0, 0], 'before the first version: e = 0');
  for (const d of [addDays(T, -30), addDays(T, -29), addDays(T, -28)]) eq([h.e[idx(d)], h.c[idx(d)]], [0, 0], `vacation day ${d}: e = 0`);
  let oldSunday = S.lastSunday;
  while (oldSunday >= addDays(T, -10)) oldSunday = addDays(oldSunday, -7);
  eq(h.e[idx(oldSunday)], 7, 'Sunday under the default routine: gym is planned rest (8 - 1)');
  eq(h.e[idx(addDays(oldSunday, 1))], 8, 'Monday under the default routine: 8 eligible');
  const d12 = addDays(T, -12);
  eq([h.e[idx(d12)], h.c[idx(d12)]], [dow(d12) === 0 ? 7 : 8, 2], 'old version still applies to earlier days (cyber counted)');
  const d5 = addDays(T, -5);
  eq([h.e[idx(d5)], h.c[idx(d5)]], [(dow(d5) === 0 ? 3 : 4) - 1, 2], 'not_applicable excluded from e');
  eq(h.c[idx(addDays(T, -2))], 0, 'activity removed by the newer version is not counted');
  assert(h.e.slice(0, 100).every((e) => e === 0), 'untracked days before the first version are 0');
  eq(s.routine.last_op, null, 'no widget op yet');

  eq(s.weight, { hidden: false, current_kg: 79.4, last_date: addDays(T, -1), start_kg: 85, target_kg: 75, mode: 'loss', progress: 0.56 }, 'weight (progress = (85 - 79.4) / (85 - 75))');
  eq(s.expenses, { hidden: false, month_minor: 845000, budget_minor: 1500000, currency: 'INR' }, 'expenses (month to date, tombstones and other months excluded)');
  eq(s.reading, { title_hidden: false, title: 'Atomic Habits', author: 'James Clear', current_page: 130, total_pages: 320 }, 'primary book wins over the more recent one');
  const expGym = [S.lastSunday].filter((d) => d >= monthStart(T) && d <= T).length;
  eq(s.gym, { month_count: expGym, month_target: 22 }, 'gym');
  eq(s.quotes, { mode: 'mixed', categories: ['discipline'], hidden: ['q:1'], custom: [{ id: 'c1', t: 'Discipline is freedom', c: 'x' }] }, 'quote preferences + custom quotes (favourites never sent)');
  const txt = JSON.stringify(s);
  assert(!/SECRET/.test(txt), `snapshot leaks private data: ${txt.match(/.{40}SECRET.{20}/)?.[0]}`);
  assert(!/token_hash|recent_calls|passages|journal|body|waist/.test(txt), 'no private fields');
  S.lastSnapshotExpires = s.device.expires_at;
});

test('snapshot: routine_versions tie on effective_from is won by the greatest client_updated_at', async () => {
  // Covered by the history check above; assert directly too.
  const d = addDays(S.T, -100);
  const names = await val(`select string_agg(activity_id, ',' order by ord) from zerolife_private.scheduled_activities($1, $2::date, $2::date)`, [U.A, d]);
  assert(!names.includes('decoy'), `seeded default (older client_updated_at) must lose: ${names}`);
  assert(names.startsWith('sleep8,walk,read,growth,cyber'), `user version wins: ${names}`);
  const updDefault = await val(`select (select updated_at from public.zerolife_routine_versions where user_id = $1 and id = 'rv:default') > (select updated_at from public.zerolife_routine_versions where user_id = $1 and id = $2)`, [U.A, `rv:${addDays(S.T, -300)}`]);
  eq(updDefault, true, 'the losing default was written last (server updated_at is not the tie-break)');
});

test('snapshot: privacy flags hide weight, expenses and reading title server-side', async () => {
  const s0 = { ...S.settingsA, widget: { hideWeight: true, hideExpenses: true, hideReadingTitle: true } };
  await upsert(U.A, 'settings', { id: 'main', data: s0, client_updated_at: new Date(Date.now() + 1000).toISOString() });
  const s = await snapshot(S.tokens.A);
  eq(s.weight, { hidden: true, current_kg: null, last_date: null, start_kg: null, target_kg: null, mode: null, progress: null }, 'weight hidden');
  eq(s.expenses, { hidden: true, month_minor: null, budget_minor: null, currency: null }, 'expenses hidden');
  eq(s.reading, { title_hidden: true, title: null, author: null, current_page: 130, total_pages: 320 }, 'reading title hidden');
  const txt = JSON.stringify(s);
  for (const leak of ['79.4', '845000', '1500000', 'Atomic', 'James', '0.56']) assert(!txt.includes(leak), `hidden value ${leak} leaked`);
  await upsert(U.A, 'settings', { id: 'main', data: S.settingsA, client_updated_at: new Date(Date.now() + 2000).toISOString() });
  eq((await snapshot(S.tokens.A)).weight.hidden, false, 'flags off again');
});

test('snapshot: gym month count = checklist (gym ids by kind, app kindIds semantics) OR workout, no double counting', async () => {
  const T = S.T;
  const G = U.G;
  const ms = monthStart(T);
  await upsert(G, 'settings', { id: 'main', data: { displayName: 'G', timezone: TZ, gym: { monthlyTarget: 20 } } });
  const nowIso = new Date().toISOString();
  const entry = (d, status, a = 'gym') => upsert(G, 'routine_entries', { id: `re:${d}:${a}`, local_date: d, activity_id: a, status, client_updated_at: nowIso });
  const workout = (id, d, deleted = false) => upsert(G, 'workouts', { id, local_date: d, type: 'push', client_updated_at: nowIso, deleted_at: deleted ? nowIso : null });
  const inMonth = (d) => d >= ms && d <= T;
  // Phase 1 — no routine version: the default id 'gym' still counts (kindIds always contains the kind's own id).
  await entry(T, 'completed');
  await workout('wT', T);
  const days = new Set([T]);
  if (inMonth(addDays(T, -1))) {
    await workout('wT1', addDays(T, -1));
    days.add(addDays(T, -1));
  }
  if (inMonth(addDays(T, -2))) {
    await entry(addDays(T, -2), 'completed');
    days.add(addDays(T, -2));
  }
  if (inMonth(addDays(T, -3))) {
    await workout('wT3', addDays(T, -3), true);
    await entry(addDays(T, -3), 'skipped');
  }
  await workout('wPrev', addDays(ms, -1));
  await entry(addDays(ms, -1), 'completed');
  await workout('wNext', addDays(T, 1));
  const token = await pairDevice(G, 'G phone');
  let s = await snapshot(token);
  eq(s.gym, { month_count: days.size, month_target: 20 }, 'checklist (id gym) OR workout, de-duplicated, current month only');
  eq(s.routine.activities, [], 'no routine version -> no activities');
  assert(s.routine.history.e.every((e) => e === 0), 'no routine version -> e = 0 everywhere');
  eq(s.reading, null, 'no book -> reading null');
  eq(s.weight, { hidden: false, current_kg: null, last_date: null, start_kg: null, target_kg: null, mode: null, progress: null }, 'no weight data -> nulls');

  // Phase 2 — ids by kind across ALL non-deleted versions (V2 §H D-23, kindIds in src/domain/metrics.ts).
  await upsert(G, 'routine_versions', { id: 'rv:g_old', effective_from: addDays(ms, -400), activities: [act('legacy_lift', ALL, 'gym')] });
  await upsert(G, 'routine_versions', { id: 'rv:g', effective_from: addDays(ms, -40), activities: [act('c_lift', ALL, 'gym'), act('gym', ALL, 'custom'), act('walk')] });
  await upsert(G, 'routine_versions', { id: 'rv:g_del', effective_from: addDays(ms, -50), activities: [act('ghost_lift', ALL, 'gym')], deleted_at: nowIso });
  eq((await q(`select k from zerolife_private.kind_ids($1, 'gym') k order by k`, [G])).map((r) => r.k), ['c_lift', 'gym', 'legacy_lift'], "kind ids: 'gym' + every id of kind gym in any live version (deleted versions ignored)");
  const extra = [T, addDays(T, -1), addDays(T, -2), addDays(T, -4), addDays(T, -5)].filter(inMonth);
  const [dLift, dLegacy, dGhost, dWalk] = [extra[0], extra[1] ?? extra[0], extra[2] ?? extra[0], extra[3] ?? extra[0]];
  await entry(dLift, 'completed', 'c_lift');
  await entry(dLegacy, 'completed', 'legacy_lift');
  await entry(dGhost, 'completed', 'ghost_lift');
  await entry(dWalk, 'completed', 'walk');
  await entry(addDays(ms, -1), 'completed', 'c_lift');
  const expected = new Set([...days, dLift, dLegacy]);
  s = await snapshot(token);
  eq(s.gym, { month_count: expected.size, month_target: 20 }, 'custom and legacy gym ids counted; deleted-version ids and other kinds not');
  const before = s.gym.month_count;
  const freshDay = extra.find((d) => !expected.has(d));
  if (freshDay) {
    await entry(freshDay, 'completed', 'ghost_lift');
    eq((await snapshot(token)).gym.month_count, before, 'an id only in a deleted version never counts');
  }
});

test('snapshot: p_shown_quote records quote history (widget source, de-duplicated, validated)', async () => {
  const before = await val(`select count(*)::int from public.zerolife_quote_history where user_id = $1`, [U.A]);
  assert((await snapshot(S.tokens.A, 'g:2.47')).ok, 'snapshot with quote');
  const row = await one(`select quote_id, source, shown_at > now() - interval '1 minute' recent, updated_at is not null upd from public.zerolife_quote_history where user_id = $1 order by shown_at desc limit 1`, [U.A]);
  eq(row, { quote_id: 'g:2.47', source: 'widget', recent: true, upd: true }, 'quote_history row');
  assert((await snapshot(S.tokens.A, 'g:2.47')).ok, 'same quote again');
  eq(await val(`select count(*)::int from public.zerolife_quote_history where user_id = $1`, [U.A]), before + 1, 'same quote within an hour recorded once');
  assert((await snapshot(S.tokens.A, 'q:42')).ok, 'other quote');
  eq(await val(`select count(*)::int from public.zerolife_quote_history where user_id = $1`, [U.A]), before + 2, 'different quote recorded');
  eq(await snapshot(S.tokens.A, 'x'.repeat(65)), { ok: false, error: 'invalid_input' }, 'quote id > 64 chars rejected');
  eq(await snapshot(S.tokens.A, 'bad id; drop'), { ok: false, error: 'invalid_input' }, 'quote id charset enforced');
  const pulled = await as(U.A, () => val(`select public.zerolife_pull('-infinity') as r`));
  assert(pulled.rows.quote_history.some((r) => r.quote_id === 'g:2.47' && r.source === 'widget'), 'widget quote history syncs to the app');
});

test('set_status: writes intended status, idempotent replay, eligibility and input validation', async () => {
  const T = S.T;
  const tok = S.tokens.A;
  const r1 = await setStatus(tok, 'op_1', T, 'walk', 'completed');
  S.model.entries.set(`${T}|walk`, 'completed');
  const m = modelDay(S.model, T);
  eq(r1, { ok: true, activity_id: 'walk', status: 'completed', prev_status: 'pending', day: { e: m.e, c: m.c } }, 'set walk completed');
  const e1 = await one(`select status, source, op_id, completed_at is not null done, updated_at::text u, client_updated_at > now() - interval '1 minute' cua from public.zerolife_routine_entries where user_id = $1 and id = $2`, [U.A, `re:${T}:walk`]);
  eq([e1.status, e1.source, e1.op_id, e1.done, e1.cua], ['completed', 'widget', 'op_1', true, true], 'entry row');

  await sleep(5);
  eq(await setStatus(tok, 'op_1', T, 'walk', 'completed'), r1, 'replay returns the stored result');
  eq(await setStatus(tok, 'op_1', T, 'walk', 'skipped'), r1, 'replay with different args still returns the original result');
  eq(await val(`select updated_at::text from public.zerolife_routine_entries where user_id = $1 and id = $2`, [U.A, `re:${T}:walk`]), e1.u, 'replay wrote nothing');
  eq(await val(`select count(*)::int from public.zerolife_routine_entries where user_id = $1 and local_date = $2 and activity_id = 'walk'`, [U.A, T]), 1, 'one entry row');
  eq(await val(`select count(*)::int from public.zerolife_widget_ops where op_id = 'op_1'`), 1, 'one op row');

  for (const [a, why] of [['nope', 'unknown activity'], ['tmr', 'scheduled for another weekday'], ['cyber', 'removed by the newer version'], ['growth', 'removed by the newer version']]) {
    eq(await setStatus(tok, `op_ne_${a}`, T, a, 'completed'), { ok: false, error: 'not_eligible' }, `not eligible: ${why}`);
  }
  if (dow(T) === 0) eq(await setStatus(tok, 'op_ne_gym', T, 'gym', 'completed'), { ok: false, error: 'not_eligible' }, 'gym on Sunday not eligible');
  eq(await setStatus(tok, 'op_d2', addDays(T, -2), 'walk', 'completed'), { ok: false, error: 'not_eligible' }, 'two days ago rejected');
  eq(await setStatus(tok, 'op_dp1', addDays(T, 1), 'walk', 'completed'), { ok: false, error: 'not_eligible' }, 'tomorrow rejected');
  const y = await setStatus(tok, 'op_y', addDays(T, -1), 'walk', 'completed');
  S.model.entries.set(`${addDays(T, -1)}|walk`, 'completed');
  eq([y.ok, y.prev_status], [true, 'pending'], 'yesterday accepted');

  for (const [op, st, a, d, why] of [
    ['op_bad1', 'not_applicable', 'walk', T, 'not_applicable is not a widget status'],
    ['op_bad2', 'done', 'walk', T, 'unknown status'],
    ['op_bad3', null, 'walk', T, 'null status'],
    ['bad op id', 'completed', 'walk', T, 'op_id charset'],
    ['', 'completed', 'walk', T, 'empty op_id'],
    ['x'.repeat(121), 'completed', 'walk', T, 'op_id length'],
    ['op_bad5', 'completed', 'walk', null, 'null date'],
  ]) {
    eq(await setStatus(tok, op, d, a, st), { ok: false, error: 'invalid_input' }, `invalid input: ${why}`);
  }

  const r2 = await setStatus(tok, 'op_2', T, 'walk', 'skipped');
  S.model.entries.set(`${T}|walk`, 'skipped');
  const m2 = modelDay(S.model, T);
  eq(r2, { ok: true, activity_id: 'walk', status: 'skipped', prev_status: 'completed', day: { e: m2.e, c: m2.c } }, 'set walk skipped');
  eq(await val(`select completed_at from public.zerolife_routine_entries where user_id = $1 and id = $2`, [U.A, `re:${T}:walk`]), null, 'completed_at cleared');
  const s = await snapshot(tok);
  eq([s.routine.last_op.op_id, s.routine.last_op.activity_id, s.routine.last_op.prev_status, s.routine.last_op.new_status], ['op_2', 'walk', 'completed', 'skipped'], 'snapshot last_op');
  eq(s.routine.activities.find((a) => a.id === 'walk').status, 'skipped', 'snapshot reflects the write');
  eq([s.routine.history.e[HIST], s.routine.history.c[HIST]], [m2.e, m2.c], 'history today updated');
});

test('undo: reverts the latest op, idempotent, nothing_to_undo, conflict, cross-device, never touches workouts', async () => {
  const T = S.T;
  const tok = S.tokens.A;
  const completedAt = await val(`select (result->>'status') from public.zerolife_widget_ops where op_id = 'op_2'`);
  eq(completedAt, 'skipped', 'op_2 stored');

  const u1 = await undo(tok, 'u_1', T);
  S.model.entries.set(`${T}|walk`, 'completed');
  let m = modelDay(S.model, T);
  eq(u1, { ok: true, activity_id: 'walk', status: 'completed', day: { e: m.e, c: m.c } }, 'undo op_2 -> completed');
  eq(await val(`select completed_at is not null from public.zerolife_routine_entries where user_id = $1 and id = $2`, [U.A, `re:${T}:walk`]), true, 'completed_at restored');
  eq(await undo(tok, 'u_1', T), u1, 'undo replay returns stored result');
  eq(await undo(tok, 'op_1', T), { ok: false, error: 'invalid_input' }, 'op_id of a set_status op cannot be reused for undo');

  const u2 = await undo(tok, 'u_2', T);
  S.model.entries.set(`${T}|walk`, 'pending');
  m = modelDay(S.model, T);
  eq(u2, { ok: true, activity_id: 'walk', status: 'pending', day: { e: m.e, c: m.c } }, 'undo op_1 -> pending');
  eq(await undo(tok, 'u_3', T), { ok: false, error: 'nothing_to_undo' }, 'nothing left to undo today');
  eq((await snapshot(tok)).routine.last_op, null, 'last_op cleared after undo');
  eq(await undo(tok, 'u_x', addDays(T, -2)), { ok: false, error: 'not_eligible' }, 'undo outside today/yesterday rejected');

  // conflict: the app changed the entry after the widget op
  assert((await setStatus(tok, 'op_3', T, 'sleep8', 'completed')).ok, 'set sleep8');
  await upsert(U.A, 'routine_entries', { id: `re:${T}:sleep8`, local_date: T, activity_id: 'sleep8', status: 'skipped', source: 'app', client_updated_at: new Date(Date.now() + 1000).toISOString() });
  eq(await undo(tok, 'u_4', T), { ok: false, error: 'conflict' }, 'conflict when the entry changed since');
  eq(await val(`select status from public.zerolife_routine_entries where user_id = $1 and id = $2`, [U.A, `re:${T}:sleep8`]), 'skipped', 'conflicting entry untouched');
  S.model.entries.set(`${T}|sleep8`, 'skipped');

  // cross-device undo, and reason restored (read is not_applicable/sick today)
  const tok2 = await pairDevice(U.A, 'iPad');
  S.tokens.A2 = tok2;
  const r = await setStatus(tok2, 'd2_1', T, 'read', 'completed');
  eq([r.ok, r.prev_status], [true, 'not_applicable'], 'second device sets read');
  const u5 = await undo(tok, 'u_5', T);
  eq([u5.ok, u5.activity_id, u5.status], [true, 'read', 'not_applicable'], 'undo from the first device reverts the other device op');
  eq(await one(`select status, reason, note from public.zerolife_routine_entries where user_id = $1 and id = $2`, [U.A, `re:${T}:read`]), { status: 'not_applicable', reason: 'sick', note: 'SECRET-NOTE' }, 'status, reason and note restored');

  // workouts are never touched
  const gymDate = dow(T) === 0 ? addDays(T, -1) : T;
  await upsert(U.A, 'workouts', { id: 'wk1', local_date: gymDate, type: 'push', notes: 'SECRET-WORKOUT', client_updated_at: new Date().toISOString() });
  const g = await setStatus(tok, 'op_4', gymDate, 'gym', 'completed');
  assert(g.ok, `set gym: ${JSON.stringify(g)}`);
  const gs = await snapshot(tok);
  const expGym = new Set([S.lastSunday, gymDate].filter((d) => d >= monthStart(T) && d <= T)).size;
  eq(gs.gym.month_count, expGym, 'gym day counted once (entry + workout)');
  const ug = await undo(tok, 'u_6', gymDate);
  eq([ug.ok, ug.activity_id, ug.status], [true, 'gym', 'pending'], 'undo gym');
  eq(await one(`select deleted_at, notes from public.zerolife_workouts where user_id = $1 and id = 'wk1'`, [U.A]), { deleted_at: null, notes: 'SECRET-WORKOUT' }, 'workout untouched by undo');
  eq((await snapshot(tok)).gym.month_count, expGym, 'workout still counts after undoing the checklist');
});

test('set_status: a device clock running ahead cannot swallow a widget write', async () => {
  const T = S.T;
  const future = new Date(Date.now() + 3600_000).toISOString();
  await upsert(U.A, 'routine_entries', { id: `re:${T}:walk`, local_date: T, activity_id: 'walk', status: 'skipped', source: 'app', client_updated_at: future });
  const r = await setStatus(S.tokens.A, 'op_5', T, 'walk', 'completed');
  eq([r.ok, r.prev_status, r.status], [true, 'skipped', 'completed'], 'widget write accepted');
  const e = await one(`select status, client_updated_at >= $3::timestamptz later from public.zerolife_routine_entries where user_id = $1 and id = $2`, [U.A, `re:${T}:walk`, future]);
  eq(e, { status: 'completed', later: true }, 'entry really updated and stays newest');
  const u = await undo(S.tokens.A, 'u_7', T);
  eq([u.ok, u.status], [true, 'skipped'], 'undo also applies');
});

test('tokens: invalid, revoked and expired tokens rejected; successful calls slide expiry', async () => {
  for (const [t, why] of [[`zlw_${'0'.repeat(64)}`, 'unknown token'], ['garbage', 'bad format'], [null, 'null'], [`zlw_${'A'.repeat(64)}`, 'upper-case hex'], [S.tokens.A + ' ', 'trailing space']]) {
    eq(await snapshot(t), { ok: false, error: 'invalid_token' }, `invalid token: ${why}`);
    eq(await setStatus(t, 'op_t', S.T, 'walk', 'completed'), { ok: false, error: 'invalid_token' }, `set_status invalid token: ${why}`);
    eq(await undo(t, 'op_t', S.T), { ok: false, error: 'invalid_token' }, `undo invalid token: ${why}`);
  }

  const tRev = await pairDevice(U.A, 'Old phone');
  const devRev = await val(`select id from public.zerolife_widget_devices where token_hash = $1`, [sha256(tRev)]);
  const rv = await as(U.A, () => val(`select public.zerolife_revoke_device($1) as r`, [devRev]));
  assert(rv.ok && rv.revoked_at, 'revoke ok');
  eq(await snapshot(tRev), { ok: false, error: 'revoked' }, 'revoked token');
  eq(await setStatus(tRev, 'op_r', S.T, 'walk', 'completed'), { ok: false, error: 'revoked' }, 'revoked token cannot write');
  const rv2 = await as(U.A, () => val(`select public.zerolife_revoke_device($1) as r`, [devRev]));
  eq(rv2.revoked_at, rv.revoked_at, 'revoke is idempotent');
  assert((await as(U.A, () => val(`select public.zerolife_list_devices() as r`))).some((d) => d.id === devRev && d.revoked_at), 'listed as revoked');

  const tExp = await pairDevice(U.A, 'Expired phone');
  await db.query(`update public.zerolife_widget_devices set expires_at = now() - interval '1 second' where token_hash = $1`, [sha256(tExp)]);
  eq(await snapshot(tExp), { ok: false, error: 'expired' }, 'expired token');

  const tSlide = await pairDevice(U.A, 'Sliding phone');
  await db.query(`update public.zerolife_widget_devices set expires_at = now() + interval '1 day', last_seen_at = null where token_hash = $1`, [sha256(tSlide)]);
  const s = await snapshot(tSlide);
  assert(s.ok, 'call ok');
  const d = await one(`select expires_at > now() + interval '89 days' slid, last_seen_at is not null seen from public.zerolife_widget_devices where token_hash = $1`, [sha256(tSlide)]);
  eq(d, { slid: true, seen: true }, 'expiry slid to now() + 90 days');
});

test('tokens: 240 calls per device per rolling hour', async () => {
  const tok = await pairDevice(U.A, 'Busy phone');
  const h = sha256(tok);
  await db.query(`update public.zerolife_widget_devices set recent_calls = array(select now() - make_interval(secs => g) from generate_series(1, 239) g) where token_hash = $1`, [h]);
  assert((await undo(tok, 'rl_1', S.T)).error !== 'rate_limited', '240th call accepted');
  eq(await val(`select cardinality(recent_calls) from public.zerolife_widget_devices where token_hash = $1`, [h]), 240, '240 calls recorded');
  eq(await snapshot(tok), { ok: false, error: 'rate_limited' }, '241st call within the hour rejected');
  eq(await setStatus(tok, 'rl_2', S.T, 'walk', 'completed'), { ok: false, error: 'rate_limited' }, 'writes rate limited too');
  eq(await val(`select cardinality(recent_calls) from public.zerolife_widget_devices where token_hash = $1`, [h]), 240, 'rejected calls are not counted');
  // Roll the window: all recorded calls are now older than one hour.
  await db.query(`update public.zerolife_widget_devices set recent_calls = array(select now() - interval '61 minutes' - make_interval(secs => g) from generate_series(1, 240) g) where token_hash = $1`, [h]);
  assert((await snapshot(tok)).ok, 'accepted again once the hour has rolled');
  eq(await val(`select cardinality(recent_calls) from public.zerolife_widget_devices where token_hash = $1`, [h]), 1, 'old calls pruned from the window');

  // black-box: a fresh device really hits the limit through the RPC itself
  const tok2 = await pairDevice(U.A, 'Loop phone');
  let firstReject = null;
  for (let i = 1; i <= 241; i++) {
    const r = await undo(tok2, `loop_${i}`, addDays(S.T, -5)); // cheap path: not_eligible after auth
    if (r.error === 'rate_limited') {
      firstReject = i;
      break;
    }
  }
  eq(firstReject, 241, 'black-box: call 241 is the first rate-limited one');
});

test('snapshot: time zone from settings (server clock), invalid zone and malformed settings fall back safely', async () => {
  const D = U.D;
  const zone = 'Pacific/Kiritimati';
  await upsert(D, 'settings', { id: 'main', data: { displayName: 'D', timezone: zone }, client_updated_at: new Date().toISOString() });
  const tok = await pairDevice(D, 'D phone');
  const before = await val(`select (now() at time zone '${zone}')::date::text`);
  const s = await snapshot(tok);
  const after = await val(`select (now() at time zone '${zone}')::date::text`);
  eq(s.tz, zone, 'tz from settings');
  assert(s.date === before || s.date === after, `date in ${zone}`);

  await upsert(D, 'settings', {
    id: 'main',
    data: { displayName: 42, timezone: 'Not/AZone', streakThreshold: 'high', office: 'x', widget: 'x', quotes: { mode: 'weird', categories: 'nope' }, gym: { monthlyTarget: 'many' }, weightGoal: { mode: 'up', startKg: '85' } },
    client_updated_at: new Date(Date.now() + 1000).toISOString(),
  });
  const s2 = await snapshot(tok);
  assert(s2.ok, 'malformed settings never break the snapshot');
  eq([s2.tz, s2.name, s2.routine.streak_threshold, s2.routine.office, s2.quotes, s2.gym.month_target, s2.weight.mode, s2.weight.start_kg],
    [TZ, '', 0.75, { start: '10:30', end: '18:30', enabled: true }, { mode: 'mixed', categories: [], hidden: [], custom: [] }, null, null, null], 'safe defaults');
  eq(s2.date, await val(`select (now() at time zone '${TZ}')::date::text`), 'fallback zone used for the date');
});

test('vacation today: e = 0, no activities, set_status not eligible', async () => {
  const C = U.C;
  const T = S.T;
  await upsert(C, 'settings', { id: 'main', data: { displayName: 'C', timezone: TZ } });
  await upsert(C, 'routine_versions', { id: 'rv:c', effective_from: addDays(T, -5), activities: DEFAULT_ACTS });
  await upsert(C, 'vacations', { id: 'vc', start_date: addDays(T, -1), end_date: addDays(T, 1) });
  const tok = await pairDevice(C, 'C phone');
  const s = await snapshot(tok);
  eq([s.routine.vacation, s.routine.activities], [true, []], 'vacation flag and no activities');
  eq(s.routine.history.e.slice(-2), [0, 0], 'vacation days have e = 0');
  eq(s.routine.history.e[HIST - 2], dow(addDays(T, -2)) === 0 ? 7 : 8, 'day before the vacation is normal');
  eq(await setStatus(tok, 'c_1', T, 'walk', 'completed'), { ok: false, error: 'not_eligible' }, 'nothing eligible on vacation');
});

test('housekeeping: widget ops older than 90 days are pruned by the snapshot', async () => {
  await db.query(`update public.zerolife_widget_ops set created_at = now() - interval '91 days' where op_id = 'op_y'`);
  const n0 = await val(`select count(*)::int from public.zerolife_widget_ops where user_id = $1`, [U.A]);
  await snapshot(S.tokens.A);
  eq(await val(`select count(*)::int from public.zerolife_widget_ops where user_id = $1`, [U.A]), n0 - 1, 'one old op pruned');
});

test('undo: p_target_op_id reverts exactly that op (cross-device); wrong/undone targets; null path unchanged', async () => {
  const H = U.H;
  const T = S.T;
  await upsert(H, 'settings', { id: 'main', data: { displayName: 'H', timezone: TZ } });
  await upsert(H, 'routine_versions', { id: 'rv:h', effective_from: addDays(T, -5), activities: DEFAULT_ACTS });
  const h1 = await pairDevice(H, 'H phone');
  const h2 = await pairDevice(H, 'H tablet');
  S.tokens.H1 = h1;
  S.tokens.H2 = h2;
  const status = (a) => val(`select status from public.zerolife_routine_entries where user_id = $1 and id = $2`, [H, `re:${T}:${a}`]);

  // Older tap on device 1, newer tap on device 2.
  assert((await setStatus(h1, 'h1_a', T, 'walk', 'completed')).ok, 'h1 walk');
  assert((await setStatus(h2, 'h2_a', T, 'sleep8', 'completed')).ok, 'h2 sleep8');

  // Device 2 undoes device 1's older op explicitly: walk reverts, sleep8 (the latest op) does not.
  const u1 = await undo(h2, 'h2_u1', T, 'h1_a');
  eq([u1.ok, u1.activity_id, u1.status], [true, 'walk', 'pending'], 'targeted undo of the older op on another device');
  eq([await status('walk'), await status('sleep8')], ['pending', 'completed'], 'only the targeted entry reverted');
  eq(await val(`select undone_at is not null from public.zerolife_widget_ops where op_id = 'h1_a'`), true, 'target marked undone');
  eq(await val(`select o.undo_of = t.id from public.zerolife_widget_ops o, public.zerolife_widget_ops t where o.op_id = 'h2_u1' and t.op_id = 'h1_a'`), true, 'undo op records its target');
  eq(await undo(h2, 'h2_u1', T, 'h1_a'), u1, 'targeted undo replay returns the stored result');

  for (const [op, target, date, why] of [
    ['h2_u2', 'h1_a', T, 'already undone'],
    ['h2_u3', 'nope_zz', T, 'unknown op id'],
    ['h2_u4', 'h2_u1', T, 'an undo op is not a set_status op'],
    ['h2_u5', 'h2_a', addDays(T, -1), 'op of another date'],
    ['h2_u6', 'op_3', T, "another user's op (user A has an un-undone op_3 today)"],
  ]) {
    eq(await undo(h2, op, date, target), { ok: false, error: 'nothing_to_undo' }, `nothing_to_undo: ${why}`);
  }
  eq(await val(`select count(*)::int from public.zerolife_widget_ops where user_id = $1 and op_id = 'op_3' and undone_at is null`, [U.A]), 1, "A's op untouched");
  eq(await undo(h2, 'h2_u7', T, 'bad id'), { ok: false, error: 'invalid_input' }, 'target op id validated');
  eq(await undo(h2, 'h2_u8', T, 'x'.repeat(121)), { ok: false, error: 'invalid_input' }, 'target op id length validated');
  eq(await status('sleep8'), 'completed', 'failed targeted undos changed nothing');

  // Null path unchanged: omitted (3-arg call) and explicit null both take the latest un-undone op.
  assert((await setStatus(h1, 'h1_c', T, 'explore', 'completed')).ok, 'h1 explore');
  assert((await setStatus(h2, 'h2_b', T, 'bedtime', 'completed')).ok, 'h2 bedtime');
  const n1 = await undo(h1, 'h1_u1', T);
  eq([n1.ok, n1.activity_id, n1.status], [true, 'bedtime', 'pending'], 'omitted target: latest op (other device) reverted');
  const n2 = await undo(h1, 'h1_u2', T, null);
  eq([n2.ok, n2.activity_id, n2.status], [true, 'explore', 'pending'], 'explicit null target: next latest op reverted');
  const n3 = await undo(h1, 'h1_u3', T, null);
  eq([n3.ok, n3.activity_id, n3.status], [true, 'sleep8', 'pending'], 'then the remaining op');
  eq(await undo(h1, 'h1_u4', T), { ok: false, error: 'nothing_to_undo' }, 'nothing left');

  // Conflict check still applies to targeted undo.
  assert((await setStatus(h1, 'h1_d', T, 'read', 'completed')).ok, 'h1 read');
  await upsert(H, 'routine_entries', { id: `re:${T}:read`, local_date: T, activity_id: 'read', status: 'skipped', source: 'app', client_updated_at: new Date(Date.now() + 1000).toISOString() });
  eq(await undo(h2, 'h2_u9', T, 'h1_d'), { ok: false, error: 'conflict' }, 'targeted undo conflicts when the entry changed since');
  eq(await status('read'), 'skipped', 'conflicting entry untouched');
  eq(await val(`select undone_at from public.zerolife_widget_ops where op_id = 'h1_d'`), null, 'conflicted op stays un-undone');
});

test('unpair: the widget revokes only its own device; the token stops working', async () => {
  const H = U.H;
  const spare = await pairDevice(H, 'H spare');
  const h = sha256(spare);
  eq(await unpair(spare), { ok: true }, 'unpair ok');
  const row = await one(`select revoked_at is not null revoked, cardinality(recent_calls) calls from public.zerolife_widget_devices where token_hash = $1`, [h]);
  eq(row, { revoked: true, calls: 1 }, 'device revoked; the call counted against the rate limit');
  eq(await snapshot(spare), { ok: false, error: 'revoked' }, 'token no longer works for snapshot');
  eq(await setStatus(spare, 'sp_1', S.T, 'walk', 'completed'), { ok: false, error: 'revoked' }, 'token no longer works for set_status');
  eq(await unpair(spare), { ok: false, error: 'revoked' }, 'repeat unpair is refused');
  assert((await snapshot(S.tokens.H1)).ok && (await snapshot(S.tokens.H2)).ok, "the user's other devices still work");
  const list = await as(H, () => val(`select public.zerolife_list_devices() as r`));
  eq(list.map((d) => [d.name, d.revoked_at !== null]).sort(), [['H phone', false], ['H spare', true], ['H tablet', false]], 'only the calling device is revoked');
  eq(await unpair(`zlw_${'f'.repeat(64)}`), { ok: false, error: 'invalid_token' }, 'unknown token');
  eq(await unpair(null), { ok: false, error: 'invalid_token' }, 'null token');

  const busy = await pairDevice(H, 'H busy');
  await db.query(`update public.zerolife_widget_devices set recent_calls = array(select now() - make_interval(secs => g) from generate_series(1, 240) g) where token_hash = $1`, [sha256(busy)]);
  eq(await unpair(busy), { ok: false, error: 'rate_limited' }, 'unpair is rate limited like every token call');
  eq(await val(`select revoked_at from public.zerolife_widget_devices where token_hash = $1`, [sha256(busy)]), null, 'rate-limited unpair changed nothing');
});

test('snapshot: custom quotes are sanitised (objects with string t, clipped, max 200)', async () => {
  const Q = U.Q;
  let cua = Date.now();
  const setCustom = (custom) => {
    cua += 1000;
    const data = { displayName: 'Q', timezone: TZ, quotes: { mode: 'custom', categories: [], hidden: [], favorites: ['SECRET-FAV'] } };
    if (custom !== undefined) data.quotes.custom = custom;
    return upsert(Q, 'settings', { id: 'main', data, client_updated_at: new Date(cua).toISOString() });
  };
  await setCustom([
    { id: 'c1', t: 'Stay hard', c: 'discipline' },
    { id: 'c2', t: 'No category' },
    'a string item',
    42,
    null,
    ['nested'],
    { id: 'c3' },
    { id: 'c4', t: 42 },
    { id: 'c5', t: '   ' },
    { id: 'x'.repeat(100), t: 'y'.repeat(500), c: 'z'.repeat(50) },
    { id: { nested: 1 }, t: 'Odd id' },
    { id: 7, t: 'Numeric id', c: 5 },
    { id: 'c6', t: 'Extra keys dropped', c: 'misc', secret: 'SECRET-EXTRA', a: 'b' },
  ]);
  const tok = await pairDevice(Q, 'Q phone');
  let s = await snapshot(tok);
  eq(
    s.quotes,
    {
      mode: 'custom',
      categories: [],
      hidden: [],
      custom: [
        { id: 'c1', t: 'Stay hard', c: 'discipline' },
        { id: 'c2', t: 'No category', c: 'custom' },
        { id: 'x'.repeat(64), t: 'y'.repeat(280), c: 'z'.repeat(32) },
        { id: null, t: 'Odd id', c: 'custom' },
        { id: '7', t: 'Numeric id', c: 'custom' },
        { id: 'c6', t: 'Extra keys dropped', c: 'misc' },
      ],
    },
    'valid items kept in order, malformed dropped, oversize clipped',
  );
  assert(!JSON.stringify(s).includes('SECRET'), 'extra keys and favourites never sent');

  await setCustom(Array.from({ length: 250 }, (_, i) => ({ id: `k${i}`, t: `Quote ${i}` })));
  s = await snapshot(tok);
  eq([s.quotes.custom.length, s.quotes.custom[0].id, s.quotes.custom[199].id], [200, 'k0', 'k199'], 'at most 200 items, first ones kept');

  await setCustom('not an array');
  eq((await snapshot(tok)).quotes.custom, [], 'malformed custom -> []');
  await setCustom(undefined);
  eq((await snapshot(tok)).quotes.custom, [], 'absent custom -> []');
  await setCustom([{ t: 'ok' }, ...Array.from({ length: 300 }, () => 'junk')]);
  eq((await snapshot(tok)).quotes.custom, [{ id: null, t: 'ok', c: 'custom' }], 'junk items do not count towards the limit');
});

test('hardening: quotes.categories / quotes.hidden keep only trimmed strings, clipped and capped', async () => {
  const R = U.R;
  let cua = Date.now();
  const setQuotes = (categories, hidden) => {
    cua += 1000;
    const quotes = { mode: 'mixed', custom: [] };
    if (categories !== undefined) quotes.categories = categories;
    if (hidden !== undefined) quotes.hidden = hidden;
    return upsert(R, 'settings', { id: 'main', data: { displayName: 'R', timezone: TZ, quotes }, client_updated_at: new Date(cua).toISOString() });
  };
  await setQuotes(
    ['discipline', { nested: { deep: 'NESTED-LEAK' } }, ['NESTED-ARRAY'], 42, null, true, '  spaced  ', 'c'.repeat(60), '', '   '],
    ['q:1', { id: 'NESTED-LEAK' }, ['q:2'], 7, '  q:3 ', 'h'.repeat(100)],
  );
  const tok = await pairDevice(R, 'R phone');
  S.tokens.R = tok;
  let s = await snapshot(tok);
  eq(s.quotes.categories, ['discipline', 'spaced', 'c'.repeat(40)], 'categories: strings only, trimmed, clipped to 40, blanks dropped');
  eq(s.quotes.hidden, ['q:1', 'q:3', 'h'.repeat(64)], 'hidden: strings only, trimmed, clipped to 64');
  assert(!/NESTED/.test(JSON.stringify(s)), 'no nested JSON reaches the widget');

  await setQuotes(
    [{ x: 1 }, ...Array.from({ length: 80 }, (_, i) => `cat${i}`)],
    [[1], ...Array.from({ length: 1500 }, (_, i) => `q:${i}`)],
  );
  s = await snapshot(tok);
  eq([s.quotes.categories.length, s.quotes.categories[0], s.quotes.categories[49]], [50, 'cat0', 'cat49'], 'at most 50 categories (first ones, non-strings not counted)');
  eq([s.quotes.hidden.length, s.quotes.hidden[0], s.quotes.hidden[999]], [1000, 'q:0', 'q:999'], 'at most 1000 hidden ids');

  await setQuotes({ a: 'NESTED-LEAK' }, 'q:1');
  s = await snapshot(tok);
  eq([s.quotes.categories, s.quotes.hidden], [[], []], 'not an array -> []');
  await setQuotes(undefined, undefined);
  s = await snapshot(tok);
  eq([s.quotes.categories, s.quotes.hidden], [[], []], 'absent -> []');
});

test('hardening: activity ids must be 1..64 chars without control characters (invalid_activity, never an exception)', async () => {
  const R = U.R;
  const T = S.T;
  const id64 = 'a'.repeat(64);
  const id65 = 'b'.repeat(65);
  const id107 = 'c'.repeat(107); // used to overflow the 120-char entry id and raise (HTTP 500)
  await upsert(R, 'routine_versions', {
    id: 'rv:r',
    effective_from: addDays(T, -3),
    activities: [act('walk'), act(id64), act(id65), act(id107)],
    client_updated_at: new Date().toISOString(),
  });
  const tok = S.tokens.R;
  for (const [a, why] of [
    ['x'.repeat(200), '200 chars'],
    [id107, '107 chars, scheduled in the routine'],
    [id65, '65 chars, scheduled in the routine'],
    ['wa\u0007lk', 'control character'],
    ['walk\n', 'trailing newline'],
    ['', 'empty'],
    [null, 'null'],
  ]) {
    eq(await setStatus(tok, `ia_${a === null ? 'null' : a.length}`, T, a, 'completed'), { ok: false, error: 'invalid_activity' }, `invalid_activity: ${why}`);
  }
  eq(await setStatus(tok, 'bad op id', T, 'x'.repeat(200), 'completed'), { ok: false, error: 'invalid_input' }, 'op_id / date / status problems are reported first');
  eq(await val(`select count(*)::int from public.zerolife_routine_entries where user_id = $1`, [R]), 0, 'nothing written');
  eq(await val(`select count(*)::int from public.zerolife_widget_ops where user_id = $1`, [R]), 0, 'no op recorded');

  const ok = await setStatus(tok, 'ia_ok', T, id64, 'completed');
  eq([ok.ok, ok.activity_id, ok.status], [true, id64, 'completed'], '64-char activity id accepted');
  eq(await val(`select char_length(id) from public.zerolife_routine_entries where user_id = $1 and activity_id = $2`, [R, id64]), 78, 'entry id re:<date>:<64 chars> = 78 chars');
  const u = await undo(tok, 'ia_undo', T, 'ia_ok');
  eq([u.ok, u.status], [true, 'pending'], 'undo rebuilds the entry id from the stored op safely');
  eq(await setStatus(tok, 'ia_walk', T, 'nope', 'completed'), { ok: false, error: 'not_eligible' }, 'valid but unscheduled id is still not_eligible');
});

/* ═════════════════════════════ V2 (docs/V2_CONTRACTS.md §B–§E, §H) ═════════════════════════════ */

test('v2 migration: additive statements only; existing signatures unchanged', async () => {
  const file = readdirSync(MIGRATIONS_DIR).find((f) => f.includes('_zerolife_v2'));
  assert(file, 'v2 migration present');
  const raw = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8').replace(/--.*$/gm, '');
  const outer = raw.replace(/\$\$[\s\S]*?\$\$/g, () => '<body>');
  const stmts = outer
    .split(';')
    .map((x) => x.trim().replace(/\s+/g, ' ').toLowerCase())
    .filter(Boolean);
  assert(stmts.length >= 40, 'statements parsed');
  const allowed = /^(create or replace function |revoke |grant |alter table public\.zerolife_\w+ add column if not exists |create table if not exists public\.zerolife_widget_\w+ \(|create index if not exists |do <body>$)/;
  for (const st of stmts) assert(allowed.test(st), `statement kind not allowed in the v2 migration: "${st.slice(0, 80)}"`);
  assert(!/\b(drop|truncate)\b/i.test(raw), 'no DROP / TRUNCATE anywhere (bodies included)');
  assert(!/\bdelete\s+from\b/i.test(outer), 'no DELETE outside function bodies');
  const sigs = (await q(
    `select p.oid::regprocedure::text sig from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname like 'zerolife\\_%' order by 1`,
  )).map((r) => r.sig);
  eq(sigs, [
    'zerolife_create_integration_code(text,text)',
    'zerolife_create_pairing_code(text)',
    'zerolife_delete_my_data()',
    'zerolife_list_devices()',
    'zerolife_pair_device(text,text)',
    'zerolife_pull(timestamp with time zone)',
    'zerolife_revoke_device(uuid)',
    'zerolife_shortcut_log(text,text,text,jsonb,date)',
    'zerolife_shortcut_overview(text)',
    'zerolife_shortcut_reminders(text)',
    'zerolife_widget_set_status(text,text,date,text,text)',
    'zerolife_widget_snapshot(text,text)',
    'zerolife_widget_snapshot_v2(text,text,text[])',
    'zerolife_widget_undo(text,text,date,text)',
    'zerolife_widget_unpair(text)',
  ], 'public API: v1 signatures unchanged (one overload each) + the five v2 functions');
  const auth = await val(`select string_agg(p.oid::regprocedure::text, ' | ') from pg_proc p where p.proname = 'widget_auth'`);
  eq(auth, 'zerolife_private.widget_auth(text)', 'widget_auth keeps its signature');
});

test('v2 schema: quote_history.tags check, expenses.is_refund, recurring anchor_day, server-only tables', async () => {
  const M = U.M;
  const nowIso = new Date().toISOString();
  const qh = (id, tags) => upsert(M, 'quote_history', { id, quote_id: 'q:1', source: 'app', shown_at: '2026-01-01T00:00:00Z', tags, client_updated_at: nowIso });
  await qh('t:ok12', Array.from({ length: 12 }, (_, i) => `tag_${i}`));
  await qh('t:ok32', ['x'.repeat(32), 'normal']);
  await qh('t:empty', []);
  await qh('t:null', null);
  eq(await val(`select tags::text from public.zerolife_quote_history where user_id = $1 and id = 't:empty'`, [M]), '{}', 'empty array stored');
  const bad = [
    ['13 entries', Array.from({ length: 13 }, (_, i) => `t${i}`)],
    ['33-char entry', ['x'.repeat(33)]],
    ['NULL entry', ['normal', null]],
    ['separator smuggled into a long entry', ['a'.repeat(20) + '\u0001' + 'b'.repeat(19)]],
    ['two-dimensional', [['a', 'b'], ['c', 'd']]],
  ];
  for (const [what, tags] of bad) {
    await expectError(() => qh(`t:bad`, tags), /zerolife_quote_history_tags_check/, `tags rejected: ${what}`);
  }
  await upsert(M, 'expenses', { id: 'mx1', local_date: S.T, amount_minor: 100, category_id: 'cat_food', client_updated_at: nowIso });
  eq(await val(`select is_refund from public.zerolife_expenses where user_id = $1 and id = 'mx1'`, [M]), false, 'is_refund defaults to false');
  await expectError(
    () => upsert(M, 'expenses', { id: 'mx2', local_date: S.T, amount_minor: -100, is_refund: true, category_id: 'cat_food', client_updated_at: nowIso }),
    /zerolife_expenses_amount_minor_check/,
    'refund amounts stay positive',
  );
  const rec = (id, anchor_day) => upsert(M, 'recurring_expenses', { id, name: 'Rent', amount_minor: 1000, category_id: 'cat_bills', cadence: 'monthly', next_date: S.T, anchor_day, client_updated_at: nowIso });
  await rec('r31', 31);
  await rec('r1', 1);
  await rec('rnull', null);
  await expectError(() => rec('r0', 0), /anchor_day_check/, 'anchor_day 0 rejected');
  await expectError(() => rec('r32', 32), /anchor_day_check/, 'anchor_day 32 rejected');
  for (const t of ['widget_counters', 'widget_shortcut_ops', 'widget_reminder_log']) {
    const meta = await one(`select c.relrowsecurity rls, (select count(*)::int from pg_policies p where p.tablename = c.relname) pol from pg_class c where c.oid = $1::regclass`, [`public.zerolife_${t}`]);
    eq(meta, { rls: true, pol: 0 }, `${t}: RLS on, no policies`);
  }
  const kinds = await q(`select table_name, column_default, is_nullable from information_schema.columns where table_schema = 'public' and column_name = 'kind' and table_name in ('zerolife_widget_devices', 'zerolife_widget_pairing_codes') order by 1`);
  eq(kinds.map((k) => [k.table_name, k.column_default, k.is_nullable]), [
    ['zerolife_widget_devices', "'widget'::text", 'NO'],
    ['zerolife_widget_pairing_codes', "'widget'::text", 'NO'],
  ], 'kind columns (not null, default widget)');
});

test('integration codes: kind on codes and devices, list_devices shows kind, kinds do not replace each other', async () => {
  const S1 = U.S1;
  await upsert(S1, 'settings', {
    id: 'main',
    data: {
      displayName: 'S1', timezone: TZ, currency: 'INR',
      weightGoal: { mode: 'gain', startKg: 60, targetKg: 80 },
      gym: { monthlyTarget: 20 }, water: { dailyMl: 2000 },
      reading: { dailyPages: 10, primaryBookId: 'bk1' },
      widget: { hideWeight: false, hideExpenses: false, hideReadingTitle: false },
    },
    client_updated_at: future(),
  });
  const c1 = await createIntegration(S1, 'shortcuts', 'My Shortcuts');
  assert(c1.ok && c1.kind === 'shortcuts' && /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(c1.code), `shortcuts code: ${JSON.stringify(c1)}`);
  const cw = await createCode(S1, 'S1 widget');
  eq(Object.keys(cw).sort(), ['code', 'expires_at', 'ok'], 'v1 create_pairing_code response unchanged');
  eq(await val(`select string_agg(kind, ',' order by kind) from public.zerolife_widget_pairing_codes where user_id = $1 and used_at is null`, [S1]), 'shortcuts,widget', 'a widget code does not replace an unused shortcuts code');
  const c2 = await createIntegration(S1, 'shortcuts', 'My Shortcuts');
  eq(await val(`select count(*)::int from public.zerolife_widget_pairing_codes where user_id = $1 and used_at is null and kind = 'shortcuts'`, [S1]), 1, 'a new shortcuts code replaces the unused shortcuts code');
  const p = await pair(c2.code);
  eq([p.ok, p.kind, /^zlw_[0-9a-f]{64}$/.test(p.token)], [true, 'shortcuts', true], 'pairing a shortcuts code');
  eq(await one(`select kind, name from public.zerolife_widget_devices where id = $1`, [p.device_id]), { kind: 'shortcuts', name: 'My Shortcuts' }, 'device row carries the kind');
  const pw = await pair(cw.code);
  eq([pw.ok, pw.kind], [true, 'widget'], 'v1 code pairs a widget device');
  const c3 = await createIntegration(S1, 'shortcuts');
  const p3 = await pair(c3.code);
  eq(await val(`select name from public.zerolife_widget_devices where id = $1`, [p3.device_id]), 'Shortcuts', 'default name for a shortcuts device');
  const cw2 = await createIntegration(S1, 'widget', 'Via integration');
  eq([cw2.ok, cw2.kind], [true, 'widget'], 'create_integration_code also creates widget codes');
  eq(await createIntegration(S1, 'other'), { ok: false, error: 'invalid_input' }, 'unknown kind');
  eq(await createIntegration(S1, null), { ok: false, error: 'invalid_input' }, 'null kind');
  eq(await createIntegration(S1, 'shortcuts', 'bad\u0007name'), { ok: false, error: 'invalid_input' }, 'control characters in name');
  eq(await createIntegration(S1, 'shortcuts', 'x'.repeat(101)), { ok: false, error: 'invalid_input' }, 'over-long name');
  await expectError(() => as('anon', () => q(`select public.zerolife_create_integration_code('shortcuts', 'x')`)), /permission denied/, 'anon cannot create integration codes');
  const list = await as(S1, () => val(`select public.zerolife_list_devices() as r`));
  eq(list.map((d) => d.kind).sort(), ['shortcuts', 'shortcuts', 'widget'], 'list_devices returns kind');
  S.tokens.S1 = p.token;
  S.tokens.S1b = p3.token;
  S.tokens.S1w = pw.token;
});

test('scope: each kind calls only its own RPCs (wrong_scope); wrong-scope calls are not counted', async () => {
  const T = S.T;
  const sc = S.tokens.S1;
  const wt = S.tokens.S1w;
  const state = (tok) => one(`select cardinality(recent_calls) n, expires_at, last_seen_at from public.zerolife_widget_devices where token_hash = $1`, [sha256(tok)]);
  const scBefore = await state(sc);
  const WS = { ok: false, error: 'wrong_scope' };
  eq(await snapshot(sc), WS, 'snapshot v1 rejects a shortcuts token');
  eq(await snapshot2(sc), WS, 'snapshot v2 rejects a shortcuts token');
  eq(await setStatus(sc, 'ws_1', T, 'walk', 'completed'), WS, 'set_status rejects a shortcuts token');
  eq(await undo(sc, 'ws_2', T), WS, 'undo (3 args) rejects a shortcuts token');
  eq(await undo(sc, 'ws_3', T, 'ws_1'), WS, 'undo (4 args) rejects a shortcuts token');
  eq(await state(sc), scBefore, 'wrong-scope calls neither count against the rate limit nor renew the device');
  const wtBefore = await state(wt);
  eq(await slog(wt, 'ws_4', 'water', { ml: 250 }), WS, 'shortcut_log rejects a widget token');
  eq(await overview(wt), WS, 'shortcut_overview rejects a widget token');
  eq(await reminders(wt), WS, 'shortcut_reminders rejects a widget token');
  eq(await state(wt), wtBefore, 'widget device untouched');
  eq(await val(`select count(*)::int from public.zerolife_water_logs where user_id = $1`, [U.S1]), 0, 'nothing written');
  for (const fn of [(t) => slog(t, 'ws_5', 'water', { ml: 1 }), overview, reminders, (t) => snapshot2(t)]) {
    eq(await fn('zlw_' + '0'.repeat(64)), { ok: false, error: 'invalid_token' }, 'unknown token');
    eq(await fn('not-a-token'), { ok: false, error: 'invalid_token' }, 'malformed token');
  }
  eq(await state(sc), scBefore, 'shortcuts device still untouched');
});

test('snapshot v2: v1 payload + data_version, quotes.current and quotes.engine; pick recorded in the ring', async () => {
  const K = U.K;
  await upsert(K, 'settings', { id: 'main', data: { displayName: 'K', timezone: TZ, quotes: { mode: 'gita', engine: { contextual: false, minRotateMin: 30, maxRotateMin: 90 } } }, client_updated_at: future() });
  const tok = await pairDevice(K, 'K phone');
  S.tokens.K = tok;
  const strip = (x) => {
    const c = JSON.parse(JSON.stringify(x));
    delete c.server_time;
    delete c.device.expires_at;
    return c;
  };
  const v1 = await snapshot(tok);
  const v2 = await snapshot2(tok);
  const base = strip(v2);
  delete base.data_version;
  delete base.quotes.current;
  delete base.quotes.engine;
  eq(base, strip(v1), 'v2 = the v1 payload plus the additions');
  eq([v2.data_version, v2.quotes.current, v2.quotes.engine], [2, null, { contextual: false, min_rotate_min: 30, max_rotate_min: 90 }], 'v2 additions');

  const r = await snapshot2(tok, 'g:2.47', ['missed_gym', 'short_sleep']);
  eq([r.quotes.current.id, r.quotes.current.tags, r.quotes.current.source], ['g:2.47', ['missed_gym', 'short_sleep'], 'widget'], 'current = the pick just recorded');
  const row = await one(`select id, quote_id, tags::text tags, source from public.zerolife_quote_history where user_id = $1`, [K]);
  eq(row, { id: 'qh:widget:0', quote_id: 'g:2.47', tags: '{missed_gym,short_sleep}', source: 'widget' }, 'written to ring slot 0 with its tags');
  const shownAt = r.quotes.current.shown_at;
  await sleep(5);
  const again = await snapshot2(tok, 'g:2.47', ['normal']);
  eq([again.quotes.current.shown_at, again.quotes.current.tags], [shownAt, ['missed_gym', 'short_sleep']], 'reporting the current quote again writes nothing (rotation not moved)');
  eq(await val(`select value::int from public.zerolife_widget_counters where user_id = $1 and name = 'quote_widget'`, [K]), 0, 'counter unchanged');

  const II = { ok: false, error: 'invalid_input' };
  eq(await snapshot2(tok, 'q:1', Array.from({ length: 13 }, () => 'normal')), II, 'more than 12 tags');
  eq(await snapshot2(tok, 'q:1', ['normal', 'made_up']), II, 'tag outside the vocabulary');
  eq(await snapshot2(tok, 'q:1', ['normal', null]), II, 'NULL tag');
  eq(await snapshot2(tok, 'bad id;', null), II, 'quote id charset');
  eq(await snapshot2(tok, 'x'.repeat(65), null), II, 'quote id length');
  eq(await val(`select count(*)::int from public.zerolife_quote_history where user_id = $1`, [K]), 1, 'rejected calls wrote nothing');

  // quotes.current: newest non-deleted row of any source in the last 24 h, valid id, clean tags.
  await db.query(`update public.zerolife_quote_history set shown_at = now() - interval '10 minutes' where user_id = $1 and id = 'qh:widget:0'`, [K]);
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  const nowIso = new Date().toISOString();
  const appRow = (id, quote_id, shown_at, extra = {}) => upsert(K, 'quote_history', { id, quote_id, source: 'app', shown_at, client_updated_at: nowIso, ...extra });
  await appRow('qh:app:1', 'q:9', at(-60000), { tags: ['all_done', 'bogus', 'all_done', 'normal'] });
  let cur = (await snapshot2(tok)).quotes.current;
  eq([cur.id, cur.tags, cur.source], ['q:9', ['all_done', 'normal'], 'app'], 'app row is current; tags filtered to the vocabulary and de-duplicated');
  await appRow('qh:app:2', 'bad id!', at(-30000));
  await appRow('qh:app:3', 'q:10', at(-20000), { deleted_at: nowIso });
  await appRow('qh:app:4', 'q:11', at(3600 * 1000));
  cur = (await snapshot2(tok)).quotes.current;
  eq(cur.id, 'q:9', 'unsafe ids, tombstones and rows dated in the future are not current');
  const pick = await snapshot2(tok, 'q:12');
  eq([pick.quotes.current.id, pick.quotes.current.tags], ['q:12', null], 'a new pick without tags (null = no context)');
  eq(await val(`select id from public.zerolife_quote_history where user_id = $1 and quote_id = 'q:12'`, [K]), 'qh:widget:1', 'next ring slot');

  // v1 writes into the same bounded ring (no more unbounded qh:w:<uuid> rows).
  assert((await snapshot(tok, 'q:77')).ok, 'v1 snapshot with a quote');
  eq(await one(`select id, tags from public.zerolife_quote_history where user_id = $1 and quote_id = 'q:77'`, [K]), { id: 'qh:widget:2', tags: null }, 'v1 pick in ring slot 2, tags null');
  eq(await val(`select count(*)::int from public.zerolife_quote_history where user_id = $1 and id like 'qh:w:%'`, [K]), 0, 'no unbounded v1 ids');

  await db.query(`update public.zerolife_quote_history set shown_at = now() - interval '25 hours' where user_id = $1 and shown_at <= now() + interval '5 minutes'`, [K]);
  eq((await snapshot2(tok)).quotes.current, null, 'nothing shown in the last 24 h -> current null');

  // quotes.engine sanitising.
  const engineFor = async (engine) => {
    await upsert(K, 'settings', { id: 'main', data: { displayName: 'K', timezone: TZ, quotes: { mode: 'gita', engine } }, client_updated_at: future() });
    return (await snapshot2(tok)).quotes.engine;
  };
  eq(await engineFor({ contextual: 'yes', minRotateMin: -5, maxRotateMin: 'x' }), { contextual: true, min_rotate_min: 1, max_rotate_min: 120 }, 'non-boolean / out-of-range / non-numeric values');
  eq(await engineFor({ minRotateMin: 5000, maxRotateMin: 10 }), { contextual: true, min_rotate_min: 1440, max_rotate_min: 1440 }, 'clamped to 1440 and max >= min');
  eq(await engineFor({ minRotateMin: 50.6, maxRotateMin: 40 }), { contextual: true, min_rotate_min: 51, max_rotate_min: 51 }, 'rounded; max raised to min');
  eq(await engineFor('nope'), { contextual: true, min_rotate_min: 45, max_rotate_min: 120 }, 'malformed engine -> defaults');
  const leak = JSON.stringify(await snapshot2(tok));
  assert(!/mix|favorites/.test(leak), 'engine mix and favourites are not sent');
});

test('quote ring: at most 200 widget rows per user; slots wrap and are reused', async () => {
  const K = U.K;
  for (let i = 0; i < 450; i++) await db.query(`select zerolife_private.record_widget_quote($1, $2, $3::text[])`, [K, `r:${i}`, ['normal']]);
  const rows = await q(`select id from public.zerolife_quote_history where user_id = $1 and source = 'widget'`, [K]);
  eq(rows.length, 200, 'exactly 200 widget rows after 453 widget picks');
  assert(rows.every((r) => /^qh:widget:(\d|[1-9]\d|1\d\d)$/.test(r.id)), 'ids are qh:widget:0..199');
  eq(new Set(rows.map((r) => r.id)).size, 200, 'every slot used once');
  const n = await val(`select value::int from public.zerolife_widget_counters where user_id = $1`, [K]);
  eq(n, 452, 'counter counts every pick');
  eq(await val(`select quote_id from public.zerolife_quote_history where user_id = $1 and id = $2`, [K, `qh:widget:${n % 200}`]), 'r:449', 'latest pick in slot counter % 200');
  const nextSlot = `qh:widget:${(n + 1) % 200}`;
  await db.query(`update public.zerolife_quote_history set deleted_at = now(), client_updated_at = now() + interval '1 day' where user_id = $1 and id = $2`, [K, nextSlot]);
  const since = await val(`select max(updated_at)::text from public.zerolife_quote_history where user_id = $1`, [K]);
  await sleep(5);
  const s = await snapshot2(S.tokens.K, 'q:ring', ['all_done']);
  eq(s.quotes.current.id, 'q:ring', 'RPC pick after wrap-around is current');
  eq(await one(`select quote_id, deleted_at, tags::text tags from public.zerolife_quote_history where user_id = $1 and id = $2`, [K, nextSlot]), { quote_id: 'q:ring', deleted_at: null, tags: '{all_done}' }, 'reused slot overwritten and revived (client clock ahead cannot block it)');
  eq(await val(`select count(*)::int from public.zerolife_quote_history where user_id = $1 and source = 'widget'`, [K]), 200, 'still 200');
  const pulled = await as(K, () => val(`select public.zerolife_pull($1::timestamptz) as r`, [since]));
  assert(pulled.rows.quote_history.some((r) => r.id === nextSlot && r.quote_id === 'q:ring'), 'the overwritten slot syncs to the app (updated_at moved)');
});

test('shortcut_log: all 8 actions write the right rows with deterministic ids', async () => {
  const T = S.T;
  const S1 = U.S1;
  const tok = S.tokens.S1;
  const dev = await deviceIdOf(tok);
  const key = (op) => 'sc_' + sha256(`${dev}:${op}`).slice(0, 40);
  const nowIso = new Date().toISOString();
  await upsert(S1, 'routine_versions', { id: 'rv:s1', effective_from: addDays(T, -30), activities: [act('walk'), act('read'), act('growth'), act('cyber'), act('gym', ALL), act('never', [], 'custom')], client_updated_at: nowIso });
  await upsert(S1, 'books', { id: 'bk1', title: 'Deep Work', author: 'Cal Newport', total_pages: 300, current_page: 100, status: 'reading', client_updated_at: '2026-01-01T00:00:00Z' });
  await upsert(S1, 'books', { id: 'bk2', title: 'Newer Book', status: 'reading', current_page: 5, client_updated_at: nowIso });
  const okr = (action, op, extra = {}) => ({ ok: true, action, id: key(op), local_date: T, ...extra });

  eq(await slog(tok, 'w1', 'weight', { kg: 72.35 }), okr('weight', 'w1', { summary: 'Weight logged.' }), 'weight');
  eq(await one(`select local_date::text d, weight_kg::float8 kg, note from public.zerolife_weight_logs where user_id = $1 and id = $2`, [S1, key('w1')]), { d: T, kg: 72.35, note: null }, 'weight row');

  await upsert(S1, 'expense_categories', { id: 'cat_food', name: 'Food', icon: 'utensils', color: '#F0A35E', sort: 0, archived: false, client_updated_at: nowIso });
  eq(await slog(tok, 'e1', 'expense', { amount_minor: 25000, category_id: 'cat_food', payment_method: 'upi', merchant: '  Cafe  ' }), okr('expense', 'e1', { summary: 'Expense logged.' }), 'expense');
  eq(await one(`select amount_minor::int a, category_id c, payment_method pm, merchant m, is_refund r, currency cur from public.zerolife_expenses where user_id = $1 and id = $2`, [S1, key('e1')]),
    { a: 25000, c: 'cat_food', pm: 'upi', m: 'Cafe', r: false, cur: 'INR' }, 'expense row (merchant trimmed)');
  assert((await slog(tok, 'e2', 'expense', { amount_minor: 100, merchant: '   ' })).ok, 'expense with defaults');
  eq(await one(`select category_id c, payment_method pm, merchant m from public.zerolife_expenses where user_id = $1 and id = $2`, [S1, key('e2')]), { c: 'cat_other', pm: 'other', m: null }, 'defaults: cat_other / other / blank merchant -> null');
  assert((await slog(tok, 'e4', 'expense', { amount_minor: 700, category_id: 'made_up' })).ok, 'unknown category accepted');
  eq(await val(`select category_id from public.zerolife_expenses where user_id = $1 and id = $2`, [S1, key('e4')]), 'cat_other', 'unknown category falls back to cat_other (review finding 5)');
  eq(await slog(tok, 'e3', 'expense', { amount_minor: 5000, refund: true }), okr('expense', 'e3', { summary: 'Refund logged.' }), 'refund');
  eq(await val(`select is_refund from public.zerolife_expenses where user_id = $1 and id = $2`, [S1, key('e3')]), true, 'refund row');

  eq(await slog(tok, 'wa1', 'water', { ml: 500 }), okr('water', 'wa1', { summary: 'Water logged.' }), 'water');
  eq(await val(`select ml from public.zerolife_water_logs where user_id = $1 and id = $2`, [S1, key('wa1')]), 500, 'water row');

  // reading: primary book (bk1) wins over the more recent bk2.
  eq(await slog(tok, 'rd1', 'reading', { pages: 20 }), okr('reading', 'rd1', { summary: 'Reading progress logged.' }), 'reading {pages}');
  const sess = (op) => one(`select book_id, start_page s, end_page e, pages p, local_date::text d from public.zerolife_reading_sessions where user_id = $1 and id = $2`, [S1, key(op)]);
  eq(await sess('rd1'), { book_id: 'bk1', s: 100, e: 120, p: 20, d: T }, 'session for {pages}');
  const page = () => val(`select current_page from public.zerolife_books where user_id = $1 and id = 'bk1'`, [S1]);
  eq(await page(), 120, 'pages added to the current page');
  assert((await slog(tok, 'rd2', 'reading', { page: 150 })).ok, 'reading {page}');
  eq([await page(), await sess('rd2')], [150, { book_id: 'bk1', s: 120, e: 150, p: 30, d: T }], 'current page set; session = the pages read');
  eq(await slog(tok, 'rd3', 'reading', { page: 140 }), { ok: true, action: 'reading', id: null, local_date: T, summary: 'Your book is already at that page or finished.' }, 'page behind the current page');
  eq([await page(), await sess('rd3')], [150, undefined], 'never moves backwards; no session');
  eq(await slog(tok, 'rd4', 'reading', { page: 301 }), { ok: false, error: 'invalid_payload' }, 'page beyond total_pages');
  eq(await val(`select current_page from public.zerolife_books where user_id = $1 and id = 'bk2'`, [S1]), 5, 'other book untouched');
  // Review finding 1: near the end only the pages actually advanced are recorded, and the book completes.
  assert((await slog(tok, 'rd5', 'reading', { page: 295 })).ok, 'reading to page 295');
  assert((await slog(tok, 'rd6', 'reading', { pages: 15 })).ok, 'reading past the last page');
  eq(await sess('rd6'), { book_id: 'bk1', s: 295, e: 300, p: 5, d: T }, 'session capped at the last page: 5 pages, not 15');
  eq(await one(`select current_page p, status, finish_date::text f from public.zerolife_books where user_id = $1 and id = 'bk1'`, [S1]), { p: 300, status: 'completed', f: T }, 'book completed with finish date');
  // Put bk1 back as the book being read, as the later overview checks expect.
  await q(`update public.zerolife_books set current_page = 150, status = 'reading', finish_date = null where user_id = $1 and id = 'bk1'`, [S1]);

  // routine completions (set_status eligibility; kind lookup).
  const entry = (a, d = T) => one(`select status, source, op_id, completed_at is not null done from public.zerolife_routine_entries where user_id = $1 and id = $2`, [S1, `re:${d}:${a}`]);
  eq(await slog(tok, 'g1', 'gym', {}), okr('gym', 'g1', { id: `re:${T}:gym`, summary: 'Gym marked as done.', routine: { activity_id: 'gym', status: 'completed' } }), 'gym');
  eq(await entry('gym'), { status: 'completed', source: 'widget', op_id: 'g1', done: true }, 'gym entry');
  const completedAt = await val(`select completed_at::text from public.zerolife_routine_entries where user_id = $1 and id = $2`, [S1, `re:${T}:gym`]);
  eq((await slog(tok, 'g2', 'gym', undefined)).routine, { activity_id: 'gym', status: 'unchanged' }, 'gym again (NULL payload = {}): unchanged');
  eq(await val(`select completed_at::text from public.zerolife_routine_entries where user_id = $1 and id = $2`, [S1, `re:${T}:gym`]), completedAt, 'completed_at kept');

  eq(await slog(tok, 'c1', 'cyber', { minutes: 30, topic: ' t_cyber_web ' }), okr('cyber', 'c1', { summary: 'Cyber session logged.', routine: { activity_id: 'cyber', status: 'completed' } }), 'cyber');
  eq(await one(`select topic, category, duration_min m, status from public.zerolife_learning_logs where user_id = $1 and id = $2`, [S1, key('c1')]),
    { topic: 'Quick log via Shortcuts', category: 't_cyber_web', m: 30, status: 'completed' }, 'learning log (category = topic)');
  eq(await entry('cyber'), { status: 'completed', source: 'auto', op_id: 'c1', done: true }, 'cyber entry auto-completed');
  await upsert(S1, 'routine_entries', { id: `re:${T}:growth`, local_date: T, activity_id: 'growth', status: 'skipped', client_updated_at: nowIso });
  eq((await slog(tok, 'gr1', 'growth', { minutes: 15 })).routine, { activity_id: 'growth', status: 'unchanged' }, 'growth log never overrides a skipped entry');
  eq(await one(`select category, activity, duration_min m from public.zerolife_growth_logs where user_id = $1 and id = $2`, [S1, key('gr1')]), { category: '', activity: 'Quick log via Shortcuts', m: 15 }, "growth log (no topic -> category '')");
  eq((await entry('growth')).status, 'skipped', 'growth entry still skipped');

  eq(await slog(tok, 'rt1', 'routine', { activity_id: 'walk' }), okr('routine', 'rt1', { id: `re:${T}:walk`, summary: 'Routine updated.', routine: { activity_id: 'walk', status: 'completed' } }), 'routine');
  await upsert(S1, 'routine_entries', { id: `re:${T}:read`, local_date: T, activity_id: 'read', status: 'skipped', note: 'keep me', client_updated_at: nowIso });
  eq((await slog(tok, 'rt2', 'routine', { activity_id: 'read' })).routine, { activity_id: 'read', status: 'completed' }, 'explicit routine action completes a skipped entry (set_status semantics)');
  eq(await val(`select note from public.zerolife_routine_entries where user_id = $1 and id = $2`, [S1, `re:${T}:read`]), 'keep me', 'the note of a live entry is kept');

  const y = await slog(tok, 'y1', 'water', { ml: 250 }, addDays(T, -1));
  eq([y.ok, y.local_date], [true, addDays(T, -1)], 'yesterday allowed');
  eq((await slog(tok, 'y2', 'routine', { activity_id: 'walk' }, addDays(T, -1))).routine.status, 'completed', 'routine yesterday');
  const pulled = await as(S1, () => val(`select public.zerolife_pull('-infinity') as r`));
  assert(pulled.rows.expenses.some((r) => r.id === key('e3') && r.is_refund === true), 'Shortcuts records and is_refund sync to the app');
});

test('shortcut_log: idempotent per (device, op_id); deterministic ids survive op pruning', async () => {
  const S1 = U.S1;
  const tok = S.tokens.S1;
  const dev = await deviceIdOf(tok);
  const key = (op, d = dev) => 'sc_' + sha256(`${d}:${op}`).slice(0, 40);
  const expCount = () => val(`select count(*)::int from public.zerolife_expenses where user_id = $1`, [S1]);
  const before = await expCount();
  const r1 = await slog(tok, 'idem1', 'expense', { amount_minor: 1234 });
  const r2 = await slog(tok, 'idem1', 'expense', { amount_minor: 1234 });
  eq(r2, r1, 'replay returns the stored result');
  eq(await expCount(), before + 1, 'replay writes nothing');
  eq(await slog(tok, 'idem1', 'water', { ml: 100 }), { ok: false, error: 'invalid_input' }, 'op id reused for another action');
  const other = await slog(S.tokens.S1b, 'idem1', 'expense', { amount_minor: 1234 });
  eq([other.ok, other.id], [true, key('idem1', await deviceIdOf(S.tokens.S1b))], 'same op id on another device is a different op');
  eq(await expCount(), before + 2, 'one row per device');

  // The op log is pruned after 90 days; a very late replay still cannot duplicate rows.
  const page = () => val(`select current_page from public.zerolife_books where user_id = $1 and id = 'bk1'`, [S1]);
  const rd = await slog(tok, 'idem_rd', 'reading', { pages: 7 });
  const p1 = await page();
  const old = await slog(tok, 'idem_old', 'expense', { amount_minor: 4321 });
  await db.query(`update public.zerolife_widget_shortcut_ops set created_at = now() - interval '91 days' where device_id = $1 and op_id = 'idem_old'`, [dev]);
  eq(await slog(tok, 'idem_old', 'expense', { amount_minor: 4321 }), old, 'an old op not yet pruned still replays its stored result');
  assert((await slog(tok, 'idem_new', 'water', { ml: 10 })).ok, 'a new op runs the housekeeping');
  eq(await val(`select count(*)::int from public.zerolife_widget_shortcut_ops where user_id = $1 and created_at < now() - interval '90 days'`, [S1]), 0, 'ops older than 90 days pruned');
  // Simulate pruned op rows for idem1 / idem_rd: a very late replay is re-executed but cannot duplicate.
  await db.query(`delete from public.zerolife_widget_shortcut_ops where device_id = $1 and op_id in ('idem1', 'idem_rd')`, [dev]);
  const r3 = await slog(tok, 'idem1', 'expense', { amount_minor: 1234 });
  eq([r3.ok, r3.id], [true, key('idem1')], 're-executed after pruning');
  eq(await expCount(), before + 3, 'deterministic id: still one row per op (+1 for idem_old)');
  const rd2 = await slog(tok, 'idem_rd', 'reading', { pages: 7 });
  eq([rd2.ok, rd2.id, await page()], [true, rd.id, p1], 'reading replay after pruning does not advance the book twice');

  // {pages} is capped at total_pages.
  assert((await slog(tok, 'cap1', 'reading', { pages: 2000 })).ok, 'large page count');
  eq(await page(), 300, 'current page capped at total_pages');
});

test('shortcut_log: validation (invalid_action / invalid_payload / invalid_input / not_eligible), nothing written', async () => {
  const T = S.T;
  const S1 = U.S1;
  const tok = S.tokens.S1;
  const tables = ['weight_logs', 'expenses', 'water_logs', 'reading_sessions', 'learning_logs', 'growth_logs', 'routine_entries', 'books', 'widget_shortcut_ops'];
  const snap = async () => {
    const o = {};
    for (const t of tables) {
      const last = t === 'widget_shortcut_ops' ? 'max(created_at)' : 'max(updated_at)';
      o[t] = await val(`select count(*)::int || ':' || coalesce(${last}::text, '') from public.zerolife_${t} where user_id = $1`, [S1]);
    }
    return o;
  };
  const before = await snap();
  const IA = { ok: false, error: 'invalid_action' };
  const IP = { ok: false, error: 'invalid_payload' };
  const II = { ok: false, error: 'invalid_input' };
  const NE = { ok: false, error: 'not_eligible' };
  const cases = [
    ['sleep', {}, IA], ['WEIGHT', { kg: 70 }, IA], [null, {}, IA], ['', {}, IA],
    ['water', 'x', IP], ['water', [500], IP], ['expense', { amount_minor: 1, merchant: 'm'.repeat(100), pad: 'p'.repeat(2000) }, IP],
    ['weight', {}, IP], ['weight', { kg: 19.99 }, IP], ['weight', { kg: 400.01 }, IP], ['weight', { kg: 72.345 }, IP], ['weight', { kg: '72' }, IP], ['weight', { kg: null }, IP],
    ['expense', {}, IP], ['expense', { amount_minor: 0 }, IP], ['expense', { amount_minor: -5 }, IP], ['expense', { amount_minor: 10000000001 }, IP],
    ['expense', { amount_minor: 12.5 }, IP], ['expense', { amount_minor: '100' }, IP],
    ['expense', { amount_minor: 1, category_id: '' }, IP], ['expense', { amount_minor: 1, category_id: 'c'.repeat(65) }, IP],
    ['expense', { amount_minor: 1, category_id: 'cat\u0001' }, IP], ['expense', { amount_minor: 1, category_id: 5 }, IP],
    ['expense', { amount_minor: 1, payment_method: 'paypal' }, IP], ['expense', { amount_minor: 1, payment_method: 'UPI' }, IP],
    ['expense', { amount_minor: 1, merchant: 'm'.repeat(121) }, IP], ['expense', { amount_minor: 1, merchant: 'a\nb' }, IP],
    ['expense', { amount_minor: 1, refund: 'yes' }, IP], ['expense', { amount_minor: 1, merchant: 42 }, IP],
    ['reading', {}, IP], ['reading', { pages: 0 }, IP], ['reading', { pages: 2001 }, IP], ['reading', { pages: 1.5 }, IP],
    ['reading', { page: 0 }, IP], ['reading', { page: 5, pages: 5 }, IP], ['reading', { pages: null }, IP],
    ['cyber', {}, IP], ['cyber', { minutes: 0 }, IP], ['cyber', { minutes: 1441 }, IP], ['cyber', { minutes: 10, topic: '' }, IP],
    ['cyber', { minutes: 10, topic: 't'.repeat(65) }, IP], ['growth', { minutes: '10' }, IP], ['growth', { minutes: 10, topic: ['x'] }, IP],
    ['water', {}, IP], ['water', { ml: 0 }, IP], ['water', { ml: 5001 }, IP], ['water', { ml: 2.5 }, IP],
    ['routine', {}, IP], ['routine', { activity_id: '' }, IP], ['routine', { activity_id: 'a'.repeat(65) }, IP], ['routine', { activity_id: 'wa\u0007lk' }, IP],
    ['routine', { activity_id: 'nope' }, NE], ['routine', { activity_id: 'never' }, NE],
  ];
  let i = 0;
  for (const [action, payload, expected] of cases) {
    eq(await slog(tok, `val_${i++}`, action, payload), expected, `${action} ${JSON.stringify(payload)?.slice(0, 60)}`);
  }
  eq(await slog(tok, 'val_d2', 'water', { ml: 100 }, addDays(T, -2)), NE, 'two days ago');
  eq(await slog(tok, 'val_d+', 'water', { ml: 100 }, addDays(T, 1)), II, "op id charset ('+' not allowed)");
  eq(await slog(tok, 'val_tomorrow', 'water', { ml: 100 }, addDays(T, 1)), NE, 'tomorrow');
  eq(await slog(tok, 'bad op', 'water', { ml: 100 }), II, 'op id with a space');
  eq(await slog(tok, null, 'water', { ml: 100 }), II, 'null op id');
  eq(await slog(tok, 'o'.repeat(121), 'water', { ml: 100 }), II, 'op id > 120 chars');
  eq(await snap(), before, 'no failed call wrote anything (no rows, no updates, no op log)');

  // Boundaries are accepted.
  for (const [action, payload] of [['weight', { kg: 20 }], ['weight', { kg: 400 }], ['weight', { kg: 85.5 }], ['expense', { amount_minor: 10000000000, merchant: 'm'.repeat(120) }],
    ['water', { ml: 5000 }], ['water', { ml: 1 }], ['cyber', { minutes: 1440, topic: 't'.repeat(64) }], ['growth', { minutes: 1 }], ['expense', { amount_minor: 5.0, refund: false }]]) {
    const r = await slog(tok, `bnd_${i++}`, action, payload);
    assert(r.ok, `boundary accepted: ${action} ${JSON.stringify(payload).slice(0, 60)} -> ${JSON.stringify(r)}`);
  }
  // Keep the overview test readable: tombstone the boundary rows.
  await db.query(`update public.zerolife_weight_logs set deleted_at = now(), client_updated_at = now() + interval '1 day' where user_id = $1 and weight_kg in (20, 400, 85.5)`, [S1]);
  await db.query(`update public.zerolife_expenses set deleted_at = now(), client_updated_at = now() + interval '1 day' where user_id = $1 and amount_minor in (10000000000, 5)`, [S1]);
  await db.query(`update public.zerolife_water_logs set deleted_at = now(), client_updated_at = now() + interval '1 day' where user_id = $1 and ml in (5000, 1)`, [S1]);
});

test('shortcut_log: no routine version / no book being read', async () => {
  const W = U.W;
  await upsert(W, 'settings', { id: 'main', data: { displayName: 'W', timezone: TZ } });
  const tok = await pairShortcuts(W, 'W Shortcuts');
  S.tokens.Ws = tok;
  eq(await slog(tok, 'n1', 'gym', {}), { ok: false, error: 'not_eligible' }, 'gym without a scheduled gym-kind activity');
  eq(await slog(tok, 'n2', 'reading', { pages: 3 }), { ok: false, error: 'not_eligible' }, 'reading without a book being read');
  const c = await slog(tok, 'n3', 'cyber', { minutes: 20 });
  eq([c.ok, c.routine], [true, { activity_id: null, status: 'not_scheduled' }], 'cyber log is kept even without a scheduled activity');
  eq(await val(`select count(*)::int from public.zerolife_widget_shortcut_ops where user_id = $1`, [W]), 1, 'only the successful op is logged');
});

test('shortcut_overview: compact overview; privacy flags hide values in fields and text', async () => {
  const T = S.T;
  const S1 = U.S1;
  const tok = S.tokens.S1;
  const ov = await overview(tok);
  assert(ov.ok, `overview ok: ${JSON.stringify(ov).slice(0, 200)}`);
  eq(Object.keys(ov).sort(), ['date', 'expenses', 'gym', 'ok', 'reading', 'routine', 'text', 'water', 'weight'], 'overview fields');
  eq(ov.date, T, 'date');
  const net = Number(await val(`select zerolife_private.net_spend_minor($1, date_trunc('month', $2::date)::date, $2::date)::text`, [S1, T]));
  eq(ov.expenses, { hidden: false, month_minor: net, budget_minor: null, currency: 'INR' }, 'expenses (net of refunds)');
  eq(ov.weight, { hidden: false, current_kg: 72.35, last_date: T, start_kg: 60, target_kg: 80, mode: 'gain', progress: 0.6175 }, 'weight with progress');
  // Earlier shortcut tests read Deep Work to its last page, which completes it; the book still being read is shown.
  eq(ov.reading, { title_hidden: false, title: 'Newer Book', author: null, current_page: 5, total_pages: null }, 'reading');
  eq(ov.water, { today_ml: 510, target_ml: 2000 }, 'water today: 500 + 10 (yesterday and tombstones excluded)');
  assert(ov.gym.month_count >= 1 && ov.gym.month_target === 20, 'gym (today completed through the gym action)');
  const money = '₹' + Math.round(net / 100).toLocaleString('en-US');
  eq(ov.text, [`Routine ${ov.routine.c}/${ov.routine.e}`, `Gym ${ov.gym.month_count}/20 this month`, 'Weight 72.35 kg', `Spent ${money} this month`, 'Reading Newer Book, p. 5', 'Water 510/2000 ml'].join(' · '), 'text line');
  const txt = JSON.stringify(ov);
  assert(!/SECRET|note|journal|passages|token/i.test(txt), 'no private fields');

  const settings = await val(`select data from public.zerolife_settings where user_id = $1`, [S1]);
  await upsert(S1, 'settings', { id: 'main', data: { ...settings, widget: { hideWeight: true, hideExpenses: true, hideReadingTitle: true } }, client_updated_at: future() });
  const hid = await overview(tok);
  eq(hid.weight, { hidden: true, current_kg: null, last_date: null, start_kg: null, target_kg: null, mode: null, progress: null }, 'weight hidden');
  eq(hid.expenses, { hidden: true, month_minor: null, budget_minor: null, currency: null }, 'expenses hidden');
  eq(hid.reading, { title_hidden: true, title: null, author: null, current_page: 5, total_pages: null }, 'title hidden');
  eq(hid.text, [`Routine ${hid.routine.c}/${hid.routine.e}`, `Gym ${hid.gym.month_count}/20 this month`, 'Reading p. 5', 'Water 510/2000 ml'].join(' · '), 'text line without hidden values');
  const htxt = JSON.stringify(hid);
  for (const leak of ['72.35', 'Weight', 'Spent', String(net), 'Deep', 'Newport', '0.6175', '₹']) assert(!htxt.includes(leak), `hidden value ${leak} leaked`);
  await upsert(S1, 'settings', { id: 'main', data: settings, client_updated_at: future() });
});

test('reminders: every shared vector in docs/fixtures/reminder-cases.json passes against the SQL rules', async () => {
  let fx;
  try {
    fx = JSON.parse(readFileSync(REMINDER_CASES, 'utf8'));
  } catch {
    skip('docs/fixtures/reminder-cases.json not present');
  }
  assert(Array.isArray(fx.cases) && fx.cases.length >= 20, 'vectors loaded');
  const names = new Set();
  for (const c of fx.cases) {
    assert(!names.has(c.name), `unique case name ${c.name}`);
    names.add(c.name);
    const out = await val(`select zerolife_private.reminders_due($1::timestamptz, $2::jsonb) as r`, [c.now, JSON.stringify(c.input)]);
    eq(out.map((d) => d.key), c.expected, `vector ${c.name}: ${c.description}`);
    for (const d of out) {
      assert(d.title && d.body && !/\d/.test(d.title + d.body), `${c.name}: copy without numbers`);
      eq(d.time, c.input.reminders.items[d.key].time, `${c.name}: configured time echoed`);
    }
  }
  console.log(`        (${fx.cases.length} vectors)`);
});

test('shortcut_reminders: due list from the data, delivered log dedupes, daily cap, done keys, bounded log', async () => {
  const T = S.T;
  const M = U.M;
  const nowIso = new Date().toISOString();
  const items = {
    gym: { on: true, time: '00:00' }, cyber: { on: true, time: '00:00' }, weight: { on: true, time: '00:00' },
    water: { on: true, time: '00:00' }, tasks: { on: true, time: '00:00' }, motivation: { on: false, time: '00:00' },
    stretch: { on: false, time: '00:00' }, 'bad key!': { on: true, time: '00:00' }, reading: { on: true, time: '00:00' },
  };
  const settings = (rem) => upsert(M, 'settings', { id: 'main', data: { displayName: 'M', timezone: TZ, water: { dailyMl: 2000 }, reminders: rem }, client_updated_at: future() });
  const rem = { enabled: true, quietStart: '00:00', quietEnd: '00:00', officeQuiet: false, maxPerDay: 3, items };
  await settings(rem);
  await upsert(M, 'routine_versions', { id: 'rv:m', effective_from: addDays(T, -5), activities: [act('gym', ALL), act('cyber')], client_updated_at: nowIso });
  await upsert(M, 'routine_entries', { id: `re:${T}:cyber`, local_date: T, activity_id: 'cyber', status: 'completed', client_updated_at: nowIso });
  await upsert(M, 'weight_logs', { id: 'mw', local_date: T, weight_kg: 70, client_updated_at: nowIso });
  await upsert(M, 'water_logs', { id: 'mwa', local_date: T, ml: 500, client_updated_at: nowIso });
  await db.query(`insert into public.zerolife_widget_reminder_log (user_id, local_date, key) values ($1, $2::date - 31, 'gym'), ($1, $2::date - 30, 'gym')`, [M, T]);
  const tok = await pairShortcuts(M, 'M Shortcuts');

  const r1 = await reminders(tok);
  eq([r1.ok, r1.date], [true, T], 'ok');
  eq(r1.due.map((d) => d.key), ['gym', 'tasks', 'water'], 'gym pending; cyber completed; weight done; water under target; reading has no read-kind activity; invalid key ignored');
  for (const d of r1.due) assert(!/\d/.test(d.title + d.body) && d.time === '00:00', `copy without numbers: ${JSON.stringify(d)}`);
  eq(r1.due[0], { key: 'gym', time: '00:00', title: 'Gym time', body: 'Show up for yourself. A light session still counts.' }, 'same copy as the app');
  eq(await val(`select string_agg(key, ',' order by key) from public.zerolife_widget_reminder_log where user_id = $1 and local_date = $2`, [M, T]), 'gym,tasks,water', 'delivered keys logged');
  eq((await reminders(tok)).due, [], 'never delivered twice in a day');

  await settings({ ...rem, maxPerDay: 4, items: { ...items, motivation: { on: true, time: '00:00' }, stretch: { on: true, time: '00:00' } } });
  eq((await reminders(tok)).due.map((d) => d.key), ['motivation'], 'cap: room = 4 - 3 delivered; earliest time then key order');
  eq((await reminders(tok)).due, [], 'cap reached');

  await db.query(`delete from public.zerolife_widget_reminder_log where user_id = $1 and local_date = $2`, [M, T]);
  await upsert(M, 'vacations', { id: 'mv', start_date: T, end_date: T, client_updated_at: nowIso });
  eq((await reminders(tok)).due, [], 'vacation day: nothing is due');
  await upsert(M, 'vacations', { id: 'mv', start_date: T, end_date: T, client_updated_at: future(), deleted_at: nowIso });
  await settings({ ...rem, enabled: false });
  eq((await reminders(tok)).due, [], 'master switch off');
  await settings({ ...rem, quietStart: '00:00', quietEnd: '23:59' });
  eq((await reminders(tok)).due, [], 'quiet hours [00:00, 23:59) (the date-stability guard keeps the run away from 23:59)');
  await upsert(M, 'routine_entries', { id: `re:${T}:gym`, local_date: T, activity_id: 'gym', status: 'not_applicable', reason: 'rest', client_updated_at: nowIso });
  await settings(rem);
  eq((await reminders(tok)).due.map((d) => d.key), ['tasks', 'water'], 'exempt gym is not due');
  eq(await val(`select string_agg((local_date - $2::date)::text, ',' order by local_date) from public.zerolife_widget_reminder_log where user_id = $1 and key = 'gym'`, [M, T]), '-30', 'log rows older than 30 days pruned');
  eq(await val(`select count(*)::int from public.zerolife_widget_reminder_log where user_id = $1 and key !~ '^[a-z_]+$'`, [M]), 0, 'invalid keys never logged');
});

test('weight progress (V2 §H D-05): loss, gain, maintain, start fallback and the null cases', async () => {
  const W = U.W;
  const T = S.T;
  const nowIso = new Date().toISOString();
  await upsert(W, 'weight_logs', { id: 'e_old', local_date: addDays(T, -10), weight_kg: 91, client_updated_at: '2026-01-01T00:00:00Z' });
  await upsert(W, 'weight_logs', { id: 'e_new', local_date: addDays(T, -10), weight_kg: 90, client_updated_at: nowIso });
  await upsert(W, 'weight_logs', { id: 'cur', local_date: addDays(T, -1), weight_kg: 84, client_updated_at: nowIso });
  const tok = await pairDevice(W, 'W phone');
  const wFor = async (weightGoal) => {
    await upsert(W, 'settings', { id: 'main', data: { displayName: 'W', timezone: TZ, weightGoal }, client_updated_at: future() });
    return (await snapshot(tok)).weight;
  };
  const prog = async (g) => (await wFor(g)).progress;
  const w = await wFor({ mode: 'loss', startKg: null, targetKg: 80 });
  eq(w, { hidden: false, current_kg: 84, last_date: addDays(T, -1), start_kg: 90, target_kg: 80, mode: 'loss', progress: 0.6 }, 'loss, start = earliest weigh-in (latest entry of that day): (90 - 84) / (90 - 80)');
  eq(await prog({ mode: 'loss', startKg: 88, targetKg: 80 }), 0.5, 'loss with an explicit start');
  eq(await prog({ mode: 'loss', startKg: 90, targetKg: 86 }), 1, 'loss beyond the target clamps to 1');
  eq(await prog({ mode: 'loss', startKg: 83, targetKg: 80 }), 0, 'loss moving away clamps to 0');
  eq(await prog({ mode: 'loss', startKg: 80, targetKg: 80 }), null, 'loss span 0 -> null');
  eq(await prog({ mode: 'loss', startKg: 78, targetKg: 80 }), null, 'loss span < 0 -> null');
  eq(await prog({ mode: 'gain', startKg: 80, targetKg: 90 }), 0.4, 'gain: (84 - 80) / (90 - 80)');
  eq(await prog({ mode: 'gain', startKg: null, targetKg: 95 }), 0, 'gain from the earliest weigh-in (90 -> 95) with current 84: clamps to 0');
  eq(await prog({ mode: 'gain', startKg: 90, targetKg: 85 }), null, 'gain span < 0 -> null');
  eq(await prog({ mode: 'maintain', startKg: null, targetKg: 85 }), 0.5, 'maintain: 1 - |84 - 85| / 2');
  eq(await prog({ mode: 'maintain', startKg: null, targetKg: 84 }), 1, 'maintain on target');
  eq(await prog({ mode: 'maintain', startKg: null, targetKg: 84.5 }), 0.75, 'maintain within the band');
  eq(await prog({ mode: 'maintain', startKg: null, targetKg: 87 }), 0, 'maintain outside the 2 kg band');
  eq(await prog({ mode: 'loss', startKg: 90, targetKg: null }), null, 'target missing -> null');
  eq(await prog({ mode: 'maintain', startKg: 90, targetKg: null }), null, 'maintain without target -> null');
  const bad = await wFor({ mode: 'up', startKg: 90, targetKg: 80 });
  eq([bad.mode, bad.progress], [null, null], 'unknown mode -> null');
  const v2w = (await snapshot2(tok)).weight;
  eq([v2w.progress, v2w.start_kg], [null, 90], 'snapshot v2 carries the same weight block');
  eq(await val(`select zerolife_private.weight_progress('loss', 85, 79.4, 75)::text`), '0.5600', 'pure rule, 4 decimals');
  eq(await val(`select zerolife_private.weight_progress('gain', null, 70, 80)`), null, 'gain: missing start -> null');
  eq(await val(`select zerolife_private.weight_progress('loss', null, 70, 80)`), null, 'loss: missing start -> null');
  eq(await val(`select zerolife_private.weight_progress('maintain', null, 84, 85)::text`), '0.5000', 'maintain needs only current and target');
  eq(await val(`select zerolife_private.weight_progress('maintain', 90, null, 85)`), null, 'maintain: missing current -> null');
});

test('refunds (V2 §H D-25): every server total is net (snapshot v1, v2, overview)', async () => {
  const T = S.T;
  const before = (await snapshot(S.tokens.A)).expenses.month_minor;
  eq(before, 845000, 'baseline');
  await upsert(U.A, 'expenses', { id: 'x6', local_date: T, amount_minor: 45000, is_refund: true, category_id: 'cat_food', payment_method: 'upi', client_updated_at: new Date().toISOString() });
  eq((await snapshot(S.tokens.A)).expenses.month_minor, 800000, 'v1: expenses minus refunds');
  const K = U.K;
  await upsert(K, 'expenses', { id: 'k1', local_date: T, amount_minor: 1000, category_id: 'cat_food', client_updated_at: new Date().toISOString() });
  await upsert(K, 'expenses', { id: 'k2', local_date: T, amount_minor: 3000, is_refund: true, category_id: 'cat_food', client_updated_at: new Date().toISOString() });
  eq((await snapshot2(S.tokens.K)).expenses.month_minor, -2000, 'v2: net total may go below zero');
  const ov = await overview(S.tokens.Ws);
  eq(ov.expenses.month_minor, 0, 'overview: no expenses -> 0');
  assert(ov.text.includes('Spent ₹0 this month'), `overview text: ${ov.text}`);
});

test('widget assumptions (lead fixture, items 2 and 3): token format, scope matrix, kind-neutral unpair', async () => {
  const T = S.T;
  const S1 = U.S1;
  const sc = S.tokens.S1b; // a Shortcuts token of S1 (redeemed through zerolife_pair_device)
  const wt = S.tokens.S1w; // a widget token of S1
  const TOKEN_RE = /^zl[a-z]_[0-9a-f]{64}$/;
  assert(TOKEN_RE.test(sc) && TOKEN_RE.test(wt), 'both kinds match ^zl[a-z]_[0-9a-f]{64}$ (zlw_ for both)');
  const WS = { ok: false, error: 'wrong_scope' };
  // Item 3: scope matrix (no read-only access for Shortcuts tokens).
  const matrix = [
    ['snapshot v1', () => snapshot(sc), WS],
    ['snapshot v2', () => snapshot2(sc, 'q:1', ['normal']), WS],
    ['set_status', () => setStatus(sc, 'fx_1', T, 'walk', 'completed'), WS],
    ['undo', () => undo(sc, 'fx_2', T), WS],
    ['undo (target)', () => undo(sc, 'fx_3', T, 'fx_1'), WS],
  ];
  for (const [what, call, expected] of matrix) eq(await call(), expected, `Shortcuts token refused by ${what}`);
  for (const [what, call] of [['shortcut_log', () => slog(wt, 'fx_4', 'water', { ml: 1 })], ['shortcut_overview', () => overview(wt)], ['shortcut_reminders', () => reminders(wt)]]) {
    eq(await call(), WS, `widget token refused by ${what}`);
  }
  assert((await overview(sc)).ok && (await snapshot(wt)).ok, 'each token works on its own RPCs');

  // Item 2: zerolife_widget_unpair accepts either kind and revokes only the caller's own row.
  const live = () => q(`select id, kind, user_id = $1 mine from public.zerolife_widget_devices where revoked_at is null order by id`, [S1]);
  const before = await live();
  const scId = await deviceIdOf(sc);
  eq(await unpair(sc), { ok: true }, 'widget_unpair with a Shortcuts token');
  eq(await live(), before.filter((d) => d.id !== scId), 'only that Shortcuts device row was revoked (other kinds, devices and users untouched)');
  eq(await slog(sc, 'fx_5', 'water', { ml: 1 }), { ok: false, error: 'revoked' }, 'the Shortcuts token stops working');
  eq(await unpair(sc), { ok: false, error: 'revoked' }, 'repeated unpair');
  assert((await overview(S.tokens.S1)).ok, 'the other Shortcuts device of the same user still works');
  assert((await snapshot(wt)).ok, 'the widget device of the same user still works');
  eq(await unpair('zlw_' + '0'.repeat(64)), { ok: false, error: 'invalid_token' }, 'unknown token');
  const tmp = await pairDevice(S1, 'temp widget');
  eq(await unpair(tmp), { ok: true }, 'widget_unpair still works for widget tokens');
  eq(await snapshot(tmp), { ok: false, error: 'revoked' }, 'widget token revoked');
});

test('migrations re-apply with data present: nothing lost or changed', async () => {
  const count = async () => {
    const out = {};
    for (const t of [...SYNCED, ...WIDGET_TABLES]) out[t] = await val(`select count(*)::int from public.zerolife_${t}`);
    out.digest = await val(`select md5(string_agg(to_jsonb(e)::text, '' order by user_id, id)) from public.zerolife_routine_entries e`);
    out.bucket = await val(`select count(*)::int from storage.buckets`);
    return out;
  };
  const before = await count();
  await applyMigrations();
  eq(await count(), before, 'row counts and content unchanged');
  assert((await snapshot(S.tokens.A)).ok, 'tokens still valid after re-apply');
});

test('delete_my_data: removes every ZeroLife row of the caller only', async () => {
  const countFor = async (u) => {
    let n = 0;
    for (const t of [...SYNCED, 'widget_devices', 'widget_pairing_codes', 'widget_ops', 'widget_counters', 'widget_shortcut_ops', 'widget_reminder_log']) n += await val(`select count(*)::int from public.zerolife_${t} where user_id = $1`, [u]);
    return n;
  };
  const aBefore = await countFor(U.A);
  const bBefore = await countFor(U.B);
  const gBefore = await countFor(U.G);
  assert(aBefore > 30 && bBefore > 0, 'both users have data');
  const r = await as(U.A, () => val(`select public.zerolife_delete_my_data() as r`));
  assert(r.ok, 'delete ok');
  eq(r.total, aBefore, 'total = number of A rows');
  eq(Object.keys(r.deleted).length, 35, 'counts for 29 synced + 6 server-only tables');
  eq([r.deleted.widget_counters, r.deleted.widget_shortcut_ops, r.deleted.widget_reminder_log], [1, 0, 0], 'v2 server-only tables covered (A has a quote-ring counter)');
  assert(r.deleted.widget_devices >= 5 && r.deleted.routine_entries > 5 && r.deleted.journal_entries === 1, 'per-table counts');
  eq(await countFor(U.A), 0, 'A has no rows left');
  eq(await countFor(U.B), bBefore, 'B untouched');
  eq(await countFor(U.G), gBefore, 'G untouched');
  eq(await snapshot(S.tokens.A), { ok: false, error: 'invalid_token' }, 'A tokens gone');
  assert((await snapshot(S.tokens.B)).ok, 'B device still works');
  eq(await val(`select count(*)::int from auth.users where id = $1`, [U.A]), 1, 'auth user itself is not deleted');
  const again = await as(U.A, () => val(`select public.zerolife_delete_my_data() as r`));
  eq([again.ok, again.total], [true, 0], 'second call is a no-op');
});

/* ═════════════════════════════ RUN ═════════════════════════════ */

async function main() {
  const t0 = Date.now();
  db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(readFileSync(STANDINS, 'utf8'));
  console.log(`ZeroLife SQL tests — ${(await val('select version()')).split(' (')[0]} (PGlite), ${tests.length} tests\n`);

  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const t of tests) {
    const s = Date.now();
    try {
      await t.fn();
      passed++;
      console.log(`  PASS  ${t.name} (${Date.now() - s} ms)`);
    } catch (e) {
      await setRole(null).catch(() => {});
      if (e instanceof Skip) {
        skipped++;
        console.log(`  SKIP  ${t.name} — ${e.message}`);
      } else {
        failed++;
        console.log(`  FAIL  ${t.name}\n        ${String(e.message).replace(/\n/g, '\n        ')}`);
      }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped — ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await db.close();
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
