/* Expanding glass Quick Add: a compact translucent sheet with the 8 actions as distinct glass icons.
   Smart ordering by local usage counts (localStorage `zerolife.quickUsage`, device-only).
   Choosing an action expands the same sheet into its premium entry form. */
import { useMemo, useSyncExternalStore } from 'react';
import { m } from 'motion/react';
import { Scale, IndianRupee, BookOpen, Dumbbell, ShieldCheck, Mic, Droplet, NotebookPen, ChevronLeft } from 'lucide-react';
import { Sheet } from '../ui/overlays';
import { GlassIcon } from '../ui/glass';
import { MODULE } from '../ui/tokens';
import { WeightForm, ExpenseForm, ReadingForm, WorkoutForm, LearningForm, GrowthForm, WaterForm, JournalForm } from './forms';

export const QUICK_KINDS = ['weight', 'expense', 'reading', 'workout', 'cyber', 'growth', 'water', 'journal'] as const;
export type QuickKind = (typeof QUICK_KINDS)[number];

const ACTIONS: { id: QuickKind; label: string; title: string; Icon: typeof Scale; color: string }[] = [
  { id: 'weight', label: 'Weight', title: 'Log weight', Icon: Scale, color: MODULE.weight.c },
  { id: 'expense', label: 'Expense', title: 'Add expense', Icon: IndianRupee, color: MODULE.expense.c },
  { id: 'reading', label: 'Reading', title: 'Reading', Icon: BookOpen, color: MODULE.reading.c },
  { id: 'workout', label: 'Workout', title: 'Log workout', Icon: Dumbbell, color: MODULE.fitness.c },
  { id: 'cyber', label: 'Cyber', title: 'Cyber learning', Icon: ShieldCheck, color: MODULE.cyber.c },
  { id: 'growth', label: 'Growth', title: 'Self-growth', Icon: Mic, color: MODULE.growth.c },
  { id: 'water', label: 'Water', title: 'Add water', Icon: Droplet, color: MODULE.water.c },
  { id: 'journal', label: 'Journal', title: 'Journal', Icon: NotebookPen, color: MODULE.journal.c },
];

/* ─── usage counts (device-only) ─── */
const USAGE_KEY = 'zerolife.quickUsage';
function readUsage(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(USAGE_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}
function bumpUsage(kind: QuickKind) {
  try {
    const u = readUsage();
    u[kind] = Math.min(1e6, (Number(u[kind]) || 0) + 1);
    localStorage.setItem(USAGE_KEY, JSON.stringify(u));
  } catch {
    /* ordering is a convenience only */
  }
}
/** Most used first; ties keep the default order. */
export function orderedActions() {
  const u = readUsage();
  return ACTIONS.map((a, i) => ({ a, i, n: Number(u[a.id]) || 0 }))
    .sort((x, y) => y.n - x.n || x.i - y.i)
    .map((x) => x.a);
}

/* Shared open state, so any screen can open a specific action. */
let state: { open: boolean; kind: QuickKind | null; seq: number } = { open: false, kind: null, seq: 0 };
const ls = new Set<() => void>();
const set = (s: Omit<typeof state, 'seq'>) => {
  state = { ...s, seq: s.open && !state.open ? state.seq + 1 : state.seq };
  ls.forEach((f) => f());
};
export const openQuickAdd = (kind: QuickKind | null = null) => {
  if (kind) bumpUsage(kind);
  set({ open: true, kind });
};
export const closeQuickAdd = () => set({ open: false, kind: state.kind });

export function QuickAddSheet() {
  const s = useSyncExternalStore(
    (fn) => {
      ls.add(fn);
      return () => ls.delete(fn);
    },
    () => state,
  );
  // Order is fixed for each opening so tiles never jump while the sheet is up.
  const order = useMemo(() => orderedActions(), [s.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  const action = ACTIONS.find((a) => a.id === s.kind);
  const done = () => set({ open: false, kind: null });
  const choose = (k: QuickKind) => {
    bumpUsage(k);
    set({ open: true, kind: k });
  };
  return (
    <Sheet
      open={s.open}
      onClose={done}
      glass={!action}
      className={action ? 'quick-sheet is-form' : 'quick-sheet'}
      ariaLabel={action ? action.title : 'Quick add'}
      title={
        action ? (
          <span className="quick-form-title">
            <button type="button" className="icon-btn sm" onClick={() => set({ open: true, kind: null })} aria-label="Back to quick actions">
              <ChevronLeft size={20} />
            </button>
            <GlassIcon icon={action.Icon} color={action.color} size={30} />
            <span>{action.title}</span>
          </span>
        ) : (
          'Quick add'
        )
      }
    >
      {!action ? (
        <div className="quick-grid" role="list">
          {order.map((a, i) => (
            <m.button
              key={a.id}
              type="button"
              role="listitem"
              className="quick-tile"
              initial={{ opacity: 0, y: 14, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ delay: 0.03 + i * 0.022, type: 'spring', stiffness: 520, damping: 30 }}
              onClick={() => choose(a.id)}
              aria-label={a.title}
            >
              <GlassIcon icon={a.Icon} color={a.color} size={56} radius={19} />
              <span className="quick-label">{a.label}</span>
            </m.button>
          ))}
        </div>
      ) : s.kind === 'weight' ? (
        <WeightForm onDone={done} />
      ) : s.kind === 'expense' ? (
        <ExpenseForm onDone={done} />
      ) : s.kind === 'reading' ? (
        <ReadingForm onDone={done} />
      ) : s.kind === 'workout' ? (
        <WorkoutForm onDone={done} />
      ) : s.kind === 'cyber' ? (
        <LearningForm onDone={done} />
      ) : s.kind === 'growth' ? (
        <GrowthForm onDone={done} />
      ) : s.kind === 'water' ? (
        <WaterForm onDone={done} />
      ) : (
        <JournalForm onDone={done} />
      )}
    </Sheet>
  );
}
