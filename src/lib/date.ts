/**
 * Calendar-date helpers. All "local dates" are YYYY-MM-DD strings in the user's
 * configured IANA timezone (default Asia/Kolkata), resolved whenever code runs —
 * nothing depends on a background task firing at midnight.
 */
import type { ISODate } from '../data/tables';

export const DEFAULT_TZ = 'Asia/Kolkata';

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export interface ZonedParts {
  date: ISODate;
  hour: number;
  minute: number;
}

export function zonedParts(instant: Date, tz: string = DEFAULT_TZ): ZonedParts {
  const parts = partsFormatter(tz).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const hour = Number(get('hour')) % 24;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour, minute: Number(get('minute')) };
}

/** Local calendar date of an instant in tz (never the UTC date, D-04). */
export function instantToDate(iso: string, tz: string = DEFAULT_TZ): ISODate {
  return zonedParts(new Date(iso), tz).date;
}

export function todayISO(tz: string = DEFAULT_TZ, now: Date = new Date()): ISODate {
  return zonedParts(now, tz).date;
}

/** Minutes since local midnight in tz. */
export function localMinutes(tz: string = DEFAULT_TZ, now: Date = new Date()): number {
  const p = zonedParts(now, tz);
  return p.hour * 60 + p.minute;
}

export function hmToMinutes(hm: string): number {
  const [h, m] = hm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/* Pure calendar arithmetic on YYYY-MM-DD (UTC-based so DST never matters). */
export function parseISO(d: ISODate): Date {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day));
}
export function toISO(dt: Date): ISODate {
  return dt.toISOString().slice(0, 10);
}
export function addDays(d: ISODate, n: number): ISODate {
  const dt = parseISO(d);
  dt.setUTCDate(dt.getUTCDate() + n);
  return toISO(dt);
}
export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((parseISO(a).getTime() - parseISO(b).getTime()) / 86400000);
}
/** 0 = Sunday … 6 = Saturday */
export function dow(d: ISODate): number {
  return parseISO(d).getUTCDay();
}
export function monthKey(d: ISODate): string {
  return d.slice(0, 7);
}
export function startOfMonth(d: ISODate): ISODate {
  return `${d.slice(0, 7)}-01`;
}
export function endOfMonth(d: ISODate): ISODate {
  const dt = parseISO(startOfMonth(d));
  dt.setUTCMonth(dt.getUTCMonth() + 1);
  dt.setUTCDate(0);
  return toISO(dt);
}
export function daysInMonth(d: ISODate): number {
  return Number(endOfMonth(d).slice(8, 10));
}
/** Monday-based week start. */
export function startOfWeek(d: ISODate): ISODate {
  const w = dow(d);
  return addDays(d, w === 0 ? -6 : 1 - w);
}
export function startOfYear(d: ISODate): ISODate {
  return `${d.slice(0, 4)}-01-01`;
}
export function addMonths(d: ISODate, n: number): ISODate {
  const dt = parseISO(startOfMonth(d));
  dt.setUTCMonth(dt.getUTCMonth() + n);
  return toISO(dt);
}
export function rangeDays(from: ISODate, to: ISODate): ISODate[] {
  const out: ISODate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export function inRange(d: ISODate, from: ISODate, to: ISODate) {
  return d >= from && d <= to;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const weekdayShort = (i: number) => DAYS_SHORT[i];
export const weekdayLetter = (i: number) => DAYS_SHORT[i][0];

export function fmtLongDate(d: ISODate): string {
  const dt = parseISO(d);
  return `${DAYS[dt.getUTCDay()]}, ${dt.getUTCDate()} ${MONTHS_LONG[dt.getUTCMonth()]}`;
}
export function fmtShortDate(d: ISODate): string {
  const dt = parseISO(d);
  return `${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}`;
}
export function fmtDateYear(d: ISODate): string {
  const dt = parseISO(d);
  return `${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
}
export function fmtMonth(d: ISODate): string {
  const dt = parseISO(d);
  return `${MONTHS_LONG[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
}
export function fmtMonthShort(d: ISODate): string {
  return MONTHS[parseISO(d).getUTCMonth()];
}
export function fmtRelativeDay(d: ISODate, today: ISODate): string {
  const n = diffDays(d, today);
  if (n === 0) return 'Today';
  if (n === -1) return 'Yesterday';
  if (n === 1) return 'Tomorrow';
  return fmtShortDate(d);
}
export function fmtTimeHM(hm: string): string {
  const mins = hmToMinutes(hm);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const ap = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ap}`;
}
/** Wall-clock time of an instant in tz, "HH:MM". */
export function instantToHM(iso: string, tz: string = DEFAULT_TZ): string {
  const p = zonedParts(new Date(iso), tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}
/**
 * Convert a local date + "HH:MM" in tz to an absolute ISO instant.
 * Works for fixed-offset zones (Asia/Kolkata) and is DST-safe via one correction pass.
 */
export function zonedToInstant(d: ISODate, hm: string, tz: string = DEFAULT_TZ): string {
  const [y, mo, day] = d.split('-').map(Number);
  const mins = hmToMinutes(hm);
  const guess = Date.UTC(y, mo - 1, day, Math.floor(mins / 60), mins % 60);
  const p = zonedParts(new Date(guess), tz);
  const asIfUtc = Date.UTC(Number(p.date.slice(0, 4)), Number(p.date.slice(5, 7)) - 1, Number(p.date.slice(8, 10)), p.hour, p.minute);
  const offset = asIfUtc - guess;
  return new Date(guess - offset).toISOString();
}
export function greeting(tz: string = DEFAULT_TZ, now: Date = new Date()): string {
  const h = zonedParts(now, tz).hour;
  if (h < 5) return 'Good night';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

/** The device's IANA timezone, or null when the browser does not report a usable one. */
export function deviceTimezone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!zone || zone === 'UTC' || zone === 'Etc/Unknown') return null;
    new Intl.DateTimeFormat('en', { timeZone: zone }); // throws on an unsupported zone
    return zone;
  } catch {
    return null;
  }
}
