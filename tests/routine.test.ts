import { describe, it, expect } from 'vitest';
import { sortVersions, versionFor, dayActivities, summarize, isVacation, indexEntries, daySummaries, currentStreak, longestStreak, consistency, qualifies, nextCards } from '../src/domain/routine';
import { act, version, entry, vacation } from './helpers';

const A = [act('a'), act('b'), act('c'), act('d', { days: [1, 2, 3, 4, 5, 6] })]; // d: not on Sundays

describe('schedule versions', () => {
  it('picks the latest effective version; history keeps old versions', () => {
    const v1 = version('rv:default', '2026-01-01', A);
    const v2 = version('rv:2026-12-10', '2026-12-10', [act('a')]);
    const s = sortVersions([v1, v2]);
    expect(versionFor('2026-12-09', s)?.id).toBe('rv:default');
    expect(versionFor('2026-12-10', s)?.id).toBe('rv:2026-12-10');
    expect(versionFor('2025-12-31', s)).toBeNull();
  });
  it('same effective date → most recently edited wins, regardless of timestamp format', () => {
    const seeded = version('rv:default', '2026-12-15', A, '2000-01-01T00:00:00.000Z');
    const edited = version('rv:2026-12-15', '2026-12-15', [act('x')], '2026-12-15T10:00:00.5+00:00');
    const newer = version('rv:other', '2026-12-15', [act('y')], '2026-12-15T10:00:00.400Z');
    expect(versionFor('2026-12-15', sortVersions([seeded, newer, edited]))?.id).toBe('rv:2026-12-15');
  });
});

describe('eligibility and day summary', () => {
  const vs = sortVersions([version('rv:default', '2026-01-01', A)]);
  it('not_applicable leaves the denominator; unscheduled is never counted', () => {
    const idx = indexEntries([entry('2026-12-14', 'a', 'completed'), entry('2026-12-14', 'b', 'not_applicable', 'rest'), entry('2026-12-14', 'c', 'skipped')]);
    const acts = dayActivities('2026-12-14', vs, [], idx); // Monday: a,b,c,d scheduled
    const s = summarize('2026-12-14', acts, false, true);
    expect(s).toMatchObject({ e: 3, c: 1, skipped: 1 });
    const sun = dayActivities('2026-12-13', vs, [], idx);
    expect(sun.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
  it('vacation days schedule nothing (never failures)', () => {
    const vac = [vacation('2026-12-01', '2026-12-03')];
    expect(isVacation('2026-12-02', vac)).toBe(true);
    const acts = dayActivities('2026-12-02', vs, vac, new Map());
    expect(summarize('2026-12-02', acts, true, true).e).toBe(0);
  });
});

describe('streaks', () => {
  const vs = sortVersions([version('rv:default', '2026-01-01', [act('a'), act('b'), act('c'), act('e')])]);
  const done = (d: string, n: number) => ['a', 'b', 'c', 'e'].slice(0, n).map((x) => entry(d, x, 'completed'));
  it('rest days are skipped, a pending today never breaks the streak', () => {
    const entries = [
      ...done('2026-12-10', 4),
      ...done('2026-12-11', 3), // 75% qualifies
      ...['a', 'b', 'c', 'e'].map((x) => entry('2026-12-12', x, 'not_applicable', 'rest')), // full rest day
      ...done('2026-12-13', 4),
      ...done('2026-12-14', 4),
      // 2026-12-15 (today) still pending
    ];
    const sums = daySummaries('2026-12-01', '2026-12-15', vs, [], indexEntries(entries));
    expect(currentStreak(sums, '2026-12-15', 0.75)).toBe(4);
    expect(longestStreak(sums, 0.75, '2026-12-15')).toBe(4);
    expect(qualifies(sums.find((s) => s.date === '2026-12-11')!, 0.75)).toBe(true);
    expect(qualifies(sums.find((s) => s.date === '2026-12-11')!, 1)).toBe(false);
    expect(currentStreak(sums, '2026-12-15', 1)).toBe(2);
  });
  it('today counts as soon as it qualifies', () => {
    const sums = daySummaries('2026-12-14', '2026-12-15', vs, [], indexEntries([...done('2026-12-14', 4), ...done('2026-12-15', 4)]));
    expect(currentStreak(sums, '2026-12-15', 0.75)).toBe(2);
  });
  it('consistency ignores today’s pending items', () => {
    const sums = daySummaries('2026-12-14', '2026-12-15', vs, [], indexEntries([...done('2026-12-14', 2), ...done('2026-12-15', 1)]));
    const c = consistency(sums, '2026-12-15');
    expect(c).toMatchObject({ e: 5, c: 3 });
  });
});

describe('widget-style next cards', () => {
  it('advances to the next two pending activities', () => {
    const vs = sortVersions([version('rv:default', '2026-01-01', A)]);
    const acts = dayActivities('2026-12-14', vs, [], indexEntries([entry('2026-12-14', 'a', 'completed')]));
    expect(nextCards(acts).map((x) => x.id)).toEqual(['b', 'c']);
  });
});
