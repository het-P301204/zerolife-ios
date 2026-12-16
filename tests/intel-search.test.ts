import { describe, it, expect, beforeAll } from 'vitest';
import { store } from '../src/data/store';
import { searchAll, parseQuery, withinOneEdit, SEARCH_MAX_TERMS } from '../src/domain/search';
import type { GitaCurated, Quote } from '../src/domain/quotes';

const TODAY = '2026-12-16';
const body = 'Long morning. ' + 'Filler words about nothing in particular. '.repeat(40) + 'I finally fixed the router config and felt calm. ' + 'More filler. '.repeat(40);

beforeAll(() => {
  store.put('expense_categories', { id: 'cat_food', name: 'Food', icon: 'utensils', color: '#fff', sort: 0, archived: false });
  store.put('expenses', { id: 'ex1', local_date: '2026-12-14', amount_minor: 25000, currency: 'INR', category_id: 'cat_food', merchant: 'Coffee House', payment_method: 'upi', notes: 'cappuccino with Riya', receipt_attachment_id: null, recurring_id: null, is_refund: false });
  store.put('expenses', { id: 'ex2', local_date: TODAY, amount_minor: 9900, currency: 'INR', category_id: 'cat_food', merchant: 'Grocer', payment_method: 'cash', notes: null, receipt_attachment_id: null, recurring_id: null, is_refund: true });
  store.put('weight_logs', { id: 'w1', local_date: '2026-12-15', weight_kg: 79.4, note: 'after travel' });
  store.put('journal_entries', { id: 'j1', local_date: '2026-12-15', title: null, body, mood: 4, gratitude: [], achievements: [], tags: ['work', 'homelab'] });
  store.put('books', { id: 'bk1', title: 'Atomic Habits', author: 'James Clear', genre: 'self-help', total_pages: 320, current_page: 130, status: 'reading', start_date: '2026-12-01', finish_date: null, rating: null, notes: null, cover_url: null, cover_attachment_id: null, passages: [], sort: 0 });
  store.put('tasks', { id: 'tk_cpp', title: 'Learn C++ templates (part 2)', notes: null, priority: 2, due_date: TODAY, recurrence: 'none', subtasks: [], reminder_at: null, completed_at: null });
  for (let i = 0; i < 25; i++) store.put('tasks', { id: `tk_${String(i).padStart(2, '0')}`, title: `Weekly chore ${i}`, notes: null, priority: 3, due_date: null, recurrence: 'none', subtasks: [], reminder_at: null, completed_at: null });
  store.put('learning_logs', { id: 'll1', local_date: '2026-12-10', topic: 'OWASP top ten', category: 't_cyber_web_application_security', duration_min: 45, resources: null, notes: 'XSS and CSRF', takeaways: null, practical: null, status: 'completed' });
  store.put('goals', { id: 'g1', title: 'Pass ISO 27001 lead auditor', horizon: 'long', type: 'checklist', start_value: null, target_value: null, current_value: null, unit: null, target_date: '2027-03-01', milestones: [], status: 'active', notes: null });
  store.put('habits', { id: 'h1', name: 'Pushups', icon: 'dumbbell', color: '#fff', days: [1, 2, 3], target_value: 20, unit: 'reps', reminder_time: null, archived: false, sort: 0 });
});

describe('global search', () => {
  it('partial and case-insensitive', () => {
    expect(searchAll('coff', { today: TODAY }).results[0]).toMatchObject({ kind: 'expense', id: 'ex1', title: 'Coffee House' });
    expect(searchAll('COFFEE hOuSe', { today: TODAY }).results.map((r) => r.id)).toEqual(['ex1']);
    expect(searchAll('atomic', { today: TODAY }).results[0].kind).toBe('book');
  });
  it('searches category name, notes and amount', () => {
    expect(searchAll('food', { today: TODAY, kinds: ['expense'] }).total).toBe(2);
    expect(searchAll('cappuccino', { today: TODAY }).results[0].id).toBe('ex1');
    expect(searchAll('250', { today: TODAY, kinds: ['expense'] }).results[0].id).toBe('ex1');
    expect(searchAll('refund', { today: TODAY }).results[0].id).toBe('ex2');
  });
  it('tolerates one typo in longer words', () => {
    expect(searchAll('cofee', { today: TODAY }).results.map((r) => r.id)).toContain('ex1');
    expect(searchAll('habbits', { today: TODAY }).results.map((r) => r.id)).toContain('bk1');
    expect(searchAll('cofe', { today: TODAY }).total).toBe(0); // < 5 chars: no fuzzy, no substring
    expect(withinOneEdit('coffee', 'cofee')).toBe(true);
    expect(withinOneEdit('coffee', 'cafe')).toBe(false);
  });
  it('kind filters', () => {
    const r = searchAll('e', { today: TODAY, kinds: ['task'], limit: 100 });
    expect(r.results.every((x) => x.kind === 'task')).toBe(true);
    expect(r.total).toBe(26);
  });
  it('date queries', () => {
    expect(searchAll('2026-12-14', { today: TODAY }).results.map((r) => r.id)).toEqual(['ex1']);
    expect(searchAll('14 dec', { today: TODAY }).results.map((r) => r.id)).toEqual(['ex1']);
    expect(searchAll('dec 14 2026', { today: TODAY }).results.map((r) => r.id)).toEqual(['ex1']);
    expect(searchAll('14/12/2026', { today: TODAY }).results.map((r) => r.id)).toEqual(['ex1']);
    const today = searchAll('today', { today: TODAY }).results.map((r) => r.id);
    expect(today).toEqual(expect.arrayContaining(['ex2', 'tk_cpp']));
    expect(searchAll('yesterday', { today: TODAY }).results.map((r) => r.id)).toEqual(expect.arrayContaining(['w1', 'j1']));
    const dec = searchAll('dec', { today: TODAY, limit: 100 }).results.map((r) => r.id);
    expect(dec).toEqual(expect.arrayContaining(['ex1', 'ex2', 'w1', 'll1']));
    expect(dec).not.toContain('g1'); // due in March
    expect(searchAll('food dec 14', { today: TODAY }).results.map((r) => r.id)).toEqual(['ex1']);
  });
  it('journal returns only a short snippet around the match', () => {
    const [r] = searchAll('router', { today: TODAY, kinds: ['journal'] }).results;
    expect(r.id).toBe('j1');
    expect(r.subtitle!.length).toBeLessThanOrEqual(72);
    expect(r.subtitle).toContain('router');
    expect(r.title.length).toBeLessThanOrEqual(40);
    expect(searchAll('homelab', { today: TODAY }).results[0].id).toBe('j1');
  });
  it('learning logs resolve topic ids to names', () => {
    const [r] = searchAll('web application', { today: TODAY }).results.filter((x) => x.kind === 'learning');
    expect(r.subtitle).toContain('Web application security');
    expect(searchAll('xss', { today: TODAY }).results[0].id).toBe('ll1');
    expect(searchAll('grc', { today: TODAY, kinds: ['topic'] }).results[0]).toMatchObject({ id: 't_cyber_grc', href: '/m/cyber' });
  });
  it('highlight ranges point into the title', () => {
    const [r] = searchAll('house', { today: TODAY }).results;
    expect(r.match).toEqual([[7, 12]]);
    expect(r.title.slice(...r.match[0])).toBe('House');
    expect(r.sensitive).toBe(true);
  });
  it('special characters are matched literally and never throw', () => {
    expect(searchAll('c++', { today: TODAY }).results[0].id).toBe('tk_cpp');
    expect(searchAll('(part', { today: TODAY }).results[0].id).toBe('tk_cpp');
    for (const q of ['(.*+?[', '\\', '$^|{}', '[a-z]+', '%00', '\u0000', '🙂', ')(']) expect(() => searchAll(q, { today: TODAY })).not.toThrow();
    expect(searchAll('.*', { today: TODAY }).total).toBe(0);
  });
  it('empty input and no matches give empty pages', () => {
    expect(searchAll('', { today: TODAY })).toEqual({ results: [], total: 0 });
    expect(searchAll('   ', { today: TODAY })).toEqual({ results: [], total: 0 });
    expect(searchAll('zzqqxxnothing', { today: TODAY })).toEqual({ results: [], total: 0 });
  });
  it('long input is bounded', () => {
    const long = 'chore '.repeat(5000);
    const t0 = Date.now();
    const r = searchAll(long, { today: TODAY });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(parseQuery(long, TODAY).length).toBeLessThanOrEqual(SEARCH_MAX_TERMS);
    expect(r.total).toBe(25);
  });
  it('pagination is stable and complete', () => {
    const pages = [0, 10, 20].map((offset) => searchAll('chore', { today: TODAY, limit: 10, offset }));
    expect(pages.map((p) => p.results.length)).toEqual([10, 10, 5]);
    expect(pages.every((p) => p.total === 25)).toBe(true);
    const ids = pages.flatMap((p) => p.results.map((r) => r.id));
    expect(new Set(ids).size).toBe(25);
    expect(searchAll('chore', { today: TODAY, limit: 10, offset: 10 }).results.map((r) => r.id)).toEqual(pages[1].results.map((r) => r.id));
    expect(searchAll('chore', { today: TODAY, limit: 9999 }).results.length).toBe(25);
    expect(searchAll('chore', { today: TODAY, offset: 999 }).results).toEqual([]);
  });
  it('quotes: custom always, general and Gita when preloaded', () => {
    const general: Quote[] = [{ id: 'q_a', t: 'Discipline is remembering what you want.', c: 'discipline' }];
    const gita: GitaCurated[] = [{ id: 'g:2.47', ch: 2, v: 47, cats: [], essence: 'You have a right to action, not to its fruits.', interp: { en: '', hi: '', gu: '' } }];
    expect(searchAll('remembering', { today: TODAY }).total).toBe(0);
    expect(searchAll('remembering', { today: TODAY, quotes: general }).results[0]).toMatchObject({ kind: 'quote', id: 'q_a', href: '/m/wisdom' });
    expect(searchAll('fruits', { today: TODAY, quotes: [...general, ...gita] }).results[0]).toMatchObject({ id: 'g:2.47', href: '/m/gita/2.47', subtitle: 'Bhagavad Gita · Chapter 2 · Verse 47' });
  });
  it('ranking prefers whole-word title matches and is deterministic', () => {
    const a = searchAll('chore 1', { today: TODAY, limit: 100 }).results.map((r) => r.id);
    const b = searchAll('chore 1', { today: TODAY, limit: 100 }).results.map((r) => r.id);
    expect(a).toEqual(b);
    expect(a[0]).toBe('tk_01');
  });
});
