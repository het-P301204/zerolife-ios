/**
 * ZeroWisdom engine (docs/V2_CONTRACTS.md §B, docs/INTELLIGENCE.md). Everything here is pure:
 * the caller gathers records (see wisdomRuntime.ts) and passes an RNG for deterministic tests.
 */
import { gitaToQuote, type Quote, type GitaCurated } from './quotes';
import type { ActivityDef, ActivityKind, EntryReason, EntryStatus, Goal, ISODate, QuoteHistory, RoutineBlock, SleepLog } from '../data/tables';
import tagMapJson from '../content/wisdom-tags.json';
import { DEFAULT_TZ, addDays, zonedParts } from '../lib/date';
import { tsMs } from '../lib/util';
import { sleepDuration } from './metrics';
import { DAY_MIN, eveningMinutes, parseHM, windowEndMin } from './windows';

export const CONTEXT_TAGS = [
  'missed_gym', 'repeat_missed_gym', 'gym_target_met', 'short_sleep', 'late_bedtime', 'missed_walk', 'missed_reading',
  'missed_cyber', 'missed_growth', 'over_budget', 'many_missed', 'all_done', 'long_streak', 'rest_day', 'goal_achieved', 'normal',
] as const;
export type ContextTag = (typeof CONTEXT_TAGS)[number];

export interface WisdomContext {
  tags: ContextTag[]; // most relevant first; never empty ('normal' when nothing applies)
  primary: ContextTag;
}

/* ─── Tag map (content-src/wisdom-tags.json, copied to src/content by scripts/build-content.mjs) ─── */

export interface TagCategories {
  quote: string[];
  gita: string[];
}
const TAG_SET = new Set<string>(CONTEXT_TAGS);
export const isContextTag = (t: unknown): t is ContextTag => typeof t === 'string' && TAG_SET.has(t);

function readTagMap(raw: unknown): Record<ContextTag, TagCategories> {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Partial<TagCategories> | undefined>;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const out = {} as Record<ContextTag, TagCategories>;
  for (const t of CONTEXT_TAGS) out[t] = { quote: strs(src[t]?.quote), gita: strs(src[t]?.gita) };
  return out;
}
/** Tag → quote categories and Gita categories. Empty lists mean "no preference" (the general pool). */
export const TAG_MAP: Record<ContextTag, TagCategories> = readTagMap(tagMapJson);

/* ─── Tag classes ─── */

/** Achievements first: when any exists it leads. */
export const POSITIVE_TAGS: readonly ContextTag[] = ['goal_achieved', 'all_done', 'gym_target_met', 'long_streak'];
export const NEUTRAL_TAGS: readonly ContextTag[] = ['rest_day'];
/** Base priority of setbacks (most specific / most useful first). */
export const NEGATIVE_TAGS: readonly ContextTag[] = ['many_missed', 'repeat_missed_gym', 'missed_gym', 'short_sleep', 'late_bedtime', 'missed_cyber', 'missed_growth', 'missed_reading', 'missed_walk', 'over_budget'];
const NEG_SET = new Set<ContextTag>(NEGATIVE_TAGS);
export const isNegativeTag = (t: ContextTag) => NEG_SET.has(t);

export const MAX_NEGATIVE_TAGS = 2;
export const LONG_STREAK_DAYS = 7;
export const MANY_MISSED_COUNT = 3;
/** A setback that already led this many times in the last 7 days no longer leads ('normal' does). */
export const NEGATIVE_LEAD_LIMIT = 2;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const SKEW_MS = 5 * 60_000;

/* ─── Context detection ─── */

/** The part of a routine activity detection needs (routine.DayActivity satisfies it). */
export interface ContextActivity {
  id: string;
  kind: ActivityKind;
  block: RoutineBlock;
  status: EntryStatus;
  entry?: { reason?: EntryReason | null; actual_time?: string | null } | null;
}
export interface ContextDay {
  date: ISODate;
  vacation: boolean;
  /** Scheduled activities with that day's status (routine.dayActivities). */
  acts: ContextActivity[];
  /** Whether anything was recorded that day; default: any activity has an entry or a non-pending status. */
  tracked?: boolean;
}

/** Everything detectContext needs, gathered by the caller from the store (pure function, testable). */
export interface ContextInput {
  now: Date;
  today: string;
  [k: string]: unknown;
  tz?: string;
  office?: { start: string; end?: string; enabled?: boolean };
  sleep?: { targetHours: number; bedtimeBy: string };
  /** Recent days, oldest → newest, ideally the last 8 including today. Missing days are unknown, never misses. */
  days?: ContextDay[];
  /** Today's routine version (all weekdays) to recognise a planned gym rest day. */
  routine?: Pick<ActivityDef, 'kind' | 'days'>[];
  /** Dates with a logged workout (count as gym done even if the checklist is pending). */
  workoutDates?: ISODate[];
  sleepLogs?: SleepLog[];
  /** Net month-to-date spend vs budget (refunds already subtracted). */
  spend?: { monthMinor: number; budgetMinor: number | null } | null;
  gym?: { monthCount: number; monthTarget: number } | null;
  streak?: number | null;
  goals?: Pick<Goal, 'status' | 'client_updated_at' | 'updated_at' | 'deleted_at'>[];
  /** quote_history rows (any source); used to stop one setback leading over and over. */
  history?: HistoryLike[];
}

export type HistoryLike = Pick<QuoteHistory, 'quote_id' | 'shown_at'> & Partial<Pick<QuoteHistory, 'id' | 'deleted_at' | 'tags' | 'source'>>;

const isTracked = (d: ContextDay) => d.tracked ?? d.acts.some((a) => Boolean(a.entry) || a.status !== 'pending');
const isExempt = (a: ContextActivity) => a.status === 'not_applicable';

/** Eligible, window closed, and neither completed nor exempt. Sleep/bedtime need an explicit "skipped" (their data lives in sleep logs). */
function missed(a: ContextActivity, day: ContextDay, workoutDates: Set<ISODate>): boolean {
  if (day.vacation || !isTracked(day)) return false; // unknown day: never a miss
  if (a.status === 'completed' || isExempt(a)) return false;
  if (a.kind === 'gym' && workoutDates.has(day.date)) return false;
  if (a.kind === 'sleep' || a.kind === 'bedtime') return a.status === 'skipped';
  return a.status === 'pending' || a.status === 'skipped';
}

function dayComplete(d: ContextDay | undefined): boolean {
  if (!d || d.vacation) return false;
  const elig = d.acts.filter((a) => !isExempt(a));
  return elig.length > 0 && elig.every((a) => a.status === 'completed');
}

const MISS_TAG: Partial<Record<ActivityKind, ContextTag>> = { gym: 'missed_gym', walk: 'missed_walk', read: 'missed_reading', cyber: 'missed_cyber', growth: 'missed_growth' };

/** Times each setback was the primary tag of a history row in the last 7 days. */
export function negativeLeads(history: HistoryLike[] | undefined, nowMs: number): Map<ContextTag, number> {
  const m = new Map<ContextTag, number>();
  for (const r of history ?? []) {
    if (r.deleted_at || !Array.isArray(r.tags) || !r.tags.length) continue;
    const at = tsMs(r.shown_at);
    if (at < nowMs - WEEK_MS || at > nowMs + SKEW_MS) continue;
    const t = r.tags[0];
    if (isContextTag(t) && NEG_SET.has(t)) m.set(t, (m.get(t) ?? 0) + 1);
  }
  return m;
}

export function detectContext(input: ContextInput): WisdomContext {
  const tz = input.tz || DEFAULT_TZ;
  const today = input.today;
  const nowMs = input.now.getTime();
  const p = zonedParts(input.now, tz);
  // Minutes into `today`; a clock already past `today` means every window of today has closed.
  const nowMin = p.date === today ? p.hour * 60 + p.minute : p.date > today ? DAY_MIN : 0;
  const yesterday = addDays(today, -1);
  const days = (input.days ?? []).filter((d) => d && d.date <= today).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
  const byDate = new Map(days.map((d) => [d.date, d]));
  const workoutDates = new Set(input.workoutDates ?? []);
  const found = new Set<ContextTag>();

  /* Misses whose window closed within the last 24 h: yesterday's evening items all day, yesterday's
     morning items until today's morning window closes, today's morning items after office start. */
  let missCount = 0;
  for (const date of [yesterday, today]) {
    const day = byDate.get(date);
    if (!day) continue;
    const offset = date === today ? 0 : -DAY_MIN;
    for (const a of day.acts) {
      const end = offset + windowEndMin(a, input.office);
      if (!(end <= nowMin && end > nowMin - DAY_MIN)) continue;
      if (!missed(a, day, workoutDates)) continue;
      missCount++;
      const tag = MISS_TAG[a.kind];
      if (!tag) continue;
      if (tag === 'missed_gym' && previousGymMissed(days, date, workoutDates)) found.add('repeat_missed_gym');
      else found.add(tag);
    }
  }
  if (missCount >= MANY_MISSED_COUNT) found.add('many_missed');

  /* Sleep: only recorded data counts. */
  const sleep = input.sleep;
  const lastNight = (input.sleepLogs ?? []).find((l) => l && !l.deleted_at && l.local_date === today);
  if (sleep && lastNight) {
    const dur = sleepDuration(lastNight);
    if (dur !== null && sleep.targetHours > 0 && dur < sleep.targetHours * 60) found.add('short_sleep');
  }
  const bedBy = parseHM(sleep?.bedtimeBy);
  if (bedBy !== null) {
    let actual: number | null = null;
    const bedMs = lastNight?.bedtime ? tsMs(lastNight.bedtime) : -Infinity;
    if (Number.isFinite(bedMs)) {
      const bp = zonedParts(new Date(bedMs), tz);
      actual = bp.hour * 60 + bp.minute;
    }
    if (actual === null) {
      const bed = byDate.get(yesterday)?.acts.find((a) => a.kind === 'bedtime');
      actual = parseHM(bed?.entry?.actual_time);
    }
    if (actual !== null && eveningMinutes(actual) > eveningMinutes(bedBy)) found.add('late_bedtime');
  }

  /* Money, gym target, streak, goals. */
  const spend = input.spend;
  if (spend && spend.budgetMinor !== null && spend.budgetMinor > 0 && spend.monthMinor > spend.budgetMinor) found.add('over_budget');
  const gym = input.gym;
  if (gym && gym.monthTarget > 0 && gym.monthCount >= gym.monthTarget) found.add('gym_target_met');
  if ((input.streak ?? 0) >= LONG_STREAK_DAYS) found.add('long_streak');
  if ((input.goals ?? []).some((g) => g && !g.deleted_at && g.status === 'achieved' && within(tsMs(g.client_updated_at ?? g.updated_at), nowMs, WEEK_MS))) found.add('goal_achieved');
  if (dayComplete(byDate.get(today)) || dayComplete(byDate.get(yesterday))) found.add('all_done');

  /* Rest: vacation, an all-exempt day, an exempt gym (rest/sick) or a planned gym rest day. */
  const td = byDate.get(today);
  if (td) {
    const gymToday = td.acts.find((a) => a.kind === 'gym');
    const plannedRest = !td.vacation && !gymToday && (input.routine ?? []).some((a) => a.kind === 'gym');
    if (td.vacation || (td.acts.length > 0 && td.acts.every(isExempt)) || (gymToday && isExempt(gymToday)) || plannedRest) found.add('rest_day');
  }

  return rank(found, negativeLeads(input.history, nowMs));
}

function within(at: number, nowMs: number, span: number): boolean {
  return Number.isFinite(at) && at >= nowMs - span && at <= nowMs + SKEW_MS;
}

/** The last eligible, recorded gym day before `date` (within the supplied days) was missed too. */
function previousGymMissed(days: ContextDay[], date: ISODate, workoutDates: Set<ISODate>): boolean {
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i];
    if (d.date >= date) continue;
    const g = d.acts.find((a) => a.kind === 'gym');
    if (!g || d.vacation || isExempt(g) || !isTracked(d)) continue; // rest / unknown: look further back
    return missed(g, d, workoutDates);
  }
  return false;
}

/**
 * Order: achievements, then rest, then at most two setbacks. On a rest or vacation day setbacks
 * are dropped (recovery is never a failure). A setback that already led recently sorts after the
 * others, and once it has led NEGATIVE_LEAD_LIMIT times in 7 days 'normal' leads instead.
 */
function rank(found: Set<ContextTag>, leads: Map<ContextTag, number>): WisdomContext {
  if (found.has('repeat_missed_gym')) found.delete('missed_gym');
  const pos = POSITIVE_TAGS.filter((t) => found.has(t));
  const neu = NEUTRAL_TAGS.filter((t) => found.has(t));
  let neg = found.has('rest_day') ? [] : NEGATIVE_TAGS.filter((t) => found.has(t));
  const base = (t: ContextTag) => NEGATIVE_TAGS.indexOf(t);
  neg = neg.sort((a, b) => (leads.get(a) ?? 0) - (leads.get(b) ?? 0) || base(a) - base(b)).slice(0, MAX_NEGATIVE_TAGS);
  let tags: ContextTag[] = [...pos, ...neu, ...neg];
  if (!pos.length && !neu.length && neg.length && (leads.get(neg[0]) ?? 0) >= NEGATIVE_LEAD_LIMIT) tags = ['normal', ...neg];
  if (!tags.length) tags = ['normal'];
  return { tags, primary: tags[0] };
}

/** Pattern-channel input: each tag once per local day over the last 7 days ('normal' excluded). */
export function recentTagsFrom(history: HistoryLike[], nowMs: number, tz: string = DEFAULT_TZ): ContextTag[] {
  const seen = new Set<string>();
  const out: ContextTag[] = [];
  for (const r of history) {
    if (r.deleted_at || !Array.isArray(r.tags)) continue;
    const at = tsMs(r.shown_at);
    if (at < nowMs - WEEK_MS || at > nowMs + SKEW_MS) continue;
    const day = zonedParts(new Date(at), tz).date;
    for (const t of r.tags) {
      if (!isContextTag(t) || t === 'normal' || seen.has(`${day}|${t}`)) continue;
      seen.add(`${day}|${t}`);
      out.push(t);
    }
  }
  return out;
}

/* ─── Selection ─── */

export interface SelectInput {
  context: WisdomContext;
  recentTags: ContextTag[]; // pattern channel: tags seen over the last 7 days
  general: Quote[];
  curated: GitaCurated[];
  history: HistoryLike[];
  hidden: string[];
  mix: { context: number; pattern: number; gita: number; random: number };
  rng?: () => number;
  /** Custom quotes; they join context matching by their category (`c`). */
  custom?: Quote[];
  /** How many of the most recent history rows are excluded (default 30). */
  recentLimit?: number;
}

export type WisdomChannel = 'context' | 'pattern' | 'gita' | 'random';
export interface Selection {
  quote: Quote;
  channel: WisdomChannel;
  tag: ContextTag | null;
}

export const RECENT_EXCLUDE = 30;
export const RANDOM_ONLY_MIX = { context: 0, pattern: 0, gita: 0, random: 1 } as const;

interface Group {
  w: number;
  tag: ContextTag | null;
  items: Quote[];
}

function pickIndex(weights: number[], rng: () => number): number {
  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return -1;
  let r = Math.min(Math.max(Number(rng()) || 0, 0), 0.999999999) * total;
  for (let i = 0; i < weights.length; i++) {
    if (weights[i] <= 0) continue;
    if (r < weights[i]) return i;
    r -= weights[i];
  }
  for (let i = weights.length - 1; i >= 0; i--) if (weights[i] > 0) return i;
  return -1;
}

/**
 * Ids excluded as "recently shown": the quotes of the last `limit` rows by shown_at. When that
 * would empty the pool, only the most recent poolSize − 1 are excluded, so a quote never repeats
 * back-to-back while anything else is available.
 */
export function recentExclusions(history: HistoryLike[], poolIds: Set<string>, limit = RECENT_EXCLUDE): Set<string> {
  const rows = history
    .filter((r) => r && !r.deleted_at && typeof r.quote_id === 'string')
    .sort((a, b) => tsMs(b.shown_at) - tsMs(a.shown_at) || ((b.id ?? '') < (a.id ?? '') ? -1 : 1))
    .slice(0, Math.max(0, limit));
  const ordered: string[] = [];
  for (const r of rows) if (poolIds.has(r.quote_id) && !ordered.includes(r.quote_id)) ordered.push(r.quote_id);
  return new Set(ordered.slice(0, Math.max(0, poolIds.size - 1)));
}

function uniqueById<T extends { id: string }>(xs: T[]): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => x && typeof x.id === 'string' && !seen.has(x.id) && (seen.add(x.id), true));
}

/** Weighted channel selection with full details (channel and tag used). */
export function selectQuoteDetailed(input: SelectInput): Selection | null {
  const rng = input.rng ?? Math.random;
  const hidden = new Set(input.hidden ?? []);
  const text = uniqueById([...(input.general ?? []), ...(input.custom ?? [])]).filter((q) => q.c !== 'gita' && !hidden.has(q.id));
  const verses = uniqueById(input.curated ?? []).filter((g) => !hidden.has(g.id));
  const poolIds = new Set([...text.map((q) => q.id), ...verses.map((g) => g.id)]);
  if (!poolIds.size) return null;
  const excluded = recentExclusions(input.history ?? [], poolIds, input.recentLimit ?? RECENT_EXCLUDE);
  const T = text.filter((q) => !excluded.has(q.id));
  const V = verses.filter((g) => !excluded.has(g.id));
  const tags = (input.context?.tags ?? []).filter(isContextTag);
  const rankW = (i: number) => 1 / (i + 1);

  const context: Group[] = tags
    .map((t, i) => {
      const cats = TAG_MAP[t].quote;
      return { w: rankW(i), tag: t, items: cats.length ? T.filter((q) => cats.includes(q.c)) : T };
    })
    .filter((g) => g.items.length);

  const freq = new Map<ContextTag, number>();
  for (const t of input.recentTags ?? []) if (isContextTag(t) && t !== 'normal' && TAG_MAP[t].quote.length) freq.set(t, (freq.get(t) ?? 0) + 1);
  const pattern: Group[] = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([t, n]) => ({ w: n, tag: t, items: T.filter((q) => TAG_MAP[t].quote.includes(q.c)) }))
    .filter((g) => g.items.length);

  let gita: Group[] = tags
    .map((t, i) => {
      const cats = TAG_MAP[t].gita;
      return { w: rankW(i), tag: t, items: cats.length ? V.filter((g) => g.cats.some((c) => cats.includes(c))).map(gitaToQuote) : [] };
    })
    .filter((g) => g.items.length);
  if (!gita.length && V.length) gita = [{ w: 1, tag: null, items: V.map(gitaToQuote) }];

  const all = [...T, ...V.map(gitaToQuote)];
  const random: Group[] = all.length ? [{ w: 1, tag: null, items: all }] : [];

  const channels: [WisdomChannel, Group[]][] = [
    ['context', context],
    ['pattern', pattern],
    ['gita', gita],
    ['random', random],
  ];
  const mix = input.mix ?? RANDOM_ONLY_MIX;
  const safe = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  let weights = channels.map(([name, groups]) => (groups.length ? safe(mix[name]) : 0)); // empty channels give their weight away
  if (!weights.some((w) => w > 0)) weights = channels.map(([name, groups]) => (name === 'random' && groups.length ? 1 : 0));
  const ci = pickIndex(weights, rng);
  if (ci < 0) return null;
  const [channel, groups] = channels[ci];
  const gi = pickIndex(
    groups.map((g) => g.w),
    rng,
  );
  const group = groups[Math.max(0, gi)];
  const qi = Math.min(group.items.length - 1, Math.floor(Math.min(Math.max(Number(rng()) || 0, 0), 0.999999999) * group.items.length));
  return { quote: group.items[qi], channel, tag: group.tag };
}

export function selectQuote(input: SelectInput): Quote | null {
  return selectQuoteDetailed(input)?.quote ?? null;
}

/* ─── Rotation ─── */

export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Epoch ms when the quote shown at `shownAt` should rotate (§B). Unparseable timestamps are due now. */
export function nextRotationAt(quoteId: string, shownAt: string, minMin: number, maxMin: number): number {
  const lo = Math.max(0, Math.floor(Number(minMin) || 0));
  const span = Math.max(0, Math.floor(Number(maxMin) || 0) - lo);
  const at = tsMs(shownAt);
  if (!Number.isFinite(at)) return 0;
  return at + (lo + (fnv1a(quoteId) % (span + 1))) * 60_000;
}

/** The current quote row: newest non-deleted row (any source) shown within the last 24 h. */
export function currentRow<T extends HistoryLike>(history: T[], nowMs: number): T | null {
  let best: T | null = null;
  let bestAt = -Infinity;
  for (const r of history) {
    if (!r || r.deleted_at) continue;
    const at = tsMs(r.shown_at);
    if (!(at > nowMs - DAY_MS)) continue;
    // Ignore rows dated more than 5 minutes ahead (a device clock running fast), as SQL does;
    // otherwise such a row stays "current" and Shuffle can never replace it.
    if (at > nowMs + 5 * 60_000) continue;
    if (at > bestAt || (at === bestAt && (r.id ?? '') > (best?.id ?? ''))) {
      best = r;
      bestAt = at;
    }
  }
  return best;
}
