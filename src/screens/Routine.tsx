import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { AnimatePresence, m, useIsPresent, type PanInfo } from 'motion/react';
import { Check, ChevronLeft, ChevronRight, Undo2, Flame, Trophy, Briefcase, Clock, MoreHorizontal, Palmtree, Settings2, X, Minus, Award } from 'lucide-react';
import { useDay, useStreaks, useToday, useRoutineData } from '../domain/hooks';
import { setActivityStatus, useSettings, addVacation } from '../data/actions';
import { store, useTable } from '../data/store';
import { activityStreak, isLater, type DayActivity } from '../domain/routine';
import type { EntryReason, EntryStatus, ISODate } from '../data/tables';
import { CountUp, Field, Seg, sparkFrom, StarBorder } from '../ui/kit';
import { LuxRing } from '../ui/ring';
import { GlassIcon } from '../ui/glass';
import { SpringCheck } from '../ui/controls';
import { activityColor } from '../ui/tokens';
import { Heatmap } from '../ui/charts';
import { Sheet, toast, confirmDialog } from '../ui/overlays';
import { go } from '../ui/router';
import { openQuickAdd } from './QuickAdd';
import { addDays, fmtLongDate, fmtRelativeDay, localMinutes, fmtTimeHM, instantToHM, zonedParts, fmtShortDate } from '../lib/date';
import { pct, cls, haptic } from '../lib/util';

interface UndoState {
  date: ISODate;
  id: string;
  prev: EntryStatus;
  name: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const acStyle = (kind: string) => ({ '--ac': activityColor(kind) }) as CSSProperties;
const rgbOf = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};

export function Routine({ initial }: { initial?: string } = {}) {
  const today = useToday();
  const s = useSettings();
  const [date, setDate] = useState(initial && ISO.test(initial) && initial <= today ? initial : today);
  // D-24: when the user is on today and local midnight passes, follow the new day.
  const [seenToday, setSeenToday] = useState(today);
  if (seenToday !== today) {
    setSeenToday(today);
    if (date === seenToday) setDate(today);
  }
  const { acts, summary } = useDay(date);
  const { current: streak, longest } = useStreaks(today);
  const [undo, setUndo] = useState<UndoState | null>(null);
  const [sheet, setSheet] = useState<DayActivity | null>(null);
  const [vacOpen, setVacOpen] = useState(false);
  const isToday = date === today;
  const nowMin = localMinutes(s.timezone);
  const ratio = summary.e ? summary.c / summary.e : 0;
  const allDone = summary.e > 0 && summary.c === summary.e;
  const cards = acts.filter((a) => a.status === 'pending').slice(0, 2);

  const complete = (a: DayActivity, target?: EventTarget | null) => {
    if (a.kind === 'bedtime' && isToday) {
      setSheet(a); // confirm the actual bedtime rather than assume it
      return;
    }
    setActivityStatus(date, a.id, 'completed');
    haptic('success');
    if (target) sparkFrom(target);
    setUndo({ date, id: a.id, prev: a.status, name: a.short });
    toast(`${a.short} done`, { action: { label: 'Undo', run: () => setActivityStatus(date, a.id, a.status) } });
  };
  const doUndo = () => {
    if (!undo) return;
    setActivityStatus(undo.date, undo.id, undo.prev);
    toast(`${undo.name} restored`, { kind: 'info' });
    setUndo(null);
  };

  const morning = acts.filter((a) => a.block === 'morning');
  const evening = acts.filter((a) => a.block === 'evening');
  const anytime = acts.filter((a) => a.block === 'anytime');
  // Office hours come from settings (default 10:30–18:30); a non-breaking space keeps "6:30 PM" together.
  const officeStart = fmtTimeHM(s.office.start).replace(' ', ' ');
  const officeEnd = fmtTimeHM(s.office.end).replace(' ', ' ');
  const restLabel = summary.vacation ? 'Vacation' : summary.tracked ? 'Rest day' : 'Not tracked';

  return (
    <div className="screen routine">
      <div className="topbar">
        <h1 className="h-title">Routine</h1>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="icon-btn" onClick={() => setVacOpen(true)} aria-label="Vacation mode">
            <Palmtree size={19} />
          </button>
          <button type="button" className="icon-btn" onClick={() => go('/settings/routine')} aria-label="Edit routine">
            <Settings2 size={19} />
          </button>
        </div>
      </div>

      {/* Day navigation (history and corrections; capped at today) */}
      <div className="day-nav">
        <button type="button" className="icon-btn sm" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day">
          <ChevronLeft size={18} />
        </button>
        <button type="button" className={cls('day-chip', isToday && 'is-today')} onClick={() => setDate(today)} disabled={isToday} aria-label={isToday ? fmtLongDate(date) : `${fmtLongDate(date)}. Back to today`}>
          {isToday ? (
            <>
              <span className="atmos-text">Today</span> · {fmtShortDate(date)}
            </>
          ) : (
            <>
              {fmtRelativeDay(date, today)}
              <span className="day-chip-back">Today</span>
            </>
          )}
        </button>
        <button type="button" className="icon-btn sm" onClick={() => setDate(addDays(date, 1))} disabled={date >= today} aria-label="Next day">
          <ChevronRight size={18} />
        </button>
      </div>

      {/* Hero: one prominent ring, two advancing activity cards */}
      <StarBorder active={allDone}>
        <section className={cls('card lg routine-hero', allDone && 'is-perfect')} aria-label="Today’s progress">
          <div className="rh-top">
            <div className="rh-stat">
              <span className="rh-stat-val num">
                <Flame size={14} aria-hidden /> {streak}
              </span>
              <span className="rh-stat-label">Streak</span>
            </div>
            <LuxRing value={summary.e ? ratio : null} tone={allDone ? 'gold' : 'signature'} size={148} stroke={12} label={summary.e ? `${summary.c} of ${summary.e} done` : restLabel}>
              {summary.e ? (
                <>
                  <span className="rh-count">
                    <CountUp value={summary.c} />
                    <span className="faint">/{summary.e}</span>
                  </span>
                  <span className="tiny muted num">{pct(ratio)}</span>
                </>
              ) : (
                <span className="small muted">{restLabel}</span>
              )}
            </LuxRing>
            <div className="rh-stat">
              <span className="rh-stat-val num">
                <Award size={14} aria-hidden /> {longest}
              </span>
              <span className="rh-stat-label">Best</span>
            </div>
          </div>

          <div className="rh-cards">
            {summary.e === 0 ? (
              <div className="rh-note">{summary.vacation ? 'Streak paused' : summary.tracked ? 'Nothing scheduled' : 'Starts from your setup day'}</div>
            ) : allDone ? (
              <m.div className="rh-perfect" initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: 'spring', stiffness: 320, damping: 24 }}>
                <GlassIcon icon={Trophy} color="gold" size={44} variant="solid" />
                <div>
                  <div className="rh-perfect-title">Perfect day</div>
                  <div className="tiny muted">{isToday ? `${streak}-day streak` : fmtLongDate(date)}</div>
                </div>
              </m.div>
            ) : (
              <AnimatePresence mode="popLayout" initial={false}>
                {cards.map((a) => (
                  <ActivityCard key={a.id} a={a} later={isToday && isLater(a, nowMin, s.office.end, s.office.enabled)} laterLabel={`After ${officeEnd}`} onComplete={complete} onMore={() => setSheet(a)} />
                ))}
                {cards.length === 1 && (
                  <m.div key="last" layout className="act-card is-last" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                    <Flame size={18} color="var(--gold)" aria-hidden />
                    <span className="tiny muted">Last one</span>
                  </m.div>
                )}
              </AnimatePresence>
            )}
          </div>

          <div className="rh-foot">
            <button type="button" className="link-btn rh-undo" disabled={!undo} onClick={doUndo} aria-label="Undo last completion">
              <Undo2 size={15} /> Undo
            </button>
            <div className="rh-dots" role="img" aria-label={`${summary.c} of ${acts.length} activities done`}>
              {acts.map((a) => (
                <span key={a.id} className={cls('rh-dot', a.status)} style={acStyle(a.kind)} title={`${a.short}: ${a.status.replace('_', ' ')}`} />
              ))}
            </div>
            <span className="tiny faint rh-hint" style={cards.length ? undefined : { visibility: 'hidden' }} aria-hidden>
              Swipe ←
            </span>
          </div>
        </section>
      </StarBorder>

      {/* Checklist */}
      {morning.length > 0 && <Block title={s.office.enabled ? `Morning · before ${officeStart}` : 'Morning'} acts={morning} date={date} onMore={setSheet} onComplete={complete} />}
      {s.office.enabled && (morning.length > 0 || evening.length > 0) && (
        <div className="office-band" role="separator" aria-label={`Office hours ${officeStart} to ${officeEnd}, not counted`}>
          <Briefcase size={15} aria-hidden />
          <span className="grow num">
            Office · {officeStart} – {officeEnd}
          </span>
          <span className="office-tag">Not counted</span>
        </div>
      )}
      {evening.length > 0 && <Block title={s.office.enabled ? `Evening · after ${officeEnd}` : 'Evening'} acts={evening} date={date} onMore={setSheet} onComplete={complete} laterFor={isToday ? (a) => isLater(a, nowMin, s.office.end, s.office.enabled) : undefined} laterLabel={`After ${officeEnd}`} />}
      {anytime.length > 0 && <Block title="Anytime" acts={anytime} date={date} onMore={setSheet} onComplete={complete} />}

      <button type="button" className="btn secondary block mt-24" onClick={() => go('/insights')}>
        History & heatmaps
      </button>

      <ActivitySheet a={sheet} date={date} today={today} onClose={() => setSheet(null)} onDone={(a, prev) => setUndo({ date, id: a.id, prev, name: a.short })} />
      <VacationSheet open={vacOpen} onClose={() => setVacOpen(false)} today={today} />
    </div>
  );
}

function Block({ title, acts, date, onMore, onComplete, laterFor, laterLabel = '' }: { title: string; acts: DayActivity[]; date: ISODate; onMore: (a: DayActivity) => void; onComplete: (a: DayActivity, t?: EventTarget | null) => void; laterFor?: (a: DayActivity) => boolean; laterLabel?: string }) {
  return (
    <section>
      <h2 className="h-section">
        <span>{title}</span>
        <span className="num">
          {acts.filter((a) => a.status === 'completed').length}/{acts.filter((a) => a.status !== 'not_applicable').length}
        </span>
      </h2>
      <div className="list">
        {acts.map((a) => (
          <ActivityRow key={a.id} a={a} date={date} onMore={() => onMore(a)} onComplete={onComplete} later={laterFor ? laterFor(a) : false} laterLabel={laterLabel} />
        ))}
      </div>
    </section>
  );
}

function ActivityCard({ a, later, laterLabel, onComplete, onMore }: { a: DayActivity; later: boolean; laterLabel: string; onComplete: (a: DayActivity, t?: EventTarget | null) => void; onMore: () => void }) {
  const checkRef = useRef<HTMLButtonElement>(null);
  const [done, setDone] = useState(false);
  // A completed card stays mounted while it animates out; a second tap must not complete it again.
  const present = useIsPresent();
  // An Undo during that exit animation brings the same card instance back (with its old props):
  // re-arm it when it becomes present again, or further taps would be ignored.
  const [wasPresent, setWasPresent] = useState(present);
  if (wasPresent !== present) {
    setWasPresent(present);
    if (present) setDone(false);
  }
  const finish = (t?: EventTarget | null) => {
    if (!present || done) return;
    if (a.kind !== 'bedtime') setDone(true);
    onComplete(a, t);
  };
  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.x < -70 || info.velocity.x < -500) finish(checkRef.current);
  };
  return (
    <m.div
      layout
      className={cls('act-card', later && 'later', done && 'is-done')}
      style={{ ...acStyle(a.kind), ...(present ? null : { pointerEvents: 'none' }) }}
      initial={{ opacity: 0, x: 48, scale: 0.95 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ opacity: 0, x: -120, scale: 0.92, transition: { duration: 0.3, delay: 0.12, ease: [0.4, 0, 1, 1] } }}
      transition={{ type: 'spring', stiffness: 380, damping: 32 }}
      drag="x"
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={{ left: 0.5, right: 0.08 }}
      dragSnapToOrigin
      onDragEnd={onDragEnd}
    >
      <div className="act-card-top">
        <GlassIcon name={a.icon} color={activityColor(a.kind)} size={38} />
        <button type="button" className="act-more" onClick={onMore} aria-label={`More options for ${a.short}`}>
          <MoreHorizontal size={16} />
        </button>
      </div>
      <div className="act-card-text">
        <div className="act-card-name">{a.short}</div>
        <div className="tiny muted act-card-sub">
          {later ? (
            <span className="act-later">
              <Clock size={11} aria-hidden /> {laterLabel}
            </span>
          ) : (
            a.sub
          )}
        </div>
      </div>
      <button ref={checkRef} type="button" className="act-check" onClick={(e) => finish(e.currentTarget)} aria-label={`Complete ${a.short}`}>
        {done ? <SpringCheck on size={20} /> : <Check size={19} strokeWidth={2.6} />}
      </button>
    </m.div>
  );
}

function ActivityRow({ a, date, onMore, onComplete, later, laterLabel }: { a: DayActivity; date: ISODate; onMore: () => void; onComplete: (a: DayActivity, t?: EventTarget | null) => void; later: boolean; laterLabel: string }) {
  const e = a.entry;
  const subtitle =
    a.status === 'completed'
      ? `Done${e?.completed_at ? ` · ${instantToHM(e.completed_at)}` : ''}${e?.actual_time ? ` · bed ${fmtTimeHM(e.actual_time)}` : ''}${e?.source === 'widget' ? ' · widget' : e?.source === 'auto' ? ' · auto' : ''}`
      : a.status === 'skipped'
        ? 'Skipped'
        : a.status === 'not_applicable'
          ? `Not applicable${e?.reason ? ` · ${e.reason}` : ''}`
          : later
            ? laterLabel
            : a.name;
  return (
    <div className={cls('list-item act-row', a.status)} style={acStyle(a.kind)}>
      <GlassIcon name={a.icon} color={activityColor(a.kind)} size={34} variant={a.status === 'completed' ? 'solid' : 'soft'} />
      <button type="button" className="grow act-row-main" onClick={onMore}>
        <span className="title">{a.short}</span>
        <span className="sub">{subtitle}</span>
        {e?.note && <span className="sub act-note">“{e.note}”</span>}
      </button>
      <button
        type="button"
        className={cls('status-btn', a.status)}
        style={{ '--accent': activityColor(a.kind) } as CSSProperties}
        onClick={(ev) => (a.status === 'pending' ? onComplete(a, ev.currentTarget) : setActivityStatus(date, a.id, 'pending'))}
        aria-label={a.status === 'pending' ? `Complete ${a.short}` : `Reset ${a.short} to pending`}
      >
        {a.status === 'completed' ? <SpringCheck on size={17} /> : a.status === 'skipped' ? <X size={15} /> : a.status === 'not_applicable' ? <Minus size={15} /> : null}
      </button>
    </div>
  );
}

function ActivitySheet({ a, date, today, onClose, onDone }: { a: DayActivity | null; date: ISODate; today: ISODate; onClose: () => void; onDone: (a: DayActivity, prev: EntryStatus) => void }) {
  const s = useSettings();
  const { versions, vacations, idx } = useRoutineData();
  const [note, setNote] = useState('');
  const [time, setTime] = useState('');
  const [reason, setReason] = useState<Exclude<EntryReason, null>>('rest');
  const [key, setKey] = useState('');
  const k = a ? `${a.id}:${date}` : '';
  if (a && key !== k) {
    setKey(k);
    setNote(a.entry?.note ?? '');
    const p = zonedParts(new Date(), s.timezone);
    setTime(a.entry?.actual_time ?? (a.kind === 'bedtime' && date === today && p.hour >= 18 ? `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` : ''));
    setReason((a.entry?.reason as Exclude<EntryReason, null>) ?? (a.kind === 'gym' ? 'rest' : 'other'));
  }
  const stats = useMemo(() => (a ? activityStreak(a.id, today, 120, versions, vacations, idx) : null), [a, today, versions, vacations, idx]);
  if (!a) return <Sheet open={false} onClose={onClose}>{null}</Sheet>;
  const color = activityColor(a.kind);
  const set = (status: EntryStatus) => {
    setActivityStatus(date, a.id, status, { note: note.trim() || null, actual_time: a.kind === 'bedtime' ? time || null : undefined, reason: status === 'not_applicable' ? reason : null });
    if (status === 'completed') {
      haptic('success');
      onDone(a, a.status);
    }
    toast(`${a.short} · ${status === 'completed' ? 'done' : status === 'pending' ? 'reset' : status.replace('_', ' ')}`);
    onClose();
  };
  const cells = stats ? stats.statuses.slice(-84).map((x) => ({ date: x.date, v: x.status === 'completed' ? 1 : x.status === 'unscheduled' || x.status === 'not_applicable' ? null : x.date === today && x.status === 'pending' ? null : 0 })) : [];
  return (
    <Sheet
      open
      glass
      onClose={onClose}
      title={
        <span className="row" style={{ gap: 10 }}>
          <GlassIcon name={a.icon} color={color} size={30} />
          {a.short}
        </span>
      }
      ariaLabel={a.short}
    >
      <div className="tiny muted" style={{ marginTop: -4, marginBottom: 14 }}>
        {a.name} · {fmtRelativeDay(date, today)}
        {a.kind === 'sleep' && ` · last night · auto at ${s.sleep.targetHours}h`}
      </div>
      {a.kind === 'bedtime' && (
        <Field label="Actual bedtime" hint="Logging sleep also sets this">
          <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
      )}
      <div className="grid-2" style={{ marginBottom: 12 }}>
        <button type="button" className="btn act-done-btn" style={{ '--accent': color } as CSSProperties} onClick={() => set('completed')}>
          <Check size={18} /> Done
        </button>
        <button type="button" className="btn secondary" onClick={() => set('skipped')}>
          <X size={18} /> Skipped
        </button>
      </div>
      <Field label="Not applicable">
        <div className="row">
          <Seg value={reason} onChange={setReason} options={[{ id: 'rest', label: 'Rest' }, { id: 'sick', label: 'Sick' }, { id: 'other', label: 'Other' }]} />
          <button type="button" className="btn secondary sm" onClick={() => set('not_applicable')}>
            Set
          </button>
        </div>
      </Field>
      <Field label="Note">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Optional" />
      </Field>
      {a.status !== 'pending' && (
        <button type="button" className="btn ghost block" onClick={() => set('pending')}>
          Reset to pending
        </button>
      )}
      {a.kind === 'gym' && (
        <button
          type="button"
          className="btn secondary block mt-8"
          onClick={() => {
            onClose();
            openQuickAdd('workout');
          }}
        >
          Log workout details
        </button>
      )}
      {stats && (
        <div className="card flat mt-16">
          <div className="row between">
            <span className="h-card">12 weeks</span>
            <span className="tiny muted num">
              Streak <b>{stats.streak}</b> · Best <b>{stats.best}</b> · {stats.rate === null ? '—' : pct(stats.rate)}
            </span>
          </div>
          <div style={{ marginTop: 10 }}>
            <Heatmap cells={cells} color={rgbOf(color)} />
          </div>
        </div>
      )}
    </Sheet>
  );
}

function VacationSheet({ open, onClose, today }: { open: boolean; onClose: () => void; today: ISODate }) {
  const vacations = useTable('vacations');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(addDays(today, 6));
  const upcoming = vacations.filter((v) => !v.deleted_at && v.end_date >= today).sort((a, b) => (a.start_date < b.start_date ? -1 : 1));
  const rangeErr = !ISO.test(start) || !ISO.test(end) ? 'Choose both dates' : end < start ? 'End is before start' : null;
  /** D-10: a vacation that starts today (or later) is removed; one already under way ends yesterday. */
  const endVacation = async (id: string, startDate: ISODate) => {
    if (startDate >= today) {
      store.remove('vacations', id);
      toast('Vacation removed');
      return;
    }
    if (await confirmDialog({ title: 'End vacation?', body: 'Days already taken stay as vacation.', confirm: 'End now' })) {
      store.patch('vacations', id, { end_date: addDays(today, -1) });
      toast('Vacation ended');
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Vacation" glass>
      <p className="neutral-note" style={{ marginTop: -4 }}>
        Streaks pause during vacations.
      </p>
      {upcoming.length > 0 && (
        <div className="list" style={{ marginBottom: 14 }}>
          {upcoming.map((v) => {
            const active = v.start_date <= today; // under way right now
            return (
              <div key={v.id} className="list-item">
                <GlassIcon icon={Palmtree} color="calendar" size={34} />
                <span className="grow">
                  <span className="title num">
                    {fmtShortDate(v.start_date)} → {fmtShortDate(v.end_date)}
                  </span>
                  <span className="sub">{active ? 'Active' : 'Scheduled'}</span>
                </span>
                <button type="button" className="btn danger sm" onClick={() => (active ? endVacation(v.id, v.start_date) : (store.remove('vacations', v.id), toast('Vacation removed')))}>
                  {active ? 'End' : 'Remove'}
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="grid-2">
        <Field label="From">
          <input className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} aria-invalid={!ISO.test(start)} />
        </Field>
        <Field label="To">
          <input className="input" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} aria-invalid={Boolean(rangeErr) && ISO.test(start)} />
        </Field>
      </div>
      {rangeErr && (
        <div className="field-error" style={{ marginTop: -6, marginBottom: 10 }} role="alert">
          {rangeErr}
        </div>
      )}
      <button
        type="button"
        className="btn block"
        disabled={Boolean(rangeErr)}
        onClick={() => {
          addVacation(start, end, null);
          toast('Vacation scheduled');
          onClose();
        }}
      >
        Schedule vacation
      </button>
    </Sheet>
  );
}
