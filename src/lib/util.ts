/** Small shared utilities: ids, money, numbers, PRNG, clamping. */

export function uid(prefix = ''): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += b.toString(36).padStart(2, '0');
  return prefix + Date.now().toString(36) + s.slice(0, 12);
}

export function opId(): string {
  return uid('op_');
}

export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

export function round(v: number, dp = 1): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

/** Indian digit grouping: 1234567 → "12,34,567". */
export function groupIN(intStr: string): string {
  const neg = intStr.startsWith('-');
  const s = neg ? intStr.slice(1) : intStr;
  if (s.length <= 3) return (neg ? '-' : '') + s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return (neg ? '-' : '') + rest + ',' + last3;
}

/** Format integer paise as ₹ with Indian grouping. Paise shown only when non-zero (or forced). */
export function formatINR(minor: number, opts: { paise?: boolean; compact?: boolean } = {}): string {
  const neg = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const rupees = Math.floor(abs / 100);
  const paise = abs % 100;
  if (opts.compact && rupees >= 100000) {
    const lakhs = rupees / 100000;
    return `${neg ? '−' : ''}₹${lakhs >= 100 ? `${round(lakhs / 100, 1)}Cr` : `${round(lakhs, 1)}L`}`;
  }
  const showPaise = opts.paise ?? paise !== 0;
  return `${neg ? '−' : ''}₹${groupIN(String(rupees))}${showPaise ? '.' + String(paise).padStart(2, '0') : ''}`;
}

/** Parse a user-typed rupee amount ("1,250.5", "₹ 99") into integer paise. Returns null if invalid. */
export function parseINRToMinor(input: string): number | null {
  const s = input.replace(/[₹,\s]/g, '');
  if (!/^\d{1,10}(\.\d{0,2})?$/.test(s)) return null;
  const [r, p = ''] = s.split('.');
  const minor = Number(r) * 100 + Number((p + '00').slice(0, 2));
  return minor > 0 ? minor : null;
}

export function fmtNum(v: number | null | undefined, dp = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return round(v, dp).toLocaleString('en-IN', { maximumFractionDigits: dp });
}

export function pct(v: number): string {
  return `${Math.round(clamp(v, 0, 9.99) * 100)}%`;
}

export function fmtDuration(min: number | null | undefined): string {
  if (!min) return '0m';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Deterministic PRNG (mulberry32) for persistent shuffle bags. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededShuffle<T>(items: T[], seed: number): T[] {
  const out = items.slice();
  const rnd = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

export function groupBy<T, K extends string | number>(xs: T[], key: (x: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const x of xs) {
    const k = key(x);
    const arr = m.get(k);
    if (arr) arr.push(x);
    else m.set(k, [x]);
  }
  return m;
}

export function haptic(kind: 'light' | 'success' = 'light') {
  // iOS Safari has no Vibration API; this is a no-op there and a short buzz elsewhere.
  if ('vibrate' in navigator) {
    try {
      navigator.vibrate(kind === 'success' ? [8, 30, 12] : 6);
    } catch {
      /* ignore */
    }
  }
}

export function isHttpsUrl(s: string | null | undefined): boolean {
  if (!s) return false;
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
}

export function cls(...xs: (string | false | null | undefined)[]): string {
  return xs.filter(Boolean).join(' ');
}

/**
 * Timestamp → epoch ms. Server timestamps arrive as `…+00:00` with microseconds while the
 * app writes `…Z`; comparing them as strings is unreliable, so always compare as times.
 * Fractional seconds are cut to milliseconds first (older Safari rejects 6 digits).
 */
export function tsMs(v: unknown): number {
  if (typeof v !== 'string' || !v) return -Infinity;
  const ms = Date.parse(v.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(ms) ? -Infinity : ms;
}
