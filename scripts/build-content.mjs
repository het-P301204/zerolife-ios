#!/usr/bin/env node
/**
 * Builds versioned content bundles from content-src/:
 *   src/content/quotes.json        — de-duplicated general quotes [{id,t,c}]
 *   src/content/gita.json          — chapters + 701 verses (sa, tr, en) + per-verse categories
 *   src/content/gita-curated.json  — curated life verses with paraphrase + interpretations (en/hi/gu)
 *   src/content/wisdom-tags.json   — ZeroWisdom tag map, copied from content-src/wisdom-tags.json
 *   public/widget/quotes.json      — compact pack for the Scriptable widget (includes `tagMap`)
 *   docs/CONTENT_REPORT.md         — counts, de-duplication and coverage report
 * Fails (exit 1) if minimum counts are not met.
 */
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'content-src');
const MIN = {
  gym_fitness: 250,
  discipline: 250,
  consistency: 250,
  life_purpose: 250,
  success_ambition: 200,
  productivity_focus: 200,
  self_improvement: 200,
  mental_strength: 150,
  patience_resilience: 150,
  confidence_courage: 100,
};
const STOP = new Set('a an the and or but of to in on at for is are was be it its you your yours we our i me my is it this that with as by from not no do does did one more than then so if when what who who will can just'.split(' '));

const norm = (t) => t.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const words = (t) => new Set(norm(t).split(' ').filter((w) => w && !STOP.has(w)));
function jaccard(a, b) {
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  const u = a.size + b.size - inter;
  return u ? inter / u : 0;
}
function fnv(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
const readJSON = (p) => JSON.parse(readFileSync(p, 'utf8'));

/* ─── quotes ─── */
const qdir = join(src, 'quotes');
const raw = [];
for (const f of readdirSync(qdir).filter((f) => f.endsWith('.json')).sort()) {
  for (const q of readJSON(join(qdir, f))) raw.push({ t: String(q.t).trim().replace(/\s+/g, ' '), c: q.c });
}
const kept = [];
const removed = { exact: 0, near: 0, length: 0 };
const seen = new Set();
const nearPairs = [];
for (const q of raw) {
  const n = norm(q.t);
  if (q.t.length > 140 || q.t.split(/\s+/).length < 5) {
    removed.length++;
    continue;
  }
  if (seen.has(n)) {
    removed.exact++;
    continue;
  }
  const w = words(q.t);
  const dup = kept.find((k) => w.size >= 3 && jaccard(w, k.w) >= 0.6);
  if (dup) {
    removed.near++;
    nearPairs.push([q.t, dup.t]);
    continue;
  }
  seen.add(n);
  kept.push({ ...q, w, n });
}
const quotes = kept.map((q) => ({ id: `q_${fnv(q.n)}`, t: q.t, c: q.c }));
const ids = new Set(quotes.map((q) => q.id));
if (ids.size !== quotes.length) throw new Error('quote id collision');
const counts = {};
for (const q of quotes) counts[q.c] = (counts[q.c] ?? 0) + 1;
const failures = Object.entries(MIN).filter(([c, n]) => (counts[c] ?? 0) < n);

/* ─── gita ─── */
const gdir = join(src, 'gita');
const verses = readJSON(join(gdir, 'verses.json'));
const chapters = readJSON(join(gdir, 'chapters.json'));
const curated = readJSON(join(gdir, 'curated.json'));
const curatedMap = new Map(curated.map((c) => [`${c.ch}.${c.v}`, c]));
// Chapter themes label verses that are not individually curated (shown as "Chapter theme").
const CHAPTER_THEMES = {
  1: ['emotional_balance'],
  2: ['mental_strength', 'focus_on_actions'],
  3: ['karma', 'responsibility'],
  4: ['personal_growth', 'karma'],
  5: ['detachment', 'inner_peace'],
  6: ['discipline', 'self_control'],
  7: ['self_awareness'],
  8: ['purpose'],
  9: ['humility'],
  10: ['self_awareness'],
  11: ['humility', 'overcoming_fear'],
  12: ['emotional_balance', 'patience'],
  13: ['self_awareness'],
  14: ['personal_growth'],
  15: ['purpose'],
  16: ['self_control', 'courage'],
  17: ['discipline'],
  18: ['responsibility', 'decision_making'],
};
const gita = {
  version: '1',
  source: 'gita/gita (Unlicense) @ c6fce39 — Sanskrit & transliteration; English: Swami Sivananda (public domain in India). See content-src/gita/SOURCES.md',
  chapters,
  verses: verses.map((v) => {
    const c = curatedMap.get(`${v.ch}.${v.v}`);
    return { ch: v.ch, v: v.v, sa: v.sa, tr: v.tr, en: v.en, cats: c ? c.cats : CHAPTER_THEMES[v.ch] ?? [], curated: Boolean(c) };
  }),
};
const gitaCurated = curated.map((c) => ({ id: `g:${c.ch}.${c.v}`, ch: c.ch, v: c.v, cats: c.cats, essence: c.essence, interp: c.interp }));

/* ─── ZeroWisdom tag map (docs/V2_CONTRACTS.md §B): one source, copied to the app and the widget ─── */
const TAGS = ['missed_gym', 'repeat_missed_gym', 'gym_target_met', 'short_sleep', 'late_bedtime', 'missed_walk', 'missed_reading', 'missed_cyber', 'missed_growth', 'over_budget', 'many_missed', 'all_done', 'long_streak', 'rest_day', 'goal_achieved', 'normal'];
const tagMapRaw = readJSON(join(src, 'wisdom-tags.json'));
const tagMap = {};
for (const t of TAGS) {
  const e = tagMapRaw[t];
  const ok = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (!e || !ok(e.quote) || !ok(e.gita)) throw new Error(`wisdom-tags.json: "${t}" needs { quote: string[], gita: string[] }`);
  tagMap[t] = { quote: e.quote, gita: e.gita };
}
const unknownTags = Object.keys(tagMapRaw).filter((t) => !TAGS.includes(t));
if (unknownTags.length) throw new Error(`wisdom-tags.json: unknown tags ${unknownTags.join(', ')}`);
const gitaCats = new Set(curated.flatMap((c) => c.cats));
for (const [t, e] of Object.entries(tagMap)) {
  for (const c of e.quote) if (!counts[c]) console.warn(`wisdom-tags: ${t} → quote category "${c}" has no quotes yet`);
  for (const c of e.gita) if (!gitaCats.has(c)) console.warn(`wisdom-tags: ${t} → gita category "${c}" has no curated verse`);
}

/* ─── widget pack ─── */
const version = `${new Date().toISOString().slice(0, 10)}-${fnv(JSON.stringify(quotes.map((q) => q.id)) + gitaCurated.length)}`;
const pack = {
  version,
  quotes: quotes.map(({ id, t, c }) => ({ id, t, c })),
  gita: gitaCurated.map((g) => ({ id: g.id, t: g.essence, ref: `Chapter ${g.ch} · Verse ${g.v}`, cats: g.cats })),
  tagMap,
};

/* ─── write ─── */
mkdirSync(join(root, 'src/content'), { recursive: true });
mkdirSync(join(root, 'public/widget'), { recursive: true });
writeFileSync(join(root, 'src/content/quotes.json'), JSON.stringify({ version, quotes }));
writeFileSync(join(root, 'src/content/gita.json'), JSON.stringify(gita));
writeFileSync(join(root, 'src/content/gita-curated.json'), JSON.stringify(gitaCurated));
writeFileSync(join(root, 'src/content/wisdom-tags.json'), JSON.stringify(tagMap, null, 2) + '\n');
writeFileSync(join(root, 'public/widget/quotes.json'), JSON.stringify(pack));
if (existsSync(join(root, 'widget/ZeroLife.js'))) writeFileSync(join(root, 'public/widget/ZeroLife.js'), readFileSync(join(root, 'widget/ZeroLife.js')));

const perCh = {};
for (const v of verses) perCh[v.ch] = (perCh[v.ch] ?? 0) + 1;
const report = `# ZeroLife content report

Generated by \`npm run content\` (scripts/build-content.mjs). Pack version \`${version}\`.

## General motivational quotes

All quotes are original ZeroLife lines written for this app (no third-party attributions).
Source files: \`content-src/quotes/*.json\`.

| Category | Bundled | Minimum |
|---|---:|---:|
${Object.keys(MIN)
  .map((c) => `| ${c} | ${counts[c] ?? 0} | ${MIN[c]} |`)
  .join('\n')}
| **Total** | **${quotes.length}** | **2000** |

De-duplication over ${raw.length} source lines: ${removed.exact} exact duplicates, ${removed.near} near-duplicates
(Jaccard ≥ 0.6 on content words, cross-category), ${removed.length} outside length bounds removed.

## Bhagavad Gita

- Verses bundled: **${verses.length}** across ${chapters.length} chapters
  (${Object.entries(perCh)
    .map(([c, n]) => `${c}: ${n}`)
    .join(', ')}).
  The source edition numbers chapter 13 with 35 verses (it includes Arjuna's opening question as 13.1),
  giving 701 rather than the commonly cited 700; numbering follows the source exactly.
- Sanskrit (Devanagari): ${verses.filter((v) => v.sa).length}/${verses.length}. Transliteration: ${verses.filter((v) => v.tr).length}/${verses.length}.
- English translation (Swami Sivananda): ${verses.filter((v) => v.en).length}/${verses.length}.
- Hindi / Gujarati verse translations: **not bundled** (no licensed source found). Hindi and Gujarati appear only
  as clearly labelled *ZeroLife interpretations* for ${gitaCurated.length} curated verses.
- Curated life-wisdom verses: ${gitaCurated.length} (paraphrased widget lines are labelled "Paraphrase").
- Non-curated verses carry chapter-theme categories, labelled as such in the app.

Combined library: **${quotes.length + verses.length}** quotes and verses.

Full provenance and licensing: \`content-src/gita/SOURCES.md\`.
${failures.length ? `\n## ❌ Minimums not met\n${failures.map(([c, n]) => `- ${c}: ${counts[c] ?? 0} < ${n}`).join('\n')}\n` : ''}`;
writeFileSync(join(root, 'docs/CONTENT_REPORT.md'), report);

console.log(`quotes: ${quotes.length} (removed exact ${removed.exact}, near ${removed.near}, length ${removed.length}); gita verses: ${verses.length}; curated: ${gitaCurated.length}`);
console.log(Object.entries(counts).map(([c, n]) => `${c}=${n}`).join(' '));
if (process.argv.includes('--near')) for (const [a, b] of nearPairs.slice(0, 40)) console.log(`~ ${a}\n  ${b}`);
if (failures.length) {
  console.error('Minimum quote counts not met:', failures);
  process.exit(1);
}
