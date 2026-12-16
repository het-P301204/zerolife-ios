// Generates public/_headers (Cloudflare Pages / Netlify format) from vercel.json, so every
// static host serves the same security headers. Run by `npm run build`; `--check` fails on drift.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const out = new URL('../public/_headers', import.meta.url);

/** Vercel path patterns used here: "/(.*)" and "/dir/(.*)" become "/*" and "/dir/*". */
function toPagesPath(source) {
  const p = source.replace(/\(\.\*\)$/, '*');
  if (/[()[\]]/.test(p)) throw new Error(`gen-headers: unsupported source pattern ${source}`);
  return p;
}

const lines = ['# Generated from vercel.json by scripts/gen-headers.mjs. Do not edit by hand.'];
for (const rule of vercel.headers) {
  lines.push(toPagesPath(rule.source));
  for (const h of rule.headers) lines.push(`  ${h.key}: ${h.value}`);
}
const text = lines.join('\n') + '\n';

if (process.argv.includes('--check')) {
  if (!existsSync(out) || readFileSync(out, 'utf8') !== text) {
    console.error('public/_headers is out of date: run node scripts/gen-headers.mjs');
    process.exit(1);
  }
  console.log('_headers up to date');
} else {
  writeFileSync(out, text);
  console.log('wrote public/_headers');
}
