-- =============================================================================
-- ZeroLife — widget backend (device pairing, token auth, snapshot, set/undo)
-- Migration: 20261215000200_zerolife_widgets.sql
--
-- Contract: docs/CONTRACTS.md §2 (eligibility / gym rules) and §3 (widget RPCs).
--
-- Security model (summary — details in docs/DATABASE.md):
--   * The widget never gets a Supabase session. It holds a device token
--     ('zlw_' + 64 hex chars from 32 random bytes); only sha256(token) is stored.
--   * The four widget tables have RLS enabled, NO policies and NO privileges for
--     anon/authenticated: they are reachable only through the SECURITY DEFINER
--     RPCs below, which validate every input, scope every statement to the
--     token's user, and return {ok:false,error} instead of raising.
--   * Every SECURITY DEFINER function: set search_path = '', fully qualified
--     names, execute revoked from PUBLIC and granted to the documented roles.
--
-- NON-DESTRUCTIVE and re-runnable (if not exists / create or replace only).
-- Depends on 20261215000100_zerolife_core.sql.
-- =============================================================================

-- Supabase ships pgcrypto in schema `extensions`; this is a no-op there.
create extension if not exists pgcrypto with schema extensions;

-- =============================================================================
-- Tables
-- =============================================================================

-- Paired widget devices. One row per device token (only the hash is stored).
create table if not exists public.zerolife_widget_devices (
  id           uuid        primary key default gen_random_uuid(),
  user_id      uuid        not null references auth.users (id) on delete cascade,
  name         text        not null check (char_length(name) between 1 and 100),
  token_hash   text        not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  expires_at   timestamptz not null,           -- slides to now() + 90 days on every authenticated call
  revoked_at   timestamptz,
  -- timestamps of the calls accepted during the last rolling hour (rate limit, max 240 kept)
  recent_calls timestamptz[] not null default '{}'
);
create index if not exists zerolife_widget_devices_user_idx
  on public.zerolife_widget_devices (user_id);

-- Single-use pairing codes (10 minutes). Only sha256(normalised code) is stored.
create table if not exists public.zerolife_widget_pairing_codes (
  id          uuid        primary key default gen_random_uuid(),
  user_id     uuid        not null references auth.users (id) on delete cascade,
  code_hash   text        not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  device_name text        check (char_length(device_name) between 1 and 100),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);
create index if not exists zerolife_widget_pairing_codes_user_idx
  on public.zerolife_widget_pairing_codes (user_id);

-- Widget operations: idempotency log for set_status / undo, and undo history.
create table if not exists public.zerolife_widget_ops (
  id                bigint      generated always as identity primary key,
  user_id           uuid        not null references auth.users (id) on delete cascade,
  device_id         uuid        not null references public.zerolife_widget_devices (id) on delete cascade,
  op_id             text        not null check (op_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  kind              text        not null check (kind in ('set_status', 'undo')),
  local_date        date        not null,
  activity_id       text        check (char_length(activity_id) between 1 and 120),
  prev_status       text        check (prev_status in ('pending', 'completed', 'skipped', 'not_applicable')),
  prev_reason       text        check (prev_reason in ('rest', 'sick', 'vacation', 'other')),
  prev_completed_at timestamptz,
  new_status        text        check (new_status in ('pending', 'completed', 'skipped', 'not_applicable')),
  undone_at         timestamptz,                -- set_status ops: when they were undone
  undo_of           bigint,                     -- undo ops: the set_status op they reverted
  result            jsonb       not null,       -- stored response, returned verbatim on replay
  created_at        timestamptz not null default now(),
  unique (device_id, op_id)
);
create index if not exists zerolife_widget_ops_user_date_idx
  on public.zerolife_widget_ops (user_id, local_date, created_at);
create index if not exists zerolife_widget_ops_user_created_idx
  on public.zerolife_widget_ops (user_id, created_at);

-- Failed pairing attempts (global brute-force limit). No user data in here.
create table if not exists public.zerolife_widget_pair_attempts (
  id           bigint      generated always as identity primary key,
  attempted_at timestamptz not null default now(),
  reason       text        not null check (reason in ('malformed', 'unknown', 'used', 'expired'))
);
create index if not exists zerolife_widget_pair_attempts_at_idx
  on public.zerolife_widget_pair_attempts (attempted_at);

-- Lock the widget tables down: RLS on, no policies, no API privileges.
-- (Supabase default privileges would otherwise grant ALL to anon/authenticated.)
do $$
declare
  v_tbl text;
  v_seq text;
begin
  foreach v_tbl in array array['zerolife_widget_devices', 'zerolife_widget_pairing_codes',
                               'zerolife_widget_ops', 'zerolife_widget_pair_attempts'] loop
    execute format('alter table public.%I enable row level security', v_tbl);
    execute format('revoke all on table public.%I from public, anon, authenticated', v_tbl);
    v_seq := pg_catalog.pg_get_serial_sequence('public.' || v_tbl, 'id');
    if v_seq is not null then
      execute format('revoke all on sequence %s from public, anon, authenticated', v_seq);
    end if;
  end loop;
end $$;

-- =============================================================================
-- Internal helpers (schema zerolife_private — not exposed, not executable by API roles)
-- =============================================================================

-- Safe jsonb readers: never raise on malformed settings.
create or replace function zerolife_private.jtext(p jsonb, p_max integer default 300)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'string' then left(p #>> '{}', p_max) end
$$;

create or replace function zerolife_private.jnum(p jsonb)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'number' then (p #>> '{}')::numeric end
$$;

create or replace function zerolife_private.jbool(p jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'boolean' then (p #>> '{}')::boolean end
$$;

create or replace function zerolife_private.sha256_hex(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(extensions.digest(p, 'sha256'), 'hex')
$$;

create or replace function zerolife_private.valid_op_id(p text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p is not null and p ~ '^[A-Za-z0-9_.:-]{1,120}$'
$$;

-- Deterministic routine entry id: 're:<YYYY-MM-DD>:<activity_id>' (DateStyle-independent).
create or replace function zerolife_private.entry_id(p_date date, p_activity_id text)
returns text
language sql
stable
set search_path = ''
as $$
  select 're:' || to_char(p_date::timestamp, 'YYYY-MM-DD') || ':' || p_activity_id
$$;

-- Validated IANA-ish time zone name; falls back to Asia/Kolkata.
create or replace function zerolife_private.safe_tz(p_tz text)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_tz is null or char_length(p_tz) not between 1 and 64
     or p_tz !~ '^[A-Za-z][A-Za-z0-9_+/-]*$' then
    return 'Asia/Kolkata';
  end if;
  perform now() at time zone p_tz;   -- raises for unknown zones
  return p_tz;
exception when others then
  return 'Asia/Kolkata';
end;
$$;

-- The user's settings document (or {}).
create or replace function zerolife_private.user_settings(p_user uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select s.data from public.zerolife_settings s
      where s.user_id = p_user and s.id = 'main' and s.deleted_at is null),
    '{}'::jsonb)
$$;

create or replace function zerolife_private.user_tz(p_user uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select zerolife_private.safe_tz(zerolife_private.user_settings(p_user) ->> 'timezone')
$$;

-- Today's calendar date in a time zone (server clock, never the device clock).
create or replace function zerolife_private.local_today(p_tz text)
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone p_tz)::date
$$;

-- Eligibility (CONTRACTS §2): for every date in [p_from, p_to], the activities
-- scheduled by the routine version in force that day (greatest effective_from
-- <= d, not deleted; ties broken by the greatest client_updated_at, so a user
-- edit saved on the same day overrides the seeded default), whose `days`
-- contain the weekday. Vacation days and dates before the first version yield
-- nothing. `ord` keeps the routine order.
create or replace function zerolife_private.scheduled_activities(p_user uuid, p_from date, p_to date)
returns table (d date, ord bigint, activity_id text, def jsonb)
language sql
stable
set search_path = ''
as $$
  select distinct on (dd.d, a.def ->> 'id')
         dd.d, a.ord, a.def ->> 'id', a.def
    from (select p_from + i as d from generate_series(0, greatest(p_to - p_from, -1)) as i) dd
    cross join lateral (
      select rv.activities
        from public.zerolife_routine_versions rv
       where rv.user_id = p_user
         and rv.deleted_at is null
         and rv.effective_from <= dd.d
       order by rv.effective_from desc, rv.client_updated_at desc, rv.id desc
       limit 1
    ) v
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(v.activities) = 'array' then v.activities else '[]'::jsonb end
    ) with ordinality as a(def, ord)
   where jsonb_typeof(a.def) = 'object'
     and coalesce(a.def ->> 'id', '') <> ''
     and char_length(a.def ->> 'id') <= 120
     and jsonb_typeof(a.def -> 'days') = 'array'
     and (a.def -> 'days') @> to_jsonb(extract(dow from dd.d)::integer)
     and not exists (
       select 1 from public.zerolife_vacations vac
        where vac.user_id = p_user
          and vac.deleted_at is null
          and dd.d between vac.start_date and vac.end_date)
   order by dd.d, a.def ->> 'id', a.ord
$$;

-- Day summaries over a range: e = scheduled − not_applicable,
-- c = completed among the scheduled activities. One row per date (e = 0 on
-- vacation / rest / untracked days).
create or replace function zerolife_private.day_summaries(p_user uuid, p_from date, p_to date)
returns table (d date, e integer, c integer)
language sql
stable
set search_path = ''
as $$
  with days as (
    select p_from + i as d from generate_series(0, greatest(p_to - p_from, -1)) as i
  ),
  sched as (
    select s.d, s.activity_id from zerolife_private.scheduled_activities(p_user, p_from, p_to) s
  ),
  ent as (
    select distinct on (re.local_date, re.activity_id) re.local_date, re.activity_id, re.status
      from public.zerolife_routine_entries re
     where re.user_id = p_user
       and re.local_date between p_from and p_to
       and re.deleted_at is null
     order by re.local_date, re.activity_id, re.updated_at desc, re.id
  )
  select dd.d,
         (count(s.activity_id) filter (where coalesce(en.status, 'pending') <> 'not_applicable'))::integer,
         (count(s.activity_id) filter (where en.status = 'completed'))::integer
    from days dd
    left join sched s on s.d = dd.d
    left join ent en on en.local_date = s.d and en.activity_id = s.activity_id
   group by dd.d
   order by dd.d
$$;

-- Gym attendance this month (CONTRACTS §2): distinct dates from the first of
-- p_today's month up to p_today where the `gym` routine entry is completed OR
-- a non-deleted workout exists. UNION de-duplicates dates that have both.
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
       and re.activity_id = 'gym'
       and re.status = 'completed'
       and re.deleted_at is null
       and re.local_date between p_today - (extract(day from p_today)::integer - 1) and p_today
    union
    select w.local_date
      from public.zerolife_workouts w
     where w.user_id = p_user
       and w.deleted_at is null
       and w.local_date between p_today - (extract(day from p_today)::integer - 1) and p_today
  ) as gym_days
$$;

-- 8 characters from a 32-symbol alphabet (no 0/O/1/I); 256 % 32 = 0, so unbiased.
create or replace function zerolife_private.new_pairing_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea := extensions.gen_random_bytes(8);
  v_code  text  := '';
begin
  for i in 0..7 loop
    v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
  end loop;
  return v_code;
end;
$$;

-- Device-token authentication for every widget RPC.
--   * format check, then lookup by sha256(token) (row locked: serialises calls per device)
--   * revoked -> 'revoked'; expires_at passed -> 'expired'
--   * rolling-hour rate limit: 240 accepted calls per device ('rate_limited';
--     rejected calls are not counted and do not renew the device)
--   * success: records the call, last_seen_at = now(), expires_at = now() + 90 days
-- Returns o_error = null on success.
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

-- =============================================================================
-- Account RPCs (authenticated only)
-- =============================================================================

-- zerolife_create_pairing_code(p_device_name) -> { ok, code: 'ABCD-EFGH', expires_at }
create or replace function public.zerolife_create_pairing_code(p_device_name text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_name    text := nullif(btrim(coalesce(p_device_name, '')), '');
  v_code    text;
  v_id      uuid;
  v_expires timestamptz := now() + interval '10 minutes';
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_token');
  end if;
  if v_name is not null and (char_length(v_name) > 100 or v_name ~ '[[:cntrl:]]') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  -- Replace the caller's unused codes; prune their old used/expired ones.
  delete from public.zerolife_widget_pairing_codes pc
   where pc.user_id = v_uid
     and (pc.used_at is null or pc.expires_at < now() - interval '1 day');

  for attempt in 1..5 loop
    v_code := zerolife_private.new_pairing_code();
    insert into public.zerolife_widget_pairing_codes (user_id, code_hash, device_name, expires_at)
    values (v_uid, zerolife_private.sha256_hex(v_code), v_name, v_expires)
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
    'expires_at', v_expires);
end;
$$;

-- zerolife_list_devices() -> [{ id, name, created_at, last_seen_at, expires_at, revoked_at }]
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

-- zerolife_revoke_device(p_device_id) -> { ok, id, revoked_at }
create or replace function public.zerolife_revoke_device(p_device_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_revoked timestamptz;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_token');
  end if;
  if p_device_id is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  update public.zerolife_widget_devices dev
     set revoked_at = coalesce(dev.revoked_at, now())
   where dev.id = p_device_id
     and dev.user_id = v_uid
  returning dev.revoked_at into v_revoked;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;
  return jsonb_build_object('ok', true, 'id', p_device_id, 'revoked_at', v_revoked);
end;
$$;

-- =============================================================================
-- Widget RPCs (anon + authenticated; authorised by the device token only)
-- =============================================================================

-- zerolife_pair_device(p_code, p_device_name) -> { ok, token, device_id, expires_at }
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

  -- Global limit: 10 failed attempts per rolling 15 minutes (checked before the code,
  -- so a correct guess cannot slip through while locked).
  select count(*) into v_fails
    from public.zerolife_widget_pair_attempts pa
   where pa.attempted_at > now() - interval '15 minutes';
  if v_fails >= 10 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  if v_name is not null and (char_length(v_name) > 100 or v_name ~ '[[:cntrl:]]') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  -- Normalise: upper-case, strip non-alphanumerics.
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

  -- Unknown, used and expired codes are indistinguishable to the caller.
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

  -- Consume the code (single use).
  update public.zerolife_widget_pairing_codes pc set used_at = now() where pc.id = v_row.id;

  -- 32 random bytes -> 'zlw_' + 64 hex. Returned exactly once; only the hash is stored.
  v_token   := 'zlw_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_expires := now() + interval '90 days';

  insert into public.zerolife_widget_devices (user_id, name, token_hash, expires_at)
  values (v_row.user_id, coalesce(v_name, v_row.device_name, 'Widget'),
          zerolife_private.sha256_hex(v_token), v_expires)
  returning id into v_device_id;

  return jsonb_build_object('ok', true, 'token', v_token, 'device_id', v_device_id, 'expires_at', v_expires);
end;
$$;

-- zerolife_widget_snapshot(p_token, p_shown_quote) -> consolidated widget payload.
-- Never includes journal entries, body measurements, attachments or any notes.
create or replace function public.zerolife_widget_snapshot(p_token text, p_shown_quote text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth          record;
  v_user          uuid;
  v_s             jsonb;
  v_tz            text;
  v_today         date;
  v_month_start   date;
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
  v_weight        jsonb;
  v_expenses      jsonb;
  v_reading       jsonb;
  v_quotes        jsonb;
  v_custom        jsonb;
  v_kg            numeric;
  v_kg_date       date;
  v_month_minor   numeric;
  v_primary       text;
  v_weight_mode   text;
  v_quote_mode    text;
begin
  select * into v_auth from zerolife_private.widget_auth(p_token);
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;

  if p_shown_quote is not null
     and (char_length(p_shown_quote) not between 1 and 64 or p_shown_quote !~ '^[A-Za-z0-9_.:-]+$') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  v_user        := v_auth.o_user_id;
  v_s           := zerolife_private.user_settings(v_user);
  v_tz          := zerolife_private.safe_tz(v_s ->> 'timezone');
  v_today       := zerolife_private.local_today(v_tz);
  v_month_start := v_today - (extract(day from v_today)::integer - 1);

  -- Opportunistic housekeeping: widget ops older than 90 days.
  delete from public.zerolife_widget_ops o
   where o.user_id = v_user and o.created_at < now() - interval '90 days';

  -- Record the quote the widget is showing (de-duplicated within an hour).
  if p_shown_quote is not null and not exists (
       select 1 from public.zerolife_quote_history q
        where q.user_id = v_user and q.source = 'widget' and q.quote_id = p_shown_quote
          and q.deleted_at is null and q.shown_at > now() - interval '1 hour') then
    insert into public.zerolife_quote_history (user_id, id, quote_id, shown_at, source, client_updated_at)
    values (v_user, 'qh:w:' || replace(gen_random_uuid()::text, '-', ''), p_shown_quote, now(), 'widget', now());
  end if;

  -- Routine -------------------------------------------------------------------
  v_vacation := exists (
    select 1 from public.zerolife_vacations vac
     where vac.user_id = v_user and vac.deleted_at is null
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
    from zerolife_private.scheduled_activities(v_user, v_today, v_today) s
    left join lateral (
      select re.status, re.reason
        from public.zerolife_routine_entries re
       where re.user_id = v_user and re.local_date = v_today
         and re.activity_id = s.activity_id and re.deleted_at is null
       order by re.updated_at desc, re.id
       limit 1
    ) en on true;

  select jsonb_agg(h.e order by h.d), jsonb_agg(h.c order by h.d)
    into v_hist_e, v_hist_c
    from zerolife_private.day_summaries(v_user, v_today - 400, v_today) h;

  select jsonb_build_object(
           'op_id', o.op_id, 'activity_id', o.activity_id,
           'prev_status', o.prev_status, 'new_status', o.new_status, 'at', o.created_at)
    into v_last_op
    from public.zerolife_widget_ops o
   where o.user_id = v_user and o.kind = 'set_status'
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

  -- Weight ----------------------------------------------------------------------
  if v_hide_weight then
    v_weight := jsonb_build_object('hidden', true, 'current_kg', null, 'last_date', null,
                                   'start_kg', null, 'target_kg', null, 'mode', null);
  else
    select w.weight_kg, w.local_date into v_kg, v_kg_date
      from public.zerolife_weight_logs w
     where w.user_id = v_user and w.deleted_at is null
     order by w.local_date desc, w.client_updated_at desc, w.id desc
     limit 1;
    v_weight_mode := zerolife_private.jtext(v_s #> '{weightGoal,mode}', 16);
    if v_weight_mode not in ('loss', 'gain', 'maintain') then v_weight_mode := null; end if;
    v_weight := jsonb_build_object(
      'hidden', false,
      'current_kg', v_kg,
      'last_date', v_kg_date,
      'start_kg', zerolife_private.jnum(v_s #> '{weightGoal,startKg}'),
      'target_kg', zerolife_private.jnum(v_s #> '{weightGoal,targetKg}'),
      'mode', v_weight_mode);
  end if;

  -- Expenses (current month up to today) ------------------------------------------
  if v_hide_expenses then
    v_expenses := jsonb_build_object('hidden', true, 'month_minor', null, 'budget_minor', null, 'currency', null);
  else
    select coalesce(sum(x.amount_minor), 0) into v_month_minor
      from public.zerolife_expenses x
     where x.user_id = v_user and x.deleted_at is null
       and x.local_date between v_month_start and v_today;
    v_expenses := jsonb_build_object(
      'hidden', false,
      'month_minor', v_month_minor,
      'budget_minor', round(zerolife_private.jnum(v_s #> '{expenses,monthlyBudgetMinor}')),
      'currency', coalesce(zerolife_private.jtext(v_s -> 'currency', 8), 'INR'));
  end if;

  -- Reading: primary book if it is being read, else the latest 'reading' book ------
  v_primary := zerolife_private.jtext(v_s #> '{reading,primaryBookId}', 120);
  select jsonb_build_object(
           'title_hidden', v_hide_title,
           'title',  case when v_hide_title then null else b.title end,
           'author', case when v_hide_title then null else b.author end,
           'current_page', b.current_page,
           'total_pages', b.total_pages)
    into v_reading
    from public.zerolife_books b
   where b.user_id = v_user and b.deleted_at is null and b.status = 'reading'
   order by (b.id = v_primary) desc nulls last, b.client_updated_at desc, b.id
   limit 1;

  -- Quotes: preferences (ids) and the user's own custom quotes (sanitised) ----------
  v_quote_mode := zerolife_private.jtext(v_s #> '{quotes,mode}', 32);
  if v_quote_mode is null or v_quote_mode not in ('general', 'gita', 'mixed', 'gym_discipline', 'custom') then
    v_quote_mode := 'mixed';
  end if;
  -- Custom quotes: sanitised copies of settings.quotes.custom — objects with a
  -- non-blank string `t` only, at most 200, in the user's order, fields clipped.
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
    'categories', case when jsonb_typeof(v_s #> '{quotes,categories}') = 'array'
                       then v_s #> '{quotes,categories}' else '[]'::jsonb end,
    'hidden', case when jsonb_typeof(v_s #> '{quotes,hidden}') = 'array'
                   then v_s #> '{quotes,hidden}' else '[]'::jsonb end,
    'custom', v_custom);

  return jsonb_build_object(
    'ok', true,
    'server_time', now(),
    'tz', v_tz,
    'date', v_today,
    'name', coalesce(zerolife_private.jtext(v_s -> 'displayName', 60), ''),
    'device', jsonb_build_object('name', v_auth.o_name, 'expires_at', v_auth.o_expires_at),
    'routine', jsonb_build_object(
      'vacation', v_vacation,
      'office', jsonb_build_object(
        'start', v_office_start,
        'end', v_office_end,
        'enabled', coalesce(zerolife_private.jbool(v_s #> '{office,enabled}'), true)),
      'streak_threshold', v_threshold,
      'activities', v_activities,
      'history', jsonb_build_object(
        'start', v_today - 400,
        'e', coalesce(v_hist_e, '[]'::jsonb),
        'c', coalesce(v_hist_c, '[]'::jsonb)),
      'last_op', v_last_op),
    'weight', v_weight,
    'expenses', v_expenses,
    'reading', v_reading,
    'gym', jsonb_build_object(
      'month_count', zerolife_private.gym_month_count(v_user, v_today),
      'month_target', zerolife_private.jnum(v_s #> '{gym,monthlyTarget}')),
    'quotes', v_quotes);
end;
$$;

-- zerolife_widget_set_status(p_token, p_op_id, p_local_date, p_activity_id, p_status)
--   -> { ok, activity_id, status, prev_status, day: { e, c } }
create or replace function public.zerolife_widget_set_status(
  p_token       text,
  p_op_id       text,
  p_local_date  date,
  p_activity_id text,
  p_status      text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth           record;
  v_user           uuid;
  v_device         uuid;
  v_op             public.zerolife_widget_ops%rowtype;
  v_today          date;
  v_entry          public.zerolife_routine_entries%rowtype;
  v_entry_id       text;
  v_live           boolean;
  v_prev_status    text := 'pending';
  v_prev_reason    text;
  v_prev_completed timestamptz;
  v_completed_at   timestamptz;
  v_day            record;
  v_result         jsonb;
begin
  select * into v_auth from zerolife_private.widget_auth(p_token);
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;
  v_user   := v_auth.o_user_id;
  v_device := v_auth.o_device_id;

  if not zerolife_private.valid_op_id(p_op_id)
     or p_local_date is null
     or p_activity_id is null or char_length(p_activity_id) not between 1 and 120
     or p_status is null or p_status not in ('completed', 'skipped', 'pending') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  -- Idempotent replay: same (device, op_id) returns the stored result, writes nothing.
  select * into v_op from public.zerolife_widget_ops o
   where o.device_id = v_device and o.op_id = p_op_id;
  if found then
    if v_op.kind = 'set_status' then
      return v_op.result;
    end if;
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  -- Only today or yesterday in the user's time zone.
  v_today := zerolife_private.local_today(zerolife_private.user_tz(v_user));
  if p_local_date <> v_today and p_local_date <> v_today - 1 then
    return jsonb_build_object('ok', false, 'error', 'not_eligible');
  end if;

  -- The activity must be scheduled that day (routine version in force, weekday, no vacation).
  if not exists (select 1 from zerolife_private.scheduled_activities(v_user, p_local_date, p_local_date) s
                  where s.activity_id = p_activity_id) then
    return jsonb_build_object('ok', false, 'error', 'not_eligible');
  end if;

  v_entry_id := zerolife_private.entry_id(p_local_date, p_activity_id);
  select * into v_entry from public.zerolife_routine_entries re
   where re.user_id = v_user and re.id = v_entry_id
   for update;
  v_live := found and v_entry.deleted_at is null;
  if v_live then
    v_prev_status    := v_entry.status;
    v_prev_reason    := v_entry.reason;
    v_prev_completed := v_entry.completed_at;
  end if;

  v_completed_at := case
    when p_status <> 'completed' then null
    when v_prev_status = 'completed' then coalesce(v_prev_completed, now())
    else now() end;

  -- client_updated_at = greatest(now(), stored) so a device clock running ahead
  -- cannot make the envelope guard silently discard this deliberate action.
  insert into public.zerolife_routine_entries as re
    (user_id, id, local_date, activity_id, status, reason, note, completed_at, actual_time,
     source, op_id, client_updated_at, deleted_at)
  values
    (v_user, v_entry_id, p_local_date, p_activity_id, p_status, null, null, v_completed_at, null,
     'widget', p_op_id, greatest(now(), v_entry.client_updated_at), null)
  on conflict (user_id, id) do update set
    local_date        = excluded.local_date,
    activity_id       = excluded.activity_id,
    status            = excluded.status,
    reason            = null,
    note              = case when re.deleted_at is null then re.note else null end,
    actual_time       = case when re.deleted_at is null then re.actual_time else null end,
    completed_at      = excluded.completed_at,
    source            = 'widget',
    op_id             = excluded.op_id,
    client_updated_at = excluded.client_updated_at,
    deleted_at        = null;

  select * into v_day from zerolife_private.day_summaries(v_user, p_local_date, p_local_date);

  v_result := jsonb_build_object(
    'ok', true,
    'activity_id', p_activity_id,
    'status', p_status,
    'prev_status', v_prev_status,
    'day', jsonb_build_object('e', v_day.e, 'c', v_day.c));

  insert into public.zerolife_widget_ops
    (user_id, device_id, op_id, kind, local_date, activity_id,
     prev_status, prev_reason, prev_completed_at, new_status, result)
  values
    (v_user, v_device, p_op_id, 'set_status', p_local_date, p_activity_id,
     v_prev_status, v_prev_reason, v_prev_completed, p_status, v_result);

  return v_result;
end;
$$;

-- zerolife_widget_undo(p_token, p_op_id, p_local_date, p_target_op_id default null)
--   -> { ok, activity_id, status, day: { e, c } }
-- p_target_op_id given: reverts exactly that set_status op of the user (any
--   device) for p_local_date, if it is not undone yet (else nothing_to_undo).
--   This lets an offline-queued undo revert the tap it was meant for.
-- p_target_op_id null: reverts the most recent un-undone set_status op of the
--   user for that date (any device).
-- Either way only if the entry still holds that op's new_status (else conflict).
-- Touches nothing but the one routine entry (never workouts, reading sessions
-- or learning logs).
-- A single 4-argument function (no 3-argument overload), so PostgREST resolves
-- named arguments unambiguously; callers may omit p_target_op_id.
create or replace function public.zerolife_widget_undo(
  p_token        text,
  p_op_id        text,
  p_local_date   date,
  p_target_op_id text default null)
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
  v_op       public.zerolife_widget_ops%rowtype;
  v_target   public.zerolife_widget_ops%rowtype;
  v_today    date;
  v_entry    public.zerolife_routine_entries%rowtype;
  v_entry_id text;
  v_current  text;
  v_day      record;
  v_result   jsonb;
begin
  select * into v_auth from zerolife_private.widget_auth(p_token);
  if v_auth.o_error is not null then
    return jsonb_build_object('ok', false, 'error', v_auth.o_error);
  end if;
  v_user   := v_auth.o_user_id;
  v_device := v_auth.o_device_id;

  if not zerolife_private.valid_op_id(p_op_id) or p_local_date is null
     or (p_target_op_id is not null and not zerolife_private.valid_op_id(p_target_op_id)) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  -- Idempotent replay.
  select * into v_op from public.zerolife_widget_ops o
   where o.device_id = v_device and o.op_id = p_op_id;
  if found then
    if v_op.kind = 'undo' then
      return v_op.result;
    end if;
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  v_today := zerolife_private.local_today(zerolife_private.user_tz(v_user));
  if p_local_date <> v_today and p_local_date <> v_today - 1 then
    return jsonb_build_object('ok', false, 'error', 'not_eligible');
  end if;

  if p_target_op_id is not null then
    -- Targeted: exactly that op (op ids are unique per device; if two of the
    -- user's devices reused the same id, the most recent matching op is taken).
    select * into v_target from public.zerolife_widget_ops o
     where o.user_id = v_user and o.kind = 'set_status' and o.op_id = p_target_op_id
       and o.local_date = p_local_date and o.undone_at is null
     order by o.created_at desc, o.id desc
     limit 1
     for update;
  else
    select * into v_target from public.zerolife_widget_ops o
     where o.user_id = v_user and o.kind = 'set_status'
       and o.local_date = p_local_date and o.undone_at is null
     order by o.created_at desc, o.id desc
     limit 1
     for update;
  end if;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'nothing_to_undo');
  end if;

  v_entry_id := zerolife_private.entry_id(v_target.local_date, v_target.activity_id);
  select * into v_entry from public.zerolife_routine_entries re
   where re.user_id = v_user and re.id = v_entry_id
   for update;
  v_current := case when found and v_entry.deleted_at is null then v_entry.status else 'pending' end;

  if v_current is distinct from v_target.new_status then
    return jsonb_build_object('ok', false, 'error', 'conflict');
  end if;

  insert into public.zerolife_routine_entries as re
    (user_id, id, local_date, activity_id, status, reason, completed_at,
     source, op_id, client_updated_at, deleted_at)
  values
    (v_user, v_entry_id, v_target.local_date, v_target.activity_id, v_target.prev_status,
     v_target.prev_reason, v_target.prev_completed_at,
     'widget', p_op_id, greatest(now(), v_entry.client_updated_at), null)
  on conflict (user_id, id) do update set
    status            = excluded.status,
    reason            = excluded.reason,
    completed_at      = excluded.completed_at,
    source            = 'widget',
    op_id             = excluded.op_id,
    client_updated_at = excluded.client_updated_at,
    deleted_at        = null;

  update public.zerolife_widget_ops o set undone_at = now() where o.id = v_target.id;

  select * into v_day from zerolife_private.day_summaries(v_user, v_target.local_date, v_target.local_date);

  v_result := jsonb_build_object(
    'ok', true,
    'activity_id', v_target.activity_id,
    'status', v_target.prev_status,
    'day', jsonb_build_object('e', v_day.e, 'c', v_day.c));

  insert into public.zerolife_widget_ops
    (user_id, device_id, op_id, kind, local_date, activity_id,
     prev_status, new_status, undo_of, result)
  values
    (v_user, v_device, p_op_id, 'undo', v_target.local_date, v_target.activity_id,
     v_target.new_status, v_target.prev_status, v_target.id, v_result);

  return v_result;
end;
$$;

-- zerolife_widget_unpair(p_token) -> { ok: true }
-- The widget forgets itself: revokes the calling device only. Authenticated like
-- every token call (counts against the rate limit). Afterwards that token gets
-- 'revoked' from every RPC, including a repeated unpair.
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
  select * into v_auth from zerolife_private.widget_auth(p_token);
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
-- Privileges
-- =============================================================================

-- Internal helpers: nobody but the owner (SECURITY DEFINER callers run as owner).
revoke all on all functions in schema zerolife_private from public, anon, authenticated;

-- Account RPCs: signed-in users only.
revoke all on function public.zerolife_create_pairing_code(text) from public, anon, authenticated;
revoke all on function public.zerolife_list_devices()            from public, anon, authenticated;
revoke all on function public.zerolife_revoke_device(uuid)       from public, anon, authenticated;
grant execute on function public.zerolife_create_pairing_code(text) to authenticated;
grant execute on function public.zerolife_list_devices()            to authenticated;
grant execute on function public.zerolife_revoke_device(uuid)       to authenticated;

-- Device-token RPCs: anon (the widget) and authenticated; the token is the credential.
revoke all on function public.zerolife_pair_device(text, text)                          from public, anon, authenticated;
revoke all on function public.zerolife_widget_snapshot(text, text)                      from public, anon, authenticated;
revoke all on function public.zerolife_widget_set_status(text, text, date, text, text)  from public, anon, authenticated;
revoke all on function public.zerolife_widget_undo(text, text, date, text)              from public, anon, authenticated;
revoke all on function public.zerolife_widget_unpair(text)                              from public, anon, authenticated;
grant execute on function public.zerolife_pair_device(text, text)                         to anon, authenticated;
grant execute on function public.zerolife_widget_snapshot(text, text)                     to anon, authenticated;
grant execute on function public.zerolife_widget_set_status(text, text, date, text, text) to anon, authenticated;
grant execute on function public.zerolife_widget_undo(text, text, date, text)             to anon, authenticated;
grant execute on function public.zerolife_widget_unpair(text)                             to anon, authenticated;

comment on function public.zerolife_pair_device(text, text) is
  'Widget pairing: consumes a single-use code, returns a device token exactly once (only its sha256 is stored).';
comment on function public.zerolife_widget_snapshot(text, text) is
  'Widget refresh payload (device token). Privacy flags enforced server-side; never returns journal, body, attachments or notes.';
comment on function public.zerolife_widget_set_status(text, text, date, text, text) is
  'Widget: set an intended routine status for today/yesterday. Idempotent per (device, op_id).';
comment on function public.zerolife_widget_undo(text, text, date, text) is
  'Widget: revert a set_status op (the given p_target_op_id, else the latest un-undone one) for a date if unchanged since. Idempotent per (device, op_id).';
comment on function public.zerolife_widget_unpair(text) is
  'Widget: revoke the calling device (device token). Other devices are untouched.';
