/**
 * Precision ruler: a native horizontal scroller with 0.1 ticks drawn by static CSS gradients
 * (no per-tick DOM). Momentum scrolling is native; after the finger lifts it settles on the
 * nearest tick. A ±`span` window re-centres when the value leaves it, so the DOM stays tiny.
 * Accessible as a slider (arrow keys ±step); always pair it with a manual input.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { cls } from '../lib/util';

export interface RulerProps {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  /** Value per minor tick (default 0.1). Major ticks every 10 steps, labelled. */
  step?: number;
  /** Half-width of the scroll window in value units (default 15). */
  span?: number;
  /** Pixels per minor tick (default 10). */
  px?: number;
  /** Accent colour of the centre indicator. */
  color?: string;
  ariaLabel: string;
  unit?: string;
  className?: string;
}

export function Ruler({ value, onChange, min, max, step = 0.1, span = 15, px = 10, color = 'var(--lav)', ariaLabel, unit = '', className }: RulerProps) {
  const major = step * 10;
  const [base, setBase] = useState(() => Math.round(value));
  if (value < base - span + 1 || value > base + span - 1) setBase(Math.round(value));
  const lo = Math.max(min, Math.floor(base - span));
  const hi = Math.min(max, Math.ceil(base + span));
  const steps = Math.round((hi - lo) / step);
  const width = steps * px;
  const ref = useRef<HTMLDivElement>(null);
  const fromScroll = useRef(false);
  const lastLo = useRef(lo);
  const snapT = useRef<number | undefined>(undefined);
  const dp = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const quant = (v: number) => Number((Math.round(v / step) * step).toFixed(dp));

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const loChanged = lastLo.current !== lo;
    lastLo.current = lo;
    if (fromScroll.current && !loChanged) {
      fromScroll.current = false;
      return;
    }
    fromScroll.current = false;
    el.scrollLeft = ((value - lo) / step) * px;
  }, [value, lo, step, px]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    const v = quant(Math.min(hi, Math.max(lo, lo + (el.scrollLeft / px) * step)));
    if (Math.abs(v - value) >= step / 2) {
      fromScroll.current = true;
      onChange(v);
    }
    window.clearTimeout(snapT.current);
    snapT.current = window.setTimeout(() => {
      const target = ((v - lo) / step) * px;
      if (Math.abs(el.scrollLeft - target) > 0.5) el.scrollTo({ left: target, behavior: 'smooth' });
    }, 140);
  };

  const labels: number[] = [];
  for (let k = Math.ceil(lo / major) * major; k <= hi + 1e-9; k += major) labels.push(Number(k.toFixed(dp)));
  return (
    <div className={cls('ruler', className)} style={{ '--ruler-c': color, '--ruler-px': `${px}px`, '--ruler-major': `${px * 10}px` } as CSSProperties}>
      <div
        ref={ref}
        className="ruler-scroll"
        onScroll={onScroll}
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={`${value.toFixed(dp)} ${unit}`.trim()}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            onChange(quant(Math.min(max, value + step)));
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            onChange(quant(Math.max(min, value - step)));
          }
        }}
      >
        <span className="ruler-pad" />
        <div className="ruler-strip" style={{ width }}>
          {labels.map((k) => (
            <span key={k} className="ruler-label num" style={{ left: ((k - lo) / step) * px }}>
              {k}
            </span>
          ))}
        </div>
        <span className="ruler-pad" />
      </div>
      <span className="ruler-needle" aria-hidden />
    </div>
  );
}
