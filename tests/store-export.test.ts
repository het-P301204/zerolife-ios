import { describe, it, expect, beforeAll } from 'vitest';
import { store } from '../src/data/store';
import { csvOf } from '../src/lib/exporter';
import { buildXlsx, crc32 } from '../src/lib/xlsx';
import { buildIcs, inQuietHours } from '../src/lib/ics';

describe('local-first store & outbox', () => {
  beforeAll(async () => {
    await store.open('test-' + Math.random().toString(36).slice(2));
  });
  it('writes land in memory immediately and coalesce in the outbox', async () => {
    store.put('water_logs', { id: 'w1', local_date: '2026-12-15', ml: 250 });
    store.patch('water_logs', 'w1', { ml: 300 });
    await store.flushWrites();
    expect(store.get('water_logs', 'w1')?.ml).toBe(300);
    const ob = await store.outbox();
    expect(ob.filter((o) => o.key === 'water_logs:w1')).toHaveLength(1);
    expect(store.status.pending).toBeGreaterThanOrEqual(1);
  });
  it('ack keeps an item that was edited again while the push was in flight', async () => {
    const [item] = (await store.outbox()).filter((o) => o.key === 'water_logs:w1');
    store.patch('water_logs', 'w1', { ml: 400 }); // new op_id
    await store.flushWrites();
    await store.ackOutbox([item]);
    expect((await store.outbox()).some((o) => o.key === 'water_logs:w1')).toBe(true);
    const [fresh] = (await store.outbox()).filter((o) => o.key === 'water_logs:w1');
    await store.ackOutbox([fresh]);
    expect((await store.outbox()).some((o) => o.key === 'water_logs:w1')).toBe(false);
  });
  it('pulled rows: pending local edits win; otherwise last writer wins across timestamp formats', async () => {
    store.put('water_logs', { id: 'w2', local_date: '2026-12-15', ml: 100 });
    await store.flushWrites();
    await store.applyRemote('water_logs', [{ id: 'w2', local_date: '2026-12-15', ml: 999, client_updated_at: '2099-01-01T00:00:00+00:00', updated_at: '2099-01-01T00:00:00+00:00' } as never]);
    expect(store.get('water_logs', 'w2')?.ml).toBe(100);
    const local = store.getRaw('water_logs', 'w1')!;
    const same = String(local.client_updated_at).replace('Z', '+00:00');
    await store.applyRemote('water_logs', [{ ...local, ml: 555, client_updated_at: same, updated_at: same } as never]);
    expect(store.get('water_logs', 'w1')?.ml).toBe(555);
    await store.applyRemote('water_logs', [{ ...local, ml: 1, client_updated_at: '2000-01-01T00:00:00+00:00', updated_at: '2000-01-01T00:00:00+00:00' } as never]);
    expect(store.get('water_logs', 'w1')?.ml).toBe(555);
  });
  it('seeds never override real data', async () => {
    store.put('expense_categories', { id: 'cat_food', name: 'Meals', icon: 'utensils', color: '#fff', sort: 0, archived: false } as never);
    store.seed('expense_categories', { id: 'cat_food', name: 'Food' } as never);
    expect(store.get('expense_categories', 'cat_food')?.name).toBe('Meals');
  });
  it('soft delete hides a row but keeps a tombstone for sync', async () => {
    store.remove('water_logs', 'w1');
    expect(store.get('water_logs', 'w1')).toBeUndefined();
    expect(store.getRaw('water_logs', 'w1')?.deleted_at).toBeTruthy();
  });
});

describe('exports', () => {
  it('CSV neutralises spreadsheet formulas and quotes properly', () => {
    const csv = csvOf({ name: 'x', columns: [{ header: 'Note', type: 'text' }, { header: 'Amount', type: 'inr' }], rows: [['=HYPERLINK("evil")', 12.5], ['a,"b"', 1]] });
    expect(csv).toContain(`"'=HYPERLINK(""evil"")"`);
    expect(csv).toContain('"a,""b"""');
  });
  it('XLSX is a valid zip with workbook parts', async () => {
    const blob = await buildXlsx([{ name: 'Expenses', columns: [{ header: 'Date', type: 'date' }, { header: 'Amount', type: 'inr' }], rows: [['2026-12-15', 125.5]] }]);
    const buf = new Uint8Array(await blob.arrayBuffer());
    expect([buf[0], buf[1], buf[2], buf[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const text = new TextDecoder('latin1').decode(buf);
    for (const part of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/styles.xml']) expect(text).toContain(part);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
  it('reminder calendar is RFC 5545 shaped with alarms', () => {
    const ics = buildIcs([{ uid: 'gym', title: 'Gym time', time: '19:00', days: [1, 2, 3, 4, 5, 6] }, { uid: 'bed', title: 'Wind down, please', time: '22:45' }], 'Asia/Kolkata', '2026-12-15', new Date('2026-12-15T00:00:00Z'));
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('DTSTART;TZID=Asia/Kolkata:20261215T190000');
    expect(ics).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA');
    expect(ics).toContain('RRULE:FREQ=DAILY');
    expect(ics).toContain('SUMMARY:Wind down\\, please');
    expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(2);
    expect(ics.split('\r\n').every((l) => l.length <= 75)).toBe(true);
  });
  it('quiet hours wrap past midnight', () => {
    expect(inQuietHours('23:45', '23:30', '06:30')).toBe(true);
    expect(inQuietHours('05:00', '23:30', '06:30')).toBe(true);
    expect(inQuietHours('07:00', '23:30', '06:30')).toBe(false);
    expect(inQuietHours('13:00', '12:00', '14:00')).toBe(true);
  });
});
