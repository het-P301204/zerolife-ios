/* Habits (violet), goals (gold) and tasks (rose) in the premium glass language.
   Fixed logic kept intact: D-07 deterministic recurring tasks (completeTask / reopenTask), D-12 goal number
   validation with goalProgress → null for a zero span, D-21 a quantity habit resets after reaching its target. */
import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { Plus, Repeat, Target, ListTodo, Check, Trash2, Flag, Flame, Leaf, Archive, ArchiveRestore, Bell, CalendarClock, Undo2 } from 'lucide-react';
import { useTable, store, useStoreReady } from '../../data/store';
import { useToday } from '../../domain/hooks';
import { Card, Section, SubHeader, Field, Seg, Empty, sparkFrom, Skeleton } from '../../ui/kit';
import { LuxRing } from '../../ui/ring';
import { GlassIcon, BentoCard } from '../../ui/glass';
import { SpringCheck, Sensitive } from '../../ui/controls';
import { Heatmap } from '../../ui/charts';
import { MODULE, STATUS } from '../../ui/tokens';
import { Sheet, toast, confirmDialog } from '../../ui/overlays';
import { Icon, ACTIVITY_ICON_KEYS } from '../../ui/icons';
import { back } from '../../ui/router';
import { addDays, dow, weekdayShort, fmtRelativeDay, fmtShortDate, startOfWeek, diffDays, instantToDate, instantToHM, zonedToInstant, fmtLongDate } from '../../lib/date';
import { uid, cls, pct, haptic, fmtNum } from '../../lib/util';
import type { Habit, HabitLog, Goal, Task } from '../../data/tables';
import { completeTask, reopenTask, tz, remove, restore } from '../../data/actions';
import '../../styles/screens-life.css';

/* ─── Habits ─── */
export function HabitsScreen() {
  const today = useToday();
  const ready = useStoreReady();
  const habitRows = useTable('habits');
  const habits = useMemo(() => habitRows.filter((h) => !h.archived).sort((a, b) => a.sort - b.sort), [habitRows]);
  const archived = useMemo(() => habitRows.filter((h) => h.archived), [habitRows]);
  const logs = useTable('habit_logs');
  const byId = useMemo(() => new Map(logs.map((l) => [l.id, l])), [logs]);
  const [edit, setEdit] = useState<Habit | 'new' | null>(null);
  const logOf = useCallback((h: string, d: string) => byId.get(`hl:${h}:${d}`), [byId]);
  const streakOf = (h: Habit) => {
    let n = 0;
    for (let d = today, i = 0; i < 800; i++, d = addDays(d, -1)) {
      const sched = h.days.includes(dow(d));
      const l = logOf(h.id, d);
      if (!sched || l?.status === 'rest') continue;
      if (l?.status === 'done') n++;
      else if (d === today) continue;
      else break;
    }
    return n;
  };
  const toggle = (h: Habit, d: string, target?: EventTarget) => {
    const id = `hl:${h.id}:${d}`;
    const cur = logOf(h.id, d);
    if (h.target_value) {
      // D-21: once the target is reached, the next tap resets the day (the reset path).
      if (cur && (cur.value ?? 0) >= h.target_value) {
        store.remove('habit_logs', id);
        return;
      }
      const v = (cur?.value ?? 0) + 1;
      store.put('habit_logs', { id, habit_id: h.id, local_date: d, value: v, status: v >= h.target_value ? 'done' : 'skipped', note: null });
      if (v >= h.target_value) {
        haptic('success');
        if (target) sparkFrom(target);
      } else haptic();
      return;
    }
    if (cur?.status === 'done') store.remove('habit_logs', id);
    else {
      store.put('habit_logs', { id, habit_id: h.id, local_date: d, value: null, status: 'done', note: null });
      haptic('success');
      if (target) sparkFrom(target);
    }
  };
  const setRest = (h: Habit, d: string) => {
    const id = `hl:${h.id}:${d}`;
    if (logOf(h.id, d)?.status === 'rest') store.remove('habit_logs', id);
    else store.put('habit_logs', { id, habit_id: h.id, local_date: d, value: null, status: 'rest', note: null });
    haptic();
  };
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(today), i)), [today]);
  const scheduledToday = habits.filter((h) => h.days.includes(dow(today)) && logOf(h.id, today)?.status !== 'rest');
  const doneToday = scheduledToday.filter((h) => logOf(h.id, today)?.status === 'done').length;
  const streaks = new Map(habits.map((h) => [h.id, streakOf(h)]));
  const bestStreak = Math.max(0, ...streaks.values());
  const ratio = scheduledToday.length ? doneToday / scheduledToday.length : null;
  return (
    <div className="screen sub lf-screen" style={{ '--accent': MODULE.habits.c } as CSSProperties}>
      <SubHeader
        title="Habits"
        onBack={() => back()}
        right={
          <button className="icon-btn accent" onClick={() => setEdit('new')} aria-label="New habit">
            <Plus size={20} />
          </button>
        }
      />
      {!ready ? (
        <Skeleton h={130} r={24} />
      ) : habits.length === 0 ? (
        <Empty icon={<Repeat />} title="Build a small habit" body="Drink water before coffee, 20 push-ups, 10 minutes of vocabulary… Daily or chosen weekdays, with rest days." action={<button className="btn" onClick={() => setEdit('new')}>New habit</button>} />
      ) : (
        <>
          <Card lg accent="habits" className={cls('lf-hero', ratio === 1 && 'border-glow')}>
            <div className="lf-hero-main">
              <LuxRing value={ratio} tone={ratio === 1 ? 'gold' : 'habits'} size={104} stroke={10} label={ratio === null ? 'No habits scheduled today' : `${doneToday} of ${scheduledToday.length} habits done today`}>
                {ratio === null ? (
                  <span className="small muted">Rest</span>
                ) : (
                  <>
                    <span className="lf-ring-num num">
                      {doneToday}
                      <span className="faint">/{scheduledToday.length}</span>
                    </span>
                    <span className="tiny faint num">{pct(ratio)}</span>
                  </>
                )}
              </LuxRing>
              <div className="lf-hero-stats">
                <div className="eyebrow lf-eyebrow">Today</div>
                <div className="lf-hero-line">{ratio === null ? 'Nothing scheduled today' : ratio === 1 ? 'Every habit done' : `${scheduledToday.length - doneToday} to go`}</div>
                <span className="chip gold lf-streak-chip">
                  <Flame size={13} aria-hidden /> best streak <span className="num">{bestStreak}</span>d
                </span>
              </div>
            </div>
          </Card>
          <div className="col lf-gap-12 mt-16">
            {habits.map((h) => (
              <HabitCard key={h.id} h={h} today={today} week={week} logOf={logOf} streak={streaks.get(h.id) ?? 0} onToggle={toggle} onRest={setRest} onEdit={() => setEdit(h)} />
            ))}
          </div>
          <p className="tiny faint lf-note">Rest days never break a streak. Double-tap a day in the week row, or use “Rest today”.</p>
        </>
      )}
      {archived.length > 0 && (
        <Section title="Archived">
          <div className="list">
            {archived.map((h) => (
              <div key={h.id} className="list-item">
                <GlassIcon name={h.icon} color={h.color} size={34} />
                <div className="grow lf-min0">
                  <div className="title lf-ellipsis">{h.name}</div>
                  <div className="sub">History kept</div>
                </div>
                <button
                  className="btn secondary sm"
                  onClick={() => {
                    store.patch('habits', h.id, { archived: false });
                    toast(`${h.name} restored`);
                  }}
                  aria-label={`Restore ${h.name}`}
                >
                  <ArchiveRestore size={15} aria-hidden /> Restore
                </button>
              </div>
            ))}
          </div>
        </Section>
      )}
      <HabitSheet habit={edit} onClose={() => setEdit(null)} />
    </div>
  );
}

function HabitCard({ h, today, week, logOf, streak, onToggle, onRest, onEdit }: { h: Habit; today: string; week: string[]; logOf: (h: string, d: string) => HabitLog | undefined; streak: number; onToggle: (h: Habit, d: string, t?: EventTarget) => void; onRest: (h: Habit, d: string) => void; onEdit: () => void }) {
  const tl = logOf(h.id, today);
  const done = tl?.status === 'done';
  const rest = tl?.status === 'rest';
  const sched = h.days.includes(dow(today));
  const cells = useMemo(
    () =>
      Array.from({ length: 84 }, (_, i) => {
        const d = addDays(startOfWeek(today), i - 77);
        const l = logOf(h.id, d);
        return { date: d, v: d > today || !h.days.includes(dow(d)) || l?.status === 'rest' ? null : l?.status === 'done' ? 1 : h.target_value && l?.value ? l.value / h.target_value : 0 };
      }),
    [h, today, logOf],
  );
  const qty = h.target_value ? Math.min(1, (tl?.value ?? 0) / h.target_value) : null;
  return (
    <Card style={{ '--accent': h.color } as CSSProperties} className="lf-habit" spot={false}>
      <div className="row">
        <GlassIcon name={h.icon} color={h.color} size={42} />
        <button type="button" className="grow lf-plain" onClick={onEdit} aria-label={`Edit ${h.name}`}>
          <span className="lf-strong lf-block">{h.name}</span>
          <span className="tiny muted lf-habit-sub">
            <Flame size={12} className="lf-flame" aria-hidden /> <span className="num">{streak}</span>d · {h.days.length === 7 ? 'daily' : h.days.map((d) => weekdayShort(d)).join(' ')}
            {h.target_value ? (
              <>
                {' · '}
                <span className="num">
                  {tl?.value ?? 0}/{h.target_value}
                </span>{' '}
                {h.unit ?? ''}
              </>
            ) : null}
          </span>
        </button>
        {sched && !rest ? (
          <button
            type="button"
            className={cls('status-btn lf-habit-btn', done && 'completed')}
            onClick={(e) => onToggle(h, today, e.currentTarget)}
            aria-label={done ? (h.target_value ? `${h.name}: target reached. Tap to reset today` : `Undo ${h.name}`) : h.target_value ? `Add one to ${h.name}, ${tl?.value ?? 0} of ${h.target_value}` : `Complete ${h.name}`}
          >
            {done ? <SpringCheck on size={20} /> : h.target_value ? <Plus size={18} /> : null}
          </button>
        ) : (
          <span className="chip ghost lf-rest-chip">
            <Leaf size={12} aria-hidden /> Rest
          </span>
        )}
      </div>
      {qty !== null && !done && (
        <div className="lf-qty" role="progressbar" aria-label={`${h.name} today`} aria-valuemin={0} aria-valuemax={h.target_value ?? 0} aria-valuenow={tl?.value ?? 0}>
          <i style={{ transform: `scaleX(${qty})` }} />
        </div>
      )}
      <div className="lf-week" role="group" aria-label={`${h.name} this week`}>
        {week.map((d) => {
          const l = logOf(h.id, d);
          const s = h.days.includes(dow(d));
          const part = h.target_value && l?.value && l.status !== 'done' ? Math.min(1, l.value / h.target_value) : 0;
          const state = d > today ? 'future' : !s ? 'off' : l?.status === 'done' ? 'done' : l?.status === 'rest' ? 'rest' : part ? 'part' : 'open';
          return (
            <button
              key={d}
              type="button"
              className={cls('lf-day', `is-${state}`, d === today && 'is-today')}
              disabled={d > today || !s}
              onClick={(e) => onToggle(h, d, e.currentTarget)}
              onDoubleClick={() => onRest(h, d)}
              aria-label={`${fmtLongDate(d)}: ${state === 'done' ? 'done' : state === 'rest' ? 'rest day' : state === 'off' ? 'not scheduled' : state === 'future' ? 'upcoming' : part ? `${l?.value} of ${h.target_value}` : 'not done'}`}
            >
              <span className="lf-day-dot" style={part ? ({ '--part': part } as CSSProperties) : undefined} aria-hidden>
                {state === 'done' && <Check size={13} strokeWidth={3} />}
                {state === 'rest' && <Leaf size={11} />}
              </span>
              <span className="lf-day-l" aria-hidden>
                {weekdayShort(dow(d))[0]}
              </span>
            </button>
          );
        })}
      </div>
      {sched && !done && (
        <div className="lf-habit-foot">
          <button type="button" className="link-btn lf-rest-btn" onClick={() => onRest(h, today)} aria-pressed={rest}>
            {rest ? (
              <>
                <Undo2 size={13} aria-hidden /> Rest day · undo
              </>
            ) : (
              <>
                <Leaf size={13} aria-hidden /> Rest today
              </>
            )}
          </button>
        </div>
      )}
      <div className="mt-8" aria-hidden>
        <Heatmap cells={cells} color={hexToRgb(h.color)} />
      </div>
    </Card>
  );
}
function hexToRgb(hex: string) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6), 16);
  return Number.isFinite(n) ? `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}` : '197,164,255';
}
const HABIT_COLORS: { hex: string; name: string }[] = [
  { hex: '#C5A4FF', name: 'Violet' },
  { hex: '#82E3B1', name: 'Mint' },
  { hex: '#F8CF85', name: 'Champagne' },
  { hex: '#FF9F86', name: 'Coral' },
  { hex: '#91DFE6', name: 'Aqua' },
  { hex: '#F3A2D7', name: 'Orchid' },
  { hex: '#83C8FF', name: 'Sky' },
  { hex: '#C5EC95', name: 'Lime' },
];
function HabitSheet({ habit, onClose }: { habit: Habit | 'new' | null; onClose: () => void }) {
  const h = habit && habit !== 'new' ? habit : null;
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('star');
  const [color, setColor] = useState(HABIT_COLORS[0].hex);
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [target, setTarget] = useState('');
  const [unit, setUnit] = useState('');
  const [reminder, setReminder] = useState('');
  const [k, setK] = useState('');
  const key = habit === 'new' ? 'new' : (h?.id ?? '');
  if (habit && k !== key) {
    setK(key);
    setName(h?.name ?? '');
    setIcon(h?.icon ?? 'star');
    setColor(h?.color ?? HABIT_COLORS[0].hex);
    setDays(h?.days ?? [0, 1, 2, 3, 4, 5, 6]);
    setTarget(h?.target_value ? String(h.target_value) : '');
    setUnit(h?.unit ?? '');
    setReminder(h?.reminder_time ?? '');
  }
  const tN = target.trim() === '' ? null : Number(target);
  const targetErr = tN !== null && (!Number.isFinite(tN) || tN <= 0 || tN > 100000) ? 'Use a positive number, or leave it empty.' : null;
  const colors = HABIT_COLORS.some((c) => c.hex.toLowerCase() === color.toLowerCase()) ? HABIT_COLORS : [{ hex: color, name: 'Current' }, ...HABIT_COLORS];
  return (
    <Sheet open={Boolean(habit)} onClose={onClose} title={h ? 'Edit habit' : 'New habit'}>
      <div className="lf-preview" style={{ '--tc': color } as CSSProperties} aria-hidden>
        <GlassIcon name={icon} color={color} size={44} />
        <span className="lf-preview-name">{name.trim() || 'Habit name'}</span>
      </div>
      <Field label="Name">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      </Field>
      <div className="field">
        <label id="lf-h-icon">Icon</label>
        <div className="lf-icons" role="radiogroup" aria-labelledby="lf-h-icon">
          {ACTIVITY_ICON_KEYS.map((ic) => (
            <button key={ic} type="button" role="radio" className={cls('lf-icon-opt', icon === ic && 'on')} style={{ '--tc': color } as CSSProperties} onClick={() => setIcon(ic)} aria-label={ic} aria-checked={icon === ic}>
              <Icon name={ic} size={19} />
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label id="lf-h-col">Colour</label>
        <div className="lf-swatches" role="radiogroup" aria-labelledby="lf-h-col">
          {colors.map((c) => (
            <button key={c.hex} type="button" role="radio" aria-checked={color.toLowerCase() === c.hex.toLowerCase()} aria-label={c.name} className={cls('lf-swatch', color.toLowerCase() === c.hex.toLowerCase() && 'on')} style={{ '--sw': c.hex } as CSSProperties} onClick={() => setColor(c.hex)}>
              <span aria-hidden />
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label id="lf-h-days">Days</label>
        <div className="lf-daypick" role="group" aria-labelledby="lf-h-days">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <button key={d} type="button" className={cls('chip', days.includes(d) ? 'on' : 'ghost')} aria-pressed={days.includes(d)} aria-label={weekdayShort(d)} onClick={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort())}>
              {weekdayShort(d)[0]}
            </button>
          ))}
        </div>
        {days.length === 0 && <div className="field-error">Pick at least one day.</div>}
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="lf-h-target">Daily quantity (optional)</label>
          <input id="lf-h-target" className="input" inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="e.g. 20" aria-invalid={Boolean(targetErr)} aria-describedby={targetErr ? 'lf-h-target-err' : undefined} />
          {targetErr && (
            <div id="lf-h-target-err" className="field-error">
              {targetErr}
            </div>
          )}
        </div>
        <Field label="Unit">
          <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="push-ups" maxLength={20} />
        </Field>
      </div>
      <Field label="Reminder time (optional)" hint="Reminders depend on Safari web push permission; see Settings → Notifications.">
        <input className="input" type="time" value={reminder} onChange={(e) => setReminder(e.target.value)} />
      </Field>
      <div className="row">
        {h && (
          <button
            className="btn secondary"
            aria-label="Archive habit"
            onClick={async () => {
              if (await confirmDialog({ title: `Archive “${h.name}”?`, body: 'History is kept, and you can restore it from Archived.', confirm: 'Archive' })) {
                store.patch('habits', h.id, { archived: true });
                toast(`${h.name} archived`, { action: { label: 'Undo', run: () => void store.patch('habits', h.id, { archived: false }) } });
                onClose();
              }
            }}
          >
            <Archive size={16} />
          </button>
        )}
        <button
          className="btn grow"
          disabled={!name.trim() || days.length === 0 || Boolean(targetErr)}
          onClick={() => {
            store.put('habits', { id: h?.id ?? uid('hb_'), name: name.trim(), icon, color, days, target_value: tN && tN > 0 ? tN : null, unit: unit.trim() || null, reminder_time: reminder || null, archived: false, sort: h?.sort ?? store.all('habits').length });
            toast('Habit saved');
            onClose();
          }}
        >
          Save habit
        </button>
      </div>
    </Sheet>
  );
}

/* ─── Goals ─── */
export function goalProgress(g: Goal): number | null {
  if (g.type === 'checklist') return g.milestones.length ? g.milestones.filter((m) => m.done).length / g.milestones.length : null;
  if (g.target_value === null || g.current_value === null) return null;
  const start = g.start_value ?? 0;
  const span = g.target_value - start;
  if (![g.target_value, g.current_value, start].every(Number.isFinite)) return null;
  // D-12: a zero span has no measurable progress, so it never auto-completes a goal.
  return span === 0 ? null : Math.max(0, Math.min(1, (g.current_value - start) / span));
}
export function GoalsScreen() {
  const today = useToday();
  const ready = useStoreReady();
  const goals = useTable('goals');
  const [edit, setEdit] = useState<Goal | 'new' | null>(null);
  const [tab, setTab] = useState<'active' | 'achieved' | 'other'>('active');
  const counts = useMemo(() => ({ active: goals.filter((g) => g.status === 'active').length, achieved: goals.filter((g) => g.status === 'achieved').length, other: goals.filter((g) => g.status === 'paused' || g.status === 'dropped').length }), [goals]);
  const list = useMemo(
    () =>
      goals
        .filter((g) => (tab === 'active' ? g.status === 'active' : tab === 'achieved' ? g.status === 'achieved' : g.status === 'paused' || g.status === 'dropped'))
        .sort((a, b) => (a.target_date ?? '9999').localeCompare(b.target_date ?? '9999') || a.title.localeCompare(b.title)),
    [goals, tab],
  );
  return (
    <div className="screen sub lf-screen" style={{ '--accent': MODULE.goals.c } as CSSProperties}>
      <SubHeader
        title="Goals"
        onBack={() => back()}
        right={
          <button className="icon-btn accent" onClick={() => setEdit('new')} aria-label="New goal">
            <Plus size={20} />
          </button>
        }
      />
      <Seg
        value={tab}
        onChange={setTab}
        ariaLabel="Goal status"
        options={[
          { id: 'active', label: `Active${counts.active ? ` · ${counts.active}` : ''}` },
          { id: 'achieved', label: `Achieved${counts.achieved ? ` · ${counts.achieved}` : ''}` },
          { id: 'other', label: 'Paused' },
        ]}
      />
      <div className="col mt-16 lf-gap-12">
        {!ready && <Skeleton h={96} r={22} />}
        {ready && list.length === 0 && <Empty icon={<Target />} title={tab === 'active' ? 'No active goals' : tab === 'achieved' ? 'Nothing achieved yet' : 'Nothing paused'} body={tab === 'active' ? 'Short-term or long-term, numeric or checklist-based.' : undefined} action={tab === 'active' ? <button className="btn gold" onClick={() => setEdit('new')}>New goal</button> : undefined} />}
        {list.map((g) => (
          <GoalCard key={g.id} g={g} today={today} onOpen={() => setEdit(g)} />
        ))}
      </div>
      <GoalSheet goal={edit} onClose={() => setEdit(null)} />
    </div>
  );
}
function GoalCard({ g, today, onOpen }: { g: Goal; today: string; onOpen: () => void }) {
  const p = goalProgress(g);
  const days = g.target_date ? diffDays(g.target_date, today) : null;
  const achieved = g.status === 'achieved';
  const msDone = g.milestones.filter((m) => m.done).length;
  return (
    <BentoCard tone="goals" span={2} onOpen={onOpen} ariaLabel={`${g.title}${p === null ? '' : `, ${pct(p)}`}. Open goal`} className={cls('lf-goal', achieved && 'is-achieved')}>
      <div className="lf-goal-main">
        <LuxRing value={achieved && p === null ? 1 : p} tone={achieved ? 'gold' : 'goals'} size={68} stroke={7} ticks={false} label={p === null ? (achieved ? 'Achieved' : 'No measurable progress yet') : `${pct(p)} complete`}>
          {achieved ? <Flag size={16} className="lf-gold" aria-hidden /> : <span className="tiny num lf-strong">{p === null ? '—' : pct(p)}</span>}
        </LuxRing>
        <div className="grow lf-min0">
          <div className="lf-strong lf-goal-title">{g.title}</div>
          <div className="tiny muted lf-goal-meta">
            <span>{g.horizon === 'short' ? 'Short-term' : 'Long-term'}</span>
            {g.type === 'numeric' && g.target_value !== null ? (
              <span>
                <Sensitive label="Goal progress" passive>
                  <span className="num">
                    {fmtNum(g.current_value ?? 0, 2)} / {fmtNum(g.target_value, 2)}
                  </span>{' '}
                  {g.unit ?? ''}
                </Sensitive>
              </span>
            ) : g.milestones.length ? (
              <span className="num">
                {msDone}/{g.milestones.length} milestones
              </span>
            ) : null}
            {days !== null && !achieved && <span className={cls(days < 0 && 'lf-warn')}>{days > 0 ? `${days} days left` : days === 0 ? 'Due today' : `${-days} days past target date`}</span>}
          </div>
          {g.type === 'numeric' && p === null && !achieved && g.target_value !== null && <div className="tiny faint lf-goal-note">Start and target are equal, so there is no progress to measure.</div>}
        </div>
      </div>
    </BentoCard>
  );
}
function GoalSheet({ goal, onClose }: { goal: Goal | 'new' | null; onClose: () => void }) {
  const g = goal && goal !== 'new' ? goal : null;
  const [title, setTitle] = useState('');
  const [horizon, setHorizon] = useState<Goal['horizon']>('short');
  const [type, setType] = useState<Goal['type']>('numeric');
  const [start, setStart] = useState('');
  const [cur, setCur] = useState('');
  const [target, setTarget] = useState('');
  const [unit, setUnit] = useState('');
  const [date, setDate] = useState('');
  const [ms, setMs] = useState<Goal['milestones']>([]);
  const [newMs, setNewMs] = useState('');
  const [k, setK] = useState('');
  const key = goal === 'new' ? 'new' : (g?.id ?? '');
  if (goal && k !== key) {
    setK(key);
    setTitle(g?.title ?? '');
    setHorizon(g?.horizon ?? 'short');
    setType(g?.type ?? 'numeric');
    setStart(g?.start_value?.toString() ?? '');
    setCur(g?.current_value?.toString() ?? '');
    setTarget(g?.target_value?.toString() ?? '');
    setUnit(g?.unit ?? '');
    setDate(g?.target_date ?? '');
    setMs(g?.milestones ?? []);
  }
  const n = (s: string) => (s.trim() === '' ? null : Number(s));
  const bad = (s: string) => s.trim() !== '' && !Number.isFinite(Number(s));
  const numErr = type === 'numeric' && [start, cur, target].some(bad) ? 'Start, now and target must be numbers.' : null;
  const spanNote = type === 'numeric' && !numErr && target.trim() !== '' && (n(start) ?? 0) === n(target) ? 'Start equals target, so progress cannot be measured.' : null;
  const save = (status?: Goal['status']) => {
    if ([start, cur, target].some(bad)) {
      toast('Start, current and target must be numbers', { kind: 'err' }); // D-12: never store NaN
      return;
    }
    const row = { id: g?.id ?? uid('gl_'), title: title.trim(), horizon, type, start_value: n(start), current_value: n(cur), target_value: n(target), unit: unit.trim() || null, target_date: date || null, milestones: ms, status: status ?? g?.status ?? 'active', notes: g?.notes ?? null };
    const p = goalProgress(row as Goal);
    if (!status && p === 1 && row.status === 'active') row.status = 'achieved';
    store.put('goals', row);
    toast(row.status === 'achieved' ? 'Goal achieved — well earned ✦' : 'Goal saved');
    onClose();
  };
  const addMs = () => {
    if (!newMs.trim()) return;
    setMs([...ms, { id: uid('ms_'), title: newMs.trim(), done: false }]);
    setNewMs('');
  };
  return (
    <Sheet open={Boolean(goal)} onClose={onClose} title={g ? 'Goal' : 'New goal'}>
      <Field label="Goal">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="Read 12 books this year" />
      </Field>
      <div className="grid-2">
        <Field label="Horizon">
          <Seg value={horizon} onChange={setHorizon} options={[{ id: 'short', label: 'Short' }, { id: 'long', label: 'Long' }]} ariaLabel="Horizon" />
        </Field>
        <Field label="Type">
          <Seg value={type} onChange={setType} options={[{ id: 'numeric', label: 'Number' }, { id: 'checklist', label: 'Checklist' }]} ariaLabel="Type" />
        </Field>
      </div>
      {type === 'numeric' ? (
        <>
          <div className="lf-goal-nums">
            <Field label="Start">
              <input className="input" inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} aria-invalid={bad(start)} />
            </Field>
            <Field label="Now">
              <input className="input" inputMode="decimal" value={cur} onChange={(e) => setCur(e.target.value)} aria-invalid={bad(cur)} />
            </Field>
            <Field label="Target">
              <input className="input" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} aria-invalid={bad(target)} />
            </Field>
            <Field label="Unit">
              <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={16} />
            </Field>
          </div>
          {(numErr || spanNote) && (
            <div className={numErr ? 'field-error' : 'tiny faint'} role={numErr ? 'alert' : undefined} style={{ marginTop: -6, marginBottom: 12 }}>
              {numErr ?? spanNote}
            </div>
          )}
        </>
      ) : null}
      <div className="field">
        <label>Milestones</label>
        {ms.map((m) => (
          <div key={m.id} className="row lf-ms">
            <button type="button" className={cls('status-btn', m.done && 'completed')} style={{ '--accent': MODULE.goals.c } as CSSProperties} onClick={() => setMs(ms.map((x) => (x.id === m.id ? { ...x, done: !x.done } : x)))} aria-label={m.done ? `Mark “${m.title}” not done` : `Mark “${m.title}” done`} aria-pressed={m.done}>
              <SpringCheck on={m.done} size={16} />
            </button>
            <span className={cls('grow', m.done && 'lf-done-text')}>{m.title}</span>
            <button type="button" className="icon-btn sm" onClick={() => setMs(ms.filter((x) => x.id !== m.id))} aria-label={`Remove milestone ${m.title}`}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        <div className="row">
          <input
            className="input"
            value={newMs}
            onChange={(e) => setNewMs(e.target.value)}
            placeholder="Add milestone"
            maxLength={120}
            aria-label="New milestone"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addMs();
              }
            }}
          />
          <button type="button" className="icon-btn" disabled={!newMs.trim()} onClick={addMs} aria-label="Add milestone">
            <Plus size={18} />
          </button>
        </div>
      </div>
      <Field label="Target date">
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <button className="btn block gold" disabled={!title.trim() || Boolean(numErr)} onClick={() => save()}>
        Save goal
      </button>
      {g && (
        <div className="lf-goal-actions mt-8">
          <button className="btn secondary sm" onClick={() => save('achieved')}>
            <Flag size={14} aria-hidden /> Achieved
          </button>
          <button className="btn secondary sm" onClick={() => save(g.status === 'paused' ? 'active' : 'paused')}>
            {g.status === 'paused' ? 'Resume' : 'Pause'}
          </button>
          <button
            className="btn danger sm"
            onClick={async () => {
              if (await confirmDialog({ title: 'Delete goal?', body: 'You can undo right after.', danger: true, confirm: 'Delete' })) {
                const id = g.id;
                remove('goals', id);
                toast('Goal deleted', { action: { label: 'Undo', run: () => void restore('goals', id) } });
                onClose();
              }
            }}
          >
            Delete
          </button>
        </div>
      )}
    </Sheet>
  );
}

/* ─── Tasks ─── */
const PRIORITY = [
  { color: '', label: '' },
  { color: STATUS.danger, label: 'Priority 1' },
  { color: MODULE.expense.c, label: 'Priority 2' },
  { color: MODULE.gold.c, label: 'Priority 3' },
  { color: MODULE.neutral.c, label: 'Priority 4' },
];
export function TasksScreen() {
  const today = useToday();
  const ready = useStoreReady();
  const tasks = useTable('tasks');
  const [edit, setEdit] = useState<Task | 'new' | null>(null);
  const [quick, setQuick] = useState('');
  const [showDone, setShowDone] = useState(false);
  const [doneLimit, setDoneLimit] = useState(30);
  const open = useMemo(() => tasks.filter((t) => !t.completed_at).sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || a.priority - b.priority), [tasks]);
  const done = useMemo(() => tasks.filter((t) => t.completed_at).sort((a, b) => (a.completed_at! < b.completed_at! ? 1 : -1)), [tasks]);
  const complete = (t: Task, target?: EventTarget) => {
    completeTask(t, today); // D-07: a recurring task spawns its next occurrence with a deterministic id
    if (target) sparkFrom(target);
    haptic('success');
    toast(t.recurrence !== 'none' ? 'Done · next one scheduled' : 'Task done', {
      action: {
        label: 'Undo',
        run: () => {
          const cur = store.get('tasks', t.id);
          if (cur) reopenTask(cur);
        },
      },
    });
  };
  const groups: [string, Task[], string?][] = [
    ['Overdue', open.filter((t) => t.due_date && t.due_date < today), 'is-overdue'],
    ['Today', open.filter((t) => t.due_date === today)],
    ['Upcoming', open.filter((t) => t.due_date && t.due_date > today)],
    ['Someday', open.filter((t) => !t.due_date)],
  ];
  const todayN = groups[1][1].length;
  const overdueN = groups[0][1].length;
  return (
    <div className="screen sub lf-screen" style={{ '--accent': MODULE.tasks.c } as CSSProperties}>
      <SubHeader
        title="Tasks"
        onBack={() => back()}
        right={
          <button className="icon-btn accent" onClick={() => setEdit('new')} aria-label="New task">
            <Plus size={20} />
          </button>
        }
      />
      <form
        className="lf-quick"
        onSubmit={(e) => {
          e.preventDefault();
          if (!quick.trim()) return;
          store.put('tasks', { id: uid('tk_'), title: quick.trim(), notes: null, priority: 3, due_date: today, recurrence: 'none', subtasks: [], reminder_at: null, completed_at: null });
          setQuick('');
          haptic();
        }}
      >
        <input className="input" value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="Add a task for today…" maxLength={200} aria-label="New task for today" />
        <button className="icon-btn accent" aria-label="Add task" disabled={!quick.trim()}>
          <Plus size={20} />
        </button>
      </form>
      {ready && open.length > 0 && (
        <div className="lf-task-summary" aria-live="polite">
          <span className="chip ghost">
            <span className="num">{todayN}</span> today
          </span>
          {overdueN > 0 && (
            <span className="chip lf-chip-warn">
              <span className="num">{overdueN}</span> carried over
            </span>
          )}
          <span className="chip ghost">
            <span className="num">{open.length}</span> open
          </span>
        </div>
      )}
      {!ready && <Skeleton h={120} r={20} />}
      {ready && open.length === 0 && <Empty icon={<ListTodo />} title="All clear" body="Nothing pending. Enjoy the space." />}
      {groups.map(([label, list, mod]) =>
        list.length ? (
          <Section key={label} title={label}>
            <div className={cls('list lf-tasks', mod)}>
              {list.map((t) => (
                <div key={t.id} className="list-item lf-task">
                  <button type="button" className="status-btn lf-task-check" style={{ '--accent': PRIORITY[t.priority].color } as CSSProperties} onClick={(e) => complete(t, e.currentTarget)} aria-label={`Complete ${t.title}, ${PRIORITY[t.priority].label}`}>
                    <SpringCheck on={false} size={16} />
                  </button>
                  <button type="button" className="grow lf-plain lf-min0" onClick={() => setEdit(t)} aria-label={`Edit ${t.title}`}>
                    <span className="title lf-block lf-ellipsis">{t.title}</span>
                    <span className="sub lf-task-sub">
                      <span className={cls(t.due_date && t.due_date < today && 'lf-warn')}>{t.due_date ? fmtRelativeDay(t.due_date, today) : 'No date'}</span>
                      {t.recurrence !== 'none' && (
                        <span>
                          <Repeat size={11} aria-hidden /> {t.recurrence}
                        </span>
                      )}
                      {t.subtasks.length > 0 && (
                        <span className="num">
                          {t.subtasks.filter((s) => s.done).length}/{t.subtasks.length}
                        </span>
                      )}
                      {t.reminder_at && (
                        <span>
                          <Bell size={11} aria-hidden /> {instantToHM(t.reminder_at, tz())}
                        </span>
                      )}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </Section>
        ) : null,
      )}
      {done.length > 0 && (
        <Section
          title={`Completed (${done.length})`}
          action={
            <button className="link-btn" onClick={() => setShowDone(!showDone)} aria-expanded={showDone}>
              {showDone ? 'Hide' : 'Show'}
            </button>
          }
        >
          {showDone && (
            <>
              <div className="list">
                {done.slice(0, doneLimit).map((t) => (
                  <div key={t.id} className="list-item lf-task is-done">
                    <button type="button" className="status-btn completed" style={{ '--accent': MODULE.tasks.c } as CSSProperties} onClick={() => reopenTask(t)} aria-label={`Reopen ${t.title}`}>
                      <SpringCheck on size={16} />
                    </button>
                    <div className="grow lf-min0">
                      <div className="title lf-done-text lf-ellipsis">{t.title}</div>
                      <div className="sub">done {fmtShortDate(instantToDate(t.completed_at!, tz()))}</div>
                    </div>
                  </div>
                ))}
              </div>
              {done.length > doneLimit && (
                <button className="btn secondary block mt-8" onClick={() => setDoneLimit(doneLimit + 30)}>
                  Show more ({done.length - doneLimit})
                </button>
              )}
            </>
          )}
        </Section>
      )}
      <TaskSheet task={edit} onClose={() => setEdit(null)} today={today} />
    </div>
  );
}
function TaskSheet({ task, onClose, today }: { task: Task | 'new' | null; onClose: () => void; today: string }) {
  const t = task && task !== 'new' ? task : null;
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [priority, setPriority] = useState<Task['priority']>(3);
  const [due, setDue] = useState('');
  const [rec, setRec] = useState<Task['recurrence']>('none');
  const [subs, setSubs] = useState<Task['subtasks']>([]);
  const [sub, setSub] = useState('');
  const [remind, setRemind] = useState('');
  const [k, setK] = useState('');
  const key = task === 'new' ? 'new' : (t?.id ?? '');
  if (task && k !== key) {
    setK(key);
    setTitle(t?.title ?? '');
    setNotes(t?.notes ?? '');
    setPriority(t?.priority ?? 3);
    setDue(t?.due_date ?? today);
    setRec(t?.recurrence ?? 'none');
    setSubs(t?.subtasks ?? []);
    setRemind(t?.reminder_at ? instantToHM(t.reminder_at, tz()) : ''); // wall-clock time in the user's zone
  }
  const recNoDate = rec !== 'none' && !due;
  const addSub = () => {
    if (!sub.trim()) return;
    setSubs([...subs, { id: uid('st_'), title: sub.trim(), done: false }]);
    setSub('');
  };
  return (
    <Sheet open={Boolean(task)} onClose={onClose} title={t ? 'Task' : 'New task'}>
      <Field label="Title">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      </Field>
      <div className="grid-2">
        <Field label="Due">
          <input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
        <Field label="Reminder" hint={remind && !due ? 'Needs a due date.' : undefined}>
          <input className="input" type="time" value={remind} onChange={(e) => setRemind(e.target.value)} />
        </Field>
      </div>
      <Field label="Priority">
        <Seg value={String(priority) as '1' | '2' | '3' | '4'} onChange={(v) => setPriority(Number(v) as Task['priority'])} options={[{ id: '1', label: 'P1' }, { id: '2', label: 'P2' }, { id: '3', label: 'P3' }, { id: '4', label: 'P4' }]} ariaLabel="Priority" />
      </Field>
      <Field label="Repeat" hint={recNoDate ? 'Repeats count from today when there is no due date.' : undefined}>
        <Seg value={rec} onChange={setRec} options={[{ id: 'none', label: 'Once' }, { id: 'daily', label: 'Daily' }, { id: 'weekly', label: 'Weekly' }, { id: 'monthly', label: 'Monthly' }]} ariaLabel="Repeat" />
      </Field>
      <div className="field">
        <label>Subtasks</label>
        {subs.map((s) => (
          <div key={s.id} className="row lf-ms">
            <button type="button" className={cls('status-btn', s.done && 'completed')} style={{ '--accent': MODULE.tasks.c } as CSSProperties} onClick={() => setSubs(subs.map((x) => (x.id === s.id ? { ...x, done: !x.done } : x)))} aria-label={`${s.done ? 'Uncheck' : 'Check'} ${s.title}`} aria-pressed={s.done}>
              <SpringCheck on={s.done} size={15} />
            </button>
            <span className={cls('grow', s.done && 'lf-done-text')}>{s.title}</span>
            <button type="button" className="icon-btn sm" onClick={() => setSubs(subs.filter((x) => x.id !== s.id))} aria-label={`Remove subtask ${s.title}`}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        <div className="row">
          <input
            className="input"
            value={sub}
            onChange={(e) => setSub(e.target.value)}
            placeholder="Add subtask"
            maxLength={160}
            aria-label="New subtask"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addSub();
              }
            }}
          />
          <button type="button" className="icon-btn" disabled={!sub.trim()} onClick={addSub} aria-label="Add subtask">
            <Plus size={18} />
          </button>
        </div>
      </div>
      <Field label="Notes">
        <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={5000} />
      </Field>
      <div className="row">
        {t && (
          <button
            className="btn danger"
            aria-label="Delete task"
            onClick={() => {
              const id = t.id;
              remove('tasks', id);
              toast('Task deleted', { action: { label: 'Undo', run: () => void restore('tasks', id) } });
              onClose();
            }}
          >
            <Trash2 size={16} />
          </button>
        )}
        <button
          className="btn grow"
          disabled={!title.trim()}
          onClick={() => {
            store.put('tasks', { id: t?.id ?? uid('tk_'), title: title.trim(), notes: notes.trim() || null, priority, due_date: due || null, recurrence: rec, subtasks: subs, reminder_at: remind && due ? zonedToInstant(due, remind, tz()) : null, completed_at: t?.completed_at ?? null });
            toast('Task saved');
            onClose();
          }}
        >
          <CalendarClock size={16} aria-hidden /> Save
        </button>
      </div>
    </Sheet>
  );
}
