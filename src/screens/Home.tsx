/* Home: luxury bento. Each module keeps its own colour identity and its own visual treatment:
   Today (signature ring) · Brief · Life Score · Weight (lavender trend) · Expenses (coral bars, financial type)
   · Gym (emerald ring) · Reading (champagne, real cover, segmented progress) · Zen wisdom. */
import { useMemo } from 'react';
import { m } from 'motion/react';
import { Settings, Flame, Plus, Search, Scale, Wallet, Dumbbell, BookOpen, Trophy } from 'lucide-react';
import { useTable } from '../data/store';
import { useSettings } from '../data/actions';
import { useDay, useStreaks, useToday, useRoutineData } from '../domain/hooks';
import { weightStats, dailyWeights, expenseStats, dailySpendSeries, primaryBook, bookProgress, gymDays, countIn, gymDayStatus, kindIds } from '../domain/metrics';
import { CountUp, Wordmark, BookCover, MadeBy, Money, Delta, Bar } from '../ui/kit';
import { LuxRing } from '../ui/ring';
import { BentoCard, GlassIcon } from '../ui/glass';
import { StatusMark, Sensitive } from '../ui/controls';
import { TrendLine, GradientBars, SegmentedProgress } from '../ui/charts';
import { activityColor, MODULE } from '../ui/tokens';
import { go } from '../ui/router';
import { openSearch, prefetchSearch } from '../ui/search-state';
import { openQuickAdd, type QuickKind } from './QuickAdd';
import { WisdomCard } from './WisdomCard';
import { LifeScoreCard, DailyBriefCard } from './HomeCards';
import { fmtLongDate, greeting, addDays, weekdayLetter, dow, startOfMonth, startOfWeek, fmtShortDate } from '../lib/date';
import { fmtNum, pct, cls } from '../lib/util';
import { motionAllowed } from '../ui/perf';

let revealed = false; // staggered entrance once per session, not on every tab switch

export function Home() {
  const s = useSettings();
  const today = useToday();
  const { acts, summary } = useDay(today);
  const { current: streak, sums } = useStreaks(today);
  const weights = useTable('weight_logs');
  const expenses = useTable('expenses');
  const books = useTable('books');
  const { versions, entries, idx } = useRoutineData();
  const workouts = useTable('workouts');

  const w = useMemo(() => weightStats(weights, s.weightGoal, today), [weights, s.weightGoal, today]);
  const wSeries = useMemo(() => dailyWeights(weights).slice(-30).map((p) => p.kg), [weights]);
  const ex = useMemo(() => expenseStats(expenses, today, s.expenses.monthlyBudgetMinor), [expenses, today, s.expenses.monthlyBudgetMinor]);
  const exSeries = useMemo(() => dailySpendSeries(expenses, today, 7), [expenses, today]);
  const book = primaryBook(books, s.reading.primaryBookId);
  // Gym identity covers renamed/custom activities of kind 'gym' across routine versions (D-23).
  const gymIds = useMemo(() => kindIds(versions, 'gym'), [versions]);
  const gDays = useMemo(() => gymDays(entries, workouts, gymIds), [entries, workouts, gymIds]);
  const gymMonth = countIn(gDays, startOfMonth(today), today);
  const gymScheduledToday = acts.some((a) => a.kind === 'gym');
  const gymToday = gymDayStatus(today, idx, workouts, gymScheduledToday, gymIds);
  const week = useMemo(() => {
    const ws = startOfWeek(today);
    return Array.from({ length: 7 }, (_, i) => {
      const d = addDays(ws, i);
      const sm = sums.find((x) => x.date === d);
      return { d, ratio: sm && sm.e ? sm.c / sm.e : null, future: d > today };
    });
  }, [sums, today]);

  const ratio = summary.e ? summary.c / summary.e : 0;
  const next = acts.find((a) => a.status === 'pending');
  const allDone = summary.e > 0 && summary.c === summary.e;
  const first = !revealed && motionAllowed();
  revealed = true;
  const item = (i: number) => (first ? { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.05 * i, type: 'spring' as const, stiffness: 340, damping: 32 } } : {});
  const name = s.displayName || 'there';
  const weightGood = s.weightGoal.mode === 'loss' ? 'down' : s.weightGoal.mode === 'gain' ? 'up' : 'none';
  const sincePrev = w.current !== null && w.prev !== null ? w.current - w.prev : null;
  const bp = book ? bookProgress(book) : null;

  return (
    <div className="screen home">
      <m.header className="home-head" {...item(0)}>
        <div className="topbar">
          <Wordmark />
          <div className="row" style={{ gap: 8 }}>
            <StatusMark />
            <button type="button" className="icon-btn" onPointerDown={prefetchSearch} onClick={openSearch} aria-label="Search">
              <Search size={19} />
            </button>
            <button type="button" className="icon-btn" onClick={() => go('/settings')} aria-label="Settings">
              <Settings size={19} />
            </button>
          </div>
        </div>
        <div className="home-greet">
          <div className="home-date">{fmtLongDate(today)}</div>
          <h1 className="h-display">
            {greeting(s.timezone)},<br />
            <span className="atmos-name">{name}</span>
          </h1>
        </div>
      </m.header>

      {/* Today */}
      <m.div {...item(1)}>
        <BentoCard tone="signature" span={2} onOpen={() => go('/routine')} ariaLabel={`Today: ${summary.c} of ${summary.e} done. Open routine`} className={cls('today-card', allDone && 'is-perfect')}>
          <div className="today-main">
            <LuxRing value={summary.e ? ratio : null} tone={allDone ? 'gold' : 'signature'} size={124} stroke={11} label={summary.e ? `${summary.c} of ${summary.e} activities completed` : summary.vacation ? 'Vacation' : 'Rest day'}>
              {summary.e === 0 ? (
                <span className="small muted">{summary.vacation ? 'Vacation' : 'Rest'}</span>
              ) : (
                <>
                  <span className="today-count">
                    <CountUp value={summary.c} />
                    <span className="faint">/{summary.e}</span>
                  </span>
                  <span className="tiny muted num">{pct(ratio)}</span>
                </>
              )}
            </LuxRing>
            <div className="grow today-side">
              <div className="eyebrow">Today</div>
              {summary.e === 0 ? (
                <div className="today-next">{summary.vacation ? 'On vacation' : 'Rest day'}</div>
              ) : allDone ? (
                <div className="today-next is-gold">
                  <Trophy size={18} aria-hidden /> Perfect day
                </div>
              ) : next ? (
                <div className="today-next">
                  <GlassIcon name={next.icon} color={activityColor(next.kind)} size={30} />
                  <span>{next.short}</span>
                </div>
              ) : null}
              <span className="chip gold today-streak">
                <Flame size={13} aria-hidden />
                <span className="num">{streak}</span>
                {streak === 1 ? 'day' : 'days'}
              </span>
            </div>
          </div>
          <div className="week-dots today-week" aria-hidden>
            {week.map((d) => (
              <div key={d.d} className={cls('week-dot', d.d === today && 'today')}>
                <i style={d.ratio === null || d.future ? undefined : { background: `linear-gradient(160deg, rgba(203,173,255,${0.2 + d.ratio * 0.8}), rgba(136,100,249,${0.15 + d.ratio * 0.6}))`, borderColor: d.ratio === 1 ? 'rgba(255,228,172,0.7)' : undefined }} />
                {weekdayLetter(dow(d.d))}
              </div>
            ))}
          </div>
        </BentoCard>
      </m.div>

      <m.div {...item(2)} style={{ marginTop: 12 }}>
        <DailyBriefCard />
      </m.div>

      <m.div {...item(3)} style={{ marginTop: 12 }}>
        <LifeScoreCard />
      </m.div>

      <h2 className="h-section">Progress</h2>
      <m.div className="bento" {...item(4)}>
        {/* Weight — lavender trend line */}
        <BentoCard tone="weight" span={2} onOpen={() => go('/m/weight')} ariaLabel="Weight details" action={<QuickBtn kind="weight" label="Log weight" />}>
          <div className="bento-head">
            <GlassIcon icon={Scale} color="weight" size={34} />
            <span className="bento-title">Weight</span>
          </div>
          {w.current === null ? (
            <div className="bento-empty">
              <span className="neutral-note">No weigh-ins yet</span>
              <button type="button" className="chip" onClick={() => openQuickAdd('weight')}>
                Log weight
              </button>
            </div>
          ) : (
            <>
              <div className="weight-row">
                <span className="weight-val">
                  <Sensitive label="Weight">
                    <span className="big-num">
                      <CountUp value={w.current} format={(v) => fmtNum(v, 1)} />
                    </span>
                    <span className="unit">kg</span>
                  </Sensitive>
                </span>
                {sincePrev !== null && w.prevDate && (
                  <Sensitive label="Weight change">
                    <Delta value={sincePrev} unit=" kg" good={weightGood} suffix={<span className="faint" style={{ fontWeight: 600 }}>&nbsp;since {fmtShortDate(w.prevDate)}</span>} />
                  </Sensitive>
                )}
              </div>
              <div className="weight-chart">
                <TrendLine values={wSeries} target={w.target} color={MODULE.weight.c} color2={MODULE.weight.c2} height={70} label="Weight trend, last 30 weigh-ins" />
              </div>
              {w.target !== null && w.progress !== null ? (
                <div className="weight-goal">
                  <div className="grow">
                    <Bar value={w.progress} accent="var(--weight)" height={6} />
                  </div>
                  <span className="tiny muted">
                    <Sensitive label="Target">
                      Target <b className="num">{fmtNum(w.target, 1)}</b>
                    </Sensitive>
                  </span>
                  <span className="tiny num" style={{ color: 'var(--weight)', fontWeight: 700 }}>{pct(w.progress)}</span>
                </div>
              ) : (
                // No target, or a loss/gain goal whose start is already past the target (no span).
                <button type="button" className="chip ghost weight-setgoal" onClick={() => go('/settings/targets')}>
                  {w.target === null ? 'Set a target' : 'Update your goal'}
                </button>
              )}
            </>
          )}
        </BentoCard>

        {/* Expenses — coral/peach bars, financial typography */}
        <BentoCard tone="expense" onOpen={() => go('/m/expenses')} ariaLabel="Expense details" action={<QuickBtn kind="expense" label="Add expense" />}>
          <div className="bento-head">
            <GlassIcon icon={Wallet} color="expense" size={34} />
          </div>
          <div className="bento-title" style={{ marginTop: 8 }}>This month</div>
          <div className="exp-total">
            <Sensitive label="Spent this month">
              <Money minor={Math.round(ex.month)} paise={false} compact={ex.month >= 10000000} />
            </Sensitive>
          </div>
          <div className="tiny muted">
            Today{' '}
            <Sensitive label="Spent today">
              <Money minor={ex.today} paise={false} className="exp-today" />
            </Sensitive>
          </div>
          <div className="exp-bars">
            <GradientBars values={exSeries.map((x) => x.v)} labels={exSeries.map((x) => weekdayLetter(dow(x.date)))} from={MODULE.expense.deep} to={MODULE.expense.c2} height={54} />
          </div>
          {ex.utilization !== null && (
            <div className="exp-budget">
              <Bar value={Math.min(1, ex.utilization)} accent={ex.utilization > 1 ? 'var(--warn)' : 'var(--expense)'} height={4} />
              <span className="tiny" style={{ color: ex.utilization > 1 ? 'var(--warn)' : 'var(--text-2)' }}>
                <Sensitive label="Budget used">{ex.utilization > 1 ? 'Over budget' : `${pct(ex.utilization)} of budget`}</Sensitive>
              </span>
            </div>
          )}
        </BentoCard>

        {/* Gym — mint/emerald ring */}
        <BentoCard tone="fitness" onOpen={() => go('/m/gym')} ariaLabel="Gym details" action={<QuickBtn kind="workout" label="Log workout" />}>
          <div className="bento-head">
            <GlassIcon icon={Dumbbell} color="fitness" size={34} />
          </div>
          <div className="bento-title" style={{ marginTop: 8 }}>Gym · month</div>
          <div className="gym-ring">
            <LuxRing value={s.gym.monthlyTarget ? gymMonth / s.gym.monthlyTarget : null} tone="fitness" size={92} stroke={9} label={`${gymMonth} of ${s.gym.monthlyTarget} sessions this month`}>
              <span className="gym-count">
                <CountUp value={gymMonth} />
              </span>
              <span className="tiny faint num">of {s.gym.monthlyTarget}</span>
            </LuxRing>
          </div>
          <span className={cls('chip gym-status', gymToday === 'went' ? 'mint' : gymToday === 'skipped' ? 'peach' : 'ghost')}>
            {gymToday === 'went' ? 'Done today' : gymToday === 'rest' ? 'Rest day' : gymToday === 'sick' ? 'Sick day' : gymToday === 'skipped' ? 'Skipped' : gymScheduledToday ? 'Tonight' : 'Not scheduled'}
          </span>
        </BentoCard>

        {/* Reading — champagne-gold, real cover, segmented progress */}
        <BentoCard tone="reading" span={2} onOpen={() => go('/m/reading')} ariaLabel="Reading details" action={<QuickBtn kind="reading" label="Update pages" />}>
          <div className="bento-head">
            <GlassIcon icon={BookOpen} color="reading" size={34} />
            <span className="bento-title">Reading</span>
          </div>
          {book ? (
            <div className="read-row">
              <BookCover title={book.title} author={book.author} url={book.cover_url} width={58} />
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="read-title">{book.title}</div>
                {book.author && <div className="tiny muted read-author">{book.author}</div>}
                <div className="read-pages">
                  <span className="num">
                    p. <b>{book.current_page}</b>
                    {book.total_pages ? <span className="faint"> / {book.total_pages}</span> : null}
                  </span>
                  {bp !== null && <span className="num read-pct">{pct(bp)}</span>}
                </div>
                <SegmentedProgress value={bp} segments={14} height={6} label={`${book.title} progress`} />
              </div>
            </div>
          ) : (
            <div className="bento-empty">
              <span className="neutral-note">No book in progress</span>
              <button type="button" className="chip gold" onClick={() => openQuickAdd('reading')}>
                Add a book
              </button>
            </div>
          )}
        </BentoCard>
      </m.div>

      <h2 className="h-section">Wisdom</h2>
      <m.div {...item(5)}>
        <WisdomCard today={today} />
      </m.div>
      <MadeBy />
    </div>
  );
}

/** Quick add beside (not inside) the card's open button — nested interactive elements are invalid. */
function QuickBtn({ kind, label }: { kind: QuickKind; label: string }) {
  return (
    <button type="button" className="icon-btn sm accent quick-btn" aria-label={label} onClick={() => openQuickAdd(kind)}>
      <Plus size={18} />
    </button>
  );
}

