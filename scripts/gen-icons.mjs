// Generates the PWA icons and iPhone 15 / 15 Plus startup images from one SVG mark.
// No text is rendered (font availability differs between machines), only vector paths.
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';

const BG0 = '#15101F';
const BG1 = '#2A1E38';

/** The mark: a 270° progress ring (lavender → bright lavender) with a gold dot, and a geometric Z. */
function mark(cx, cy, r) {
  const sw = r * 0.16;
  const start = -Math.PI / 2;
  const end = start + Math.PI * 1.5;
  const p = (a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = p(start);
  const [x1, y1] = p(end);
  const z = r * 0.52; // Z half-size
  const t = r * 0.15; // stroke thickness of the Z
  return `
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(220,195,255,0.10)" stroke-width="${sw}"/>
  <path d="M ${x0} ${y0} A ${r} ${r} 0 1 1 ${x1} ${y1}" fill="none" stroke="url(#ring)" stroke-width="${sw}" stroke-linecap="round"/>
  <circle cx="${x1}" cy="${y1}" r="${sw * 0.62}" fill="#DCC08F"/>
  <path fill="url(#z)" d="
    M ${cx - z} ${cy - z} H ${cx + z} V ${cy - z + t}
    L ${cx - z + t * 1.35} ${cy + z - t} H ${cx + z} V ${cy + z}
    H ${cx - z} V ${cy + z - t}
    L ${cx + z - t * 1.35} ${cy - z + t} H ${cx - z} Z"/>`;
}
const defs = `
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${BG1}"/><stop offset="1" stop-color="${BG0}"/></linearGradient>
    <radialGradient id="glow" cx="0.3" cy="0.2" r="0.9"><stop offset="0" stop-color="#BB9BE9" stop-opacity="0.28"/><stop offset="1" stop-color="#BB9BE9" stop-opacity="0"/></radialGradient>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#BB9BE9"/><stop offset="1" stop-color="#D8BBFC"/></linearGradient>
    <linearGradient id="z" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F3E8FF"/><stop offset="1" stop-color="#D8BBFC"/></linearGradient>
  </defs>`;

function iconSvg(size, { rounded = true, scale = 0.34 } = {}) {
  const rx = rounded ? size * 0.225 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${defs}
  <rect width="${size}" height="${size}" rx="${rx}" fill="url(#bg)"/>
  <rect width="${size}" height="${size}" rx="${rx}" fill="url(#glow)"/>
  ${mark(size / 2, size / 2, size * scale)}
</svg>`;
}
function splashSvg(w, h) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${defs}
  <rect width="${w}" height="${h}" fill="${BG0}"/>
  <rect width="${w}" height="${h}" fill="url(#glow)"/>
  ${mark(w / 2, h * 0.45, w * 0.11)}
</svg>`;
}

mkdirSync('public/icons', { recursive: true });
mkdirSync('public/splash', { recursive: true });
writeFileSync('public/icons/icon.svg', iconSvg(512));
const png = (svg, out) => sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(out);
await png(iconSvg(192), 'public/icons/icon-192.png');
await png(iconSvg(512), 'public/icons/icon-512.png');
// Maskable: full-bleed, mark inside the 80% safe zone.
await png(iconSvg(512, { rounded: false, scale: 0.27 }), 'public/icons/icon-maskable-512.png');
// iOS applies its own corner mask and rejects transparency → square, opaque.
await png(iconSvg(180, { rounded: false }), 'public/icons/apple-touch-icon.png');
await png(splashSvg(1179, 2556), 'public/splash/iphone15-portrait.png');
await png(splashSvg(1290, 2796), 'public/splash/iphone15plus-portrait.png');
console.log('icons + splash written');
