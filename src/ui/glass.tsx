/**
 * Glass primitives: GlassIcon (multicolour duotone glass icon family), GlassPanel, BentoCard and the
 * interaction-only spotlight / border-glow / glare effects. Own lightweight implementations; the effect
 * names reference React Bits as inspiration only.
 *
 * Battery: everything here is static until touched. Pointer handlers only set CSS custom properties;
 * the visual response is a short CSS opacity/transform transition. Saver disables the effects.
 */
import { useRef, type CSSProperties, type ReactNode, type PointerEvent as RPE } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Icon } from './icons';
import { effectsAllowed } from './perf';
import { MODULE, type ModuleKey } from './tokens';
import { cls } from '../lib/util';

/* ─── interaction effects ─── */
/**
 * Spotlight / border glow / glare, triggered by touch only. Returns pointer handlers that position
 * `--fx-x` / `--fx-y` and toggle `data-fx="on"` on the element; CSS does the rest (and ignores it in Saver).
 */
export function useInteractionFx<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const on = (e: RPE) => {
    const el = ref.current;
    if (!el || !effectsAllowed()) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--fx-x', `${e.clientX - r.left}px`);
    el.style.setProperty('--fx-y', `${e.clientY - r.top}px`);
    el.dataset.fx = 'on';
  };
  const off = () => {
    if (ref.current) ref.current.dataset.fx = 'off';
  };
  return { ref, handlers: { onPointerDown: on, onPointerUp: off, onPointerLeave: off, onPointerCancel: off } };
}

/* ─── GlassIcon ─── */
export interface GlassIconProps {
  /** Icon key from ui/icons.tsx (e.g. "dumbbell") … */
  name?: string;
  /** … or a Lucide component. */
  icon?: LucideIcon;
  /** Hex colour, CSS colour, or a module key (`fitness`, `cyber`, …). Default: brand lavender. */
  color?: string;
  /** Container size in px (default 44). Icon is ~48 % of it. */
  size?: number;
  /** Corner radius; default size × 0.32 (continuous-corner feel). */
  radius?: number;
  /** Visual weight: `soft` (default) or `solid` (stronger fill, e.g. selected state). */
  variant?: 'soft' | 'solid';
  /** Adds a press response (scale + glare) — use when the icon itself is the tap target. */
  interactive?: boolean;
  className?: string;
  style?: CSSProperties;
}
const colorOf = (c?: string) => (c && c in MODULE ? MODULE[c as ModuleKey].c : (c ?? '#CBADFF'));

/** Duotone glass icon: rounded container, static gradient fill, reflective edge, brief touch feedback. Decorative (aria-hidden). */
export function GlassIcon({ name, icon: I, color, size = 44, radius, variant = 'soft', interactive = false, className, style }: GlassIconProps) {
  const c = colorOf(color);
  const px = Math.round(size * 0.48);
  const props = { size: px, strokeWidth: size >= 40 ? 2 : 2.2, fill: c, fillOpacity: 0.2, color: c, 'aria-hidden': true } as const;
  return (
    <span
      className={cls('glass-icon', variant === 'solid' && 'is-solid', interactive && 'is-interactive', className)}
      style={{ '--gi': c, width: size, height: size, borderRadius: radius ?? Math.round(size * 0.32), ...style } as CSSProperties}
      aria-hidden
    >
      {I ? <I {...props} /> : <Icon name={name ?? 'star'} {...props} />}
    </span>
  );
}

/* ─── GlassPanel: frosted surface for fixed chrome (sheets, nav, toasts, popovers) ─── */
export function GlassPanel({ children, className, style, strong = false }: { children: ReactNode; className?: string; style?: CSSProperties; strong?: boolean }) {
  return (
    <div className={cls('glass-panel', strong && 'is-strong', className)} style={style}>
      {children}
    </div>
  );
}

/* ─── BentoCard ─── */
export interface BentoCardProps {
  children: ReactNode;
  /** Module colour identity (drives accent tint, glow and focus ring). */
  tone?: ModuleKey | 'signature';
  /** Opens the card's detail. Rendered as a full-size invisible button *behind* the content, so inner
   *  controls (quick add, Sensitive reveal) stay valid, separately focusable buttons. */
  onOpen?: () => void;
  ariaLabel?: string;
  /** Grid span in a `.bento` grid: 1 (half) or 2 (full width). */
  span?: 1 | 2;
  /** Optional top-right control (e.g. quick add); sits above the open button. */
  action?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Show the border glow treatment while pressed (default true). */
  fx?: boolean;
}
export function BentoCard({ children, tone = 'signature', onOpen, ariaLabel, span = 1, action, className, style, fx = true }: BentoCardProps) {
  const { ref, handlers } = useInteractionFx<HTMLDivElement>();
  const accent = tone === 'signature' ? '#CBADFF' : MODULE[tone].c;
  const accent2 = tone === 'signature' ? '#F3A6DC' : MODULE[tone].c2;
  return (
    <div
      ref={ref}
      className={cls('bento-card', `tone-${tone}`, span === 2 && 'span-2', onOpen && 'is-tappable', fx && 'has-fx', className)}
      style={{ '--accent': accent, '--accent-2': accent2, ...style } as CSSProperties}
      {...(fx ? handlers : {})}
    >
      {onOpen && <button type="button" className="bento-hit" onClick={onOpen} aria-label={ariaLabel} />}
      <div className="bento-body">{children}</div>
      {action && <div className="bento-action">{action}</div>}
      {fx && <span className="fx-layer" aria-hidden />}
    </div>
  );
}
