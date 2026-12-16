-- =============================================================================
-- ZeroLife — security hardening (review round 1)
-- Migration: 20261215000400_zerolife_hardening.sql
--
-- Contents: CREATE OR REPLACE FUNCTION + grants/revokes mirroring the originals.
-- No DROP / TRUNCATE / DELETE / ALTER statements; no signature changes; every
-- SECURITY DEFINER function keeps `set search_path = ''`. (The only DELETE text
-- below is the snapshot's pre-existing runtime pruning of the caller's widget ops
-- older than 90 days, carried over unchanged inside the function body.)
-- Re-runnable; must be applied after 20261215000200_zerolife_widgets.sql.
--
-- Findings fixed:
--   1. zerolife_widget_snapshot passed settings.quotes.categories / .hidden through
--      verbatim, so nested JSON could reach the widget. Now: JSON string elements
--      only, trimmed, non-empty, clipped (categories 40 chars, hidden ids 64 chars),
--      at most 50 categories / 1000 hidden ids, [] when not an array.
--   2. zerolife_widget_set_status raised (HTTP 500) for activity ids of 107+ chars,
--      because the entry id 're:<date>:<activity>' exceeded the 120-char id limit.
--      Now: activity id must be 1..64 chars without control characters, else
--      { ok: false, error: 'invalid_activity' }.
--      Audit of the other token RPCs: zerolife_widget_undo builds the entry id only
--      from the activity_id stored on a set_status op (which passed this check) and
--      validates p_op_id / p_target_op_id with valid_op_id (1..120, [A-Za-z0-9_.:-],
--      within every column limit); snapshot / pair_device / unpair build no ids from
--      caller input (quote_history ids are server-generated; p_shown_quote <= 64 and
--      device names <= 100 are validated against their column limits).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- New internal helpers
-- -----------------------------------------------------------------------------

-- Sanitised list of strings from a jsonb value: keeps only JSON string elements,
-- trimmed, non-empty, each clipped to p_max_len chars, the first p_max_items of them
-- in input order; [] when p is not an array.
create or replace function zerolife_private.json_string_list(p jsonb, p_max_len integer, p_max_items integer)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(x.v) order by x.ord), '[]'::jsonb)
    from (
      select left(btrim(e.item #>> '{}'), p_max_len) as v, e.ord
        from jsonb_array_elements(
               case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end
             ) with ordinality as e(item, ord)
       where jsonb_typeof(e.item) = 'string'
         and btrim(e.item #>> '{}') <> ''
       order by e.ord
       limit greatest(p_max_items, 0)
    ) as x
$$;

-- Widget activity id: 1..64 chars, no control characters. 64 keeps
-- 're:<YYYY-MM-DD>:<activity_id>' (14 + 64 = 78 chars) well inside the 120-char id limit.
create or replace function zerolife_private.valid_activity_id(p text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p is not null
     and char_length(p) between 1 and 64
     and p !~ '[[:cntrl:]]'
$$;

-- -----------------------------------------------------------------------------
-- zerolife_widget_snapshot — unchanged except the quotes.categories / quotes.hidden
-- sanitising (finding 1).
-- -----------------------------------------------------------------------------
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
    -- HARDENING: only trimmed, non-empty JSON strings; clipped and counted.
    'categories', zerolife_private.json_string_list(v_s #> '{quotes,categories}', 40, 50),
    'hidden',     zerolife_private.json_string_list(v_s #> '{quotes,hidden}', 64, 1000),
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

-- -----------------------------------------------------------------------------
-- zerolife_widget_set_status — unchanged except the activity id check (finding 2).
-- -----------------------------------------------------------------------------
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
     or p_status is null or p_status not in ('completed', 'skipped', 'pending') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  -- HARDENING: the entry id 're:<YYYY-MM-DD>:<activity_id>' must fit the 120-char id
  -- limit. Activity ids are 1..64 chars without control characters; anything else is
  -- answered with invalid_activity instead of failing on the id check constraint.
  if not zerolife_private.valid_activity_id(p_activity_id) then
    return jsonb_build_object('ok', false, 'error', 'invalid_activity');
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

-- =============================================================================
-- Privileges (mirror 20261215000200; CREATE OR REPLACE keeps existing ACLs, this
-- restates them so the file is correct on its own)
-- =============================================================================
revoke all on function zerolife_private.json_string_list(jsonb, integer, integer) from public, anon, authenticated;
revoke all on function zerolife_private.valid_activity_id(text)                    from public, anon, authenticated;

revoke all on function public.zerolife_widget_snapshot(text, text)                     from public, anon, authenticated;
revoke all on function public.zerolife_widget_set_status(text, text, date, text, text) from public, anon, authenticated;
grant execute on function public.zerolife_widget_snapshot(text, text)                     to anon, authenticated;
grant execute on function public.zerolife_widget_set_status(text, text, date, text, text) to anon, authenticated;
