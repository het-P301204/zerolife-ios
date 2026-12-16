// Usage: node build-gita-src.mjs <rawDir> <outDir>
// Builds verses.json and chapters.json from gita/gita raw JSON. No text is generated here.
import fs from 'node:fs';
import path from 'node:path';
const [rawDir, outDir] = process.argv.slice(2);
if (!rawDir || !outDir) { console.error('usage: node build-gita-src.mjs <rawDir> <outDir>'); process.exit(1); }
const R = f => JSON.parse(fs.readFileSync(path.join(rawDir, f + '.json'), 'utf8'));
const verses = R('verse'), trans = R('translation'), chapters = R('chapters');
const SIV = 16, PUR = 21;
const clean = s => String(s).replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
const tmap = id => { const m = new Map(); for (const t of trans) if (t.author_id === id) { if (m.has(t.verse_id)) throw new Error('dup trans ' + id + ' ' + t.verse_id); m.set(t.verse_id, t.description); } return m; };
const siv = tmap(SIV), pur = tmap(PUR);
const stats = { sivananda: 0, purohit: 0, stripped: [] };
const numPrefix = /^\s*\(?\d+\s*[.:]\s*\d+(\s*[-–]\s*\d+)?\)?[\s.:)\-–]*/;
const out = verses.slice().sort((a, b) => a.chapter_number - b.chapter_number || a.verse_number - b.verse_number).map(v => {
  let en = siv.get(v.id), by = 'Swami Sivananda';
  if (!en || !clean(en)) { en = pur.get(v.id); by = 'Shri Purohit Swami'; }
  if (en === undefined) throw new Error('no english for ' + v.id);
  en = clean(en);
  if (numPrefix.test(en)) { stats.stripped.push(v.chapter_number + '.' + v.verse_number + ': ' + en.slice(0, 20)); en = en.replace(numPrefix, ''); }
  by === 'Swami Sivananda' ? stats.sivananda++ : stats.purohit++;
  return { ch: v.chapter_number, v: v.verse_number, sa: clean(v.text), tr: clean(v.transliteration), en, enBy: by };
});
const chs = chapters.slice().sort((a, b) => a.chapter_number - b.chapter_number).map(c => ({
  ch: c.chapter_number, name: clean(c.name), nameTr: clean(c.name_transliterated), nameEn: clean(c.name_meaning), verses: c.verses_count }));
fs.writeFileSync(path.join(outDir, 'verses.json'), JSON.stringify(out, null, 1) + '\n');
fs.writeFileSync(path.join(outDir, 'chapters.json'), JSON.stringify(chs, null, 1) + '\n');
console.log(JSON.stringify({ verses: out.length, chapters: chs.length, ...stats }, null, 1));
