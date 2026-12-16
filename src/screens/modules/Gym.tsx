/* Gym: mint / emerald dashboard. One source of truth for attendance (routine gym entries ∪ workouts,
   D-06/D-23), streaks that rest and sick days never break, a correctable calendar, personal records
   and a swipeable workout history with undo. */
import { useMemo, useState } from 'react';
import { Plus, Dumbbell, Trophy, ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import { useTable, store } from '../../data/store';
import { useSettings, setGymDay, updateSettings, remove, restore, reconcileAuto, autoComplete, isValidDate } from '../../data/actions';
import { gymDays, countIn, gymStreaks, gymDayStatus, gymAttendance, kindIds, personalRecords, type GymDayStatus } from '../../domain/metrics';
import { indexEntries, scheduledFor } from '../../domain/routine';
import { useToday, useRoutineData } from '../../domain/hooks';
import { Card, Section, SubHeader, CountUp, Field, Empty } from '../../ui/kit';
import { LuxRing } from '../../ui/ring';
import { GlassIcon } from '../../ui/glass';
import { StatusMark } from '../../ui/controls';
import { Bars } from '../../ui/charts';
import { HistoryList, FilterChips, useAwaitingFirstSync } from '../../ui/history';
import { Sheet, toast } from '../../ui/overlays';
import { back } from '../../ui/router';
import { openQuickAdd } from '../QuickAdd';
import { startOfMonth, endOfMonth, startOfWeek, startOfYear, addMonths, addDays, fmtMonth, fmtMonthShort, dow, fmtRelativeDay, fmtShortDate, weekdayLetter } from '../../lib/date';
import { pct, fmtDuration, fmtNum, cls, haptic } from '../../lib/util';
import { WORKOUT_TYPES } from '../../data/defaults';
import type { Exercise, Workout, WorkoutType } from '../../data/tables';
import '../../styles/screens-insights.css';

const STATUS_LABEL: Record<GymDayStatus, string> = { went: 'Went', skipped: 'Skipped', rest: 'Rest day', sick: 'Sick day', pending: 'Not logged', none: 'Upcoming' };
const typeLabel = (w: Workout) => w.title || WORKOUT_TYPES.find((t) => t.id === w.type)?.label || w.type;
const keyOfWorkout = (w: Workout) => w.id;
const dateOfWorkout = (w: Workout) => w.local_date;
/** Total lifted (kg × reps) across sets that have both. */
const volumeOf = (w: Workout) => w.exercises.reduce((a, ex) => a + ex.sets.reduce((b, s) => b + (s.kg && s.reps ? s.kg * s.reps : 0), 0), 0);

export function GymScreen() {
  const s = useSettings();
  const today = useToday();
  const entries = useTable('routine_entries');
  const workouts = useTable('workouts');
  const syncing = useAwaitingFirstSync();
  const { sorted, vacations, versions } = useRoutineData();
  const gymIds = useMemo(() => kindIds(versions, 'gym'), [versions]);
  const [month, setMonth] = useState(startOfMonth(today));
  // D-24: after midnight, follow the new month if the user was looking at the current one.
  const [seenToday, setSeenToday] = useState(today);
  if (seenToday !== today) {
    setSeenToday(today);
    if (month === startOfMonth(seenToday)) setMonth(startOfMonth(today));
  }
  const [day, setDay] = useState<string | null>(null);
  const [targetsOpen, setTargetsOpen] = useState(false);
  const [editW, setEditW] = useState<Workout | null>(null);
  const [typeFilter, setTypeFilter] = useState<WorkoutType | null>(null);
  const idx = useMemo(() => indexEntries(entries), [entries]);
  const days = useMemo(() => gymDays(entries, workouts, gymIds), [entries, workouts, gymIds]);

  const derived = useMemo(() => {
    const isScheduled = (d: string) => scheduledFor(d, sorted, vacations).some((a) => a.kind === 'gym');
    const isRest = (d: string) => {
      const st = gymDayStatus(d, idx, workouts, isScheduled(d), gymIds);
      return st === 'rest' || st === 'sick';
    };
    return {
      isScheduled,
      monthCount: countIn(days, startOfMonth(today), today),
      weekCount: countIn(days, startOfWeek(today), today),
      yearCount: countIn(days, startOfYear(today), today),
      streaks: gymStreaks(days, today, isRest),
      // D-06: attended scheduled days ÷ scheduled non-rest days (numerator ⊆ denominator; today only once attended).
      attendance: gymAttendance(days, startOfMonth(today), today, isScheduled, isRest, today),
      todayStatus: gymDayStatus(today, idx, workouts, isScheduled(today), gymIds),
    };
  }, [days, today, sorted, vacations, idx, workouts, gymIds]);
  const { monthCount, weekCount, yearCount, streaks, attendance, todayStatus, isScheduled } = derived;
  const workoutToday = workouts.some((w) => !w.deleted_at && w.local_date === today); // D-11: a logged workout wins
  const prs = useMemo(() => personalRecords(workouts).slice(0, 8), [workouts]);
  const yearSeries = useMemo(() => Array.from({ length: 12 }, (_, i) => addMonths(startOfMonth(today), i - 11)).map((m) => ({ l: fmtMonthShort(m)[0], full: fmtMonthShort(m), v: countIn(days, m, endOfMonth(m)) })), [days, today]);
  const cells = useMemo(() => {
    const lead = (dow(month) + 6) % 7;
    const out: ({ d: string; st: GymDayStatus } | null)[] = Array.from({ length: lead }, () => null);
    const n = Number(endOfMonth(month).slice(8));
    for (let i = 0; i < n; i++) {
      const d = addDays(month, i);
      out.push({ d, st: d > today ? 'none' : gymDayStatus(d, idx, workouts, isScheduled(d), gymIds) });
    }
    return out;
  }, [month, today, idx, workouts, gymIds, isScheduled]);
  const monthSummary = useMemo(() => {
    const c = { went: 0, skipped: 0, rest: 0, sick: 0 };
    for (const x of cells) if (x && x.st in c) c[x.st as keyof typeof c]++;
    return c;
  }, [cells]);
  const typeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of workouts) counts.set(w.type, (counts.get(w.type) ?? 0) + 1);
    return WORKOUT_TYPES.filter((t) => counts.has(t.id)).map((t) => ({ id: t.id as WorkoutType, label: t.label, count: counts.get(t.id) }));
  }, [workouts]);
  const history = useMemo(() => [...workouts].filter((w) => !typeFilter || w.type === typeFilter).sort((a, b) => (a.local_date === b.local_date ? (a.created_at < b.created_at ? 1 : -1) : a.local_date < b.local_date ? 1 : -1)), [workouts, typeFilter]);
  const target = s.gym.monthlyTarget;

  return (
    <div className="screen sub">
      <SubHeader title="Gym" onBack={() => back()} right={<button className="icon-btn" onClick={() => openQuickAdd('workout')} aria-label="Log workout"><Plus size={20} /></button>} />

      <Card lg accent="fitness">
        <div className="w2-head" style={{ marginBottom: 14 }}>
          <GlassIcon icon={Dumbbell} color="fitness" size={34} />
          <span className="w2-eyebrow grow">This month</span>
          <StatusMark />
        </div>
        <div className="gym-hero">
          <LuxRing value={target ? monthCount / target : null} tone="fitness" size={128} stroke={11} label={target ? `${monthCount} of ${target} sessions this month` : `${monthCount} sessions this month, no monthly target`}>
            <span className="gym-count">
              <CountUp value={monthCount} />
            </span>
            <span className="tiny faint num">{target ? `of ${target}` : 'sessions'}</span>
          </LuxRing>
          <div className="col" style={{ gap: 6, minWidth: 0 }}>
          <dl className="w2-kv" style={{ margin: 0 }}>
            <div>
              <dt>Attendance</dt>
              <dd>{attendance.rate !== null ? <>{pct(attendance.rate)} <small>{attendance.attended}/{attendance.due}</small></> : '—'}</dd>
            </div>
            <div>
              <dt>This week</dt>
              <dd>
                {weekCount} <small>/ {s.gym.weeklyTarget}</small>
              </dd>
            </div>
            <div>
              <dt>Streak</dt>
              <dd>
                {streaks.current} <small>best {streaks.best}</small>
              </dd>
            </div>
            <div>
              <dt>In {today.slice(0, 4)}</dt>
              <dd>{yearCount}</dd>
            </div>
          </dl>
            <button className="link-btn" style={{ alignSelf: 'flex-start', paddingLeft: 0 }} onClick={() => setTargetsOpen(true)}>
              Edit targets
            </button>
          </div>
        </div>
        <p className="w2-note" style={{ margin: '12px 0 0' }}>
          {attendance.due === 0 ? 'No gym days were due yet this month. ' : `Attendance counts scheduled gym days that were due: ${attendance.attended} attended of ${attendance.due}. `}
          {attendance.extra > 0 ? `${attendance.extra} extra ${attendance.extra === 1 ? 'session' : 'sessions'} on unscheduled days. ` : ''}Rest and sick days never count against you.
        </p>
      </Card>

      <Section title="Today">
        <div className="gym-today" role="group" aria-label="Today's gym status">
          {(['went', 'skipped', 'rest', 'sick'] as const).map((st) => (
            <button
              key={st}
              className={cls('chip', todayStatus === st ? (st === 'went' ? 'mint' : st === 'skipped' ? 'peach' : 'on') : 'ghost')}
              disabled={workoutToday}
              aria-pressed={todayStatus === st}
              onClick={() => {
                setGymDay(today, todayStatus === st ? 'pending' : st);
                haptic(st === 'went' && todayStatus !== st ? 'success' : 'light');
                toast(todayStatus === st ? 'Reset to pending' : `Marked ${STATUS_LABEL[st].toLowerCase()}`);
              }}
            >
              {st === 'went' ? 'Went' : st === 'skipped' ? 'Skipped' : st === 'rest' ? 'Rest' : 'Sick'}
            </button>
          ))}
        </div>
        <p className="w2-note">{workoutToday ? 'A workout is logged today, so today counts as Went. Remove the workout to change this.' : 'Same data as the Gym activity in your routine and the widget. Rest and sick days never break your streak.'}</p>
      </Section>

      <Section title="Attendance calendar">
        <Card>
          <div className="w2-nav" style={{ margin: '0 0 10px' }}>
            <button className="icon-btn sm" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month">
              <ChevronLeft size={16} />
            </button>
            <b>{fmtMonth(month)}</b>
            <button className="icon-btn sm" onClick={() => setMonth(addMonths(month, 1))} disabled={month >= startOfMonth(today)} aria-label="Next month">
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="gym-cal">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <div key={d} className="tiny faint" aria-hidden>
                {weekdayLetter(d)}
              </div>
            ))}
            {cells.map((c, i) => {
              if (!c) return <div key={`b${i}`} />;
              const future = c.d > today;
              return (
                <button
                  key={c.d}
                  className={cls('gym-day', `is-${c.st}`, future && 'is-future', c.d === today && 'is-today')}
                  disabled={future}
                  onClick={() => setDay(c.d)}
                  aria-label={`${fmtShortDate(c.d)}: ${STATUS_LABEL[c.st]}${future ? '' : '. Tap to correct'}`}
                >
                  {Number(c.d.slice(8))}
                </button>
              );
            })}
          </div>
          <div className="w2-legend">
            <span><i style={{ background: 'var(--fitness)' }} /> Went {monthSummary.went}</span>
            <span><i style={{ background: 'color-mix(in srgb, var(--expense) 30%, transparent)' }} /> Skipped {monthSummary.skipped}</span>
            <span><i style={{ background: 'rgba(255,255,255,0.06)', borderStyle: 'dashed' }} /> Rest {monthSummary.rest}</span>
            <span><i style={{ background: 'color-mix(in srgb, var(--danger) 22%, transparent)', borderStyle: 'dashed' }} /> Sick {monthSummary.sick}</span>
          </div>
        </Card>
      </Section>

      <Section title="Sessions per month">
        <Card>
          <Bars values={yearSeries.map((x) => x.v)} labels={yearSeries.map((x) => x.l)} color="var(--fitness)" height={110} target={target || null} format={(v) => `${v} sessions`} />
          <div className="ins-trend-cap">
            <span>Last 12 months</span>
            <span>{target ? `Dashed line: ${target} a month` : 'No monthly target'}</span>
          </div>
        </Card>
      </Section>

      <Section title="Personal records">
        {prs.length === 0 ? (
          <div className="card flat small muted">Add exercises with weights when you log a workout to track PRs. Detailed logging is always optional.</div>
        ) : (
          <div className="list">
            {prs.map((p) => (
              <div key={p.exercise} className="list-item">
                <GlassIcon icon={Trophy} color="gold" size={36} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="title">{p.exercise}</div>
                  <div className="sub">{fmtRelativeDay(p.date, today)}</div>
                </div>
                <span className="gym-pr-kg">
                  {fmtNum(p.kg, 1)} kg{p.reps ? ` × ${p.reps}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Workout history">
        {typeOptions.length > 1 && <FilterChips value={typeFilter} onChange={setTypeFilter} options={typeOptions} ariaLabel="Filter by workout type" />}
        <HistoryList
          items={history}
          keyOf={keyOfWorkout}
          dateOf={dateOfWorkout}
          today={today}
          group="month"
          loading={syncing}
          removeLabel="Workout"
          onEdit={setEditW}
          onRemove={(w) => remove('workouts', w.id)}
          onRestore={(w) => void restore('workouts', w.id)}
          labelOf={(w) => `${typeLabel(w)} workout, ${fmtRelativeDay(w.local_date, today)}`}
          groupMeta={(ws) => `${new Set(ws.map((w) => w.local_date)).size} ${new Set(ws.map((w) => w.local_date)).size === 1 ? 'day' : 'days'}`}
          renderRow={(w) => {
            const vol = volumeOf(w);
            return (
              <>
                <GlassIcon icon={Dumbbell} color="fitness" size={38} />
                <span className="hist-body">
                  <span className="hist-title" style={{ display: 'block' }}>{typeLabel(w)}</span>
                  <span className="hist-sub" style={{ display: 'block' }}>
                    {fmtRelativeDay(w.local_date, today)}
                    {w.exercises.length ? ` · ${w.exercises.length} ${w.exercises.length === 1 ? 'exercise' : 'exercises'}` : ''}
                    {vol > 0 ? ` · ${Math.round(vol).toLocaleString('en-IN')} kg lifted` : ''}
                  </span>
                </span>
                {w.duration_min ? <span className="hist-val">{fmtDuration(w.duration_min)}</span> : null}
              </>
            );
          }}
          empty={
            typeFilter ? (
              <div className="hist-empty small muted">No {WORKOUT_TYPES.find((t) => t.id === typeFilter)?.label.toLowerCase()} workouts yet.</div>
            ) : (
              <Empty icon={<Dumbbell />} title="No detailed workouts" body="Checking Gym in your routine is enough. Log details only when you want them." action={<button className="btn" onClick={() => openQuickAdd('workout')}>Log a workout</button>} />
            )
          }
        />
        {history.length > 0 && <p className="w2-note">Removing a workout keeps the day as Went if Gym was also checked in your routine. Undo brings it back.</p>}
      </Section>

      <Sheet open={Boolean(day)} onClose={() => setDay(null)} title={day ? fmtRelativeDay(day, today) : ''}>
        {day && (
          <div className="col">
            {workouts.some((w) => w.local_date === day) && <p className="small muted" style={{ marginTop: 0 }}>A workout is logged on this day, so it counts as Went.</p>}
            {(['went', 'skipped', 'rest', 'sick', 'pending'] as const).map((st) => (
              <button
                key={st}
                className="btn secondary"
                onClick={() => {
                  setGymDay(day, st);
                  toast('Attendance corrected');
                  setDay(null);
                }}
              >
                {st === 'went' ? 'Went to gym' : st === 'skipped' ? 'Skipped' : st === 'rest' ? 'Planned rest day' : st === 'sick' ? 'Sick day' : 'Clear (pending)'}
              </button>
            ))}
          </div>
        )}
      </Sheet>
      <WorkoutEditSheet w={editW} today={today} onClose={() => setEditW(null)} />
      <TargetsSheet open={targetsOpen} onClose={() => setTargetsOpen(false)} />
    </div>
  );
}

/* ─── Edit a logged workout ─── */
const numOf = (x: string) => {
  const n = Number(String(x).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};
function WorkoutEditSheet({ w, today, onClose }: { w: Workout | null; today: string; onClose: () => void }) {
  const [key, setKey] = useState<string | null>(null);
  const [type, setType] = useState<WorkoutType>('push');
  const [date, setDate] = useState(today);
  const [mins, setMins] = useState('');
  const [notes, setNotes] = useState('');
  const [exercises, setExercises] = useState<Exercise[]>([]);
  if (w && key !== w.id) {
    setKey(w.id);
    setType(w.type);
    setDate(w.local_date);
    setMins(w.duration_min ? String(w.duration_min) : '');
    setNotes(w.notes ?? '');
    setExercises(w.exercises.map((ex) => ({ name: ex.name, sets: ex.sets.map((st) => ({ ...st })) })));
  }
  if (!w && key !== null) setKey(null);
  const dateOk = isValidDate(date, { notFuture: true });
  const upd = (i: number, ex: Exercise) => setExercises((xs) => xs.map((x, j) => (j === i ? ex : x)));
  const save = () => {
    if (!w || !dateOk) return;
    const clean = exercises.filter((x) => x.name.trim()).map((x) => ({ name: x.name.trim().slice(0, 80), sets: x.sets.filter((st) => st.reps || st.kg) }));
    const m = Math.round(numOf(mins));
    store.put('workouts', { ...w, local_date: date, type, duration_min: m > 0 && m <= 1440 ? m : null, exercises: clean, notes: notes.trim().slice(0, 500) || null });
    if (date !== w.local_date) {
      // The automatic Gym completion follows the workout to its new day (D-09).
      reconcileAuto(w.local_date, 'gym');
      autoComplete(date, 'gym');
    }
    haptic('success');
    toast('Workout updated');
    onClose();
  };
  return (
    <Sheet open={Boolean(w)} onClose={onClose} title="Edit workout">
      {w && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div className="field">
            <label>Workout</label>
            <div className="wo-types" role="radiogroup" aria-label="Workout type">
              {WORKOUT_TYPES.map((t) => (
                <button type="button" key={t.id} role="radio" aria-checked={type === t.id} className={cls('chip', type === t.id ? 'mint' : 'ghost')} onClick={() => setType(t.id as WorkoutType)}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="wo-edit-date">Date</label>
              <input id="wo-edit-date" className="input" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} aria-invalid={!dateOk} />
              {!dateOk && <div className="field-error" role="alert">Choose a date up to today</div>}
            </div>
            <Field label="Minutes">
              <input className="input" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} placeholder="Optional" />
            </Field>
          </div>
          <div className="field">
            <label>Exercises</label>
            {exercises.map((ex, i) => (
              <div key={i} className="card flat wo-ex">
                <div className="row">
                  <input className="input" value={ex.name} onChange={(e) => upd(i, { ...ex, name: e.target.value })} placeholder="Exercise" maxLength={80} aria-label={`Exercise ${i + 1} name`} />
                  <button type="button" className="icon-btn sm" onClick={() => setExercises((xs) => xs.filter((_, j) => j !== i))} aria-label={`Remove exercise ${ex.name || i + 1}`}>
                    <Trash2 size={16} />
                  </button>
                </div>
                {ex.sets.map((st, k) => (
                  <div key={k} className="row mt-8">
                    <span className="tiny faint num" style={{ width: 38 }}>Set {k + 1}</span>
                    <input className="input" style={{ minHeight: 44 }} inputMode="numeric" placeholder="reps" aria-label={`Set ${k + 1} reps`} value={st.reps ?? ''} onChange={(e) => upd(i, { ...ex, sets: ex.sets.map((x, j) => (j === k ? { ...x, reps: e.target.value ? Math.round(numOf(e.target.value)) || null : null } : x)) })} />
                    <input className="input" style={{ minHeight: 44 }} inputMode="decimal" placeholder="kg" aria-label={`Set ${k + 1} kilograms`} value={st.kg ?? ''} onChange={(e) => upd(i, { ...ex, sets: ex.sets.map((x, j) => (j === k ? { ...x, kg: e.target.value ? numOf(e.target.value) || null : null } : x)) })} />
                  </div>
                ))}
                <button type="button" className="link-btn mt-8" onClick={() => upd(i, { ...ex, sets: [...ex.sets, { ...(ex.sets.at(-1) ?? { reps: null, kg: null }) }] })}>
                  + Set
                </button>
              </div>
            ))}
            <button type="button" className="btn secondary sm" onClick={() => setExercises((xs) => [...xs, { name: '', sets: [{ reps: null, kg: null }] }])}>
              <Plus size={16} /> Exercise
            </button>
          </div>
          <Field label="Notes">
            <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" maxLength={500} />
          </Field>
          <button className="btn block" disabled={!dateOk}>
            Save changes
          </button>
        </form>
      )}
    </Sheet>
  );
}

function TargetsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useSettings();
  const [w, setW] = useState(String(s.gym.weeklyTarget));
  const [m, setM] = useState(String(s.gym.monthlyTarget));
  const wv = Math.round(Number(w));
  const mv = Math.round(Number(m));
  return (
    <Sheet open={open} onClose={onClose} title="Gym targets">
      <div className="grid-2">
        <Field label="Per week">
          <input className="input" inputMode="numeric" value={w} onChange={(e) => setW(e.target.value)} />
        </Field>
        <Field label="Per month">
          <input className="input" inputMode="numeric" value={m} onChange={(e) => setM(e.target.value)} />
        </Field>
      </div>
      <p className="tiny faint">Planned rest days are set per weekday in Settings → Routine (the Gym activity's days).</p>
      <button
        className="btn block"
        disabled={!(wv >= 1 && wv <= 7 && mv >= 1 && mv <= 31)}
        onClick={() => {
          updateSettings({ gym: { weeklyTarget: wv, monthlyTarget: mv } });
          toast('Targets saved');
          onClose();
        }}
      >
        Save
      </button>
    </Sheet>
  );
}
