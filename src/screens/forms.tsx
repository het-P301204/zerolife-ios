/* Entry forms shared by the Quick Add sheet and module screens. Every form validates (amount, range and
   date: present, real, and not in the future) and writes through actions.ts. Success is shown only after
   the action returns; store.put is synchronous and local-first, so the save is queued for sync. */
import { useMemo, useState } from 'react';
import { Plus, Minus, Trash2, Paperclip, Smile, Frown, Meh, Laugh, Annoyed, Droplet, Check, Star } from 'lucide-react';
import { useTable, store } from '../data/store';
import { useSettings, logWeight, addExpense, logReading, addBook, logWorkout, logLearning, logGrowth, addWater, today, updateSettings, remove, restore } from '../data/actions';
import { PAYMENT_METHODS, WORKOUT_TYPES } from '../data/defaults';
import type { Expense, Exercise, PaymentMethod, WorkoutType, JournalEntry } from '../data/tables';
import { Field, Seg, Ring, BookCover, sparkFrom, Money } from '../ui/kit';
import { GlassIcon } from '../ui/glass';
import { HoldButton } from '../ui/controls';
import { Ruler } from '../ui/ruler';
import { SegmentedProgress } from '../ui/charts';
import { MODULE } from '../ui/tokens';
import { toast } from '../ui/overlays';
import { parseINRToMinor, formatINR, uid, fmtNum, cls, haptic } from '../lib/util';
import { saveAttachment } from '../data/files';
import { dailyWeights, waterOn, primaryBook, bookProgress } from '../domain/metrics';
import { useTopics } from '../domain/topics';
import { fmtShortDate } from '../lib/date';

type Done = () => void;

const num = (s: string) => {
  const n = Number(String(s).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};

/* ─── shared validation ─── */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function realDate(d: string): boolean {
  if (!DATE_RE.test(d)) return false;
  const [y, m, day] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day && y >= 2000 && y <= 2100;
}
/** Concise date error, or null. Dates default to "not in the future" (today in the user's zone). */
export function dateProblem(d: string, opts: { allowFuture?: boolean } = {}): string | null {
  if (!d) return 'Choose a date';
  if (!realDate(d)) return 'Invalid date';
  if (!opts.allowFuture && d > today()) return 'Can’t be in the future';
  return null;
}
const errText = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return m === 'Invalid date' ? 'Check the date' : m || 'Could not save';
};
/** Runs a store write; reports success only if it returned. */
function attempt(write: () => void, ok: () => void): boolean {
  try {
    write();
  } catch (e) {
    toast(errText(e), { kind: 'err' });
    return false;
  }
  haptic('success');
  ok();
  return true;
}

function DateField({ value, onChange, label = 'Date', allowFuture = false }: { value: string; onChange: (v: string) => void; label?: string; allowFuture?: boolean }) {
  const err = dateProblem(value, { allowFuture });
  return (
    <div className="field">
      <label>{label}</label>
      <input className="input" type="date" value={value} max={allowFuture ? undefined : today()} onChange={(e) => onChange(e.target.value)} aria-invalid={Boolean(err)} required />
      {err && <div className="field-error" role="alert">{err}</div>}
    </div>
  );
}

/* ─── Weight: precision ruler + manual entry (kg, 0.1 steps) ─── */
export function WeightForm({ onDone }: { onDone: Done }) {
  const s = useSettings();
  const logs = useTable('weight_logs');
  const last = dailyWeights(logs).at(-1);
  const seed = last?.kg ?? s.weightGoal.targetKg ?? 70;
  const [kg, setKg] = useState(last ? last.kg.toFixed(1) : '');
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const v = num(kg);
  const valid = v >= 20 && v <= 400;
  const dErr = dateProblem(date);
  const rulerValue = valid ? Math.round(v * 10) / 10 : Math.round(seed * 10) / 10;
  const nudge = (d: number) => setKg((x) => String(Math.round(((num(x) || seed) + d) * 10) / 10));
  const diff = valid && last ? Math.round((v - last.kg) * 10) / 10 : null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || dErr) return;
        const kgv = Math.round(v * 100) / 100;
        attempt(
          () => logWeight(date, kgv, note.trim() || null),
          () => {
            toast(`Logged ${fmtNum(kgv, 2)} kg`);
            onDone();
          },
        );
      }}
    >
      <div className="weigh-display" aria-live="polite">
        <span className="weigh-num num">{valid ? v.toFixed(1) : '—'}</span>
        <span className="weigh-unit">kg</span>
      </div>
      <div className="weigh-sub">
        {last ? (
          <>
            {diff !== null && diff !== 0 ? <b className={cls('num', (s.weightGoal.mode === 'loss' ? diff < 0 : s.weightGoal.mode === 'gain' ? diff > 0 : false) ? 'is-good' : 'is-neutral')}>{diff > 0 ? '+' : '−'}{Math.abs(diff).toFixed(1)}</b> : null}
            <span className="faint">
              {diff !== null && diff !== 0 ? ' vs ' : 'Last '}
              {fmtNum(last.kg, 1)} kg · {fmtShortDate(last.date)}
            </span>
          </>
        ) : (
          <span className="faint">First weigh-in</span>
        )}
      </div>
      <Ruler value={rulerValue} onChange={(x) => setKg(x.toFixed(1))} min={20} max={400} color={MODULE.weight.c} ariaLabel="Weight ruler" unit="kg" />
      <div className="weigh-manual">
        <button type="button" className="icon-btn" aria-label="Decrease by 0.1 kg" onClick={() => nudge(-0.1)}>
          <Minus size={18} />
        </button>
        <input className="input weigh-input" inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} placeholder="0.0" aria-label="Weight in kilograms" aria-invalid={kg !== '' && !valid} />
        <button type="button" className="icon-btn" aria-label="Increase by 0.1 kg" onClick={() => nudge(0.1)}>
          <Plus size={18} />
        </button>
      </div>
      {kg !== '' && !valid && <div className="field-error" style={{ textAlign: 'center', marginTop: -6, marginBottom: 10 }}>20–400 kg</div>}
      <div className="grid-2">
        <DateField value={date} onChange={setDate} />
        <Field label="Note">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" maxLength={300} />
        </Field>
      </div>
      <button className="btn block" disabled={!valid || Boolean(dErr)}>
        <Check size={18} /> Save {valid ? `${v.toFixed(1)} kg` : 'weight'}
      </button>
    </form>
  );
}

/* ─── Expense: large ₹ amount, quick amounts, colourful categories, payment method, refund toggle ─── */
const QUICK_AMOUNTS = [50, 100, 200, 500, 1000, 2000];
export function ExpenseForm({ onDone, edit }: { onDone: Done; edit?: Expense }) {
  const cats = useTable('expense_categories').filter((c) => !c.archived).sort((a, b) => a.sort - b.sort);
  const [amount, setAmount] = useState(edit ? String(edit.amount_minor / 100) : '');
  const [refund, setRefund] = useState(Boolean(edit?.is_refund));
  const [cat, setCat] = useState(edit?.category_id ?? cats[0]?.id ?? 'cat_other');
  const [method, setMethod] = useState<PaymentMethod>(edit?.payment_method ?? 'upi');
  const [date, setDate] = useState(edit?.local_date ?? today());
  const [merchant, setMerchant] = useState(edit?.merchant ?? '');
  const [notes, setNotes] = useState(edit?.notes ?? '');
  const [receipt, setReceipt] = useState<string | null>(edit?.receipt_attachment_id ?? null);
  const minor = parseINRToMinor(amount);
  const dErr = dateProblem(date);
  const amountErr = amount.trim() !== '' && !minor ? 'Enter an amount' : null;
  const label = minor ? `${refund ? '+' : ''}${formatINR(minor)}` : '';
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!minor || dErr) return;
        attempt(
          () =>
            addExpense({
              id: edit?.id,
              local_date: date,
              amount_minor: minor,
              currency: 'INR',
              category_id: cat,
              merchant: merchant.trim() || null,
              payment_method: method,
              notes: notes.trim() || null,
              receipt_attachment_id: receipt,
              recurring_id: edit?.recurring_id ?? null,
              is_refund: refund,
            }),
          () => {
            toast(edit ? `Updated ${label}${refund ? ' refund' : ''}` : refund ? `${label} refund` : `Added ${label}`);
            onDone();
          },
        );
      }}
    >
      <div className="exp-kind">
        <Seg value={refund ? 'refund' : 'expense'} onChange={(v) => setRefund(v === 'refund')} ariaLabel="Entry type" options={[{ id: 'expense', label: 'Expense' }, { id: 'refund', label: 'Refund' }]} />
      </div>
      <label className={cls('amount-display', refund && 'is-refund', amountErr && 'is-invalid')}>
        <span className="amount-cur" aria-hidden>
          {refund ? '+₹' : '₹'}
        </span>
        <input className="amount-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" aria-label={refund ? 'Refund amount in rupees' : 'Amount in rupees'} aria-invalid={Boolean(amountErr)} autoFocus={!edit} />
      </label>
      <div className="quick-amounts" role="group" aria-label="Quick amounts">
        {QUICK_AMOUNTS.map((n) => (
          <button type="button" key={n} className={cls('chip', minor === n * 100 ? 'on' : 'ghost')} onClick={() => setAmount(String(n))}>
            ₹{n.toLocaleString('en-IN')}
          </button>
        ))}
      </div>
      <div className="field">
        <label>Category</label>
        <div className="cat-grid" role="radiogroup" aria-label="Category">
          {cats.map((c) => (
            <button type="button" key={c.id} role="radio" aria-checked={cat === c.id} className={cls('cat-tile', cat === c.id && 'on')} style={{ ['--accent' as string]: c.color }} onClick={() => setCat(c.id)}>
              <GlassIcon name={c.icon} color={c.color} size={40} variant={cat === c.id ? 'solid' : 'soft'} />
              <span>{c.name}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label>Paid with</label>
        <div className="pill-tabs" style={{ margin: '0 calc(-1 * 20px)', padding: '2px 20px 4px' }} role="radiogroup" aria-label="Payment method">
          {PAYMENT_METHODS.map((p) => (
            <button type="button" key={p.id} role="radio" aria-checked={method === p.id} className={cls('chip', method === p.id ? 'on' : 'ghost')} onClick={() => setMethod(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid-2">
        <DateField value={date} onChange={setDate} />
        <Field label="Merchant">
          <input className="input" value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="Optional" maxLength={120} />
        </Field>
      </div>
      <Field label="Notes">
        <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" maxLength={500} />
      </Field>
      <label className="btn secondary sm" style={{ marginBottom: 14 }}>
        <Paperclip size={16} /> {receipt ? 'Receipt attached' : 'Attach receipt'}
        {receipt && <Check size={15} color="var(--ok)" />}
        <input
          type="file"
          accept="image/*,application/pdf"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              setReceipt(await saveAttachment(f, 'receipt', date));
            } catch (err) {
              toast(errText(err), { kind: 'err' });
            }
          }}
        />
      </label>
      <div className="row">
        {edit && (
          <HoldButton
            ariaLabel="Delete expense"
            onConfirm={() => {
              const id = edit.id;
              remove('expenses', id);
              toast('Expense deleted', { action: { label: 'Undo', run: () => restore('expenses', id) } });
              onDone();
            }}
          >
            <Trash2 size={18} />
          </HoldButton>
        )}
        <button className={cls('btn grow', refund && 'refund-btn')} disabled={!minor || Boolean(dErr)}>
          {edit ? 'Save changes' : minor ? (refund ? <>Add <Money minor={minor} className="btn-money" /> refund</> : <>Add <Money minor={minor} className="btn-money" /></>) : refund ? 'Add refund' : 'Add expense'}
        </button>
      </div>
    </form>
  );
}

/* ─── Reading: quick page increments, manual entry, segmented progress, the right book ─── */
export function ReadingForm({ onDone, bookId: initialBook }: { onDone: Done; bookId?: string }) {
  const s = useSettings();
  const allBooks = useTable('books');
  const books = allBooks.filter((b) => b.status === 'reading');
  const primary = primaryBook(allBooks, s.reading.primaryBookId);
  const [bookId, setBookId] = useState(initialBook ?? primary?.id ?? books[0]?.id ?? '');
  const book = books.find((b) => b.id === bookId) ?? books[0] ?? null;
  const [toPage, setToPage] = useState('');
  const [mins, setMins] = useState('');
  const [adding, setAdding] = useState(books.length === 0);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [total, setTotal] = useState('');

  if (adding) {
    const totalN = Math.round(num(total));
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          try {
            const b = addBook({ title: title.trim(), author: author.trim() || null, total_pages: totalN > 0 ? totalN : null });
            setBookId(b.id);
            setAdding(false);
            toast('Added to your shelf');
          } catch (err) {
            toast(errText(err), { kind: 'err' });
          }
        }}
      >
        <Field label="Title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
        </Field>
        <div className="grid-2">
          <Field label="Author">
            <input className="input" value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Optional" maxLength={120} />
          </Field>
          <Field label="Total pages">
            <input className="input" inputMode="numeric" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="Optional" />
          </Field>
        </div>
        <button className="btn gold block" disabled={!title.trim()}>
          Add book
        </button>
        {books.length > 0 && (
          <button type="button" className="btn ghost block mt-8" onClick={() => setAdding(false)}>
            Cancel
          </button>
        )}
      </form>
    );
  }
  const commit = (opts: { pages?: number; toPage?: number }, target?: EventTarget) => {
    if (!book) return;
    let res: ReturnType<typeof logReading>;
    try {
      res = logReading(book.id, { ...opts, duration_min: num(mins) > 0 ? Math.round(num(mins)) : null });
    } catch (err) {
      toast(errText(err), { kind: 'err' });
      return;
    }
    if (!res) {
      toast('No new pages to record', { kind: 'info' });
      return;
    }
    haptic('success');
    if (target) sparkFrom(target);
    toast(res.finished ? `Finished “${book.title}”` : `+${res.pages} pages`);
    onDone();
  };
  const tp = Math.round(num(toPage));
  const cap = book ? (book.total_pages ?? book.current_page + 5000) : 0;
  const tpValid = Boolean(book) && Number.isFinite(tp) && tp > (book?.current_page ?? 0) && tp <= cap;
  const prog = book ? bookProgress(book) : null;
  const left = book?.total_pages ? book.total_pages - book.current_page : null;
  return (
    <div>
      {books.length > 1 && (
        <div className="shelf" style={{ marginBottom: 8, paddingLeft: 20, paddingRight: 20, marginLeft: -20, marginRight: -20 }} role="radiogroup" aria-label="Book">
          {books.map((b) => (
            <button key={b.id} type="button" role="radio" aria-checked={b.id === book?.id} className={cls('shelf-pick', b.id === book?.id && 'on')} onClick={() => setBookId(b.id)} aria-label={b.title}>
              <BookCover title={b.title} author={b.author} url={b.cover_url} width={58} />
            </button>
          ))}
        </div>
      )}
      {book && (
        <div className="read-head">
          <BookCover title={book.title} author={book.author} url={book.cover_url} width={56} />
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="read-title">{book.title}</div>
            <div className="small muted num">
              Page <b style={{ color: 'var(--text)' }}>{book.current_page}</b>
              {book.total_pages ? ` of ${book.total_pages}` : ''}
              {left !== null && left > 0 ? <span className="faint"> · {left} left</span> : null}
            </div>
            <div style={{ marginTop: 8 }}>
              <SegmentedProgress value={prog} segments={16} label={`${book.title} progress`} />
            </div>
          </div>
        </div>
      )}
      <div className="page-steps" role="group" aria-label="Add pages">
        {[1, 5, 10, 20].map((n) => (
          <button key={n} type="button" className="page-step" disabled={!book || (book.total_pages !== null && book.current_page >= book.total_pages)} onClick={(e) => commit({ pages: n }, e.currentTarget)}>
            +{n}
          </button>
        ))}
      </div>
      <div className="grid-2">
        <Field label="Now on page">
          <input className="input" inputMode="numeric" value={toPage} onChange={(e) => setToPage(e.target.value)} placeholder={book ? String(book.current_page + 1) : ''} aria-invalid={toPage !== '' && !tpValid} />
        </Field>
        <Field label="Minutes">
          <input className="input" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
      {toPage && !tpValid && book && (
        <div className="field-error" style={{ marginTop: -6, marginBottom: 10 }}>
          {book.current_page + 1}–{cap}
        </div>
      )}
      <button className="btn gold block" disabled={!tpValid} onClick={(e) => commit({ toPage: tp }, e.currentTarget)}>
        Update progress
      </button>
      <button type="button" className="btn ghost block mt-8" onClick={() => setAdding(true)}>
        <Plus size={16} /> Another book
      </button>
    </div>
  );
}

/* ─── Workout ─── */
export function WorkoutForm({ onDone }: { onDone: Done }) {
  const [type, setType] = useState<WorkoutType>('push');
  const [date, setDate] = useState(today());
  const [mins, setMins] = useState('');
  const [notes, setNotes] = useState('');
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const dErr = dateProblem(date);
  const upd = (i: number, ex: Exercise) => setExercises((xs) => xs.map((x, j) => (j === i ? ex : x)));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (dErr) return;
        const clean = exercises.filter((x) => x.name.trim()).map((x) => ({ name: x.name.trim(), sets: x.sets.filter((s) => s.reps || s.kg) }));
        attempt(
          () => logWorkout({ local_date: date, type, title: null, duration_min: num(mins) > 0 ? Math.round(num(mins)) : null, exercises: clean, notes: notes.trim() || null }),
          () => {
            toast('Workout logged · gym done');
            onDone();
          },
        );
      }}
    >
      <div className="field">
        <label>Workout</label>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }} role="radiogroup" aria-label="Workout type">
          {WORKOUT_TYPES.map((t) => (
            <button type="button" key={t.id} role="radio" aria-checked={type === t.id} className={cls('chip', type === t.id ? 'on mint-on' : 'ghost')} onClick={() => setType(t.id as WorkoutType)}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid-2">
        <DateField value={date} onChange={setDate} />
        <Field label="Minutes">
          <input className="input" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
      <div className="field">
        <label>Exercises</label>
        {exercises.map((ex, i) => (
          <div key={i} className="card flat" style={{ padding: 12, marginBottom: 8 }}>
            <div className="row">
              <input className="input" value={ex.name} onChange={(e) => upd(i, { ...ex, name: e.target.value })} placeholder="Exercise" maxLength={80} />
              <button type="button" className="icon-btn sm" onClick={() => setExercises((xs) => xs.filter((_, j) => j !== i))} aria-label="Remove exercise">
                <Trash2 size={16} />
              </button>
            </div>
            {ex.sets.map((s, k) => (
              <div key={k} className="row mt-8">
                <span className="tiny faint num" style={{ width: 38 }}>Set {k + 1}</span>
                <input className="input" style={{ minHeight: 42 }} inputMode="numeric" placeholder="reps" value={s.reps ?? ''} onChange={(e) => upd(i, { ...ex, sets: ex.sets.map((x, j) => (j === k ? { ...x, reps: e.target.value ? Math.round(num(e.target.value)) || null : null } : x)) })} />
                <input className="input" style={{ minHeight: 42 }} inputMode="decimal" placeholder="kg" value={s.kg ?? ''} onChange={(e) => upd(i, { ...ex, sets: ex.sets.map((x, j) => (j === k ? { ...x, kg: e.target.value ? num(e.target.value) || null : null } : x)) })} />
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
      <button className="btn block fitness-btn" disabled={Boolean(dErr)}>
        Log workout
      </button>
    </form>
  );
}

/* ─── Cybersecurity learning (topic id stored in `category`, V2 §A) ─── */
export function LearningForm({ onDone }: { onDone: Done }) {
  const topics = useTopics('cyber');
  const [topic, setTopic] = useState('');
  const [category, setCategory] = useState(topics[0]?.id ?? '');
  const [mins, setMins] = useState('30');
  const [date, setDate] = useState(today());
  const [resources, setResources] = useState('');
  const [notes, setNotes] = useState('');
  const [takeaways, setTakeaways] = useState('');
  const [practical, setPractical] = useState('');
  const [status, setStatus] = useState<'completed' | 'in_progress'>('completed');
  const dErr = dateProblem(date);
  const cat = topics.some((t) => t.id === category) ? category : (topics[0]?.id ?? '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!topic.trim() || dErr) return;
        attempt(
          () => logLearning({ local_date: date, topic: topic.trim(), category: cat, duration_min: num(mins) > 0 ? Math.round(num(mins)) : null, resources: resources.trim() || null, notes: notes.trim() || null, takeaways: takeaways.trim() || null, practical: practical.trim() || null, status }),
          () => {
            toast('Learning saved');
            onDone();
          },
        );
      }}
    >
      <Field label="Topic">
        <input className="input" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="ISO 27001 Annex A" maxLength={200} autoFocus />
      </Field>
      <div className="field">
        <label>Area</label>
        <div className="pill-tabs" style={{ margin: '0 -20px', padding: '2px 20px 4px' }} role="radiogroup" aria-label="Area">
          {topics.map((t) => (
            <button type="button" key={t.id} role="radio" aria-checked={cat === t.id} className={cls('chip', cat === t.id ? 'on' : 'ghost')} style={cat === t.id ? { background: t.color } : undefined} onClick={() => setCategory(t.id)}>
              {t.name}
            </button>
          ))}
        </div>
      </div>
      <div className="grid-2">
        <Field label="Minutes">
          <input className="input" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} />
        </Field>
        <DateField value={date} onChange={setDate} />
      </div>
      <Field label="Status">
        <Seg value={status} onChange={setStatus} options={[{ id: 'completed', label: 'Completed' }, { id: 'in_progress', label: 'In progress' }]} />
      </Field>
      <Field label="Key takeaways">
        <textarea className="textarea" value={takeaways} onChange={(e) => setTakeaways(e.target.value)} maxLength={4000} />
      </Field>
      <Field label="Practical">
        <input className="input" value={practical} onChange={(e) => setPractical(e.target.value)} placeholder="Lab, CTF, audit exercise" maxLength={500} />
      </Field>
      <Field label="Resources">
        <input className="input" value={resources} onChange={(e) => setResources(e.target.value)} placeholder="Course, room, book, link" maxLength={500} />
      </Field>
      <Field label="Notes">
        <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={8000} />
      </Field>
      <button className="btn block cyber-btn" disabled={!topic.trim() || Boolean(dErr)}>
        Save learning
      </button>
    </form>
  );
}

/* ─── Self-growth (topic id stored in `category`) ─── */
export function GrowthForm({ onDone }: { onDone: Done }) {
  const topics = useTopics('growth');
  const [category, setCategory] = useState(topics[0]?.id ?? '');
  const [activity, setActivity] = useState('');
  const [mins, setMins] = useState('20');
  const [date, setDate] = useState(today());
  const [learned, setLearned] = useState('');
  const [reflection, setReflection] = useState('');
  const [resources, setResources] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  const dErr = dateProblem(date);
  const cat = topics.some((t) => t.id === category) ? category : (topics[0]?.id ?? '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!activity.trim() || dErr) return;
        attempt(
          () => logGrowth({ local_date: date, category: cat, activity: activity.trim(), duration_min: num(mins) > 0 ? Math.round(num(mins)) : null, notes: null, learned: learned.trim() || null, reflection: reflection.trim() || null, resources: resources.trim() || null, rating }),
          () => {
            toast('Practice saved');
            onDone();
          },
        );
      }}
    >
      <div className="field">
        <label>Skill</label>
        <div className="pill-tabs" style={{ margin: '0 -20px', padding: '2px 20px 4px' }} role="radiogroup" aria-label="Skill">
          {topics.map((t) => (
            <button type="button" key={t.id} role="radio" aria-checked={cat === t.id} className={cls('chip', cat === t.id ? 'on' : 'ghost')} style={cat === t.id ? { background: t.color } : undefined} onClick={() => setCategory(t.id)}>
              {t.name}
            </button>
          ))}
        </div>
      </div>
      <Field label="Practice">
        <input className="input" value={activity} onChange={(e) => setActivity(e.target.value)} placeholder="2-minute talk on…" maxLength={200} />
      </Field>
      <div className="grid-2">
        <Field label="Minutes">
          <input className="input" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} />
        </Field>
        <DateField value={date} onChange={setDate} />
      </div>
      <Field label="Learned">
        <textarea className="textarea" value={learned} onChange={(e) => setLearned(e.target.value)} maxLength={4000} />
      </Field>
      <Field label="Reflection">
        <textarea className="textarea" value={reflection} onChange={(e) => setReflection(e.target.value)} maxLength={4000} />
      </Field>
      <Field label="Resources">
        <input className="input" value={resources} onChange={(e) => setResources(e.target.value)} placeholder="Optional" maxLength={500} />
      </Field>
      <div className="field">
        <label>Rating</label>
        <div className="row" style={{ gap: 6 }} role="radiogroup" aria-label="Rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <button type="button" key={n} role="radio" aria-checked={rating === n} className={cls('star-btn', rating !== null && n <= rating && 'on')} onClick={() => setRating(rating === n ? null : n)} aria-label={`${n} of 5`}>
              <Star size={22} fill={rating !== null && n <= rating ? 'currentColor' : 'none'} />
            </button>
          ))}
        </div>
      </div>
      <button className="btn block growth-btn" disabled={!activity.trim() || Boolean(dErr)}>
        Save practice
      </button>
    </form>
  );
}

/* ─── Water ─── */
export function WaterForm({ onDone }: { onDone?: Done }) {
  const s = useSettings();
  const logs = useTable('water_logs');
  const t = today();
  const total = waterOn(logs, t);
  const [custom, setCustom] = useState('');
  const add = (ml: number, target?: EventTarget) => {
    let row: { id: string };
    try {
      row = addWater(ml);
    } catch (err) {
      toast(errText(err), { kind: 'err' });
      return;
    }
    const id = row.id;
    haptic();
    if (target) sparkFrom(target);
    // Undo removes exactly the entry this toast announced (D-20).
    toast(`+${ml} ml`, { action: { label: 'Undo', run: () => store.remove('water_logs', id) } });
  };
  const customN = num(custom);
  return (
    <div>
      <div style={{ display: 'grid', placeItems: 'center', margin: '4px 0 18px' }}>
        <Ring value={s.water.dailyMl ? total / s.water.dailyMl : null} size={156} stroke={12} tone="water" label={`${fmtNum(total / 1000, 2)} of ${(s.water.dailyMl / 1000).toFixed(1)} litres`}>
          <Droplet size={18} color={MODULE.water.c} aria-hidden />
          <div className="big-num" style={{ fontSize: 26, marginTop: 2 }}>{fmtNum(total / 1000, 2)} L</div>
          <div className="tiny muted num">of {(s.water.dailyMl / 1000).toFixed(1)} L</div>
        </Ring>
      </div>
      <div className="page-steps water-steps" role="group" aria-label="Add water">
        {[100, 250, 500].map((ml) => (
          <button key={ml} type="button" className="page-step" onClick={(e) => add(ml, e.currentTarget)}>
            +{ml}
            <small>ml</small>
          </button>
        ))}
      </div>
      <div className="row mt-16">
        <input className="input" inputMode="numeric" placeholder="Custom ml" value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Custom amount in millilitres" />
        <button
          type="button"
          className="btn"
          disabled={!(customN > 0 && customN <= 5000)}
          onClick={(e) => {
            add(Math.round(customN), e.currentTarget);
            setCustom('');
          }}
        >
          Add
        </button>
      </div>
      {onDone && (
        <button type="button" className="btn ghost block mt-16" onClick={onDone}>
          Done
        </button>
      )}
    </div>
  );
}

/* ─── Journal ─── */
const MOODS = [
  { v: 1, Icon: Frown, label: 'Low', color: '#A8A5FF' },
  { v: 2, Icon: Annoyed, label: 'Meh', color: '#91DFE6' },
  { v: 3, Icon: Meh, label: 'Okay', color: '#E7D3AE' },
  { v: 4, Icon: Smile, label: 'Good', color: '#C5EC95' },
  { v: 5, Icon: Laugh, label: 'Great', color: '#F8CF85' },
];
export function JournalForm({ onDone, edit }: { onDone: Done; edit?: JournalEntry }) {
  const [date, setDate] = useState(edit?.local_date ?? today());
  const [title, setTitle] = useState(edit?.title ?? '');
  const [body, setBody] = useState(edit?.body ?? '');
  const [mood, setMood] = useState<number | null>(edit?.mood ?? null);
  const [grat, setGrat] = useState<string[]>(edit?.gratitude?.length ? edit.gratitude : ['', '', '']);
  const [wins, setWins] = useState(edit?.achievements?.join('\n') ?? '');
  const [tags, setTags] = useState(edit?.tags?.join(', ') ?? '');
  const dErr = dateProblem(date);
  const hasContent = Boolean(body.trim() || grat.some((g) => g.trim()));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!hasContent || dErr) return;
        attempt(
          () =>
            store.put('journal_entries', {
              id: edit?.id ?? uid('jr_'),
              local_date: date,
              title: title.trim() || null,
              body: body.trim(),
              mood,
              gratitude: grat.map((g) => g.trim()).filter(Boolean),
              achievements: wins.split('\n').map((x) => x.trim()).filter(Boolean),
              tags: tags.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, 12),
            }),
          () => {
            toast('Saved privately');
            onDone();
          },
        );
      }}
    >
      <div className="field">
        <label>Mood</label>
        <div className="mood-row" role="radiogroup" aria-label="Mood">
          {MOODS.map(({ v, Icon: I, label, color }) => (
            <button type="button" key={v} role="radio" aria-checked={mood === v} className={cls('mood-btn', mood === v && 'on')} onClick={() => setMood(mood === v ? null : v)} aria-label={label}>
              <GlassIcon icon={I} color={color} size={48} variant={mood === v ? 'solid' : 'soft'} />
            </button>
          ))}
        </div>
      </div>
      <div className="grid-2">
        <DateField value={date} onChange={setDate} />
        <Field label="Title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Optional" maxLength={200} />
        </Field>
      </div>
      <Field label="Reflection">
        <textarea className="textarea" style={{ minHeight: 140 }} value={body} onChange={(e) => setBody(e.target.value)} placeholder="How was today?" maxLength={20000} />
      </Field>
      <div className="field">
        <label>Grateful for</label>
        {grat.map((g, i) => (
          <input key={i} className="input" style={{ marginBottom: 6 }} value={g} onChange={(e) => setGrat((xs) => xs.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`${i + 1}.`} maxLength={200} />
        ))}
      </div>
      <Field label="Wins (one per line)">
        <textarea className="textarea" value={wins} onChange={(e) => setWins(e.target.value)} maxLength={4000} />
      </Field>
      <Field label="Tags">
        <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="work, family" />
      </Field>
      <button className="btn block" disabled={!hasContent || Boolean(dErr)}>
        Save entry
      </button>
    </form>
  );
}

/* ─── Budget editor (used in settings and expenses) ─── */
export function BudgetForm({ onDone }: { onDone: Done }) {
  const s = useSettings();
  const [v, setV] = useState(s.expenses.monthlyBudgetMinor ? String(s.expenses.monthlyBudgetMinor / 100) : '');
  const minor = useMemo(() => (v.trim() ? parseINRToMinor(v) : null), [v]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        updateSettings({ expenses: { monthlyBudgetMinor: v.trim() ? minor : null } });
        toast(v.trim() ? `Budget ${formatINR(minor!)}` : 'Budget removed');
        onDone();
      }}
    >
      <label className="amount-display">
        <span className="amount-cur" aria-hidden>
          ₹
        </span>
        <input className="amount-input" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} placeholder="No budget" aria-label="Monthly budget in rupees" autoFocus />
      </label>
      <p className="neutral-note" style={{ textAlign: 'center', margin: '0 0 14px' }}>Empty = no budget</p>
      <button className="btn block" disabled={Boolean(v.trim()) && !minor}>
        Save budget
      </button>
    </form>
  );
}
