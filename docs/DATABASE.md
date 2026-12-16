# ZeroLife — database (Supabase)

ZeroLife's backend is an **independent Supabase project** (Postgres 15+). It shares nothing
with any other project. The authoritative interfaces are [`CONTRACTS.md`](./CONTRACTS.md) and
[`V2_CONTRACTS.md`](./V2_CONTRACTS.md); this document explains how the database implements them,
how it is secured, and how to deploy it. Measured storage growth: [`STORAGE.md`](./STORAGE.md).

| File | Purpose |
|---|---|
| `supabase/migrations/20261215000100_zerolife_core.sql` | private schema, 29 synced tables, envelope guard, RLS, grants, `zerolife_pull`, `zerolife_delete_my_data` |
| `supabase/migrations/20261215000200_zerolife_widgets.sql` | widget tables, internal helpers, pairing / device / snapshot / set-status / undo / unpair RPCs |
| `supabase/migrations/20261215000300_zerolife_storage.sql` | private bucket `zerolife-private` + owner-folder policies |
| `supabase/migrations/20261215000400_zerolife_hardening.sql` | security review round 1: replaces `zerolife_widget_snapshot` / `zerolife_widget_set_status` (same signatures) + two private helpers; function replacements and grants only |
| `supabase/migrations/20261216000500_zerolife_v2.sql` | v2: `quote_history.tags`, `expenses.is_refund`, `recurring_expenses.anchor_day`, device `kind`; 3 server-only tables; bounded widget quote ring; `zerolife_widget_snapshot_v2`; integration codes; Shortcuts RPCs (log / overview / reminders); scope enforcement; weight progress, net spend, 730-day window, activities by kind |
| `supabase/tests/run-sql-tests.mjs` | local test harness (PGlite) — `npm run test:sql`; also runs every vector of `docs/fixtures/reminder-cases.json` against the SQL reminder rules |
| `supabase/tests/storage-sim.mjs` | storage simulation (1 / 3 / 5 / 10 years of one user's data) — results in [`STORAGE.md`](./STORAGE.md) |
| `supabase/tests/supabase-standins.sql` | **test-only** stand-ins for Supabase's roles/auth/storage; never apply to a real project |

All migrations are **non-destructive and re-runnable** (`create … if not exists`,
`alter table … add column if not exists`, `create or replace`, guarded policy creation; no
`drop` / `truncate`). The tests re-apply every file with data present and scan for destructive
statements.

---

## 1. Tables

### Synced tables (29) — `public.zerolife_<name>`

One per entry of `TABLES` in `src/data/tables.ts`, with identical column names (the test
harness parses the TypeScript interfaces and fails if a column is missing or extra).

| Area | Tables |
|---|---|
| Settings & routine | `settings` (one row, `id = 'main'`), `routine_versions`, `routine_entries`, `vacations` |
| Body | `weight_logs`, `body_measurements` (P) |
| Gym | `workouts` |
| Reading | `books`, `reading_sessions` |
| Money | `expense_categories`, `expenses`, `recurring_expenses` |
| Learning & growth | `learning_logs`, `learning_resources`, `certifications`, `growth_logs` |
| Habits, goals, tasks | `habits`, `habit_logs`, `goals`, `tasks` |
| Daily | `sleep_logs`, `water_logs`, `focus_sessions`, `journal_entries` (P), `events` |
| Wisdom & meta | `quote_history`, `gita_progress`, `achievements`, `attachments` (P) |

(P) = `PRIVATE_TABLES`: never read by any widget RPC.

Every synced table has the envelope `user_id, id, created_at, updated_at, client_updated_at,
deleted_at`, primary key `(user_id, id)`, an index on `(user_id, updated_at)` (pull cursor), and
— for `DATED_TABLES` — `(user_id, local_date)`. Extra indexes serve the widget RPCs
(`routine_versions (user_id, effective_from)`, `vacations (user_id, start_date, end_date)`,
`quote_history (user_id, shown_at)`). Check constraints enforce the ranges in CONTRACTS §1
(weights, ratings, enums, text lengths, jsonb shape/size, https-only cover URLs, date range
2000–2100). There are deliberately **no foreign keys between user rows** (offline clients may
push children before parents); `user_id` references `auth.users` with `on delete cascade`.

Columns added in v2 (`…000500`): `quote_history.tags text[]` (ZeroWisdom context tags at
selection time, `null` for manual picks; CHECK: at most 12 entries of at most 32 chars, no NULL
entries, one dimension), `expenses.is_refund boolean not null default false` (amount stays
positive; every server total is net), `recurring_expenses.anchor_day smallint` (1–31, client
logic only). `src/data/columns.ts` is regenerated from the migrations (`node scripts/gen-columns.mjs`).

### Server-only tables (7) — no API access at all

All prefixed `zerolife_widget_` (never synced; `gen-columns` skips them): RLS on, **no policies,
no privileges** for `anon` / `authenticated`, identity sequences revoked. Reachable only through
the `SECURITY DEFINER` RPCs.

| Table | Contents |
|---|---|
| `zerolife_widget_devices` | one row per paired device: `kind` (`widget` \| `shortcuts`), `name`, `token_hash` (sha256 hex, unique), `created_at`, `last_seen_at`, `expires_at`, `revoked_at`, `recent_calls` (rate-limit window) |
| `zerolife_widget_pairing_codes` | `kind`, `code_hash` (sha256 hex of the normalised code), `device_name`, `expires_at`, `used_at` |
| `zerolife_widget_ops` | widget idempotency + undo log: `(device_id, op_id)` unique, `kind`, `local_date`, `activity_id`, previous status/reason/completed_at, `new_status`, `undone_at`, stored `result` (pruned after 90 days) |
| `zerolife_widget_pair_attempts` | failed pairing attempts (time + reason only, no user data) for the global limit |
| `zerolife_widget_shortcut_ops` | Shortcuts idempotency: `(device_id, op_id)` unique, `action`, `local_date`, stored `result` (pruned after 90 days) |
| `zerolife_widget_reminder_log` | reminders delivered through Shortcuts: one row per `(user, local_date, key)` (pruned after 30 days) |
| `zerolife_widget_counters` | per-user counters; `quote_widget` drives the widget quote ring (one row per user) |

### Private schema `zerolife_private`

Helper functions only (envelope trigger, token auth with scope, eligibility, day summaries,
gym count by kind, weight progress, net spend, quote ring, reminder rules, time-zone and
safe-JSON helpers). It is not in the API's exposed schemas, `anon` /
`authenticated` have no `USAGE` on it, and `EXECUTE` is revoked from `PUBLIC` on every function.
**Keep it out of Settings → API → Exposed schemas.**

---

## 2. Sync & RLS model

- **Envelope guard** (`zerolife_private.envelope_guard`, `BEFORE INSERT OR UPDATE`, security
  invoker): the server sets `updated_at := now()` on every accepted write (the pull cursor);
  `user_id`, `id` and `created_at` can never change on update; an update whose
  `client_updated_at` is older than the stored one is ignored (row and `updated_at` unchanged).
- **RLS** is enabled on every table. Synced tables have four policies for `authenticated` only,
  all `user_id = (select auth.uid())` (the sub-select is evaluated once per statement).
- **Privileges**: Supabase's default privileges grant `ALL` on new public tables to `anon` and
  `authenticated`; the migration revokes that and grants `authenticated` exactly
  `SELECT, INSERT, UPDATE, DELETE` (no `TRUNCATE` — it bypasses RLS). `anon` has nothing on any
  ZeroLife table. The test stand-ins emulate those Supabase defaults so the revokes are proven.
- **`zerolife_pull(p_since)`** is `SECURITY INVOKER` (RLS applies) and also filters by
  `auth.uid()` explicitly; one static query over all 29 tables, tombstones included.
- **`zerolife_delete_my_data()`** is `SECURITY DEFINER`, `authenticated` only, and deletes only
  rows where `user_id = auth.uid()` (synced tables + all six per-user server-only tables: devices,
  codes, widget ops, Shortcuts ops, reminder log, counters). Storage files are removed
  by the client through the Storage API first (Supabase blocks SQL deletes on `storage.objects`).
  The `auth.users` account itself is not deleted.

---

## 3. Widget and Shortcuts security model

The Scriptable widget and the Shortcuts integration never hold a Supabase session or the user's
password. Each holds the public anon key plus a **device token** of one **kind**:

| Kind | RPCs it may call (anything else answers `{ok:false, error:'wrong_scope'}`) |
|---|---|
| `widget` | `zerolife_widget_snapshot`, `zerolife_widget_snapshot_v2`, `zerolife_widget_set_status`, `zerolife_widget_undo`, `zerolife_widget_unpair` |
| `shortcuts` | `zerolife_shortcut_log`, `zerolife_shortcut_overview`, `zerolife_shortcut_reminders`, `zerolife_widget_unpair` |

`zerolife_pair_device` (code, no token) redeems codes of both kinds. `zerolife_widget_unpair` is
the only kind-neutral token RPC: it revokes exactly the calling device's own row ("Unpair
Shortcuts" uses it with the Shortcuts token). A Shortcuts token has **no read-only access** to the
widget snapshot. Both kinds use the `zlw_` + 64 hex token format. Scope is checked in
`zerolife_private.device_auth` after `revoked` / `expired` and before the rate limit, so a
wrong-scope call is neither counted nor renews the device.

**Pairing**
1. In the PWA (signed in), `zerolife_create_pairing_code` (kind `widget`) or
   `zerolife_create_integration_code(p_kind, p_device_name)` (`widget` | `shortcuts`) creates an
   8-character code from a 32-symbol alphabet (no `0/O/1/I`; ≈ 40 bits from `gen_random_bytes`,
   unbiased) valid for **10 minutes**, single use. Only `sha256(code)` is stored; the caller's
   previous unused codes **of the same kind** are deleted. The device inherits the code's kind
   (default name `Widget` / `Shortcuts`); `zerolife_list_devices` returns `kind`.
2. The widget calls `zerolife_pair_device(code)` as `anon`. Code normalisation is
   case/separator-insensitive. Unknown / used / expired / malformed codes all answer
   `invalid_code` and are recorded as failed attempts. **Global limit: 10 failed attempts per
   rolling 15 minutes** (serialised with an advisory lock); while the limit is reached every
   call returns `rate_limited` before the code is examined, so a correct guess cannot slip
   through. Online brute force of a 40-bit code at ≤ 10 guesses / 15 min is infeasible.
3. On success the code is consumed and a device token `zlw_` + 64 hex chars (32 random bytes)
   is returned **exactly once**. Only `sha256(token)` is stored — a database dump does not
   reveal usable tokens.

**Every token call** (`zerolife_private.device_auth`; `widget_auth` = `device_auth(token, 'widget')`)
- strict token format check, lookup by hash with a row lock (serialises a device's calls, which
  makes `op_id` idempotency race-free);
- `revoked` → refused; `expires_at` passed → `expired` (90 days **without use**: each accepted
  call slides `expires_at` to `now() + 90 days`); token of the other kind → `wrong_scope`;
- **rate limit: 240 accepted calls per device per rolling hour** (exact sliding window kept in
  `recent_calls`; rejected calls are not counted and do not renew the device).

**RPC hygiene** — every `SECURITY DEFINER` function: `set search_path = ''`, fully qualified
names (pgcrypto via `extensions.digest` / `extensions.gen_random_bytes`), validates all inputs,
scopes every statement to the token's / caller's user, returns `{ok:false,error}` instead of
raising for expected failures, `EXECUTE` revoked from `PUBLIC`/`anon`/`authenticated` then
granted only to the documented roles (account RPCs: `authenticated`; token RPCs: `anon` +
`authenticated`). The tests assert these grants and the pinned `search_path`.

**Data minimisation** — the snapshot reads only what the widget shows. Journal, body
measurements, attachments, notes, book passages and quote favourites are never selected. The
user's own custom quotes are sent sanitised (objects with a non-blank string `t` only, fields
clipped to `id` 64 / `t` 280 / `c` 32 chars, at most 200, extra keys dropped). The quote
`categories` and `hidden` lists are never passed through verbatim: only JSON strings are kept,
trimmed, blanks dropped, clipped (category ids 40 chars, hidden ids 64), at most 50 categories
and 1000 hidden ids, `[]` when not an array — so nested JSON from settings cannot reach the widget.
Privacy flags in `settings.data.widget` (`hideWeight`, `hideExpenses`, `hideReadingTitle`) are
applied **in SQL**, so hidden values never leave the database — in the widget snapshots and in
the Shortcuts overview, including its `text` line.

**Snapshot payload rules (v1 and v2)** — `routine.history` covers **730 days** (731 values,
§H D-18); `weight.start_kg` falls back to the earliest weigh-in and `weight.progress` follows the
§H D-05 rule (maintain: `1 − |cur − target| / 2` from current and target only; loss / gain: null
without a start or with a span ≤ 0; clamped 0–1, 4 decimals); `expenses.month_minor` is **net**
(expenses minus refunds, §H D-25, may be negative); gym days count completed entries whose
activity id is `gym` or any id that had kind `gym` in a live routine version (the app's
`kindIds`), or a workout (§H D-23).

**Snapshot v2** — `zerolife_widget_snapshot_v2(p_token, p_shown_quote, p_shown_tags)` returns the
v1 payload plus `data_version: 2`, `quotes.current` (newest non-deleted `quote_history` row of any
source shown in the last 24 h; rows dated > 5 minutes ahead of the server are ignored; only ids
matching `[A-Za-z0-9_.:-]{1,64}`; tags filtered to the §B vocabulary, de-duplicated, ≤ 12) and
`quotes.engine` (`contextual`, `min_rotate_min` / `max_rotate_min` as integers 1–1440,
max ≥ min, defaults 45 / 120). `p_shown_tags` must be ≤ 12 vocabulary tags (else
`invalid_input`). v1 stays callable with the same signature.

**Quote ring (bounded history)** — every widget pick (v1 or v2) is written to
`quote_history.id = 'qh:widget:<n % 200>'`, where `n` is a server-side per-user counter: at most
200 widget rows per user, forever. A reused slot is overwritten (and revived if the app
tombstoned it) with `client_updated_at = greatest(now(), stored)`, so the app pulls the change.
v1 keeps its one-hour de-duplication; v2 skips the write when the pick already is the current
quote, so reporting it again never moves the rotation. Older v1 rows `qh:w:<uuid>` are left as
they are (no data is deleted by a migration).

**Writes** — `set_status` / `undo` only accept today or yesterday (user time zone, server
clock), only eligible activities, only intended statuses, only activity ids of **1–64
characters without control characters** (else `invalid_activity` — the entry id
`re:<YYYY-MM-DD>:<activity_id>` then always fits the 120-character id limit instead of failing
with an HTTP 500); they are idempotent per
`(device, op_id)`; undo reverts only if the entry is unchanged since (`conflict` otherwise) and
never touches workouts or any other table. An undo may name the exact op it reverts
(`p_target_op_id`, any of the same user's devices, not yet undone), so an offline-queued undo
cannot revert a different, later tap; without it the latest un-undone op of that date is reverted.

**Shortcuts writes** — `zerolife_shortcut_log(p_token, p_op_id, p_action, p_payload,
p_local_date)` accepts eight actions with server-side ranges (weight 20–400 kg with ≤ 2 decimals;
amount_minor integer 1–10,000,000,000; pages 1–2000 / page 1–100000 and ≤ total_pages; minutes
1–1440; ml 1–5000; category_id / topic / activity_id 1–64 chars, merchant ≤ 120, payment_method in
the app's set; strings trimmed, no control characters; payload ≤ 2048 bytes). It is idempotent per
`(device, op_id)` (stored result replayed) and every row id is deterministic (`sc_` + 40 hex of
`sha256(device_id:op_id)`, routine entries `re:<date>:<activity>`), so even a replay after the op
log was pruned cannot duplicate a record. Dates: today or yesterday in the user's time zone.
`gym` / `routine` complete the routine entry with `set_status` eligibility and semantics;
`cyber` / `growth` insert a learning / growth log (`category` = topic, `''` without one) and
complete the scheduled activity of that kind only if it is still open (the app's autoComplete);
`reading {page}` never moves the book backwards. Failed calls write nothing.

**Reminders** — `zerolife_shortcut_reminders(p_token)` builds the §E input from the user's data
and evaluates `zerolife_private.reminders_due`, a pure function over exactly the fixture `input`
object; it passes every vector in `docs/fixtures/reminder-cases.json`. Delivered keys are logged
per user and date (a per-user advisory lock makes the daily cap exact across devices); titles and
bodies are fixed server-side text with no numbers or private values; setting keys that are not
`[A-Za-z0-9_-]{1,40}` are ignored.

**Revocation** — PWA → `zerolife_revoke_device(id)` (either kind); widget or Shortcuts →
`zerolife_widget_unpair(token)` (revokes only the calling device; authenticated and rate-limited
like any token call). Both take effect on the next call. Deleting data
(`zerolife_delete_my_data`) also deletes all devices.

---

## 4. Storage

Private bucket `zerolife-private`: 5 MB per object, `image/jpeg`, `image/png`, `image/webp`,
`image/heic`, `application/pdf`. Paths `<user_id>/<attachment id>`. Four policies on
`storage.objects` (`zerolife_private_owner_*`) let `authenticated` users select / insert /
update / delete only inside their own folder of this bucket; `anon` has no policy. Reads use
short-lived signed URLs. If the bucket already exists the migration leaves its settings alone —
check them in Dashboard → Storage.

---

## 5. Applying the migrations to the ZeroLife project

> **WARNING — verify the target first. The project ref / URL must be the ZeroLife project — never the
> another app's project. Check the project name in the Dashboard header and the
> ref in the URL (`https://supabase.com/dashboard/project/<ref>`) before running anything.**

### Option A — Dashboard SQL editor
1. Open the **ZeroLife** project → SQL Editor.
2. Paste and run each file **in order**: `…000100_zerolife_core.sql`, then `…000200_zerolife_widgets.sql`,
   then `…000300_zerolife_storage.sql`, then `…000400_zerolife_hardening.sql`, then
   `…20261216000500_zerolife_v2.sql`. Each is safe to re-run,
   but re-running an older file alone reverts the functions that a later file replaced — always
   re-run the whole sequence in order.
3. (Optional, if you later switch to the CLI) mark them as applied so `db push` does not re-run them:
   `supabase migration repair --status applied 20261215000100 20261215000200 20261215000300 20261215000400 20261216000500`.

### Option B — Supabase CLI
```bash
supabase login
supabase link --project-ref <ZeroLife project ref>   # double-check this is your ZeroLife project
supabase db push --dry-run                           # review the list of migrations
supabase db push
```

### After applying
- Settings → API → Exposed schemas: `public` (and Supabase's defaults) only — **not** `zerolife_private`.
- Quick checks in the SQL editor:
  ```sql
  select count(*) from pg_tables where schemaname = 'public' and tablename like 'zerolife_%';   -- 36
  select count(*) from pg_policies where tablename like 'zerolife_%';                          -- 116
  select has_table_privilege('anon', 'public.zerolife_settings', 'select');                    -- false
  select count(*) from pg_proc where prosecdef and proname like 'zerolife\_%';                  -- 14
  select id, public, file_size_limit from storage.buckets where id = 'zerolife-private';       -- public = false
  ```
- Put only the project URL and the **anon** key in the PWA build (`VITE_SUPABASE_URL`,
  `VITE_SUPABASE_ANON_KEY`). The service-role key is never needed by ZeroLife.

### Testing locally
```bash
node supabase/tests/run-sql-tests.mjs     # or: npm run test:sql
```
Runs everything in an in-process Postgres (PGlite) with test-only Supabase stand-ins; no network.
`node supabase/tests/storage-sim.mjs` reproduces the storage numbers in [`STORAGE.md`](./STORAGE.md).

---

## 6. Rollback & incident switches

Migrations are **forward-only**: never edit an applied migration; fix things with a new,
later-dated migration. Because nothing here drops data, "rolling back" means disabling.

- **Disable the widget and Shortcuts immediately** (data untouched, PWA unaffected):
  ```sql
  revoke execute on function public.zerolife_pair_device(text, text),
                             public.zerolife_widget_snapshot(text, text),
                             public.zerolife_widget_snapshot_v2(text, text, text[]),
                             public.zerolife_widget_set_status(text, text, date, text, text),
                             public.zerolife_widget_undo(text, text, date, text),
                             public.zerolife_widget_unpair(text),
                             public.zerolife_shortcut_log(text, text, text, jsonb, date),
                             public.zerolife_shortcut_overview(text),
                             public.zerolife_shortcut_reminders(text)
    from anon, authenticated;
  ```
  Re-enable with the matching `grant execute … to anon, authenticated` (as in the migration).
- **Disable Shortcuts only:** the same statement with just the three `zerolife_shortcut_*`
  functions; `update public.zerolife_widget_devices set revoked_at = now() where kind = 'shortcuts' and revoked_at is null;`
  kills the Shortcuts tokens only.
- **Kill all device tokens:** `update public.zerolife_widget_devices set revoked_at = now() where revoked_at is null;`
- **Stop new pairings only:** revoke execute on `zerolife_create_pairing_code(text)` and
  `zerolife_create_integration_code(text, text)` from `authenticated`.
- Re-running the migrations (all of them, in order) restores functions, grants and missing policies.
  Re-running only an older file would bring back the earlier versions of the functions that
  `…000400_zerolife_hardening.sql` and `…000500_zerolife_v2.sql` replace (for example the
  pre-v2 `widget_auth` without scope checks) — always finish with the newest file.

---

## 7. Free-tier notes

- Limits change — **verify current quotas on <https://supabase.com/pricing> and in the
  Dashboard** (database size, storage, egress, MAU). ZeroLife's footprint is small: measured
  ≈ 2.8 MB of table data per year of heavy single-user use (PGlite; see [`STORAGE.md`](./STORAGE.md)),
  ≤ 5 MB attachments, one snapshot per widget refresh (~hourly) capped at 240 calls/hour/device.
- **Free projects are paused after a period of inactivity.** While paused the PWA keeps working
  offline (local-first) and the widget shows its cached/stale state; restore the project from the
  Dashboard. Check the pricing/docs pages for what currently counts as activity.
- Free projects have no point-in-time recovery: use the app's export for backups.
- Housekeeping is automatic and opportunistic: widget ops and Shortcuts ops > 90 days, reminder
  log rows > 30 days, pairing codes and failed attempts > 1 day are pruned by the RPCs; widget
  quote history is a fixed 200-slot ring. No cron job is required.
