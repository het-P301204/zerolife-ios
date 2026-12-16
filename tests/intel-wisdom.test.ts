import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import tagSource from '../content-src/wisdom-tags.json';
import tagCopy from '../src/content/wisdom-tags.json';
import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS, GITA_CATEGORIES, QUOTE_CATEGORIES } from '../src/data/defaults';
import { dayActivities, indexEntries, isVacation, sortVersions } from '../src/domain/routine';
import { addDays } from '../src/lib/date';
import { mulberry32 } from '../src/lib/util';
import {
  CONTEXT_TAGS,
  TAG_MAP,
  detectContext,
  fnv1a,
  isNegativeTag,
  nextRotationAt,
  currentRow,
  recentExclusions,
  selectQuote,
  selectQuoteDetailed,
  RANDOM_ONLY_MIX,
  MAX_NEGATIVE_TAGS,
  type ContextInput,
  type ContextTag,
  type HistoryLike,
} from '../src/domain/wisdomEngine';
import { evaluateWisdom, nextAppSlot, QUOTE_SLOTS, type WisdomLibrary } from '../src/domain/wisdomRuntime';
import { store } from '../src/data/store';
import { getSettings, updateSettings } from '../src/data/actions';
import type { Quote, GitaCurated } from '../src/domain/quotes';
import type { EntryReason, EntryStatus, RoutineEntry, SleepLog, Vacation } from '../src/data/tables';
import { entry, version, vacation } from './helpers';

const TODAY = '2026-12-16'; // Wednesday
const YDAY = '2026-12-15';
const at = (hm: string, d = TODAY) => new Date(`${d}T${hm}:00+05:30`);
const V = [version('rv:default', '2026-01-01', DEFAULT_ACTIVITIES)];
const env = { user_id: 'u', created_at: '2026-01-01T00:00:00.000Z', updated_at: null, client_updated_at: '2026-01-01T00:00:00.000Z', deleted_at: null };

function recent(entries: RoutineEntry[], vacations: Vacation[] = [], today = TODAY) {
  const sorted = sortVersions(V);
  const idx = indexEntries(entries);
  return Array.from({ length: 8 }, (_, i) => {
    const d = addDays(today, i - 7);
    return { date: d, vacation: isVacation(d, vacations), acts: dayActivities(d, sorted, vacations, idx) };
  });
}
/** Every activity of `date` with one status (except listed overrides). */
function day(date: string, status: EntryStatus, over: Record<string, EntryStatus | [EntryStatus, EntryReason]> = {}): RoutineEntry[] {
  return DEFAULT_ACTIVITIES.filter((a) => a.days.includes(new Date(`${date}T00:00:00Z`).getUTCDay())).map((a) => {
    const o = over[a.id];
    return Array.isArray(o) ? entry(date, a.id, o[0], o[1]) : entry(date, a.id, o ?? status);
  });
}
const input = (p: Partial<ContextInput>): ContextInput => ({ now: at('12:00'), today: TODAY, tz: 'Asia/Kolkata', office: DEFAULT_SETTINGS.office, sleep: DEFAULT_SETTINGS.sleep, routine: DEFAULT_ACTIVITIES, ...p });
const sleepLog = (date: string, p: Partial<SleepLog>): SleepLog => ({ ...env, id: `sl:${date}`, local_date: date, bedtime: null, wake_time: null, duration_min: null, quality: null, note: null, ...p });
const negatives = (tags: ContextTag[]) => tags.filter(isNegativeTag);

describe('tag map', () => {
  it('maps every vocabulary tag to known categories (single source copied into src/content)', () => {
    const src = tagSource as Record<string, unknown>;
    const copy = tagCopy as Record<string, unknown>;
    expect(copy).toEqual(src);
    const qc = new Set(QUOTE_CATEGORIES.map((c) => c.id));
    const gc = new Set(GITA_CATEGORIES);
    expect(Object.keys(src).sort()).toEqual([...CONTEXT_TAGS].sort());
    for (const t of CONTEXT_TAGS) {
      for (const c of TAG_MAP[t].quote) expect(qc.has(c)).toBe(true);
      for (const c of TAG_MAP[t].gita) expect(gc.has(c)).toBe(true);
    }
  });
  it('follows the situation table', () => {
    expect(TAG_MAP.missed_gym.quote).toEqual(['discipline', 'consistency']);
    expect(TAG_MAP.short_sleep.quote).toContain('rest_balance');
    expect(TAG_MAP.rest_day.quote).toContain('rest_balance');
    expect(TAG_MAP.rest_day.gita).toContain('inner_peace');
    expect(TAG_MAP.all_done.quote).toEqual(['success_ambition', 'gratitude']);
    expect(TAG_MAP.over_budget.quote).toEqual(['mindful_spending']);
    expect(TAG_MAP.missed_reading.quote).toEqual(['knowledge_learning']);
    expect(TAG_MAP.long_streak.quote).toEqual(['consistency', 'humility']);
    expect(TAG_MAP.many_missed.quote).toEqual(['patience_resilience', 'fresh_start']);
    expect(TAG_MAP.normal).toEqual({ quote: [], gita: [] });
  });
});

describe('detectContext', () => {
  it('a missed scheduled gym day (yesterday, window closed) → missed_gym → discipline / consistency', () => {
    const entries = [...day(addDays(YDAY, -1), 'completed'), ...day(YDAY, 'completed', { gym: 'skipped' })];
    const ctx = detectContext(input({ days: recent(entries) }));
    expect(ctx.tags).toContain('missed_gym');
    expect(TAG_MAP[ctx.tags.find((t) => t === 'missed_gym')!].quote).toEqual(['discipline', 'consistency']);
  });
  it('a gym still pending today is not missed (window open until 23:59)', () => {
    const entries = [...day(YDAY, 'completed'), entry(TODAY, 'walk', 'completed')];
    const ctx = detectContext(input({ now: at('21:30'), days: recent(entries) }));
    expect(ctx.tags).not.toContain('missed_gym');
    expect(ctx.tags).not.toContain('repeat_missed_gym');
  });
  it('a pending gym yesterday on a tracked day is missed; an untracked day is unknown, never a miss', () => {
    const tracked = [entry(YDAY, 'walk', 'completed')];
    expect(detectContext(input({ days: recent(tracked) })).tags).toContain('missed_gym');
    expect(detectContext(input({ days: recent([]) })).tags).toEqual(['normal']);
  });
  it('a logged workout counts even when the checklist is pending', () => {
    const entries = [entry(YDAY, 'walk', 'completed')];
    expect(detectContext(input({ days: recent(entries), workoutDates: [YDAY] })).tags).not.toContain('missed_gym');
  });
  it('morning items are missed only after office start', () => {
    const entries = [...day(YDAY, 'completed'), ...['sleep8', 'read', 'growth', 'cyber'].map((id) => entry(TODAY, id, 'completed'))];
    expect(detectContext(input({ now: at('09:30'), days: recent(entries) })).tags).not.toContain('missed_walk');
    expect(detectContext(input({ now: at('10:30'), days: recent(entries) })).tags).toContain('missed_walk');
  });
  it("yesterday's morning miss stays relevant only until today's morning window closes", () => {
    const entries = [...day(YDAY, 'completed', { read: 'skipped' }), ...day(TODAY, 'completed')];
    expect(detectContext(input({ now: at('08:00'), days: recent(entries) })).tags).toContain('missed_reading');
    expect(detectContext(input({ now: at('11:00'), days: recent(entries) })).tags).not.toContain('missed_reading');
  });
  it('a rest day → rest_day leads and no setback is shown (recovery is never guilt)', () => {
    const entries = [...day(YDAY, 'completed', { gym: 'skipped', walk: 'skipped' }), entry(TODAY, 'gym', 'not_applicable', 'rest')];
    const ctx = detectContext(input({ now: at('20:00'), days: recent(entries) }));
    expect(ctx.primary).toBe('rest_day');
    expect(negatives(ctx.tags)).toEqual([]);
    expect(TAG_MAP.rest_day.gita).toContain('inner_peace');
  });
  it('vacation and planned gym rest (Sunday) are rest days', () => {
    const vac = [vacation(TODAY, TODAY)];
    expect(detectContext(input({ days: recent([], vac) })).primary).toBe('rest_day');
    const sun = '2026-12-20';
    expect(detectContext(input({ today: sun, now: at('09:00', sun), days: recent(day(addDays(sun, -1), 'completed'), [], sun) })).tags).toContain('rest_day');
  });
  it('a vacation yesterday is never a failure', () => {
    const vac = [vacation(YDAY, YDAY)];
    const ctx = detectContext(input({ days: recent([], vac) }));
    expect(negatives(ctx.tags)).toEqual([]);
  });
  it('confirmed short sleep → short_sleep → rest_balance', () => {
    const ctx = detectContext(input({ days: recent(day(YDAY, 'completed')), sleepLogs: [sleepLog(TODAY, { duration_min: 330 })] }));
    expect(ctx.tags).toContain('short_sleep');
    expect(TAG_MAP.short_sleep.quote).toContain('rest_balance');
  });
  it('no sleep data → no short_sleep and no late_bedtime', () => {
    const ctx = detectContext(input({ days: recent(day(YDAY, 'completed', { sleep8: 'pending' })), sleepLogs: [] }));
    expect(ctx.tags).not.toContain('short_sleep');
    expect(ctx.tags).not.toContain('late_bedtime');
    const empty = detectContext(input({ days: recent(day(YDAY, 'completed')), sleepLogs: [sleepLog(TODAY, {})] }));
    expect(empty.tags).not.toContain('short_sleep');
    const enough = detectContext(input({ days: recent(day(YDAY, 'completed')), sleepLogs: [sleepLog(TODAY, { duration_min: 500 })] }));
    expect(enough.tags).not.toContain('short_sleep');
  });
  it('late bedtime needs a recorded bedtime after bedtimeBy (midnight-safe)', () => {
    const late = sleepLog(TODAY, { bedtime: '2026-12-15T19:10:00.000Z', wake_time: '2026-12-16T03:10:00.000Z' }); // 00:40 → 08:40 IST
    expect(detectContext(input({ days: recent(day(YDAY, 'completed')), sleepLogs: [late] })).tags).toContain('late_bedtime');
    const early = sleepLog(TODAY, { bedtime: '2026-12-15T17:00:00.000Z', wake_time: '2026-12-16T01:00:00.000Z' }); // 22:30 IST
    expect(detectContext(input({ days: recent(day(YDAY, 'completed')), sleepLogs: [early] })).tags).not.toContain('late_bedtime');
  });
  it('all done → all_done leads (achievements first)', () => {
    const entries = [...day(YDAY, 'completed', { gym: 'skipped' }), ...day(TODAY, 'completed')];
    const ctx = detectContext(input({ now: at('22:00'), days: recent(entries) }));
    expect(ctx.primary).toBe('all_done');
    expect(TAG_MAP.all_done.quote).toContain('gratitude');
  });
  it('gym target, long streak, achieved goal and budget are detected from real numbers only', () => {
    const goal = { status: 'achieved' as const, client_updated_at: '2026-12-14T10:00:00.000Z', updated_at: null, deleted_at: null };
    const ctx = detectContext(input({ days: recent(day(YDAY, 'completed')), gym: { monthCount: 22, monthTarget: 22 }, streak: 9, goals: [goal], spend: { monthMinor: 2_000_00, budgetMinor: 1_500_00 } }));
    expect(ctx.tags.slice(0, 4)).toEqual(['goal_achieved', 'all_done', 'gym_target_met', 'long_streak']);
    expect(ctx.tags).toContain('over_budget');
    const none = detectContext(input({ days: recent(day(YDAY, 'completed', { explore: 'skipped' })), now: at('09:00'), gym: { monthCount: 3, monthTarget: 0 }, streak: null, spend: { monthMinor: 9e9, budgetMinor: null } }));
    expect(none.tags).toEqual(['normal']);
  });
  it('two eligible gym misses in a row → repeat_missed_gym (not both gym tags)', () => {
    const entries = [...day('2026-12-14', 'completed', { gym: 'skipped' }), ...day(YDAY, 'completed', { gym: 'skipped' })];
    const ctx = detectContext(input({ days: recent(entries) }));
    expect(ctx.tags).toContain('repeat_missed_gym');
    expect(ctx.tags).not.toContain('missed_gym');
  });
  it('repeated misses do not flood negative tags', () => {
    const entries = [...day('2026-12-14', 'skipped'), ...day(YDAY, 'skipped'), ...day(TODAY, 'skipped')];
    const ctx = detectContext(input({ days: recent(entries), sleepLogs: [sleepLog(TODAY, { duration_min: 300 })], spend: { monthMinor: 10, budgetMinor: 5 } }));
    expect(ctx.primary).toBe('many_missed');
    expect(negatives(ctx.tags).length).toBeLessThanOrEqual(MAX_NEGATIVE_TAGS);
    // The same setback that already led twice this week stops leading.
    const led: HistoryLike[] = [1, 2].map((h) => ({ quote_id: `q${h}`, shown_at: new Date(at('12:00').getTime() - h * 3600_000).toISOString(), tags: [ctx.primary, ctx.tags[1]] }));
    const later = detectContext(input({ days: recent(entries), sleepLogs: [sleepLog(TODAY, { duration_min: 300 })], spend: { monthMinor: 10, budgetMinor: 5 }, history: led }));
    expect(later.primary).not.toBe('many_missed');
    expect(negatives(later.tags).length).toBeLessThanOrEqual(MAX_NEGATIVE_TAGS);
    // A setback that led once yields first place to a fresh one.
    const once: HistoryLike[] = [{ quote_id: 'q', shown_at: new Date(at('12:00').getTime() - 3600_000).toISOString(), tags: ['many_missed'] }];
    const rotated = detectContext(input({ days: recent(entries), history: once }));
    expect(rotated.primary).not.toBe('many_missed');
  });
  it('is never empty', () => {
    expect(detectContext(input({})).tags).toEqual(['normal']);
  });
});

/* ─── selection ─── */

const CATS = ['discipline', 'consistency', 'rest_balance', 'gratitude', 'success_ambition', 'life_purpose'];
const general: Quote[] = Array.from({ length: 60 }, (_, i) => ({ id: `q_${i}`, t: `Quote ${i}`, c: CATS[i % CATS.length] }));
const curated: GitaCurated[] = [
  { id: 'g:2.47', ch: 2, v: 47, cats: ['focus_on_actions', 'karma'], essence: 'Act without clinging to results.', interp: { en: 'e', hi: 'h', gu: 'g' } },
  { id: 'g:6.5', ch: 6, v: 5, cats: ['discipline', 'self_control'], essence: 'Lift yourself by yourself.', interp: { en: 'e', hi: 'h', gu: 'g' } },
  { id: 'g:2.14', ch: 2, v: 14, cats: ['patience', 'inner_peace'], essence: 'Pleasure and pain come and go; endure them.', interp: { en: 'e', hi: 'h', gu: 'g' } },
];
const sel = (p: Partial<Parameters<typeof selectQuote>[0]>) =>
  selectQuoteDetailed({ context: { tags: ['normal'], primary: 'normal' }, recentTags: [], general, curated, history: [], hidden: [], mix: DEFAULT_SETTINGS.quotes.engine.mix, rng: mulberry32(1), ...p });

describe('selectQuote', () => {
  it('context channel follows the tag map', () => {
    for (let s = 1; s < 40; s++) {
      const r = sel({ context: { tags: ['missed_gym'], primary: 'missed_gym' }, mix: { context: 1, pattern: 0, gita: 0, random: 0 }, rng: mulberry32(s) })!;
      expect(r.channel).toBe('context');
      expect(['discipline', 'consistency']).toContain(r.quote.c);
    }
  });
  it('Gita refs stay intact', () => {
    const r = sel({ context: { tags: ['rest_day'], primary: 'rest_day' }, mix: { context: 0, pattern: 0, gita: 1, random: 0 } })!;
    expect(r.channel).toBe('gita');
    expect(r.quote).toMatchObject({ id: 'g:2.14', c: 'gita', ref: 'Chapter 2 · Verse 14', paraphrase: true, t: curated[2].essence });
    for (let s = 1; s < 30; s++) {
      const q = sel({ mix: { context: 0, pattern: 0, gita: 1, random: 0 }, rng: mulberry32(s) })!.quote;
      const g = curated.find((x) => x.id === q.id)!;
      expect(q.ref).toBe(`Chapter ${g.ch} · Verse ${g.v}`);
    }
  });
  it('empty channels give their weight away; deterministic with an rng', () => {
    // No rest_balance-free categories for "over_budget" in this pool → context empty → others only.
    const r = sel({ context: { tags: ['over_budget'], primary: 'over_budget' }, mix: { context: 100, pattern: 0, gita: 0, random: 0 } })!;
    expect(r.channel).toBe('random');
    const a = sel({ rng: mulberry32(42) })!;
    const b = sel({ rng: mulberry32(42) })!;
    expect(a).toEqual(b);
    expect(sel({ general: [], curated: [] })).toBeNull();
  });
  it('pattern channel draws on the last 7 days of tags', () => {
    const r = sel({ recentTags: ['short_sleep', 'short_sleep'], mix: { context: 0, pattern: 1, gita: 0, random: 0 } })!;
    expect(r.channel).toBe('pattern');
    expect(r.quote.c).toBe('rest_balance');
  });
  it('excludes the last 30 shown and hidden quotes; favourites unaffected', () => {
    const history: HistoryLike[] = general.slice(0, 40).map((q, i) => ({ quote_id: q.id, shown_at: new Date(Date.UTC(2026, 11, 16, 0, i)).toISOString() }));
    const ex = recentExclusions(history, new Set(general.map((q) => q.id)));
    expect(ex.size).toBe(30);
    expect(ex.has('q_39') && !ex.has('q_9')).toBe(true);
    for (let s = 1; s < 60; s++) {
      const q = sel({ history, hidden: ['q_45'], mix: RANDOM_ONLY_MIX, curated: [], rng: mulberry32(s) })!.quote;
      expect(ex.has(q.id)).toBe(false);
      expect(q.id).not.toBe('q_45');
    }
  });
  it('custom quotes join context matching by category', () => {
    const custom: Quote[] = [{ id: 'c_1', t: 'My own rest reminder', c: 'rest_balance', custom: true }];
    const r = sel({ general: [], curated: [], custom, context: { tags: ['short_sleep'], primary: 'short_sleep' }, mix: { context: 1, pattern: 0, gita: 0, random: 0 } })!;
    expect(r.quote.id).toBe('c_1');
    expect(r.channel).toBe('context');
  });
  it('a tiny pool never repeats back-to-back', () => {
    const two = general.slice(0, 2);
    let last = 'q_0';
    for (let s = 1; s < 30; s++) {
      const q = selectQuote({ context: { tags: ['normal'], primary: 'normal' }, recentTags: [], general: two, curated: [], history: [{ quote_id: last, shown_at: '2026-12-16T00:00:00Z' }], hidden: [], mix: RANDOM_ONLY_MIX, rng: mulberry32(s) })!;
      expect(q.id).not.toBe(last);
      last = q.id;
    }
  });
});

describe('rotation maths', () => {
  it('fnv1a and nextAt follow §B', () => {
    expect(fnv1a('')).toBe(0x811c9dc5);
    expect(fnv1a('a')).toBe(0xe40c292c);
    const shown = '2026-12-16T10:00:00.000Z';
    const n = nextRotationAt('q_1', shown, 45, 120);
    expect(n).toBe(Date.parse(shown) + (45 + (fnv1a('q_1') % 76)) * 60_000);
    expect(nextRotationAt('q_1', '2026-12-16T10:00:00.123456+00:00', 45, 120)).toBe(Date.parse('2026-12-16T10:00:00.123Z') + (45 + (fnv1a('q_1') % 76)) * 60_000);
    expect(nextRotationAt('q', 'garbage', 45, 120)).toBe(0);
  });
  it('current = newest row of any source within 24 h', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    const rows = [
      { id: 'qh:app:1', quote_id: 'a', shown_at: '2026-12-16T09:00:00Z', source: 'app' as const },
      { id: 'qh:widget:4', quote_id: 'b', shown_at: '2026-12-16T11:00:00+00:00', source: 'widget' as const },
      { id: 'qh:app:2', quote_id: 'c', shown_at: '2026-12-16T11:30:00Z', source: 'app' as const, deleted_at: '2026-12-16T11:31:00Z' },
    ];
    expect(currentRow(rows, now)?.quote_id).toBe('b');
    expect(currentRow(rows, now + 2 * 86_400_000)).toBeNull();
  });
});

/* ─── runtime over the store ─── */

describe('rotation over the store', () => {
  const lib: WisdomLibrary = { general, curated };
  beforeAll(async () => {
    await store.open('intel-wisdom-' + Math.random().toString(36).slice(2));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('an overdue rotation happens on evaluation; a fresh one is kept (widget rows count)', () => {
    const t0 = at('08:00');
    store.put('quote_history', { id: 'qh:widget:7', quote_id: 'q_3', shown_at: t0.toISOString(), source: 'widget', tags: null });
    const keep = evaluateWisdom(lib, { today: TODAY, now: new Date(t0.getTime() + 30 * 60_000) });
    expect(keep.wrote).toBe(false);
    expect(keep.row?.id).toBe('qh:widget:7');
    const due = nextRotationAt('q_3', t0.toISOString(), 45, 120);
    const r = evaluateWisdom(lib, { today: TODAY, now: new Date(due + 1000), rng: mulberry32(3) });
    expect(r.wrote).toBe(true);
    expect(r.row?.id).toMatch(/^qh:app:\d+$/);
    expect(r.row?.tags).toEqual(r.context?.tags);
    expect(r.row?.quote_id).not.toBe('q_3');
    // Idempotent: evaluating again at the same instant writes nothing.
    const again = evaluateWisdom(lib, { today: TODAY, now: new Date(due + 1000) });
    expect(again.wrote).toBe(false);
    expect(again.row?.id).toBe(r.row?.id);
  });

  it('shuffle never repeats immediately and records tags = null', () => {
    let last = evaluateWisdom(lib, { today: TODAY, now: at('13:00'), manual: true }).row!;
    expect(last.tags).toBeNull();
    for (let i = 1; i < 60; i++) {
      const r = evaluateWisdom(lib, { today: TODAY, now: new Date(at('13:00').getTime() + i * 1000), manual: true, rng: mulberry32(i) });
      expect(r.wrote).toBe(true);
      expect(r.row!.quote_id).not.toBe(last.quote_id);
      last = r.row!;
    }
  });

  it('history stays bounded at 200 app slots and the counter lands in store meta', async () => {
    const start = at('14:00').getTime();
    for (let i = 0; i < 450; i++) evaluateWisdom(lib, { today: TODAY, now: new Date(start + i * 1000), manual: true, rng: mulberry32(i + 7) });
    const app = store.all('quote_history').filter((r) => r.source === 'app');
    expect(app.length).toBeLessThanOrEqual(QUOTE_SLOTS);
    for (const r of app) {
      expect(r.id).toMatch(/^qh:app:\d{1,3}$/);
      expect(Number(r.id.slice(7))).toBeLessThan(QUOTE_SLOTS);
    }
    const newest = currentRow(store.all('quote_history'), start + 450 * 1000)!;
    expect(newest.shown_at).toBe(new Date(start + 449 * 1000).toISOString());
    expect(nextAppSlot(store.all('quote_history'))).toBe((Number(newest.id.slice(7)) + 1) % QUOTE_SLOTS);
    await store.flushWrites();
    await new Promise((r) => setTimeout(r, 20));
    expect(await store.meta<number>('quoteSlot')).toBe((Number(newest.id.slice(7)) + 1) % QUOTE_SLOTS);
  });

  it('works with no network', () => {
    vi.stubGlobal('fetch', () => {
      throw new Error('offline');
    });
    const r = evaluateWisdom(lib, { today: TODAY, now: at('18:00'), manual: true });
    expect(r.wrote).toBe(true);
  });

  it('respects mode, hidden and contextual = false', () => {
    const q = getSettings().quotes;
    updateSettings({ quotes: { ...q, mode: 'gita' } });
    const g = evaluateWisdom(lib, { today: TODAY, now: at('19:00') });
    expect(g.row?.quote_id.startsWith('g:')).toBe(true); // the current quote left the pool → re-selected
    updateSettings({ quotes: { ...getSettings().quotes, mode: 'general', engine: { ...q.engine, contextual: false } } });
    const plain = evaluateWisdom(lib, { today: TODAY, now: at('19:01') });
    expect(plain.wrote).toBe(true);
    expect(plain.row?.tags).toBeNull();
    expect(plain.context).toBeNull();
    expect(plain.row?.quote_id.startsWith('q_')).toBe(true);
    updateSettings({ quotes: { ...getSettings().quotes, hidden: [plain.row!.quote_id] } });
    const after = evaluateWisdom(lib, { today: TODAY, now: at('19:02') });
    expect(after.wrote).toBe(true);
    expect(after.row?.quote_id).not.toBe(plain.row?.quote_id);
    updateSettings({ quotes: { ...DEFAULT_SETTINGS.quotes } });
  });
});
