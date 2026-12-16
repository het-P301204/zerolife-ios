/** Regression tests for the Phase 1 audit fixes in the data and metrics layers (docs/DEFECTS.md). */
import { describe, it, expect, beforeAll } from 'vitest';
import { store, SEED_STAMP } from '../src/data/store';
import { seedDefaults, advanceCadence, logWorkout, remove, restore, addExpense, isValidDate, nextTaskDue, nextTaskId, completeTask, reopenTask, logWeight } from '../src/data/actions';
import { spendBetween, byCategory, expenseStats, weightProgress, gymAttendance, gymDays, kindIds, netMinor } from '../src/domain/metrics';
import { csvOf } from '../src/lib/exporter';
import { syncAchievements } from '../src/domain/useAchievements';
import { todayISO, addDays, instantToDate } from '../src/lib/date';
import type { Expense, RoutineEntry, RoutineVersion, Task, Workout } from '../src/data/tables';

const TODAY = todayISO('Asia/Kolkata');

beforeAll(async () => {
  await store.open('fixes-' + Math.random().toString(36).slice(2));
});

describe('D-01 seeds stay local until the first pull', () => {
  it('local-only seeds are not queued, are dropped or promoted after the pull', async () => {
    seedDefaults({ localOnly: true });
    await store.flushWrites();
    expect(store.get('settings', 'main')).toBeTruthy();
    expect(store.isLocalSeed('settings', 'main')).toBe(true);
    const keys = (await store.outbox()).map((o) => o.key);
    expect(keys.some((k) => k.startsWith('settings:') || k.startsWith('routine_versions:') || k.startsWith('expense_categories:'))).toBe(false);

    // The account already has its own settings and routine: the pull brings them in.
    const at = '2026-06-01T00:00:00.000Z';
    await store.applyRemote('settings', [{ id: 'main', data: { displayName: 'Real' }, client_updated_at: at, updated_at: at, created_at: at, deleted_at: null } as never]);
    await store.applyRemote('routine_versions', [{ id: 'rv:real', effective_from: '2026-01-01', activities: [], client_updated_at: at, updated_at: at, created_at: at, deleted_at: null } as never]);
    expect(store.isLocalSeed('settings', 'main')).toBe(false);

    await store.promoteSeeds();
    await store.flushWrites();
    const after = (await store.outbox()).map((o) => o.key);
    expect(after).not.toContain('settings:main'); // the account's settings are never overwritten
    expect(after).not.toContain('routine_versions:rv:default'); // routine seed dropped: the account has one
    expect(store.get('routine_versions', 'rv:default')).toBeUndefined();
    expect(after.some((k) => k.startsWith('expense_categories:'))).toBe(true); // still missing: promoted
    const cat = (await store.outbox()).find((o) => o.key.startsWith('expense_categories:'))!;
    expect(store.getRaw('expense_categories', cat.key.split(':')[1])?.client_updated_at).toBe(SEED_STAMP);
  });
});

describe('D-02 pull cursor does not skip rows held back by pending edits', () => {
  it('reports the oldest skipped updated_at', async () => {
    store.put('water_logs', { id: 'wp', local_date: TODAY, ml: 200 });
    await store.flushWrites();
    const r = await store.applyRemote('water_logs', [{ id: 'wp', local_date: TODAY, ml: 999, client_updated_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' } as never]);
    expect(r.changed).toBe(0);
    expect(r.minSkipped).toBe(Date.parse('2026-01-02T00:00:00Z'));
  });
});

describe('D-03 recurring anchor day', () => {
  it('monthly advances from the anchor, clamped to month length', () => {
    expect(advanceCadence('2027-01-31', 'monthly', 31)).toBe('2027-02-28');
    expect(advanceCadence('2027-02-28', 'monthly', 31)).toBe('2027-03-31');
    expect(advanceCadence('2027-12-31', 'monthly', 31)).toBe('2028-01-31');
    expect(advanceCadence('2028-02-29', 'yearly', 29)).toBe('2029-02-28');
    expect(advanceCadence('2029-02-28', 'yearly', 29)).toBe('2030-02-28');
    expect(advanceCadence('2032-02-28', 'yearly', 29)).toBe('2033-02-28');
    expect(advanceCadence('2031-02-28', 'yearly', 29)).toBe('2032-02-29');
  });
});

describe('D-13 input guards', () => {
  it('rejects impossible and future dates and absurd values', () => {
    expect(isValidDate('2026-02-30')).toBe(false);
    expect(isValidDate('2026-13-01')).toBe(false);
    expect(isValidDate(addDays(TODAY, 1), { notFuture: true })).toBe(false);
    expect(isValidDate(TODAY, { notFuture: true })).toBe(true);
    expect(() => logWeight(TODAY, 4000)).toThrow();
    expect(() => addExpense({ local_date: '2026-02-31', amount_minor: 100, currency: 'INR', category_id: 'food', merchant: null, payment_method: 'upi', notes: null, receipt_attachment_id: null, recurring_id: null })).toThrow();
  });
});

describe('D-09 deleting the source record reverts an automatic completion', () => {
  it('gym auto-completion follows the workout', async () => {
    const acts = [{ id: 'gym2', name: 'Gym', short: 'Gym', sub: '', icon: 'dumbbell', block: 'evening' as const, days: [0, 1, 2, 3, 4, 5, 6], kind: 'gym' as const }];
    store.put('routine_versions', { id: 'rv:gym-test', effective_from: addDays(TODAY, -3), activities: acts });
    const w = logWorkout({ local_date: TODAY, type: 'full', title: null, duration_min: 45, exercises: [], notes: null }) as Workout;
    expect(store.get('routine_entries', `re:${TODAY}:gym2`)?.status).toBe('completed');
    remove('workouts', w.id);
    expect(store.get('routine_entries', `re:${TODAY}:gym2`)?.status).toBe('pending');
    expect(restore('workouts', w.id)).toBe(true); // undo
    expect(store.get('workouts', w.id)).toBeTruthy();
    expect(store.get('routine_entries', `re:${TODAY}:gym2`)?.status).toBe('completed');
    expect(restore('workouts', w.id)).toBe(false);
  });
});

describe('D-25 refunds: every total is net', () => {
  const x = (id: string, amount: number, refund = false, cat = 'food', date = '2026-11-10'): Expense =>
    ({ id, local_date: date, amount_minor: amount, is_refund: refund, category_id: cat, deleted_at: null }) as Expense;
  const xs = [x('a', 50000), x('b', 20000, true), x('c', 10000, false, 'travel'), x('d', 30000, true, 'travel')];
  it('spendBetween and byCategory subtract refunds', () => {
    expect(netMinor(xs[1])).toBe(-20000);
    expect(spendBetween(xs, '2026-11-01', '2026-11-30')).toBe(10000);
    const m = byCategory(xs, '2026-11-01', '2026-11-30');
    expect(m.get('food')).toBe(30000);
    expect(m.get('travel')).toBe(-20000);
  });
  it('expenseStats never projects negative spend', () => {
    const st = expenseStats([x('r', 90000, true, 'food', '2026-11-02')], '2026-11-10', 100000);
    expect(st.month).toBe(-90000);
    expect(st.dailyAvg).toBe(0);
    expect(st.projected).toBe(0);
  });
  it('addExpense defaults is_refund to false', () => {
    const e = addExpense({ local_date: TODAY, amount_minor: 100, currency: 'INR', category_id: 'food', merchant: null, payment_method: 'upi', notes: null, receipt_attachment_id: null, recurring_id: null });
    expect(e.is_refund).toBe(false);
  });
});

describe('D-05 weight progress: one rule (V2_CONTRACTS §H)', () => {
  it('loss, gain, maintain and degenerate goals', () => {
    expect(weightProgress('loss', 90, 85, 80)).toBe(0.5);
    expect(weightProgress('loss', 90, 95, 80)).toBe(0);
    expect(weightProgress('loss', 90, 75, 80)).toBe(1);
    expect(weightProgress('gain', 60, 65, 70)).toBe(0.5);
    expect(weightProgress('maintain', null, 71, 70)).toBe(0.5);
    expect(weightProgress('maintain', null, 73, 70)).toBe(0);
    expect(weightProgress('loss', 80, 80, 80)).toBeNull(); // zero span
    expect(weightProgress('loss', 70, 72, 80)).toBeNull(); // start below a loss target
    expect(weightProgress('gain', null, 65, 70)).toBeNull(); // no start
    expect(weightProgress('loss', 90, null, 80)).toBeNull();
  });
});

describe('D-06 / D-23 gym attendance and identity', () => {
  it('numerator is a subset of the denominator; extras reported apart', () => {
    const days = new Set(['2026-11-02', '2026-11-03', '2026-11-08']); // Mon, Tue, Sun
    const scheduled = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay() !== 0; // Mon–Sat
    const a = gymAttendance(days, '2026-11-02', '2026-11-08', scheduled, () => false);
    expect(a).toEqual({ due: 6, attended: 2, extra: 1, rate: 2 / 6 });
    const onlySunday = gymAttendance(new Set(['2026-11-08']), '2026-11-08', '2026-11-08', scheduled, () => false);
    expect(onlySunday.rate).toBeNull();
    // Today counts only once attended.
    expect(gymAttendance(new Set(), '2026-11-02', '2026-11-02', scheduled, () => false, '2026-11-02').due).toBe(0);
  });
  it('resolves activities by kind across versions', () => {
    const v = [{ id: 'v1', activities: [{ id: 'lift', kind: 'gym' }], deleted_at: null }] as unknown as RoutineVersion[];
    const ids = kindIds(v, 'gym');
    expect([...ids].sort()).toEqual(['gym', 'lift']);
    const entries = [{ id: 'e', local_date: '2026-11-04', activity_id: 'lift', status: 'completed', deleted_at: null }] as RoutineEntry[];
    expect(gymDays(entries, [], ids).has('2026-11-04')).toBe(true);
    expect(gymDays(entries, []).has('2026-11-04')).toBe(false);
  });
});

describe('D-07 recurring tasks', () => {
  it('next due skips past today when overdue', () => {
    expect(nextTaskDue({ due_date: addDays(TODAY, -5), recurrence: 'daily' }, TODAY)).toBe(addDays(TODAY, 1));
    expect(nextTaskDue({ due_date: TODAY, recurrence: 'weekly' }, TODAY)).toBe(addDays(TODAY, 7));
    expect(nextTaskDue({ due_date: TODAY, recurrence: 'none' }, TODAY)).toBeNull();
    expect(nextTaskId({ id: 'tk_x@2026-01-01' }, '2026-01-02')).toBe('tk_x@2026-01-02');
  });
  it('complete then undo leaves exactly one open task; the reminder moves with the due date', () => {
    const due = TODAY;
    const t = store.put('tasks', { id: 'tk_rec', title: 'Pay rent', notes: null, priority: 2, due_date: due, recurrence: 'daily', subtasks: [], reminder_at: `${due}T03:30:00.000Z`, completed_at: null }) as Task;
    const spawned = completeTask(t, TODAY)!;
    const next = store.get('tasks', spawned)!;
    expect(next.due_date).toBe(addDays(due, 1));
    expect(instantToDate(next.reminder_at!, 'Asia/Kolkata')).toBe(addDays(due, 1));
    reopenTask(store.get('tasks', 'tk_rec')!);
    const open = store.all('tasks').filter((x) => x.id.startsWith('tk_rec') && !x.completed_at);
    expect(open.map((x) => x.id)).toEqual(['tk_rec']);
    // Completing again reuses the same deterministic id instead of creating a third row.
    expect(completeTask(store.get('tasks', 'tk_rec')!, TODAY)).toBe(spawned);
    expect(store.all('tasks').filter((x) => x.id.startsWith('tk_rec'))).toHaveLength(2);
  });
});

describe('D-14 CSV guard', () => {
  it('numbers stay numeric, formula-like text is neutralised', () => {
    const csv = csvOf({ name: 'x', columns: [{ header: 'n', type: 'number' }, { header: 't', type: 'text' }], rows: [[-5, '=HYPERLINK("x")'], [3.5, '-note']] });
    expect(csv.split('\r\n')[1]).toBe(`-5,"'=HYPERLINK(""x"")"`);
    expect(csv.split('\r\n')[2]).toBe(`3.5,'-note`);
  });
});

describe('D-19 achievements are stored when earned', () => {
  it('syncAchievements stores a new unlock once', () => {
    store.put('routine_entries', { id: `re:${TODAY}:gym2`, local_date: TODAY, activity_id: 'gym2', status: 'completed', reason: null, note: null, completed_at: new Date().toISOString(), actual_time: null, source: 'app' });
    const added = syncAchievements();
    expect(added).toContain('first_step');
    expect(store.get('achievements', 'ach:first_step')).toBeTruthy();
    expect(syncAchievements()).not.toContain('first_step');
  });
});

describe('security review findings 2 and 3', () => {
  it('a blocked outbox item does not hold the pull cursor', async () => {
    store.put('water_logs', { id: 'wb', local_date: TODAY, ml: 300 });
    await store.flushWrites();
    const item = (await store.outbox()).find((o) => o.key === 'water_logs:wb')!;
    await store.blockOutbox([item], 'check violation');
    const r = await store.applyRemote('water_logs', [{ id: 'wb', local_date: TODAY, ml: 1, client_updated_at: '2026-01-03T00:00:00Z', updated_at: '2026-01-03T00:00:00Z' } as never]);
    expect(r.minSkipped).toBeNull(); // cursor may advance
    expect(store.get('water_logs', 'wb')?.ml).toBe(300); // the local edit still wins locally
  });
});
