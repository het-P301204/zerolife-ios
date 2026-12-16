/**
 * Reminders as an iCalendar file. iOS Safari cannot schedule local notifications from a
 * web page, and web push needs a push server. Importing a calendar with alarms is the
 * honest, dependable alternative: iOS Calendar then delivers native alerts on its own.
 */
export interface IcsReminder {
  uid: string;
  title: string;
  time: string; // HH:MM local
  days?: number[]; // 0=Sun … 6=Sat; omitted = daily
  description?: string;
}
const BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Fold lines to 75 octets as RFC 5545 requires (approximate on characters; content here is ASCII). */
const fold = (line: string) => {
  const out: string[] = [];
  let s = line;
  while (s.length > 74) {
    out.push(s.slice(0, 74));
    s = ' ' + s.slice(74);
  }
  out.push(s);
  return out.join('\r\n');
};
const pad = (n: number) => String(n).padStart(2, '0');

export function buildIcs(items: IcsReminder[], tz: string, startDate: string, nowUtc = new Date()): string {
  const stamp = `${nowUtc.getUTCFullYear()}${pad(nowUtc.getUTCMonth() + 1)}${pad(nowUtc.getUTCDate())}T${pad(nowUtc.getUTCHours())}${pad(nowUtc.getUTCMinutes())}${pad(nowUtc.getUTCSeconds())}Z`;
  const day = startDate.replace(/-/g, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ZeroLife//Reminders//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:ZeroLife reminders', `X-WR-TIMEZONE:${tz}`];
  // India has no DST, so a single STANDARD rule describes Asia/Kolkata exactly.
  if (tz === 'Asia/Kolkata') lines.push('BEGIN:VTIMEZONE', 'TZID:Asia/Kolkata', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0530', 'TZOFFSETTO:+0530', 'TZNAME:IST', 'END:STANDARD', 'END:VTIMEZONE');
  for (const it of items) {
    if (!/^\d{2}:\d{2}$/.test(it.time)) continue;
    const [h, m] = it.time.split(':').map(Number);
    const endM = h * 60 + m + 5;
    const rule = it.days && it.days.length && it.days.length < 7 ? `RRULE:FREQ=WEEKLY;BYDAY=${it.days.map((d) => BYDAY[d]).join(',')}` : 'RRULE:FREQ=DAILY';
    lines.push(
      'BEGIN:VEVENT',
      `UID:${it.uid}@zerolife`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${tz}:${day}T${pad(h)}${pad(m)}00`,
      `DTEND;TZID=${tz}:${day}T${pad(Math.floor(endM / 60) % 24)}${pad(endM % 60)}00`,
      rule,
      `SUMMARY:${esc(it.title)}`,
      ...(it.description ? [`DESCRIPTION:${esc(it.description)}`] : []),
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${esc(it.title)}`,
      'TRIGGER:PT0M',
      'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** True when HH:MM falls inside a quiet window that may wrap past midnight. */
export function inQuietHours(time: string, start: string, end: string): boolean {
  if (start === end) return false;
  return start < end ? time >= start && time < end : time >= start || time < end;
}
