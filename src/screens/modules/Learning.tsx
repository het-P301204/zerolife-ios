/* Cybersecurity (sapphire / cyan) and Self-growth (rose-gold / orchid).
   One shared module screen: weekly hero (goal ring only when a goal exists, otherwise neutral), user-managed
   topics (add · edit · colour · icon · weekly target · reorder by drag or buttons · archive / restore), per-topic
   stats, time by topic, history with filters, swipe edit / remove and undo. Archived topics keep their history:
   old logs always resolve their label through `topicLabel` / `resolveTopic`. */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type PointerEvent as RPE } from 'react';
import { Plus, ShieldCheck, Mic, Trash2, Link as LinkIcon, Award, BookMarked, Flame, ChevronUp, ChevronDown, GripVertical, Archive, ArchiveRestore, Pencil, Target, Check, ChevronLeft, Star } from 'lucide-react';
import { useTable, store, useStoreReady } from '../../data/store';
import { remove, restore, setLearningStatus, useSettings, updateSettings, autoComplete, reconcileAuto, isValidDate } from '../../data/actions';
import { useToday } from '../../domain/hooks';
import { minutesBetween, dayStreak, longestDayStreak } from '../../domain/metrics';
import { useTopics, addTopic, updateTopic, archiveTopic, restoreTopic, reorderTopics, resolveTopic, topicLabel, topicStatsAll, TOPIC_NAME_MAX, type TopicStats } from '../../domain/topics';
import { Card, Section, SubHeader, Field, Seg, Empty, Bar, Skeleton } from '../../ui/kit';
import { LuxRing } from '../../ui/ring';
import { GlassIcon } from '../../ui/glass';
import { Bars, Donut } from '../../ui/charts';
import { HistoryList, FilterChips, useAwaitingFirstSync } from '../../ui/history';
import { HoldButton } from '../../ui/controls';
import { MODULE } from '../../ui/tokens';
import { Icon, ICONS } from '../../ui/icons';
import { Sheet, toast, confirmDialog } from '../../ui/overlays';
import { back } from '../../ui/router';
import { openQuickAdd } from '../QuickAdd';
import { addDays, startOfWeek, startOfMonth, fmtShortDate } from '../../lib/date';
import { fmtDuration, uid, isHttpsUrl, cls, haptic, clamp } from '../../lib/util';
import type { LearningLog, GrowthLog, Certification, LearningModule, LearningTopic } from '../../data/tables';
import '../../styles/screens-life.css';

type AnyLog = LearningLog | GrowthLog;

const MOD = {
  cyber: { title: 'Cybersecurity', table: 'learning_logs', Icon: ShieldCheck, record: 'Record learning', empty: 'Checking “Cyber” in your routine counts the day. Add details whenever you like.' },
  growth: { title: 'Self-growth', table: 'growth_logs', Icon: Mic, record: 'Record practice', empty: 'Speak about your day out loud, learn three words, or present one idea to a mirror.' },
} as const;

/** Curated palette: both module families plus a few neutral jewel tones (all readable on obsidian). */
const TOPIC_COLORS: { hex: string; name: string }[] = [
  { hex: '#83C8FF', name: 'Sky' },
  { hex: '#6FA6FF', name: 'Sapphire' },
  { hex: '#8FD4FF', name: 'Cyan' },
  { hex: '#76C7D9', name: 'Teal' },
  { hex: '#A5D2FF', name: 'Ice' },
  { hex: '#F3A2D7', name: 'Orchid' },
  { hex: '#EE9BD3', name: 'Rose' },
  { hex: '#F6C3B3', name: 'Rose gold' },
  { hex: '#D8BBFC', name: 'Lilac' },
  { hex: '#C5A4FF', name: 'Violet' },
  { hex: '#82E3B1', name: 'Mint' },
  { hex: '#E8C98C', name: 'Champagne' },
  { hex: '#FFB57A', name: 'Amber' },
  { hex: '#FF9F86', name: 'Coral' },
];
const TOPIC_ICON_KEYS = ['shield', 'code', 'globe', 'brain', 'idea', 'book', 'books', 'notebook', 'pen', 'feather', 'mic', 'telescope', 'compass', 'grad', 'briefcase', 'scroll', 'star', 'sparkles', 'flame', 'crown', 'trophy', 'timer', 'leaf', 'heart', 'smile', 'music', 'sunrise', 'coffee', 'run', 'walk'].filter((k) => k in ICONS);
const OTHER_COLOR = '#8F8AA0';
const nameKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
/** Stable accessors for HistoryList (no re-sort per render). */
const keyOfLog = (l: AnyLog) => l.id;
const dateOfLog = (l: AnyLog) => l.local_date;
const titleOf = (module: LearningModule, l: AnyLog) => (module === 'cyber' ? (l as LearningLog).topic : (l as GrowthLog).activity);

/* ─── shared stats ─── */
function useModuleStats(logs: AnyLog[], today: string) {
  return useMemo(() => {
    const dates = new Set(logs.map((l) => l.local_date));
    const weeks = Array.from({ length: 12 }, (_, i) => {
      const ws = addDays(startOfWeek(today), (i - 11) * 7);
      return minutesBetween(logs, ws, addDays(ws, 6)) / 60;
    });
    return {
      week: minutesBetween(logs, startOfWeek(today), today),
      month: minutesBetween(logs, startOfMonth(today), today),
      total: minutesBetween(logs, '2000-01-01', today),
      streak: dayStreak(dates, today),
      best: longestDayStreak(dates),
      weeks,
      days30: [...dates].filter((d) => d >= addDays(today, -29) && d <= today).length,
    };
  }, [logs, today]);
}
type ModuleStats = ReturnType<typeof useModuleStats>;

export function CyberScreen() {
  return <LearningModuleScreen module="cyber" />;
}
export function GrowthScreen() {
  return <LearningModuleScreen module="growth" />;
}

function LearningModuleScreen({ module }: { module: LearningModule }) {
  const today = useToday();
  const ready = useStoreReady();
  const s = useSettings();
  const cyberLogs = useTable('learning_logs');
  const growthLogs = useTable('growth_logs');
  const logs: AnyLog[] = module === 'cyber' ? cyberLogs : growthLogs;
  const active = useTopics(module);
  const all = useTopics(module, { includeArchived: true });
  const st = useModuleStats(logs, today);
  const stats = useMemo(() => topicStatsAll(module, logs, today, all), [module, logs, today, all]);
  const m = MOD[module];
  const goal = module === 'cyber' ? (s.learning.cyberWeeklyMin ?? s.learning.weeklyMinutesGoal) : s.learning.growthWeeklyMin;
  const [topicsSheet, setTopicsSheet] = useState<TopicsState>(null);
  const [goalOpen, setGoalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const tone = module;
  const accent = MODULE[tone].c;

  return (
    <div className={cls('screen sub lf-screen', `lf-${module}`)} style={{ '--accent': accent, '--accent-2': MODULE[tone].c2 } as CSSProperties}>
      <SubHeader
        title={m.title}
        onBack={() => back()}
        right={
          <button className="icon-btn accent" onClick={() => openQuickAdd(module)} aria-label={m.record}>
            <Plus size={20} />
          </button>
        }
      />
      {!ready ? (
        <Card lg>
          <Skeleton h={112} r={20} />
          <div style={{ height: 12 }} />
          <Skeleton h={64} />
        </Card>
      ) : (
        <ModuleHero module={module} st={st} goal={goal} onGoal={() => setGoalOpen(true)} />
      )}

      <Section
        title="Topics"
        action={
          <button className="link-btn" onClick={() => setTopicsSheet({ view: 'list' })}>
            Manage
          </button>
        }
      >
        {active.length === 0 ? (
          <Empty icon={<Target />} title="No active topics" action={<button className="btn" onClick={() => setTopicsSheet({ view: 'edit', id: null, direct: true })}>Add a topic</button>} />
        ) : (
          <div className="lf-list">
            {active.map((t) => (
              <TopicRow key={t.id} t={t} st={stats.byTopic.get(t.id)} onOpen={() => setTopicsSheet({ view: 'edit', id: t.id, direct: true })} />
            ))}
            <button type="button" className="lf-row lf-add-row" onClick={() => setTopicsSheet({ view: 'edit', id: null, direct: true })}>
              <span className="lf-add-ico" aria-hidden>
                <Plus size={18} />
              </span>
              <span className="grow">Add topic</span>
            </button>
          </div>
        )}
        {stats.unassigned.sessions > 0 && (
          <p className="tiny faint lf-note">
            {stats.unassigned.sessions} older {stats.unassigned.sessions === 1 ? 'session uses a label' : 'sessions use labels'} that match no topic; they are listed as “Other”.
          </p>
        )}
      </Section>

      <TimeByTopic all={all} stats={stats} />

      {module === 'cyber' && <CyberExtras />}

      <LogHistory module={module} logs={logs} all={all} today={today} onEdit={setEditId} />

      <LogSheet module={module} id={editId} onClose={() => setEditId(null)} />
      <TopicsSheet module={module} state={topicsSheet} setState={setTopicsSheet} stats={stats.byTopic} />
      <GoalSheet module={module} open={goalOpen} onClose={() => setGoalOpen(false)} goal={goal} />
    </div>
  );
}

/* ─── hero: weekly total against the module goal (neutral when there is none) ─── */
function ModuleHero({ module, st, goal, onGoal }: { module: LearningModule; st: ModuleStats; goal: number | null; onGoal: () => void }) {
  const tone = module;
  const met = goal !== null && goal > 0 && st.week >= goal;
  return (
    <Card lg accent={tone} className="lf-hero">
      <div className="lf-hero-main">
        {goal ? (
          <LuxRing value={st.week / goal} tone={met ? 'gold' : tone} size={116} stroke={10} label={`${fmtDuration(st.week)} of ${fmtDuration(goal)} weekly goal`}>
            <span className="lf-ring-num num">{fmtDuration(st.week)}</span>
            <span className="tiny faint num">of {fmtDuration(goal)}</span>
          </LuxRing>
        ) : (
          <div className="lf-neutral" role="group" aria-label={`${fmtDuration(st.week)} this week, no weekly goal`}>
            <GlassIcon icon={MOD[module].Icon} color={tone} size={40} />
            <span className="lf-neutral-num num">{fmtDuration(st.week)}</span>
            <span className="tiny muted">this week</span>
          </div>
        )}
        <div className="lf-hero-stats">
          <HeroStat label="This month" value={fmtDuration(st.month)} />
          <HeroStat
            label="Streak"
            value={
              <>
                <Flame size={14} className="lf-flame" aria-hidden /> {st.streak}d
              </>
            }
          />
          <HeroStat label="Best" value={`${st.best}d`} />
          <button type="button" className={cls('chip lf-goal-chip', met ? 'gold' : goal ? '' : 'ghost')} onClick={onGoal}>
            {met ? <Check size={13} aria-hidden /> : <Target size={13} aria-hidden />}
            {goal ? (met ? 'Weekly goal met' : `Goal ${fmtDuration(goal)} / week`) : 'Set a weekly goal'}
          </button>
        </div>
      </div>
      <div className="lf-hero-chart">
        <Bars values={st.weeks} color={MODULE[tone].c} height={60} target={goal ? goal / 60 : null} format={(v) => `${v.toFixed(1)} h`} />
        <div className="lf-caption tiny faint">
          <span>Hours per week · last 12 weeks</span>
          <span>
            {st.days30}/30 days active · {fmtDuration(st.total)} total
          </span>
        </div>
      </div>
    </Card>
  );
}
const HeroStat = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className="lf-hero-stat">
    <span className="tiny muted">{label}</span>
    <span className="num lf-hero-val">{value}</span>
  </div>
);

/* ─── topic row with neutral or target progress ─── */
function TopicRow({ t, st, onOpen }: { t: LearningTopic; st: TopicStats | undefined; onOpen: () => void }) {
  const week = st?.weekMinutes ?? 0;
  const target = t.weeklyTargetMin;
  const p = st?.targetProgress ?? null;
  const label = target
    ? `${t.name}: ${fmtDuration(week)} of ${fmtDuration(target)} this week${p !== null && p >= 1 ? ', target met' : ''}. Edit topic`
    : `${t.name}: ${fmtDuration(week)} this week, ${st?.streak ?? 0}-day streak. Edit topic`;
  return (
    <button type="button" className="lf-row lf-topic" style={{ '--tc': t.color } as CSSProperties} onClick={onOpen} aria-label={label}>
      <GlassIcon name={t.icon} color={t.color} size={38} />
      <span className="grow lf-topic-body">
        <span className="lf-topic-name">{t.name}</span>
        {target ? (
          <span className="lf-topic-target">
            <Bar value={Math.min(1, p ?? 0)} accent={t.color} height={5} />
            <span className="tiny num lf-topic-of">
              {fmtDuration(week)} / {fmtDuration(target)}
            </span>
          </span>
        ) : (
          <span className="tiny muted">
            {st?.sessions ? `${st.sessions} session${st.sessions === 1 ? '' : 's'} · ${fmtDuration(st.minutes)} total` : 'Nothing logged yet'}
          </span>
        )}
      </span>
      <span className="lf-topic-side">
        {target && p !== null && p >= 1 ? (
          <span className="lf-met" aria-hidden>
            <Check size={14} />
          </span>
        ) : (
          <span className="num lf-topic-week">{fmtDuration(week)}</span>
        )}
        <span className="tiny faint lf-topic-streak">
          <Flame size={11} aria-hidden /> {st?.streak ?? 0}d
        </span>
      </span>
    </button>
  );
}

/* ─── all-time time by topic (archived topics included, labelled) ─── */
function TimeByTopic({ all, stats }: { all: LearningTopic[]; stats: ReturnType<typeof topicStatsAll> }) {
  const parts = useMemo(() => {
    const xs = all
      .map((t) => ({ label: t.archived ? `${t.name} (archived)` : t.name, value: stats.byTopic.get(t.id)?.minutes ?? 0, color: t.color }))
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value);
    if (stats.unassigned.minutes > 0) xs.push({ label: 'Other', value: stats.unassigned.minutes, color: OTHER_COLOR });
    return xs;
  }, [all, stats]);
  const total = parts.reduce((a, p) => a + p.value, 0);
  if (!total) return null;
  return (
    <Section title="Time by topic">
      <Card>
        <div className="lf-donut-row">
          <Donut size={116} stroke={13} parts={parts} center={<div className="num small lf-donut-total">{fmtDuration(total)}</div>} />
          <ul className="grow lf-legend">
            {parts.slice(0, 7).map((p) => (
              <li key={p.label}>
                <span className="legend-dot" style={{ background: p.color }} />
                <span className="small grow lf-ellipsis">{p.label}</span>
                <span className="tiny num muted">{fmtDuration(p.value)}</span>
              </li>
            ))}
            {parts.length > 7 && <li className="tiny faint">+{parts.length - 7} more</li>}
          </ul>
        </div>
      </Card>
    </Section>
  );
}

/* ─── history (learning or growth logs): tap or swipe → edit, swipe → remove with Undo ─── */
function LogHistory({ module, logs, all, today, onEdit }: { module: LearningModule; logs: AnyLog[]; all: LearningTopic[]; today: string; onEdit: (id: string) => void }) {
  const [filter, setFilter] = useState<string | null>(null);
  const awaiting = useAwaitingFirstSync();
  const m = MOD[module];
  const table = m.table;
  const resolved = useMemo(() => {
    const cache = new Map<string, LearningTopic | null>();
    const out = new Map<string, LearningTopic | null>();
    for (const l of logs) {
      let t = cache.get(l.category);
      if (t === undefined) cache.set(l.category, (t = resolveTopic(module, l.category, all)));
      out.set(l.id, t);
    }
    return out;
  }, [logs, all, module]);
  const options = useMemo(() => {
    const used = new Map<string, number>();
    let other = 0;
    for (const l of logs) {
      const t = resolved.get(l.id);
      if (t) used.set(t.id, (used.get(t.id) ?? 0) + 1);
      else other++;
    }
    const opts: { id: string; label: string; color?: string; count?: number }[] = all.filter((t) => used.has(t.id)).map((t) => ({ id: t.id, label: t.archived ? `${t.name} · archived` : t.name, color: t.color, count: used.get(t.id) }));
    if (other) opts.push({ id: '__other', label: 'Other', color: OTHER_COLOR, count: other });
    return opts;
  }, [logs, resolved, all]);
  const fval = filter && options.some((o) => o.id === filter) ? filter : null;
  const list = useMemo(() => {
    const xs = fval === null ? logs : logs.filter((l) => (resolved.get(l.id)?.id ?? '__other') === fval);
    // newest entry first within a day (HistoryList keeps this order inside each date group)
    return [...xs].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  }, [logs, resolved, fval]);
  return (
    <Section title={module === 'cyber' ? 'Learning history' : 'Practice journal'}>
      {options.length > 1 && (
        <div className="lf-filters">
          <FilterChips value={fval} onChange={setFilter} options={options} allLabel="All" ariaLabel="Filter by topic" />
        </div>
      )}
      <HistoryList
        items={list}
        keyOf={keyOfLog}
        dateOf={dateOfLog}
        today={today}
        group="day"
        pageSize={30}
        loading={awaiting}
        renderRow={(l: AnyLog) => <LogRow module={module} l={l} t={resolved.get(l.id) ?? null} all={all} />}
        labelOf={(l: AnyLog) => titleOf(module, l)}
        onEdit={(l: AnyLog) => onEdit(l.id)}
        onRemove={(l: AnyLog) => remove(table, l.id)}
        onRestore={(l: AnyLog) => {
          restore(table, l.id);
        }}
        removeLabel={module === 'cyber' ? 'Record' : 'Practice'}
        groupMeta={(xs: AnyLog[]) => {
          const mins = xs.reduce((a, x) => a + (x.duration_min ?? 0), 0);
          return mins ? <span className="num">{fmtDuration(mins)}</span> : null;
        }}
        empty={
          <Empty
            icon={<m.Icon />}
            title={fval === null ? 'Nothing recorded yet' : 'Nothing under this topic'}
            body={fval === null ? m.empty : undefined}
            action={fval === null ? <button className="btn lf-accent-btn" onClick={() => openQuickAdd(module)}>{m.record}</button> : <button className="btn secondary" onClick={() => setFilter(null)}>Show all</button>}
          />
        }
      />
    </Section>
  );
}

/** Row body (non-interactive: HistoryList makes the whole row the edit button). */
function LogRow({ module, l, t, all }: { module: LearningModule; l: AnyLog; t: LearningTopic | null; all: LearningTopic[] }) {
  const label = t ? t.name : topicLabel(module, l.category, all);
  const extra = module === 'cyber' ? ((l as LearningLog).status === 'in_progress' ? 'In progress' : null) : (l as GrowthLog).rating ? `${(l as GrowthLog).rating}/5` : null;
  return (
    <span className="lf-log">
      <GlassIcon name={t?.icon ?? (module === 'cyber' ? 'shield' : 'mic')} color={t?.color ?? OTHER_COLOR} size={34} />
      <span className="grow lf-log-body">
        <span className="lf-log-title">{titleOf(module, l)}</span>
        <span className="lf-log-sub">
          {label}
          {t?.archived ? ' · archived' : ''}
          {extra ? ` · ${extra}` : ''}
        </span>
      </span>
      {l.duration_min ? <span className="num lf-log-min">{fmtDuration(l.duration_min)}</span> : null}
    </span>
  );
}

/* ─── edit sheet (all fields; status changes go through setLearningStatus) ─── */
function LogSheet({ module, id, onClose }: { module: LearningModule; id: string | null; onClose: () => void }) {
  const table = MOD[module].table;
  const cyberLogs = useTable('learning_logs');
  const growthLogs = useTable('growth_logs');
  const all = useTopics(module, { includeArchived: true });
  const log: AnyLog | undefined = id ? (module === 'cyber' ? cyberLogs.find((x) => x.id === id) : growthLogs.find((x) => x.id === id)) : undefined;
  const del = () => {
    if (!log) return;
    const rid = log.id;
    remove(table, rid);
    onClose();
    toast(`${module === 'cyber' ? 'Record' : 'Practice'} removed`, { action: { label: 'Undo', run: () => void restore(table, rid) } });
  };
  return (
    <Sheet open={Boolean(id && log)} onClose={onClose} title={module === 'cyber' ? 'Learning record' : 'Practice'}>
      {log && (
        <>
          <LogEditForm key={log.id} module={module} log={log} all={all} onDone={onClose} />
          <div className="mt-8">
            <HoldButton onConfirm={del} block ariaLabel={`Delete ${titleOf(module, log)}`}>
              <Trash2 size={16} aria-hidden /> Hold to delete
            </HoldButton>
          </div>
        </>
      )}
    </Sheet>
  );
}

function LogEditForm({ module, log, all, onDone }: { module: LearningModule; log: AnyLog; all: LearningTopic[]; onDone: () => void }) {
  const isCyber = module === 'cyber';
  const L = log as LearningLog;
  const G = log as GrowthLog;
  const current = resolveTopic(module, log.category, all);
  const pickable = all.filter((t) => !t.archived || t.id === current?.id);
  const [title, setTitle] = useState(isCyber ? L.topic : G.activity);
  const [cat, setCat] = useState(current?.id ?? log.category);
  const [mins, setMins] = useState(log.duration_min ? String(log.duration_min) : '');
  const [date, setDate] = useState(log.local_date);
  const [status, setStatus] = useState<'completed' | 'in_progress'>(isCyber ? L.status : 'completed');
  const [a, setA] = useState((isCyber ? L.takeaways : G.learned) ?? '');
  const [b, setB] = useState((isCyber ? L.practical : G.reflection) ?? '');
  const [res, setRes] = useState(log.resources ?? '');
  const [notes, setNotes] = useState(log.notes ?? '');
  const [rating, setRating] = useState<number | null>(isCyber ? null : G.rating);
  const minsN = mins.trim() === '' ? null : Number(mins);
  const minsErr = minsN !== null && (!Number.isFinite(minsN) || minsN < 0 || minsN > 1440) ? 'Minutes must be between 0 and 1440.' : null;
  const dateErr = isValidDate(date, { notFuture: true }) ? null : 'Pick a date that is not in the future.';
  const ok = title.trim() && !minsErr && !dateErr;
  const save = () => {
    if (!ok) return;
    const duration_min = minsN && minsN > 0 ? Math.round(minsN) : null;
    const prevDate = log.local_date;
    if (isCyber) {
      store.patch('learning_logs', log.id, { topic: title.trim(), category: cat, duration_min, local_date: date, takeaways: a.trim() || null, practical: b.trim() || null, resources: res.trim() || null, notes: notes.trim() || null });
      if (date !== prevDate) reconcileAuto(prevDate, 'cyber');
      if (status !== L.status) setLearningStatus(log.id, status);
      else if (date !== prevDate && status === 'completed') autoComplete(date, 'cyber');
    } else {
      store.patch('growth_logs', log.id, { activity: title.trim(), category: cat, duration_min, local_date: date, learned: a.trim() || null, reflection: b.trim() || null, resources: res.trim() || null, notes: notes.trim() || null, rating });
      if (date !== prevDate) {
        reconcileAuto(prevDate, 'growth');
        autoComplete(date, 'growth');
      }
    }
    toast('Saved');
    onDone();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Field label={isCyber ? 'Topic' : 'Practice'}>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      </Field>
      <div className="field">
        <label id="lf-area-label">{isCyber ? 'Area' : 'Skill'}</label>
        <div className="pill-tabs lf-pick" role="radiogroup" aria-labelledby="lf-area-label">
          {pickable.map((t) => (
            <button type="button" key={t.id} role="radio" aria-checked={cat === t.id} className={cls('chip lf-pick-chip', cat === t.id ? 'on' : 'ghost')} style={cat === t.id ? ({ '--tc': t.color } as CSSProperties) : undefined} onClick={() => setCat(t.id)}>
              {t.name}
              {t.archived ? ' · archived' : ''}
            </button>
          ))}
          {!current && (
            <button type="button" role="radio" aria-checked={cat === log.category} className={cls('chip lf-pick-chip', cat === log.category ? 'on' : 'ghost')} onClick={() => setCat(log.category)}>
              {log.category || 'Other'}
            </button>
          )}
        </div>
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="lf-mins">Minutes</label>
          <input id="lf-mins" className="input" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} aria-invalid={Boolean(minsErr)} aria-describedby={minsErr ? 'lf-mins-err' : undefined} />
          {minsErr && (
            <div id="lf-mins-err" className="field-error">
              {minsErr}
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="lf-date">Date</label>
          <input id="lf-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={Boolean(dateErr)} aria-describedby={dateErr ? 'lf-date-err' : undefined} />
          {dateErr && (
            <div id="lf-date-err" className="field-error">
              {dateErr}
            </div>
          )}
        </div>
      </div>
      {isCyber && (
        <Field label="Status">
          <Seg value={status} onChange={setStatus} options={[{ id: 'completed', label: 'Completed' }, { id: 'in_progress', label: 'In progress' }]} />
        </Field>
      )}
      <Field label={isCyber ? 'Key takeaways' : 'Learned'}>
        <textarea className="textarea" value={a} onChange={(e) => setA(e.target.value)} maxLength={4000} />
      </Field>
      <Field label={isCyber ? 'Practical' : 'Reflection'}>
        {isCyber ? <input className="input" value={b} onChange={(e) => setB(e.target.value)} maxLength={500} /> : <textarea className="textarea" value={b} onChange={(e) => setB(e.target.value)} maxLength={4000} />}
      </Field>
      <Field label="Resources">
        <input className="input" value={res} onChange={(e) => setRes(e.target.value)} maxLength={500} />
      </Field>
      <Field label="Notes">
        <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={8000} />
      </Field>
      {!isCyber && (
        <div className="field">
          <label id="lf-rate-label">Rating</label>
          <div className="row lf-stars" role="radiogroup" aria-labelledby="lf-rate-label">
            {[1, 2, 3, 4, 5].map((n) => (
              <button type="button" key={n} role="radio" aria-checked={rating === n} className={cls('lf-star', rating !== null && n <= rating && 'on')} onClick={() => setRating(rating === n ? null : n)} aria-label={`${n} of 5`}>
                <Star size={22} fill={rating !== null && n <= rating ? 'currentColor' : 'none'} />
              </button>
            ))}
          </div>
        </div>
      )}
      <button className="btn block lf-accent-btn" disabled={!ok}>
        Save changes
      </button>
    </form>
  );
}

/* ─── weekly goal for the module (null = neutral display) ─── */
function GoalSheet({ module, open, onClose, goal }: { module: LearningModule; open: boolean; onClose: () => void; goal: number | null }) {
  const [v, setV] = useState('');
  const [was, setWas] = useState(false);
  if (open !== was) {
    setWas(open);
    if (open) setV(goal ? String(goal) : '');
  }
  const n = v.trim() === '' ? null : Number(v);
  const err = n !== null && (!Number.isFinite(n) || n < 10 || n > 5000) ? 'Choose between 10 and 5000 minutes, or leave it empty.' : null;
  const commit = (val: number | null) => {
    updateSettings((s) => ({ learning: module === 'cyber' ? { ...s.learning, cyberWeeklyMin: val, ...(val === null ? { weeklyMinutesGoal: null } : {}) } : { ...s.learning, growthWeeklyMin: val } }));
    toast(val === null ? 'Weekly goal cleared' : 'Weekly goal saved');
    onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title="Weekly goal">
      <div className="field">
        <label htmlFor="lf-goal">Minutes per week</label>
        <input id="lf-goal" className="input" inputMode="numeric" value={v} onChange={(e) => setV(e.target.value)} placeholder="e.g. 180" aria-invalid={Boolean(err)} aria-describedby="lf-goal-hint" />
        <div id="lf-goal-hint" className={err ? 'field-error' : 'tiny faint'}>
          {err ?? 'Without a goal, the week shows your minutes and streak, never a percentage.'}
        </div>
      </div>
      <div className="row">
        {goal !== null && (
          <button className="btn secondary" onClick={() => commit(null)}>
            No goal
          </button>
        )}
        <button className="btn grow lf-accent-btn" disabled={Boolean(err) || n === null} onClick={() => n !== null && commit(Math.round(n))}>
          Save goal
        </button>
      </div>
    </Sheet>
  );
}

/* ─── topic management: list (reorder · archive · restore) and editor, in one sheet ─── */
type TopicsState = { view: 'list' } | { view: 'edit'; id: string | null; direct: boolean } | null;
function TopicsSheet({ module, state, setState, stats }: { module: LearningModule; state: TopicsState; setState: (s: TopicsState) => void; stats: Map<string, TopicStats> }) {
  const all = useTopics(module, { includeArchived: true });
  const active = all.filter((t) => !t.archived);
  const archived = all.filter((t) => t.archived);
  const close = () => setState(null);
  const editing = state?.view === 'edit' ? state : null;
  const topic = editing?.id ? (all.find((t) => t.id === editing.id) ?? null) : null;
  const doneEditing = () => (editing?.direct ? close() : setState({ view: 'list' }));
  const doRestore = (t: LearningTopic) => {
    try {
      restoreTopic(t.id);
      toast(`${t.name} restored`);
    } catch (e) {
      toast(errText(e), { kind: 'err' });
    }
  };
  const title = editing ? (topic ? 'Edit topic' : 'New topic') : `${MOD[module].title} topics`;
  return (
    <Sheet open={Boolean(state)} onClose={close} title={title}>
      {editing ? (
        <>
          {!editing.direct && (
            <button type="button" className="link-btn lf-back" onClick={() => setState({ view: 'list' })}>
              <ChevronLeft size={16} aria-hidden /> All topics
            </button>
          )}
          <TopicEditor key={editing.id ?? 'new'} module={module} topic={topic} active={active} onDone={doneEditing} />
        </>
      ) : (
        <>
          <p className="tiny faint lf-hint">Drag the handle to reorder, or use the arrows. Archiving keeps every past record.</p>
          <ReorderList module={module} topics={active} onEdit={(id) => setState({ view: 'edit', id, direct: false })} />
          <button className="btn secondary block mt-16" onClick={() => setState({ view: 'edit', id: null, direct: false })}>
            <Plus size={16} /> Add topic
          </button>
          {archived.length > 0 && (
            <>
              <h3 className="h-section lf-sub-h">Archived</h3>
              <div className="lf-list">
                {archived.map((t) => {
                  const n = stats.get(t.id)?.sessions ?? 0;
                  return (
                    <div key={t.id} className="lf-row is-archived">
                      <GlassIcon name={t.icon} color={t.color} size={34} />
                      <span className="grow lf-topic-body">
                        <span className="lf-topic-name">{t.name}</span>
                        <span className="tiny muted">{n ? `${n} record${n === 1 ? '' : 's'} kept` : 'No records'}</span>
                      </span>
                      <button type="button" className="btn secondary sm" onClick={() => doRestore(t)} aria-label={`Restore ${t.name}`}>
                        <ArchiveRestore size={15} aria-hidden /> Restore
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </Sheet>
  );
}

const ROW_GAP = 8;
function ReorderList({ module, topics, onEdit }: { module: LearningModule; topics: LearningTopic[]; onEdit: (id: string) => void }) {
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; dy: number; h: number } | null>(null);
  const [settling, setSettling] = useState(false);
  const [announce, setAnnounce] = useState('');
  const startY = useRef(0);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const ids = topics.map((t) => t.id);
  useEffect(() => {
    if (!settling) return;
    const r = requestAnimationFrame(() => setSettling(false)); // one frame without transitions after a drop
    return () => cancelAnimationFrame(r);
  }, [settling]);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= ids.length || from === to) return;
    const next = ids.slice();
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    try {
      reorderTopics(module, next);
      haptic();
      setAnnounce(`${topics[from].name} moved to position ${to + 1} of ${ids.length}`);
    } catch (e) {
      toast(errText(e), { kind: 'err' });
    }
  };
  const onDown = (e: RPE<HTMLElement>, id: string, i: number) => {
    const el = rows.current.get(id);
    if (!el || e.button > 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    startY.current = e.clientY;
    setDrag({ id, from: i, to: i, dy: 0, h: el.offsetHeight + ROW_GAP });
  };
  const onMove = (e: RPE<HTMLElement>) => {
    if (!drag) return;
    const dy = e.clientY - startY.current;
    const to = clamp(Math.round(drag.from + dy / drag.h), 0, ids.length - 1);
    if (to !== drag.to) haptic();
    setDrag({ ...drag, dy, to });
  };
  const onUp = () => {
    if (!drag) return;
    const { from, to } = drag;
    setDrag(null);
    setSettling(true);
    move(from, to);
  };
  const shift = (i: number) => {
    if (!drag || i === drag.from) return 0;
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return -drag.h;
    if (drag.from > drag.to && i >= drag.to && i < drag.from) return drag.h;
    return 0;
  };
  if (!topics.length) return <div className="card flat small muted">No active topics. Add one below or restore an archived topic.</div>;
  return (
    <div className={cls('lf-reorder', drag && 'is-dragging', settling && 'is-settling')}>
      {topics.map((t, i) => {
        const dragging = drag?.id === t.id;
        return (
          <div
            key={t.id}
            ref={(el) => {
              if (el) rows.current.set(t.id, el);
              else rows.current.delete(t.id);
            }}
            className={cls('lf-row lf-reorder-row', dragging && 'is-lifted')}
            style={{ transform: dragging ? `translateY(${drag.dy}px)` : shift(i) ? `translateY(${shift(i)}px)` : undefined }}
          >
            <span className="lf-handle" onPointerDown={(e) => onDown(e, t.id, i)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(null)} aria-hidden title="Drag to reorder">
              <GripVertical size={18} />
            </span>
            <GlassIcon name={t.icon} color={t.color} size={32} />
            <span className="grow lf-topic-body">
              <span className="lf-topic-name">{t.name}</span>
              <span className="tiny muted">{t.weeklyTargetMin ? `Target ${fmtDuration(t.weeklyTargetMin)} / week` : 'No target'}</span>
            </span>
            <button type="button" className="icon-btn sm" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${t.name} up`}>
              <ChevronUp size={17} />
            </button>
            <button type="button" className="icon-btn sm" onClick={() => move(i, i + 1)} disabled={i === topics.length - 1} aria-label={`Move ${t.name} down`}>
              <ChevronDown size={17} />
            </button>
            <button type="button" className="icon-btn sm" onClick={() => onEdit(t.id)} aria-label={`Edit ${t.name}`}>
              <Pencil size={15} />
            </button>
          </div>
        );
      })}
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
    </div>
  );
}

function TopicEditor({ module, topic, active, onDone }: { module: LearningModule; topic: LearningTopic | null; active: LearningTopic[]; onDone: () => void }) {
  const fallbackColor = module === 'cyber' ? MODULE.cyber.c : MODULE.growth.c;
  const [name, setName] = useState(topic?.name ?? '');
  const [color, setColor] = useState(topic?.color ?? fallbackColor);
  const [icon, setIcon] = useState(topic?.icon ?? (module === 'cyber' ? 'shield' : 'mic'));
  const [target, setTarget] = useState(topic?.weeklyTargetMin ? String(topic.weeklyTargetMin) : '');
  const [err, setErr] = useState<string | null>(null);
  const clean = name.trim().replace(/\s+/g, ' ');
  const dup = clean ? active.find((t) => t.id !== topic?.id && nameKey(t.name) === nameKey(clean)) : undefined;
  const nameErr = dup ? `A topic called “${dup.name}” already exists.` : clean.length > TOPIC_NAME_MAX ? `Keep the name under ${TOPIC_NAME_MAX} characters.` : null;
  const tN = target.trim() === '' ? null : Number(target);
  const targetErr = tN !== null && (!Number.isFinite(tN) || tN < 1 || tN > 10080) ? 'Use 1–10080 minutes, or leave it empty for no target.' : null;
  const colors = TOPIC_COLORS.some((c) => c.hex.toLowerCase() === color.toLowerCase()) ? TOPIC_COLORS : [{ hex: color, name: 'Current' }, ...TOPIC_COLORS];
  const save = () => {
    if (!clean || nameErr || targetErr) return;
    try {
      if (topic) updateTopic(topic.id, { name: clean, color, icon, weeklyTargetMin: tN === null ? null : Math.round(tN) });
      else addTopic(module, { name: clean, color, icon, weeklyTargetMin: tN === null ? null : Math.round(tN) });
      toast(topic ? 'Topic saved' : 'Topic added');
      onDone();
    } catch (e) {
      setErr(errText(e)); // e.g. a duplicate created on another device meanwhile
    }
  };
  const archive = async () => {
    if (!topic) return;
    if (!(await confirmDialog({ title: `Archive “${topic.name}”?`, body: 'It leaves the pickers. Past records keep this name, and you can restore it any time.', confirm: 'Archive' }))) return;
    try {
      archiveTopic(topic.id);
      toast(`${topic.name} archived`, { action: { label: 'Undo', run: () => { try { restoreTopic(topic.id); } catch (e) { toast(errText(e), { kind: 'err' }); } } } });
      onDone();
    } catch (e) {
      setErr(errText(e));
    }
  };
  const shownErr = nameErr ?? err;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="lf-preview" style={{ '--tc': color } as CSSProperties} aria-hidden>
        <GlassIcon name={icon} color={color} size={44} />
        <span className="lf-preview-name">{clean || 'Topic name'}</span>
      </div>
      <div className="field">
        <label htmlFor="lf-topic-name">Name</label>
        <input
          id="lf-topic-name"
          className="input"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setErr(null);
          }}
          maxLength={TOPIC_NAME_MAX + 10}
          aria-invalid={Boolean(shownErr)}
          aria-describedby={shownErr ? 'lf-topic-err' : undefined}
          autoFocus={!topic}
        />
        {shownErr && (
          <div id="lf-topic-err" className="field-error" role="alert">
            {shownErr}
          </div>
        )}
      </div>
      <div className="field">
        <label id="lf-col-label">Colour</label>
        <div className="lf-swatches" role="radiogroup" aria-labelledby="lf-col-label">
          {colors.map((c) => (
            <button type="button" key={c.hex} role="radio" aria-checked={color.toLowerCase() === c.hex.toLowerCase()} aria-label={c.name} className={cls('lf-swatch', color.toLowerCase() === c.hex.toLowerCase() && 'on')} style={{ '--sw': c.hex } as CSSProperties} onClick={() => setColor(c.hex)}>
              <span aria-hidden />
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label id="lf-icon-label">Icon</label>
        <div className="lf-icons" role="radiogroup" aria-labelledby="lf-icon-label">
          {(TOPIC_ICON_KEYS.includes(icon) ? TOPIC_ICON_KEYS : [icon, ...TOPIC_ICON_KEYS]).map((k) => (
            <button type="button" key={k} role="radio" aria-checked={icon === k} aria-label={k} className={cls('lf-icon-opt', icon === k && 'on')} style={{ '--tc': color } as CSSProperties} onClick={() => setIcon(k)}>
              <Icon name={k} size={19} />
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor="lf-topic-target">Weekly target (minutes, optional)</label>
        <input id="lf-topic-target" className="input" inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="No target" aria-invalid={Boolean(targetErr)} aria-describedby="lf-target-hint" />
        <div id="lf-target-hint" className={targetErr ? 'field-error' : 'tiny faint'}>
          {targetErr ?? 'Without a target the topic shows minutes and a streak, never a percentage.'}
        </div>
      </div>
      <div className="row">
        {topic && (
          <button type="button" className="btn secondary" onClick={archive}>
            <Archive size={16} /> Archive
          </button>
        )}
        <button className="btn grow lf-accent-btn" disabled={!clean || Boolean(nameErr) || Boolean(targetErr)}>
          {topic ? 'Save topic' : 'Add topic'}
        </button>
      </div>
    </form>
  );
}

/* ─── cybersecurity extras: certifications and the resource library ─── */
function CyberExtras() {
  const resources = useTable('learning_resources');
  const certs = useTable('certifications');
  const all = useTopics('cyber', { includeArchived: true });
  const [resOpen, setResOpen] = useState(false);
  const [certOpen, setCertOpen] = useState<Certification | 'new' | null>(null);
  return (
    <>
      <Section title="Certifications" action={<button className="link-btn" onClick={() => setCertOpen('new')}>+ Add</button>}>
        {certs.length === 0 ? (
          <div className="card flat small muted">Track certifications you're preparing for (e.g. ISO 27001 Lead Auditor) with progress and target dates.</div>
        ) : (
          <div className="col lf-gap-8">
            {certs.map((c) => (
              <Card key={c.id} onClick={() => setCertOpen(c)} accent="gold" ariaLabel={`${c.name}, ${c.progress_pct} percent, ${c.status}`}>
                <div className="row between">
                  <div className="row">
                    <GlassIcon icon={Award} color="gold" size={36} />
                    <div>
                      <div className="lf-strong">{c.name}</div>
                      <div className="tiny muted">
                        {[c.provider, c.target_date ? `target ${fmtShortDate(c.target_date)}` : null, CERT_STATUS[c.status] ?? c.status].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                  </div>
                  <b className="num lf-gold">{c.progress_pct}%</b>
                </div>
                <div className="mt-8">
                  <Bar value={c.progress_pct / 100} accent="var(--gold)" height={5} />
                </div>
              </Card>
            ))}
          </div>
        )}
      </Section>

      <Section title="Resource library" action={<button className="link-btn" onClick={() => setResOpen(true)}>+ Add</button>}>
        {resources.length === 0 ? (
          <div className="card flat small muted">Save courses, TryHackMe rooms, standards and articles to study later.</div>
        ) : (
          <div className="list">
            {resources.map((r) => (
              <div key={r.id} className="list-item">
                <GlassIcon icon={BookMarked} color="cyber" size={34} />
                <div className="grow lf-min0">
                  <div className="title lf-ellipsis">{r.title}</div>
                  <div className="sub">
                    {topicLabel('cyber', r.category, all)}
                    {r.url && isHttpsUrl(r.url) && (
                      <>
                        {' · '}
                        <a href={r.url} target="_blank" rel="noopener noreferrer">
                          <LinkIcon size={11} aria-hidden /> open
                        </a>
                      </>
                    )}
                  </div>
                </div>
                <button
                  className={cls('chip lf-res-chip', r.status === 'done' ? 'mint' : r.status === 'in_progress' ? 'gold' : 'ghost')}
                  onClick={() => store.patch('learning_resources', r.id, { status: r.status === 'todo' ? 'in_progress' : r.status === 'in_progress' ? 'done' : 'todo' })}
                  aria-label={`${r.title}: ${r.status === 'todo' ? 'to do' : r.status === 'in_progress' ? 'studying' : 'done'}. Tap to change`}
                >
                  {r.status === 'todo' ? 'To do' : r.status === 'in_progress' ? 'Studying' : 'Done'}
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>
      <ResourceSheet open={resOpen} onClose={() => setResOpen(false)} />
      <CertSheet cert={certOpen} onClose={() => setCertOpen(null)} />
    </>
  );
}
const CERT_STATUS: Record<string, string> = { planned: 'Planned', studying: 'Studying', scheduled: 'Booked', passed: 'Passed', paused: 'Paused' };

function ResourceSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const topics = useTopics('cyber');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [cat, setCat] = useState('');
  const catId = topics.some((t) => t.id === cat) ? cat : (topics[0]?.id ?? '');
  const urlErr = url.trim() && !isHttpsUrl(url.trim()) ? 'Use a full https:// link.' : null;
  return (
    <Sheet open={open} onClose={onClose} title="Add resource">
      <Field label="Title">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      </Field>
      <div className="field">
        <label htmlFor="lf-res-url">Link (https, optional)</label>
        <input id="lf-res-url" className="input" value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" aria-invalid={Boolean(urlErr)} aria-describedby={urlErr ? 'lf-res-err' : undefined} />
        {urlErr && (
          <div id="lf-res-err" className="field-error">
            {urlErr}
          </div>
        )}
      </div>
      <Field label="Topic">
        <select className="select" value={catId} onChange={(e) => setCat(e.target.value)}>
          {topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </Field>
      <button
        className="btn block lf-accent-btn"
        disabled={!title.trim() || Boolean(urlErr)}
        onClick={() => {
          store.put('learning_resources', { id: uid('lr_'), title: title.trim(), url: url.trim() || null, category: catId, status: 'todo', notes: null });
          setTitle('');
          setUrl('');
          toast('Resource saved');
          onClose();
        }}
      >
        Save
      </button>
    </Sheet>
  );
}

function CertSheet({ cert, onClose }: { cert: Certification | 'new' | null; onClose: () => void }) {
  const c = cert && cert !== 'new' ? cert : null;
  const [name, setName] = useState('');
  const [provider, setProvider] = useState('');
  const [date, setDate] = useState('');
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState<Certification['status']>('studying');
  const [k, setK] = useState('');
  const key = cert === 'new' ? 'new' : (c?.id ?? '');
  if (cert && k !== key) {
    setK(key);
    setName(c?.name ?? '');
    setProvider(c?.provider ?? '');
    setDate(c?.target_date ?? '');
    setProgress(c?.progress_pct ?? 0);
    setStatus(c?.status ?? 'studying');
  }
  return (
    <Sheet open={Boolean(cert)} onClose={onClose} title={c ? 'Certification' : 'New certification'}>
      <Field label="Name">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="ISO/IEC 27001 Lead Auditor" maxLength={160} />
      </Field>
      <div className="grid-2">
        <Field label="Provider">
          <input className="input" value={provider} onChange={(e) => setProvider(e.target.value)} maxLength={80} />
        </Field>
        <Field label="Target date">
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <div className="field">
        <label htmlFor="lf-cert-progress">Progress · {progress}%</label>
        <input id="lf-cert-progress" type="range" min={0} max={100} step={5} value={progress} onChange={(e) => setProgress(Number(e.target.value))} className="lf-range" />
      </div>
      <Field label="Status">
        <Seg value={status} onChange={setStatus} options={[{ id: 'planned', label: 'Planned' }, { id: 'studying', label: 'Studying' }, { id: 'scheduled', label: 'Booked' }, { id: 'passed', label: 'Passed' }]} />
      </Field>
      <div className="row">
        {c && (
          <HoldButton
            onConfirm={() => {
              const id = c.id;
              remove('certifications', id);
              toast('Certification removed', { action: { label: 'Undo', run: () => void restore('certifications', id) } });
              onClose();
            }}
            ariaLabel="Delete certification"
          >
            <Trash2 size={16} aria-hidden />
          </HoldButton>
        )}
        <button
          className="btn grow"
          disabled={!name.trim()}
          onClick={() => {
            store.put('certifications', { id: c?.id ?? uid('ct_'), name: name.trim(), provider: provider.trim() || null, target_date: date || null, progress_pct: status === 'passed' ? 100 : progress, status, notes: c?.notes ?? null });
            toast('Saved');
            onClose();
          }}
        >
          Save
        </button>
      </div>
    </Sheet>
  );
}
