-- =============================================================================
-- ZeroLife — core schema (synced tables, envelope guard, RLS, pull, delete)
-- Migration: 20261215000100_zerolife_core.sql
--
-- Target: the independent ZeroLife Supabase project (Postgres 15+).
-- Contract: docs/CONTRACTS.md §1. One table public.zerolife_<name> per entry of
-- TABLES in src/data/tables.ts, with identical column names.
--
-- This migration is NON-DESTRUCTIVE and re-runnable:
--   * create ... if not exists / create or replace function / create or replace trigger
--   * policies are created only when missing (guarded DO blocks)
--   * no drop table / drop column / truncate / data-destroying statements
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Private schema for helper functions. It is NOT exposed through the Data API
-- (only `public` is) and API roles get no USAGE on it.
-- -----------------------------------------------------------------------------
create schema if not exists zerolife_private;
comment on schema zerolife_private is
  'ZeroLife internal helpers. Not exposed via the Data API; no privileges for anon/authenticated.';
revoke all on schema zerolife_private from public;
revoke all on schema zerolife_private from anon, authenticated;
-- Functions created later in this schema must not be executable by PUBLIC.
alter default privileges in schema zerolife_private revoke execute on functions from public;

-- -----------------------------------------------------------------------------
-- Envelope guard: BEFORE INSERT OR UPDATE on every synced table.
--   INSERT: updated_at := now(); user_id := coalesce(user_id, auth.uid())
--   UPDATE: stale write (client_updated_at older than stored) => row unchanged;
--           otherwise updated_at := now() and id / user_id / created_at pinned.
-- SECURITY INVOKER on purpose: it runs with the caller's rights; RLS WITH CHECK
-- still validates the final row.
-- -----------------------------------------------------------------------------
create or replace function zerolife_private.envelope_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.user_id           := coalesce(new.user_id, auth.uid());
    new.created_at        := coalesce(new.created_at, now());
    new.client_updated_at := coalesce(new.client_updated_at, now());
    new.updated_at        := now();
    return new;
  end if;

  -- UPDATE
  new.client_updated_at := coalesce(new.client_updated_at, now());
  if new.client_updated_at < old.client_updated_at then
    -- Stale write from a lagging device: keep the stored row untouched
    -- (updated_at does not move, so the pull cursor is not disturbed).
    return old;
  end if;

  new.id         := old.id;          -- identity is immutable (no ghost rows on other devices)
  new.user_id    := old.user_id;     -- ownership is immutable
  new.created_at := old.created_at;  -- creation time is preserved
  new.updated_at := now();           -- server-side pull cursor
  return new;
end;
$$;

comment on function zerolife_private.envelope_guard() is
  'ZeroLife sync envelope: server updated_at, immutable id/user_id/created_at, last-writer-wins on client_updated_at.';

-- =============================================================================
-- Tables
-- Envelope (every table):
--   user_id uuid not null default auth.uid() references auth.users on delete cascade
--   id text not null (1..120 chars), created_at, updated_at, client_updated_at, deleted_at
--   primary key (user_id, id)
-- No FK constraints between user rows (offline clients may push children first).
-- =============================================================================

-- settings ------------------------------------------------------------------
create table if not exists public.zerolife_settings (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (id = 'main'),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  data              jsonb       not null default '{}'::jsonb
                      check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 262144),
  primary key (user_id, id)
);

-- routine_versions ----------------------------------------------------------
create table if not exists public.zerolife_routine_versions (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  effective_from    date        not null check (effective_from between date '2000-01-01' and date '2100-12-31'),
  activities        jsonb       not null default '[]'::jsonb
                      check (jsonb_typeof(activities) = 'array' and octet_length(activities::text) <= 65536),
  primary key (user_id, id)
);

-- routine_entries (id = 're:<local_date>:<activity_id>') ------------------------
create table if not exists public.zerolife_routine_entries (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  activity_id       text        not null check (char_length(activity_id) between 1 and 120),
  status            text        not null default 'pending'
                      check (status in ('pending', 'completed', 'skipped', 'not_applicable')),
  reason            text        check (reason in ('rest', 'sick', 'vacation', 'other')),
  note              text        check (char_length(note) <= 20000),
  completed_at      timestamptz,
  actual_time       text        check (char_length(actual_time) <= 20),
  source            text        not null default 'app' check (source in ('app', 'widget', 'auto')),
  op_id             text        check (char_length(op_id) <= 120),
  primary key (user_id, id)
);

-- vacations -----------------------------------------------------------------
create table if not exists public.zerolife_vacations (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  start_date        date        not null check (start_date between date '2000-01-01' and date '2100-12-31'),
  end_date          date        not null check (end_date between date '2000-01-01' and date '2100-12-31'),
  note              text        check (char_length(note) <= 20000),
  primary key (user_id, id),
  check (end_date >= start_date)
);

-- weight_logs ---------------------------------------------------------------
create table if not exists public.zerolife_weight_logs (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  weight_kg         numeric(10,2) not null check (weight_kg between 20 and 400),
  note              text        check (char_length(note) <= 20000),
  primary key (user_id, id)
);

-- body_measurements (PRIVATE: never sent to the widget) -----------------------
create table if not exists public.zerolife_body_measurements (
  user_id             uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                  text        not null check (char_length(id) between 1 and 120),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  client_updated_at   timestamptz not null default now(),
  deleted_at          timestamptz,
  local_date          date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  waist_cm            numeric(10,2) check (waist_cm > 0 and waist_cm < 1000),
  chest_cm            numeric(10,2) check (chest_cm > 0 and chest_cm < 1000),
  hips_cm             numeric(10,2) check (hips_cm > 0 and hips_cm < 1000),
  arm_cm              numeric(10,2) check (arm_cm > 0 and arm_cm < 1000),
  thigh_cm            numeric(10,2) check (thigh_cm > 0 and thigh_cm < 1000),
  neck_cm             numeric(10,2) check (neck_cm > 0 and neck_cm < 1000),
  body_fat_pct        numeric(10,2) check (body_fat_pct between 0 and 100),
  photo_attachment_id text        check (char_length(photo_attachment_id) <= 120),
  note                text        check (char_length(note) <= 20000),
  primary key (user_id, id)
);

-- workouts ------------------------------------------------------------------
create table if not exists public.zerolife_workouts (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  type              text        not null default 'custom'
                      check (type in ('push', 'pull', 'legs', 'upper', 'lower', 'full', 'cardio', 'custom')),
  title             text        check (char_length(title) <= 300),
  duration_min      integer     check (duration_min between 0 and 1440),
  exercises         jsonb       not null default '[]'::jsonb
                      check (jsonb_typeof(exercises) = 'array' and octet_length(exercises::text) <= 65536),
  notes             text        check (char_length(notes) <= 20000),
  primary key (user_id, id)
);

-- books ---------------------------------------------------------------------
create table if not exists public.zerolife_books (
  user_id             uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                  text        not null check (char_length(id) between 1 and 120),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  client_updated_at   timestamptz not null default now(),
  deleted_at          timestamptz,
  title               text        not null check (char_length(title) between 1 and 300),
  author              text        check (char_length(author) <= 300),
  genre               text        check (char_length(genre) <= 300),
  total_pages         integer     check (total_pages > 0 and total_pages <= 100000),
  current_page        integer     not null default 0 check (current_page >= 0 and current_page <= 100000),
  status              text        not null default 'want'
                        check (status in ('reading', 'want', 'completed', 'paused', 'abandoned')),
  start_date          date        check (start_date between date '2000-01-01' and date '2100-12-31'),
  finish_date         date        check (finish_date between date '2000-01-01' and date '2100-12-31'),
  rating              integer     check (rating between 1 and 5),
  notes               text        check (char_length(notes) <= 20000),
  -- https only (empty string tolerated as "no cover"): blocks javascript:/data: URLs.
  cover_url           text        check (cover_url = '' or (cover_url ~* '^https://' and char_length(cover_url) <= 2048)),
  cover_attachment_id text        check (char_length(cover_attachment_id) <= 120),
  passages            jsonb       not null default '[]'::jsonb
                        check (jsonb_typeof(passages) = 'array' and octet_length(passages::text) <= 262144),
  sort                integer     not null default 0,
  primary key (user_id, id)
);

-- reading_sessions ----------------------------------------------------------
create table if not exists public.zerolife_reading_sessions (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  book_id           text        not null check (char_length(book_id) between 1 and 120),
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  start_page        integer     check (start_page >= 0 and start_page <= 100000),
  end_page          integer     check (end_page >= 0 and end_page <= 100000),
  pages             integer     not null default 0 check (pages >= 0 and pages <= 100000),
  duration_min      integer     check (duration_min between 0 and 1440),
  note              text        check (char_length(note) <= 20000),
  primary key (user_id, id)
);

-- expense_categories --------------------------------------------------------
create table if not exists public.zerolife_expense_categories (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  name              text        not null check (char_length(name) between 1 and 300),
  icon              text        not null check (char_length(icon) <= 300),
  color             text        not null check (char_length(color) <= 32),
  sort              integer     not null default 0,
  archived          boolean     not null default false,
  primary key (user_id, id)
);

-- expenses (money in integer minor units) -------------------------------------
create table if not exists public.zerolife_expenses (
  user_id               uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                    text        not null check (char_length(id) between 1 and 120),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  client_updated_at     timestamptz not null default now(),
  deleted_at            timestamptz,
  local_date            date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  amount_minor          bigint      not null check (amount_minor > 0 and amount_minor < 1000000000000),
  currency              text        not null default 'INR' check (currency in ('INR')),
  category_id           text        not null check (char_length(category_id) between 1 and 120),
  merchant              text        check (char_length(merchant) <= 300),
  payment_method        text        not null default 'other'
                          check (payment_method in ('cash', 'upi', 'debit', 'credit', 'bank', 'other')),
  notes                 text        check (char_length(notes) <= 20000),
  receipt_attachment_id text        check (char_length(receipt_attachment_id) <= 120),
  recurring_id          text        check (char_length(recurring_id) <= 120),
  primary key (user_id, id)
);

-- recurring_expenses --------------------------------------------------------
create table if not exists public.zerolife_recurring_expenses (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  name              text        not null check (char_length(name) between 1 and 300),
  amount_minor      bigint      not null check (amount_minor > 0 and amount_minor < 1000000000000),
  category_id       text        not null check (char_length(category_id) between 1 and 120),
  payment_method    text        not null default 'other'
                      check (payment_method in ('cash', 'upi', 'debit', 'credit', 'bank', 'other')),
  cadence           text        not null default 'monthly' check (cadence in ('weekly', 'monthly', 'yearly')),
  next_date         date        not null check (next_date between date '2000-01-01' and date '2100-12-31'),
  is_subscription   boolean     not null default false,
  active            boolean     not null default true,
  notes             text        check (char_length(notes) <= 20000),
  primary key (user_id, id)
);

-- learning_logs -------------------------------------------------------------
create table if not exists public.zerolife_learning_logs (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  topic             text        not null check (char_length(topic) between 1 and 300),
  category          text        not null check (char_length(category) <= 300),
  duration_min      integer     check (duration_min between 0 and 1440),
  resources         text        check (char_length(resources) <= 20000),
  notes             text        check (char_length(notes) <= 20000),
  takeaways         text        check (char_length(takeaways) <= 20000),
  practical         text        check (char_length(practical) <= 20000),
  status            text        not null default 'completed' check (status in ('completed', 'in_progress')),
  primary key (user_id, id)
);

-- learning_resources --------------------------------------------------------
create table if not exists public.zerolife_learning_resources (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  title             text        not null check (char_length(title) between 1 and 300),
  -- http(s) only (empty string tolerated): blocks javascript:/data: URLs.
  url               text        check (url = '' or (url ~* '^https?://' and char_length(url) <= 2048)),
  category          text        not null check (char_length(category) <= 300),
  status            text        not null default 'todo' check (status in ('todo', 'in_progress', 'done')),
  notes             text        check (char_length(notes) <= 20000),
  primary key (user_id, id)
);

-- certifications ------------------------------------------------------------
create table if not exists public.zerolife_certifications (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  name              text        not null check (char_length(name) between 1 and 300),
  provider          text        check (char_length(provider) <= 300),
  target_date       date        check (target_date between date '2000-01-01' and date '2100-12-31'),
  status            text        not null default 'planned'
                      check (status in ('planned', 'studying', 'scheduled', 'passed', 'paused')),
  progress_pct      integer     not null default 0 check (progress_pct between 0 and 100),
  notes             text        check (char_length(notes) <= 20000),
  primary key (user_id, id)
);

-- growth_logs ---------------------------------------------------------------
create table if not exists public.zerolife_growth_logs (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  category          text        not null check (char_length(category) <= 300),
  activity          text        not null check (char_length(activity) between 1 and 300),
  duration_min      integer     check (duration_min between 0 and 1440),
  notes             text        check (char_length(notes) <= 20000),
  learned           text        check (char_length(learned) <= 20000),
  reflection        text        check (char_length(reflection) <= 20000),
  resources         text        check (char_length(resources) <= 20000),
  rating            integer     check (rating between 1 and 5),
  primary key (user_id, id)
);

-- habits --------------------------------------------------------------------
create table if not exists public.zerolife_habits (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  name              text        not null check (char_length(name) between 1 and 300),
  icon              text        not null check (char_length(icon) <= 300),
  color             text        not null check (char_length(color) <= 32),
  days              jsonb       not null default '[0,1,2,3,4,5,6]'::jsonb
                      check (jsonb_typeof(days) = 'array' and octet_length(days::text) <= 1024),
  target_value      numeric(10,2),
  unit              text        check (char_length(unit) <= 300),
  reminder_time     text        check (char_length(reminder_time) <= 20),
  archived          boolean     not null default false,
  sort              integer     not null default 0,
  primary key (user_id, id)
);

-- habit_logs (id = 'hl:<habit_id>:<local_date>') --------------------------------
create table if not exists public.zerolife_habit_logs (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  habit_id          text        not null check (char_length(habit_id) between 1 and 120),
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  value             numeric(10,2),
  status            text        not null default 'done' check (status in ('done', 'skipped', 'rest')),
  note              text        check (char_length(note) <= 20000),
  primary key (user_id, id)
);

-- goals ---------------------------------------------------------------------
create table if not exists public.zerolife_goals (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  title             text        not null check (char_length(title) between 1 and 300),
  horizon           text        not null default 'short' check (horizon in ('short', 'long')),
  type              text        not null default 'numeric' check (type in ('numeric', 'checklist')),
  start_value       numeric(10,2),
  target_value      numeric(10,2),
  current_value     numeric(10,2),
  unit              text        check (char_length(unit) <= 300),
  target_date       date        check (target_date between date '2000-01-01' and date '2100-12-31'),
  milestones        jsonb       not null default '[]'::jsonb
                      check (jsonb_typeof(milestones) = 'array' and octet_length(milestones::text) <= 65536),
  status            text        not null default 'active' check (status in ('active', 'achieved', 'paused', 'dropped')),
  notes             text        check (char_length(notes) <= 20000),
  primary key (user_id, id)
);

-- tasks ---------------------------------------------------------------------
create table if not exists public.zerolife_tasks (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  title             text        not null check (char_length(title) between 1 and 300),
  notes             text        check (char_length(notes) <= 20000),
  priority          integer     not null check (priority between 1 and 4),
  due_date          date        check (due_date between date '2000-01-01' and date '2100-12-31'),
  recurrence        text        not null default 'none' check (recurrence in ('none', 'daily', 'weekly', 'monthly')),
  subtasks          jsonb       not null default '[]'::jsonb
                      check (jsonb_typeof(subtasks) = 'array' and octet_length(subtasks::text) <= 65536),
  reminder_at       timestamptz,
  completed_at      timestamptz,
  primary key (user_id, id)
);

-- sleep_logs (id = 'sl:<local_date>', local_date = wake-up date) -----------------
create table if not exists public.zerolife_sleep_logs (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  bedtime           timestamptz,
  wake_time         timestamptz,
  duration_min      integer     check (duration_min between 0 and 1440),
  quality           integer     check (quality between 1 and 5),
  note              text        check (char_length(note) <= 20000),
  primary key (user_id, id)
);

-- water_logs ----------------------------------------------------------------
create table if not exists public.zerolife_water_logs (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  ml                integer     not null check (ml between 1 and 10000),
  primary key (user_id, id)
);

-- focus_sessions ------------------------------------------------------------
create table if not exists public.zerolife_focus_sessions (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  kind              text        not null default 'pomodoro' check (kind in ('pomodoro', 'custom', 'break')),
  label             text        check (char_length(label) <= 300),
  started_at        timestamptz not null,
  ended_at          timestamptz,
  planned_min       integer     not null check (planned_min between 1 and 600),
  actual_min        integer     check (actual_min between 0 and 1440),
  completed         boolean     not null default false,
  primary key (user_id, id)
);

-- journal_entries (PRIVATE: never sent to the widget) -------------------------
create table if not exists public.zerolife_journal_entries (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  title             text        check (char_length(title) <= 300),
  body              text        not null default '' check (char_length(body) <= 20000),
  mood              integer     check (mood between 1 and 5),
  gratitude         jsonb       not null default '[]'::jsonb
                      check (jsonb_typeof(gratitude) = 'array' and octet_length(gratitude::text) <= 32768),
  achievements      jsonb       not null default '[]'::jsonb
                      check (jsonb_typeof(achievements) = 'array' and octet_length(achievements::text) <= 32768),
  tags              jsonb       not null default '[]'::jsonb
                      check (jsonb_typeof(tags) = 'array' and octet_length(tags::text) <= 32768),
  primary key (user_id, id)
);

-- events (calendar) ---------------------------------------------------------
create table if not exists public.zerolife_events (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  title             text        not null check (char_length(title) between 1 and 300),
  local_date        date        not null check (local_date between date '2000-01-01' and date '2100-12-31'),
  start_time        text        check (char_length(start_time) <= 20),
  end_time          text        check (char_length(end_time) <= 20),
  notes             text        check (char_length(notes) <= 20000),
  color             text        check (char_length(color) <= 32),
  primary key (user_id, id)
);

-- quote_history -------------------------------------------------------------
create table if not exists public.zerolife_quote_history (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  quote_id          text        not null check (char_length(quote_id) between 1 and 120),
  shown_at          timestamptz not null default now(),
  source            text        not null default 'app' check (source in ('app', 'widget')),
  primary key (user_id, id)
);

-- gita_progress (id = 'gv:<ch>.<v>') -----------------------------------------
create table if not exists public.zerolife_gita_progress (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  ch                integer     not null check (ch between 1 and 18),
  v                 integer     not null check (v between 1 and 100),
  read_at           timestamptz,
  favorite          boolean     not null default false,
  reflection        text        check (char_length(reflection) <= 20000),
  primary key (user_id, id)
);

-- achievements (id = 'ach:<key>') -------------------------------------------
create table if not exists public.zerolife_achievements (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  key               text        not null check (char_length(key) between 1 and 120),
  unlocked_at       timestamptz not null default now(),
  primary key (user_id, id)
);

-- attachments (PRIVATE metadata for objects in bucket zerolife-private) --------
create table if not exists public.zerolife_attachments (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null check (char_length(id) between 1 and 120),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),
  deleted_at        timestamptz,
  kind              text        not null check (kind in ('receipt', 'photo', 'cover')),
  mime              text        not null check (char_length(mime) between 1 and 100),
  size              integer     not null check (size >= 0),
  storage_path      text        check (char_length(storage_path) <= 400),
  local_date        date        check (local_date between date '2000-01-01' and date '2100-12-31'),
  primary key (user_id, id)
);

-- =============================================================================
-- Per-table wiring, applied uniformly to all 29 synced tables:
--   * RLS enabled
--   * (user_id, updated_at) index for the pull cursor; (user_id, local_date) for DATED_TABLES
--   * envelope guard trigger
--   * owner-only policies for `authenticated` (no policies for anon at all)
--   * privileges: authenticated = SELECT/INSERT/UPDATE/DELETE only; anon/PUBLIC = nothing.
--     (Supabase's default privileges grant ALL — incl. TRUNCATE, which bypasses RLS —
--      to anon/authenticated on new public tables; we revoke that explicitly.)
-- =============================================================================
do $$
declare
  v_tables text[] := array[
    'settings', 'routine_versions', 'routine_entries', 'vacations', 'weight_logs',
    'body_measurements', 'workouts', 'books', 'reading_sessions', 'expense_categories',
    'expenses', 'recurring_expenses', 'learning_logs', 'learning_resources', 'certifications',
    'growth_logs', 'habits', 'habit_logs', 'goals', 'tasks', 'sleep_logs', 'water_logs',
    'focus_sessions', 'journal_entries', 'events', 'quote_history', 'gita_progress',
    'achievements', 'attachments'
  ];
  v_dated text[] := array[
    'routine_entries', 'weight_logs', 'body_measurements', 'workouts', 'reading_sessions',
    'expenses', 'learning_logs', 'growth_logs', 'habit_logs', 'sleep_logs', 'water_logs',
    'focus_sessions', 'journal_entries', 'events'
  ];
  v_short text;
  v_tbl   text;
begin
  foreach v_short in array v_tables loop
    v_tbl := 'zerolife_' || v_short;

    execute format('alter table public.%I enable row level security', v_tbl);

    execute format('create index if not exists %I on public.%I (user_id, updated_at)',
                   v_tbl || '_user_updated_idx', v_tbl);

    execute format(
      'create or replace trigger zerolife_envelope_guard
         before insert or update on public.%I
         for each row execute function zerolife_private.envelope_guard()', v_tbl);

    if not exists (select 1 from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = v_tbl and policyname = 'zerolife_owner_select') then
      execute format(
        'create policy zerolife_owner_select on public.%I for select to authenticated
           using (user_id = (select auth.uid()))', v_tbl);
    end if;

    if not exists (select 1 from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = v_tbl and policyname = 'zerolife_owner_insert') then
      execute format(
        'create policy zerolife_owner_insert on public.%I for insert to authenticated
           with check (user_id = (select auth.uid()))', v_tbl);
    end if;

    if not exists (select 1 from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = v_tbl and policyname = 'zerolife_owner_update') then
      execute format(
        'create policy zerolife_owner_update on public.%I for update to authenticated
           using (user_id = (select auth.uid()))
           with check (user_id = (select auth.uid()))', v_tbl);
    end if;

    if not exists (select 1 from pg_catalog.pg_policies
                   where schemaname = 'public' and tablename = v_tbl and policyname = 'zerolife_owner_delete') then
      execute format(
        'create policy zerolife_owner_delete on public.%I for delete to authenticated
           using (user_id = (select auth.uid()))', v_tbl);
    end if;

    execute format('revoke all on table public.%I from public, anon, authenticated', v_tbl);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', v_tbl);
  end loop;

  foreach v_short in array v_dated loop
    v_tbl := 'zerolife_' || v_short;
    execute format('create index if not exists %I on public.%I (user_id, local_date)',
                   v_tbl || '_user_date_idx', v_tbl);
  end loop;
end $$;

-- Extra indexes used by the widget RPCs.
create index if not exists zerolife_routine_versions_user_eff_idx
  on public.zerolife_routine_versions (user_id, effective_from);
create index if not exists zerolife_vacations_user_range_idx
  on public.zerolife_vacations (user_id, start_date, end_date);
create index if not exists zerolife_quote_history_user_shown_idx
  on public.zerolife_quote_history (user_id, shown_at);

-- =============================================================================
-- zerolife_pull(p_since) — incremental pull for the PWA.
-- SECURITY INVOKER: RLS applies; the explicit user_id filter uses the indexes.
-- Returns every row (tombstones included) with updated_at > p_since.
-- =============================================================================
create or replace function public.zerolife_pull(p_since timestamptz)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with me as (select auth.uid() as uid, coalesce(p_since, '-infinity'::timestamptz) as since)
  select jsonb_build_object(
    'server_time', now(),
    'rows', jsonb_build_object(
      'settings',           coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_settings t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'routine_versions',   coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_routine_versions t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'routine_entries',    coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_routine_entries t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'vacations',          coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_vacations t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'weight_logs',        coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_weight_logs t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'body_measurements',  coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_body_measurements t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'workouts',           coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_workouts t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'books',              coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_books t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'reading_sessions',   coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_reading_sessions t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'expense_categories', coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_expense_categories t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'expenses',           coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_expenses t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'recurring_expenses', coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_recurring_expenses t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'learning_logs',      coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_learning_logs t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'learning_resources', coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_learning_resources t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'certifications',     coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_certifications t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'growth_logs',        coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_growth_logs t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'habits',             coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_habits t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'habit_logs',         coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_habit_logs t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'goals',              coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_goals t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'tasks',              coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_tasks t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'sleep_logs',         coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_sleep_logs t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'water_logs',         coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_water_logs t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'focus_sessions',     coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_focus_sessions t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'journal_entries',    coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_journal_entries t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'events',             coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_events t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'quote_history',      coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_quote_history t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'gita_progress',      coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_gita_progress t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'achievements',       coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_achievements t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb),
      'attachments',        coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at) from public.zerolife_attachments t, me where t.user_id = me.uid and t.updated_at > me.since), '[]'::jsonb)
    )
  )
  from me
$$;

comment on function public.zerolife_pull(timestamptz) is
  'ZeroLife incremental pull: all own rows (tombstones included) with updated_at > p_since. Pass ''-infinity'' for a full pull.';

revoke all on function public.zerolife_pull(timestamptz) from public, anon, authenticated;
grant execute on function public.zerolife_pull(timestamptz) to authenticated;

-- =============================================================================
-- zerolife_delete_my_data() — hard-delete every ZeroLife row of the caller.
-- SECURITY DEFINER (bypasses the per-row policies, but every statement is
-- filtered by user_id = auth.uid()). Covers all synced tables and, when the
-- widget migration is installed, widget ops / devices / pairing codes.
-- Storage objects are NOT deleted here: Supabase blocks direct SQL deletes on
-- storage.objects, so the client removes its files through the Storage API first.
-- Does not delete the auth.users account itself.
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
    -- widget tables first (ops reference devices)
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
    -- Widget tables may not exist if only this migration has been applied.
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

comment on function public.zerolife_delete_my_data() is
  'Hard-deletes every ZeroLife row (synced + widget) owned by auth.uid(). Storage files must be removed via the Storage API first.';

revoke all on function public.zerolife_delete_my_data() from public, anon, authenticated;
grant execute on function public.zerolife_delete_my_data() to authenticated;
