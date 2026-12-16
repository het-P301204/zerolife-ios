/**
 * ZeroWisdom runtime: the store-backed half of the engine. Gathers detection input from local
 * tables, applies the §B rotation rule and writes bounded `quote_history` rows. No React, no
 * timers, no network: everything reads the in-memory store synchronously, so it works offline
 * and two evaluations in a row (StrictMode, resume + record change) never double-write.
 */
import { store } from '../data/store';
import { getSettings } from '../data/actions';
import type { ISODate, QuoteHistory, SettingsData } from '../data/tables';
import { buildPool, gitaToQuote, type GitaCurated, type Quote } from './quotes';
import { currentStreak, dayActivities, daySummaries, indexEntries, isVacation, sortVersions, versionFor } from './routine';
import { countIn, gymDays, kindIds, spendBetween } from './metrics';
import { addDays, startOfMonth } from '../lib/date';
import { tsMs } from '../lib/util';
import {
  RANDOM_ONLY_MIX,
  currentRow,
  detectContext,
  nextRotationAt,
  recentTagsFrom,
  selectQuoteDetailed,
  type ContextDay,
  type ContextInput,
  type Selection,
  type WisdomContext,
} from './wisdomEngine';

export const QUOTE_SLOTS = 200;
export const QUOTE_SLOT_META = 'quoteSlot';
const APP_ID = /^qh:app:(\d{1,3})$/;

export interface WisdomLibrary {
  general: Quote[];
  curated: GitaCurated[];
}

export interface WisdomPools {
  /** Mode pool (hidden removed), as the library screen and shuffle bag see it. */
  pool: Quote[];
  poolIds: Set<string>;
  /** Non-Gita part of the pool (general + custom). */
  text: Quote[];
  /** Curated verses in the pool. */
  verses: GitaCurated[];
  /** Every known quote (any mode, hidden included) for resolving history rows. */
  byId: Map<string, Quote>;
}

export function wisdomPools(prefs: SettingsData['quotes'], lib: WisdomLibrary): WisdomPools {
  const pool = buildPool(prefs.mode, prefs, lib.general, lib.curated);
  const poolIds = new Set(pool.map((q) => q.id));
  const custom: Quote[] = (prefs.custom ?? []).filter((c) => c && typeof c.t === 'string' && c.t.trim()).map((c) => ({ id: c.id, t: c.t, c: c.c || 'custom', custom: true }));
  const byId = new Map<string, Quote>();
  for (const q of lib.general) byId.set(q.id, q);
  for (const g of lib.curated) byId.set(g.id, gitaToQuote(g));
  for (const q of custom) byId.set(q.id, q);
  return {
    pool,
    poolIds,
    text: pool.filter((q) => q.c !== 'gita'),
    verses: lib.curated.filter((g) => poolIds.has(g.id)),
    byId,
  };
}

/** Detection input from the local store for `today` at `now`. */
export function gatherContextInput(today: ISODate, now: Date = new Date()): ContextInput {
  const s = getSettings();
  const versions = store.all('routine_versions');
  const sorted = sortVersions(versions);
  const vacations = store.all('vacations');
  const entries = store.all('routine_entries');
  const idx = indexEntries(entries);
  const days: ContextDay[] = [];
  for (let i = 7; i >= 0; i--) {
    const d = addDays(today, -i);
    days.push({ date: d, vacation: isVacation(d, vacations), acts: dayActivities(d, sorted, vacations, idx) });
  }
  const workouts = store.all('workouts');
  const from = addDays(today, -7);
  const monthStart = startOfMonth(today);
  // A 30-day window is enough to know whether the streak reaches LONG_STREAK_DAYS.
  const streak = currentStreak(daySummaries(addDays(today, -30), today, versions, vacations, idx), today, s.streakThreshold);
  return {
    now,
    today,
    tz: s.timezone,
    office: s.office,
    sleep: s.sleep,
    days,
    routine: versionFor(today, sorted)?.activities ?? [],
    workoutDates: workouts.filter((w) => w.local_date >= from && w.local_date <= today).map((w) => w.local_date),
    sleepLogs: store.all('sleep_logs').filter((l) => l.local_date >= addDays(today, -1) && l.local_date <= today),
    spend: { monthMinor: spendBetween(store.all('expenses'), monthStart, today), budgetMinor: s.expenses.monthlyBudgetMinor },
    gym: { monthCount: countIn(gymDays(entries, workouts, kindIds(versions, 'gym')), monthStart, today), monthTarget: s.gym.monthlyTarget },
    streak,
    goals: store.all('goals'),
    history: store.all('quote_history'),
  };
}

/* ─── Bounded slots ─── */

let slotCounter: number | null = null;

/** Load the device's slot counter from store meta (best effort; rows written by any device take precedence). */
export async function loadSlotCounter(): Promise<void> {
  if (slotCounter !== null) return;
  const v = await store.meta<number>(QUOTE_SLOT_META);
  if (slotCounter === null && typeof v === 'number' && Number.isFinite(v)) slotCounter = ((Math.floor(v) % QUOTE_SLOTS) + QUOTE_SLOTS) % QUOTE_SLOTS;
}

/** Test hook: forget the in-memory counter. */
export function resetSlotCounter() {
  slotCounter = null;
}

/**
 * Next app slot. The newest synced `qh:app:*` row wins (devices sharing the account continue one
 * sequence instead of overwriting each other's recent rows); the meta counter covers an empty history.
 */
export function nextAppSlot(history: Pick<QuoteHistory, 'id' | 'shown_at' | 'deleted_at'>[]): number {
  let newest = -1;
  let newestAt = -Infinity;
  for (const r of history) {
    const m = APP_ID.exec(r.id);
    if (!m || r.deleted_at) continue;
    const slot = Number(m[1]);
    if (slot >= QUOTE_SLOTS) continue;
    const at = tsMs(r.shown_at);
    if (at > newestAt) {
      newest = slot;
      newestAt = at;
    } else if (at === newestAt && slotCounter !== null && (slot + 1) % QUOTE_SLOTS === slotCounter) newest = slot; // same-ms tie: trust our own last write
  }
  if (newest < 0) return (slotCounter ?? 0) % QUOTE_SLOTS;
  return (newest + 1) % QUOTE_SLOTS;
}

/* ─── Rotation ─── */

export interface WisdomEval {
  row: QuoteHistory | null;
  wrote: boolean;
  context: WisdomContext | null;
  selection: Selection | null;
}

/**
 * Apply the rotation rule once. Keeps the current quote until its nextAt unless `manual`
 * (shuffle always selects) or the current quote left the pool (mode change, hidden, deleted custom).
 */
export function evaluateWisdom(lib: WisdomLibrary, opts: { today: ISODate; now?: Date; manual?: boolean; rng?: () => number }): WisdomEval {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const s = getSettings();
  const pools = wisdomPools(s.quotes, lib);
  const history = store.all('quote_history');
  const cur = currentRow(history, nowMs);
  const eng = s.quotes.engine;
  if (!opts.manual && cur && pools.poolIds.has(cur.quote_id) && nowMs < nextRotationAt(cur.quote_id, cur.shown_at, eng.minRotateMin, eng.maxRotateMin)) {
    return { row: cur, wrote: false, context: null, selection: null };
  }
  const contextual = eng.contextual !== false;
  const context = contextual ? detectContext(gatherContextInput(opts.today, now)) : null;
  const selection = selectQuoteDetailed({
    context: context ?? { tags: ['normal'], primary: 'normal' },
    recentTags: contextual ? recentTagsFrom(history, nowMs, s.timezone) : [],
    general: pools.text,
    curated: pools.verses,
    history,
    hidden: s.quotes.hidden,
    mix: contextual ? eng.mix : RANDOM_ONLY_MIX,
    rng: opts.rng,
  });
  if (!selection) return { row: cur, wrote: false, context, selection: null };
  const slot = nextAppSlot(history);
  const row = store.put('quote_history', {
    id: `qh:app:${slot}`,
    quote_id: selection.quote.id,
    shown_at: now.toISOString(),
    source: 'app',
    tags: opts.manual || !context ? null : context.tags,
  });
  slotCounter = (slot + 1) % QUOTE_SLOTS;
  void store.setMeta(QUOTE_SLOT_META, slotCounter).catch(() => {});
  return { row, wrote: true, context, selection };
}
