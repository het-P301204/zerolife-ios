/**
 * Quote engine: offline bundles, mode-based pools, quote-of-the-day and a persistent
 * shuffle bag (no repeats until the selected pool has cycled).
 */
import type { QuoteMode, SettingsData } from '../data/tables';
import { hashString, seededShuffle } from '../lib/util';

export interface Quote {
  id: string;
  t: string;
  c: string;
  ref?: string; // gita reference
  paraphrase?: boolean;
  custom?: boolean;
}

export interface GitaCurated {
  id: string;
  ch: number;
  v: number;
  cats: string[];
  essence: string;
  interp: { en: string; hi: string; gu: string };
}
export interface GitaVerse {
  ch: number;
  v: number;
  sa: string;
  tr: string;
  en: string;
  cats: string[];
  curated: boolean;
}
export interface GitaChapter {
  ch: number;
  name?: string;
  nameTr?: string;
  nameEn?: string;
  verses: number;
}
export interface GitaBundle {
  version: string;
  source: string;
  chapters: GitaChapter[];
  verses: GitaVerse[];
}

let quotesP: Promise<{ version: string; quotes: Quote[] }> | null = null;
let curatedP: Promise<GitaCurated[]> | null = null;
let gitaP: Promise<GitaBundle> | null = null;

export const loadQuotes = () => (quotesP ??= import('../content/quotes.json').then((m) => m.default as { version: string; quotes: Quote[] }));
export const loadCurated = () => (curatedP ??= import('../content/gita-curated.json').then((m) => m.default as GitaCurated[]));
export const loadGita = () => (gitaP ??= import('../content/gita.json').then((m) => m.default as unknown as GitaBundle));

export function gitaToQuote(g: GitaCurated): Quote {
  return { id: g.id, t: g.essence, c: 'gita', ref: `Chapter ${g.ch} · Verse ${g.v}`, paraphrase: true };
}

const GYM_DISCIPLINE = new Set(['gym_fitness', 'discipline', 'consistency']);
const GITA_DISCIPLINE = new Set(['discipline', 'self_control', 'focus_on_actions', 'consistency']);

export function buildPool(mode: QuoteMode, prefs: SettingsData['quotes'], general: Quote[], gita: GitaCurated[]): Quote[] {
  const hidden = new Set(prefs.hidden);
  const custom: Quote[] = prefs.custom.map((q) => ({ id: q.id, t: q.t, c: q.c || 'custom', custom: true }));
  let pool: Quote[];
  switch (mode) {
    case 'general':
      pool = [...general, ...custom];
      break;
    case 'gita':
      pool = gita.map(gitaToQuote);
      break;
    case 'gym_discipline':
      pool = [...general.filter((q) => GYM_DISCIPLINE.has(q.c)), ...gita.filter((g) => g.cats.some((c) => GITA_DISCIPLINE.has(c))).map(gitaToQuote)];
      break;
    case 'custom': {
      const cats = new Set(prefs.categories);
      pool = [...general.filter((q) => cats.has(q.c)), ...(cats.has('gita') ? gita.map(gitaToQuote) : []), ...custom];
      if (!pool.length) pool = [...general, ...custom];
      break;
    }
    default:
      pool = [...general, ...gita.map(gitaToQuote), ...custom];
  }
  return pool.filter((q) => !hidden.has(q.id));
}

/** Same quote all day for a given date and pool (deterministic). */
export function quoteOfDay(pool: Quote[], date: string): Quote | null {
  if (!pool.length) return null;
  return pool[hashString(`qotd:${date}`) % pool.length];
}

/* ─── persistent shuffle bag (per device; history syncs separately) ─── */
interface BagState {
  key: string; // pool signature
  seed: number;
  cycle: number;
  pos: number;
}
const BAG_KEY = 'zerolife.quoteBag.v1';

function poolSignature(pool: Quote[]) {
  return `${pool.length}:${hashString(pool.map((q) => q.id).join('|'))}`;
}

export function nextFromBag(pool: Quote[], storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): Quote | null {
  if (!pool.length) return null;
  const sig = poolSignature(pool);
  let st: BagState | null;
  try {
    st = JSON.parse(storage.getItem(BAG_KEY) ?? 'null');
  } catch {
    st = null;
  }
  if (!st || st.key !== sig) st = { key: sig, seed: (Math.random() * 2 ** 31) >>> 0, cycle: 0, pos: 0 };
  if (st.pos >= pool.length) {
    st.cycle++;
    st.pos = 0;
  }
  const order = seededShuffle(
    pool.map((_, i) => i),
    st.seed + st.cycle * 7919,
  );
  const q = pool[order[st.pos]];
  st.pos++;
  storage.setItem(BAG_KEY, JSON.stringify(st));
  return q;
}

export const CATEGORY_LABEL: Record<string, string> = {
  gym_fitness: 'Gym & Fitness',
  discipline: 'Discipline',
  consistency: 'Consistency',
  life_purpose: 'Life & Purpose',
  success_ambition: 'Success',
  productivity_focus: 'Focus',
  self_improvement: 'Self-Improvement',
  mental_strength: 'Mental Strength',
  patience_resilience: 'Resilience',
  confidence_courage: 'Courage',
  gita: 'Bhagavad Gita',
  custom: 'Personal',
};
