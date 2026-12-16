/**
 * Store-backed helpers around the pure reminder rules in reminders.ts: build today's input from
 * local data and keep a bounded, device-local "delivered today" log in store meta.
 */
import { store } from '../data/store';
import { getSettings, activitiesOn } from '../data/actions';
import type { ISODate } from '../data/tables';
import { entryId, isVacation } from './routine';
import { waterOn } from './metrics';
import { todayISO } from '../lib/date';
import { deliveredFor, dueReminders, reminderInputFrom, withDelivered, type DeliveredLog, type ReminderDue, type ReminderInput } from './reminders';

export const DELIVERED_META = 'remindersDelivered';

/** Rule input for `date` from the local store (activities by schedule, statuses, vacation, done keys). */
export function reminderInputFor(date: ISODate, delivered: string[] = []): ReminderInput {
  const settings = getSettings();
  const activities = activitiesOn(date).map((a) => ({ id: a.id, kind: a.kind, block: a.block, status: store.get('routine_entries', entryId(date, a.id))?.status ?? 'pending' }));
  return reminderInputFrom(
    {
      settings,
      date,
      vacation: isVacation(date, store.all('vacations')),
      activities,
      weightLogged: store.all('weight_logs').some((w) => w.local_date === date),
      waterMl: waterOn(store.all('water_logs'), date),
    },
    delivered,
  );
}

/** Reminders due right now (pure rules over local data). Pass today's delivered keys. */
export function dueRemindersNow(now: Date = new Date(), delivered: string[] = []): ReminderDue[] {
  const date = todayISO(getSettings().timezone, now);
  return dueReminders(now, reminderInputFor(date, delivered));
}

export async function loadDelivered(date: ISODate): Promise<string[]> {
  return deliveredFor(await store.meta<DeliveredLog>(DELIVERED_META), date);
}

export async function markDelivered(date: ISODate, keys: string[]): Promise<void> {
  const cur = await store.meta<DeliveredLog>(DELIVERED_META);
  await store.setMeta(DELIVERED_META, withDelivered(cur, date, keys));
}
