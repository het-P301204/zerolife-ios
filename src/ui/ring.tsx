/**
 * Signature luminous ring (SVG).
 *   - angular gradient built from short arc segments (#8864F9 → #CBADFF → #F3A6DC → #FFE4AC by default)
 *   - precision tick marks, metallic bevel + specular sheen, soft controlled glow (a wide, faint stroke; no filters)
 *   - round caps and a small luminous endpoint dot
 *   - smooth value transitions and a brief travelling shine ONLY when the value increases
 *   - neutral empty state for `value === null`
 * No continuous animation: a finite rAF tween runs for ~0.9 s after a change, then stops. Saver / reduced
 * motion jump straight to the value with no shine and no glow.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { motionAllowed, effectsAllowed, usePerfMode } from './perf';
import { RING_TONES, mixStops, alpha, type RingTone } from './tokens';
import { cls } from '../lib/util';

export interface LuxRingProps {
  /** 0..1; `null` renders the neutral "no data" state (never shown as 0 % or 100 %). */
  value: number | null;
  size?: number;
  stroke?: number;
  /** Gradient preset: `signature` (default), `gold`, `neutral` or a module key (`fitness`, `cyber`, …). */
  tone?: RingTone;
  /** Explicit gradient stops (hex), start → completion. Overrides `tone`. */
  stops?: readonly string[];
  /** Tick marks around the ring. Default: 60 for size ≥ 96, 40 for size ≥ 64, none below. */
  ticks?: number | false;
  /** Luminous endpoint dot (default true). */
  dot?: boolean;
  /** Soft glow under the arc (default true; never in Saver). */
  glow?: boolean;
  /** Travelling shine when the value increases (default true; never in Saver / reduced motion). */
  shine?: boolean;
  /** Tween duration in ms (default 850). */
  duration?: number;
  /** Accessible label; defaults to "N percent" or "No data". */
  label?: string;
  children?: ReactNode;
  className?: string;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const rad = (deg: number) => ((deg - 90) * Math.PI) / 180;
const pt = (cx: number, cy: number, r: number, deg: number) => [cx + r * Math.cos(rad(deg)), cy + r * Math.sin(rad(deg))] as const;
function arc(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const sweep = Math.min(359.999, Math.max(0, a1 - a0));
  const [x0, y0] = pt(cx, cy, r, a0);
  const [x1, y1] = pt(cx, cy, r, a0 + sweep);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${sweep > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export function LuxRing({ value, size = 120, stroke = 12, tone = 'signature', stops: stopsIn, ticks, dot = true, glow = true, shine = true, duration = 850, label, children, className }: LuxRingProps) {
  usePerfMode(); // re-render when Saver toggles glow
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const stops = stopsIn && stopsIn.length ? stopsIn : RING_TONES[tone] ?? RING_TONES.signature;
  const target = value === null || !Number.isFinite(value) ? null : clamp01(value);

  const [p, setP] = useState(() => (motionAllowed() ? 0 : (target ?? 0)));
  const [sh, setSh] = useState<number | null>(null);
  const pRef = useRef(p);
  const mounted = useRef(false);

  useEffect(() => {
    const to = target ?? 0;
    const from = pRef.current;
    const first = !mounted.current;
    mounted.current = true;
    if (!motionAllowed() || Math.abs(from - to) < 1e-4) {
      pRef.current = to;
      setP(to);
      setSh(null);
      return;
    }
    const withShine = shine && !first && to > from && to > 0 && effectsAllowed();
    const D = duration;
    const DS = D * 1.15;
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const e = Math.min(1, (t - t0) / D);
      const k = 1 - Math.pow(1 - e, 3);
      const v = from + (to - from) * k;
      pRef.current = v;
      setP(v);
      const s = withShine ? Math.min(1, (t - t0) / DS) : 1;
      setSh(withShine && s < 1 ? s : null);
      if (e < 1 || s < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      pRef.current = to;
    };
  }, [target, shine, duration]);

  const showGlow = glow && effectsAllowed();
  const nTicks = ticks === false ? 0 : (ticks ?? (size >= 96 ? 60 : size >= 64 ? 40 : 0));
  const tickLen = Math.max(2.5, size * 0.034);
  const tickGap = nTicks ? Math.max(2, size * 0.02) : 0;
  const cx = size / 2;
  const cy = size / 2;
  const rOuter = size / 2 - 0.5;
  const r = (nTicks ? rOuter - tickLen - tickGap : rOuter - (showGlow ? stroke * 0.35 : 0)) - stroke / 2;
  const P = p * 360;
  const empty = target === null;
  const nSeg = size >= 96 ? 72 : 48;
  const step = 360 / nSeg;
  const mid = mixStops(stops, 0.5);

  // Tick marks (static), and the lit subset under the arc.
  let tickPath = '';
  let litPath = '';
  for (let k = 0; k < nTicks; k++) {
    const a = (k * 360) / nTicks;
    const major = k % 5 === 0;
    const [x0, y0] = pt(cx, cy, rOuter - (major ? tickLen : tickLen * 0.55), a);
    const [x1, y1] = pt(cx, cy, rOuter, a);
    const seg = `M${x0.toFixed(2)} ${y0.toFixed(2)}L${x1.toFixed(2)} ${y1.toFixed(2)}`;
    if (!empty && p > 0 && a <= P + 0.01) litPath += seg;
    else tickPath += seg;
  }

  const segs: { d: string; c: string }[] = [];
  if (!empty && p > 0) {
    for (let i = 0; i < nSeg; i++) {
      const a0 = i * step;
      if (a0 >= P) break;
      const a1 = Math.min(a0 + step, P);
      segs.push({ d: arc(cx, cy, r, a0, a1 < P ? Math.min(a1 + 0.9, P) : a1), c: mixStops(stops, (a0 + a1) / 720) });
    }
  }
  const [ex, ey] = pt(cx, cy, r, P);
  const [sx, sy] = pt(cx, cy, r, 0);
  const endColor = mixStops(stops, p);
  // shadow under the end cap, offset slightly forward along the ring (separates the tip from the start at 100 %)
  const [shx, shy] = pt(cx, cy, r, P + Math.min(6, (stroke / (2 * Math.PI * r)) * 360 * 0.35));

  // travelling shine: a short glint sweeping from the start to the new end, clipped to the drawn arc
  const shineArcs: { d: string; o: number }[] = [];
  if (sh !== null && P > 2) {
    const head = sh * P;
    const len = Math.min(48, P);
    const parts = 6;
    for (let i = 0; i < parts; i++) {
      const a0 = head - len + (len / parts) * i;
      const a1 = a0 + len / parts + 0.6;
      const c0 = Math.max(0, a0);
      const c1 = Math.min(P, a1);
      if (c1 > c0) shineArcs.push({ d: arc(cx, cy, r, c0, c1), o: ((i + 1) / parts) * 0.7 * Math.sin(Math.PI * sh) });
    }
  }

  const aria = label ?? (empty ? 'No data' : `${Math.round((target ?? 0) * 100)} percent`);
  return (
    <div className={cls('ring-wrap lux-ring', empty && 'is-empty', className)} style={{ width: size, height: size }} role="img" aria-label={aria}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden focusable="false">
        <defs>
          <linearGradient id={`sp${uid}`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={size} y2={size}>
            <stop offset="0" stopColor="#fff" stopOpacity="0.42" />
            <stop offset="0.38" stopColor="#fff" stopOpacity="0" />
            <stop offset="0.72" stopColor="#fff" stopOpacity="0" />
            <stop offset="1" stopColor="#fff" stopOpacity="0.14" />
          </linearGradient>
          <radialGradient id={`dg${uid}`}>
            <stop offset="0" stopColor="#fff" stopOpacity="0.85" />
            <stop offset="0.35" stopColor={endColor} stopOpacity="0.45" />
            <stop offset="1" stopColor={endColor} stopOpacity="0" />
          </radialGradient>
        </defs>

        {nTicks > 0 && <path d={tickPath} stroke="rgba(255,255,255,0.14)" strokeWidth={1} strokeLinecap="round" fill="none" />}
        {nTicks > 0 && litPath && <path d={litPath} stroke={alpha(mid, 0.75)} strokeWidth={1.1} strokeLinecap="round" fill="none" />}

        {/* groove */}
        <circle cx={cx} cy={cy} r={r} fill="none" stroke={empty ? 'rgba(255,255,255,0.035)' : 'rgba(255,255,255,0.055)'} strokeWidth={stroke} />
        <circle cx={cx} cy={cy} r={r - stroke / 2 + 0.5} fill="none" stroke="rgba(0,0,0,0.45)" strokeWidth={1} />
        <circle cx={cx} cy={cy} r={r + stroke / 2 - 0.5} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={1} />
        {empty && <circle cx={cx} cy={cy} r={r} fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth={1.2} strokeDasharray="1.5 5" strokeLinecap="round" />}

        {segs.length > 0 && (
          <g>
            {showGlow && <path d={arc(cx, cy, r, 0, P)} fill="none" stroke={mid} strokeOpacity={0.13} strokeWidth={stroke * 1.9} strokeLinecap="round" />}
            <circle cx={sx} cy={sy} r={stroke / 2} fill={stops[0]} />
            {segs.map((s, i) => (
              <path key={i} d={s.d} fill="none" stroke={s.c} strokeWidth={stroke} strokeLinecap="butt" />
            ))}
            {/* metallic bevel + specular sheen */}
            <path d={arc(cx, cy, r - stroke / 2 + 0.7, 0, P)} fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth={0.9} />
            <path d={arc(cx, cy, r + stroke / 2 - 0.7, 0, P)} fill="none" stroke="rgba(0,0,0,0.22)" strokeWidth={0.9} />
            <path d={arc(cx, cy, r - stroke * 0.1, 0, P)} fill="none" stroke={`url(#sp${uid})`} strokeWidth={stroke * 0.5} />
            {shineArcs.map((s, i) => (
              <path key={`s${i}`} d={s.d} fill="none" stroke="#fff" strokeOpacity={s.o} strokeWidth={stroke * 0.62} />
            ))}
            {/* end cap with a soft shadow, then the luminous dot */}
            <circle cx={shx} cy={shy} r={stroke / 2 + 0.4} fill="rgba(0,0,0,0.32)" />
            <circle cx={ex} cy={ey} r={stroke / 2} fill={endColor} />
            {dot && showGlow && <circle cx={ex} cy={ey} r={stroke * 0.95} fill={`url(#dg${uid})`} />}
            {dot && <circle cx={ex} cy={ey} r={Math.max(1.5, stroke * 0.19)} fill="#fff" fillOpacity={0.95} />}
          </g>
        )}
      </svg>
      <div className="ring-center">{children}</div>
    </div>
  );
}

/* ─── legacy colour → stops mapping (keeps the old `Ring` API working) ─── */
const VAR_TONE: Record<string, RingTone> = {
  '--lav': 'signature',
  '--lav-bright': 'signature',
  '--weight': 'weight',
  '--expense': 'expense',
  '--reading': 'reading',
  '--fitness': 'fitness',
  '--gold': 'gold',
  '--cyber': 'cyber',
  '--growth': 'growth',
  '--sleep': 'sleep',
  '--water': 'water',
};
const varCache = new Map<string, string>();
function resolveColor(c: string): string {
  const m = c.match(/^var\((--[\w-]+)/);
  if (!m) return c;
  let v = varCache.get(m[1]);
  if (v === undefined) {
    v = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() : '';
    if (v) varCache.set(m[1], v);
  }
  return v || '#CBADFF';
}
/** Map the legacy `color` / `color2` props to gradient stops. */
export function legacyStops(color: string, color2?: string): { tone?: RingTone; stops?: string[] } {
  const m = color.match(/^var\((--[\w-]+)/);
  if (m && VAR_TONE[m[1]]) return { tone: VAR_TONE[m[1]] };
  const a = resolveColor(color);
  const b = color2 ? resolveColor(color2) : null;
  return { stops: b ? [a, b] : [a, a] };
}
