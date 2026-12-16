/* Expenses: net spend dashboard (coral / peach), category breakdown that reconciles with the net
   total, budget use and projection, recurring commitments, and a searchable, filterable history.
   Every total is net of refunds (V2_CONTRACTS §H). No savings, investment or banking features. */
import { useMemo, useState, type CSSProperties } from 'react';
import { Plus, Search, Repeat, Wallet, Trash2, Receipt } from 'lucide-react';
import { useTable, store } from '../../data/store';
import { useSettings, applyRecurring, remove, restore } from '../../data/actions';
import { PAYMENT_METHODS } from '../../data/defaults';
import { expenseStats, byCategory, dailySpendSeries, monthlySpendSeries, spendBetween } from '../../domain/metrics';
import { useToday } from '../../domain/hooks';
import { Card, Section, SubHeader, Seg, Field, Empty, Money, Delta } from '../../ui/kit';
import { GlassIcon } from '../../ui/glass';
import { StatusMark, Sensitive } from '../../ui/controls';
import { Donut, GradientBars } from '../../ui/charts';
import { HistoryList, FilterChips, useAwaitingFirstSync } from '../../ui/history';
import { MODULE } from '../../ui/tokens';
import { Sheet, toast } from '../../ui/overlays';
import { back } from '../../ui/router';
import { ExpenseForm, BudgetForm } from '../forms';
import { openQuickAdd } from '../QuickAdd';
import { startOfMonth, endOfMonth, startOfWeek, startOfYear, addMonths, fmtMonth, fmtMonthShort, fmtShortDate, addDays, diffDays, weekdayLetter, dow, daysInMonth } from '../../lib/date';
import { formatINR, pct, parseINRToMinor, uid, cls } from '../../lib/util';
import type { Expense, ExpenseCategory, PaymentMethod, RecurringExpense } from '../../data/tables';
import { exportModule } from '../../lib/exporter';
import '../../styles/screens-insights.css';

type Period = 'week' | 'month' | 'year';
const keyOfExpense = (x: Expense) => x.id;
const dateOfExpense = (x: Expense) => x.local_date;
const FALLBACK_CAT = '#AB93C4';

/** Monthly equivalent of a recurring commitment (weekly × 52 / 12, yearly / 12). */
const monthlyOf = (r: RecurringExpense) => (r.cadence === 'weekly' ? (r.amount_minor * 52) / 12 : r.cadence === 'yearly' ? r.amount_minor / 12 : r.amount_minor);

export function ExpensesScreen() {
  const s = useSettings();
  const today = useToday();
  const expenses = useTable('expenses');
  const cats = useTable('expense_categories');
  const recurring = useTable('recurring_expenses');
  const syncing = useAwaitingFirstSync();
  const masked = s.privacy.maskInApp;
  const [period, setPeriod] = useState<Period>('month');
  const [month, setMonth] = useState(startOfMonth(today));
  // D-24: after midnight, follow the new month if the user was looking at the current one.
  const [seenToday, setSeenToday] = useState(today);
  if (seenToday !== today) {
    setSeenToday(today);
    if (month === startOfMonth(seenToday)) setMonth(startOfMonth(today));
  }
  const [q, setQ] = useState('');
  const [catFilter, setCatFilter] = useState<string | null>(null);
  const [edit, setEdit] = useState<Expense | null>(null);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [recOpen, setRecOpen] = useState(false);

  const catMap = useMemo(() => new Map<string, ExpenseCategory>(cats.map((c) => [c.id, c])), [cats]);
  const catOf = (id: string) => catMap.get(id);
  const st = useMemo(() => expenseStats(expenses, today, s.expenses.monthlyBudgetMinor), [expenses, today, s.expenses.monthlyBudgetMinor]);

  /* ─── period bounds (never into the future) ─── */
  const isCurrentMonth = month === startOfMonth(today);
  const from = period === 'week' ? startOfWeek(today) : period === 'month' ? month : startOfYear(today);
  const to = period === 'month' ? (endOfMonth(month) < today ? endOfMonth(month) : today) : today;
  const periodLabel = period === 'week' ? 'This week' : period === 'month' ? fmtMonth(month) : today.slice(0, 4);
  // Comparison: the previous period over the same number of days when this one is still running.
  const prev = useMemo(() => {
    const span = diffDays(to, from);
    if (period === 'week') return { from: addDays(from, -7), to: addDays(to, -7), label: 'last week' };
    if (period === 'month') {
      const pf = addMonths(from, -1);
      const full = endOfMonth(pf);
      const partial = to < endOfMonth(from);
      const pt = partial ? (addDays(pf, span) < full ? addDays(pf, span) : full) : full;
      return { from: pf, to: pt, label: partial ? `same days in ${fmtMonthShort(pf)}` : fmtMonthShort(pf) };
    }
    const pf = `${Number(from.slice(0, 4)) - 1}-01-01`;
    const pend = `${pf.slice(0, 4)}-12-31`;
    const pt = addDays(pf, span) < pend ? addDays(pf, span) : pend;
    return { from: pf, to: pt, label: `same days in ${pf.slice(0, 4)}` };
  }, [period, from, to]);

  const totals = useMemo(() => {
    const net = spendBetween(expenses, from, to);
    let refunds = 0;
    for (const x of expenses) if (x.is_refund && x.local_date >= from && x.local_date <= to) refunds += x.amount_minor;
    const prevNet = spendBetween(expenses, prev.from, prev.to);
    // Net per category (refunds subtract). Positive categories are charted; a category refunded
    // below zero is listed separately so the rows still add up to the net total.
    const entries = [...byCategory(expenses, from, to).entries()].filter(([, v]) => v !== 0);
    const pos = entries.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const neg = entries.filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1]);
    const posSum = pos.reduce((a, [, v]) => a + v, 0);
    return { net, refunds, prevNet, pos, neg, posSum };
  }, [expenses, from, to, prev]);
  const changePct = totals.prevNet > 0 && totals.net >= 0 ? Math.round(((totals.net - totals.prevNet) / totals.prevNet) * 100) : null;

  const series = useMemo(() => {
    if (period === 'year') return monthlySpendSeries(expenses, today, 12).map((x) => ({ l: fmtMonthShort(x.month)[0], v: x.v }));
    if (period === 'week') return dailySpendSeries(expenses, to, 7).map((x) => ({ l: weekdayLetter(dow(x.date)), v: x.v }));
    const n = Number(to.slice(8, 10));
    return dailySpendSeries(expenses, to, n).map((x) => {
      const d = Number(x.date.slice(8, 10));
      return { l: d === 1 || d % 5 === 0 ? String(d) : '', v: x.v };
    });
  }, [expenses, period, today, to]);

  /* ─── budget (month view) ─── */
  const budget = s.expenses.monthlyBudgetMinor;
  const budgetView = useMemo(() => {
    if (period !== 'month' || !budget) return null;
    const used = totals.net;
    const util = used / budget;
    const daysLeft = isCurrentMonth ? diffDays(endOfMonth(month), today) + 1 : 0;
    const projected = isCurrentMonth ? st.projected : null;
    return { used, util, remaining: budget - used, daysLeft, projected, projUtil: projected !== null ? projected / budget : null, perDayLeft: daysLeft > 0 && budget - used > 0 ? Math.floor((budget - used) / daysLeft) : null };
  }, [period, budget, totals.net, isCurrentMonth, month, today, st.projected]);

  /* ─── transactions ─── */
  const periodRows = useMemo(() => expenses.filter((x) => x.local_date >= from && x.local_date <= to), [expenses, from, to]);
  const filterOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const x of periodRows) counts.set(x.category_id, (counts.get(x.category_id) ?? 0) + 1);
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id, n]) => ({ id, label: catMap.get(id)?.name ?? 'Other', color: catMap.get(id)?.color ?? FALLBACK_CAT, count: n }));
  }, [periodRows, catMap]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return periodRows
      .filter((x) => !catFilter || x.category_id === catFilter)
      .filter((x) => !needle || [x.merchant, x.notes, catMap.get(x.category_id)?.name, String(x.amount_minor / 100), x.is_refund ? 'refund' : null].some((f) => f?.toLowerCase().includes(needle)))
      .sort((a, b) => (a.local_date === b.local_date ? (a.created_at < b.created_at ? 1 : -1) : a.local_date < b.local_date ? 1 : -1));
  }, [periodRows, q, catFilter, catMap]);
  const listNet = useMemo(() => list.reduce((a, x) => a + (x.is_refund ? -x.amount_minor : x.amount_minor), 0), [list]);

  const recActive = recurring.filter((r) => r.active);
  const recMonthly = Math.round(recActive.reduce((a, r) => a + monthlyOf(r), 0));
  const filtering = Boolean(q.trim() || catFilter);

  return (
    <div className="screen sub">
      <SubHeader title="Expenses" onBack={() => back()} right={<button className="icon-btn" onClick={() => openQuickAdd('expense')} aria-label="Add expense"><Plus size={20} /></button>} />

      <Seg value={period} onChange={(v) => { setPeriod(v); setCatFilter(null); }} ariaLabel="Period" options={[{ id: 'week', label: 'This week' }, { id: 'month', label: 'Month' }, { id: 'year', label: 'This year' }]} />
      {period === 'month' && (
        <div className="w2-nav">
          <button className="btn ghost sm" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month">‹ Prev</button>
          <b>{fmtMonth(month)}</b>
          <button className="btn ghost sm" disabled={isCurrentMonth} onClick={() => setMonth(addMonths(month, 1))} aria-label="Next month">Next ›</button>
        </div>
      )}

      {/* Hero: net total */}
      <Card lg accent="expense" className="mt-16">
        <div className="xp-hero-top">
          <GlassIcon icon={Wallet} color="expense" size={34} />
          <div className="grow">
            <div className="w2-eyebrow">{period === 'month' && isCurrentMonth ? 'Spent this month' : `Spent · ${periodLabel}`}</div>
          </div>
          <StatusMark />
          <button className="link-btn" onClick={() => setBudgetOpen(true)}>{budget ? 'Budget' : 'Set budget'}</button>
        </div>
        <div className="xp-total" aria-live="polite">
          <Sensitive label="Net spend">
            <Money minor={Math.round(totals.net)} paise={false} />
          </Sensitive>
        </div>
        <div className="xp-sub">
          {changePct !== null ? (
            <Delta value={changePct} dp={0} unit="%" good="down" suffix={<span className="faint" style={{ fontWeight: 600 }}>&nbsp;vs {prev.label}</span>} />
          ) : (
            <span className="faint">{totals.prevNet > 0 ? '' : `Nothing to compare with ${prev.label}`}</span>
          )}
          {totals.refunds > 0 && (
            <span className="xp-refund">
              <Sensitive label="Refunds">+{formatINR(totals.refunds, { paise: false })} refunded</Sensitive>
            </span>
          )}
        </div>

        {budgetView ? (
          <div className="xp-budget">
            <div className={cls('xp-bbar', budgetView.util > 1 && 'is-over')} role="img" aria-label={`${pct(Math.max(0, budgetView.util))} of the ${formatINR(budget!, { paise: false })} monthly budget used${budgetView.projUtil !== null ? `, on pace for ${pct(budgetView.projUtil)}` : ''}`}>
              <i style={{ transform: `scaleX(${Math.max(0, Math.min(1, budgetView.util))})` }} />
              {budgetView.projUtil !== null && budgetView.projUtil > 0 && <b style={{ left: `${Math.min(100, budgetView.projUtil * 100)}%` }} aria-hidden />}
            </div>
            <div className="xp-brow">
              <span>
                <Sensitive label="Budget used">
                  {pct(Math.max(0, budgetView.util))} of {formatINR(budget!, { paise: false })}
                </Sensitive>
              </span>
              <span className={budgetView.remaining < 0 ? 'warn' : 'ok'}>
                <Sensitive label="Budget left">{budgetView.remaining < 0 ? `${formatINR(-budgetView.remaining, { paise: false })} over` : `${formatINR(budgetView.remaining, { paise: false })} left`}</Sensitive>
              </span>
            </div>
            {budgetView.projected !== null && (
              <div className="xp-brow">
                <span>
                  On pace for <Sensitive label="Projected spend">{formatINR(budgetView.projected, { paise: false })}</Sensitive>
                </span>
                {budgetView.perDayLeft !== null && (
                  <span>
                    <Sensitive label="Daily allowance">{formatINR(budgetView.perDayLeft, { paise: false })}</Sensitive>/day for {budgetView.daysLeft} {budgetView.daysLeft === 1 ? 'day' : 'days'}
                  </span>
                )}
              </div>
            )}
          </div>
        ) : period === 'month' && !budget ? (
          <div className="xp-brow">
            <span className="faint">No monthly budget set. Showing spend only.</span>
          </div>
        ) : null}

        <div className="xp-chart">
          <GradientBars values={series.map((x) => x.v)} labels={series.map((x) => x.l)} from={MODULE.expense.deep} to={MODULE.expense.c2} height={series.length > 14 ? 70 : 64} highlightLast={period !== 'month' || isCurrentMonth} format={(v) => formatINR(v, { paise: false })} />
        </div>
        <div className="w2-stats">
          {(
            [
              ['Today', st.today],
              ['Week', st.week],
              ['Daily avg', st.dailyAvg],
              ['Year', st.year],
            ] as const
          ).map(([l, v]) => (
            <div key={l} className="w2-stat">
              <b>{masked ? <span className="masked-val">••••</span> : formatINR(v, { paise: false, compact: true })}</b>
              <span>{l}</span>
            </div>
          ))}
        </div>
      </Card>

      {/* Breakdown: rows add up to the net total */}
      <Section title="By category">
        <Card>
          {totals.pos.length === 0 && totals.neg.length === 0 ? (
            <div className="small muted">{syncing ? 'Syncing your expenses…' : 'No expenses in this period.'}</div>
          ) : (
            <>
              {totals.pos.length > 0 && (
                <div className="xp-break">
                  <Donut
                    size={128}
                    stroke={15}
                    parts={totals.pos.map(([id, v]) => ({ value: v, color: catOf(id)?.color ?? FALLBACK_CAT, label: catOf(id)?.name ?? 'Other' }))}
                    center={
                      <>
                        <div className="num" style={{ fontWeight: 700 }}>{masked ? '••••' : formatINR(totals.net, { paise: false, compact: true })}</div>
                        <div className="tiny muted">net</div>
                      </>
                    }
                  />
                  <div className="col" style={{ gap: 6, minWidth: 0 }}>
                    {totals.pos.slice(0, 4).map(([id, v]) => (
                      <div key={id} className="row tiny" style={{ justifyContent: 'space-between', gap: 8 }}>
                        <span className="row" style={{ gap: 6, minWidth: 0 }}>
                          <span className="legend-dot" style={{ background: catOf(id)?.color ?? FALLBACK_CAT }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{catOf(id)?.name ?? 'Other'}</span>
                        </span>
                        <span className="num muted">{Math.round((v / totals.posSum) * 100)}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="xp-cats">
                {totals.pos.map(([id, v]) => {
                  const c = catOf(id);
                  return (
                    <button key={id} type="button" className={cls('xp-cat', catFilter && catFilter !== id && 'is-dim')} aria-pressed={catFilter === id} onClick={() => setCatFilter(catFilter === id ? null : id)} style={{ '--c': c?.color ?? FALLBACK_CAT } as CSSProperties}>
                      <GlassIcon name={c?.icon ?? 'dots'} color={c?.color ?? FALLBACK_CAT} size={32} />
                      <span style={{ minWidth: 0 }}>
                        <span className="xp-cat-name" style={{ display: 'block' }}>{c?.name ?? 'Other'}</span>
                        <span className="xp-cat-bar" style={{ display: 'block' }} aria-hidden>
                          <i style={{ transform: `scaleX(${totals.pos[0][1] > 0 ? v / totals.pos[0][1] : 0})` }} />
                        </span>
                      </span>
                      <span className="xp-cat-amt">
                        {masked ? <span className="masked-val">••••</span> : formatINR(v, { paise: false })}
                        <small>{Math.round((v / totals.posSum) * 100)}%</small>
                      </span>
                    </button>
                  );
                })}
                {totals.neg.map(([id, v]) => {
                  const c = catOf(id);
                  return (
                    <button key={id} type="button" className={cls('xp-cat is-refund', catFilter && catFilter !== id && 'is-dim')} aria-pressed={catFilter === id} onClick={() => setCatFilter(catFilter === id ? null : id)} style={{ '--c': 'var(--ok)' } as CSSProperties}>
                      <GlassIcon name={c?.icon ?? 'dots'} color={c?.color ?? FALLBACK_CAT} size={32} />
                      <span className="xp-cat-name">{c?.name ?? 'Other'}</span>
                      <span className="xp-cat-amt">
                        {masked ? <span className="masked-val">••••</span> : `+${formatINR(-v, { paise: false })}`}
                        <small>net refund</small>
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="xp-net">
                <span>Net total</span>
                <span className="num">{masked ? '••••' : formatINR(totals.net, { paise: false })}</span>
              </div>
              <p className="w2-note">
                Category totals are net of refunds.
                {totals.neg.length > 0 && ` ${totals.neg.length === 1 ? 'One category was' : `${totals.neg.length} categories were`} refunded below zero: shown in mint and left out of the chart, so the rows above still add up to the net total.`}
                {' '}Tap a category to filter transactions.
              </p>
            </>
          )}
        </Card>
      </Section>

      {/* Recurring commitments */}
      <Section title="Recurring & subscriptions" action={<button className="link-btn" onClick={() => setRecOpen(true)}>+ Add</button>}>
        {recurring.length === 0 ? (
          <div className="card flat small muted">Rent, bills and subscriptions can be added once and recorded automatically when due.</div>
        ) : (
          <>
            <div className="xp-rec-sum">
              {recActive.length} active · about <Sensitive label="Monthly commitments">{formatINR(recMonthly, { paise: false })}</Sensitive> a month
            </div>
            <div className="list">
              {[...recurring]
                .sort((a, b) => (a.active === b.active ? (a.next_date < b.next_date ? -1 : 1) : a.active ? -1 : 1))
                .map((r) => (
                  <div key={r.id} className="list-item">
                    <GlassIcon icon={Repeat} color={catOf(r.category_id)?.color ?? MODULE.expense.c} size={36} />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="title" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</div>
                      <div className="sub">
                        {masked ? '••••' : formatINR(r.amount_minor)} · {r.cadence} · {r.active ? `next ${fmtShortDate(r.next_date)}` : 'paused'}
                        {r.is_subscription ? ' · subscription' : ''}
                      </div>
                    </div>
                    <button className={cls('chip', r.active ? 'mint' : 'ghost')} style={{ minHeight: 36 }} aria-pressed={r.active} aria-label={`${r.name}: ${r.active ? 'active, tap to pause' : 'paused, tap to resume'}`} onClick={() => store.patch('recurring_expenses', r.id, { active: !r.active })}>
                      {r.active ? 'Active' : 'Paused'}
                    </button>
                    <button
                      className="icon-btn sm"
                      onClick={() => {
                        remove('recurring_expenses', r.id);
                        toast(`${r.name} removed`, { action: { label: 'Undo', run: () => void restore('recurring_expenses', r.id) } });
                      }}
                      aria-label={`Delete recurring expense ${r.name}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
            </div>
            <p className="w2-note">Entries already recorded stay in your history when a recurring expense is paused or removed.</p>
          </>
        )}
      </Section>

      {/* Transactions */}
      <Section title="Transactions" action={<button className="link-btn" onClick={() => void exportModule('expenses', 'xlsx')}>Export Excel</button>}>
        <div className="input-prefix w2-search">
          <span>
            <Search size={16} />
          </span>
          <input className="input" type="search" placeholder="Search merchant, notes, amount" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search transactions" />
        </div>
        {filterOptions.length > 1 && <FilterChips value={catFilter} onChange={setCatFilter} options={filterOptions} ariaLabel="Filter by category" />}
        {list.length > 0 && (
          <div className="xp-list-sum" aria-live="polite">
            <span>
              {list.length.toLocaleString('en-IN')} {list.length === 1 ? 'transaction' : 'transactions'}
              {filtering ? ' match' : ''}
            </span>
            <span className="num">net {masked ? '••••' : formatINR(listNet, { paise: false })}</span>
          </div>
        )}
        <div className="mt-8">
          <HistoryList
            items={list}
            keyOf={keyOfExpense}
            dateOf={dateOfExpense}
            today={today}
            loading={syncing}
            removeLabel="Expense"
            onEdit={setEdit}
            onRemove={(x) => remove('expenses', x.id)}
            onRestore={(x) => void restore('expenses', x.id)}
            labelOf={(x) => `${x.merchant || catOf(x.category_id)?.name || 'expense'}, ${x.is_refund ? 'refund ' : ''}${masked ? '' : formatINR(x.amount_minor)}`}
            groupMeta={(xs) => {
              const v = xs.reduce((a, x) => a + (x.is_refund ? -x.amount_minor : x.amount_minor), 0);
              return masked ? '••••' : v < 0 ? `+${formatINR(-v, { paise: false })}` : formatINR(v, { paise: false });
            }}
            renderRow={(x) => <ExpenseRow x={x} cat={catOf(x.category_id)} masked={masked} />}
            empty={
              filtering ? (
                <Empty icon={<Search />} title="No matches" action={<button className="btn secondary" onClick={() => { setQ(''); setCatFilter(null); }}>Clear filters</button>} />
              ) : (
                <Empty icon={<Receipt />} title="No transactions" body={expenses.length ? 'Nothing recorded in this period.' : 'Add your first expense in a few seconds.'} action={<button className="btn" onClick={() => openQuickAdd('expense')}>Add expense</button>} />
              )
            }
          />
        </div>
        <p className="w2-note">Swipe a transaction left, or tap ··· for edit and remove. Refunds show in mint with a plus sign.</p>
      </Section>

      <Sheet open={Boolean(edit)} onClose={() => setEdit(null)} title="Edit expense">
        {edit && <ExpenseForm edit={edit} onDone={() => setEdit(null)} />}
      </Sheet>
      <Sheet open={budgetOpen} onClose={() => setBudgetOpen(false)} title="Monthly budget">
        <BudgetForm onDone={() => setBudgetOpen(false)} />
      </Sheet>
      <RecurringSheet open={recOpen} onClose={() => setRecOpen(false)} today={today} />
    </div>
  );
}

function ExpenseRow({ x, cat, masked }: { x: Expense; cat: ExpenseCategory | undefined; masked: boolean }) {
  const method = PAYMENT_METHODS.find((p) => p.id === x.payment_method)?.label;
  return (
    <>
      <GlassIcon name={cat?.icon ?? 'dots'} color={cat?.color ?? FALLBACK_CAT} size={38} />
      <span className="hist-body">
        <span className="hist-title" style={{ display: 'block' }}>{x.merchant || cat?.name || 'Expense'}</span>
        <span className="hist-sub" style={{ display: 'block' }}>
          {x.merchant && cat ? `${cat.name} · ` : ''}
          {method}
          {x.is_refund ? ' · refund' : ''}
          {x.recurring_id ? ' · auto' : ''}
          {x.receipt_attachment_id ? ' · receipt' : ''}
        </span>
      </span>
      <span className={cls('hist-val', x.is_refund && 'is-good')}>{masked ? <span className="masked-val">••••</span> : x.is_refund ? `+${formatINR(x.amount_minor)}` : formatINR(x.amount_minor)}</span>
    </>
  );
}

function RecurringSheet({ open, onClose, today }: { open: boolean; onClose: () => void; today: string }) {
  const cats = useTable('expense_categories');
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [cat, setCat] = useState('cat_subscriptions');
  const [cadence, setCadence] = useState<'weekly' | 'monthly' | 'yearly'>('monthly');
  const [next, setNext] = useState(addDays(today, 1));
  const [method, setMethod] = useState<PaymentMethod>('upi');
  const [sub, setSub] = useState(true);
  const minor = parseINRToMinor(amount);
  const validNext = /^\d{4}-\d{2}-\d{2}$/.test(next) && Number(next.slice(8, 10)) <= daysInMonth(next);
  return (
    <Sheet open={open} onClose={onClose} title="Recurring expense">
      <Field label="Name">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Netflix, rent, gym fee…" maxLength={80} />
      </Field>
      <div className="grid-2">
        <Field label="Amount (₹)">
          <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Next due">
          <input className="input" type="date" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
      </div>
      <Field label="Repeats">
        <Seg value={cadence} onChange={setCadence} options={[{ id: 'weekly', label: 'Weekly' }, { id: 'monthly', label: 'Monthly' }, { id: 'yearly', label: 'Yearly' }]} />
      </Field>
      <div className="grid-2">
        <Field label="Category">
          <select className="select" value={cat} onChange={(e) => setCat(e.target.value)}>
            {cats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Paid with">
          <select className="select" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Type">
        <Seg value={sub ? 'sub' : 'rec'} onChange={(v) => setSub(v === 'sub')} options={[{ id: 'sub', label: 'Subscription' }, { id: 'rec', label: 'Recurring bill' }]} />
      </Field>
      <button
        className="btn block"
        disabled={!name.trim() || !minor || !validNext}
        onClick={() => {
          // anchor_day keeps a 31st on the 31st (clamped per month) instead of drifting (D-03).
          store.put('recurring_expenses', { id: uid('rec_'), name: name.trim(), amount_minor: minor!, category_id: cat, payment_method: method, cadence, next_date: next, anchor_day: Number(next.slice(8, 10)), is_subscription: sub, active: true, notes: null });
          applyRecurring();
          toast('Recurring expense saved');
          setName('');
          setAmount('');
          onClose();
        }}
      >
        Save
      </button>
    </Sheet>
  );
}
