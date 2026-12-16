import type { RoutineEntry, RoutineVersion, Vacation, ActivityDef, EntryStatus, EntryReason } from '../src/data/tables';

const env = { user_id: 'u', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', client_updated_at: '2026-01-01T00:00:00.000Z', deleted_at: null };
const ALL = [0, 1, 2, 3, 4, 5, 6];
export const act = (id: string, p: Partial<ActivityDef> = {}): ActivityDef => ({ id, name: id, short: id, sub: '', icon: 'star', block: 'morning', days: ALL, kind: 'custom', ...p });
export const version = (id: string, from: string, activities: ActivityDef[], stamp = '2026-01-01T00:00:00.000Z'): RoutineVersion => ({ ...env, id, effective_from: from, activities, client_updated_at: stamp });
export const entry = (date: string, activity: string, status: EntryStatus, reason: EntryReason = null): RoutineEntry =>
  ({ ...env, id: `re:${date}:${activity}`, local_date: date, activity_id: activity, status, reason, note: null, actual_time: null, completed_at: status === 'completed' ? `${date}T05:00:00.000Z` : null, source: 'app', op_id: 'op' }) as RoutineEntry;
export const vacation = (start: string, end: string): Vacation => ({ ...env, id: `vac_${start}`, start_date: start, end_date: end, note: null });
