/* Sleep (periwinkle) · Hydration (aqua) · Focus (amber) · Journal (parchment, private) · Calendar (teal).
   Histories use the shared HistoryList (grouping, swipe edit / remove, Undo). The focus timer re-renders once a
   second only while a session runs and the page is visible; nothing else ticks. The journal's content never
   leaves its own screen (the calendar only says that an entry exists). */
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Moon, Droplet, Timer, Play, Pause, Square, NotebookPen, Search, CalendarDays, Plus, Trash2, Lock, ChevronLeft, ChevronRight, Frown, Annoyed, Meh, Smile, Laugh, Scale, BookOpen, Wallet, ShieldCheck, Mic, ListTodo, Dumbbell, Palmtree, Leaf, Coffee } from 'lucide-react';
import { useTable, store, useStoreReady } from '../../data/store';
import { useSettings, logSleep, updateSettings, tz, remove, restore } from '../../data/actions';
import { useToday, useRoutineData, useSummaries } from '../../domain/hooks';
import { sleepDuration, avgSleep, waterOn, gymDays, kindIds, netMinor } from '../../domain/metrics';
import { dayActivities, type DaySummary } from '../../domain/routine';
import { Card, Section, SubHeader, Field, Seg, Empty, Skeleton } from '../../ui/kit';
import { LuxRing } from '../../ui/ring';
import { GlassIcon } from '../../ui/glass';
import { HoldButton } from '../../ui/controls';
import { Bars, Heatmap } from '../../ui/charts';
import { HistoryList, FilterChips, useAwaitingFirstSync } from '../../ui/history';
import { MODULE, activityColor } from '../../ui/tokens';
import { Sheet, toast } from '../../ui/overlays';
import { WaterForm, JournalForm } from '../forms';
import { back, go } from '../../ui/router';
import { addDays, rangeDays, weekdayLetter, dow, fmtShortDate, fmtLongDate, fmtRelativeDay, instantToHM, zonedToInstant, startOfMonth, endOfMonth, addMonths, fmtMonth, startOfWeek, fmtTimeHM } from '../../lib/date';
import { uid, fmtDuration, round, cls, formatINR, haptic } from '../../lib/util';
import type { JournalEntry, CalendarEvent, SleepLog, FocusSession, WaterLog, Envelope } from '../../data/tables';
import '../../styles/screens-life.css';

const accentStyle = (k: keyof typeof MODULE) => ({ '--accent': MODULE[k].c, '--accent-2': MODULE[k].c2 }) as CSSProperties;
/* Stable HistoryList accessors. */
const keyOfRow = (x: { id: string }) => x.id;
const dateOfRow = (x: { local_date: string }) => x.local_date;

/* ─── Sleep ─── */
export function SleepScreen() {
  const today = useToday();
  const s = useSettings();
  const ready = useStoreReady();
  const awaiting = useAwaitingFirstSync();
  const logs = useTable('sleep_logs');
  const [open, setOpen] = useState<string | null>(null);
  const byDate = useMemo(() => new Map(logs.map((l) => [l.local_date, l])), [logs]);
  const last = useMemo(() => logs.filter((l) => l.local_date <= today).sort((a, b) => (a.local_date < b.local_date ? 1 : -1))[0], [logs, today]);
  const lastDur = last ? sleepDuration(last) : null;
  const target = s.sleep.targetHours * 60;
  const days = useMemo(() => rangeDays(addDays(today, -13), today), [today]);
  const series = days.map((d) => {
    const l = byDate.get(d);
    return l ? (sleepDuration(l) ?? 0) / 60 : 0;
  });
  const avg7 = useMemo(() => avgSleep(logs, addDays(today, -6), today), [logs, today]);
  const avg30 = useMemo(() => avgSleep(logs, addDays(today, -29), today), [logs, today]);
  const avgBed = useMemo(() => {
    const zone = tz();
    const bedtimes = logs
      .filter((l) => l.bedtime && l.local_date >= addDays(today, -29))
      .map((l) => {
        const [h, m] = instantToHM(l.bedtime!, zone).split(':').map(Number);
        return (h < 12 ? h + 24 : h) * 60 + m;
      });
    return bedtimes.length ? Math.round(bedtimes.reduce((a, b) => a + b, 0) / bedtimes.length) % 1440 : null;
  }, [logs, today]);
  const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const met = lastDur !== null && lastDur >= target;
  return (
    <div className="screen sub lf-screen" style={accentStyle('sleep')}>
      <SubHeader
        title="Sleep"
        onBack={() => back()}
        right={
          <button className="icon-btn accent" onClick={() => setOpen(today)} aria-label="Log sleep">
            <Plus size={20} />
          </button>
        }
      />
      {!ready ? (
        <Skeleton h={150} r={26} />
      ) : (
        <Card lg accent="sleep" className="lf-hero">
          <div className="lf-hero-main">
            <LuxRing value={lastDur === null ? null : lastDur / target} tone={met ? 'gold' : 'sleep'} size={116} stroke={10} label={lastDur === null ? 'No sleep logged' : `${fmtDuration(lastDur)} last night, target ${s.sleep.targetHours} hours`}>
              <Moon size={15} className="lf-accent-ico" aria-hidden />
              <span className="lf-ring-num num">{lastDur === null ? '—' : fmtDuration(lastDur)}</span>
              <span className="tiny faint">{last ? fmtRelativeDay(last.local_date, today).toLowerCase() : 'last night'}</span>
            </LuxRing>
            <div className="lf-hero-stats">
              <HeroStat label="7-day avg" value={avg7 === null ? '—' : fmtDuration(Math.round(avg7))} />
              <HeroStat label="30-day avg" value={avg30 === null ? '—' : fmtDuration(Math.round(avg30))} />
              <HeroStat label="Avg bedtime" value={avgBed === null ? '—' : fmtTimeHM(hm(avgBed))} />
            </div>
          </div>
          {!last || last.local_date !== today ? (
            <button className="btn block mt-16 lf-accent-btn" onClick={() => setOpen(today)}>
              Log last night
            </button>
          ) : null}
        </Card>
      )}
      <Section title="Last 14 nights">
        <Card>
          <Bars values={series} labels={days.map((d) => weekdayLetter(dow(d)))} color={MODULE.sleep.c} target={s.sleep.targetHours} format={(v) => `${round(v, 1)}h`} />
        </Card>
      </Section>
      <Section title="Targets">
        <Card>
          <div className="grid-2">
            <Field label="Sleep target (hours)">
              <input
                className="input"
                type="number"
                min={4}
                max={12}
                step={0.5}
                value={s.sleep.targetHours}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v >= 4 && v <= 12) updateSettings({ sleep: { ...s.sleep, targetHours: v } });
                }}
              />
            </Field>
            <Field label="In bed by">
              <input className="input" type="time" value={s.sleep.bedtimeBy} onChange={(e) => e.target.value && updateSettings({ sleep: { ...s.sleep, bedtimeBy: e.target.value } })} />
            </Field>
          </div>
          <p className="tiny faint lf-flush">A night at or above target completes that morning's sleep activity; a bedtime by “in bed by” completes the bedtime activity.</p>
        </Card>
      </Section>
      <Section title="History">
        <HistoryList
          items={logs}
          keyOf={keyOfRow}
          dateOf={dateOfRow}
          today={today}
          group="month"
          pageSize={31}
          loading={awaiting}
          renderRow={(l: SleepLog) => <SleepRow l={l} today={today} target={target} />}
          labelOf={(l: SleepLog) => `sleep, ${fmtShortDate(l.local_date)}`}
          onEdit={(l: SleepLog) => setOpen(l.local_date)}
          onRemove={(l: SleepLog) => remove('sleep_logs', l.id)}
          onRestore={(l: SleepLog) => {
            restore('sleep_logs', l.id);
          }}
          removeLabel="Sleep log"
          empty={<Empty icon={<Moon />} title="No sleep logged" body="ZeroLife does not read Apple Health." action={<button className="btn lf-accent-btn" onClick={() => setOpen(today)}>Log sleep</button>} />}
        />
      </Section>
      <SleepSheet date={open} onClose={() => setOpen(null)} />
    </div>
  );
}
function SleepRow({ l, today, target }: { l: SleepLog; today: string; target: number }) {
  const zone = tz();
  const d = sleepDuration(l);
  const ok = d !== null && d >= target;
  return (
    <span className="lf-log">
      <GlassIcon icon={Moon} color={ok ? MODULE.sleep.c : MODULE.neutral.c} size={34} />
      <span className="grow lf-log-body">
        <span className="lf-log-title">{fmtRelativeDay(l.local_date, today)}</span>
        <span className="lf-log-sub">
          {l.bedtime ? fmtTimeHM(instantToHM(l.bedtime, zone)) : '—'} → {l.wake_time ? fmtTimeHM(instantToHM(l.wake_time, zone)) : '—'}
          {l.quality ? ` · quality ${l.quality}/5` : ''}
        </span>
      </span>
      <span className={cls('num lf-log-min', ok && 'lf-accent-text')}>{d === null ? '—' : fmtDuration(d)}</span>
    </span>
  );
}
const HeroStat = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className="lf-hero-stat">
    <span className="tiny muted">{label}</span>
    <span className="num lf-hero-val">{value}</span>
  </div>
);
function SleepSheet({ date, onClose }: { date: string | null; onClose: () => void }) {
  const existing = useTable('sleep_logs').find((l) => l.local_date === date);
  const [wakeDate, setWakeDate] = useState('');
  const [bed, setBed] = useState('23:00');
  const [wake, setWake] = useState('07:00');
  const [quality, setQuality] = useState<string>('');
  const [note, setNote] = useState('');
  const [k, setK] = useState<string | null>(null);
  if (date && k !== date) {
    setK(date);
    setWakeDate(date);
    setBed(existing?.bedtime ? instantToHM(existing.bedtime, tz()) : '23:00');
    setWake(existing?.wake_time ? instantToHM(existing.wake_time, tz()) : '07:00');
    setQuality(existing?.quality ? String(existing.quality) : '');
    setNote(existing?.note ?? '');
  }
  const bedDate = bed >= '12:00' ? addDays(wakeDate || '2000-01-02', -1) : wakeDate;
  const bedISO = wakeDate ? zonedToInstant(bedDate, bed, tz()) : null;
  const wakeISO = wakeDate ? zonedToInstant(wakeDate, wake, tz()) : null;
  const mins = bedISO && wakeISO ? (Date.parse(wakeISO) - Date.parse(bedISO)) / 60000 : 0;
  const valid = mins > 0 && mins < 1440;
  const close = () => {
    setK(null);
    onClose();
  };
  return (
    <Sheet open={Boolean(date)} onClose={close} title={existing ? 'Edit sleep' : 'Log sleep'}>
      <Field label="Woke up on">
        <input className="input" type="date" value={wakeDate} onChange={(e) => setWakeDate(e.target.value)} />
      </Field>
      <div className="grid-2">
        <Field label="Went to bed">
          <input className="input" type="time" value={bed} onChange={(e) => setBed(e.target.value)} />
        </Field>
        <Field label="Woke up">
          <input className="input" type="time" value={wake} onChange={(e) => setWake(e.target.value)} />
        </Field>
      </div>
      <p className={cls('tiny lf-flush lf-sleep-calc', valid ? 'muted' : 'lf-err-text')} role={valid ? undefined : 'alert'}>
        {valid ? `${fmtDuration(Math.round(mins))} of sleep · bed on ${fmtShortDate(bedDate)}` : 'Check the times: sleep must be under 24 hours.'}
      </p>
      <Field label="Quality">
        <Seg value={quality as '' | '1' | '2' | '3' | '4' | '5'} onChange={setQuality} ariaLabel="Sleep quality" options={[{ id: '', label: '–' }, { id: '1', label: '1' }, { id: '2', label: '2' }, { id: '3', label: '3' }, { id: '4', label: '4' }, { id: '5', label: '5' }]} />
      </Field>
      <Field label="Note">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      </Field>
      <button
        className="btn block lf-accent-btn"
        disabled={!valid}
        onClick={() => {
          try {
            logSleep(wakeDate, bedISO, wakeISO, quality ? Number(quality) : null, note.trim() || null);
          } catch (e) {
            toast(e instanceof Error ? e.message : 'Could not save', { kind: 'err' });
            return;
          }
          toast('Sleep saved');
          close();
        }}
      >
        Save
      </button>
      {existing && (
        <div className="mt-8">
          <HoldButton
            block
            ariaLabel="Delete sleep log"
            onConfirm={() => {
              const id = existing.id;
              remove('sleep_logs', id);
              toast('Sleep log removed', { action: { label: 'Undo', run: () => void restore('sleep_logs', id) } });
              close();
            }}
          >
            <Trash2 size={16} aria-hidden /> Hold to delete
          </HoldButton>
        </div>
      )}
    </Sheet>
  );
}

/* ─── Water ─── */
export function WaterScreen() {
  const today = useToday();
  const s = useSettings();
  const logs = useTable('water_logs');
  const days = useMemo(() => rangeDays(addDays(today, -13), today), [today]);
  const series = useMemo(() => days.map((d) => waterOn(logs, d) / 1000), [days, logs]);
  const hit = useMemo(() => days.filter((d) => waterOn(logs, d) >= s.water.dailyMl).length, [days, logs, s.water.dailyMl]);
  const recent = useMemo(() => logs.filter((l) => l.local_date >= addDays(today, -13) && l.local_date <= today).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)), [logs, today]);
  return (
    <div className="screen sub lf-screen" style={accentStyle('water')}>
      <SubHeader title="Hydration" onBack={() => back()} />
      <Card lg accent="water" className="lf-hero">
        <WaterForm />
      </Card>
      <Section title="Last 14 days" action={<span className="tiny muted num">{hit}/14 on target</span>}>
        <Card>
          <Bars values={series} labels={days.map((d) => weekdayLetter(dow(d)))} color={MODULE.water.c} target={s.water.dailyMl / 1000} format={(v) => `${round(v, 1)} L`} />
        </Card>
      </Section>
      <Section title="Daily target">
        <Seg value={String(s.water.dailyMl) as '2000'} onChange={(v) => updateSettings({ water: { dailyMl: Number(v) } })} ariaLabel="Daily water target" options={['2000', '2500', '3000', '3500', '4000'].map((v) => ({ id: v as '2000', label: `${Number(v) / 1000} L` }))} />
      </Section>
      <Section title="Entries">
        <HistoryList
          items={recent}
          keyOf={keyOfRow}
          dateOf={dateOfRow}
          today={today}
          group="day"
          pageSize={20}
          renderRow={(l: WaterLog) => (
            <span className="lf-log">
              <GlassIcon icon={Droplet} color="water" size={34} />
              <span className="grow lf-log-body">
                <span className="lf-log-title num">{l.ml} ml</span>
                <span className="lf-log-sub">{fmtTimeHM(instantToHM(l.created_at, tz()))}</span>
              </span>
            </span>
          )}
          labelOf={(l: WaterLog) => `${l.ml} millilitres at ${fmtTimeHM(instantToHM(l.created_at, tz()))}`}
          groupMeta={(xs: WaterLog[]) => <span className="num">{round(xs.reduce((a, x) => a + x.ml, 0) / 1000, 2)} L</span>}
          onRemove={(l: WaterLog) => remove('water_logs', l.id)}
          onRestore={(l: WaterLog) => {
            restore('water_logs', l.id);
          }}
          removeLabel="Entry"
          empty={<div className="card flat small muted">No entries in the last two weeks.</div>}
        />
      </Section>
    </div>
  );
}

/* ─── Focus (timestamp-based; survives reloads and backgrounding) ─── */
interface Running {
  id: string;
  startedAt: number;
  planned: number; // minutes
  kind: 'pomodoro' | 'custom' | 'break';
  label: string | null;
  pausedAt: number | null;
  pausedMs: number;
}
const FOCUS_KEY = 'zerolife.focusTimer';
const readRunning = (): Running | null => {
  try {
    return JSON.parse(localStorage.getItem(FOCUS_KEY) || 'null');
  } catch {
    return null;
  }
};
/** Static dial: 60 ticks + a gradient arc. No tween (it updates once a second while running). */
function FocusDial({ p, from, to, size = 196, label, children }: { p: number; from: string; to: string; size?: number; label: string; children: ReactNode }) {
  const stroke = 11;
  const r = size / 2 - 16;
  const c = 2 * Math.PI * r;
  const cx = size / 2;
  const v = Math.max(0, Math.min(1, p));
  const ticks = useMemo(() => {
    let d = '';
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * 2 * Math.PI - Math.PI / 2;
      const r0 = size / 2 - (i % 5 === 0 ? 7 : 4.5);
      const r1 = size / 2 - 1;
      d += `M${(cx + r0 * Math.cos(a)).toFixed(2)} ${(cx + r0 * Math.sin(a)).toFixed(2)}L${(cx + r1 * Math.cos(a)).toFixed(2)} ${(cx + r1 * Math.sin(a)).toFixed(2)}`;
    }
    return d;
  }, [size, cx]);
  const a = v * 2 * Math.PI - Math.PI / 2;
  return (
    <div className="ring-wrap lf-dial" style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden focusable="false">
        <defs>
          <linearGradient id="lf-dial-g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={from} />
            <stop offset="1" stopColor={to} />
          </linearGradient>
        </defs>
        <path d={ticks} stroke="rgba(255,255,255,0.14)" strokeWidth={1} strokeLinecap="round" />
        <circle cx={cx} cy={cx} r={r} fill="none" stroke="rgba(255,255,255,0.055)" strokeWidth={stroke} />
        {v > 0 && <circle cx={cx} cy={cx} r={r} fill="none" stroke="url(#lf-dial-g)" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(v * c).toFixed(2)} ${c.toFixed(2)}`} transform={`rotate(-90 ${cx} ${cx})`} />}
        {v > 0 && <circle cx={cx + r * Math.cos(a)} cy={cx + r * Math.sin(a)} r={2.4} fill="#fff" fillOpacity={0.95} />}
      </svg>
      <div className="ring-center">{children}</div>
    </div>
  );
}
export function FocusScreen() {
  const today = useToday();
  const sessions = useTable('focus_sessions');
  const awaiting = useAwaitingFirstSync();
  const [run, setRun] = useState<Running | null>(readRunning);
  const [planned, setPlanned] = useState('25');
  const [label, setLabel] = useState('');
  const [editing, setEditing] = useState<FocusSession | null>(null);
  const [, tick] = useState(0);
  const persist = (r: Running | null) => {
    setRun(r);
    if (r) localStorage.setItem(FOCUS_KEY, JSON.stringify(r));
    else localStorage.removeItem(FOCUS_KEY);
  };
  // Update the display once per second only while running & visible (no rAF loop); stops when hidden or paused.
  useEffect(() => {
    if (!run || run.pausedAt) return;
    let id: number | undefined;
    const start = () => {
      if (id === undefined && document.visibilityState === 'visible') id = window.setInterval(() => tick((n) => n + 1), 1000);
    };
    const stop = () => {
      if (id !== undefined) window.clearInterval(id);
      id = undefined;
    };
    const onVis = () => (document.visibilityState === 'visible' ? (tick((n) => n + 1), start()) : stop());
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [run]);
  const elapsedMs = run ? (run.pausedAt ?? Date.now()) - run.startedAt - run.pausedMs : 0;
  const remainMs = run ? Math.max(0, run.planned * 60000 - elapsedMs) : 0;
  const finish = (completed: boolean) => {
    if (!run) return;
    const actual = Math.round(elapsedMs / 60000);
    if (actual >= 1 || completed) {
      store.put('focus_sessions', { id: run.id, local_date: today, kind: run.kind, label: run.label, started_at: new Date(run.startedAt).toISOString(), ended_at: new Date().toISOString(), planned_min: run.planned, actual_min: Math.min(actual, run.planned * 3), completed });
    }
    persist(null);
    if (completed) {
      haptic('success');
      toast(run.kind === 'break' ? 'Break over — back to it' : 'Focus session complete ✦');
    } else if (actual >= 1) toast(`${fmtDuration(actual)} saved`);
  };
  useEffect(() => {
    if (run && !run.pausedAt && remainMs === 0) finish(true);
  });
  const start = (kind: Running['kind'], minutes: number) => {
    haptic();
    persist({ id: uid('fo_'), startedAt: Date.now(), planned: minutes, kind, label: label.trim() || null, pausedAt: null, pausedMs: 0 });
  };
  const focusOnly = useMemo(() => sessions.filter((x) => x.kind !== 'break'), [sessions]);
  const todayMin = focusOnly.filter((x) => x.local_date === today).reduce((a, x) => a + (x.actual_min ?? 0), 0);
  const weekStart = startOfWeek(today);
  const weekMin = focusOnly.filter((x) => x.local_date >= weekStart && x.local_date <= today).reduce((a, x) => a + (x.actual_min ?? 0), 0);
  const days = useMemo(() => rangeDays(addDays(today, -13), today), [today]);
  const series = useMemo(() => days.map((d) => focusOnly.filter((x) => x.local_date === d).reduce((a, x) => a + (x.actual_min ?? 0), 0)), [days, focusOnly]);
  const sorted = useMemo(() => [...sessions].sort((a, b) => (a.started_at < b.started_at ? 1 : -1)), [sessions]);
  const mm = Math.floor(remainMs / 60000);
  const ss = Math.floor((remainMs % 60000) / 1000);
  const isBreak = run?.kind === 'break';
  const tone = isBreak ? MODULE.fitness : MODULE.focus;
  const p = run ? elapsedMs / (run.planned * 60000) : 0;
  const clock = run ? `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${planned}:00`;
  return (
    <div className="screen sub lf-screen" style={accentStyle('focus')}>
      <SubHeader title="Focus" onBack={() => back()} />
      <Card lg accent={isBreak ? 'fitness' : 'focus'} className="lf-hero lf-focus">
        <div className="lf-center">
          <FocusDial p={p} from={tone.deep} to={tone.c2} label={run ? `${clock} remaining${run.pausedAt ? ', paused' : ''}` : `Ready, ${planned} minutes`}>
            {isBreak ? <Coffee size={18} className="lf-accent-ico" aria-hidden /> : <Timer size={18} className="lf-accent-ico" aria-hidden />}
            <span className="lf-clock num" aria-hidden>
              {clock}
            </span>
            <span className="tiny muted">{run ? (run.pausedAt ? 'paused' : isBreak ? 'break' : (run.label ?? 'focus')) : 'ready'}</span>
          </FocusDial>
        </div>
        {!run ? (
          <>
            <div className="mt-16">
              <Seg value={planned as '25'} onChange={setPlanned} ariaLabel="Session length" options={['15', '25', '45', '60', '90'].map((v) => ({ id: v as '25', label: `${v}m` }))} />
            </div>
            <input className="input mt-8" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="What are you focusing on? (optional)" maxLength={80} aria-label="Focus label" />
            <div className="row mt-16">
              <button className="btn grow lf-accent-btn" onClick={() => start(planned === '25' ? 'pomodoro' : 'custom', Number(planned))}>
                <Play size={16} aria-hidden /> Start focus
              </button>
              <button className="btn secondary" onClick={() => start('break', 5)}>
                5m break
              </button>
            </div>
          </>
        ) : (
          <div className="row mt-16">
            {run.pausedAt ? (
              <button className="btn grow lf-accent-btn" onClick={() => persist({ ...run, pausedMs: run.pausedMs + (Date.now() - run.pausedAt!), pausedAt: null })}>
                <Play size={16} aria-hidden /> Resume
              </button>
            ) : (
              <button className="btn secondary grow" onClick={() => persist({ ...run, pausedAt: Date.now() })}>
                <Pause size={16} aria-hidden /> Pause
              </button>
            )}
            <button className="btn danger" onClick={() => finish(false)}>
              <Square size={15} aria-hidden /> Stop
            </button>
          </div>
        )}
        <p className="tiny faint lf-flush lf-center-text mt-8">Keeps time from timestamps if you leave the app; iOS may not alert you when it ends.</p>
      </Card>
      <div className="grid-2 mt-16">
        <div className="stat-tile" style={accentStyle('focus')}>
          <div className="stat-value num">{fmtDuration(todayMin)}</div>
          <div className="stat-label">Today</div>
        </div>
        <div className="stat-tile" style={accentStyle('focus')}>
          <div className="stat-value num">{fmtDuration(weekMin)}</div>
          <div className="stat-label">This week</div>
        </div>
      </div>
      <Section title="Last 14 days">
        <Card>
          <Bars values={series} labels={days.map((d) => weekdayLetter(dow(d)))} color={MODULE.focus.c} format={(v) => fmtDuration(v)} />
        </Card>
      </Section>
      <Section title="Sessions">
        <HistoryList
          items={sorted}
          keyOf={keyOfRow}
          dateOf={dateOfRow}
          today={today}
          group="day"
          pageSize={30}
          loading={awaiting}
          renderRow={(x: FocusSession) => (
            <span className="lf-log">
              <GlassIcon icon={x.kind === 'break' ? Coffee : Timer} color={x.kind === 'break' ? MODULE.fitness.c : x.completed ? MODULE.focus.c : MODULE.neutral.c} size={34} />
              <span className="grow lf-log-body">
                <span className="lf-log-title">{x.kind === 'break' ? 'Break' : (x.label ?? 'Focus')}</span>
                <span className="lf-log-sub">
                  {fmtTimeHM(instantToHM(x.started_at, tz()))}
                  {x.completed ? '' : ' · ended early'}
                </span>
              </span>
              <span className="num lf-log-min">{fmtDuration(x.actual_min ?? 0)}</span>
            </span>
          )}
          labelOf={(x: FocusSession) => `${x.kind === 'break' ? 'break' : (x.label ?? 'focus')} at ${fmtTimeHM(instantToHM(x.started_at, tz()))}`}
          groupMeta={(xs: FocusSession[]) => {
            const m = xs.filter((x) => x.kind !== 'break').reduce((a, x) => a + (x.actual_min ?? 0), 0);
            return m ? <span className="num">{fmtDuration(m)}</span> : null;
          }}
          onEdit={(x: FocusSession) => setEditing(x)}
          onRemove={(x: FocusSession) => remove('focus_sessions', x.id)}
          onRestore={(x: FocusSession) => {
            restore('focus_sessions', x.id);
          }}
          removeLabel="Session"
          empty={<Empty icon={<Timer />} title="No sessions yet" />}
        />
      </Section>
      <FocusEditSheet session={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
function FocusEditSheet({ session, onClose }: { session: FocusSession | null; onClose: () => void }) {
  const [label, setLabel] = useState('');
  const [mins, setMins] = useState('');
  const [k, setK] = useState<string | null>(null);
  if (session && k !== session.id) {
    setK(session.id);
    setLabel(session.label ?? '');
    setMins(session.actual_min ? String(session.actual_min) : '');
  }
  const n = mins.trim() === '' ? null : Number(mins);
  const err = n !== null && (!Number.isFinite(n) || n < 0 || n > 600) ? 'Use 0–600 minutes.' : null;
  return (
    <Sheet open={Boolean(session)} onClose={onClose} title="Edit session">
      {session && session.kind !== 'break' && (
        <Field label="Label">
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />
        </Field>
      )}
      <div className="field">
        <label htmlFor="lf-fo-min">Minutes</label>
        <input id="lf-fo-min" className="input" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} aria-invalid={Boolean(err)} aria-describedby={err ? 'lf-fo-err' : undefined} />
        {err && (
          <div id="lf-fo-err" className="field-error">
            {err}
          </div>
        )}
      </div>
      <button
        className="btn block lf-accent-btn"
        disabled={Boolean(err)}
        onClick={() => {
          if (!session) return;
          store.patch('focus_sessions', session.id, { label: session.kind === 'break' ? session.label : label.trim() || null, actual_min: n === null ? null : Math.round(n) });
          toast('Session saved');
          setK(null);
          onClose();
        }}
      >
        Save
      </button>
    </Sheet>
  );
}

/* ─── Journal (private: content stays on this screen; never sent to widgets) ─── */
const MOODS = [
  { Icon: Frown, label: 'Low', color: '#A8A5FF' },
  { Icon: Annoyed, label: 'Meh', color: '#91DFE6' },
  { Icon: Meh, label: 'Okay', color: '#E7D3AE' },
  { Icon: Smile, label: 'Good', color: '#C5EC95' },
  { Icon: Laugh, label: 'Great', color: '#F8CF85' },
];
const JOURNAL_SORT = (a: JournalEntry, b: JournalEntry) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);
export function JournalScreen() {
  const today = useToday();
  const entries = useTable('journal_entries');
  const awaiting = useAwaitingFirstSync();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<JournalEntry | 'new' | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const tags = useMemo(() => {
    const mp = new Map<string, number>();
    for (const e of entries) for (const t of e.tags) mp.set(t, (mp.get(t) ?? 0) + 1);
    return [...mp.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id, count]) => ({ id, label: `#${id}`, count }));
  }, [entries]);
  const tagV = tag && tags.some((t) => t.id === tag) ? tag : null;
  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return entries.filter((e) => (!tagV || e.tags.includes(tagV)) && (!ql || [e.title ?? '', e.body, ...e.gratitude, ...e.achievements, ...e.tags].join(' ').toLowerCase().includes(ql))).sort(JOURNAL_SORT);
  }, [entries, q, tagV]);
  const cells = useMemo(() => {
    const dates = new Set(entries.map((e) => e.local_date));
    return Array.from({ length: 84 }, (_, i) => {
      const d = addDays(startOfWeek(today), i - 77);
      return { date: d, v: d > today ? null : dates.has(d) ? 1 : 0 };
    });
  }, [entries, today]);
  const days30 = useMemo(() => new Set(entries.filter((e) => e.local_date >= addDays(today, -29) && e.local_date <= today).map((e) => e.local_date)).size, [entries, today]);
  const openEntry = open && open !== 'new' ? (entries.find((e) => e.id === open.id) ?? null) : null;
  return (
    <div className="screen sub lf-screen" style={accentStyle('journal')}>
      <SubHeader
        title="Journal"
        onBack={() => back()}
        right={
          <button className="icon-btn accent" onClick={() => setOpen('new')} aria-label="New entry">
            <Plus size={20} />
          </button>
        }
      />
      <div className="lf-private">
        <Lock size={13} aria-hidden /> Private. Stays on this screen; never shown on widgets.
      </div>
      <Card accent="journal">
        <div className="row between lf-journal-head">
          <span className="tiny muted">Last 12 weeks</span>
          <span className="tiny num lf-accent-text">{days30}/30 days written</span>
        </div>
        <div aria-hidden>
          <Heatmap cells={cells} color="231,211,174" />
        </div>
      </Card>
      <div className="input-icon mt-16">
        <Search size={16} aria-hidden />
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search entries" type="search" aria-label="Search entries" />
      </div>
      {tags.length > 0 && (
        <div className="lf-filters mt-8">
          <FilterChips value={tagV} onChange={setTag} options={tags} allLabel="All" ariaLabel="Filter by tag" />
        </div>
      )}
      <div className="mt-16">
        <HistoryList
          items={list}
          keyOf={keyOfRow}
          dateOf={dateOfRow}
          today={today}
          group="month"
          pageSize={20}
          loading={awaiting}
          renderRow={(e: JournalEntry) => <JournalRow e={e} today={today} />}
          labelOf={(e: JournalEntry) => `entry, ${fmtShortDate(e.local_date)}`}
          onEdit={(e: JournalEntry) => setOpen(e)}
          onRemove={(e: JournalEntry) => remove('journal_entries', e.id)}
          onRestore={(e: JournalEntry) => {
            restore('journal_entries', e.id);
          }}
          removeLabel="Entry"
          empty={
            entries.length ? (
              <Empty icon={<Search />} title="No matches" action={<button className="btn secondary" onClick={() => { setQ(''); setTag(null); }}>Clear search</button>} />
            ) : (
              <Empty icon={<NotebookPen />} title="Start writing" body="A few lines a day: mood, gratitude, wins." action={<button className="btn" onClick={() => setOpen('new')}>New entry</button>} />
            )
          }
        />
      </div>
      <Sheet open={Boolean(open)} onClose={() => setOpen(null)} title={open === 'new' ? 'New entry' : 'Journal entry'}>
        {open && <JournalForm key={open === 'new' ? 'new' : open.id} edit={open === 'new' ? undefined : (openEntry ?? undefined)} onDone={() => setOpen(null)} />}
        {openEntry && (
          <div className="mt-8">
            <HoldButton
              block
              ariaLabel="Delete entry"
              onConfirm={() => {
                const id = openEntry.id;
                remove('journal_entries', id);
                setOpen(null);
                toast('Entry removed', { action: { label: 'Undo', run: () => void restore('journal_entries', id) } });
              }}
            >
              <Trash2 size={15} aria-hidden /> Hold to delete
            </HoldButton>
          </div>
        )}
      </Sheet>
    </div>
  );
}
function JournalRow({ e, today }: { e: JournalEntry; today: string }) {
  const mood = e.mood ? MOODS[e.mood - 1] : null;
  return (
    <span className="lf-log lf-journal-row">
      {mood ? <GlassIcon icon={mood.Icon} color={mood.color} size={34} /> : <GlassIcon icon={NotebookPen} color="journal" size={34} />}
      <span className="grow lf-log-body">
        <span className="lf-log-title">{e.title || fmtLongDate(e.local_date)}</span>
        <span className="lf-log-sub">
          {fmtRelativeDay(e.local_date, today)}
          {mood ? ` · ${mood.label}` : ''}
          {e.tags.length ? ` · ${e.tags.map((t) => `#${t}`).join(' ')}` : ''}
        </span>
        {e.body && <span className="lf-excerpt">{e.body}</span>}
      </span>
    </span>
  );
}

/* ─── Calendar: month of mini routine rings + day detail ─── */
type DayState = 'future' | 'untracked' | 'vacation' | 'rest' | 'perfect' | 'partial';
function dayState(d: string, sm: DaySummary | undefined, today: string): DayState {
  if (d > today) return 'future';
  if (!sm || !sm.tracked) return 'untracked';
  if (sm.vacation) return 'vacation';
  if (sm.e === 0) return 'rest';
  return sm.c >= sm.e ? 'perfect' : 'partial';
}
const STATE_TEXT: Record<DayState, string> = { future: 'upcoming', untracked: 'before your routine started', vacation: 'vacation', rest: 'rest day', perfect: 'perfect day', partial: '' };
/** Lightweight static ring for the 30-odd calendar cells (LuxRing is reserved for heroes). */
function MiniRing({ state, ratio, size = 34 }: { state: DayState; ratio: number; size?: number }) {
  const stroke = 3;
  const r = (size - stroke) / 2 - 0.5;
  const c = 2 * Math.PI * r;
  const h = size / 2;
  if (state === 'future' || state === 'untracked') return null;
  return (
    <svg className="lf-mini" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden focusable="false">
      {state === 'rest' || state === 'vacation' ? (
        <circle cx={h} cy={h} r={r} fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth={1.2} strokeDasharray={state === 'vacation' ? '1 3.2' : '2.4 3'} strokeLinecap="round" />
      ) : (
        <>
          <circle cx={h} cy={h} r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={stroke} />
          {ratio > 0 && <circle cx={h} cy={h} r={r} fill="none" stroke={state === 'perfect' ? 'url(#lf-cal-gold)' : 'url(#lf-cal-sig)'} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(Math.min(1, ratio) * c).toFixed(2)} ${c.toFixed(2)}`} transform={`rotate(-90 ${h} ${h})`} />}
        </>
      )}
    </svg>
  );
}
export function CalendarScreen() {
  const today = useToday();
  const s = useSettings();
  const ready = useStoreReady();
  const [month, setMonth] = useState(startOfMonth(today));
  const [sel, setSel] = useState<string | null>(null);
  const [add, setAdd] = useState<string | null>(null);
  const events = useTable('events');
  const first = startOfMonth(month);
  const last = endOfMonth(month);
  const sums = useSummaries(first, last);
  const byDate = useMemo(() => new Map(sums.map((x) => [x.date, x])), [sums]);
  const evDates = useMemo(() => {
    const mp = new Map<string, number>();
    for (const e of events) if (e.local_date >= first && e.local_date <= last) mp.set(e.local_date, (mp.get(e.local_date) ?? 0) + 1);
    return mp;
  }, [events, first, last]);
  const lead = (dow(first) + 6) % 7;
  const cells: (string | null)[] = [...Array(lead).fill(null), ...rangeDays(first, last)];
  const stats = useMemo(() => {
    let perfect = 0;
    let off = 0;
    let e = 0;
    let c = 0;
    for (const x of sums) {
      const st = dayState(x.date, x, today);
      if (st === 'perfect') perfect++;
      if (st === 'rest' || st === 'vacation') off++;
      if ((st === 'perfect' || st === 'partial') && x.date < today) {
        e += x.e;
        c += x.c;
      }
    }
    return { perfect, off, rate: e ? c / e : null };
  }, [sums, today]);
  const isThisMonth = first === startOfMonth(today);
  return (
    <div className="screen sub lf-screen" style={accentStyle('calendar')}>
      <SubHeader
        title="Calendar"
        onBack={() => back()}
        right={
          <button className="icon-btn accent" onClick={() => setAdd(sel ?? today)} aria-label="Add event">
            <Plus size={20} />
          </button>
        }
      />
      <svg width="0" height="0" className="lf-defs" aria-hidden focusable="false">
        <defs>
          <linearGradient id="lf-cal-gold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#B8893E" />
            <stop offset="0.5" stopColor="#E3C58A" />
            <stop offset="1" stopColor="#FFE4AC" />
          </linearGradient>
          <linearGradient id="lf-cal-sig" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#8864F9" />
            <stop offset="1" stopColor="#CBADFF" />
          </linearGradient>
        </defs>
      </svg>
      <Card lg className="lf-cal-card">
        <div className="lf-cal-nav">
          <button className="icon-btn sm" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month">
            <ChevronLeft size={18} />
          </button>
          <div className="lf-cal-title">
            <span className="lf-strong" aria-live="polite">
              {fmtMonth(month)}
            </span>
            {!isThisMonth && (
              <button className="link-btn lf-cal-today" onClick={() => setMonth(startOfMonth(today))}>
                Today
              </button>
            )}
          </div>
          <button className="icon-btn sm" onClick={() => setMonth(addMonths(month, 1))} aria-label="Next month">
            <ChevronRight size={18} />
          </button>
        </div>
        <div className="lf-cal-grid" role="grid" aria-label={`${fmtMonth(month)} routine calendar`}>
          {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((l, i) => (
            <div key={i} className="lf-cal-head" aria-hidden>
              {l}
            </div>
          ))}
          {!ready
            ? Array.from({ length: 35 }, (_, i) => <div key={`s${i}`} className="lf-cal-skel skel" />)
            : cells.map((d, i) => {
                if (!d) return <div key={`b${i}`} aria-hidden />;
                const sm = byDate.get(d);
                const st = dayState(d, sm, today);
                const ratio = sm && sm.e ? sm.c / sm.e : 0;
                const nEv = evDates.get(d) ?? 0;
                const desc = st === 'partial' ? `${sm!.c} of ${sm!.e} done` : STATE_TEXT[st];
                return (
                  <button
                    key={d}
                    type="button"
                    className={cls('lf-cal-day', `is-${st}`, d === today && 'is-today')}
                    onClick={() => setSel(d)}
                    aria-label={`${fmtLongDate(d)}${desc ? `, ${desc}` : ''}${nEv ? `, ${nEv} event${nEv > 1 ? 's' : ''}` : ''}`}
                  >
                    <MiniRing state={st} ratio={st === 'perfect' ? 1 : ratio} />
                    <span className="lf-cal-num num">{Number(d.slice(8))}</span>
                    {nEv > 0 && <i className="lf-cal-ev" aria-hidden />}
                  </button>
                );
              })}
        </div>
        <div className="lf-cal-legend" aria-hidden>
          <span>
            <i className="lg-perfect" /> Perfect
          </span>
          <span>
            <i className="lg-partial" /> Partial
          </span>
          <span>
            <i className="lg-rest" /> Rest / vacation
          </span>
          <span>
            <i className="lg-ev" /> Event
          </span>
        </div>
      </Card>
      <div className="lf-cal-stats">
        <div className="stat-tile" style={accentStyle('gold')}>
          <div className="stat-value num lf-gold">{stats.perfect}</div>
          <div className="stat-label">Perfect days</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value num">{stats.rate === null ? '—' : `${Math.round(stats.rate * 100)}%`}</div>
          <div className="stat-label">Completion</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value num">{stats.off}</div>
          <div className="stat-label">Rest · vacation</div>
        </div>
      </div>
      <p className="tiny faint lf-note">Rest and vacation days are paused, never missed. Days before your routine existed stay blank.</p>
      <DaySheet date={sel} today={today} onClose={() => setSel(null)} onAdd={(d) => setAdd(d)} showSpend={!s.privacy.maskInApp} />
      <EventSheet open={Boolean(add)} date={add ?? today} onClose={() => setAdd(null)} />
    </div>
  );
}

function DaySheet({ date, today, onClose, onAdd, showSpend }: { date: string | null; today: string; onClose: () => void; onAdd: (d: string) => void; showSpend: boolean }) {
  const { versions, sorted, vacations, idx, entries } = useRoutineData();
  const events = useTable('events');
  const workouts = useTable('workouts');
  const weights = useTable('weight_logs');
  const reading = useTable('reading_sessions');
  const expenses = useTable('expenses');
  const learning = useTable('learning_logs');
  const growth = useTable('growth_logs');
  const tasks = useTable('tasks');
  const journal = useTable('journal_entries');
  const gymIds = useMemo(() => kindIds(versions, 'gym'), [versions]);
  const gym = useMemo(() => gymDays(entries, workouts, gymIds), [entries, workouts, gymIds]);
  const d = date ?? today;
  const acts = useMemo(() => (date ? dayActivities(date, sorted, vacations, idx) : []), [date, sorted, vacations, idx]);
  const sums = useSummaries(d, d);
  const st = dayState(d, sums[0], today);
  const ev = events.filter((x) => x.local_date === d).sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? ''));
  const items: { icon: ReactNode; text: string; to: string }[] = [];
  if (gym.has(d)) {
    const w = workouts.find((x) => x.local_date === d);
    items.push({ icon: <GlassIcon icon={Dumbbell} color="fitness" size={32} />, text: `Gym${w ? ` · ${w.type}` : ''}`, to: '/m/gym' });
  }
  const wl = weights.find((x) => x.local_date === d);
  if (wl) items.push({ icon: <GlassIcon icon={Scale} color="weight" size={32} />, text: showSpend ? `${wl.weight_kg.toFixed(1)} kg` : 'Weigh-in recorded', to: '/m/weight' });
  const pages = reading.filter((x) => x.local_date === d).reduce((a, x) => a + x.pages, 0);
  if (pages) items.push({ icon: <GlassIcon icon={BookOpen} color="reading" size={32} />, text: `${pages} pages read`, to: '/m/reading' });
  const dayExp = expenses.filter((x) => x.local_date === d);
  if (dayExp.length) {
    const net = dayExp.reduce((a, x) => a + netMinor(x), 0);
    items.push({ icon: <GlassIcon icon={Wallet} color="expense" size={32} />, text: showSpend ? `${formatINR(net)} spent (net)` : 'Spending recorded', to: '/m/expenses' });
  }
  const lm = learning.filter((x) => x.local_date === d).reduce((a, x) => a + (x.duration_min ?? 0), 0);
  if (lm) items.push({ icon: <GlassIcon icon={ShieldCheck} color="cyber" size={32} />, text: `${fmtDuration(lm)} cybersecurity`, to: '/m/cyber' });
  const gm = growth.filter((x) => x.local_date === d);
  if (gm.length) items.push({ icon: <GlassIcon icon={Mic} color="growth" size={32} />, text: `${gm.length} self-growth practice${gm.length > 1 ? 's' : ''}`, to: '/m/growth' });
  const td = tasks.filter((x) => x.due_date === d && !x.completed_at);
  if (td.length) items.push({ icon: <GlassIcon icon={ListTodo} color="tasks" size={32} />, text: `${td.length} task${td.length > 1 ? 's' : ''} due`, to: '/m/tasks' });
  if (journal.some((x) => x.local_date === d)) items.push({ icon: <GlassIcon icon={NotebookPen} color="journal" size={32} />, text: 'Journal entry', to: '/m/journal' }); // existence only, never content
  const done = acts.filter((a) => a.status === 'completed').length;
  const elig = acts.filter((a) => a.status !== 'not_applicable').length;
  return (
    <Sheet open={Boolean(date)} onClose={onClose} title={date ? fmtLongDate(date) : ''} glass>
      {date && (
        <div className="lf-day-sheet">
          <div className={cls('lf-day-state', `is-${st}`)}>
            {st === 'perfect' && 'Perfect day'}
            {st === 'partial' && (
              <>
                <span className="num">
                  {done}/{elig}
                </span>{' '}
                done
              </>
            )}
            {st === 'rest' && (
              <>
                <Leaf size={14} aria-hidden /> Rest day
              </>
            )}
            {st === 'vacation' && (
              <>
                <Palmtree size={14} aria-hidden /> Vacation · paused, not missed
              </>
            )}
            {st === 'untracked' && 'Before your routine started'}
            {st === 'future' && `${fmtRelativeDay(date, today)} · upcoming`}
          </div>

          {acts.length > 0 && (
            <>
              <h3 className="h-section lf-sub-h">{st === 'future' ? 'Scheduled' : 'Routine'}</h3>
              <ul className="lf-acts">
                {acts.map((a) => {
                  const label = st === 'future' ? 'Upcoming' : a.status === 'completed' ? 'Done' : a.status === 'skipped' ? 'Skipped' : a.status === 'not_applicable' ? (a.entry?.reason === 'sick' ? 'Sick' : 'Rest') : date === today ? 'To do' : 'Not done';
                  return (
                    <li key={a.id} className={cls('lf-act', `is-${st === 'future' ? 'future' : a.status}`)} style={{ '--ac': activityColor(a.kind) } as CSSProperties}>
                      <GlassIcon name={a.icon} color={activityColor(a.kind)} size={32} variant={a.status === 'completed' ? 'solid' : 'soft'} />
                      <span className="grow lf-ellipsis">{a.short}</span>
                      <span className="lf-act-st">{label}</span>
                    </li>
                  );
                })}
              </ul>
              {date <= today && (
                <button className="btn secondary block sm mt-8" onClick={() => go(`/routine/${date}`)}>
                  Open in Routine
                </button>
              )}
            </>
          )}

          <h3 className="h-section lf-sub-h">
            <span>Events</span>
            <button className="link-btn" onClick={() => onAdd(date)}>
              + Add
            </button>
          </h3>
          {ev.length === 0 ? (
            <div className="tiny faint lf-flush">No events.</div>
          ) : (
            <div className="list">
              {ev.map((x) => (
                <div key={x.id} className="list-item">
                  <span className="lf-ev-bar" style={{ background: x.color ?? 'var(--calendar)' }} aria-hidden />
                  <div className="grow lf-min0">
                    <div className="title lf-ellipsis">{x.title}</div>
                    <div className="sub">
                      {x.start_time ? `${fmtTimeHM(x.start_time)}${x.end_time ? ` – ${fmtTimeHM(x.end_time)}` : ''}` : 'All day'}
                      {x.notes ? ` · ${x.notes}` : ''}
                    </div>
                  </div>
                  <button
                    className="icon-btn sm"
                    onClick={() => {
                      const id = x.id;
                      remove('events', id);
                      toast('Event removed', { action: { label: 'Undo', run: () => void restore('events', id) } });
                    }}
                    aria-label={`Delete ${x.title}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {items.length > 0 && (
            <>
              <h3 className="h-section lf-sub-h">Recorded</h3>
              <div className="list">
                {items.map((it) => (
                  <button key={it.to + it.text} className="list-item" onClick={() => go(it.to)}>
                    {it.icon}
                    <span className="grow title lf-item-text">{it.text}</span>
                    <ChevronRight size={16} className="faint" aria-hidden />
                  </button>
                ))}
              </div>
            </>
          )}
          {st !== 'future' && items.length === 0 && acts.length === 0 && ev.length === 0 && <div className="tiny faint lf-flush">Nothing recorded.</div>}
        </div>
      )}
    </Sheet>
  );
}
const EVENT_COLORS: { hex: string; name: string }[] = [
  { hex: MODULE.calendar.c, name: 'Teal' },
  { hex: MODULE.gold.c, name: 'Gold' },
  { hex: MODULE.habits.c, name: 'Violet' },
  { hex: MODULE.tasks.c, name: 'Pink' },
  { hex: MODULE.fitness.c, name: 'Mint' },
  { hex: MODULE.expense.c, name: 'Coral' },
];
function EventSheet({ open, date, onClose }: { open: boolean; date: string; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [d, setD] = useState(date);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [notes, setNotes] = useState('');
  const [color, setColor] = useState<string>(EVENT_COLORS[0].hex);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTitle('');
      setD(date);
      setStart('');
      setEnd('');
      setNotes('');
      setColor(EVENT_COLORS[0].hex);
    }
  }
  const timeErr = start && end && end < start ? 'End is before start.' : null;
  return (
    <Sheet open={open} onClose={onClose} title="New event">
      <Field label="Title">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} />
      </Field>
      <Field label="Date">
        <input className="input" type="date" value={d} onChange={(e) => setD(e.target.value)} />
      </Field>
      <div className="grid-2">
        <Field label="Start (optional)">
          <input className="input" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <div className="field">
          <label htmlFor="lf-ev-end">End</label>
          <input id="lf-ev-end" className="input" type="time" value={end} onChange={(e) => setEnd(e.target.value)} aria-invalid={Boolean(timeErr)} aria-describedby={timeErr ? 'lf-ev-err' : undefined} />
          {timeErr && (
            <div id="lf-ev-err" className="field-error">
              {timeErr}
            </div>
          )}
        </div>
      </div>
      <div className="field">
        <label id="lf-ev-col">Colour</label>
        <div className="lf-swatches" role="radiogroup" aria-labelledby="lf-ev-col">
          {EVENT_COLORS.map((c) => (
            <button key={c.hex} type="button" role="radio" aria-checked={color === c.hex} aria-label={c.name} className={cls('lf-swatch', color === c.hex && 'on')} style={{ '--sw': c.hex } as CSSProperties} onClick={() => setColor(c.hex)}>
              <span aria-hidden />
            </button>
          ))}
        </div>
      </div>
      <Field label="Notes">
        <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
      </Field>
      <button
        className="btn block lf-accent-btn"
        disabled={!title.trim() || !d || Boolean(timeErr)}
        onClick={() => {
          const row: Omit<CalendarEvent, keyof Envelope> & { id: string } = { id: uid('ev_'), title: title.trim(), local_date: d, start_time: start || null, end_time: end || null, notes: notes.trim() || null, color };
          store.put('events', row);
          toast('Event added');
          onClose();
        }}
      >
        <CalendarDays size={16} aria-hidden /> Add event
      </button>
    </Sheet>
  );
}
