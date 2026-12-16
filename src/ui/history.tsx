/**
 * Shared history primitives (expenses, workouts, weigh-ins, reading sessions, and the learning /
 * wisdom / life screens).
 *
 *   HistoryList  grouped ("Today", "Yesterday", "Mon 14 Dec", "December 2026"), paged list whose rows
 *                are SwipeRows; it runs the remove flow (Undo toast, or a confirm when there is no undo)
 *   SwipeRow     swipe left to reveal Edit / Remove. The same actions are reachable without swiping:
 *                tap the row to edit, or use the "…" button (keyboard, VoiceOver, Switch Control)
 *   FilterChips  single-select chip row with an "All" chip
 *
 * Swipe: pointer events, horizontal only. `touch-action: pan-y` leaves vertical scrolling to the
 * browser, and a gesture that starts vertical is dropped. Transforms are written straight to the
 * element while dragging (no re-render per move); the settle is a 240 ms CSS transition. Nothing
 * runs at rest. Reduced motion and Saver shorten transitions (styles/motion.css) and skip the
 * removal collapse.
 *
 * Deletes: pass `onRemove` that calls `remove(table, id)` from data/actions (never `store.remove`
 * for tables with automatic routine completions) and `onRestore` that calls `restore(table, id)`.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type JSX, type ReactNode, type PointerEvent as RPE } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { toast, confirmDialog } from './overlays';
import { usePerfMode, useReducedMotionPref } from './perf';
import { useSyncStatus } from '../data/store';
import { backendConfigured } from '../data/backend';
import { addDays, dow, fmtMonth, fmtShortDate, weekdayShort } from '../lib/date';
import { cls, haptic } from '../lib/util';
import '../styles/screens-insights.css';

/* ─── labels ─── */
/** "Today", "Yesterday", "Mon 14 Dec" (the year is added outside the current year). */
export function historyDayLabel(d: string, today: string): string {
  if (d === today) return 'Today';
  if (d === addDays(today, -1)) return 'Yesterday';
  const base = `${weekdayShort(dow(d))} ${fmtShortDate(d)}`;
  return d.slice(0, 4) === today.slice(0, 4) ? base : `${base} ${d.slice(0, 4)}`;
}
/** "December 2026". */
export const historyMonthLabel = (d: string) => fmtMonth(d);

/** True while a signed-in device is pulling for the first time: show skeletons, not an empty state. */
export function useAwaitingFirstSync(): boolean {
  const st = useSyncStatus();
  return backendConfigured && st.signedIn && st.lastSyncAt === null && st.syncing;
}

/* ─── SwipeRow ─── */
const ACTION_W = 76;
/** One open row at a time: opening a row closes the previous one. */
let closeOpenRow: (() => void) | null = null;

export interface SwipeRowProps {
  children: ReactNode;
  onEdit?: () => void;
  onRemove?: () => void;
  /** Names the row in action labels: "Edit {label}", "Remove {label}", "More actions for {label}". */
  label?: string;
}

/**
 * A row whose body is the edit target (tap) and which reveals Edit / Remove on a left swipe or via
 * its "…" button. Keep `children` free of interactive elements when `onEdit` is set: the body is
 * rendered inside a <button>.
 */
export function SwipeRow({ children, onEdit, onRemove, label = 'item' }: SwipeRowProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const frontRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const firstActRef = useRef<HTMLButtonElement>(null);
  const focusActs = useRef(false);
  const suppressClick = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number; base: number; dx: number; mode: 'pending' | 'h'; lastX: number; lastT: number; vx: number } | null>(null);
  const actionsId = useId();
  const nActs = (onEdit ? 1 : 0) + (onRemove ? 1 : 0);
  const W = nActs * ACTION_W;

  /** Position the front layer; `instant` skips the settle transition (used while dragging). */
  const apply = useCallback(
    (x: number, instant = false) => {
      const el = frontRef.current;
      const row = rowRef.current;
      if (!el || !row) return;
      el.classList.toggle('is-dragging', instant);
      el.style.transform = x ? `translate3d(${x.toFixed(1)}px,0,0)` : '';
      row.style.setProperty('--reveal', W ? String(Math.max(0, Math.min(1, -x / W))) : '0');
    },
    [W],
  );

  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    apply(open ? -W : 0);
    if (!open) return;
    if (closeOpenRow && closeOpenRow !== close) closeOpenRow();
    closeOpenRow = close;
    if (focusActs.current) {
      focusActs.current = false;
      firstActRef.current?.focus();
    }
    // Only while open: a tap anywhere else closes the row.
    const onDoc = (e: PointerEvent) => {
      if (!rowRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDoc, true);
    return () => {
      document.removeEventListener('pointerdown', onDoc, true);
      if (closeOpenRow === close) closeOpenRow = null;
    };
  }, [open, W, apply, close]);

  const onPointerDown = (e: RPE<HTMLDivElement>) => {
    suppressClick.current = false;
    if (!nActs || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, base: open ? -W : 0, dx: open ? -W : 0, mode: 'pending', lastX: e.clientX, lastT: e.timeStamp, vx: 0 };
  };
  const onPointerMove = (e: RPE<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const ddx = e.clientX - d.x;
    const ddy = e.clientY - d.y;
    if (d.mode === 'pending') {
      if (Math.abs(ddy) > 10 && Math.abs(ddy) >= Math.abs(ddx)) {
        drag.current = null; // a vertical gesture: leave it to the page scroll
        return;
      }
      if (Math.abs(ddx) < 10 || Math.abs(ddx) < Math.abs(ddy) * 1.3) return;
      d.mode = 'h';
      try {
        frontRef.current?.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already released */
      }
    }
    let x = d.base + ddx;
    if (x > 0) x *= 0.22; // resist past closed
    if (x < -W) x = -W + (x + W) * 0.28; // rubber band past fully open
    d.dx = x;
    const dt = Math.max(1, e.timeStamp - d.lastT);
    d.vx = (e.clientX - d.lastX) / dt;
    d.lastX = e.clientX;
    d.lastT = e.timeStamp;
    apply(x, true);
  };
  const endDrag = (e: RPE<HTMLDivElement>, cancelled: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.id !== e.pointerId || d.mode !== 'h') return;
    if (!cancelled) suppressClick.current = true; // the click that follows a swipe must not edit
    const next = cancelled ? open : d.vx < -0.45 ? true : d.vx > 0.45 ? false : d.dx < -W * 0.4;
    if (next !== open) haptic();
    setOpen(next);
    apply(next ? -W : 0); // also settles when `open` did not change (the effect would not run)
  };

  const label2 = label.trim() || 'item';
  return (
    <div ref={rowRef} className={cls('hist-row', open && 'is-open')} style={{ '--acts-w': `${W}px` } as CSSProperties}>
      {nActs > 0 && (
        <div className="hist-acts" id={actionsId} inert={!open} role="group" aria-label={`Actions for ${label2}`}>
          {onEdit && (
            <button
              ref={firstActRef}
              type="button"
              className="hist-act is-edit"
              aria-label={`Edit ${label2}`}
              onClick={() => {
                setOpen(false);
                onEdit();
              }}
              onKeyDown={(e) => e.key === 'Escape' && (setOpen(false), moreRef.current?.focus())}
            >
              <Pencil size={18} aria-hidden />
              <span>Edit</span>
            </button>
          )}
          {onRemove && (
            <button
              ref={onEdit ? undefined : firstActRef}
              type="button"
              className="hist-act is-remove"
              aria-label={`Remove ${label2}`}
              onClick={() => {
                setOpen(false);
                onRemove();
              }}
              onKeyDown={(e) => e.key === 'Escape' && (setOpen(false), moreRef.current?.focus())}
            >
              <Trash2 size={18} aria-hidden />
              <span>Remove</span>
            </button>
          )}
        </div>
      )}
      <div
        ref={frontRef}
        className={cls('hist-front', nActs > 0 && 'is-swipeable')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, false)}
        onPointerCancel={(e) => endDrag(e, true)}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          // While open, a tap on the row body closes it instead of editing.
          if (open && !moreRef.current?.contains(e.target as Node)) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            setOpen(false);
            moreRef.current?.focus();
          }
        }}
      >
        {onEdit ? (
          <button type="button" className="hist-main" onClick={onEdit}>
            {children}
          </button>
        ) : (
          <div className="hist-main">{children}</div>
        )}
        {nActs > 0 && (
          <button
            ref={moreRef}
            type="button"
            className="hist-more"
            aria-label={`More actions for ${label2}`}
            aria-expanded={open}
            aria-controls={actionsId}
            onClick={(e) => {
              // Keyboard / assistive activation (detail 0) moves focus into the revealed actions.
              if (!open && e.detail === 0) focusActs.current = true;
              setOpen((v) => !v);
            }}
          >
            <MoreHorizontal size={18} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

/* ─── HistoryList ─── */
export interface HistoryListProps<T> {
  items: T[];
  /** Stable (module-level or memoised) accessors avoid re-sorting on every render. */
  keyOf: (x: T) => string;
  /** Local ISODate of the item. */
  dateOf: (x: T) => string;
  today: string;
  /** Default 'day'. Headers: "Today", "Yesterday", "Mon 14 Dec" · "December 2026". */
  group?: 'day' | 'month';
  /** Row body; HistoryList wraps it in a SwipeRow. Keep it non-interactive when `onEdit` is set. */
  renderRow: (x: T) => ReactNode;
  onEdit?: (x: T) => void;
  /** Performs the delete; HistoryList shows the Undo toast. */
  onRemove?: (x: T) => void;
  /** Undo. If absent there is no Undo action and a confirm dialog is shown before removing. */
  onRestore?: (x: T) => void;
  /** e.g. "Workout"; used in toast / confirm text and action labels. */
  removeLabel?: string;
  empty?: ReactNode;
  /** Rows rendered per page (default 40), then "Show more". */
  pageSize?: number;
  /* ── optional extras (additive) ── */
  /** Right-aligned summary in a group header, computed over the whole group (e.g. a day's total). */
  groupMeta?: (items: T[]) => ReactNode;
  /** Accessible name of a row for its action buttons (default: removeLabel + date). */
  labelOf?: (x: T) => string;
  /** Show skeleton rows instead of the empty state (e.g. during a first sync). */
  loading?: boolean;
}

interface Group<T> {
  key: string;
  label: string;
  items: T[];
}

export function HistoryList<T>({ items, keyOf, dateOf, today, group = 'day', renderRow, onEdit, onRemove, onRestore, removeLabel, empty, pageSize = 40, groupMeta, labelOf, loading }: HistoryListProps<T>): JSX.Element {
  const [limit, setLimit] = useState(pageSize);
  const listRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotionPref();
  const perf = usePerfMode();
  const collapse = !reduced && perf !== 'saver';
  const noun = removeLabel?.trim() || 'Item';

  // Newest first; the sort is stable, so the caller's order within a date is kept.
  const groups = useMemo(() => {
    const sorted = [...items].sort((a, b) => {
      const da = dateOf(a);
      const db = dateOf(b);
      return da < db ? 1 : da > db ? -1 : 0;
    });
    const out: Group<T>[] = [];
    let cur: Group<T> | null = null;
    for (const x of sorted) {
      const d = dateOf(x);
      const key = group === 'month' ? d.slice(0, 7) : d;
      if (!cur || cur.key !== key) {
        cur = { key, label: group === 'month' ? historyMonthLabel(d) : historyDayLabel(d, today), items: [] };
        out.push(cur);
      }
      cur.items.push(x);
    }
    return out;
  }, [items, dateOf, group, today]);

  const total = items.length;
  const shown = Math.min(total, limit);
  const visible: { g: Group<T>; rows: T[] }[] = [];
  let left = shown;
  for (const g of groups) {
    if (left <= 0) break;
    const rows = g.items.length <= left ? g.items : g.items.slice(0, left);
    left -= rows.length;
    visible.push({ g, rows });
  }

  const doRemove = async (x: T) => {
    if (!onRemove) return;
    if (!onRestore) {
      const ok = await confirmDialog({ title: `Remove this ${noun.toLowerCase()}?`, body: 'This can’t be undone.', danger: true, confirm: 'Remove' });
      if (!ok) return;
    }
    // Keep keyboard / VoiceOver focus in the list: move it to the neighbouring row.
    const root = listRef.current;
    const hadFocus = Boolean(root && root.contains(document.activeElement));
    const keys = root ? [...root.querySelectorAll<HTMLElement>('[data-hist-row]')].map((el) => el.dataset.histRow ?? '') : [];
    const i = keys.indexOf(keyOf(x));
    const nextKey = i >= 0 ? (keys[i + 1] ?? keys[i - 1] ?? null) : null;
    try {
      onRemove(x);
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'Could not remove', { kind: 'err' });
      return;
    }
    haptic();
    if (onRestore) {
      toast(`${noun} removed`, {
        action: {
          label: 'Undo',
          run: () => {
            try {
              onRestore(x);
              toast(`${noun} restored`, { kind: 'info' });
            } catch (e) {
              toast(e instanceof Error && e.message ? e.message : 'Could not restore', { kind: 'err' });
            }
          },
        },
      });
    } else toast(`${noun} removed`);
    if (hadFocus) {
      // After React has committed the removal (one-shot, not a loop).
      window.setTimeout(() => {
        const r = listRef.current;
        if (!r) return;
        const target = nextKey ? r.querySelector<HTMLElement>(`[data-hist-row="${CSS.escape(nextKey)}"] .hist-main, [data-hist-row="${CSS.escape(nextKey)}"] .hist-more`) : null;
        (target ?? r).focus();
      }, 60);
    }
  };

  if (loading && !total) {
    return (
      <div className="hist" aria-busy="true" aria-label="Loading history">
        <div className="hist-card hist-skel">
          {[0, 1, 2].map((k) => (
            <div key={k} className="hist-skel-row">
              <span className="skel" style={{ width: 36, height: 36, borderRadius: 11 }} />
              <span className="grow">
                <span className="skel" style={{ display: 'block', height: 13, width: '62%' }} />
                <span className="skel" style={{ display: 'block', height: 11, width: '38%', marginTop: 7 }} />
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (!total) return <>{empty ?? <div className="hist-empty small muted">Nothing here yet.</div>}</>;

  const more = total - shown;
  return (
    <div className="hist" ref={listRef} tabIndex={-1}>
      <AnimatePresence initial={false}>
        {visible.map(({ g, rows }) => (
          <m.section key={g.key} className="hist-group" exit={collapse ? { opacity: 0, height: 0, transition: { duration: 0.24 } } : undefined}>
            <h3 className="hist-head">
              <span>{g.label}</span>
              {groupMeta && <span className="hist-head-meta">{groupMeta(g.items)}</span>}
            </h3>
            <ul className="hist-card" role="list">
              <AnimatePresence initial={false}>
                {rows.map((x) => {
                  const k = keyOf(x);
                  return (
                    <m.li key={k} className="hist-li" data-hist-row={k} exit={collapse ? { opacity: 0, height: 0, transition: { duration: 0.24, ease: [0.4, 0, 0.2, 1] } } : undefined}>
                      <SwipeRow label={labelOf ? labelOf(x) : `${noun.toLowerCase()}, ${g.label}`} onEdit={onEdit ? () => onEdit(x) : undefined} onRemove={onRemove ? () => void doRemove(x) : undefined}>
                        {renderRow(x)}
                      </SwipeRow>
                    </m.li>
                  );
                })}
              </AnimatePresence>
            </ul>
          </m.section>
        ))}
      </AnimatePresence>
      {more > 0 && (
        <button type="button" className="btn ghost block hist-more-btn" onClick={() => setLimit((l) => l + pageSize)}>
          Show {Math.min(pageSize, more)} more <span className="faint num">· {more.toLocaleString('en-IN')} left</span>
        </button>
      )}
    </div>
  );
}

/* ─── FilterChips ─── */
export interface FilterChipsProps<K extends string> {
  value: K | null;
  onChange: (k: K | null) => void;
  /** `count` (optional, additive) is shown after the label. */
  options: { id: K; label: string; color?: string; count?: number }[];
  allLabel?: string;
  /** Accessible name of the group (default "Filter"). */
  ariaLabel?: string;
}

/** Single-select filter chips. Tapping the active chip again returns to "All". */
export function FilterChips<K extends string>({ value, onChange, options, allLabel = 'All', ariaLabel = 'Filter' }: FilterChipsProps<K>): JSX.Element {
  return (
    <div className="fchips" role="group" aria-label={ariaLabel}>
      <button type="button" className={cls('fchip', value === null && 'on')} aria-pressed={value === null} onClick={() => onChange(null)}>
        {allLabel}
      </button>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          className={cls('fchip', value === o.id && 'on', o.color && 'has-color')}
          aria-pressed={value === o.id}
          style={o.color ? ({ '--fc': o.color } as CSSProperties) : undefined}
          onClick={() => onChange(value === o.id ? null : o.id)}
        >
          {o.color && <i className="fchip-dot" aria-hidden />}
          <span>{o.label}</span>
          {o.count !== undefined && <span className="fchip-count num">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}
