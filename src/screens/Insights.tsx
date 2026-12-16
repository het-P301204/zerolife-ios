/* Insights: precision analytics computed only from real records.
   Denominators are meaningful: eligible days exclude rest, not-applicable and vacation days, today is
   never counted as missed, and an empty denominator shows "—", never 0 %. */
import { useMemo, useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, FileSpreadsheet, Flame, Sunrise, Sunset, CalendarCheck2, Trophy, Gauge } from 'lucide-react';
import { useTable } from '../data/store';
import { useSettings } from '../data/actions';
import { useToday, useRoutineData, useStreaks } from '../domain/hooks';
import { dayActivities, summarize, isVacation, qualifies, consistency, versionFor, scheduledFor, type DaySummary } from '../domain/routine';
import { gymDays, countIn, pagesBetween, spendBetween, byCategory, avgSleep, minutesBetween, waterOn, dailyWeights, kindIds, gymAttendance, gymDayStatus } from '../domain/metrics';
import { useLifeScore, computeLifeScore, LIFE_CATEGORIES, type LifeScore } from '../domain/lifeScore';
import { morningEndMin } from '../domain/windows';
import { Card, Section, Seg, CountUp, Empty, MadeBy, Delta } from '../ui/kit';
import { LuxRing } from '../ui/ring';
import { GlassIcon } from '../ui/glass';
import { StatusMark, Sensitive } from '../ui/controls';
import { Bars, Heatmap, Donut, TrendLine, SegmentedProgress } from '../ui/charts';
import { MODULE, activityColor, type RingTone } from '../ui/tokens';
import { toast } from '../ui/overlays';
import { go } from '../ui/router';
import { exportReport } from '../lib/exporter';
import { addDays, startOfWeek, startOfMonth, endOfMonth, addMonths, rangeDays, fmtShortDate, fmtMonth, fmtMonthShort, weekdayShort, dow, instantToDate, localMinutes } from '../lib/date';
import { formatINR, fmtDuration, pct, round, cls, fmtNum } from '../lib/util';
import { goalProgress } from './modules/Life';
import type { ISODate } from '../data/tables';
import '../styles/screens-insights.css';

type Period = 'week' | 'month' | 'year';
const EMERALD = '111,221,166'; // MODULE.fitness.c

function periodRange(p: Period, offset: number, today: string): { from: string; to: string; label: string } {
  if (p === 'week') {
    const from = addDays(startOfWeek(today), offset * 7);
    const to = addDays(from, 6);
    return { from, to, label: offset === 0 ? 'This week' : `${fmtShortDate(from)} – ${fmtShortDate(to)}` };
  }
  if (p === 'month') {
    const from = addMonths(startOfMonth(today), offset);
    return { from, to: endOfMonth(from), label: fmtMonth(from) };
  }
  const from = `${Number(today.slice(0, 4)) + offset}-01-01`;
  return { from, to: `${from.slice(0, 4)}-12-31`, label: from.slice(0, 4) };
}
const rateText = (r: number | null) => (r === null ? '—' : pct(r));

export default function Insights() {
  const today = useToday();
  const s = useSettings();
  const [period, setPeriod] = useState<Period>('week');
  const [offset, setOffset] = useState(0);
  const r = periodRange(period, offset, today);
  const to = r.to > today ? today : r.to; // never count the future
  const { sorted, vacations, idx, entries, versions } = useRoutineData();
  const { current, longest } = useStreaks(today);
  const workouts = useTable('workouts');
  const weights = useTable('weight_logs');
  const sessions = useTable('reading_sessions');
  const books = useTable('books');
  const expenses = useTable('expenses');
  const cats = useTable('expense_categories');
  const learning = useTable('learning_logs');
  const growth = useTable('growth_logs');
  const sleep = useTable('sleep_logs');
  const water = useTable('water_logs');
  const focus = useTable('focus_sessions');
  const tasks = useTable('tasks');
  const goals = useTable('goals');
  const masked = s.privacy.maskInApp;
  const gymIds = useMemo(() => kindIds(versions, 'gym'), [versions]); // D-23
  const gDays = useMemo(() => gymDays(entries, workouts, gymIds), [entries, workouts, gymIds]);

  /* ─── routine, reading days and per-activity stats (one pass over the period) ─── */
  const routine = useMemo(() => {
    if (r.from > today) return null;
    const pagesByDay = new Map<ISODate, number>();
    for (const x of sessions) if (x.local_date >= r.from && x.local_date <= to) pagesByDay.set(x.local_date, (pagesByDay.get(x.local_date) ?? 0) + x.pages);
    const sums: DaySummary[] = [];
    const perAct = new Map<string, { name: string; icon: string; kind: string; e: number; c: number }>();
    const block = { morning: { e: 0, c: 0 }, evening: { e: 0, c: 0 } };
    const wd = Array.from({ length: 7 }, () => ({ e: 0, c: 0 }));
    const read = { e: 0, c: 0 };
    for (const d of rangeDays(r.from, to)) {
      const acts = dayActivities(d, sorted, vacations, idx);
      sums.push(summarize(d, acts, isVacation(d, vacations), versionFor(d, sorted) !== null));
      for (const a of acts) {
        if (a.status === 'not_applicable') continue;
        const done = a.status === 'completed';
        if (a.kind === 'read') {
          const readDone = done || (pagesByDay.get(d) ?? 0) > 0;
          if (d !== today || readDone) {
            read.e++;
            if (readDone) read.c++;
          }
        }
        if (d === today && !done) continue; // today's open items are not failures yet
        const pa = perAct.get(a.id) ?? { name: a.short, icon: a.icon, kind: a.kind, e: 0, c: 0 };
        pa.e++;
        if (done) pa.c++;
        perAct.set(a.id, pa);
        if (a.block === 'morning' || a.block === 'evening') {
          block[a.block].e++;
          if (done) block[a.block].c++;
        }
        wd[dow(d)].e++;
        if (done) wd[dow(d)].c++;
      }
    }
    const finished = sums.filter((x) => x.date !== today);
    return {
      sums,
      cons: consistency(sums, today), // today contributes completions only
      todaySum: sums.find((x) => x.date === today) ?? null,
      qualifying: finished.filter((x) => qualifies(x, s.streakThreshold)).length,
      counted: finished.filter((x) => x.e > 0).length,
      perfect: finished.filter((x) => x.e > 0 && x.c === x.e).length, // D-17: finished days only
      rest: sums.filter((x) => x.tracked && x.e === 0).length,
      trackedDays: sums.filter((x) => x.tracked).length,
      perAct: [...perAct.values()].sort((a, b) => b.c / (b.e || 1) - a.c / (a.e || 1)),
      block,
      wd,
      read: { ...read, rate: read.e ? read.c / read.e : null },
    };
  }, [r.from, to, today, sorted, vacations, idx, sessions, s.streakThreshold]);

  /* ─── gym attendance (D-06): attended ÷ scheduled non-rest days, today only once attended ─── */
  const gym = useMemo(() => {
    if (r.from > today) return null;
    const isScheduled = (d: string) => scheduledFor(d, sorted, vacations).some((a) => a.kind === 'gym');
    const isRest = (d: string) => {
      const st = gymDayStatus(d, idx, workouts, isScheduled(d), gymIds);
      return st === 'rest' || st === 'sick';
    };
    return gymAttendance(gDays, r.from, to, isScheduled, isRest, today);
  }, [r.from, to, today, sorted, vacations, idx, workouts, gymIds, gDays]);

  /* ─── Personal Life Score ─── */
  const lifeWeek = useLifeScore(period === 'year' ? 'month' : period, Math.max(0, -offset));
  const versionsAll = versions;
  const lifeYear = useMemo(() => {
    if (period !== 'year') return null;
    const morningEnd = morningEndMin(s.office);
    const nowMin = localMinutes(s.timezone) >= morningEnd ? morningEnd : 0;
    const base = { today, nowMin, settings: s, versions: versionsAll, vacations, entries, workouts, readingSessions: sessions, learningLogs: learning, growthLogs: growth };
    const y = Number(r.from.slice(0, 4));
    return {
      current: computeLifeScore({ ...base, from: `${y}-01-01`, to: `${y}-12-31` }),
      previous: computeLifeScore({ ...base, from: `${y - 1}-01-01`, to: `${y - 1}-12-31` }),
    };
  }, [period, r.from, today, s, versionsAll, vacations, entries, workouts, sessions, learning, growth]);
  const life = lifeYear ?? lifeWeek;

  /* ─── modules ─── */
  const mods = useMemo(() => {
    const wPts = dailyWeights(weights).filter((p) => p.date >= r.from && p.date <= to);
    const catEntries = [...byCategory(expenses, r.from, to).entries()];
    const days = r.from > today ? [] : rangeDays(r.from, to);
    return {
      gymCount: countIn(gDays, r.from, to),
      wPts,
      wChange: wPts.length >= 2 ? wPts[wPts.length - 1].kg - wPts[0].kg : null,
      pages: pagesBetween(sessions, r.from, to),
      finished: books.filter((b) => b.status === 'completed' && b.finish_date && b.finish_date >= r.from && b.finish_date <= to),
      spend: spendBetween(expenses, r.from, to),
      catPos: catEntries.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]),
      catNeg: catEntries.filter(([, v]) => v < 0),
      learnMin: minutesBetween(learning, r.from, to),
      growthN: growth.filter((g) => g.local_date >= r.from && g.local_date <= to).length,
      sleepAvg: avgSleep(sleep, r.from, to),
      daysN: days.length,
      waterHit: days.filter((d) => waterOn(water, d) >= s.water.dailyMl).length,
      focusMin: focus.filter((f) => f.kind !== 'break' && f.local_date >= r.from && f.local_date <= to).reduce((a, f) => a + (f.actual_min ?? 0), 0),
      tasksDone: tasks.filter((t) => {
        if (!t.completed_at) return false;
        const d = instantToDate(t.completed_at, s.timezone); // local date, not UTC (D-04)
        return d >= r.from && d <= to;
      }).length,
    };
  }, [weights, expenses, sessions, books, learning, growth, sleep, water, focus, tasks, gDays, r.from, to, today, s.water.dailyMl, s.timezone]);
  const gymTarget = period === 'week' ? s.gym.weeklyTarget : period === 'month' ? s.gym.monthlyTarget : s.gym.monthlyTarget * 12;
  const months = period === 'month' ? 1 : period === 'year' ? 12 : 7 / 30;
  const budget = s.expenses.monthlyBudgetMinor ? Math.round(s.expenses.monthlyBudgetMinor * months) : null;
  const catOf = (id: string) => cats.find((x) => x.id === id);
  const catParts = mods.catPos.slice(0, 6).map(([id, v]) => ({ value: v, color: catOf(id)?.color ?? '#AB93C4', label: catOf(id)?.name ?? 'Other' }));
  const activeGoals = goals.filter((g) => g.status === 'active');

  /* ─── charts ─── */
  const series = useMemo(() => {
    if (!routine) return { bars: [] as number[], labels: [] as string[], trend: [] as number[] };
    if (period === 'year') {
      const bars: number[] = [];
      const labels: string[] = [];
      const trend: number[] = [];
      for (let m = 0; m < 12; m++) {
        const from = addMonths(r.from, m);
        const xs = routine.sums.filter((x) => x.date >= from && x.date <= endOfMonth(from));
        const c = xs.length ? consistency(xs, today) : { rate: null };
        bars.push(c.rate === null ? (from > today ? -2 : -1) : Math.round(c.rate * 100));
        if (c.rate !== null) trend.push(Math.round(c.rate * 100));
        labels.push(fmtMonthShort(from)[0]);
      }
      return { bars, labels, trend };
    }
    const byDate = new Map(routine.sums.map((x) => [x.date, x]));
    const all = rangeDays(r.from, r.to);
    const trend: number[] = [];
    const bars = all.map((d) => {
      const x = byDate.get(d);
      if (!x) return -2; // future
      if (!x.e) return -1; // rest / vacation / untracked
      const v = Math.round((x.c / x.e) * 100);
      if (d !== today || x.c === x.e) trend.push(v);
      return v;
    });
    return { bars, trend, labels: all.map((d) => (period === 'week' ? weekdayShort(dow(d))[0] : Number(d.slice(8)) % 5 === 1 ? String(Number(d.slice(8))) : '')) };
  }, [routine, period, r.from, r.to, today]);

  const heat = useMemo(() => {
    const weeks = period === 'year' ? 53 : 12;
    const start = period === 'year' ? startOfWeek(r.from) : addDays(startOfWeek(to), -7 * (weeks - 1));
    return Array.from({ length: weeks * 7 }, (_, i) => {
      const d = addDays(start, i);
      if (d > today) return { date: d, v: null };
      const sm = summarize(d, dayActivities(d, sorted, vacations, idx), isVacation(d, vacations), true);
      if (!sm.e) return { date: d, v: null, title: `${fmtShortDate(d)}: ${sm.vacation ? 'vacation' : 'rest'}` };
      if (d === today && sm.c === 0) return { date: d, v: null, title: `${fmtShortDate(d)}: in progress` };
      return { date: d, v: sm.c / sm.e, title: `${fmtShortDate(d)}: ${sm.c}/${sm.e}` };
    });
  }, [period, r.from, to, today, sorted, vacations, idx]);
  const heatStats = useMemo(() => {
    const xs = heat.filter((c) => c.v !== null);
    return { days: xs.length, perfect: xs.filter((c) => (c.v ?? 0) >= 1).length };
  }, [heat]);

  const bestWd = routine ? routine.wd.map((w, i) => ({ i, r: w.e ? w.c / w.e : -1 })).filter((x) => x.r >= 0).sort((a, b) => b.r - a.r) : [];
  const blockRate = (b: { e: number; c: number }) => (b.e ? b.c / b.e : null);
  const download = (label: string) => exportReport({ from: r.from, to }, label).catch((e) => toast(e.message, { kind: 'err' }));

  return (
    <div className="screen">
      <div className="topbar">
        <h1 className="h-title">Insights</h1>
        <div className="ins-top-actions">
          <StatusMark />
          <button className="icon-btn" aria-label="Download report for this period" onClick={() => void download(period === 'year' ? r.from.slice(0, 4) : `${r.from}_${to}`)}>
            <FileSpreadsheet size={20} />
          </button>
        </div>
      </div>
      <Seg value={period} ariaLabel="Period" onChange={(v) => { setPeriod(v); setOffset(0); }} options={[{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'year', label: 'Year' }]} />
      <div className="w2-nav">
        <button className="icon-btn sm" onClick={() => setOffset(offset - 1)} aria-label="Previous period"><ChevronLeft size={18} /></button>
        <b aria-live="polite">{r.label}</b>
        <button className="icon-btn sm" onClick={() => setOffset(offset + 1)} disabled={offset >= 0} aria-label="Next period"><ChevronRight size={18} /></button>
      </div>

      {!routine ? (
        <Empty icon={<CalendarCheck2 />} title="Nothing yet" body="This period hasn't started." />
      ) : (
        <>
          {/* Precision rings: Routine (outer) · Gym · Reading (inner) */}
          <Card lg className="mt-16">
            <div className="ins-hero">
              <LuxRing
                value={routine.cons.e ? routine.cons.rate : null}
                tone="signature"
                size={170}
                stroke={11}
                ticks={false}
                label={`Routine ${rateText(routine.cons.e ? routine.cons.rate : null)}, gym attendance ${rateText(gym?.rate ?? null)}, reading days ${rateText(routine.read.rate)}`}
              >
                <LuxRing value={gym?.rate ?? null} tone="fitness" size={134} stroke={11} ticks={false} dot={false}>
                  <LuxRing value={routine.read.rate} tone="reading" size={98} stroke={11} ticks={false} dot={false}>
                    <span className="ins-rings-center">
                      <b>
                        <CountUp value={routine.perfect} />
                      </b>
                      <span>perfect</span>
                    </span>
                  </LuxRing>
                </LuxRing>
              </LuxRing>
              <div className="ins-ring-legend">
                <RingItem color={MODULE.habits.c} label="Routine" rate={routine.cons.e ? routine.cons.rate : null} den={routine.cons.e ? `${routine.cons.c}/${routine.cons.e} activities` : 'No scheduled activities'} />
                <RingItem color={MODULE.fitness.c} label="Gym" rate={gym?.rate ?? null} den={gym && gym.due ? `${gym.attended}/${gym.due} due days${gym.extra ? ` · +${gym.extra} extra` : ''}` : 'No gym days due'} />
                <RingItem color={MODULE.reading.c} label="Reading" rate={routine.read.rate} den={routine.read.e ? `${routine.read.c}/${routine.read.e} reading days` : 'No reading days due'} />
              </div>
            </div>
            <div className="ins-chips">
              <span className="chip gold"><Flame size={13} aria-hidden /> <span><span className="num">{current}</span>-day streak</span></span>
              <span className="chip ghost">Best <span className="num">{longest}</span></span>
              <span className="chip ghost"><Trophy size={13} aria-hidden /> <span className="num">{routine.perfect}</span> perfect</span>
              <span className="chip ghost">Qualifying <span className="num">{routine.counted ? `${routine.qualifying}/${routine.counted}` : '—'}</span></span>
              {routine.rest > 0 && <span className="chip ghost">Rest / vacation <span className="num">{routine.rest}</span></span>}
              {routine.todaySum && routine.todaySum.e > 0 && <span className="chip ghost">Today so far <span className="num">{routine.todaySum.c}/{routine.todaySum.e}</span></span>}
            </div>
            <p className="w2-note" style={{ margin: '10px 0 0' }}>Only eligible days count: rest, not-applicable and vacation days are left out, and today counts only what is already done.</p>
          </Card>

          {/* Personal Life Score */}
          <Section title="Personal Life Score">
            {s.lifeScore.enabled ? (
              <LifeScoreCard current={life.current} previous={life.previous} periodWord={period} weights={s.lifeScore.weights as unknown as Record<string, number>} />
            ) : (
              <div className="w2-state">
                <Gauge size={18} aria-hidden />
                <span className="grow">Life Score is turned off.</span>
                <button className="btn secondary sm" onClick={() => go('/settings')}>Settings</button>
              </div>
            )}
          </Section>

          <Section title={period === 'year' ? 'Consistency by month' : 'Daily completion'}>
            <Card>
              <TrendLine values={series.trend} color="#CBADFF" color2="#FFE4AC" height={58} label={series.trend.length >= 2 ? `Completion trend from ${series.trend[0]}% to ${series.trend[series.trend.length - 1]}%` : 'Not enough days for a trend yet'} />
              <div className="mt-8">
                <Bars values={series.bars} labels={series.labels} color="var(--lav)" format={(v) => (v === -2 ? 'upcoming' : v === -1 ? 'nothing scheduled' : `${v}%`)} max={100} target={Math.round(s.streakThreshold * 100)} highlightLast={false} height={period === 'month' ? 96 : 110} />
              </div>
              <div className="ins-trend-cap">
                <span>{series.trend.length >= 2 ? `${series.trend.length} ${period === 'year' ? 'months' : 'days'} with scheduled activities` : 'A trend needs at least two eligible days'}</span>
                <span>Line: streak threshold {Math.round(s.streakThreshold * 100)}%</span>
              </div>
            </Card>
          </Section>

          <Section title={period === 'year' ? 'Year at a glance' : 'Last 12 weeks'}>
            <Card>
              <Heatmap cells={heat} weeks={period === 'year' ? 53 : 12} color={EMERALD} />
              <div className="ins-heat-legend" aria-hidden>
                <span>Less</span>
                {[0.25, 0.5, 0.75, 1].map((v) => (
                  <i key={v} style={{ background: `rgba(${EMERALD},${0.22 + v * 0.78})` }} />
                ))}
                <span>More</span>
                <span className="gap" />
                <i style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid var(--line)' }} />
                <span>Rest / no data</span>
              </div>
              <p className="sr-only">
                {heatStats.days} days with scheduled activities in this view, {heatStats.perfect} of them perfect.
              </p>
            </Card>
          </Section>

          <Section title="By activity">
            <div className="list">
              {routine.perAct.map((a) => {
                const c = activityColor(a.kind);
                return (
                  <div key={a.name} className="ins-act">
                    <GlassIcon name={a.icon} color={c} size={34} />
                    <div style={{ minWidth: 0 }}>
                      <div className="ins-act-top">
                        <span className="title">{a.name}</span>
                        <span className="tiny num muted">
                          {a.c}/{a.e} · {a.e ? pct(a.c / a.e) : '—'}
                        </span>
                      </div>
                      <SegmentedProgress value={a.e ? a.c / a.e : null} segments={10} color={c} color2={c} height={6} label={`${a.name}: ${a.c} of ${a.e} done`} />
                    </div>
                  </div>
                );
              })}
              {!routine.perAct.length && <div className="list-item muted small">No scheduled activities in this period.</div>}
            </div>
          </Section>

          <div className="grid-2 mt-16">
            <Card>
              <Sunrise size={18} color="var(--gold)" aria-hidden />
              <div className="tiny muted mt-8">Morning</div>
              <div className="big-num" style={{ fontSize: 24 }}>{rateText(blockRate(routine.block.morning))}</div>
              <div className="tiny faint num">{routine.block.morning.e ? `${routine.block.morning.c}/${routine.block.morning.e}` : 'none due'}</div>
            </Card>
            <Card>
              <Sunset size={18} color="var(--expense)" aria-hidden />
              <div className="tiny muted mt-8">Evening</div>
              <div className="big-num" style={{ fontSize: 24 }}>{rateText(blockRate(routine.block.evening))}</div>
              <div className="tiny faint num">{routine.block.evening.e ? `${routine.block.evening.c}/${routine.block.evening.e}` : 'none due'}</div>
            </Card>
          </div>
          {bestWd.length >= 2 && (
            <p className="small muted" style={{ margin: '12px 4px 0' }}>
              Strongest day: <b style={{ color: 'var(--text)' }}>{weekdayShort(bestWd[0].i)}</b> ({pct(bestWd[0].r)}). Most room to grow: <b style={{ color: 'var(--text)' }}>{weekdayShort(bestWd[bestWd.length - 1].i)}</b> ({pct(bestWd[bestWd.length - 1].r)}).
            </p>
          )}
        </>
      )}

      <Section title="Modules">
        <div className="grid-2">
          <Tile accent="fitness" label="Gym" onClick={() => go('/m/gym')} value={`${mods.gymCount}`} sub={gymTarget ? `of ${gymTarget} target` : 'sessions'} ring={gymTarget ? mods.gymCount / gymTarget : null} tone="fitness" />
          <Tile accent="weight" label="Weight" onClick={() => go('/m/weight')} value={mods.wChange === null ? '—' : masked ? '••••' : `${mods.wChange > 0 ? '+' : ''}${round(mods.wChange, 1)} kg`} sub={mods.wPts.length ? `${mods.wPts.length} weigh-ins` : 'no logs'} />
          <Tile accent="reading" label="Reading" onClick={() => go('/m/reading')} value={mods.pages.toLocaleString('en-IN')} sub={`pages · ${mods.finished.length} finished`} />
          <Tile accent="expense" label="Spent (net)" onClick={() => go('/m/expenses')} value={masked ? '••••' : formatINR(mods.spend, { compact: true, paise: false })} sub={budget ? (masked ? 'budget hidden' : `${pct(Math.max(0, mods.spend) / budget)} of budget`) : 'no budget set'} ring={budget && !masked ? Math.max(0, mods.spend) / budget : undefined} tone="expense" />
          <Tile label="Cybersecurity" onClick={() => go('/m/cyber')} value={fmtDuration(mods.learnMin)} sub="learning time" />
          <Tile label="Self-improvement" onClick={() => go('/m/growth')} value={String(mods.growthN)} sub="practices" />
          <Tile label="Sleep" onClick={() => go('/m/sleep')} value={mods.sleepAvg === null ? '—' : fmtDuration(Math.round(mods.sleepAvg))} sub="average" />
          <Tile label="Hydration" onClick={() => go('/m/water')} value={mods.daysN ? `${mods.waterHit}/${mods.daysN}` : '—'} sub="days on target" />
          <Tile label="Focus" onClick={() => go('/m/focus')} value={fmtDuration(mods.focusMin)} sub="deep work" />
          <Tile label="Tasks" onClick={() => go('/m/tasks')} value={String(mods.tasksDone)} sub="completed" />
        </div>
      </Section>

      {mods.wPts.length >= 2 && (
        <Section title="Weight trend">
          <Card accent="weight">
            <TrendLine values={mods.wPts.map((p) => p.kg)} target={s.weightGoal.targetKg} color={MODULE.weight.c} color2={MODULE.weight.c2} height={72} label={masked ? 'Weight trend (values hidden)' : `Weight from ${fmtNum(mods.wPts[0].kg, 1)} kg to ${fmtNum(mods.wPts[mods.wPts.length - 1].kg, 1)} kg`} />
            <div className="ins-trend-cap">
              <span>{fmtShortDate(mods.wPts[0].date)}</span>
              <span>{fmtShortDate(mods.wPts[mods.wPts.length - 1].date)}</span>
            </div>
          </Card>
        </Section>
      )}

      {(catParts.length > 0 || mods.catNeg.length > 0) && (
        <Section title="Where the money went">
          <Card accent="expense">
            <div className="row" style={{ gap: 16 }}>
              <Donut parts={catParts} size={128} stroke={16} center={<span className="small num" style={{ fontWeight: 700 }}>{masked ? '••••' : formatINR(mods.spend, { compact: true, paise: false })}</span>} />
              <div className="col grow" style={{ gap: 6, minWidth: 0 }}>
                {catParts.map((p) => (
                  <div key={p.label} className="row tiny" style={{ justifyContent: 'space-between', gap: 8 }}>
                    <span className="row" style={{ gap: 6, minWidth: 0 }}><i style={{ width: 8, height: 8, borderRadius: 3, background: p.color, display: 'inline-block', flex: 'none' }} />{p.label}</span>
                    <span className="num">{masked ? '••••' : formatINR(p.value, { compact: true, paise: false })}</span>
                  </div>
                ))}
              </div>
            </div>
            <p className="w2-note">
              Net of refunds; the centre is the period's net total.
              {mods.catPos.length > 6 && ` ${mods.catPos.length - 6} smaller ${mods.catPos.length - 6 === 1 ? 'category is' : 'categories are'} not listed.`}
              {mods.catNeg.length > 0 && ` ${mods.catNeg.length === 1 ? 'One category' : `${mods.catNeg.length} categories`} refunded below zero ${mods.catNeg.length === 1 ? 'is' : 'are'} left out of the chart but included in the total.`}
            </p>
          </Card>
        </Section>
      )}

      {activeGoals.length > 0 && (
        <Section title="Goals">
          <div className="list">
            {activeGoals.slice(0, 6).map((g) => {
              const p = goalProgress(g);
              return (
                <button key={g.id} className="list-item" onClick={() => go('/m/goals')}>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="title">{g.title}</span>
                      <span className="tiny num muted">{p === null ? '—' : pct(p)}</span>
                    </div>
                    <div className="mt-8">
                      <SegmentedProgress value={p} segments={12} color="var(--gold)" color2="var(--gold-bright, #f6dfa9)" height={5} label={`${g.title} progress`} />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </Section>
      )}

      {period === 'year' && routine && (
        <Section title={`${r.label} in review`}>
          <Card lg accent="gold">
            <div className="grid-2" style={{ gap: 14 }}>
              <Big label="Qualifying days" v={routine.qualifying} />
              <Big label="Gym sessions" v={mods.gymCount} />
              <Big label="Pages read" v={mods.pages} />
              <Big label="Books finished" v={mods.finished.length} />
              <Big label="Learning hours" v={Math.round(mods.learnMin / 60)} />
              <Big label="Practices" v={mods.growthN} />
            </div>
            <p className="small muted" style={{ margin: '14px 0 0' }}>
              {routine.trackedDays} days tracked. Best streak {longest} days.{' '}
              {mods.spend ? (
                <>
                  Net spend <Sensitive label="Net spend">{formatINR(mods.spend)}</Sensitive>.
                </>
              ) : null}
            </p>
            <button className="btn block mt-16" onClick={() => void download(r.from.slice(0, 4))}>
              <FileSpreadsheet size={16} aria-hidden /> Download annual report
            </button>
          </Card>
        </Section>
      )}
      <MadeBy />
    </div>
  );
}

function RingItem({ color, label, rate, den }: { color: string; label: string; rate: number | null; den: string }) {
  return (
    <div className="ins-ring-item" style={{ '--c': color } as CSSProperties}>
      <i aria-hidden />
      <span className="lbl">{label}</span>
      <span className="val">{rateText(rate)}</span>
      <span className="den">{den}</span>
    </div>
  );
}

const PERIOD_WORD: Record<Period, string> = { week: 'week', month: 'month', year: 'year' };
function LifeScoreCard({ current, previous, periodWord, weights }: { current: LifeScore; previous: LifeScore | null; periodWord: Period; weights: Record<string, number> }) {
  const score = current.score;
  const prev = previous?.score ?? null;
  const delta = score !== null && prev !== null ? score - prev : null;
  const configured = LIFE_CATEGORIES.filter((c) => (Number(weights[c.key]) || 0) > 0);
  const counted = current.categories.filter((c) => c.score !== null);
  const totalW = configured.reduce((a, c) => a + (Number(weights[c.key]) || 0), 0);
  const detail = (key: string, actual?: number, expected?: number, mode?: 'completion' | 'target') => {
    if (actual === undefined || expected === undefined) return null;
    if (mode === 'completion') return `${fmtNum(actual, 0)} of ${fmtNum(expected, 0)} done`;
    if (key === 'fitness') return `${fmtNum(actual, 0)} sessions vs ${fmtNum(expected, 1)} expected`;
    if (key === 'reading') return `${fmtNum(actual, 0)} of ${fmtNum(expected, 0)} pages`;
    return `${fmtNum(actual, 0)} of ${fmtNum(expected, 0)} min`;
  };
  return (
    <Card lg>
      <div className="ls-main">
        <LuxRing value={score === null ? null : score / 100} tone="signature" size={120} stroke={10} label={score === null ? 'Life Score: not enough data' : `Life Score ${score} of 100`}>
          {score === null ? (
            <span className="ls-na">
              Not enough
              <br />
              data
            </span>
          ) : (
            <>
              <span className="ls-score">
                <CountUp value={score} />
              </span>
              <span className="tiny faint">of 100</span>
            </>
          )}
        </LuxRing>
        <div className="ls-side">
          <div className="ls-cov">
            {counted.length ? (
              <>
                Based on <b>{counted.length}</b> of {configured.length} areas
              </>
            ) : (
              'No area has enough data yet'
            )}
          </div>
          {delta !== null ? <Delta value={delta} dp={0} good="up" suffix={<span className="faint" style={{ fontWeight: 600 }}>&nbsp;vs last {PERIOD_WORD[periodWord]}</span>} /> : <span className="neutral-note">{score === null ? 'Log a few days of routine, gym, reading or learning.' : `No score for last ${PERIOD_WORD[periodWord]} to compare.`}</span>}
          {score !== null && current.coverage < 0.995 && <span className="neutral-note">Areas without data are left out, never counted as zero.</span>}
        </div>
      </div>
      <div className="ls-cats">
        {current.categories.map((c) => {
          const w = Number(weights[c.key]) || 0;
          const d = detail(c.key, c.actual, c.expected, c.mode);
          return (
            <div key={c.key} className={cls('ls-cat', c.score === null && 'is-na')} style={{ '--c': c.color } as CSSProperties}>
              <span className="ls-cat-name">
                <i aria-hidden />
                <span>{c.label}</span>
                <span className="ls-cat-w">
                  {w > 0 ? (c.score !== null ? `weight ${totalW ? Math.round((w / totalW) * 100) : 0}% · ${Math.round(c.weight * 100)}% of score` : `weight ${totalW ? Math.round((w / totalW) * 100) : 0}% · not counted`) : 'off'}
                </span>
              </span>
              <span className="ls-cat-val num">{c.score === null ? '—' : c.score}</span>
              <span className="ls-cat-bar">
                <SegmentedProgress value={c.score === null ? null : c.score / 100} segments={20} color={c.color} color2={c.color} height={5} label={`${c.label}: ${c.score === null ? 'not enough data' : `${c.score} of 100`}`} />
              </span>
              <span className="ls-cat-detail">{c.score === null ? 'Not enough data in this period' : (d ?? '')}</span>
            </div>
          );
        })}
      </div>
      <p className="w2-note" style={{ margin: '8px 0 0' }}>
        A weighted average of the areas with real data. Vacation, rest, not-applicable and future days are excluded; today counts only what is done or whose time has passed.
      </p>
    </Card>
  );
}

function Big({ label, v }: { label: string; v: number }) {
  return (
    <div>
      <div className="big-num" style={{ fontSize: 26 }}><CountUp value={v} format={(x) => Math.round(x).toLocaleString('en-IN')} /></div>
      <div className="tiny muted">{label}</div>
    </div>
  );
}
function Tile({ label, value, sub, onClick, accent, ring, tone }: { label: string; value: string; sub: string; onClick: () => void; accent?: 'weight' | 'expense' | 'reading' | 'fitness'; ring?: number | null; tone?: RingTone }) {
  return (
    <Card accent={accent} onClick={onClick} className="tile ins-tile" ariaLabel={`${label}: ${value}, ${sub}`}>
      <div className="tile-row">
        <div style={{ minWidth: 0 }}>
          <div className="tiny muted">{label}</div>
          <div className="tile-val">{value}</div>
          <div className="tiny faint">{sub}</div>
        </div>
        {ring !== undefined && <LuxRing value={ring === null ? null : Math.min(1, ring)} size={34} stroke={4} tone={tone} glow={false} dot={false} ticks={false} />}
      </div>
    </Card>
  );
}
