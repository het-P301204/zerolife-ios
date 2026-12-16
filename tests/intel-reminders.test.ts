import { describe, it, expect } from 'vitest';
import fixture from '../docs/fixtures/reminder-cases.json';
import { dueReminders, deliveredFor, withDelivered, REMINDER_COPY, type ReminderInput } from '../src/domain/reminders';

interface Case {
  name: string;
  description: string;
  now: string;
  input: ReminderInput;
  expected: string[];
}
const doc = fixture as unknown as { cases: Case[]; key_map: Record<string, unknown> };

describe('reminder fixtures (docs/fixtures/reminder-cases.json, shared with SQL)', () => {
  it('has unique case names and covers every §E rule', () => {
    const names = doc.cases.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const must of ['completed_activity', 'exempt_rest_day', 'vacation_suppresses_everything', 'quiet_hours_wrap_midnight', 'office_quiet_blocks', 'bedtime_exempt_from_office', 'already_delivered', 'max_per_day_reached', 'disabled_item']) {
      expect(names).toContain(must);
    }
  });
  for (const c of doc.cases) {
    it(`${c.name}: ${c.description}`, () => {
      expect(c.now).toMatch(/\+05:30$/);
      expect(dueReminders(new Date(c.now), c.input).map((r) => r.key)).toEqual(c.expected);
    });
  }
});

describe('reminder copy', () => {
  it('is short, kind and free of numbers or private values', () => {
    for (const [, v] of Object.entries(REMINDER_COPY)) {
      expect(v.title.length).toBeLessThanOrEqual(30);
      expect(v.body.length).toBeLessThanOrEqual(80);
      expect(v.body).not.toMatch(/\d/);
      expect(v.body.toLowerCase()).not.toMatch(/\b(failed|lazy|again\?|you missed|behind|should have)\b/);
    }
  });
  it('due items carry title and body', () => {
    const c = doc.cases.find((x) => x.name === 'gym_due_after_time')!;
    const [r] = dueReminders(new Date(c.now), c.input);
    expect(r).toMatchObject({ key: 'gym', title: REMINDER_COPY.gym.title, body: REMINDER_COPY.gym.body, time: '19:00' });
  });
  it('malformed input never throws', () => {
    expect(dueReminders(new Date(), {} as ReminderInput)).toEqual([]);
    expect(dueReminders(new Date(), { reminders: { enabled: true, items: null } } as unknown as ReminderInput)).toEqual([]);
  });
});

describe('delivered log', () => {
  it('keeps only today and de-duplicates', () => {
    const log = withDelivered({ date: '2026-12-15', keys: ['gym'] }, '2026-12-16', ['morning', 'morning']);
    expect(log).toEqual({ date: '2026-12-16', keys: ['morning'] });
    expect(deliveredFor(log, '2026-12-16')).toEqual(['morning']);
    expect(deliveredFor(log, '2026-12-17')).toEqual([]);
  });
});
