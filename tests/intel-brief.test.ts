import { describe, it, expect, vi } from 'vitest';
import { briefPhase, computeBrief, createBriefMemo, BRIEF_MAX, BRIEF_MIN, type BriefInput } from '../src/domain/brief';
import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../src/data/defaults';
import { dayActivities, indexEntries, sortVersions } from '../src/domain/routine';
import { addDays } from '../src/lib/date';
import type { Book, EntryStatus, Goal, RoutineEntry, SleepLog } from '../src/data/tables';
import { entry, version } from './helpers';

const TODAY = '2026-12-16';
const V = sortVersions([version('rv:default', '2026-01-01', DEFAULT_ACTIVITIES)]);
const env = { user_id: 'u', created_at: '', updated_at: null, client_updated_at: '2026-12-01T00:00:00.000Z', deleted_at: null };
const hm = (h: number, m = 0) => h * 60 + m;
const acts = (entries: RoutineEntry[], date = TODAY) => dayActivities(date, V, [], indexEntries(entries));
const statuses = (s: Record<string, EntryStatus>, date = TODAY) => Object.entries(s).map(([id, st]) => entry(date, id, st));
const book: Book = { ...env, id: 'bk1', title: 'Deep Work', author: 'Cal Newport', genre: null, total_pages: 300, current_page: 120, status: 'reading', start_date: null, finish_date: null, rating: null, notes: null, cover_url: null, cover_attachment_id: null, passages: [], sort: 0 };
const sleep = (min: number | null): SleepLog => ({ ...env, id: `sl:${TODAY}`, local_date: TODAY, bedtime: null, wake_time: null, duration_min: min, quality: null, note: null });
const goal = (id: string, due: string): Goal => ({ ...env, id, title: `Goal ${id}`, horizon: 'short', type: 'checklist', start_value: null, target_value: null, current_value: null, unit: null, target_date: due, milestones: [], status: 'active', notes: null });

const input = (p: Partial<BriefInput> = {}): BriefInput => ({
  today: TODAY,
  nowMin: hm(8),
  settings: DEFAULT_SETTINGS,
  acts: acts([]),
  ydayActs: acts([], addDays(TODAY, -1)),
  tomorrowActs: acts([], addDays(TODAY, 1)),
  vacation: false,
  sleepLogs: [],
  books: [],
  readingSessions: [],
  goals: [],
  achievements: [],
  ...p,
});
const keys = (b: ReturnType<typeof computeBrief>) => b.items.map((i) => i.key);

describe('Daily Brief', () => {
  it('phases follow office hours and bedtime', () => {
    const o = DEFAULT_SETTINGS.office;
    expect(briefPhase(hm(8), o, '23:30')).toBe('morning');
    expect(briefPhase(hm(10, 30), o, '23:30')).toBe('afternoon');
    expect(briefPhase(hm(18, 29), o, '23:30')).toBe('afternoon');
    expect(briefPhase(hm(18, 30), o, '23:30')).toBe('evening');
    expect(briefPhase(hm(22, 29), o, '23:30')).toBe('evening');
    expect(briefPhase(hm(22, 30), o, '23:30')).toBe('night');
    expect(briefPhase(hm(1), o, '23:30')).toBe('night');
    expect(briefPhase(hm(23, 45), o, '00:30')).toBe('night');
    expect(briefPhase(hm(23, 0), o, '00:30')).toBe('evening');
    expect(briefPhase(hm(11), { ...o, enabled: false }, '23:30')).toBe('morning');
    expect(briefPhase(hm(13), { ...o, enabled: false }, '23:30')).toBe('afternoon');
  });

  it('morning priorities: sleep (if logged), pending morning items, current book', () => {
    const b = computeBrief(input({ sleepLogs: [sleep(470)], books: [book], acts: acts(statuses({ walk: 'completed' })) }));
    expect(b.phase).toBe('morning');
    expect(keys(b)[0]).toBe('sleep');
    expect(b.items[0].value).toBe('7h 50m');
    expect(keys(b)).toContain('act:read');
    expect(keys(b)[keys(b).length - 1]).toBe('book');
    expect(b.items.every((i) => i.href)).toBe(true);
  });

  it('completed items disappear', () => {
    const before = computeBrief(input({ books: [book] }));
    const after = computeBrief(input({ books: [book], acts: acts(statuses({ read: 'completed', growth: 'completed' })) }));
    expect(keys(after)).not.toContain('act:read');
    expect(keys(after)).not.toContain('act:growth');
    expect(keys(before).some((k) => k === 'act:read' || k === 'morning-left')).toBe(true);
    const evening = computeBrief(input({ nowMin: hm(19), acts: acts(statuses({ gym: 'completed', read: 'completed' })) }));
    expect(keys(evening)).not.toContain('gym');
    expect(keys(evening)).not.toContain('reading');
  });

  it('office hours are respected: a calm status, no to-do nudges', () => {
    const b = computeBrief(input({ nowMin: hm(14), goals: [goal('g1', addDays(TODAY, 3)), goal('g2', addDays(TODAY, 30))], settings: { ...DEFAULT_SETTINGS, reminders: { ...DEFAULT_SETTINGS.reminders } } }));
    expect(b.phase).toBe('afternoon');
    expect(b.items.some((i) => i.tone === 'pending')).toBe(false);
    expect(keys(b)[0]).toBe('progress');
    expect(keys(b)).toContain('goal:g1');
    expect(keys(b)).not.toContain('goal:g2');
    expect(keys(b)).toContain('reminder:gym'); // configured for 19:00, gym still open
    expect(b.items.some((i) => i.key.startsWith('act:'))).toBe(false);
  });

  it('missing data stays distinct from zero', () => {
    const missing = computeBrief(input({ nowMin: hm(14) }));
    const s = missing.items.find((i) => i.key === 'sleep');
    if (s) expect(s.value).toBe('Not logged');
    const morning = computeBrief(input({ acts: acts(statuses({ walk: 'completed', read: 'completed', growth: 'completed', cyber: 'completed', sleep8: 'completed' })) }));
    expect(morning.items.find((i) => i.key === 'sleep')?.value).toBe('Not logged');
    expect(morning.items.some((i) => i.value === '0m')).toBe(false);
  });

  it('night: only bedtime is pending, never a push to finish everything', () => {
    const b = computeBrief(input({ nowMin: hm(22, 45), acts: acts(statuses({ walk: 'completed', gym: 'completed' })) }));
    expect(b.phase).toBe('night');
    expect(b.items.filter((i) => i.tone === 'pending').map((i) => i.key)).toEqual(['bedtime']);
    expect(keys(b)).not.toContain('remaining');
    expect(b.items.some((i) => i.key.startsWith('act:'))).toBe(false);
    expect(keys(b)).toContain('wins');
    // After midnight the summary is about the day that just ended.
    const late = computeBrief(input({ nowMin: hm(0, 40), acts: acts([]), ydayActs: acts(statuses({ walk: 'completed' }, addDays(TODAY, -1)), addDays(TODAY, -1)) }));
    expect(late.phase).toBe('night');
    expect(late.items.find((i) => i.key === 'wins')?.value).toContain('Walk');
  });

  it('always 3–5 items with an href', () => {
    for (const nowMin of [hm(6), hm(9), hm(12), hm(17), hm(19), hm(21), hm(23), hm(2)]) {
      for (const p of [{}, { vacation: true, acts: [] }, { books: [book], sleepLogs: [sleep(400)], goals: [goal('a', TODAY), goal('b', TODAY), goal('c', TODAY)] }]) {
        const b = computeBrief(input({ nowMin, ...p }));
        expect(b.items.length).toBeGreaterThanOrEqual(BRIEF_MIN);
        expect(b.items.length).toBeLessThanOrEqual(BRIEF_MAX);
        expect(b.items.every((i) => typeof i.href === 'string' && i.href.startsWith('/'))).toBe(true);
        expect(new Set(keys(b)).size).toBe(b.items.length);
      }
    }
  });

  it('is deterministic and the memo invalidates only when an input changes', () => {
    const spy = vi.fn(computeBrief);
    const memo = createBriefMemo(spy);
    const a = input({ books: [book] });
    const r1 = memo(a);
    const r2 = memo({ ...a });
    expect(r2).toBe(r1);
    expect(spy).toHaveBeenCalledTimes(1);
    const r3 = memo({ ...a, acts: acts(statuses({ walk: 'completed' })) });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(r3).not.toBe(r1);
    memo({ ...a, acts: r3 === r1 ? a.acts : acts(statuses({ walk: 'completed' })), nowMin: hm(14) });
    expect(spy).toHaveBeenCalledTimes(3);
    expect(computeBrief(a)).toEqual(computeBrief({ ...a }));
  });
});
