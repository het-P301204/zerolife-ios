/**
 * ZeroLife UI kit (wave 1 design system). Own lightweight implementations; effect names (Count Up,
 * Spotlight Card, Border Glow, Glare Hover, Spring Check…) reference React Bits as inspiration only.
 * Nothing here runs continuously: motion is finite, interaction-driven and transform/opacity based.
 *
 * Backward compatibility: every export and prop from the previous kit still works (module screens
 * depend on them). New pieces are re-exported at the bottom; see docs/DESIGN_SYSTEM.md for the catalogue.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import { motionAllowed } from './perf';
import { LuxRing, legacyStops } from './ring';
import { useInteractionFx } from './glass';
import type { RingTone } from './tokens';
import { cls, formatINR } from '../lib/util';
import { getSettings } from '../data/actions';

export { LuxRing, type LuxRingProps } from './ring';
export { GlassIcon, GlassPanel, BentoCard, useInteractionFx, type GlassIconProps, type BentoCardProps } from './glass';
export { HoldButton, SpringCheck, StatusMark, Sensitive, PressGlare, syncStateOf, type SyncState, type HoldButtonProps } from './controls';
export { MODULE, ACTIVITY_COLORS, ATMOSPHERE, ZEN, STATUS, SIGNATURE_STOPS, RING_TONES, activityColor, mixStops, alpha, type ModuleKey, type RingTone } from './tokens';

/* ─── Count Up ─── */
export function CountUp({ value, format = (v) => String(Math.round(v)), duration = 700, className }: { value: number; format?: (v: number) => string; duration?: number; className?: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const first = useRef(true);
  useEffect(() => {
    const start = first.current ? 0 : from.current;
    first.current = false;
    if (!motionAllowed() || start === value) {
      from.current = value;
      setShown(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / duration);
      const e = 1 - Math.pow(1 - p, 3);
      setShown(start + (value - start) * e);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      from.current = value;
    };
  }, [value, duration]);
  return <span className={cls('num', className)}>{format(shown)}</span>;
}

/* ─── Text effects (finite, opacity/transform only) ─── */
export function BlurText({ text, className, delayStep = 60 }: { text: string; className?: string; delayStep?: number }) {
  return (
    <span className={className} aria-label={text}>
      {text.split(' ').map((w, i) => (
        <span key={i} aria-hidden className="blur-word" style={{ animationDelay: `${i * delayStep}ms` }}>
          {w}
          {' '}
        </span>
      ))}
    </span>
  );
}
/** Static metallic text (no animated gradient). */
export const ShinyText = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cls('shiny', className)}>{children}</span>;
export const GradientText = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cls('gradient-text', className)}>{children}</span>;

/* ─── Brand ─── */
export function Wordmark({ size = 22, shine = false }: { size?: number; shine?: boolean }) {
  return (
    <span className="wordmark" style={{ fontSize: size }} aria-label="ZeroLife">
      {shine ? <ShinyText>Zero</ShinyText> : <span>Zero</span>}
      <span className="life">Life</span>
      <span className="mark" aria-hidden />
    </span>
  );
}
/** Branding footer — Home footer and the More/Settings footers only. */
export const MadeBy = ({ className }: { className?: string }) => (
  <div className={cls('footer-brand', className)}>
    Made with <span className="heart" role="img" aria-label="love">❤️</span> by Het
  </div>
);

/* ─── Money (financial typography) ─── */
/** ₹ amount with a small currency glyph and de-emphasised paise. `compact` → ₹1.2L / ₹3.4Cr.
 *  `credit` renders a positive amount as money coming back (refund): "+₹500" in the credit colour. */
export function Money({ minor, compact = false, paise, credit = false, className, style }: { minor: number; compact?: boolean; paise?: boolean; credit?: boolean; className?: string; style?: CSSProperties }) {
  const s = formatINR(credit ? Math.abs(minor) : minor, { compact, paise });
  const neg = s.startsWith('−');
  const body = s.replace(/^−?₹/, '');
  const [int, dec] = body.split('.');
  return (
    <span className={cls('money', credit && 'is-credit', className)} style={style}>
      {credit ? <span className="money-sign">+</span> : neg && <span className="money-sign">−</span>}
      <span className="money-cur">₹</span>
      <span className="money-int">{int}</span>
      {dec && <span className="money-dec">.{dec}</span>}
    </span>
  );
}

/* ─── Delta ─── */
/** Signed change with a direction glyph. `good` decides colour: which direction is an improvement. */
export function Delta({ value, unit = '', dp = 1, good = 'up', className, suffix }: { value: number | null; unit?: string; dp?: number; good?: 'up' | 'down' | 'none'; className?: string; suffix?: ReactNode }) {
  if (value === null || !Number.isFinite(value)) return null;
  const r = Math.round(value * 10 ** dp) / 10 ** dp;
  const dir = r === 0 ? 'flat' : r > 0 ? 'up' : 'down';
  const tone = dir === 'flat' || good === 'none' ? 'neutral' : dir === good ? 'good' : 'bad';
  return (
    <span className={cls('delta', `is-${tone}`, className)}>
      <span aria-hidden>{dir === 'flat' ? '•' : dir === 'up' ? '▲' : '▼'}</span>
      <span className="num">
        {dir === 'flat' ? '0' : Math.abs(r).toLocaleString('en-IN', { maximumFractionDigits: dp })}
        {unit}
      </span>
      {suffix}
    </span>
  );
}

/* ─── Progress ring (legacy API → signature LuxRing) ─── */
export function Ring({
  value,
  size = 120,
  stroke = 12,
  color = 'var(--lav)',
  color2,
  children,
  glow = true,
  label,
  tone,
  stops,
  ticks,
  dot,
}: {
  value: number | null;
  size?: number;
  stroke?: number;
  color?: string;
  color2?: string;
  /** @deprecated the luminous ring draws its own metallic groove */
  track?: string;
  children?: ReactNode;
  glow?: boolean;
  label?: string;
  /** New: gradient preset (overrides color/color2). */
  tone?: RingTone;
  /** New: explicit gradient stops (overrides color/color2). */
  stops?: string[];
  ticks?: number | false;
  dot?: boolean;
}) {
  const mapped = tone || stops ? { tone, stops } : legacyStops(color, color2);
  return (
    <LuxRing value={value} size={size} stroke={stroke} tone={mapped.tone} stops={mapped.stops} glow={glow} label={label} ticks={ticks} dot={dot}>
      {children}
    </LuxRing>
  );
}

export function Bar({ value, accent, height = 8 }: { value: number | null; accent?: string; height?: number }) {
  const v = value === null ? 0 : Math.max(0, Math.min(1, value));
  return (
    <div className="bar" style={{ height, ...(accent ? ({ '--accent': accent } as CSSProperties) : {}) }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
      <i style={{ transform: `scaleX(${v})` }} />
    </div>
  );
}

/* ─── Cards ─── */
export type CardAccent = 'weight' | 'expense' | 'reading' | 'fitness' | 'gold' | 'cyber' | 'growth' | 'sleep' | 'water' | 'focus' | 'goals' | 'habits' | 'tasks' | 'journal' | 'calendar' | 'wisdom';
export function Card({ children, className, accent, onClick, style, lg, spot = true, ariaLabel }: { children: ReactNode; className?: string; accent?: CardAccent; onClick?: () => void; style?: CSSProperties; lg?: boolean; spot?: boolean; ariaLabel?: string }) {
  const { ref, handlers } = useInteractionFx<HTMLElement>();
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      ref={ref as never}
      className={cls('card', lg && 'lg', accent && `accent-${accent}`, onClick && 'tap card-btn', spot && 'spot has-fx', className)}
      onClick={onClick}
      {...(spot ? handlers : {})}
      style={{ textAlign: 'left', width: onClick ? '100%' : undefined, ...style }}
      aria-label={ariaLabel}
      type={onClick ? 'button' : undefined}
    >
      {children}
      {spot && <span className="fx-layer" aria-hidden />}
    </Tag>
  );
}

/** Perfect-state rim: a static champagne-gold border glow (no rotation, no sparkle). */
export function StarBorder({ children, active = true }: { children: ReactNode; active?: boolean }) {
  return active ? <div className="star-border">{children}</div> : <>{children}</>;
}

/* ─── Completion ripple (legacy name "spark"): one soft luminous ring, 420 ms, then removed ─── */
export function sparkAt(x: number, y: number) {
  const s = getSettings();
  if (!motionAllowed() || !s.celebrationAnimations) return;
  const el = document.createElement('div');
  el.className = 'spark-burst';
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.appendChild(document.createElement('i'));
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 480);
}
export function sparkFrom(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const r = target.getBoundingClientRect();
  sparkAt(r.left + r.width / 2, r.top + r.height / 2);
}

/* ─── Structure ─── */
export function SubHeader({ title, onBack, right }: { title: string; onBack: () => void; right?: ReactNode }) {
  return (
    <div className="subbar">
      <button className="icon-btn glass-btn" onClick={onBack} aria-label="Back">
        <ChevronLeft size={22} />
      </button>
      <h1>{title}</h1>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>{right}</div>
    </div>
  );
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h2 className="h-section">
        <span>{title}</span>
        {action}
      </h2>
      {children}
    </section>
  );
}

/** Neutral empty state. Keep `title` to a few words; prefer an `action` over explanatory `body` text. */
export function Empty({ icon, title, body, action }: { icon: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="art">{icon}</div>
      <h3>{title}</h3>
      {body && <p className="small" style={{ margin: '0 auto 14px', maxWidth: 280 }}>{body}</p>}
      {action}
    </div>
  );
}

export const Skeleton = ({ h = 16, w = '100%', r = 10 }: { h?: number; w?: number | string; r?: number }) => <div className="skel" style={{ height: h, width: w, borderRadius: r }} />;

/* ─── Controls ─── */
/** Squish switch: the knob stretches while pressed and springs across. */
export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={cls('toggle', on && 'on')} disabled={disabled} onClick={() => onChange(!on)} />;
}

/** Rubber segmented control: a sliding indicator overshoots slightly and settles. */
export function Seg<T extends string>({ value, options, onChange, ariaLabel }: { value: T; options: { id: T; label: ReactNode }[]; onChange: (v: T) => void; ariaLabel?: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [ind, setInd] = useState<{ x: number; w: number } | null>(null);
  const idx = options.findIndex((o) => o.id === value);
  useLayoutEffect(() => {
    const measure = () => {
      const el = wrap.current?.querySelectorAll<HTMLButtonElement>('button')[idx];
      setInd(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [idx, options.length]);
  return (
    <div ref={wrap} className={cls('seg', ind && 'has-ind')} role="radiogroup" aria-label={ariaLabel}>
      {ind && <span className="seg-ind" aria-hidden style={{ width: ind.w, transform: `translateX(${ind.x}px)` }} />}
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={cls(value === o.id && 'on')} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint && <div className="tiny faint" style={{ paddingLeft: 2 }}>{hint}</div>}
    </div>
  );
}

export function SettingRow({ icon, title, sub, right, onClick, accent }: { icon?: ReactNode; title: ReactNode; sub?: ReactNode; right?: ReactNode; onClick?: () => void; accent?: string }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag className="list-item" onClick={onClick} type={onClick ? 'button' : undefined} style={accent ? ({ '--accent': accent } as CSSProperties) : undefined}>
      {icon && <span className="ico">{icon}</span>}
      <span className="grow">
        <div className="title">{title}</div>
        {sub && <div className="sub">{sub}</div>}
      </span>
      {right}
    </Tag>
  );
}

/* ─── Small stat tile ─── */
export function StatTile({ label, value, accent, className }: { label: string; value: ReactNode; accent?: string; className?: string }) {
  return (
    <div className={cls('stat-tile', className)} style={accent ? ({ '--accent': accent } as CSSProperties) : undefined}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

/* ─── Book cover (real cover or generated) ─── */
const COVER_TONES = [
  ['#5b3f86', '#2a1e38'],
  ['#7a5a2e', '#2d2118'],
  ['#2f5f55', '#18262a'],
  ['#7d3d4f', '#2b1a24'],
  ['#3e4f86', '#1b2036'],
];
export function BookCover({ title, author, url, width = 96 }: { title: string; author?: string | null; url?: string | null; width?: number }) {
  const [failed, setFailed] = useState(false);
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [a, b] = COVER_TONES[h % COVER_TONES.length];
  return (
    <div className="book-cover" style={{ width, background: `linear-gradient(150deg, ${a}, ${b})` }}>
      {url && !failed ? (
        <img src={url} alt={`Cover of ${title}`} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <div className="gen">
          <span style={{ fontWeight: 600, fontSize: width < 80 ? 10 : 12.5 }}>{title}</span>
          {author && <span style={{ opacity: 0.7, fontSize: 10, fontFamily: 'var(--font-ui)' }}>{author}</span>}
        </div>
      )}
    </div>
  );
}
