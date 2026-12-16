/**
 * Global search (docs/V2_CONTRACTS.md §F). Local-only over the in-memory store; never calls a
 * server, works offline. Case-insensitive partial matching on words, a cheap typo tolerance
 * (edit distance ≤ 1 for tokens of 5+ characters), date queries ("2026-12-14", "14 dec", "dec",
 * "today", "yesterday"), kind filters, pagination and highlight ranges. User input is matched
 * with indexOf only (never compiled into a RegExp) and capped at 100 characters / 8 terms.
 */
import type { ISODate } from '../data/tables';
import { store } from '../data/store';
import { getSettings, today as todayLocal } from '../data/actions';
import { WORKOUT_TYPES, labelize } from '../data/defaults';
import { addDays } from '../lib/date';
import { fmtDuration, formatINR } from '../lib/util';
import { gitaToQuote, type GitaCurated, type Quote } from './quotes';
import { topicLabel, topicsOf } from './topics';

export type SearchKind = 'expense' | 'weight' | 'workout' | 'book' | 'reading' | 'topic' | 'learning' | 'growth' | 'journal' | 'goal' | 'task' | 'habit' | 'quote';
export interface SearchResult {
  kind: SearchKind;
  id: string;
  title: string;
  subtitle?: string;
  date?: ISODate;
  href: string; // hash route to the record or its module
  match: [number, number][]; // highlighted ranges within title
  /** Title/subtitle carry weight, money or goal numbers: mask when privacy.maskInApp is on (extra). */
  sensitive?: boolean;
}
export interface SearchPage {
  results: SearchResult[];
  total: number;
}
export interface SearchOptions {
  kinds?: SearchKind[];
  limit?: number;
  offset?: number;
  /** Preloaded quotes (general + curated Gita as Quote, bundles are lazy). Custom quotes are always searched. */
  quotes?: (Quote | GitaCurated)[];
  /** Local date for "today" / "yesterday" (default: today in the user's zone). */
  today?: ISODate;
}

export const SEARCH_MAX_QUERY = 100;
export const SEARCH_MAX_TERMS = 8;
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 100;
const KIND_ORDER: SearchKind[] = ['task', 'goal', 'habit', 'expense', 'weight', 'workout', 'book', 'reading', 'topic', 'learning', 'growth', 'journal', 'quote'];
const TYPO_FIELD_MAX = 300;
const NO_QUOTES: Quote[] = [];

/* ─── documents ─── */

interface Field {
  text: string; // lower-cased
  w: number;
  words: string[] | null; // set for short fields → typo tolerance
}
interface Doc {
  kind: SearchKind;
  id: string;
  title: string;
  subtitle?: string;
  date?: ISODate;
  href: string;
  sensitive?: boolean;
  fields: Field[];
  /** Long free text used only to cut a short snippet (journal bodies). */
  body?: string;
}

const WORD_SPLIT = /[^\p{L}\p{N}]+/u;
function field(v: unknown, w: number): Field | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  const text = s.toLowerCase();
  return { text, w, words: text.length <= TYPO_FIELD_MAX ? text.split(WORD_SPLIT).filter((x) => x.length >= 4) : null };
}
const fields = (...xs: (Field | null)[]) => xs.filter((x): x is Field => x !== null);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

function amountStrings(minor: number): string {
  const r = Math.floor(Math.abs(minor) / 100);
  const p = Math.abs(minor) % 100;
  return [String(r), p ? `${r}.${String(p).padStart(2, '0')}` : '', formatINR(minor)].filter(Boolean).join(' ');
}

/** Per-table document cache keyed on the store's stable array identity (+ dependencies). */
const cache = new WeakMap<object, { deps: unknown[]; docs: Doc[] }>();
function cached(rows: object, deps: unknown[], build: () => Doc[]): Doc[] {
  const c = cache.get(rows);
  if (c && c.deps.length === deps.length && c.deps.every((d, i) => Object.is(d, deps[i]))) return c.docs;
  const docs = build();
  cache.set(rows, { deps, docs });
  return docs;
}

function docsFor(kind: SearchKind, quotes: SearchOptions['quotes']): Doc[] {
  switch (kind) {
    case 'expense': {
      const rows = store.all('expenses');
      const cats = store.all('expense_categories');
      return cached(rows, [cats], () => {
        const name = new Map(cats.map((c) => [c.id, c.name]));
        return rows.map((x) => {
          const cat = name.get(x.category_id) ?? '';
          const title = x.merchant?.trim() || cat || 'Expense';
          return {
            kind,
            id: x.id,
            title,
            subtitle: [formatINR(x.amount_minor), cat, x.is_refund ? 'Refund' : ''].filter(Boolean).join(' · '),
            date: x.local_date,
            href: '/m/expenses',
            sensitive: true,
            fields: fields(field(x.merchant, 3), field(cat, 2), field(x.notes, 1), field(amountStrings(x.amount_minor), 2), x.is_refund ? field('refund', 1) : null),
          };
        });
      });
    }
    case 'weight': {
      const rows = store.all('weight_logs');
      return cached(rows, [], () => rows.map((w) => ({ kind, id: w.id, title: `${Number(w.weight_kg)} kg`, subtitle: w.note ? clip(w.note, 60) : undefined, date: w.local_date, href: '/m/weight', sensitive: true, fields: fields(field(`${Number(w.weight_kg)} kg`, 2), field(w.note, 1)) })));
    }
    case 'workout': {
      const rows = store.all('workouts');
      return cached(rows, [], () =>
        rows.map((w) => {
          const type = WORKOUT_TYPES.find((t) => t.id === w.type)?.label ?? labelize(String(w.type));
          return {
            kind,
            id: w.id,
            title: w.title?.trim() || type,
            subtitle: [type, w.duration_min ? fmtDuration(w.duration_min) : ''].filter(Boolean).join(' · '),
            date: w.local_date,
            href: '/m/gym',
            fields: fields(field(w.title, 3), field(type, 2), field(w.notes, 1), field((w.exercises ?? []).map((e) => e.name).join(' · '), 2)),
          };
        }),
      );
    }
    case 'book': {
      const rows = store.all('books');
      return cached(rows, [], () => rows.map((b) => ({ kind, id: b.id, title: b.title, subtitle: [b.author, labelize(b.status)].filter(Boolean).join(' · '), date: b.finish_date ?? b.start_date ?? undefined, href: '/m/reading', fields: fields(field(b.title, 3), field(b.author, 2), field(b.genre, 1), field(b.notes, 1)) })));
    }
    case 'reading': {
      const rows = store.all('reading_sessions');
      const books = store.all('books');
      return cached(rows, [books], () => {
        const title = new Map(books.map((b) => [b.id, b.title]));
        return rows.map((r) => ({ kind, id: r.id, title: title.get(r.book_id) ?? 'Reading session', subtitle: `${r.pages} pages`, date: r.local_date, href: '/m/reading', fields: fields(field(title.get(r.book_id), 2), field(r.note, 1)) }));
      });
    }
    case 'topic': {
      const learning = getSettings().learning;
      return cached(learning, [], () =>
        (['cyber', 'growth'] as const).flatMap((m) =>
          topicsOf(m, learning).map((t) => ({ kind, id: t.id, title: t.name, subtitle: `${m === 'cyber' ? 'Cybersecurity' : 'Self-growth'} topic${t.archived ? ' · archived' : ''}`, href: m === 'cyber' ? '/m/cyber' : '/m/growth', fields: fields(field(t.name, 3)) })),
        ),
      );
    }
    case 'learning': {
      const rows = store.all('learning_logs');
      const learning = getSettings().learning;
      return cached(rows, [learning], () => {
        const topics = topicsOf('cyber', learning);
        return rows.map((l) => {
          const cat = topicLabel('cyber', l.category, topics);
          return { kind, id: l.id, title: l.topic || cat, subtitle: [cat, l.duration_min ? fmtDuration(l.duration_min) : ''].filter(Boolean).join(' · '), date: l.local_date, href: '/m/cyber', fields: fields(field(l.topic, 3), field(cat, 2), field(l.notes, 1), field(l.takeaways, 1), field(l.resources, 1), field(l.practical, 1)) };
        });
      });
    }
    case 'growth': {
      const rows = store.all('growth_logs');
      const learning = getSettings().learning;
      return cached(rows, [learning], () => {
        const topics = topicsOf('growth', learning);
        return rows.map((g) => {
          const cat = topicLabel('growth', g.category, topics);
          return { kind, id: g.id, title: g.activity || cat, subtitle: [cat, g.duration_min ? fmtDuration(g.duration_min) : ''].filter(Boolean).join(' · '), date: g.local_date, href: '/m/growth', fields: fields(field(g.activity, 3), field(cat, 2), field(g.notes, 1), field(g.learned, 1), field(g.reflection, 1), field(g.resources, 1)) };
        });
      });
    }
    case 'journal': {
      const rows = store.all('journal_entries');
      return cached(rows, [], () =>
        rows.map((j) => {
          const body = String(j.body ?? '');
          const firstLine = body.trim().split('\n')[0] ?? '';
          // Only the title or a short first-line excerpt is ever returned, never the body.
          return { kind, id: j.id, title: j.title?.trim() || clip(firstLine, 40) || 'Journal entry', date: j.local_date, href: '/m/journal', body, fields: fields(field(j.title, 3), { text: body.toLowerCase(), w: 1, words: null }, field((j.tags ?? []).join(' '), 2)) };
        }),
      );
    }
    case 'goal': {
      const rows = store.all('goals');
      return cached(rows, [], () => rows.map((g) => ({ kind, id: g.id, title: g.title, subtitle: [labelize(g.status), g.target_date ? `due ${g.target_date}` : ''].filter(Boolean).join(' · '), date: g.target_date ?? undefined, href: '/m/goals', fields: fields(field(g.title, 3), field(g.notes, 1), field((g.milestones ?? []).map((m) => m.title).join(' · '), 1)) })));
    }
    case 'task': {
      const rows = store.all('tasks');
      return cached(rows, [], () => rows.map((t) => ({ kind, id: t.id, title: t.title, subtitle: t.completed_at ? 'Done' : t.due_date ? `Due ${t.due_date}` : undefined, date: t.due_date ?? undefined, href: '/m/tasks', fields: fields(field(t.title, 3), field(t.notes, 1), field((t.subtasks ?? []).map((x) => x.title).join(' · '), 1)) })));
    }
    case 'habit': {
      const rows = store.all('habits');
      return cached(rows, [], () => rows.map((h) => ({ kind, id: h.id, title: h.name, subtitle: h.archived ? 'Archived' : undefined, href: '/m/habits', fields: fields(field(h.name, 3), field(h.unit, 1)) })));
    }
    case 'quote': {
      const custom = getSettings().quotes.custom;
      const list = quotes ?? NO_QUOTES;
      return cached(custom, [list], () => {
        const out: Doc[] = [];
        const seen = new Set<string>();
        const add = (q: Quote) => {
          if (!q || typeof q.t !== 'string' || seen.has(q.id)) return;
          seen.add(q.id);
          const isGita = q.c === 'gita' || q.id.startsWith('g:');
          out.push({ kind, id: q.id, title: q.t, subtitle: q.ref ? `Bhagavad Gita · ${q.ref}` : q.custom ? 'Your quote' : labelize(q.c), href: isGita ? `/m/gita/${q.id.slice(2)}` : '/m/wisdom', fields: fields(field(q.t, 2), field(q.ref, 1), field(labelize(q.c || ''), 1)) });
        };
        for (const c of custom) if (c && c.t) add({ id: c.id, t: c.t, c: c.c || 'custom', custom: true });
        for (const q of list) add('essence' in q ? gitaToQuote(q) : q);
        return out;
      });
    }
  }
}

/* ─── query parsing ─── */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTHS_LONG = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function monthOf(tok: string): number | null {
  const i = MONTHS.indexOf(tok);
  if (i >= 0) return i + 1;
  const j = MONTHS_LONG.indexOf(tok);
  if (j >= 0) return j + 1;
  if (tok === 'sept') return 9;
  return null;
}
const isDay = (t: string) => /^\d{1,2}$/.test(t) && Number(t) >= 1 && Number(t) <= 31;
const isYear = (t: string) => /^\d{4}$/.test(t) && Number(t) >= 2000 && Number(t) <= 2100;
const pad2 = (n: number) => String(n).padStart(2, '0');

interface Term {
  text: string; // lower-cased literal for text matching ('' for pure date terms)
  date?: (d: ISODate) => boolean;
  /** A date term that may also match as text (e.g. "dec" in "decaf"). */
  textToo?: boolean;
  fuzzy: boolean;
}

export function parseQuery(query: string, today: ISODate): Term[] {
  const raw = String(query ?? '').slice(0, SEARCH_MAX_QUERY).toLowerCase().trim();
  if (!raw) return [];
  const toks = raw.split(/\s+/).filter(Boolean);
  const terms: Term[] = [];
  for (let i = 0; i < toks.length && terms.length < SEARCH_MAX_TERMS; i++) {
    const t = toks[i];
    const n1 = toks[i + 1];
    const n2 = toks[i + 2];
    let m: RegExpExecArray | null;
    if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) {
      const iso = `${m[1]}-${m[2]}-${m[3]}`;
      terms.push({ text: t, date: (d) => d === iso, fuzzy: false });
    } else if ((m = /^(\d{4})-(\d{2})$/.exec(t))) {
      const pre = `${m[1]}-${m[2]}`;
      terms.push({ text: t, date: (d) => d.startsWith(pre), fuzzy: false });
    } else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t))) {
      const iso = `${m[3]}-${pad2(Number(m[2]))}-${pad2(Number(m[1]))}`; // dd/mm/yyyy
      terms.push({ text: t, date: (d) => d === iso, fuzzy: false });
    } else if (t === 'today' || t === 'yesterday' || t === 'tomorrow') {
      const iso = t === 'today' ? today : addDays(today, t === 'yesterday' ? -1 : 1);
      terms.push({ text: t, date: (d) => d === iso, textToo: true, fuzzy: false });
    } else if (isDay(t) && n1 && monthOf(n1)) {
      // "14 dec" [2026]
      const md = `-${pad2(monthOf(n1)!)}-${pad2(Number(t))}`;
      const y = n2 && isYear(n2) ? n2 : null;
      terms.push({ text: `${t} ${n1}`, date: (d) => d.endsWith(md) && (!y || d.startsWith(y)), fuzzy: false });
      i += y ? 2 : 1;
    } else if (monthOf(t) && n1 && isDay(n1)) {
      // "dec 14" [2026]
      const md = `-${pad2(monthOf(t)!)}-${pad2(Number(n1))}`;
      const y = n2 && isYear(n2) ? n2 : null;
      terms.push({ text: `${t} ${n1}`, date: (d) => d.endsWith(md) && (!y || d.startsWith(y)), fuzzy: false });
      i += y ? 2 : 1;
    } else if (monthOf(t) && n1 && isYear(n1)) {
      const pre = `${n1}-${pad2(monthOf(t)!)}`;
      terms.push({ text: `${t} ${n1}`, date: (d) => d.startsWith(pre), fuzzy: false });
      i += 1;
    } else if (monthOf(t)) {
      const mm = `-${pad2(monthOf(t)!)}-`;
      terms.push({ text: t, date: (d) => d.slice(4, 8) === mm, textToo: true, fuzzy: false });
    } else {
      terms.push({ text: t, fuzzy: t.length >= 5 });
    }
  }
  return terms;
}

/** Levenshtein distance ≤ 1, linear time. */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (la > lb) i++;
    else if (lb > la) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (la - i) + (lb - j) <= 1;
}

/** Best score of a term on a document; 0 = no match. Also reports a typo word for highlighting. */
function termScore(doc: Doc, term: Term): { score: number; typoWord: string | null } {
  let best = 0;
  let typoWord: string | null = null;
  if (term.date && doc.date && term.date(doc.date)) best = 2;
  if (term.date && !term.textToo) return { score: best, typoWord };
  for (const f of doc.fields) {
    const pos = f.text.indexOf(term.text);
    if (pos >= 0) {
      const start = pos === 0 || WORD_SPLIT.test(f.text[pos - 1]);
      const endPos = pos + term.text.length;
      const whole = start && (endPos === f.text.length || WORD_SPLIT.test(f.text[endPos]));
      best = Math.max(best, f.w * (whole ? 3 : start ? 2 : 1));
    } else if (term.fuzzy && f.words && best === 0) {
      const w = f.words.find((x) => withinOneEdit(x, term.text));
      if (w) {
        best = Math.max(best, f.w * 0.5);
        typoWord = w;
      }
    }
  }
  return { score: best, typoWord };
}

function highlight(title: string, terms: Term[], typoWords: string[]): [number, number][] {
  const lower = title.toLowerCase();
  if (lower.length !== title.length) return []; // case-folding changed length: skip rather than mis-highlight
  const ranges: [number, number][] = [];
  const needles = [...terms.filter((t) => t.text && (!t.date || t.textToo)).map((t) => t.text), ...typoWords];
  for (const n of needles) {
    if (!n) continue;
    let from = 0;
    let guard = 0;
    while (guard++ < 50) {
      const p = lower.indexOf(n, from);
      if (p < 0) break;
      ranges.push([p, p + n.length]);
      from = p + n.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

function snippet(body: string, terms: Term[]): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  const lower = flat.toLowerCase();
  let pos = -1;
  for (const t of terms) {
    if (!t.text || (t.date && !t.textToo)) continue;
    const p = lower.indexOf(t.text);
    if (p >= 0 && (pos < 0 || p < pos)) pos = p;
  }
  if (pos < 0) return clip(flat, 60);
  const start = Math.max(0, pos - 25);
  const s = flat.slice(start, start + 70);
  return `${start > 0 ? '…' : ''}${s}${start + 70 < flat.length ? '…' : ''}`;
}

export function searchAll(query: string, opts: SearchOptions = {}): SearchPage {
  const today = opts.today ?? todayLocal();
  const terms = parseQuery(query, today);
  if (!terms.length) return { results: [], total: 0 };
  const kinds = opts.kinds?.length ? KIND_ORDER.filter((k) => opts.kinds!.includes(k)) : KIND_ORDER;
  const hits: { doc: Doc; score: number; typo: string[] }[] = [];
  for (const kind of kinds) {
    for (const doc of docsFor(kind, opts.quotes)) {
      let total = 0;
      const typo: string[] = [];
      let ok = true;
      for (const t of terms) {
        const r = termScore(doc, t);
        if (r.score <= 0) {
          ok = false;
          break;
        }
        total += r.score;
        if (r.typoWord) typo.push(r.typoWord);
      }
      if (ok) hits.push({ doc, score: total, typo });
    }
  }
  const kindRank = new Map(KIND_ORDER.map((k, i) => [k, i]));
  hits.sort((a, b) => b.score - a.score || (b.doc.date ?? '').localeCompare(a.doc.date ?? '') || kindRank.get(a.doc.kind)! - kindRank.get(b.doc.kind)! || (a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0));
  const limit = Math.max(1, Math.min(SEARCH_MAX_LIMIT, Math.floor(Number(opts.limit) || SEARCH_DEFAULT_LIMIT)));
  const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));
  const results = hits.slice(offset, offset + limit).map(({ doc, typo }) => {
    const r: SearchResult = { kind: doc.kind, id: doc.id, title: doc.title, href: doc.href, match: highlight(doc.title, terms, typo) };
    const sub = doc.kind === 'journal' ? snippet(doc.body ?? '', terms) : doc.subtitle;
    if (sub) r.subtitle = sub;
    if (doc.date) r.date = doc.date;
    if (doc.sensitive) r.sensitive = true;
    return r;
  });
  return { results, total: hits.length };
}
