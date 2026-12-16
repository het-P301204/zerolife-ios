import { describe, it, expect } from 'vitest';
import { todayISO, addDays, diffDays, startOfWeek, startOfMonth, endOfMonth, addMonths, dow, zonedToInstant, instantToHM, daysInMonth } from '../src/lib/date';
import { formatINR, parseINRToMinor, groupIN, tsMs } from '../src/lib/util';

describe('dates in Asia/Kolkata', () => {
  it('resets at local midnight (18:30 UTC)', () => {
    expect(todayISO('Asia/Kolkata', new Date('2026-12-15T18:29:59Z'))).toBe('2026-12-15');
    expect(todayISO('Asia/Kolkata', new Date('2026-12-15T18:30:00Z'))).toBe('2026-12-16');
  });
  it('calendar arithmetic crosses month, year and leap day', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(diffDays('2027-01-01', '2026-12-25')).toBe(7);
    expect(daysInMonth('2028-02-10')).toBe(29);
    expect(endOfMonth('2026-02-11')).toBe('2026-02-28');
    expect(startOfMonth('2026-12-15')).toBe('2026-12-01');
    expect(addMonths('2026-01-31', 1).slice(0, 7)).toBe('2026-02');
  });
  it('weeks start on Monday', () => {
    expect(dow('2026-12-15')).toBe(2); // Tuesday
    expect(startOfWeek('2026-12-15')).toBe('2026-12-14');
    expect(startOfWeek('2026-12-20')).toBe('2026-12-14'); // Sunday belongs to the week that began Monday
  });
  it('local time ↔ instant round-trips', () => {
    const iso = zonedToInstant('2026-12-15', '23:30', 'Asia/Kolkata');
    expect(iso).toBe('2026-12-15T18:00:00.000Z');
    expect(instantToHM(iso, 'Asia/Kolkata')).toBe('23:30');
  });
});

describe('money is integer paise', () => {
  it('formats with Indian grouping', () => {
    expect(groupIN('1234567')).toBe('12,34,567');
    expect(formatINR(123456789)).toBe('₹12,34,567.89');
    expect(formatINR(50000)).toBe('₹500');
    expect(formatINR(50000, { paise: true })).toBe('₹500.00');
    expect(formatINR(25000000, { compact: true })).toBe('₹2.5L');
  });
  it('parses typed amounts exactly, without float drift', () => {
    expect(parseINRToMinor('1,250.5')).toBe(125050);
    expect(parseINRToMinor('₹ 99')).toBe(9900);
    expect(parseINRToMinor('0.1')).toBe(10);
    expect(parseINRToMinor('19.99')).toBe(1999);
    expect(parseINRToMinor('1.999')).toBeNull();
    expect(parseINRToMinor('-5')).toBeNull();
    expect(parseINRToMinor('0')).toBeNull();
    expect(parseINRToMinor('abc')).toBeNull();
  });
});

describe('timestamps compare as times', () => {
  it('server +00:00 microseconds vs client Z', () => {
    expect(tsMs('2026-12-15T10:00:00.123456+00:00')).toBe(Date.parse('2026-12-15T10:00:00.123Z'));
    expect(tsMs('2026-12-15T15:30:00+05:30')).toBe(tsMs('2026-12-15T10:00:00.000Z'));
    // Postgres trims trailing zeros: the same instant compares unequal as strings
    expect('2026-12-15T10:00:00.5+00:00' < '2026-12-15T10:00:00.500Z').toBe(true);
    expect(tsMs('2026-12-15T10:00:00.5+00:00')).toBe(tsMs('2026-12-15T10:00:00.500Z'));
    expect(tsMs(null)).toBe(-Infinity);
    expect(tsMs('garbage')).toBe(-Infinity);
  });
});
