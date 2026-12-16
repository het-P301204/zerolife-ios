// Usage: node validate-gita-src.mjs <gitaDir>   (dir containing verses.json, chapters.json, curated.json)
import fs from 'node:fs'; import path from 'node:path';
const d = process.argv[2]; const R = f => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
const verses = R('verses.json'), chapters = R('chapters.json'), curated = R('curated.json');
const errs = []; const e = m => errs.push(m);
const CATS = 'karma discipline consistency self_control courage inner_peace detachment responsibility purpose mental_strength emotional_balance patience personal_growth decision_making overcoming_fear focus_on_actions handling_failure humility self_awareness'.split(' ');
const keys = new Set();
for (const v of verses) { const k = v.ch + '.' + v.v; if (keys.has(k)) e('dup ' + k); keys.add(k);
  for (const f of ['sa', 'tr', 'en', 'enBy']) if (typeof v[f] !== 'string' || !v[f].trim()) e('empty ' + f + ' ' + k); }
const total = chapters.reduce((s, c) => s + c.verses, 0);
if (verses.length !== total) e(`verses ${verses.length} != chapters sum ${total}`);
for (const c of chapters) { const n = verses.filter(v => v.ch === c.ch).length; if (n !== c.verses) e(`ch ${c.ch}: ${n} != ${c.verses}`);
  for (let i = 1; i <= c.verses; i++) if (!keys.has(c.ch + '.' + i)) e('missing ' + c.ch + '.' + i); }
const cc = Object.fromEntries(CATS.map(c => [c, 0])); const ck = new Set();
for (const x of curated) { const k = x.ch + '.' + x.v; if (!keys.has(k)) e('curated missing verse ' + k); if (ck.has(k)) e('curated dup ' + k); ck.add(k);
  if (!x.cats.length || x.cats.length > 3) e('cats count ' + k);
  for (const c of x.cats) { if (!(c in cc)) e('bad cat ' + c + ' ' + k); else cc[c]++; }
  if (!x.essence || x.essence.length > 110) e('essence len ' + k + ' ' + (x.essence||'').length);
  for (const l of ['en', 'hi', 'gu']) { const t = x.interp?.[l]; if (!t || !t.trim()) e('interp ' + l + ' ' + k); else if (t.length > 220) e(`interp ${l} len ${t.length} ${k}`); } }
for (const [c, n] of Object.entries(cc)) if (n < 3) e('category <3: ' + c + ' ' + n);
console.log(JSON.stringify({ verses: verses.length, chapters: chapters.length, uniquePairs: keys.size, curated: curated.length, catCounts: cc }, null, 1));
if (errs.length) { console.log('ERRORS:\n' + errs.join('\n')); process.exit(1); } else console.log('VALID');
