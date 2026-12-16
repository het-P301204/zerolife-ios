import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadCurated, loadQuotes, type Quote } from './quotes';
import { getSettings, useSettings, updateSettings } from '../data/actions';
import { useTable } from '../data/store';
import { currentRow, isContextTag, nextRotationAt, type ContextTag } from './wisdomEngine';
import { evaluateWisdom, loadSlotCounter, wisdomPools, type WisdomLibrary } from './wisdomRuntime';
import { tsMs } from '../lib/util';

const NAV_DEPTH = 30;

/**
 * ZeroWisdom hook: lazy-loads the bundles, shows the current quote (newest history row of the
 * last 24 h from any source, the widget's included) and rotates it per docs/V2_CONTRACTS.md §B.
 * Evaluated on mount, on resume, on a new day and when relevant records change; never on a timer.
 */
export function useWisdom(today: string) {
  const s = useSettings();
  const [lib, setLib] = useState<WisdomLibrary | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([loadQuotes(), loadCurated()]).then(([q, c]) => {
      if (alive) setLib({ general: q.quotes, curated: c });
    });
    void loadSlotCounter();
    return () => {
      alive = false;
    };
  }, []);

  const history = useTable('quote_history');
  // Records that can change the context (a "meaningful record change" triggers an evaluation).
  const versions = useTable('routine_versions');
  const entries = useTable('routine_entries');
  const vacations = useTable('vacations');
  const sleep = useTable('sleep_logs');
  const expenses = useTable('expenses');
  const workouts = useTable('workouts');
  const goals = useTable('goals');

  const [evalAt, setEvalAt] = useState(() => Date.now());
  const [view, setView] = useState<{ anchor: string; index: number } | null>(null);

  const evaluate = useCallback(
    (manual = false) => {
      if (!lib) return;
      const r = evaluateWisdom(lib, { today, manual });
      setEvalAt(Date.now());
      if (r.wrote) setView(null);
    },
    [lib, today],
  );

  // Idempotent: evaluateWisdom reads the store fresh and writes only when the quote is due.
  // `history` is deliberately not a dependency: our own write must not re-trigger evaluation.
  useEffect(() => {
    evaluate();
  }, [evaluate, versions, entries, vacations, sleep, expenses, workouts, goals, s.quotes, s.timezone]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') evaluate();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [evaluate]);

  const pools = useMemo(() => (lib ? wisdomPools(s.quotes, lib) : null), [lib, s.quotes]);
  const cur = useMemo(() => currentRow(history, evalAt), [history, evalAt]);

  /** Shown history, newest first, starting at the current quote (resolvable rows only). */
  const trail = useMemo(() => {
    if (!cur || !pools) return [];
    const curAt = tsMs(cur.shown_at);
    const older = history
      .filter((r) => r.id !== cur.id && tsMs(r.shown_at) <= curAt && pools.byId.has(r.quote_id))
      .sort((a, b) => tsMs(b.shown_at) - tsMs(a.shown_at));
    const out = [cur];
    for (const r of older) {
      if (out.length >= NAV_DEPTH) break;
      if (r.quote_id !== out[out.length - 1].quote_id) out.push(r);
    }
    return out;
  }, [history, cur, pools]);

  const anchor = cur ? `${cur.id}@${cur.shown_at}` : '';
  const index = view && view.anchor === anchor ? Math.min(view.index, Math.max(0, trail.length - 1)) : 0;
  const row = trail[index] ?? cur;
  const current: Quote | null = row && pools ? (pools.byId.get(row.quote_id) ?? null) : null;
  const tags: ContextTag[] = useMemo(() => (row?.tags ?? []).filter(isContextTag), [row]);
  const eng = s.quotes.engine;
  const nextAt = cur ? nextRotationAt(cur.quote_id, cur.shown_at, eng.minRotateMin, eng.maxRotateMin) : null;

  const shuffle = useCallback(() => evaluate(true), [evaluate]);
  const prev = useCallback(() => setView({ anchor, index: Math.min(index + 1, Math.max(0, trail.length - 1)) }), [anchor, index, trail.length]);
  const next = useCallback(() => setView({ anchor, index: Math.max(0, index - 1) }), [anchor, index]);

  const isFav = current ? s.quotes.favorites.includes(current.id) : false;
  const toggleFav = () => {
    if (!current) return;
    const q = getSettings().quotes;
    const favs = new Set(q.favorites);
    if (favs.has(current.id)) favs.delete(current.id);
    else favs.add(current.id);
    updateSettings({ quotes: { ...q, favorites: [...favs] } });
  };
  const hide = () => {
    if (!current) return;
    const q = getSettings().quotes;
    updateSettings({ quotes: { ...q, hidden: [...new Set([...q.hidden, current.id])] } });
    evaluate(true);
  };
  const curatedFor = (q: Quote | null) => (q && q.c === 'gita' && lib ? (lib.curated.find((g) => g.id === q.id) ?? null) : null);

  return {
    current,
    shuffle,
    isFav,
    toggleFav,
    hide,
    loading: !lib,
    poolSize: pools?.pool.length ?? 0,
    curatedFor,
    general: lib?.general ?? null,
    curated: lib?.curated ?? null,
    /** Context tags the displayed quote was chosen for ([] for manual picks). */
    tags,
    /** Epoch ms when the current quote rotates (evaluated on the next open/resume/change), null when none. */
    nextAt,
    /** Step back / forward through recently shown quotes (view only; writes nothing). */
    prev,
    next,
    canPrev: index < trail.length - 1,
    canNext: index > 0,
    /** Which client picked the displayed quote. */
    source: row?.source ?? null,
  };
}
