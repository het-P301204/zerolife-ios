/* Weight: lavender dashboard. Goal-mode-aware progress ring (weightStats / weightProgress, D-05),
   a trend chart with the 7-day rolling average, a precision-ruler entry, milestones, body
   measurements and a swipeable weigh-in history with undo. Progress `null` is never shown as 0 or
   100 %: the ring shows why it is empty and how to fix it. */
import { useEffect, useId, useMemo, useState } from 'react';
import { Plus, Ruler as RulerIcon, Target, Camera, Scale, Minus } from 'lucide-react';
import { useTable, store } from '../../data/store';
import { useSettings, updateSettings, logWeight, remove, restore, isValidDate } from '../../data/actions';
import { weightStats, dailyWeights, rollingTrend, sortedWeights } from '../../domain/metrics';
import { useToday } from '../../domain/hooks';
import { Card, Section, SubHeader, Field, Seg, Empty, CountUp, Delta } from '../../ui/kit';
import { LuxRing } from '../../ui/ring';
import { GlassIcon } from '../../ui/glass';
import { StatusMark, Sensitive } from '../../ui/controls';
import { Ruler } from '../../ui/ruler';
import { HistoryList, useAwaitingFirstSync } from '../../ui/history';
import { MODULE } from '../../ui/tokens';
import { motionAllowed } from '../../ui/perf';
import { Sheet, toast } from '../../ui/overlays';
import { back } from '../../ui/router';
import { openQuickAdd } from '../QuickAdd';
import { fmtShortDate, addDays, fmtDateYear, diffDays, fmtRelativeDay } from '../../lib/date';
import { fmtNum, pct, uid, cls, haptic } from '../../lib/util';
import { saveAttachment } from '../../data/files';
import type { BodyMeasurement, WeightLog, WeightMode } from '../../data/tables';
import { AttachmentImage } from './shared';
import '../../styles/screens-insights.css';

type Range = '30' | '90' | '365' | 'all';
const keyOfLog = (l: WeightLog) => l.id;
const dateOfLog = (l: WeightLog) => l.local_date;
const keyOfMeasure = (m: BodyMeasurement) => m.id;
const dateOfMeasure = (m: BodyMeasurement) => m.local_date;
const numOf = (x: string) => {
  const n = Number(String(x).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};
const r1 = (v: number) => Math.round(v * 10) / 10;

export function WeightScreen() {
  const s = useSettings();
  const today = useToday();
  const logs = useTable('weight_logs');
  const measures = useTable('body_measurements');
  const syncing = useAwaitingFirstSync();
  const masked = s.privacy.maskInApp;
  const mode = s.weightGoal.mode;
  const good: 'up' | 'down' | 'none' = mode === 'loss' ? 'down' : mode === 'gain' ? 'up' : 'none';
  const [range, setRange] = useState<Range>('90');
  const [goalOpen, setGoalOpen] = useState(false);
  const [measOpen, setMeasOpen] = useState(false);
  const [editL, setEditL] = useState<WeightLog | null>(null);

  const st = useMemo(() => weightStats(logs, s.weightGoal, today), [logs, s.weightGoal, today]);
  const daily = useMemo(() => dailyWeights(logs), [logs]);
  const rolling = useMemo(() => rollingTrend(daily), [daily]);
  const cutoff = range === 'all' ? '' : addDays(today, -Number(range));
  const pts = useMemo(() => daily.filter((p) => p.date >= cutoff), [daily, cutoff]);
  const avg = useMemo(() => rolling.filter((p) => p.date >= cutoff), [rolling, cutoff]);
  // Pace from the smoothed trend over the last ~4 weeks (needs at least two weeks of span).
  const pace = useMemo(() => {
    const last = rolling.at(-1);
    if (!last) return null;
    const from = addDays(last.date, -28);
    const first = rolling.find((p) => p.date >= from);
    if (!first) return null;
    const span = diffDays(last.date, first.date);
    return span >= 14 ? ((last.kg - first.kg) / span) * 7 : null;
  }, [rolling]);
  const history = useMemo(() => sortedWeights(logs).reverse(), [logs]);
  const deltas = useMemo(() => {
    const m = new Map<string, number | null>();
    history.forEach((l, i) => m.set(l.id, history[i + 1] ? Number(l.weight_kg) - Number(history[i + 1].weight_kg) : null));
    return m;
  }, [history]);
  const milestones = useMemo(() => {
    if (st.start === null || st.target === null || mode === 'maintain' || st.progress === null) return [];
    const total = Math.abs(st.start - st.target);
    return [0.25, 0.5, 0.75, 1].map((f) => ({ f, kg: mode === 'loss' ? st.start! - total * f : st.start! + total * f, hit: (st.progress ?? 0) >= f - 1e-9 }));
  }, [st, mode]);

  /* why the ring is empty (never 0 % or 100 % for a missing goal) */
  const emptyReason: null | 'noLogs' | 'noGoal' | 'span' = st.progress !== null ? null : st.current === null ? 'noLogs' : st.target === null || (mode !== 'maintain' && st.start === null) ? 'noGoal' : 'span';
  const reached = st.progress !== null && st.progress >= 1 - 1e-9 && mode !== 'maintain';
  const change = (() => {
    if (st.current === null) return null;
    if (mode === 'maintain') {
      if (st.target === null) return null;
      const off = st.current - st.target;
      const inBand = Math.abs(off) <= 2;
      return { text: Math.abs(off) < 0.05 ? 'On target' : `${fmtNum(Math.abs(off), 1)} kg ${off > 0 ? 'above' : 'below'} target${inBand ? ' · within ±2 kg' : ''}`, tone: inBand ? 'good' : 'bad' };
    }
    if (st.change === null || Math.abs(st.change) < 0.05) return { text: 'No change since start', tone: 'neutral' };
    const down = st.change < 0;
    const isGood = mode === 'loss' ? down : !down;
    return { text: `${down ? 'Down' : 'Up'} ${fmtNum(Math.abs(st.change), 1)} kg since start`, tone: isGood ? 'good' : 'bad' };
  })();
  const sincePrev = st.current !== null && st.prev !== null ? st.current - st.prev : null;
  const seed = st.current ?? st.target ?? 70;

  return (
    <div className="screen sub">
      <SubHeader title="Weight" onBack={() => back()} right={<button className="icon-btn" onClick={() => openQuickAdd('weight')} aria-label="Log weight"><Plus size={20} /></button>} />

      <Card lg accent="weight">
        <div className="w2-head" style={{ marginBottom: 14 }}>
          <GlassIcon icon={Scale} color="weight" size={34} />
          <span className="w2-eyebrow grow">{mode === 'loss' ? 'Losing weight' : mode === 'gain' ? 'Gaining weight' : 'Maintaining'}</span>
          <StatusMark />
        </div>
        <div className="wt-hero">
          <LuxRing
            value={st.progress}
            tone={reached ? 'gold' : 'weight'}
            size={124}
            stroke={11}
            label={st.progress !== null ? `${pct(st.progress)} ${mode === 'maintain' ? 'within the maintain band' : 'toward the weight goal'}` : emptyReason === 'noLogs' ? 'No weigh-ins yet' : 'Weight goal not set up'}
          >
            {st.progress !== null ? (
              <>
                <div className="big-num" style={{ fontSize: 24 }}>
                  <Sensitive label="Goal progress">{pct(st.progress)}</Sensitive>
                </div>
                <div className="tiny muted">{reached ? 'goal reached' : mode === 'maintain' ? 'in band' : 'to goal'}</div>
              </>
            ) : (
              <span className="wt-ring-na">{emptyReason === 'noLogs' ? 'No weigh-ins' : emptyReason === 'span' ? 'Check goal' : 'No goal'}</span>
            )}
          </LuxRing>
          <div style={{ minWidth: 0 }}>
            <div className="h-card">Current</div>
            <div className="wt-cur">
              {st.current !== null ? (
                <Sensitive label="Weight">
                  <CountUp value={st.current} format={(v) => fmtNum(v, 1)} />
                  <span className="unit">kg</span>
                </Sensitive>
              ) : (
                '—'
              )}
            </div>
            {sincePrev !== null && st.prevDate && !masked && <Delta className="mt-8" value={sincePrev} unit=" kg" good={good} suffix={<span className="faint" style={{ fontWeight: 600 }}>&nbsp;since {fmtShortDate(st.prevDate)}</span>} />}
            {change && !masked && <div className={cls('wt-change', `is-${change.tone}`)}>{change.text}</div>}
            <button className="link-btn" onClick={() => setGoalOpen(true)} style={{ paddingLeft: 0 }}>
              <Target size={14} style={{ verticalAlign: -2 }} aria-hidden />{' '}
              {st.target !== null ? (
                <Sensitive label="Target">
                  Goal {fmtNum(st.target, 1)} kg
                </Sensitive>
              ) : (
                'Set goal'
              )}
            </button>
          </div>
        </div>
        {emptyReason && emptyReason !== 'noLogs' && (
          <div className="w2-state mt-16">
            <Target size={18} aria-hidden />
            <span className="grow">{emptyReason === 'span' ? `Your start weight is already ${mode === 'loss' ? 'at or below' : 'at or above'} the target. Update the start or target to track progress.` : 'Set a start and target in goal settings to see progress.'}</span>
            <button className="btn secondary sm" onClick={() => setGoalOpen(true)}>
              {emptyReason === 'span' ? 'Update' : 'Set goal'}
            </button>
          </div>
        )}
        <div className="w2-stats three">
          <Mini label="7-day avg" v={st.weekAvg} masked={masked} />
          <Mini label="30-day avg" v={st.monthAvg} masked={masked} />
          <div className="w2-stat">
            <b>{pace === null ? '—' : masked ? <span className="masked-val">••••</span> : `${pace > 0 ? '+' : pace < 0 ? '−' : ''}${fmtNum(Math.abs(pace), 1)}`}</b>
            <span>kg / week</span>
          </div>
        </div>
        {mode !== 'maintain' && st.remaining !== null && st.progress !== null && !reached && !masked && <p className="w2-note" style={{ margin: '10px 0 0' }}>{fmtNum(st.remaining, 1)} kg to go{pace !== null && ((mode === 'loss' && pace < -0.05) || (mode === 'gain' && pace > 0.05)) ? `, about ${Math.ceil(st.remaining / Math.abs(pace))} weeks at the current pace` : ''}.</p>}
      </Card>

      <Section title="Log weight">
        <Card>
          <QuickLog seed={seed} last={st.current} lastDate={st.currentDate} today={today} good={good} />
        </Card>
      </Section>

      <Section title="Trend" action={<Seg value={range} onChange={setRange} ariaLabel="Trend range" options={[{ id: '30', label: '30d' }, { id: '90', label: '90d' }, { id: '365', label: '1y' }, { id: 'all', label: 'All' }]} />}>
        <Card>
          <WeightChart points={pts} avg={avg} target={st.target} masked={masked} />
          {pts.length >= 2 && (
            <div className="wt-chart-cap">
              <span><i style={{ background: `linear-gradient(90deg, ${MODULE.weight.deep}, ${MODULE.weight.c2})` }} />7-day average</span>
              <span><i style={{ background: 'rgba(185,160,255,0.45)' }} />Daily weigh-ins</span>
              {st.target !== null && <span><i style={{ background: '#FFE4AC', opacity: 0.7 }} />Target</span>}
            </div>
          )}
        </Card>
      </Section>

      {milestones.length > 0 && (
        <Section title="Milestones">
          <div className="wt-miles">
            {milestones.map((m) => (
              <div key={m.f} className={cls('wt-mile', m.hit && 'is-hit')} aria-label={`${m.f * 100}% milestone at ${fmtNum(m.kg, 1)} kg${m.hit ? ', reached' : ''}`}>
                <div className="tiny muted">{m.f * 100}%</div>
                <b>{masked ? '••' : fmtNum(m.kg, 1)}</b>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title="History">
        <HistoryList
          items={history}
          keyOf={keyOfLog}
          dateOf={dateOfLog}
          today={today}
          group="month"
          loading={syncing}
          removeLabel="Weigh-in"
          onEdit={setEditL}
          onRemove={(l) => remove('weight_logs', l.id)}
          onRestore={(l) => void restore('weight_logs', l.id)}
          labelOf={(l) => `weigh-in, ${fmtRelativeDay(l.local_date, today)}`}
          groupMeta={(ls) => `${ls.length} ${ls.length === 1 ? 'weigh-in' : 'weigh-ins'}`}
          renderRow={(l) => {
            const d = deltas.get(l.id) ?? null;
            const tone = d === null || Math.abs(d) < 0.05 || good === 'none' ? '' : (d < 0) === (good === 'down') ? 'is-good' : 'is-bad';
            return (
              <>
                <span className="hist-body">
                  <span className="hist-title num" style={{ display: 'block' }}>{masked ? <span className="masked-val">••••</span> : `${fmtNum(Number(l.weight_kg), 2)} kg`}</span>
                  <span className="hist-sub" style={{ display: 'block' }}>
                    {fmtRelativeDay(l.local_date, today) === fmtShortDate(l.local_date) ? fmtDateYear(l.local_date) : fmtRelativeDay(l.local_date, today)}
                    {l.note ? ` · ${l.note}` : ''}
                  </span>
                </span>
                {d !== null && Math.abs(d) >= 0.05 && !masked && (
                  <span className={cls('hist-val', tone)} style={{ fontSize: 13 }}>
                    {d > 0 ? '+' : '−'}
                    {fmtNum(Math.abs(d), 1)}
                  </span>
                )}
              </>
            );
          }}
          empty={<Empty icon={<Scale />} title="No weigh-ins yet" body="Log your first weight to start your trend." action={<button className="btn" onClick={() => openQuickAdd('weight')}>Log weight</button>} />}
        />
      </Section>

      <Section title="Body measurements" action={<button className="link-btn" onClick={() => setMeasOpen(true)}>+ Add</button>}>
        <HistoryList
          items={measures}
          keyOf={keyOfMeasure}
          dateOf={dateOfMeasure}
          today={today}
          group="month"
          removeLabel="Measurement"
          onRemove={(m) => remove('body_measurements', m.id)}
          onRestore={(m) => void restore('body_measurements', m.id)}
          labelOf={(m) => `measurement, ${fmtDateYear(m.local_date)}`}
          renderRow={(m) => (
            <>
              <GlassIcon icon={RulerIcon} color="weight" size={36} />
              <span className="hist-body">
                <span className="hist-title" style={{ display: 'block' }}>{fmtDateYear(m.local_date)}</span>
                <span className="hist-sub" style={{ display: 'block' }}>
                  {masked ? 'Hidden' : [m.waist_cm && `waist ${m.waist_cm}`, m.chest_cm && `chest ${m.chest_cm}`, m.arm_cm && `arm ${m.arm_cm}`, m.hips_cm && `hips ${m.hips_cm}`, m.thigh_cm && `thigh ${m.thigh_cm}`, m.neck_cm && `neck ${m.neck_cm}`, m.body_fat_pct && `${m.body_fat_pct}% fat`].filter(Boolean).join(' · ') || 'Photo only'}
                </span>
              </span>
              {m.photo_attachment_id && <AttachmentImage id={m.photo_attachment_id} size={44} />}
            </>
          )}
          empty={<div className="card flat small muted">Optional: waist, chest, arms and private progress photos.</div>}
        />
      </Section>

      <GoalSheet open={goalOpen} onClose={() => setGoalOpen(false)} />
      <MeasureSheet open={measOpen} onClose={() => setMeasOpen(false)} today={today} />
      <WeightEditSheet l={editL} today={today} onClose={() => setEditL(null)} />
    </div>
  );
}

function Mini({ label, v, masked }: { label: string; v: number | null; masked: boolean }) {
  return (
    <div className="w2-stat">
      <b>{v === null ? '—' : masked ? <span className="masked-val">••••</span> : fmtNum(v, 1)}</b>
      <span>{label}</span>
    </div>
  );
}

/* ─── Ruler entry (today); other dates go through Quick Add ─── */
function QuickLog({ seed, last, lastDate, today, good }: { seed: number; last: number | null; lastDate: string | null; today: string; good: 'up' | 'down' | 'none' }) {
  const [kg, setKg] = useState(() => r1(seed).toFixed(1));
  const v = numOf(kg);
  const valid = v >= 20 && v <= 400;
  const rv = valid ? r1(v) : r1(seed);
  const diff = valid && last !== null ? r1(v - last) : null;
  const nudge = (d: number) => setKg(r1((valid ? v : seed) + d).toFixed(1));
  return (
    <div className="wt-log">
      <Ruler value={rv} onChange={(x) => setKg(x.toFixed(1))} min={20} max={400} step={0.1} color="var(--weight)" ariaLabel="Weight in kilograms" unit="kg" />
      <div className="wt-log-row">
        <button type="button" className="icon-btn" onClick={() => nudge(-0.1)} aria-label="Decrease by 0.1 kilograms">
          <Minus size={18} />
        </button>
        <input className="input" inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} aria-label="Weight in kilograms" aria-invalid={!valid} />
        <button type="button" className="icon-btn" onClick={() => nudge(0.1)} aria-label="Increase by 0.1 kilograms">
          <Plus size={18} />
        </button>
        <button
          type="button"
          className="btn grow"
          disabled={!valid}
          onClick={() => {
            try {
              logWeight(today, Math.round(v * 100) / 100);
              haptic('success');
              toast(`Logged ${fmtNum(v, 1)} kg for today`);
            } catch (e) {
              toast(e instanceof Error ? e.message : 'Could not save', { kind: 'err' });
            }
          }}
        >
          Log today
        </button>
      </div>
      <div className="row between tiny muted">
        <span>{diff !== null && lastDate ? <Delta value={diff} unit=" kg" good={good} suffix={<span className="faint" style={{ fontWeight: 600 }}>&nbsp;vs {fmtRelativeDay(lastDate, today).toLowerCase()}</span>} /> : 'Drag the ruler or type a value'}</span>
        <button type="button" className="link-btn" onClick={() => openQuickAdd('weight')}>
          Another date
        </button>
      </div>
    </div>
  );
}

/* ─── Trend chart: daily weigh-ins (faint) + 7-day rolling average (lavender gradient) ─── */
function smooth(pts: readonly (readonly [number, number])[]): string {
  if (!pts.length) return '';
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const dx = (x1 - x0) / 2;
    d += ` C${(x0 + dx).toFixed(1)},${y0.toFixed(1)} ${(x1 - dx).toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}
function WeightChart({ points, avg, target, masked }: { points: { date: string; kg: number }[]; avg: { date: string; kg: number }[]; target: number | null; masked: boolean }) {
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [drawn, setDrawn] = useState(() => !motionAllowed());
  useEffect(() => {
    if (drawn) return;
    const r = requestAnimationFrame(() => setDrawn(true)); // one frame, then a finite CSS transition
    return () => cancelAnimationFrame(r);
  }, [drawn]);
  if (points.length < 2) return <div className="w2-state">Log at least two days in this range to see a trend.</div>;
  const W = 320;
  const H = 184;
  const padL = masked ? 6 : 34;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const ys = [...points.map((p) => p.kg), ...avg.map((p) => p.kg), ...(target !== null ? [target] : [])];
  let min = Math.min(...ys);
  let max = Math.max(...ys);
  if (max - min < 1) {
    const mid = (max + min) / 2;
    min = mid - 0.5;
    max = mid + 0.5;
  }
  const pad = (max - min) * 0.1;
  min -= pad;
  max += pad;
  const d0 = points[0].date;
  const spanDays = Math.max(1, diffDays(points[points.length - 1].date, d0));
  const x = (d: string) => padL + (diffDays(d, d0) / spanDays) * (W - padL - padR);
  const y = (v: number) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
  const raw = points.map((p) => `${x(p.date).toFixed(1)},${y(p.kg).toFixed(1)}`).join(' ');
  const avgPts = avg.map((p) => [x(p.date), y(p.kg)] as const);
  const avgD = smooth(avgPts);
  const [ex, ey] = avgPts[avgPts.length - 1] ?? [x(points[points.length - 1].date), y(points[points.length - 1].kg)];
  const ticks = [max - pad, (max + min) / 2, min + pad];
  const first = points[0];
  const last = points[points.length - 1];
  const lastAvg = avg[avg.length - 1];
  const aria = masked ? `Weight trend over ${points.length} weigh-ins (values hidden)` : `Weight trend over ${points.length} weigh-ins: ${fmtNum(first.kg, 1)} kg on ${fmtShortDate(first.date)} to ${fmtNum(last.kg, 1)} kg on ${fmtShortDate(last.date)}${lastAvg ? `; 7-day average ${fmtNum(lastAvg.kg, 1)} kg` : ''}${target !== null ? `; target ${fmtNum(target, 1)} kg` : ''}.`;
  const showDots = points.length <= 60;
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} style={{ display: 'block', overflow: 'visible' }}>
      <defs>
        <linearGradient id={`wl${gid}`} gradientUnits="userSpaceOnUse" x1={padL} y1="0" x2={W - padR} y2="0">
          <stop offset="0" stopColor={MODULE.weight.deep} />
          <stop offset="0.6" stopColor={MODULE.weight.c} />
          <stop offset="1" stopColor={MODULE.weight.c2} />
        </linearGradient>
        <linearGradient id={`wa${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={MODULE.weight.c} stopOpacity="0.22" />
          <stop offset="1" stopColor={MODULE.weight.c} stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`wg${gid}`}>
          <stop offset="0" stopColor={MODULE.weight.c2} stopOpacity="0.8" />
          <stop offset="1" stopColor={MODULE.weight.c} stopOpacity="0" />
        </radialGradient>
      </defs>
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke="rgba(255,255,255,0.06)" />
          {!masked && (
            <text x={padL - 6} y={y(t) + 3} textAnchor="end" className="wt-axis">
              {fmtNum(t, 1)}
            </text>
          )}
        </g>
      ))}
      {target !== null && target >= min && target <= max && (
        <g>
          <line x1={padL} x2={W - padR} y1={y(target)} y2={y(target)} stroke="#FFE4AC" strokeOpacity="0.6" strokeDasharray="3 5" strokeLinecap="round" />
          <text x={W - padR} y={y(target) - 5} textAnchor="end" className="wt-axis" style={{ fill: '#FFE4AC' }}>
            Target
          </text>
        </g>
      )}
      {avgPts.length > 1 && <path d={`${avgD} L${ex.toFixed(1)},${H - padB} L${avgPts[0][0].toFixed(1)},${H - padB} Z`} fill={`url(#wa${gid})`} style={{ opacity: drawn ? 1 : 0, transition: 'opacity 600ms ease' }} />}
      <polyline points={raw} fill="none" stroke="rgba(185,160,255,0.38)" strokeWidth={1.2} strokeLinejoin="round" />
      {showDots && points.map((p) => <circle key={p.date} cx={x(p.date)} cy={y(p.kg)} r={2.1} fill="rgba(220,205,255,0.75)" />)}
      {avgPts.length > 1 && <path d={avgD} fill="none" stroke={`url(#wl${gid})`} strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray={1} strokeDashoffset={drawn ? 0 : 1} style={{ transition: 'stroke-dashoffset 900ms cubic-bezier(.22,1,.36,1)' }} />}
      <circle className="fx-glow" cx={ex} cy={ey} r={12} fill={`url(#wg${gid})`} style={{ opacity: drawn ? 1 : 0, transition: 'opacity 400ms ease 500ms' }} />
      <circle cx={ex} cy={ey} r={3.8} fill="#fff" stroke={MODULE.weight.c} strokeWidth={2} />
      <text x={padL} y={H - 5} className="wt-axis">{fmtShortDate(first.date)}</text>
      <text x={W - padR} y={H - 5} textAnchor="end" className="wt-axis">{fmtShortDate(last.date)}</text>
    </svg>
  );
}

/* ─── Edit a weigh-in ─── */
function WeightEditSheet({ l, today, onClose }: { l: WeightLog | null; today: string; onClose: () => void }) {
  const [key, setKey] = useState<string | null>(null);
  const [kg, setKg] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  if (l && key !== l.id) {
    setKey(l.id);
    setKg(String(Number(l.weight_kg)));
    setDate(l.local_date);
    setNote(l.note ?? '');
  }
  if (!l && key !== null) setKey(null);
  const v = numOf(kg);
  const valid = v >= 20 && v <= 400;
  const dateOk = isValidDate(date, { notFuture: true });
  return (
    <Sheet open={Boolean(l)} onClose={onClose} title="Edit weigh-in">
      {l && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid || !dateOk) return;
            store.put('weight_logs', { ...l, local_date: date, weight_kg: Math.round(v * 100) / 100, note: note.trim().slice(0, 300) || null });
            haptic('success');
            toast('Weigh-in updated');
            onClose();
          }}
        >
          <div className="grid-2">
            <div className="field">
              <label htmlFor="wt-edit-kg">Weight (kg)</label>
              <input id="wt-edit-kg" className="input" inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} aria-invalid={!valid} />
              {!valid && <div className="field-error" role="alert">Between 20 and 400 kg</div>}
            </div>
            <div className="field">
              <label htmlFor="wt-edit-date">Date</label>
              <input id="wt-edit-date" className="input" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} aria-invalid={!dateOk} />
              {!dateOk && <div className="field-error" role="alert">Choose a date up to today</div>}
            </div>
          </div>
          <Field label="Note">
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" maxLength={300} />
          </Field>
          <button className="btn block" disabled={!valid || !dateOk}>
            Save changes
          </button>
        </form>
      )}
    </Sheet>
  );
}

function GoalSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useSettings();
  const g = s.weightGoal;
  const [mode, setMode] = useState<WeightMode>(g.mode);
  const [start, setStart] = useState(g.startKg !== null ? String(g.startKg) : '');
  const [target, setTarget] = useState(g.targetKg !== null ? String(g.targetKg) : '');
  const [startDate, setStartDate] = useState(g.startDate ?? '');
  const [targetDate, setTargetDate] = useState(g.targetDate ?? '');
  const n = (x: string) => (x.trim() ? Number(x) : null);
  const valid = [n(start), n(target)].every((v) => v === null || (v >= 20 && v <= 400));
  const a = n(start);
  const b = n(target);
  const noSpan = mode !== 'maintain' && a !== null && b !== null && (mode === 'loss' ? a <= b : a >= b);
  const aggressive = (() => {
    if (a === null || b === null || !startDate || !targetDate) return false;
    const weeks = (Date.parse(targetDate) - Date.parse(startDate)) / (7 * 864e5);
    return weeks > 0 && Math.abs(a - b) / weeks > 1;
  })();
  return (
    <Sheet open={open} onClose={onClose} title="Weight goal">
      <Field label="Mode">
        <Seg value={mode} onChange={setMode} options={[{ id: 'loss', label: 'Lose' }, { id: 'gain', label: 'Gain' }, { id: 'maintain', label: 'Maintain' }]} />
      </Field>
      <div className="grid-2">
        <Field label="Starting weight">
          <input className="input" inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Target weight">
          <input className="input" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} />
        </Field>
        <Field label="Goal start">
          <input className="input" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        <Field label="Target date (optional)">
          <input className="input" type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
        </Field>
      </div>
      {mode === 'maintain' && <p className="tiny faint">Maintain counts as on track within ±2 kg of the target.</p>}
      {noSpan && <p className="small" style={{ color: 'var(--warn)' }}>To {mode === 'loss' ? 'lose' : 'gain'} weight, the target should be {mode === 'loss' ? 'below' : 'above'} the starting weight. Progress stays empty until it is.</p>}
      {aggressive && <p className="small" style={{ color: 'var(--expense)' }}>This pace is more than 1 kg per week. A gentler target is usually easier to sustain — consider a later date.</p>}
      <button
        className="btn block"
        disabled={!valid}
        onClick={() => {
          updateSettings({ weightGoal: { mode, startKg: n(start), targetKg: n(target), startDate: startDate || null, targetDate: targetDate || null } });
          toast('Goal saved');
          onClose();
        }}
      >
        Save goal
      </button>
    </Sheet>
  );
}

function MeasureSheet({ open, onClose, today }: { open: boolean; onClose: () => void; today: string }) {
  const [v, setV] = useState<Record<string, string>>({});
  const [date, setDate] = useState(today);
  const [photo, setPhoto] = useState<string | null>(null);
  const f = (k: string) => (v[k]?.trim() ? Number(v[k]) : null);
  const fields: [string, string][] = [
    ['waist_cm', 'Waist (cm)'],
    ['chest_cm', 'Chest (cm)'],
    ['hips_cm', 'Hips (cm)'],
    ['arm_cm', 'Arm (cm)'],
    ['thigh_cm', 'Thigh (cm)'],
    ['neck_cm', 'Neck (cm)'],
    ['body_fat_pct', 'Body fat %'],
  ];
  return (
    <Sheet open={open} onClose={onClose} title="Body measurements">
      <Field label="Date">
        <input className="input" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <div className="grid-2">
        {fields.map(([k, l]) => (
          <Field key={k} label={l}>
            <input className="input" inputMode="decimal" value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
          </Field>
        ))}
      </div>
      <label className="btn secondary block" style={{ marginBottom: 12 }}>
        <Camera size={16} /> {photo ? 'Private photo attached ✓' : 'Add private progress photo'}
        <input
          type="file"
          accept="image/*"
          hidden
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
              setPhoto(await saveAttachment(file, 'photo', date));
            } catch (err) {
              toast((err as Error).message, { kind: 'err' });
            }
          }}
        />
      </label>
      <p className="tiny faint">Photos stay on this device and in your private storage bucket. They are never shown on widgets.</p>
      <button
        className="btn block"
        disabled={!isValidDate(date, { notFuture: true })}
        onClick={() => {
          store.put('body_measurements', { id: uid('bm_'), local_date: date, waist_cm: f('waist_cm'), chest_cm: f('chest_cm'), hips_cm: f('hips_cm'), arm_cm: f('arm_cm'), thigh_cm: f('thigh_cm'), neck_cm: f('neck_cm'), body_fat_pct: f('body_fat_pct'), photo_attachment_id: photo, note: null });
          toast('Measurements saved');
          setV({});
          setPhoto(null);
          onClose();
        }}
      >
        Save
      </button>
    </Sheet>
  );
}
