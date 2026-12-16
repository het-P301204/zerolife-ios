# ZeroLife — shared contracts

This document is the single source of truth shared by the PWA (`src/`), the Supabase
migrations (`supabase/`) and the Scriptable widget (`widget/ZeroLife.js`).
Changing anything here requires updating all three.

The ZeroLife backend is an **independent Supabase project** used by nothing else.
Nothing here reads or writes any other project.

---

## 1. Tables

All ZeroLife tables live in schema `public` with the prefix `zerolife_`, one per entry of
`TABLES` in `src/data/tables.ts` (e.g. `zerolife_routine_entries`). Private helper
functions live in schema `zerolife_private`, which is **not** exposed through the API.

### Envelope columns (every synced table)

| column | type | notes |
|---|---|---|
| `user_id` | `uuid not null default auth.uid() references auth.users(id) on delete cascade` | owner |
| `id` | `text not null check (char_length(id) between 1 and 120)` | client-generated |
| `created_at` | `timestamptz not null default now()` | preserved on update |
| `updated_at` | `timestamptz not null default now()` | **always** set to `now()` by trigger on insert and update — pull cursor |
| `client_updated_at` | `timestamptz not null default now()` | last-writer-wins guard |
| `deleted_at` | `timestamptz null` | soft delete / tombstone |

Primary key: `(user_id, id)`. Index: `(user_id, updated_at)`. Tables with `local_date`
(`DATED_TABLES`) also get `(user_id, local_date)`.

### Field mapping

Every other field of each TypeScript interface in `src/data/tables.ts` becomes a column
with **exactly the same name**:

- `string` → `text` (with sensible length checks: names/titles ≤ 300, notes/bodies ≤ 20 000)
- `ISODate` → `date` (check between `2000-01-01` and `2100-12-31`)
- `ISOTime` → `timestamptz`
- `number` → `integer`, except: `weight_kg`, `*_cm`, `body_fat_pct`, `value`, `target_value`,
  `start_value`, `current_value` → `numeric(10,2)`; `amount_minor` → `bigint check (amount_minor > 0 and amount_minor < 1000000000000)`
- `boolean` → `boolean`
- arrays / objects (`activities`, `exercises`, `passages`, `milestones`, `subtasks`, `gratitude`,
  `achievements`, `tags`, `days`, `data`) → `jsonb`
- string unions → `text` with a `check (col in (...))` constraint
- `| null` → nullable; otherwise `not null` with the obvious default where one exists

Required validation (at minimum): `weight_kg between 20 and 400`; `rating between 1 and 5`;
`quality between 1 and 5`; `mood between 1 and 5`; `pages >= 0`; `current_page >= 0`;
`total_pages > 0` when not null; `ml between 1 and 10000`; `progress_pct between 0 and 100`;
`priority between 1 and 4`; `duration_min between 0 and 1440`; `planned_min between 1 and 600`.

Foreign keys between user rows are **not** enforced with FK constraints (offline clients may
push children before parents); integrity is handled by the app. Cross-table references are
`text` ids.

Additional server-side checks (a push violating them fails, so the app must respect them):
`settings.id = 'main'`; `jsonb` columns must have the right shape (`data` an object, the
others arrays) and bounded size (`settings.data` ≤ 256 KB, `books.passages` ≤ 256 KB,
journal arrays ≤ 32 KB each, `habits.days` ≤ 1 KB, the rest ≤ 64 KB); `books.cover_url` is
`null`, `''` or `https://…`; `learning_resources.url` is `null`, `''` or `http(s)://…`;
`vacations.end_date >= start_date`; all `local_date`-style dates between 2000-01-01 and 2100-12-31.

### Write semantics (PostgREST upsert)

The PWA pushes rows with `supabase.from('zerolife_<t>').upsert(rows, { onConflict: 'user_id,id' })`,
always including `user_id`. A trigger `zerolife_private.envelope_guard()` runs
`BEFORE INSERT OR UPDATE` on every synced table:

- INSERT: `updated_at := now()`; `user_id := coalesce(user_id, auth.uid())`
  (`created_at` / `client_updated_at` default to `now()` when sent as null).
- UPDATE: if `new.client_updated_at < old.client_updated_at` → `return old` (stale write
  ignored, `updated_at` does not move); else `updated_at := now()`, `created_at := old.created_at`,
  `user_id := old.user_id`, `id := old.id` (a row's identity can never be renamed, so other
  devices never keep a ghost row). An equal `client_updated_at` is applied.

Timestamps come back from the server as `2026-12-15T10:35:37.553123+00:00` (UTC offset form,
microseconds), not JS `toISOString()` form: compare them as instants (`Date.parse`), not as strings.

### Pull RPC

```
zerolife_pull(p_since timestamptz) returns jsonb      -- SECURITY INVOKER, authenticated only
→ { "server_time": "<now()>", "rows": { "<short table name>": [ <row as json>, ... ], ... } }
```

Returns every row of every synced table owned by `auth.uid()` with `updated_at > p_since`
(tombstones included). Table keys use the short name (`weight_logs`, not `zerolife_weight_logs`).
Pass `'-infinity'` (or `null`) for a full pull. The client keeps `max(updated_at)` as its cursor and
re-pulls with a 2-minute overlap. Every table key is always present (empty array when nothing changed).

### Delete-my-data RPC

```
zerolife_delete_my_data() returns jsonb               -- SECURITY DEFINER, authenticated only
→ { "ok": true, "deleted": { "<short table name>": <count>, ..., "widget_devices": n,
                              "widget_pairing_codes": n, "widget_ops": n }, "total": n }
```

Hard-deletes every ZeroLife row of `auth.uid()` (all synced tables + widget devices, pairing
codes and ops) and nothing else. It does **not** delete storage objects (Supabase blocks direct
SQL deletes on `storage.objects`): the client removes `<user_id>/…` files through the Storage
API first. It does not delete the `auth.users` account. Not signed in → `{ ok: false, error: "invalid_token" }`.

### RLS

RLS enabled on every table. For each synced table, policies for role `authenticated` only:
select / insert / update / delete `using (user_id = (select auth.uid()))` and
`with check (user_id = (select auth.uid()))`. `authenticated` gets exactly SELECT / INSERT /
UPDATE / DELETE (no TRUNCATE, REFERENCES or TRIGGER); `anon` has no table privileges at all.
Widget access happens **only** through the `SECURITY DEFINER` RPCs below; the widget tables
(`zerolife_widget_*`) have RLS on, no policies and no privileges for `anon` / `authenticated`.

### Storage

Private bucket `zerolife-private` (5 MB limit; `image/jpeg`, `image/png`, `image/webp`,
`image/heic`, `application/pdf`). Object path `<user_id>/<attachment id>`. Policies on
`storage.objects` for `authenticated`: select/insert/update/delete only when
`bucket_id = 'zerolife-private' and (storage.foldername(name))[1] = auth.uid()::text`.
Reads use short-lived signed URLs.

---

## 2. Default routine (seeded by the app as the first `routine_versions` row)

| id | short | sub | block | days | kind |
|---|---|---|---|---|---|
| `sleep8` | Sleep 8h | Last night | morning | all | sleep |
| `walk` | Walk | Morning walk | morning | all | walk |
| `read` | Read | Book time | morning | all | read |
| `growth` | Grow | Speaking & skills | morning | all | growth |
| `cyber` | Cyber | Security learning | morning | all | cyber |
| `gym` | Gym | Evening session | evening | Mon–Sat (Sunday = planned rest) | gym |
| `explore` | Explore | Chill & research | evening | all | explore |
| `bedtime` | Bed 11:30 | Tonight | evening | all | bedtime |

Office hours 10:30–18:30 are a protected block, never an activity.

Activity ids are 1–64 characters with no control characters (enforced by the widget RPCs and by
the PWA's `saveRoutine`; custom activities get generated ids of about 22 characters).

### Eligibility of an activity on date `d`

1. Version = the `routine_versions` row with the greatest `effective_from <= d` (not deleted).
   When several non-deleted versions share that `effective_from`, the one with the greatest
   `client_updated_at` wins (`order by effective_from desc, client_updated_at desc, id desc limit 1`),
   so a user edit saved on the same day overrides the seeded `rv:default`. No version → nothing scheduled.
2. Activity is scheduled if `extract(dow from d)` ∈ `days`.
3. If `d` falls inside any non-deleted `vacations` row → nothing is eligible (vacation day).
4. An entry with `status = 'not_applicable'` removes the activity from the denominator.
5. Day summary: `e` = scheduled minus not-applicable; `c` = entries with `status = 'completed'`
   **among the scheduled activities** (a completion of an unscheduled activity, e.g. gym on a
   Sunday, does not count in `c`, so `c ≤ e`). Entries are matched on `(local_date, activity_id)`,
   ignoring tombstones. `e = 0` is a rest/vacation day: it neither breaks nor extends the streak.

### Streak (computed by clients from day summaries)

A day *qualifies* when `e > 0 and c / e >= streak_threshold` (settings, default 0.75).
Walk backwards from today: today counts only if it already qualifies (a pending today never
breaks the streak); days with `e = 0` are skipped; the first non-qualifying day ends the streak.

### Gym attendance (single source of truth)

A date counts as a gym day when the `gym` routine entry (`activity_id = 'gym'`) is `completed`
**or** a non-deleted `workouts` row exists for that date (a date with both counts once).
`skipped` = skipped; `not_applicable` with reason `rest` / `sick` = planned rest / sick day.
Undoing the checklist never deletes workouts. The widget's `month_count` = gym days from the 1st
of the current month up to today (user tz).

---

## 3. Widget RPCs (SECURITY DEFINER, schema `public`)

Grants: the account RPCs (`zerolife_create_pairing_code`, `zerolife_list_devices`,
`zerolife_revoke_device`) are executable by `authenticated` only. The device-token RPCs
(`zerolife_pair_device`, `zerolife_widget_snapshot`, `zerolife_widget_set_status`,
`zerolife_widget_undo`, `zerolife_widget_unpair`) are executable by `anon` and `authenticated` — the token (or pairing
code) is the credential, never the caller's role. `PUBLIC` has execute on none of them.

All widget RPCs take the device token in the **request body** (never a URL), return `jsonb`,
and never raise for expected failures: they return `{ "ok": false, "error": "<code>" }`
with codes `invalid_token`, `expired`, `revoked`, `rate_limited`, `invalid_input`,
`invalid_activity`, `not_eligible`, `nothing_to_undo`, `conflict`, `invalid_code`. (A malformed `date` / `uuid`
argument is rejected by PostgREST before the function runs — send valid values.)

Device tokens are 32 random bytes, hex (lower-case), prefixed `zlw_`; only `sha256(token)` (hex)
is stored. Token checks, in order: format → unknown (`invalid_token`) → `revoked` → `expired` →
`rate_limited`. A device expires after **90 days without use**: every authenticated call
(even one that then returns `not_eligible` etc.) slides `expires_at` to `now() + 90 days` and
sets `last_seen_at`. Rate limit: 240 accepted calls per device per rolling hour; rejected
(`rate_limited`) calls are not counted and do not renew the device.

`p_op_id` (set_status / undo): 1–120 chars of `[A-Za-z0-9_.:-]`, else `invalid_input`.

### `zerolife_create_pairing_code(p_device_name text default null) → jsonb` (authenticated only)

Creates a single-use code, 8 chars from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, valid 10 minutes,
stored hashed. Deletes the caller's previous unused codes. `p_device_name` is optional
(trimmed, ≤ 100 chars, no control characters, else `invalid_input`).
→ `{ ok, code: "ABCD-EFGH", expires_at }`

### `zerolife_pair_device(p_code text, p_device_name text default null) → jsonb` (anon)

Normalises the code (upper-case, strip non-alphanumerics), enforces a global limit of
10 failed attempts per 15 minutes, consumes the code, creates a device.
→ `{ ok, token: "zlw_…", device_id, expires_at }` (the token is returned exactly once)

Unknown, already-used, expired and malformed codes all return `invalid_code` (indistinguishable)
and each counts as a failed attempt. While 10 failures are recorded in the last 15 minutes every
call returns `rate_limited` **before** the code is looked at (not counted, code not consumed).
Device name = `p_device_name` if given, else the name passed to `create_pairing_code`, else `Widget`.

### `zerolife_list_devices() → jsonb` / `zerolife_revoke_device(p_device_id uuid) → jsonb` (authenticated)

List: `[{ id, name, created_at, last_seen_at, expires_at, revoked_at }]` for the caller,
newest first, including revoked/expired devices (never the hash); `[]` when not signed in.
Revoke sets `revoked_at = now()` for the caller's device (idempotent: an already revoked device
keeps its original time) → `{ ok, id, revoked_at }`; a device that does not exist or belongs to
someone else → `invalid_input`.

### `zerolife_widget_snapshot(p_token text, p_shown_quote text default null) → jsonb` (anon)

One consolidated request per widget refresh. If `p_shown_quote` is given (1–64 chars of
`[A-Za-z0-9_.:-]`, else `invalid_input`), a `quote_history` row (`source = 'widget'`,
`id = 'qh:w:<random>'`) is recorded — at most once per quote per hour. Privacy flags are enforced
**server-side**: hidden metrics are returned with `hidden: true` and every value `null`
(`weight`, `expenses`); `hideReadingTitle` returns `reading.title_hidden: true` with `title` and
`author` null (pages still shown). Malformed settings never break the snapshot (safe defaults;
unknown time zone → `Asia/Kolkata`). Also prunes this user's widget ops older than 90 days.

Field rules: `routine.activities` is `[]` on a vacation day (nothing is eligible);
`history` uses the §2 rules; `last_op` = the most recent un-undone `set_status` op of the user
for today (any device) — exactly the op `undo` would revert; `weight.current_kg` = latest
non-deleted log by `local_date`; `expenses.month_minor` = sum from the 1st of the month to today;
`reading` = the book `settings.reading.primaryBookId` if its status is `reading`, else the
`reading` book with the newest `client_updated_at`, else `null`; `quotes` carries the mode,
`categories` and `hidden` (JSON string elements only, trimmed, empty strings dropped, category ids
clipped to 40 characters and at most 50 of them, hidden quote ids clipped to 64 characters and at
most 1000 of them, `[]` when absent or not an array) and `custom` (below).
Never included: journal, body measurements, attachments, any `note`/`notes`, book passages,
quote favourites.

`quotes.custom` = the user's `settings.data.quotes.custom`, sanitised: only objects whose `t`
is a non-blank string are kept (others skipped, they do not count), in the user's order, at
most **200**, each output as exactly `{ id, t, c }` with `id` = `left(id, 64)` (string or number
ids as text, anything else → `null`), `t` = `left(t, 280)`, `c` = `left(c, 32)` when `c` is a
string, else `"custom"`. Extra keys are dropped. Absent or not an array → `[]`.

```jsonc
{
  "ok": true,
  "server_time": "2026-12-15T09:12:00Z",
  "tz": "Asia/Kolkata",
  "date": "2026-12-15",                 // server-computed local date in tz
  "name": "Het",                        // settings.displayName
  "device": { "name": "iPhone 15", "expires_at": "…" },
  "routine": {
    "vacation": false,
    "office": { "start": "10:30", "end": "18:30", "enabled": true },
    "streak_threshold": 0.75,
    "activities": [                      // today's scheduled activities in order (incl. not_applicable)
      { "id": "sleep8", "name": "Slept for at least 8 hours", "short": "Sleep 8h",
        "sub": "Last night", "icon": "moon", "block": "morning", "kind": "sleep",
        "status": "pending", "reason": null }
    ],
    "history": { "start": "2025-11-10", "e": [8, 8, 7, …], "c": [6, 8, 7, …] },  // oldest→today, 401 days
    "last_op": { "op_id": "…", "activity_id": "walk", "prev_status": "pending",
                 "new_status": "completed", "at": "…" } | null   // latest un-undone widget op today
  },
  "weight":   { "hidden": false, "current_kg": 79.4, "last_date": "2026-12-14",
                "start_kg": 85.0, "target_kg": 75.0, "mode": "loss" } ,   // values null when no data
  "expenses": { "hidden": false, "month_minor": 845000, "budget_minor": 1500000, "currency": "INR" },
  "reading":  { "title_hidden": false, "title": "Atomic …", "author": "…",
                "current_page": 130, "total_pages": 320 } | null,
  "gym":      { "month_count": 18, "month_target": 22 },
  "quotes":   { "mode": "mixed", "categories": [], "hidden": ["q:…"],
                "custom": [{ "id": "c_…", "t": "My own quote", "c": "custom" }] }
}
```

### `zerolife_widget_set_status(p_token text, p_op_id text, p_local_date date, p_activity_id text, p_status text) → jsonb` (anon)

Sets an **intended** status (`completed` | `skipped` | `pending`) — never a blind toggle.
Any other status (including `not_applicable`), a bad `p_op_id` or a null date → `invalid_input`.
Then `p_activity_id` must be 1–64 characters with no control characters (U+0000–U+001F, U+007F),
else `invalid_activity`, so the entry id `re:<YYYY-MM-DD>:<activity_id>` is at most 78 characters.
These checks run before replay and before any write.
Idempotent per `(device, p_op_id)`: a replay returns the stored result without writing (even
if the other arguments differ); an `op_id` already used by this device for an `undo` →
`invalid_input`. Only successful ops are stored, so a failed call may be retried with the same id.
`p_local_date` must be today or yesterday in the user's tz (server clock), else `not_eligible`;
the activity must be eligible that day (§2: version in force, weekday, no vacation), else
`not_eligible`. Writes `zerolife_routine_entries` row
`id = 're:' || date || ':' || activity`, `source = 'widget'`, `op_id`, `reason = null`,
`client_updated_at = greatest(now(), stored client_updated_at)` (so a device whose clock runs
ahead cannot make the envelope guard silently discard the widget's deliberate change),
`completed_at = now()` when completed (kept as-is if it was already completed; null otherwise).
`note` / `actual_time` are preserved; a tombstoned entry is revived (its old note dropped).
Records the op with `prev_status` (plus previous reason and completed_at, for undo).
→ `{ ok, activity_id, status, prev_status, day: { e, c } }`

### `zerolife_widget_undo(p_token text, p_op_id text, p_local_date date, p_target_op_id text default null) → jsonb` (anon)

One function (no 3-argument overload); `p_target_op_id` may be omitted from the request body.
Idempotent per `(device, p_op_id)` (an `op_id` already used for a `set_status` → `invalid_input`).
`p_target_op_id`, when given, must satisfy the same `op_id` format (else `invalid_input`).
`p_local_date` must be today or yesterday (else `not_eligible`). Which op is reverted:

- `p_target_op_id` given → exactly that `set_status` op of the same user (made by **any** of
  the user's devices) for `p_local_date` that is not yet undone. Unknown id, another user's op,
  an `undo` op, another date or an already-undone op → `nothing_to_undo`. Use this for
  offline-queued undos so they revert the tap they were meant for (send the `op_id` of that
  tap, e.g. `last_op.op_id` from the snapshot). If two of the user's devices ever used the same
  op id, the most recent matching op is taken.
- `p_target_op_id` null / omitted → the most recent un-undone `set_status` op of that user for
  that date (any device). No such op → `nothing_to_undo`.

The op is reverted back to its `prev_status` (restoring the previous `reason` and
`completed_at` too), but only if the entry still has the op's `new_status` (else `conflict`;
the op stays un-undone). The write uses the same `greatest(now(), stored)` rule. Never touches
workouts, reading sessions or learning logs.
→ `{ ok, activity_id, status, day: { e, c } }`

### `zerolife_widget_unpair(p_token text) → jsonb` (anon)

The widget forgets itself: authenticates the token like every token call (format, revoked,
expired, rate limit — and the call counts against the rate limit), then sets
`revoked_at = now()` on **that device only**; the user's other devices are untouched.
→ `{ ok: true }`. Afterwards the token answers `revoked` to every RPC, including a repeated
unpair. The widget should delete its Keychain token after a successful call (or after
`revoked` / `invalid_token`).

---

## 4. Widget runtime contract (`widget/ZeroLife.js`)

- One script, two widgets: widget parameter `checklist` (Daily Discipline) or `overview`
  (Personal Progress & Motivation). Medium family is primary; `overview` also renders a
  complete large layout; small renders a compact ring.
- Keychain keys: `zerolife.v1.supabaseUrl`, `zerolife.v1.anonKey`, `zerolife.v1.appUrl`,
  `zerolife.v1.deviceToken`, `zerolife.v1.linkKey` (never sent anywhere).
- Pairing string (copied from the PWA): `ZLPAIR1:` + base64url(JSON `{ "u": supabaseUrl,
  "k": anonKey, "a": appUrl, "c": "ABCD-EFGH" }`).
- Quote pack: `GET <appUrl>/widget/quotes.json` →
  `{ "version": "…", "quotes": [{ "id", "t", "c" }], "gita": [{ "id": "g:2.47", "t": "<paraphrase>", "ref": "Chapter 2 · Verse 47", "cats": [] }] }`.
  Cached locally; re-downloaded only when missing or older than 7 days.
- Taps use documented deep links: `scriptable:///run/<script name>?zl=<action>&…`
  (`zl=done&a=<activity>&d=<date>&op=<id>&k=<linkKey>`, `zl=undo&d=<date>&op=<id>[&t=<target op id>]&k=<linkKey>`,
  `zl=shuffle`, `zl=open`). Link
  parameters are validated (op id format, ISO date, activity id format) before any call; the server re-validates everything. This opens the Scriptable app; the change is applied, cached locally and shown,
  and the widget reflects it on its next refresh (iOS decides when).
- Link key (`k`): every `zl=done` and `zl=undo` link the widget draws carries `&k=<linkKey>`, where
  `linkKey` is a per-install random secret (64 lower-case hex chars, ≥ 128 random bits) kept in the
  Keychain as `zerolife.v1.linkKey`. It is created at pairing (a new one on every re-pair), lazily
  for a paired install that has none, and removed on unpair. On a run from a URL, `done` / `undo`
  with a missing or non-matching `k` (constant-time comparison) is refused before any data is read
  or any request is made, with the neutral message "This link didn't come from your ZeroLife
  widget." The key is never sent to the server, stored in cache files or logged. `zl=shuffle` and
  `zl=open` change no data and carry no key. Links drawn before a key existed (or before a re-pair)
  are refused until the widget redraws.
- `zl=done` links drawn by the **small** Daily Discipline widget also carry `s=1`. With `s=1` the
  script first shows "Mark <activity> done?" (Done / Cancel) before sending
  `zerolife_widget_set_status`; Cancel sends nothing and records nothing locally. `s` travels with the
  same `k=` and passes the same link-key check (a link without a valid `k` is refused before `s` is
  read). `s` is never sent to the server; it is a UX confirmation, not a security boundary.
- Undo links may also carry `t=<op_id>`: the tap shown when the link was drawn. The widget uses it as
  `p_target_op_id` only when it no longer knows a better target. The order is this device's newest
  un-undone tap for the date, then the snapshot's `last_op`, then `t`; if none is known, the target
  is omitted.
- Tapping an already-used `done` link again after its tap was undone sends a new tap under a fresh
  op id; an already-used `undo` link sends a fresh undo only if a newer tap exists for that date.
  True duplicates stay idempotent.
- On `revoked`, `invalid_token` or `expired`, the widget deletes all cached account data (snapshot,
  queue, own-quote state, rendered rings, tap/undo records) and shows only "Re-pair needed".
- Refresh: `widget.refreshAfterDate` ≈ 60 minutes. Snapshot cached; stale (> 3 h) and offline
  states are shown explicitly.
