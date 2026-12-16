/**
 * ZeroLife design tokens for TypeScript consumers (rings, charts, glass icons).
 * CSS mirrors these as custom properties in src/styles/tokens.css; keep both in step.
 * Source of truth for hex values: docs/V2_CONTRACTS.md §G and docs/DESIGN_SYSTEM.md.
 */
import type { ActivityKind } from '../data/tables';

/** Signature luminous ring gradient (brand). */
export const SIGNATURE_STOPS = ['#8864F9', '#CBADFF', '#F3A6DC', '#FFE4AC'] as const;

/** Module colour identities: one hue family per module, used for icons, rings, charts and accents. */
export const MODULE = {
  weight: { c: '#B9A0FF', c2: '#DCCDFF', deep: '#8864F9', label: 'Weight' }, // lavender
  expense: { c: '#FF9F86', c2: '#FFCBA6', deep: '#F07A62', label: 'Expenses' }, // coral / peach
  reading: { c: '#E8C98C', c2: '#F8E6BC', deep: '#B8914F', label: 'Reading' }, // champagne-gold
  fitness: { c: '#6FDDA6', c2: '#B3F2D0', deep: '#2FAF78', label: 'Gym' }, // mint / emerald
  cyber: { c: '#6FA6FF', c2: '#8FD4FF', deep: '#3F72E8', label: 'Cybersecurity' }, // sapphire / cyan
  growth: { c: '#EE9BD3', c2: '#F6C3B3', deep: '#C46BB4', label: 'Self-growth' }, // rose-gold / orchid
  sleep: { c: '#A8A5FF', c2: '#D2D0FF', deep: '#6E69E8', label: 'Sleep' },
  water: { c: '#7ED3F2', c2: '#BDEBFA', deep: '#3BA9D6', label: 'Hydration' },
  focus: { c: '#FFB57A', c2: '#FFD7B0', deep: '#E88A45', label: 'Focus' },
  goals: { c: '#F2CF7E', c2: '#FBE7B5', deep: '#C99A3A', label: 'Goals' },
  habits: { c: '#C5A4FF', c2: '#E2D2FF', deep: '#8F68E6', label: 'Habits' },
  tasks: { c: '#F59EBB', c2: '#FBCADA', deep: '#D9658D', label: 'Tasks' },
  journal: { c: '#E7D3AE', c2: '#F5EAD3', deep: '#B59B6B', label: 'Journal' },
  calendar: { c: '#91DFE6', c2: '#C8F1F4', deep: '#4DB5BF', label: 'Calendar' },
  wisdom: { c: '#9AB49D', c2: '#D6BD88', deep: '#5F7F66', label: 'Wisdom' }, // Zen sage + champagne
  gold: { c: '#E3C58A', c2: '#FFE4AC', deep: '#B8893E', label: 'Gold' },
  neutral: { c: '#8F8AA0', c2: '#ABA5BA', deep: '#5E596E', label: 'Neutral' },
} as const;
export type ModuleKey = keyof typeof MODULE;

/** Routine activity colours (§G). */
export const ACTIVITY_COLORS: Record<Exclude<ActivityKind, 'custom'>, string> = {
  sleep: '#A8A5FF',
  walk: '#C5EC95',
  read: '#F8CF85',
  growth: '#F3A2D7',
  cyber: '#83C8FF',
  gym: '#82E3B1',
  explore: '#91DFE6',
  bedtime: '#C5A4FF',
};
/** Custom activities fall back to the brand lavender. */
export const CUSTOM_ACTIVITY_COLOR = '#CBADFF';
export const activityColor = (kind: ActivityKind | string | undefined | null): string => (kind && kind in ACTIVITY_COLORS ? ACTIVITY_COLORS[kind as keyof typeof ACTIVITY_COLORS] : CUSTOM_ACTIVITY_COLOR);

/** Adaptive atmosphere accents (headers and hero accents only, never semantic colours). */
export const ATMOSPHERE = {
  morning: '#F5C28E',
  afternoon: '#A5D2FF',
  evening: '#EDA4D6',
  night: '#C4A2FF',
} as const;
export type AtmospherePhase = keyof typeof ATMOSPHERE;

/** Zen wisdom palette. */
export const ZEN = { bg: '#101816', surface: '#1C2C26', sage: '#9AB49D', champagne: '#D6BD88', ivory: '#F5EFDF' } as const;

/** Semantic status colours. */
export const STATUS = { ok: '#7FE0A8', warn: '#F5C46B', danger: '#FF8A8A', info: '#A5D2FF', heart: '#FF4D6D' } as const;

/** Ring gradient stops by tone. Each list runs from the ring's start (12 o'clock) to its completion. */
export const RING_TONES = {
  signature: [...SIGNATURE_STOPS],
  gold: ['#B8893E', '#E3C58A', '#FFE4AC', '#FFF3D4'],
  neutral: ['#4A4558', '#6E6880'],
  ...Object.fromEntries(Object.entries(MODULE).map(([k, v]) => [k, [v.deep, v.c, v.c2]])),
} as Record<'signature' | 'gold' | 'neutral' | ModuleKey, string[]>;
export type RingTone = keyof typeof RING_TONES;

/* ─── colour maths (tiny, dependency-free) ─── */
function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(v.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
/** Colour at position t (0..1) along evenly spaced hex stops. Non-hex stops fall back to the first stop. */
export function mixStops(stops: readonly string[], t: number): string {
  if (!stops.length) return '#CBADFF';
  if (stops.length === 1 || !stops.every((s) => /^#[0-9a-f]{3,8}$/i.test(s))) return stops[0];
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = hexToRgb(stops[i]);
  const b = hexToRgb(stops[i + 1]);
  return `#${toHex(a[0] + (b[0] - a[0]) * f)}${toHex(a[1] + (b[1] - a[1]) * f)}${toHex(a[2] + (b[2] - a[2]) * f)}`;
}
/** `#rrggbb` + alpha → rgba() string (for inline SVG fills). */
export function alpha(hex: string, a: number): string {
  if (!/^#[0-9a-f]{3,8}$/i.test(hex)) return hex;
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}
