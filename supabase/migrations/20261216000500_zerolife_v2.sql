-- =============================================================================
-- ZeroLife — v2 refinement (quote engine ring, snapshot v2, integration tokens,
-- Shortcuts RPCs, reminders, refunds, weight progress, activities by kind)
-- Migration: 20261216000500_zerolife_v2.sql
--
-- Contract: docs/V2_CONTRACTS.md §B (quote history ring), §C (snapshot v2),
-- §D (integration tokens / Shortcuts), §E (reminder eligibility) and §H (audit
-- decisions D-03, D-05, D-18, D-23, D-25). docs/CONTRACTS.md still applies.
--
-- Statement kinds used: ALTER TABLE ... ADD COLUMN IF NOT EXISTS, CREATE TABLE IF
-- NOT EXISTS, CREATE INDEX IF NOT EXISTS, CREATE OR REPLACE FUNCTION, a guarded
-- DO block (RLS on + privilege revokes for the new server-only tables), GRANT /
-- REVOKE. No DROP / TRUNCATE; no existing signature changes (new behaviour gets
-- new functions; replaced functions keep their exact signatures). Every SECURITY
-- DEFINER function keeps `set search_path = ''`, validates its inputs and answers
-- expected failures with { ok: false, error } instead of raising.
--
-- Scope enforcement (§D): zerolife_private.widget_auth(p_token) — used by the v1
-- widget RPCs — now delegates to zerolife_private.device_auth(p_token, 'widget'),
-- so a Shortcuts token gets 'wrong_scope' from snapshot (v1 / v2), set_status and
-- undo without touching those functions (no read-only access). The Shortcuts RPCs
-- authenticate with device_auth(p_token, 'shortcuts'), so a widget token gets
-- 'wrong_scope' there. zerolife_widget_unpair is the one kind-neutral token RPC: it
-- only revokes the calling device's own row, so it accepts a token of either kind
-- (the widget's "Unpair Shortcuts" uses it). Both kinds keep the 'zlw_' token format.
--
-- Server-only tables added here are prefixed zerolife_widget_ (never synced;
-- scripts/gen-columns.mjs skips that prefix): RLS on, no policies, no API grants.
--
-- Re-runnable; apply after 20261215000400_zerolife_hardening.sql.
-- =============================================================================

-- =============================================================================
-- 1. Columns
-- =============================================================================

-- §B: context tags at selection time (null = manual pick). At most 12 entries of
-- at most 32 chars, no NULL elements, one dimension. Checked with plain built-in
-- expressions (no helper function: a CHECK runs with the caller's EXECUTE rights).
-- chr(1) cannot occur inside an element (the separator count proves it), so
-- "no run of 33 non-separator characters" bounds every element at 32 chars.
alter table public.zerolife_quote_history add column if not exists tags text[]
  constraint zerolife_quote_history_tags_check check (
    tags is null or (
      case
        when cardinality(tags) = 0 then true
        when array_ndims(tags) <> 1 or cardinality(tags) > 12 then false
        else array_position(tags, null) is null
         and char_length(array_to_string(tags, chr(1)))
             - char_length(replace(array_to_string(tags, chr(1)), chr(1), '')) = cardinality(tags) - 1
         and array_to_string(tags, chr(1)) !~ ('[^' || chr(1) || ']{33}')
      end));

-- §H D-25: refunds. amount_minor stays positive; every server-side total is net.
alter table public.zerolife_expenses add column if not exists is_refund boolean not null default false;

-- §H D-03: recurring anchor day (client logic only).
alter table public.zerolife_recurring_expenses add column if not exists anchor_day smallint
  constraint zerolife_recurring_expenses_anchor_day_check check (anchor_day between 1 and 31);

-- §D: device kind on devices and pairing codes.
alter table public.zerolife_widget_devices add column if not exists kind text not null default 'widget'
  constraint zerolife_widget_devices_kind_check check (kind in ('widget', 'shortcuts'));
alter table public.zerolife_widget_pairing_codes add column if not exists kind text not null default 'widget'
  constraint zerolife_widget_pairing_codes_kind_check check (kind in ('widget', 'shortcuts'));

-- =============================================================================
-- 2. Server-only tables (RLS on, no policies, no API privileges)
-- =============================================================================

-- Per-user counters kept server-side. 'quote_widget' drives the widget quote ring
-- (§B: quote_history.id = 'qh:widget:<counter % 200>'). One row per counter.
create table if not exists public.zerolife_widget_counters (
  user_id    uuid        not null references auth.users (id) on delete cascade,
  name       text        not null check (name in ('quote_widget')),
  value      bigint      not null default 0 check (value >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, name)
);

-- Shortcuts operations: idempotency per (device, op_id); stored result is
-- returned verbatim on replay. Pruned after 90 days (row ids written by an op are
-- deterministic, so even a replay after pruning cannot duplicate a record).
create table if not exists public.zerolife_widget_shortcut_ops (
  id         bigint      generated always as identity primary key,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  device_id  uuid        not null references public.zerolife_widget_devices (id) on delete cascade,
  op_id      text        not null check (op_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  action     text        not null
               check (action in ('weight', 'expense', 'reading', 'gym', 'cyber', 'growth', 'water', 'routine')),
  local_date date        not null,
  result     jsonb       not null,
  created_at timestamptz not null default now(),
  unique (device_id, op_id)
);
create index if not exists zerolife_widget_shortcut_ops_user_created_idx
  on public.zerolife_widget_shortcut_ops (user_id, created_at);

-- Reminders delivered through Shortcuts (§E rules 6 and 7). One row per user,
-- local date and key; rows older than 30 days are pruned on every call.
create table if not exists public.zerolife_widget_reminder_log (
  user_id      uuid        not null references auth.users (id) on delete cascade,
  local_date   date        not null,
  key          text        not null check (key ~ '^[A-Za-z0-9_-]{1,40}$'),
  delivered_at timestamptz not null default now(),
  primary key (user_id, local_date, key)
);

do $$
declare
  v_tbl text;
  v_seq text;
begin
  foreach v_tbl in array array['zerolife_widget_counters', 'zerolife_widget_shortcut_ops',
                               'zerolife_widget_reminder_log'] loop
    execute format('alter table public.%I enable row level security', v_tbl);
    execute format('revoke all on table public.%I from public, anon, authenticated', v_tbl);
    if exists (select 1 from pg_catalog.pg_attribute a
                where a.attrelid = ('public.' || v_tbl)::regclass and a.attname = 'id' and not a.attisdropped) then
      v_seq := pg_catalog.pg_get_serial_sequence('public.' || v_tbl, 'id');
      if v_seq is not null then
        execute format('revoke all on sequence %s from public, anon, authenticated', v_seq);
      end if;
    end if;
  end loop;
end $$;

-- =============================================================================
-- 3. Internal helpers (zerolife_private; not executable by API roles)
-- =============================================================================

-- §B context tag vocabulary.
create or replace function zerolife_private.context_tags()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['missed_gym', 'repeat_missed_gym', 'gym_target_met', 'short_sleep', 'late_bedtime',
               'missed_walk', 'missed_reading', 'missed_cyber', 'missed_growth', 'over_budget',
               'many_missed', 'all_done', 'long_streak', 'rest_day', 'goal_achieved', 'normal']::text[]
$$;

-- Stored tags -> JSON for the widget: null stays null; otherwise vocabulary strings
-- only, first occurrence order, de-duplicated, at most 12.
create or replace function zerolife_private.clean_tags(p text[])
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p is null then null else (
    select coalesce(jsonb_agg(to_jsonb(x.t) order by x.o), '[]'::jsonb)
      from (
        select u.t, min(u.o) as o
          from unnest(p) with ordinality as u(t, o)
         where u.t = any(zerolife_private.context_tags())
         group by u.t
         order by min(u.o)
         limit 12
      ) as x)
  end
$$;

-- Integer JSON number within [p_lo, p_hi] (5 and 5.0 accepted), else null.
create or replace function zerolife_private.jint(p jsonb, p_lo numeric, p_hi numeric)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p) = 'number'
     and (p #>> '{}')::numeric = trunc((p #>> '{}')::numeric)
     and (p #>> '{}')::numeric between p_lo and p_hi
    then (p #>> '{}')::numeric::bigint end
$$;

-- Trimmed JSON string of 1..p_max chars without control characters, else null.
create or replace function zerolife_private.jstr(p jsonb, p_max integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p) = 'string'
     and char_length(btrim(p #>> '{}')) between 1 and p_max
     and (p #>> '{}') !~ '[[:cntrl:]]'
    then btrim(p #>> '{}') end
$$;

-- "HH:MM" (two digits each, 00..23 / 00..59) -> minute of day, else null.
-- Same rule as parseHM in src/domain/windows.ts.
create or replace function zerolife_private.parse_hm(p jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p) = 'string'
     and (p #>> '{}') ~ '^[0-9]{2}:[0-9]{2}$'
     and substr(p #>> '{}', 1, 2)::integer <= 23
     and substr(p #>> '{}', 4, 2)::integer <= 59
    then substr(p #>> '{}', 1, 2)::integer * 60 + substr(p #>> '{}', 4, 2)::integer end
$$;

-- [start, end) clock window that may wrap past midnight; start = end means none.
create or replace function zerolife_private.in_window(p_t integer, p_start integer, p_end integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_t is null or p_start is null or p_end is null or p_start = p_end then false
    when p_start < p_end then p_t >= p_start and p_t < p_end
    else p_t >= p_start or p_t < p_end
  end
$$;

-- -----------------------------------------------------------------------------
-- Device-token authentication with scope (§D). Same checks and order as the
-- original widget_auth, plus: a token of another kind gets 'wrong_scope' (checked
-- after revoked / expired, before the rate limit; such a call is not counted and
-- does not renew the device). p_kind '*' accepts either kind (only for
-- zerolife_widget_unpair); NULL or anything else that does not match is refused.
-- -----------------------------------------------------------------------------
create or replace function zerolife_private.device_auth(
  p_token          text,
  p_kind           text,
  out o_error      text,
  out o_device_id  uuid,
  out o_user_id    uuid,
  out o_name       text,
  out o_expires_at timestamptz)
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_dev    public.zerolife_widget_devices%rowtype;
  v_recent timestamptz[];
begin
  if p_token is null or p_token !~ '^zlw_[0-9a-f]{64}$' then
    o_error := 'invalid_token';
    return;
  end if;

  select * into v_dev
    from public.zerolife_widget_devices dev
   where dev.token_hash = zerolife_private.sha256_hex(p_token)
   for update;

  if not found then
    o_error := 'invalid_token';
    return;
  end if;
  if v_dev.revoked_at is not null then
    o_error := 'revoked';
    return;
  end if;
  if v_dev.expires_at <= now() then
    o_error := 'expired';
    return;
  end if;
  if p_kind is null or (p_kind <> '*' and v_dev.kind is distinct from p_kind) then
    o_error := 'wrong_scope';
    return;
  end if;

  v_recent := array(
    select t from unnest(v_dev.recent_calls) as t
     where t > now() - interval '1 hour'
     order by t);
  if coalesce(array_length(v_recent, 1), 0) >= 240 then
    o_error := 'rate_limited';
    return;
  end if;

  update public.zerolife_widget_devices dev
     set recent_calls = v_recent || now(),
         last_seen_at = now(),
         expires_at   = now() + interval '90 days'
   where dev.id = v_dev.id
  returning dev.id, dev.user_id, dev.name, dev.expires_at
       into o_device_id, o_user_id, o_name, o_expires_at;
end;
$$;

-- Same signature as before; every v1 widget RPC calls this, so they now accept
-- widget tokens only (Shortcuts tokens -> 'wrong_scope').
create or replace function zerolife_private.widget_auth(
  p_token          text,
  out o_error      text,
  out o_device_id  uuid,
  out o_user_id    uuid,
  out o_name       text,
  out o_expires_at timestamptz)
language plpgsql
volatile
set search_path = ''
as $$
begin
  select a.o_error, a.o_device_id, a.o_user_id, a.o_name, a.o_expires_at
    into o_error, o_device_id, o_user_id, o_name, o_expires_at
    from zerolife_private.device_auth(p_token, 'widget') as a;
end;
$$;

-- -----------------------------------------------------------------------------
-- §H D-23: activities by kind, with the app's semantics (kindIds in
-- src/domain/metrics.ts): the kind's own default id (e.g. 'gym') plus every activity
-- id that has had that kind in ANY non-deleted routine version, so a renamed or
-- custom activity counts and history under an earlier version's id is kept.
-- -----------------------------------------------------------------------------
create or replace function zerolife_private.kind_ids(p_user uuid, p_kind text)
returns setof text
language sql
stable
set search_path = ''
as $$
  select p_kind
  union
  select a.def ->> 'id'
    from public.zerolife_routine_versions rv
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(rv.activities) = 'array' then rv.activities else '[]'::jsonb end
    ) as a(def)
   where rv.user_id = p_user
     and rv.deleted_at is null
     and jsonb_typeof(a.def) = 'object'
     and jsonb_typeof(a.def -> 'kind') = 'string'
     and a.def ->> 'kind' = p_kind
     and jsonb_typeof(a.def -> 'id') = 'string'
$$;

-- Gym days this month (CONTRACTS §2, §H D-23): distinct dates from the first
-- of p_today's month to p_today where a routine entry whose activity id is in
-- kind_ids(user, 'gym') is completed OR a non-deleted workout exists.
create or replace function zerolife_private.gym_month_count(p_user uuid, p_today date)
returns integer
language sql
stable
set search_path = ''
as $$
  select count(*)::integer from (
    select re.local_date
      from public.zerolife_routine_entries re
     where re.user_id = p_user
       and re.status = 'completed'
       and re.deleted_at is null
       and re.local_date between p_today - (extract(day from p_today)::integer - 1) and p_today
       and re.activity_id in (select k from zerolife_private.kind_ids(p_user, 'gym') as k)
    union
    select w.local_date
      from public.zerolife_workouts w
     where w.user_id = p_user
       and w.deleted_at is null
       and w.local_date between p_today - (extract(day from p_today)::integer - 1) and p_today
  ) as gym_days
$$;

-- §H D-25: net spend (expenses minus refunds) over a date range.
create or replace function zerolife_private.net_spend_minor(p_user uuid, p_from date, p_to date)
returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(case when x.is_refund then -x.amount_minor else x.amount_minor end), 0)::numeric
    from public.zerolife_expenses x
   where x.user_id = p_user
     and x.deleted_at is null
     and x.local_date between p_from and p_to
$$;

-- §H D-05: weight progress, the single rule shared with the app and the widget.
--   maintain: 1 - |cur - target| / 2 clamped (a +-2 kg band); needs cur and target only.
--   loss: (start - cur) / (start - target); gain: (cur - start) / (target - start);
--   both clamped to 0..1; null when start is missing or the span <= 0.
--   Null when cur or target is missing or the mode is unknown. Rounded to 4 decimals.
-- Same order of checks as weightProgress in src/domain/metrics.ts.
create or replace function zerolife_private.weight_progress(p_mode text, p_start numeric, p_cur numeric, p_target numeric)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case
    when p_cur is null or p_target is null then null
    when p_mode = 'maintain' then round(greatest(0, least(1, 1 - abs(p_cur - p_target) / 2)), 4)
    when p_start is null then null
    when p_mode = 'loss' then
      case when p_start - p_target <= 0 then null
           else round(greatest(0, least(1, (p_start - p_cur) / (p_start - p_target))), 4) end
    when p_mode = 'gain' then
      case when p_target - p_start <= 0 then null
           else round(greatest(0, least(1, (p_cur - p_start) / (p_target - p_start))), 4) end
    else null
  end
$$;

-- Weight block of the snapshot / overview. Privacy flag enforced here.
-- start_kg = weightGoal.startKg, or else the earliest weigh-in (the latest entry of
-- the earliest date, like dailyWeights in the app).
create or replace function zerolife_private.weight_block(p_user uuid, p_s jsonb, p_hide boolean)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_kg     numeric;
  v_date   date;
  v_start  numeric;
  v_target numeric;
  v_mode   text;
begin
  if p_hide then
    return jsonb_build_object('hidden', true, 'current_kg', null, 'last_date', null,
                              'start_kg', null, 'target_kg', null, 'mode', null, 'progress', null);
  end if;

  select w.weight_kg, w.local_date into v_kg, v_date
    from public.zerolife_weight_logs w
   where w.user_id = p_user and w.deleted_at is null
   order by w.local_date desc, w.client_updated_at desc, w.id desc
   limit 1;

  v_start := zerolife_private.jnum(p_s #> '{weightGoal,startKg}');
  if v_start is null then
    select w.weight_kg into v_start
      from public.zerolife_weight_logs w
     where w.user_id = p_user and w.deleted_at is null
     order by w.local_date asc, w.client_updated_at desc, w.id desc
     limit 1;
  end if;
  v_target := zerolife_private.jnum(p_s #> '{weightGoal,targetKg}');
  v_mode   := zerolife_private.jtext(p_s #> '{weightGoal,mode}', 16);
  if v_mode not in ('loss', 'gain', 'maintain') then v_mode := null; end if;

  return jsonb_build_object(
    'hidden', false,
    'current_kg', v_kg,
    'last_date', v_date,
    'start_kg', v_start,
    'target_kg', v_target,
    'mode', v_mode,
    'progress', zerolife_private.weight_progress(v_mode, v_start, v_kg, v_target));
end;
$$;

-- Expenses block (current month up to p_today, net of refunds). Privacy flag enforced here.
create or replace function zerolife_private.expense_block(p_user uuid, p_s jsonb, p_hide boolean, p_today date)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when p_hide then
    jsonb_build_object('hidden', true, 'month_minor', null, 'budget_minor', null, 'currency', null)
  else
    jsonb_build_object(
      'hidden', false,
      'month_minor', zerolife_private.net_spend_minor(
                       p_user, p_today - (extract(day from p_today)::integer - 1), p_today),
      'budget_minor', round(zerolife_private.jnum(p_s #> '{expenses,monthlyBudgetMinor}')),
      'currency', coalesce(zerolife_private.jtext(p_s -> 'currency', 8), 'INR'))
  end
$$;

-- The book the widget / Shortcuts work with: the primary book if it is being read,
-- else the latest 'reading' book (same order as the v1 snapshot).
create or replace function zerolife_private.current_book_id(p_user uuid, p_s jsonb)
returns text
language sql
stable
set search_path = ''
as $$
  select b.id
    from public.zerolife_books b
   where b.user_id = p_user and b.deleted_at is null and b.status = 'reading'
   order by (b.id = zerolife_private.jtext(p_s #> '{reading,primaryBookId}', 120)) desc nulls last,
            b.client_updated_at desc, b.id
   limit 1
$$;

-- Reading block (null when no book is being read). Title / author hidden by flag.
create or replace function zerolife_private.reading_block(p_user uuid, p_s jsonb, p_hide_title boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'title_hidden', p_hide_title,
           'title',  case when p_hide_title then null else b.title end,
           'author', case when p_hide_title then null else b.author end,
           'current_page', b.current_page,
           'total_pages', b.total_pages)
    from public.zerolife_books b
   where b.user_id = p_user
     and b.id = zerolife_private.current_book_id(p_user, p_s)
$$;

-- §B: the current quote — newest non-deleted quote_history row (any source) shown
-- in the last 24 hours (rows dated more than 5 minutes ahead of the server clock
-- are ignored so a fast device clock cannot pin a quote). Only ids matching
-- [A-Za-z0-9_.:-]{1,64} are eligible; tags sanitised by clean_tags.
create or replace function zerolife_private.current_quote(p_user uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', q.quote_id,
           'shown_at', q.shown_at,
           'tags', zerolife_private.clean_tags(q.tags),
           'source', q.source)
    from public.zerolife_quote_history q
   where q.user_id = p_user
     and q.deleted_at is null
     and q.shown_at > now() - interval '24 hours'
     and q.shown_at <= now() + interval '5 minutes'
     and q.quote_id ~ '^[A-Za-z0-9_.:-]{1,64}$'
   order by q.shown_at desc, q.updated_at desc, q.id desc
   limit 1
$$;

-- §C quotes.engine, sanitised: contextual boolean (default true); rotation minutes
-- rounded integers in 1..1440 (defaults 45 / 120); max is never below min.
create or replace function zerolife_private.quote_engine(p_s jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_min numeric := zerolife_private.jnum(p_s #> '{quotes,engine,minRotateMin}');
  v_max numeric := zerolife_private.jnum(p_s #> '{quotes,engine,maxRotateMin}');
begin
  v_min := case when v_min is null then 45 else least(greatest(round(v_min), 1), 1440) end;
  v_max := case when v_max is null then 120 else least(greatest(round(v_max), 1), 1440) end;
  if v_max < v_min then v_max := v_min; end if;
  return jsonb_build_object(
    'contextual', coalesce(zerolife_private.jbool(p_s #> '{quotes,engine,contextual}'), true),
    'min_rotate_min', v_min::integer,
    'max_rotate_min', v_max::integer);
end;
$$;

-- §B ring write: the next widget slot 'qh:widget:<counter % 200>' (at most 200 widget
-- rows per user, whatever the call volume). Counter increments atomically (row lock).
-- client_updated_at = greatest(now(), stored) so the envelope guard never discards it.
create or replace function zerolife_private.record_widget_quote(p_user uuid, p_quote text, p_tags text[])
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_n  bigint;
  v_id text;
begin
  insert into public.zerolife_widget_counters as c (user_id, name, value)
  values (p_user, 'quote_widget', 0)
  on conflict (user_id, name) do update set value = c.value + 1, updated_at = now()
  returning c.value into v_n;

  v_id := 'qh:widget:' || (v_n % 200)::text;

  insert into public.zerolife_quote_history as q
    (user_id, id, quote_id, shown_at, source, tags, client_updated_at, deleted_at)
  values
    (p_user, v_id, p_quote, now(), 'widget', p_tags, now(), null)
  on conflict (user_id, id) do update set
    quote_id          = excluded.quote_id,
    shown_at          = excluded.shown_at,
    source            = 'widget',
    tags              = excluded.tags,
    deleted_at        = null,
    client_updated_at = greatest(excluded.client_updated_at, q.client_updated_at);

  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- The consolidated widget payload (v1 shape). Shared by zerolife_widget_snapshot
-- and zerolife_widget_snapshot_v2. Never includes journal entries, body
-- measurements, attachments or any notes. Changes from the 0400 snapshot body:
-- history window 730 days (§H D-18), weight via weight_block (start fallback +
-- progress, D-05), expenses net of refunds (D-25), gym count by kind (D-23).
-- -----------------------------------------------------------------------------
create or replace function zerolife_private.widget_payload(p_user uuid, p_device_name text, p_device_expires timestamptz)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_s             jsonb;
  v_tz            text;
  v_today         date;
  v_vacation      boolean;
  v_activities    jsonb;
  v_hist_e        jsonb;
  v_hist_c        jsonb;
  v_last_op       jsonb;
  v_threshold     numeric;
  v_office_start  text;
  v_office_end    text;
  v_hide_weight   boolean;
  v_hide_expenses boolean;
  v_hide_title    boolean;
  v_quotes        jsonb;
  v_custom        jsonb;
  v_quote_mode    text;
begin
  v_s     := zerolife_private.user_settings(p_user);
  v_tz    := zerolife_private.safe_tz(v_s ->> 'timezone');
  v_today := zerolife_private.local_today(v_tz);

  -- Routine -------------------------------------------------------------------
  v_vacation := exists (
    select 1 from public.zerolife_vacations vac
     where vac.user_id = p_user and vac.deleted_at is null
       and v_today between vac.start_date and vac.end_date);

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',     s.activity_id,
           'name',   zerolife_private.jtext(s.def -> 'name', 300),
           'short',  zerolife_private.jtext(s.def -> 'short', 300),
           'sub',    zerolife_private.jtext(s.def -> 'sub', 300),
           'icon',   zerolife_private.jtext(s.def -> 'icon', 64),
           'block',  zerolife_private.jtext(s.def -> 'block', 16),
           'kind',   zerolife_private.jtext(s.def -> 'kind', 16),
           'status', coalesce(en.status, 'pending'),
           'reason', en.reason)
           order by s.ord), '[]'::jsonb)
    into v_activities
    from zerolife_private.scheduled_activities(p_user, v_today, v_today) s
    left join lateral (
      select re.status, re.reason
        from public.zerolife_routine_entries re
       where re.user_id = p_user and re.local_date = v_today
         and re.activity_id = s.activity_id and re.deleted_at is null
       order by re.updated_at desc, re.id
       limit 1
    ) en on true;

  -- §H D-18: 730-day look-back (731 values, oldest first).
  select jsonb_agg(h.e order by h.d), jsonb_agg(h.c order by h.d)
    into v_hist_e, v_hist_c
    from zerolife_private.day_summaries(p_user, v_today - 730, v_today) h;

  select jsonb_build_object(
           'op_id', o.op_id, 'activity_id', o.activity_id,
           'prev_status', o.prev_status, 'new_status', o.new_status, 'at', o.created_at)
    into v_last_op
    from public.zerolife_widget_ops o
   where o.user_id = p_user and o.kind = 'set_status'
     and o.local_date = v_today and o.undone_at is null
   order by o.created_at desc, o.id desc
   limit 1;

  v_threshold := zerolife_private.jnum(v_s -> 'streakThreshold');
  if v_threshold is null or v_threshold <= 0 or v_threshold > 1 then
    v_threshold := 0.75;
  end if;

  v_office_start := zerolife_private.jtext(v_s #> '{office,start}', 5);
  v_office_end   := zerolife_private.jtext(v_s #> '{office,end}', 5);
  if v_office_start is null or v_office_start !~ '^[0-2][0-9]:[0-5][0-9]$' then v_office_start := '10:30'; end if;
  if v_office_end   is null or v_office_end   !~ '^[0-2][0-9]:[0-5][0-9]$' then v_office_end   := '18:30'; end if;

  -- Privacy flags (enforced here, never trusted to the widget) -------------------
  v_hide_weight   := coalesce(zerolife_private.jbool(v_s #> '{widget,hideWeight}'), false);
  v_hide_expenses := coalesce(zerolife_private.jbool(v_s #> '{widget,hideExpenses}'), false);
  v_hide_title    := coalesce(zerolife_private.jbool(v_s #> '{widget,hideReadingTitle}'), false);

  -- Quotes: preferences (ids) and the user's own custom quotes (sanitised) ----------
  v_quote_mode := zerolife_private.jtext(v_s #> '{quotes,mode}', 32);
  if v_quote_mode is null or v_quote_mode not in ('general', 'gita', 'mixed', 'gym_discipline', 'custom') then
    v_quote_mode := 'mixed';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', case when jsonb_typeof(cq.item -> 'id') in ('string', 'number')
                      then left(cq.item ->> 'id', 64) end,
           't',  left(cq.item ->> 't', 280),
           'c',  coalesce(zerolife_private.jtext(cq.item -> 'c', 32), 'custom'))
           order by cq.ord), '[]'::jsonb)
    into v_custom
    from (
      select e.item, e.ord
        from jsonb_array_elements(
               case when jsonb_typeof(v_s #> '{quotes,custom}') = 'array'
                    then v_s #> '{quotes,custom}' else '[]'::jsonb end
             ) with ordinality as e(item, ord)
       where jsonb_typeof(e.item) = 'object'
         and jsonb_typeof(e.item -> 't') = 'string'
         and btrim(e.item ->> 't') <> ''
       order by e.ord
       limit 200
    ) as cq;

  v_quotes := jsonb_build_object(
    'mode', v_quote_mode,
    'categories', zerolife_private.json_string_list(v_s #> '{quotes,categories}', 40, 50),
    'hidden',     zerolife_private.json_string_list(v_s #> '{quotes,hidden}', 64, 1000),
    'custom', v_custom);

  return jsonb_build_object(
    'ok', true,
    'server_time', now(),
    'tz', v_tz,
    'date', v_today,
    'name', coalesce(zerolife_private.jtext(v_s -> 'displayName', 60), ''),
    'device', jsonb_build_object('name', p_device_name, 'expires_at', p_device_expires),
    'routine', jsonb_build_object(
      'vacation', v_vacation,
      'office', jsonb_build_object(
        'start', v_office_start,
        'end', v_office_end,
        'enabled', coalesce(zerolife_private.jbool(v_s #> '{office,enabled}'), true)),
      'streak_threshold', v_threshold,
      'activities', v_activities,
      'history', jsonb_build_object(
        'start', v_today - 730,
        'e', coalesce(v_hist_e, '[]'::jsonb),
        'c', coalesce(v_hist_c, '[]'::jsonb)),
      'last_op', v_last_op),
    'weight', zerolife_private.weight_block(p_user, v_s, v_hide_weight),
    'expenses', zerolife_private.expense_block(p_user, v_s, v_hide_expenses, v_today),
    'reading', zerolife_private.reading_block(p_user, v_s, v_hide_title),
    'gym', jsonb_build_object(
      'month_count', zerolife_private.gym_month_count(p_user, v_today),
      'month_target', zerolife_private.jnum(v_s #> '{gym,monthlyTarget}')),
    'quotes', v_quotes);
end;
$$;

-- Pairing-code creation shared by create_pairing_code / create_integration_code.
-- Replaces the caller's unused codes of the same kind; prunes codes that expired
-- more than a day ago. Caller validates p_uid / p_kind / p_name.
create or replace function zerolife_private.create_code(p_uid uuid, p_kind text, p_name text)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_code    text;
  v_id      uuid;
  v_expires timestamptz := now() + interval '10 minutes';
begin
  delete from public.zerolife_widget_pairing_codes pc
   where pc.user_id = p_uid
     and ((pc.used_at is null and pc.kind = p_kind) or pc.expires_at < now() - interval '1 day');

  for attempt in 1..5 loop
    v_code := zerolife_private.new_pairing_code();
    insert into public.zerolife_widget_pairing_codes (user_id, code_hash, device_name, expires_at, kind)
    values (p_uid, zerolife_private.sha256_hex(v_code), p_name, v_expires, p_kind)
    on conflict (code_hash) do nothing
    returning id into v_id;
    exit when v_id is not null;
  end loop;

  if v_id is null then
    raise exception 'zerolife: could not allocate a unique pairing code';
  end if;

  return jsonb_build_object(
    'ok', true,
    'code', substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4),
    'expires_at', v_expires,
    'kind', p_kind);
end;
$$;

-- Completes a routine entry (Shortcuts). The caller has checked the date window
-- and that p_activity_id is scheduled that day and valid_activity_id.
--   p_force = true  (gym / routine actions, set_status semantics): any status -> completed.
--   p_force = false (cyber / growth logs, the app's autoComplete semantics): only a
--                   missing / deleted / pending entry is completed.
-- An entry that is already completed is left untouched (completed_at kept).
-- Returns 'completed' or 'unchanged'.
create or replace function zerolife_private.complete_routine(
  p_user uuid, p_date date, p_activity_id text, p_op_id text, p_source text, p_force boolean)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_entry    public.zerolife_routine_entries%rowtype;
  v_entry_id text := zerolife_private.entry_id(p_date, p_activity_id);
  v_live     boolean;
begin
  select * into v_entry from public.zerolife_routine_entries re
   where re.user_id = p_user and re.id = v_entry_id
   for update;
  v_live := found and v_entry.deleted_at is null;

  if v_live and v_entry.status = 'completed' then
    return 'unchanged';
  end if;
  if v_live and not p_force and v_entry.status <> 'pending' then
    return 'unchanged';
  end if;

  insert into public.zerolife_routine_entries as re
    (user_id, id, local_date, activity_id, status, reason, note, completed_at, actual_time,
     source, op_id, client_updated_at, deleted_at)
  values
    (p_user, v_entry_id, p_date, p_activity_id, 'completed', null, null, now(), null,
     p_source, p_op_id, greatest(now(), v_entry.client_updated_at), null)
  on conflict (user_id, id) do update set
    local_date        = excluded.local_date,
    activity_id       = excluded.activity_id,
    status            = 'completed',
    reason            = null,
    note              = case when re.deleted_at is null then re.note else null end,
    actual_time       = case when re.deleted_at is null then re.actual_time else null end,
    completed_at      = excluded.completed_at,
    source            = excluded.source,
    op_id             = excluded.op_id,
    client_updated_at = excluded.client_updated_at,
    deleted_at        = null;

  return 'completed';
end;
$$;

-- -----------------------------------------------------------------------------
-- §E reminder eligibility — pure function over exactly the `input` object of the
-- shared vectors (docs/fixtures/reminder-cases.json) and the instant p_now.
-- Mirrors dueReminders in src/domain/reminders.ts: the seven rules, the key map
-- (morning = any pending morning-block activity; reading/cyber/growth/gym/bedtime
-- by kind; goals and weekly on Sundays only; other keys daily, suppressed when in
-- `done`), ordered by configured time then key (code-point order), capped by
-- maxPerDay minus the distinct delivered keys. Server-side extra: keys must match
-- [A-Za-z0-9_-]{1,40} (anything else is ignored). Copy is fixed server-side text
-- identical to REMINDER_COPY in the app: no numbers, names or private values.
-- Returns a JSON array of { key, time, title, body }.
-- -----------------------------------------------------------------------------
create or replace function zerolife_private.reminders_due(p_now timestamptz, p_input jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  r           jsonb := p_input -> 'reminders';
  v_tz        text;
  v_local     timestamp;
  v_t         integer;
  v_dow       integer;
  v_delivered text[];
  v_room      integer;
  v_office    jsonb := p_input -> 'office';
  v_blocks    boolean;
  v_done      text[];
  v_acts      jsonb;
  v_out       jsonb;
begin
  -- Rule 1 (master switch).
  if coalesce(jsonb_typeof(r), '') <> 'object'
     or (r -> 'enabled') is distinct from 'true'::jsonb
     or coalesce(jsonb_typeof(r -> 'items'), '') <> 'object' then
    return '[]'::jsonb;
  end if;

  v_tz    := zerolife_private.safe_tz(p_input ->> 'tz');
  v_local := p_now at time zone v_tz;
  v_t     := extract(hour from v_local)::integer * 60 + extract(minute from v_local)::integer;
  v_dow   := extract(dow from v_local)::integer;

  -- Rule 7 (capacity) first.
  v_delivered := array(
    select distinct e #>> '{}'
      from jsonb_array_elements(case when jsonb_typeof(p_input -> 'delivered') = 'array'
                                     then p_input -> 'delivered' else '[]'::jsonb end) as e
     where jsonb_typeof(e) = 'string');
  -- maxPerDay: a non-number counts as 0 (like the app); clamped to +-1000 so huge values cannot overflow.
  v_room := least(greatest(coalesce(floor(zerolife_private.jnum(r -> 'maxPerDay')), 0), -1000), 1000)::integer
            - coalesce(cardinality(v_delivered), 0);
  if v_room <= 0 then
    return '[]'::jsonb;
  end if;

  -- Rule 3 (vacation part) and rule 4 apply to every key.
  if coalesce(zerolife_private.jbool(p_input -> 'vacation'), false) then
    return '[]'::jsonb;
  end if;
  if zerolife_private.in_window(v_t, zerolife_private.parse_hm(r -> 'quietStart'),
                                zerolife_private.parse_hm(r -> 'quietEnd')) then
    return '[]'::jsonb;
  end if;

  -- Rule 5 inputs.
  v_blocks := (r -> 'officeQuiet') = 'true'::jsonb
          and (v_office -> 'enabled') = 'true'::jsonb
          and zerolife_private.in_window(v_t, zerolife_private.parse_hm(v_office -> 'start'),
                                         zerolife_private.parse_hm(v_office -> 'end'));
  v_blocks := coalesce(v_blocks, false);

  v_done := array(
    select e #>> '{}'
      from jsonb_array_elements(case when jsonb_typeof(p_input -> 'done') = 'array'
                                     then p_input -> 'done' else '[]'::jsonb end) as e
     where jsonb_typeof(e) = 'string');
  v_acts := case when jsonb_typeof(p_input -> 'activities') = 'array' then p_input -> 'activities' else '[]'::jsonb end;

  select coalesce(jsonb_agg(jsonb_build_object(
           'key', d.key, 'time', d.time,
           'title', case d.key
             when 'morning'    then 'Morning routine'
             when 'reading'    then 'Reading time'
             when 'cyber'      then 'Cybersecurity learning'
             when 'growth'     then 'Self-improvement'
             when 'gym'        then 'Gym time'
             when 'weight'     then 'Weigh-in'
             when 'water'      then 'Hydration'
             when 'bedtime'    then 'Wind down'
             when 'goals'      then 'Goal check-in'
             when 'tasks'      then 'Plan today'
             when 'motivation' then 'Today''s wisdom'
             when 'weekly'     then 'Weekly review'
             else 'ZeroLife' end,
           'body', case d.key
             when 'morning'    then 'A calm start: pick one small thing and begin.'
             when 'reading'    then 'A few pages is a lovely way to start.'
             when 'cyber'      then 'A short, focused session keeps the momentum going.'
             when 'growth'     then 'A small practice today quietly adds up.'
             when 'gym'        then 'Show up for yourself. A light session still counts.'
             when 'weight'     then 'A quick log keeps your trend honest. No judgement, just data.'
             when 'water'      then 'A glass of water is a kind thing to do for yourself.'
             when 'bedtime'    then 'Screens down soon. Tomorrow''s you will thank you.'
             when 'goals'      then 'A quick look at your goals keeps them close.'
             when 'tasks'      then 'Choose what matters most today.'
             when 'motivation' then 'A fresh thought is waiting for you.'
             when 'weekly'     then 'Look back kindly, then plan the week ahead.'
             else 'A gentle nudge for something you planned today.' end)
           order by d.at, d.key collate "C"), '[]'::jsonb)
    into v_out
    from (
      select it.key, it.value ->> 'time' as time, zerolife_private.parse_hm(it.value -> 'time') as at
        from jsonb_each(r -> 'items') as it
       where it.key ~ '^[A-Za-z0-9_-]{1,40}$'
         and jsonb_typeof(it.value) = 'object'
         and (it.value -> 'on') = 'true'::jsonb                                        -- rule 1
         and zerolife_private.parse_hm(it.value -> 'time') <= v_t                      -- rule 2
         and not (v_blocks and it.key <> 'bedtime')                                    -- rule 5
         and not (it.key = any(v_delivered))                                           -- rule 6
         and (it.key not in ('goals', 'weekly') or v_dow = 0)                          -- rule 3: weekly keys
         and case                                                                      -- rule 3: activity / done
               when it.key in ('reading', 'cyber', 'growth', 'gym', 'bedtime') then exists (
                 select 1 from jsonb_array_elements(v_acts) as a
                  where a -> 'status' = '"pending"'::jsonb
                    and a -> 'kind' = to_jsonb(case it.key when 'reading' then 'read' else it.key end))
               when it.key = 'morning' then exists (
                 select 1 from jsonb_array_elements(v_acts) as a
                  where a -> 'status' = '"pending"'::jsonb
                    and a -> 'block' = '"morning"'::jsonb)
               else not (it.key = any(v_done))
             end
       order by 3, it.key collate "C"
       limit v_room
    ) as d;

  return v_out;
end;
$$;

-- =============================================================================
-- 4. Account RPCs (authenticated only)
-- =============================================================================

-- zerolife_create_pairing_code(p_device_name) -> { ok, code: 'ABCD-EFGH', expires_at }
-- Unchanged response; now creates a 'widget' code and only replaces unused widget codes.
create or replace function public.zerolife_create_pairing_code(p_device_name text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_name text := nullif(btrim(coalesce(p_device_name, '')), '');
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_token');
  end if;
  if v_name is not null and (char_length(v_name) > 100 or v_name ~ '[[:cntrl:]]') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;
  return zerolife_private.create_code(v_uid, 'widget', v_name) - 'kind';
end;
$$;

-- zerolife_create_integration_code(p_kind, p_device_name) -> { ok, code, expires_at, kind }
-- §D: like create_pairing_code for a given kind ('widget' | 'shortcuts').
create or replace function public.zerolife_create_integration_code(p_kind text, p_device_name text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_name text := nullif(btrim(coalesce(p_device_name, '')), '');
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_token');
  end if;
  if p_kind is null or p_kind not in ('widget', 'shortcuts') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;
  if v_name is not null and (char_length(v_name) > 100 or v_name ~ '[[:cntrl:]]') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;
  return zerolife_private.create_code(v_uid, p_kind, v_name);
end;
$$;

-- zerolife_list_devices() -> [{ id, kind, name, created_at, last_seen_at, expires_at, revoked_at }]
create or replace function public.zerolife_list_devices()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(jsonb_build_object(
      'id', dev.id,
      'kind', dev.kind,
      'name', dev.name,
      'created_at', dev.created_at,
      'last_seen_at', dev.last_seen_at,
      'expires_at', dev.expires_at,
      'revoked_at', dev.revoked_at)
      order by dev.created_at desc),
    '[]'::jsonb)
  from public.zerolife_widget_devices dev
  where dev.user_id = auth.uid()
$$;

-- =============================================================================
-- 5. Token RPCs (anon + authenticated; authorised by the device token only)
-- =============================================================================

-- zerolife_pair_device(p_code, p_device_name) -> { ok, token, device_id, expires_at, kind }
-- Unchanged except: the device inherits the code's kind (default name 'Widget' or
-- 'Shortcuts') and the response says which kind was paired.
create or replace function public.zerolife_pair_device(p_code text, p_device_name text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_code      text;
  v_name      text := nullif(btrim(coalesce(p_device_name, '')), '');
  v_row       public.zerolife_widget_pairing_codes%rowtype;
  v_fails     integer;
  v_token     text;
  v_device_id uuid;
  v_expires   timestamptz;
begin
  -- Serialise pairing so the global failed-attempt limit is exact.
  perform pg_catalog.pg_advisory_xact_lock(7302215873001);

  -- Housekeeping.
  delete from public.zerolife_widget_pair_attempts pa where pa.attempted_at < now() - interval '1 day';
  delete from public.zerolife_widget_pairing_codes pc where pc.expires_at < now() - interval '1 day';

  -- Global limit: 10 failed attempts per rolling 15 minutes.
  select count(*) into v_fails
    from public.zerolife_widget_pair_attempts pa
   where pa.attempted_at > now() - interval '15 minutes';
  if v_fails >= 10 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  if v_name is not null and (char_length(v_name) > 100 or v_name ~ '[[:cntrl:]]') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  if p_code is not null and char_length(p_code) <= 64 then
    v_code := upper(regexp_replace(p_code, '[^A-Za-z0-9]', '', 'g'));
  end if;
  if v_code is null or v_code !~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$' then
    insert into public.zerolife_widget_pair_attempts (reason) values ('malformed');
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  select * into v_row
    from public.zerolife_widget_pairing_codes pc
   where pc.code_hash = zerolife_private.sha256_hex(v_code)
   for update;

  if not found then
    insert into public.zerolife_widget_pair_attempts (reason) values ('unknown');
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;
  if v_row.used_at is not null then
    insert into public.zerolife_widget_pair_attempts (reason) values ('used');
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;
  if v_row.expires_at <= now() then
    insert into public.zerolife_widget_pair_attempts (reason) values ('expired');
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  update public.zerolife_widget_pairing_codes pc set used_at = now() where pc.id = v_row.id;

  v_token   := 'zlw_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_expires := now() + interval '90 days';

  insert into public.zerolife_widget_devices (user_id, name, token_hash, expires_at, kind)
  values (v_row.user_id,
          coalesce(v_name, v_row.device_name, case when v_row.kind = 'shortcuts' then 'Shortcuts' else 'Widget' end),
          zerolife_private.sha256_hex(v_token), v_expires, v_row.kind)
  returning id into v_device_id;

  return jsonb_build_object('ok', true, 'token', v_token, 'device_id', v_device_id,
                            'expires_at', v_expires, 'kind', v_row.kind);
end;
$$;

-- zerolife_widget_snapshot(p_token, p_shown_quote) -> v1 payload (widget tokens only).
-- Changes: the shown quote goes into the bounded ring (§B; tags null, still
-- de-duplicated within an hour), payload from widget_payload (D-05/D-18/D-23/D-25).
create or replace function public.zerolife_widget_snapshot(p_token text, p_shown_quote text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth record;
  v_user uuid;
begin
  select * into v_auth from zerolife_private.widget_auth(p_token);
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;

  if p_shown_quote is not null
     and (char_length(p_shown_quote) not between 1 and 64 or p_shown_quote !~ '^[A-Za-z0-9_.:-]+$') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  v_user := v_auth.o_user_id;

  -- Opportunistic housekeeping: widget ops older than 90 days.
  delete from public.zerolife_widget_ops o
   where o.user_id = v_user and o.created_at < now() - interval '90 days';

  if p_shown_quote is not null and not exists (
       select 1 from public.zerolife_quote_history q
        where q.user_id = v_user and q.source = 'widget' and q.quote_id = p_shown_quote
          and q.deleted_at is null and q.shown_at > now() - interval '1 hour') then
    perform zerolife_private.record_widget_quote(v_user, p_shown_quote, null);
  end if;

  return zerolife_private.widget_payload(v_user, v_auth.o_name, v_auth.o_expires_at);
end;
$$;

-- zerolife_widget_snapshot_v2(p_token, p_shown_quote, p_shown_tags) -> v1 payload plus
-- data_version: 2, quotes.current and quotes.engine (§C). Widget tokens only.
--   p_shown_quote: [A-Za-z0-9_.:-]{1,64} or null. p_shown_tags: null, or at most 12
--   strings of the §B vocabulary (anything else -> invalid_input).
--   The pick is written into the next widget ring slot unless it already is the
--   current quote (so reporting the same quote again never moves its rotation).
create or replace function public.zerolife_widget_snapshot_v2(
  p_token       text,
  p_shown_quote text   default null,
  p_shown_tags  text[] default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth    record;
  v_user    uuid;
  v_payload jsonb;
begin
  select * into v_auth from zerolife_private.widget_auth(p_token);
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;

  if p_shown_quote is not null
     and (char_length(p_shown_quote) not between 1 and 64 or p_shown_quote !~ '^[A-Za-z0-9_.:-]+$') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;
  if p_shown_tags is not null
     and (cardinality(p_shown_tags) > 12
          or (cardinality(p_shown_tags) > 0 and array_ndims(p_shown_tags) <> 1)
          or not (p_shown_tags <@ zerolife_private.context_tags())) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  v_user := v_auth.o_user_id;

  delete from public.zerolife_widget_ops o
   where o.user_id = v_user and o.created_at < now() - interval '90 days';

  if p_shown_quote is not null
     and (zerolife_private.current_quote(v_user) ->> 'id') is distinct from p_shown_quote then
    perform zerolife_private.record_widget_quote(v_user, p_shown_quote, p_shown_tags);
  end if;

  v_payload := zerolife_private.widget_payload(v_user, v_auth.o_name, v_auth.o_expires_at);
  return jsonb_set(v_payload, '{quotes}',
           (v_payload -> 'quotes') || jsonb_build_object(
             'current', zerolife_private.current_quote(v_user),
             'engine',  zerolife_private.quote_engine(zerolife_private.user_settings(v_user))))
         || jsonb_build_object('data_version', 2);
end;
$$;

-- -----------------------------------------------------------------------------
-- zerolife_shortcut_log(p_token, p_op_id, p_action, p_payload, p_local_date)
--   -> { ok: true, action, id, summary, local_date [, routine: { activity_id, status }] }
--   |  { ok: false, error }
-- Shortcuts tokens only. Idempotent per (device, op_id): a replay returns the stored
-- result and writes nothing; row ids are deterministic ('sc_' + 40 hex of
-- sha256(device_id:op_id); routine entries 're:<date>:<activity>'), so a replay
-- can never duplicate a record. Date: today (default) or yesterday in the user's
-- time zone, else not_eligible.
-- Payloads (unknown keys ignored, at most 2048 bytes):
--   weight  { kg }  number 20..400, at most 2 decimals
--   expense { amount_minor, category_id?, payment_method?, merchant?, refund? }
--           integer 1..10,000,000,000; category 1..64 chars (default 'cat_other');
--           payment_method cash|upi|debit|credit|bank|other (default 'other');
--           merchant <= 120 chars; refund boolean (default false)
--   reading { pages } integer 1..2000 (adds to the current page, capped at total_pages)
--           | { page } integer 1..100000, <= total_pages (current page never moves back)
--   gym     {}  completes the scheduled gym-kind activity (not scheduled -> not_eligible)
--   cyber / growth { minutes, topic? } minutes 1..1440, topic 1..64 chars; inserts a
--           learning / growth log (category = topic, '' without one) and completes the
--           scheduled activity of that kind if it is still open
--   water   { ml } integer 1..5000
--   routine { activity_id } 1..64 chars, scheduled that day (else not_eligible)
-- Strings: trimmed, no control characters.
-- -----------------------------------------------------------------------------
create or replace function public.zerolife_shortcut_log(
  p_token      text,
  p_op_id      text,
  p_action     text,
  p_payload    jsonb,
  p_local_date date default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth     record;
  v_user     uuid;
  v_device   uuid;
  v_prev     public.zerolife_widget_shortcut_ops%rowtype;
  v_p        jsonb;
  v_s        jsonb;
  v_today    date;
  v_date     date;
  v_key      text;
  v_id       text;
  v_summary  text;
  v_routine  jsonb;
  v_result   jsonb;
  v_kg       numeric;
  v_amount   bigint;
  v_cat      text := 'cat_other';
  v_pm       text := 'other';
  v_merchant text;
  v_refund   boolean := false;
  v_minutes  integer;
  v_topic    text;
  v_ml       integer;
  v_pages    integer;
  v_page     integer;
  v_activity text;
  v_book     public.zerolife_books%rowtype;
  v_new_page integer;
  v_inserted text;
  v_status   text;
begin
  select * into v_auth from zerolife_private.device_auth(p_token, 'shortcuts');
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;
  v_user   := v_auth.o_user_id;
  v_device := v_auth.o_device_id;

  if not zerolife_private.valid_op_id(p_op_id) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  -- Idempotent replay.
  select * into v_prev from public.zerolife_widget_shortcut_ops o
   where o.device_id = v_device and o.op_id = p_op_id;
  if found then
    if v_prev.action = p_action then
      return v_prev.result;
    end if;
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  if p_action is null
     or p_action not in ('weight', 'expense', 'reading', 'gym', 'cyber', 'growth', 'water', 'routine') then
    return jsonb_build_object('ok', false, 'error', 'invalid_action');
  end if;

  v_p := coalesce(p_payload, '{}'::jsonb);
  if jsonb_typeof(v_p) <> 'object' or octet_length(v_p::text) > 2048 then
    return jsonb_build_object('ok', false, 'error', 'invalid_payload');
  end if;

  -- Payload validation (pure; before any read or write) -------------------------
  if p_action = 'weight' then
    if jsonb_typeof(v_p -> 'kg') = 'number' then
      v_kg := (v_p ->> 'kg')::numeric;
    end if;
    if v_kg is null or v_kg not between 20 and 400 or v_kg <> round(v_kg, 2) then
      return jsonb_build_object('ok', false, 'error', 'invalid_payload');
    end if;

  elsif p_action = 'expense' then
    v_amount := zerolife_private.jint(v_p -> 'amount_minor', 1, 10000000000);
    if v_amount is null then
      return jsonb_build_object('ok', false, 'error', 'invalid_payload');
    end if;
    if coalesce(jsonb_typeof(v_p -> 'category_id'), 'null') <> 'null' then
      v_cat := zerolife_private.jstr(v_p -> 'category_id', 64);
      if v_cat is null then
        return jsonb_build_object('ok', false, 'error', 'invalid_payload');
      end if;
      -- Only the caller's own live categories; anything else falls back to Other (review finding 5).
      if not exists (select 1 from public.zerolife_expense_categories c
                      where c.user_id = v_user and c.id = v_cat and c.deleted_at is null) then
        v_cat := 'cat_other';
      end if;
    end if;
    if coalesce(jsonb_typeof(v_p -> 'payment_method'), 'null') <> 'null' then
      v_pm := zerolife_private.jtext(v_p -> 'payment_method', 16);
      if v_pm is null or v_pm not in ('cash', 'upi', 'debit', 'credit', 'bank', 'other') then
        return jsonb_build_object('ok', false, 'error', 'invalid_payload');
      end if;
    end if;
    if coalesce(jsonb_typeof(v_p -> 'merchant'), 'null') <> 'null' then
      if jsonb_typeof(v_p -> 'merchant') <> 'string' or (v_p ->> 'merchant') ~ '[[:cntrl:]]'
         or char_length(btrim(v_p ->> 'merchant')) > 120 then
        return jsonb_build_object('ok', false, 'error', 'invalid_payload');
      end if;
      v_merchant := nullif(btrim(v_p ->> 'merchant'), '');
    end if;
    if coalesce(jsonb_typeof(v_p -> 'refund'), 'null') <> 'null' then
      v_refund := zerolife_private.jbool(v_p -> 'refund');
      if v_refund is null then
        return jsonb_build_object('ok', false, 'error', 'invalid_payload');
      end if;
    end if;

  elsif p_action = 'reading' then
    if (v_p ? 'pages') = (v_p ? 'page') then
      return jsonb_build_object('ok', false, 'error', 'invalid_payload');
    end if;
    if v_p ? 'pages' then
      v_pages := zerolife_private.jint(v_p -> 'pages', 1, 2000);
      if v_pages is null then
        return jsonb_build_object('ok', false, 'error', 'invalid_payload');
      end if;
    else
      v_page := zerolife_private.jint(v_p -> 'page', 1, 100000);
      if v_page is null then
        return jsonb_build_object('ok', false, 'error', 'invalid_payload');
      end if;
    end if;

  elsif p_action in ('cyber', 'growth') then
    v_minutes := zerolife_private.jint(v_p -> 'minutes', 1, 1440);
    if v_minutes is null then
      return jsonb_build_object('ok', false, 'error', 'invalid_payload');
    end if;
    if coalesce(jsonb_typeof(v_p -> 'topic'), 'null') <> 'null' then
      v_topic := zerolife_private.jstr(v_p -> 'topic', 64);
      if v_topic is null then
        return jsonb_build_object('ok', false, 'error', 'invalid_payload');
      end if;
    end if;

  elsif p_action = 'water' then
    v_ml := zerolife_private.jint(v_p -> 'ml', 1, 5000);
    if v_ml is null then
      return jsonb_build_object('ok', false, 'error', 'invalid_payload');
    end if;

  elsif p_action = 'routine' then
    v_activity := zerolife_private.jtext(v_p -> 'activity_id', 200);
    if not zerolife_private.valid_activity_id(v_activity) then
      return jsonb_build_object('ok', false, 'error', 'invalid_payload');
    end if;
  end if;

  -- Date window (server clock, user's time zone) --------------------------------
  v_s     := zerolife_private.user_settings(v_user);
  v_today := zerolife_private.local_today(zerolife_private.safe_tz(v_s ->> 'timezone'));
  v_date  := coalesce(p_local_date, v_today);
  if v_date <> v_today and v_date <> v_today - 1 then
    return jsonb_build_object('ok', false, 'error', 'not_eligible');
  end if;

  -- Housekeeping: this user's Shortcuts ops older than 90 days.
  delete from public.zerolife_widget_shortcut_ops o
   where o.user_id = v_user and o.created_at < now() - interval '90 days';

  v_key := 'sc_' || left(zerolife_private.sha256_hex(v_device::text || ':' || p_op_id), 40);

  -- Writes ------------------------------------------------------------------------
  if p_action = 'weight' then
    insert into public.zerolife_weight_logs (user_id, id, local_date, weight_kg, note, client_updated_at)
    values (v_user, v_key, v_date, v_kg, null, now())
    on conflict (user_id, id) do nothing;
    v_id := v_key;
    v_summary := 'Weight logged.';

  elsif p_action = 'expense' then
    insert into public.zerolife_expenses
      (user_id, id, local_date, amount_minor, currency, category_id, merchant, payment_method,
       notes, is_refund, client_updated_at)
    values
      (v_user, v_key, v_date, v_amount, 'INR', v_cat, v_merchant, v_pm, null, v_refund, now())
    on conflict (user_id, id) do nothing;
    v_id := v_key;
    v_summary := case when v_refund then 'Refund logged.' else 'Expense logged.' end;

  elsif p_action = 'water' then
    insert into public.zerolife_water_logs (user_id, id, local_date, ml, client_updated_at)
    values (v_user, v_key, v_date, v_ml, now())
    on conflict (user_id, id) do nothing;
    v_id := v_key;
    v_summary := 'Water logged.';

  elsif p_action = 'reading' then
    select * into v_book from public.zerolife_books b
     where b.user_id = v_user and b.id = zerolife_private.current_book_id(v_user, v_s)
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_eligible');
    end if;
    if v_page is not null then
      if v_page > coalesce(v_book.total_pages, 100000) then
        return jsonb_build_object('ok', false, 'error', 'invalid_payload');
      end if;
      v_new_page := greatest(v_book.current_page, v_page);
      v_pages    := v_new_page - v_book.current_page;
    else
      v_new_page := least(v_book.current_page + v_pages, coalesce(v_book.total_pages, 100000));
      -- Record only the pages actually advanced, so the last page is never over-counted (review finding 1).
      v_pages    := v_new_page - v_book.current_page;
    end if;

    if v_pages > 0 then
      insert into public.zerolife_reading_sessions
        (user_id, id, book_id, local_date, start_page, end_page, pages, duration_min, note, client_updated_at)
      values
        (v_user, v_key, v_book.id, v_date, v_book.current_page, v_new_page, v_pages, null, null, now())
      on conflict (user_id, id) do nothing
      returning id into v_inserted;
      if v_inserted is not null and v_new_page <> v_book.current_page then
        -- Reaching the last page completes the book, as the app's logReading does.
        update public.zerolife_books b
           set current_page = v_new_page,
               status = case when b.total_pages is not null and v_new_page >= b.total_pages then 'completed' else b.status end,
               finish_date = case when b.total_pages is not null and v_new_page >= b.total_pages then coalesce(b.finish_date, v_date) else b.finish_date end,
               client_updated_at = greatest(now(), b.client_updated_at)
         where b.user_id = v_user and b.id = v_book.id;
      end if;
      v_id := v_key;
      v_summary := 'Reading progress logged.';
    else
      v_id := null;
      v_summary := 'Your book is already at that page or finished.';
    end if;

  elsif p_action in ('gym', 'routine') then
    if p_action = 'gym' then
      select s.activity_id into v_activity
        from zerolife_private.scheduled_activities(v_user, v_date, v_date) s
       where jsonb_typeof(s.def -> 'kind') = 'string' and s.def ->> 'kind' = 'gym'
         and zerolife_private.valid_activity_id(s.activity_id)
       order by s.ord
       limit 1;
    elsif not exists (select 1 from zerolife_private.scheduled_activities(v_user, v_date, v_date) s
                       where s.activity_id = v_activity) then
      v_activity := null;
    end if;
    if v_activity is null then
      return jsonb_build_object('ok', false, 'error', 'not_eligible');
    end if;
    v_status  := zerolife_private.complete_routine(v_user, v_date, v_activity, p_op_id, 'widget', true);
    v_id      := zerolife_private.entry_id(v_date, v_activity);
    v_routine := jsonb_build_object('activity_id', v_activity, 'status', v_status);
    v_summary := case when p_action = 'gym' then 'Gym marked as done.' else 'Routine updated.' end;

  elsif p_action in ('cyber', 'growth') then
    if p_action = 'cyber' then
      insert into public.zerolife_learning_logs
        (user_id, id, local_date, topic, category, duration_min, resources, notes, takeaways, practical,
         status, client_updated_at)
      values
        (v_user, v_key, v_date, 'Quick log via Shortcuts', coalesce(v_topic, ''), v_minutes, null, null, null, null,
         'completed', now())
      on conflict (user_id, id) do nothing;
    else
      insert into public.zerolife_growth_logs
        (user_id, id, local_date, category, activity, duration_min, notes, learned, reflection, resources,
         rating, client_updated_at)
      values
        (v_user, v_key, v_date, coalesce(v_topic, ''), 'Quick log via Shortcuts', v_minutes, null, null, null, null,
         null, now())
      on conflict (user_id, id) do nothing;
    end if;
    v_id := v_key;

    select s.activity_id into v_activity
      from zerolife_private.scheduled_activities(v_user, v_date, v_date) s
     where jsonb_typeof(s.def -> 'kind') = 'string' and s.def ->> 'kind' = p_action
       and zerolife_private.valid_activity_id(s.activity_id)
     order by s.ord
     limit 1;
    if v_activity is not null then
      v_status  := zerolife_private.complete_routine(v_user, v_date, v_activity, p_op_id, 'auto', false);
      v_routine := jsonb_build_object('activity_id', v_activity, 'status', v_status);
    else
      v_routine := jsonb_build_object('activity_id', null, 'status', 'not_scheduled');
    end if;
    v_summary := case when p_action = 'cyber' then 'Cyber session logged.' else 'Growth session logged.' end;
  end if;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'id', v_id,
                                 'summary', v_summary, 'local_date', v_date);
  if v_routine is not null then
    v_result := v_result || jsonb_build_object('routine', v_routine);
  end if;

  insert into public.zerolife_widget_shortcut_ops (user_id, device_id, op_id, action, local_date, result)
  values (v_user, v_device, p_op_id, p_action, v_date, v_result);

  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- zerolife_shortcut_overview(p_token) -> { ok, date, routine, gym, weight, expenses,
--   reading, water, text }. Shortcuts tokens only. Widget privacy flags apply to the
-- structured fields AND to the `text` line (hidden values never appear in either).
-- -----------------------------------------------------------------------------
create or replace function public.zerolife_shortcut_overview(p_token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth     record;
  v_user     uuid;
  v_s        jsonb;
  v_today    date;
  v_day      record;
  v_vacation boolean;
  v_hide_t   boolean;
  v_weight   jsonb;
  v_expenses jsonb;
  v_reading  jsonb;
  v_gym      integer;
  v_gym_t    numeric;
  v_water    integer;
  v_water_t  numeric;
  v_title    text;
  v_parts    text[] := '{}';
  v_money    numeric;
begin
  select * into v_auth from zerolife_private.device_auth(p_token, 'shortcuts');
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;
  v_user  := v_auth.o_user_id;
  v_s     := zerolife_private.user_settings(v_user);
  v_today := zerolife_private.local_today(zerolife_private.safe_tz(v_s ->> 'timezone'));

  select * into v_day from zerolife_private.day_summaries(v_user, v_today, v_today);
  v_vacation := exists (
    select 1 from public.zerolife_vacations vac
     where vac.user_id = v_user and vac.deleted_at is null
       and v_today between vac.start_date and vac.end_date);

  v_hide_t   := coalesce(zerolife_private.jbool(v_s #> '{widget,hideReadingTitle}'), false);
  v_weight   := zerolife_private.weight_block(v_user, v_s,
                  coalesce(zerolife_private.jbool(v_s #> '{widget,hideWeight}'), false));
  v_expenses := zerolife_private.expense_block(v_user, v_s,
                  coalesce(zerolife_private.jbool(v_s #> '{widget,hideExpenses}'), false), v_today);
  v_reading  := zerolife_private.reading_block(v_user, v_s, v_hide_t);
  v_gym      := zerolife_private.gym_month_count(v_user, v_today);
  v_gym_t    := round(zerolife_private.jnum(v_s #> '{gym,monthlyTarget}'));
  select coalesce(sum(w.ml), 0)::integer into v_water
    from public.zerolife_water_logs w
   where w.user_id = v_user and w.deleted_at is null and w.local_date = v_today;
  v_water_t  := round(zerolife_private.jnum(v_s #> '{water,dailyMl}'));

  -- Text line (only values the structured fields also expose) -------------------
  v_parts := v_parts || case when v_vacation then 'Vacation day'
                             else format('Routine %s/%s', v_day.c, v_day.e) end;
  v_parts := v_parts || (format('Gym %s', v_gym)
                         || case when v_gym_t > 0 then '/' || v_gym_t::text else '' end
                         || ' this month');
  if not (v_weight ->> 'hidden')::boolean and v_weight ->> 'current_kg' is not null then
    v_parts := v_parts || format('Weight %s kg', trim_scale((v_weight ->> 'current_kg')::numeric)::text);
  end if;
  if not (v_expenses ->> 'hidden')::boolean then
    v_money := round((v_expenses ->> 'month_minor')::numeric / 100);
    v_parts := v_parts || ('Spent ' || case when v_money < 0 then '-' else '' end || chr(8377)
                           || to_char(abs(v_money), 'FM999,999,999,999,990') || ' this month');
  end if;
  if v_reading is not null then
    v_title := case when v_hide_t then null
                    else left(btrim(regexp_replace(v_reading ->> 'title', '[[:cntrl:]]+', ' ', 'g')), 60) end;
    v_parts := v_parts || ('Reading'
                           || case when v_title is not null and v_title <> '' then ' ' || v_title || ',' else '' end
                           || ' p. ' || (v_reading ->> 'current_page')
                           || case when v_reading ->> 'total_pages' is not null
                                   then '/' || (v_reading ->> 'total_pages') else '' end);
  end if;
  v_parts := v_parts || (format('Water %s', v_water)
                         || case when v_water_t > 0 then '/' || v_water_t::text else '' end || ' ml');

  return jsonb_build_object(
    'ok', true,
    'date', v_today,
    'routine', jsonb_build_object('vacation', v_vacation, 'e', v_day.e, 'c', v_day.c),
    'gym', jsonb_build_object('month_count', v_gym, 'month_target', v_gym_t),
    'weight', v_weight,
    'expenses', v_expenses,
    'reading', v_reading,
    'water', jsonb_build_object('today_ml', v_water, 'target_ml', v_water_t),
    'text', array_to_string(v_parts, ' ' || chr(183) || ' '));
end;
$$;

-- -----------------------------------------------------------------------------
-- zerolife_shortcut_reminders(p_token) -> { ok, date, due: [{ key, time, title, body }] }
-- Shortcuts tokens only. Builds the §E input from the user's data (settings with
-- app defaults for missing reminder / office keys, today's scheduled activities and
-- statuses, vacation, keys delivered today, `done` = weight logged today / water
-- target met) and evaluates zerolife_private.reminders_due at the server clock.
-- Every key returned is recorded as delivered (one row per user, date and key), so
-- the same reminder is never returned twice in a day and the daily cap holds across
-- devices (per-user advisory lock). Log rows older than 30 days are pruned here.
-- -----------------------------------------------------------------------------
create or replace function public.zerolife_shortcut_reminders(p_token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth   record;
  v_user   uuid;
  v_s      jsonb;
  v_tz     text;
  v_today  date;
  v_rem    jsonb;
  v_daily  numeric;
  v_water  numeric;
  v_done   jsonb := '[]'::jsonb;
  v_input  jsonb;
  v_due    jsonb;
begin
  select * into v_auth from zerolife_private.device_auth(p_token, 'shortcuts');
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;
  v_user  := v_auth.o_user_id;

  perform pg_catalog.pg_advisory_xact_lock(hashtextextended('zerolife_reminders:' || v_user::text, 0));

  v_s     := zerolife_private.user_settings(v_user);
  v_tz    := zerolife_private.safe_tz(v_s ->> 'timezone');
  v_today := zerolife_private.local_today(v_tz);

  delete from public.zerolife_widget_reminder_log l
   where l.user_id = v_user and l.local_date < v_today - 30;

  v_rem := '{"enabled": false, "quietStart": "23:30", "quietEnd": "06:30", "officeQuiet": true, "maxPerDay": 4, "items": {}}'::jsonb
           || case when jsonb_typeof(v_s -> 'reminders') = 'object' then v_s -> 'reminders' else '{}'::jsonb end;

  if exists (select 1 from public.zerolife_weight_logs w
              where w.user_id = v_user and w.deleted_at is null and w.local_date = v_today) then
    v_done := v_done || '["weight"]'::jsonb;
  end if;
  v_daily := coalesce(zerolife_private.jnum(v_s #> '{water,dailyMl}'), 3000);
  select coalesce(sum(w.ml), 0) into v_water
    from public.zerolife_water_logs w
   where w.user_id = v_user and w.deleted_at is null and w.local_date = v_today;
  if v_daily > 0 and v_water >= v_daily then
    v_done := v_done || '["water"]'::jsonb;
  end if;

  v_input := jsonb_build_object(
    'tz', v_tz,
    'reminders', v_rem,
    'office', jsonb_build_object(
      'start',   coalesce(v_s #> '{office,start}', '"10:30"'::jsonb),
      'end',     coalesce(v_s #> '{office,end}', '"18:30"'::jsonb),
      'enabled', coalesce(v_s #> '{office,enabled}', 'true'::jsonb)),
    'vacation', exists (
      select 1 from public.zerolife_vacations vac
       where vac.user_id = v_user and vac.deleted_at is null
         and v_today between vac.start_date and vac.end_date),
    'activities', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', s.activity_id,
               'kind', s.def -> 'kind',
               'block', s.def -> 'block',
               'status', coalesce(en.status, 'pending')) order by s.ord), '[]'::jsonb)
        from zerolife_private.scheduled_activities(v_user, v_today, v_today) s
        left join lateral (
          select re.status
            from public.zerolife_routine_entries re
           where re.user_id = v_user and re.local_date = v_today
             and re.activity_id = s.activity_id and re.deleted_at is null
           order by re.updated_at desc, re.id
           limit 1
        ) en on true),
    'delivered', (
      select coalesce(jsonb_agg(to_jsonb(l.key) order by l.key), '[]'::jsonb)
        from public.zerolife_widget_reminder_log l
       where l.user_id = v_user and l.local_date = v_today),
    'done', v_done);

  v_due := zerolife_private.reminders_due(now(), v_input);

  insert into public.zerolife_widget_reminder_log (user_id, local_date, key)
  select v_user, v_today, d ->> 'key'
    from jsonb_array_elements(v_due) as d
  on conflict (user_id, local_date, key) do nothing;

  return jsonb_build_object('ok', true, 'date', v_today, 'due', v_due);
end;
$$;

-- zerolife_widget_unpair(p_token) -> { ok: true }
-- Same signature and response as before. Kind-neutral (§D, "Unpair Shortcuts"): a
-- token of either kind revokes exactly its own device row and nothing else.
-- Authenticated like every token call (counts against the rate limit); afterwards
-- the token gets 'revoked' from every RPC, including a repeated unpair.
create or replace function public.zerolife_widget_unpair(p_token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth record;
begin
  select * into v_auth from zerolife_private.device_auth(p_token, '*');
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;

  update public.zerolife_widget_devices dev
     set revoked_at = now()
   where dev.id = v_auth.o_device_id
     and dev.user_id = v_auth.o_user_id
     and dev.revoked_at is null;

  return jsonb_build_object('ok', true);
end;
$$;

-- =============================================================================
-- 6. zerolife_delete_my_data — same signature; also covers the new server-only
--    tables (dependants first: Shortcuts ops / widget ops reference devices).
-- =============================================================================
create or replace function public.zerolife_delete_my_data()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_tables  text[] := array[
    -- server-only tables first
    'widget_shortcut_ops', 'widget_reminder_log', 'widget_counters',
    'widget_ops', 'widget_devices', 'widget_pairing_codes',
    -- synced tables
    'settings', 'routine_versions', 'routine_entries', 'vacations', 'weight_logs',
    'body_measurements', 'workouts', 'books', 'reading_sessions', 'expense_categories',
    'expenses', 'recurring_expenses', 'learning_logs', 'learning_resources', 'certifications',
    'growth_logs', 'habits', 'habit_logs', 'goals', 'tasks', 'sleep_logs', 'water_logs',
    'focus_sessions', 'journal_entries', 'events', 'quote_history', 'gita_progress',
    'achievements', 'attachments'
  ];
  v_short   text;
  v_n       bigint;
  v_total   bigint := 0;
  v_counts  jsonb := '{}'::jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_token');
  end if;

  foreach v_short in array v_tables loop
    if pg_catalog.to_regclass('public.zerolife_' || v_short) is null then
      continue;
    end if;
    execute format('delete from public.%I where user_id = $1', 'zerolife_' || v_short) using v_uid;
    get diagnostics v_n = row_count;
    v_counts := v_counts || jsonb_build_object(v_short, v_n);
    v_total  := v_total + v_n;
  end loop;

  return jsonb_build_object('ok', true, 'deleted', v_counts, 'total', v_total);
end;
$$;

-- =============================================================================
-- 7. Privileges
-- =============================================================================

-- Internal helpers: nobody but the owner (SECURITY DEFINER callers run as owner).
revoke all on all functions in schema zerolife_private from public, anon, authenticated;

-- Account RPCs: authenticated only.
revoke all on function public.zerolife_create_pairing_code(text)           from public, anon, authenticated;
revoke all on function public.zerolife_create_integration_code(text, text) from public, anon, authenticated;
revoke all on function public.zerolife_list_devices()                      from public, anon, authenticated;
revoke all on function public.zerolife_delete_my_data()                    from public, anon, authenticated;
grant execute on function public.zerolife_create_pairing_code(text)           to authenticated;
grant execute on function public.zerolife_create_integration_code(text, text) to authenticated;
grant execute on function public.zerolife_list_devices()                      to authenticated;
grant execute on function public.zerolife_delete_my_data()                    to authenticated;

-- Token RPCs: anon + authenticated (authorised by the device token and its kind).
revoke all on function public.zerolife_pair_device(text, text)                        from public, anon, authenticated;
revoke all on function public.zerolife_widget_snapshot(text, text)                    from public, anon, authenticated;
revoke all on function public.zerolife_widget_snapshot_v2(text, text, text[])         from public, anon, authenticated;
revoke all on function public.zerolife_shortcut_log(text, text, text, jsonb, date)    from public, anon, authenticated;
revoke all on function public.zerolife_shortcut_overview(text)                        from public, anon, authenticated;
revoke all on function public.zerolife_shortcut_reminders(text)                       from public, anon, authenticated;
revoke all on function public.zerolife_widget_unpair(text)                            from public, anon, authenticated;
grant execute on function public.zerolife_pair_device(text, text)                     to anon, authenticated;
grant execute on function public.zerolife_widget_snapshot(text, text)                 to anon, authenticated;
grant execute on function public.zerolife_widget_snapshot_v2(text, text, text[])      to anon, authenticated;
grant execute on function public.zerolife_shortcut_log(text, text, text, jsonb, date) to anon, authenticated;
grant execute on function public.zerolife_shortcut_overview(text)                     to anon, authenticated;
grant execute on function public.zerolife_shortcut_reminders(text)                    to anon, authenticated;
grant execute on function public.zerolife_widget_unpair(text)                        to anon, authenticated;
