/* React hooks over the store + pure domain logic. Memoised on table identity so recomputation only happens after real changes. */
import { useEffect, useMemo, useState } from 'react';
import { useTable } from '../data/store';
import { useSettings, tz as tzNow } from '../data/actions';
import { dayActivities, daySummaries, indexEntries, sortVersions, currentStreak, longestStreak, isVacation, summarize, versionFor, type DaySummary, type DayActivity } from './routine';
import { addDays, todayISO, localMinutes } from '../lib/date';
import type { ISODate } from '../data/tables';

/** Today's local date; re-resolves when the app returns to the foreground or the minute ticks past midnight. */
export function useToday(): ISODate {
  const s = useSettings();
  const [d, setD] = useState(() => todayISO(s.timezone));
  useEffect(() => {
    const check = () => setD(todayISO(tzNow()));
    check();
    const onVis = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', onVis);
    // one timer to the next local midnight (not a polling loop)
    const msToMidnight = (24 * 60 - localMinutes(s.timezone)) * 60_000 + 1000;
    const t = setTimeout(check, Math.min(msToMidnight, 2 ** 31 - 1));
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      clearTimeout(t);
    };
  }, [s.timezone, d]);
  return d;
}

export function useRoutineData() {
  const versions = useTable('routine_versions');
  const vacations = useTable('vacations');
  const entries = useTable('routine_entries');
  const sorted = useMemo(() => sortVersions(versions), [versions]);
  const idx = useMemo(() => indexEntries(entries), [entries]);
  return { versions, sorted, vacations, entries, idx };
}

export function useDay(date: ISODate): { acts: DayActivity[]; summary: DaySummary } {
  const { sorted, vacations, idx } = useRoutineData();
  return useMemo(() => {
    const acts = dayActivities(date, sorted, vacations, idx);
    return { acts, summary: summarize(date, acts, isVacation(date, vacations), versionFor(date, sorted) !== null) };
  }, [date, sorted, vacations, idx]);
}

export function useSummaries(from: ISODate, to: ISODate): DaySummary[] {
  const { versions, vacations, idx } = useRoutineData();
  return useMemo(() => daySummaries(from, to, versions, vacations, idx), [from, to, versions, vacations, idx]);
}

export function useStreaks(today: ISODate) {
  const s = useSettings();
  const sums = useSummaries(addDays(today, -730), today);
  return useMemo(
    () => ({ current: currentStreak(sums, today, s.streakThreshold), longest: longestStreak(sums, s.streakThreshold, today), sums }),
    [sums, today, s.streakThreshold],
  );
}
