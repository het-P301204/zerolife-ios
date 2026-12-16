/* Lightweight SVG charts. No library, no canvas loop; one finite draw-in transition, then static.
   Wave 1 adds TrendLine (weight), GradientBars (expenses) and SegmentedProgress (reading). */
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { motionAllowed } from './perf';

function useDrawn() {
  const [on, setOn] = useState(() => !motionAllowed());
  useEffect(() => {
    if (on) return;
    const r = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(r);
  }, [on]);
  return on;
}

/* ─── Sparkline / area line ─── */
/** Chart magnitudes are never negative (net expense totals can be, with refunds). */
const nonNeg = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

export function Sparkline({ values, color = 'var(--lav)', height = 40, width = 140, fill = true, dots = false }: { values: number[]; color?: string; height?: number; width?: number; fill?: boolean; dots?: boolean }) {
  const id = useId().replace(/:/g, '');
  const drawn = useDrawn();
  if (values.length < 2) {
    return (
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden>
        <line x1="0" x2={width} y1={height - 4} y2={height - 4} stroke="rgba(255,255,255,0.12)" strokeDasharray="3 4" />
      </svg>
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * width, height - 4 - ((v - min) / span) * (height - 10)] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const len = width * 1.6;
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id={`s${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill && <path d={`${d} L${width},${height} L0,${height} Z`} fill={`url(#s${id})`} style={{ opacity: drawn ? 1 : 0, transition: 'opacity 700ms ease' }} />}
      <path d={d} fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" strokeDasharray={len} strokeDashoffset={drawn ? 0 : len} style={{ transition: 'stroke-dashoffset 900ms cubic-bezier(.22,1,.36,1)' }} />
      {dots && pts.length > 0 && <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r={3.2} fill={color} />}
    </svg>
  );
}

/* ─── Bars ─── */
export function Bars({ values, labels, color = 'var(--expense)', height = 120, highlightLast = true, format, max: maxIn, target }: { values: number[]; labels?: string[]; color?: string; height?: number; highlightLast?: boolean; format?: (v: number) => string; max?: number; target?: number | null }) {
  const drawn = useDrawn();
  const pos = values.map(nonNeg); // net totals can dip below 0 with refunds: draw at 0, label the real value
  const max = maxIn ?? Math.max(1, ...pos, target ?? 0);
  const n = values.length;
  const w = 300;
  const gap = n > 20 ? 2 : 6;
  const bw = (w - gap * (n - 1)) / n;
  const chartH = height - (labels ? 18 : 0);
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" role="img" aria-label={format ? values.map((v, i) => `${labels?.[i] ?? i + 1}: ${format(v)}`).join(', ') : undefined}>
      {target ? <line x1="0" x2={w} y1={chartH - (target / max) * chartH} y2={chartH - (target / max) * chartH} stroke="var(--gold)" strokeOpacity="0.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" /> : null}
      {values.map((v, i) => {
        const h = Math.max(pos[i] > 0 ? 3 : 1.5, (pos[i] / max) * (chartH - 4));
        const last = highlightLast && i === n - 1;
        return (
          <g key={i}>
            <rect
              x={i * (bw + gap)}
              y={chartH - h}
              width={bw}
              height={h}
              rx={Math.min(5, bw / 2)}
              fill={color}
              fillOpacity={v > 0 ? (last ? 1 : 0.55) : 0.15}
              style={{ transformOrigin: `0 ${chartH}px`, transform: drawn ? 'scaleY(1)' : 'scaleY(0)', transition: `transform 700ms cubic-bezier(.22,1,.36,1) ${i * 18}ms` }}
            />
            {labels && (
              <text x={i * (bw + gap) + bw / 2} y={height - 4} textAnchor="middle" className="chart-axis">
                {labels[i]}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/* ─── Donut ─── */
export function Donut({ parts, size = 150, stroke = 18, center }: { parts: { value: number; color: string; label?: string }[]; size?: number; stroke?: number; center?: ReactNode }) {
  const drawn = useDrawn();
  parts = parts.map((p) => ({ ...p, value: nonNeg(p.value) })); // a category can net below 0 with refunds
  const total = parts.reduce((a, p) => a + p.value, 0);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  let acc = 0;
  return (
    <div className="ring-wrap" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={parts.map((p) => `${p.label}: ${Math.round((p.value / (total || 1)) * 100)}%`).join(', ')}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={stroke} />
        {total > 0 &&
          parts.map((p, i) => {
            const frac = p.value / total;
            const seg = Math.max(0, frac * c - (parts.length > 1 ? 3 : 0));
            const off = acc;
            acc += frac * c;
            return (
              <circle
                key={i}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={p.color}
                strokeWidth={stroke}
                strokeDasharray={`${drawn ? seg : 0} ${c}`}
                strokeDashoffset={-off}
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
                style={{ transition: `stroke-dasharray 800ms cubic-bezier(.22,1,.36,1) ${i * 60}ms` }}
              />
            );
          })}
      </svg>
      <div className="ring-center">{center}</div>
    </div>
  );
}

/* ─── Line chart with axis ─── */
export function LineChart({ points, color = 'var(--weight)', height = 170, format = (v) => v.toFixed(1), target, secondary }: { points: { x: string; y: number }[]; color?: string; height?: number; format?: (v: number) => string; target?: number | null; secondary?: { x: string; y: number }[] }) {
  const id = useId().replace(/:/g, '');
  const drawn = useDrawn();
  const W = 320;
  const padL = 34;
  const padB = 20;
  const H = height;
  if (points.length < 2) return <div className="empty small">Log at least two days to see a trend.</div>;
  const ys = [...points.map((p) => p.y), ...(target !== null && target !== undefined ? [target] : []), ...(secondary ?? []).map((p) => p.y)];
  let min = Math.min(...ys);
  let max = Math.max(...ys);
  if (max - min < 1) {
    min -= 0.5;
    max += 0.5;
  }
  const pad = (max - min) * 0.12;
  min -= pad;
  max += pad;
  const x = (i: number, n: number) => padL + (i / (n - 1)) * (W - padL - 6);
  const y = (v: number) => 6 + (1 - (v - min) / (max - min)) * (H - padB - 10);
  const path = (ps: { y: number }[]) => ps.map((p, i) => `${i ? 'L' : 'M'}${x(i, ps.length).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ');
  const ticks = [max - pad, (max + min) / 2, min + pad];
  const xl = [points[0].x, points[Math.floor(points.length / 2)].x, points[points.length - 1].x];
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Trend from ${format(points[0].y)} to ${format(points[points.length - 1].y)}`}>
      <defs>
        <linearGradient id={`l${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.25" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={padL} x2={W} y1={y(t)} y2={y(t)} stroke="rgba(255,255,255,0.06)" />
          <text x={padL - 6} y={y(t) + 3} textAnchor="end" className="chart-axis">
            {format(t)}
          </text>
        </g>
      ))}
      {target !== null && target !== undefined && (
        <g>
          <line x1={padL} x2={W} y1={y(target)} y2={y(target)} stroke="var(--gold)" strokeDasharray="4 4" strokeOpacity="0.7" />
          <text x={W - 4} y={y(target) - 4} textAnchor="end" className="chart-axis" style={{ fill: 'var(--gold)' }}>
            Target
          </text>
        </g>
      )}
      <path d={`${path(points)} L${x(points.length - 1, points.length)},${H - padB} L${padL},${H - padB} Z`} fill={`url(#l${id})`} style={{ opacity: drawn ? 1 : 0, transition: 'opacity 800ms' }} />
      {secondary && secondary.length > 1 && <path d={path(secondary)} fill="none" stroke="var(--gold)" strokeOpacity="0.75" strokeWidth={1.6} strokeDasharray="2 3" />}
      <path d={path(points)} fill="none" stroke={color} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={drawn ? 0 : 1} style={{ transition: 'stroke-dashoffset 1s cubic-bezier(.22,1,.36,1)' }} />
      <circle cx={x(points.length - 1, points.length)} cy={y(points[points.length - 1].y)} r={4} fill={color} stroke="#110e19" strokeWidth={2} />
      {xl.map((l, i) => (
        <text key={i} x={i === 0 ? padL : i === 1 ? (W + padL) / 2 : W - 2} y={H - 4} textAnchor={i === 0 ? 'start' : i === 1 ? 'middle' : 'end'} className="chart-axis">
          {l}
        </text>
      ))}
    </svg>
  );
}

/* ─── Calendar heatmap (GitHub style, Monday-first columns) ─── */
export function Heatmap({ cells, color = '188,163,255', weeks }: { cells: { date: string; v: number | null; title?: string }[]; color?: string; weeks?: number }) {
  // cells must start on a Monday and be contiguous
  const cols = weeks ?? Math.ceil(cells.length / 7);
  return (
    <div className="heatmap" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }} role="img" aria-label="Activity heatmap">
      {cells.map((c) => (
        <i
          key={c.date}
          title={c.title ?? c.date}
          style={{
            background: c.v === null ? 'rgba(255,255,255,0.03)' : c.v <= 0 ? 'rgba(255,255,255,0.07)' : `rgba(${color},${0.22 + Math.min(1, c.v) * 0.78})`,
            boxShadow: c.v !== null && c.v >= 1 ? `0 0 6px rgba(${color},0.45)` : undefined,
          }}
        />
      ))}
    </div>
  );
}

/* ═══ Wave 1 charts ═══ */

/** Smooth, never-overshooting path through points (horizontal-tangent cubic segments). */
function smoothPath(pts: readonly (readonly [number, number])[]): string {
  if (!pts.length) return '';
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const dx = (x1 - x0) / 2;
    d += ` C${(x0 + dx).toFixed(1)},${y0.toFixed(1)} ${(x1 - dx).toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}

/**
 * Weight trend: lavender line with a luminous endpoint, soft area fill and an optional dashed target.
 * Fewer than two values → a neutral dashed baseline (never a fake curve).
 */
export function TrendLine({ values, target = null, color = '#B9A0FF', color2 = '#E6DBFF', height = 64, width = 300, label }: { values: number[]; target?: number | null; color?: string; color2?: string; height?: number; width?: number; label?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const drawn = useDrawn();
  if (values.length < 2) {
    return (
      <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 'auto', display: 'block' }} aria-hidden>
        <line x1="2" x2={width - 2} y1={height - 8} y2={height - 8} stroke="rgba(255,255,255,0.14)" strokeDasharray="2 6" strokeLinecap="round" />
      </svg>
    );
  }
  const ys = [...values, ...(target !== null ? [target] : [])];
  let min = Math.min(...ys);
  let max = Math.max(...ys);
  if (max - min < 0.6) {
    const mid = (max + min) / 2;
    min = mid - 0.3;
    max = mid + 0.3;
  }
  const padY = 9;
  const padR = 8;
  const sx = (i: number) => 2 + (i / (values.length - 1)) * (width - 2 - padR);
  const sy = (v: number) => padY + (1 - (v - min) / (max - min)) * (height - padY * 2);
  const pts = values.map((v, i) => [sx(i), sy(v)] as const);
  const d = smoothPath(pts);
  const [ex, ey] = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }} role="img" aria-label={label ?? `Trend from ${values[0]} to ${values[values.length - 1]}`}>
      <defs>
        <linearGradient id={`tl${id}`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={width} y2="0">
          <stop offset="0" stopColor={color} stopOpacity="0.35" />
          <stop offset="0.7" stopColor={color} />
          <stop offset="1" stopColor={color2} />
        </linearGradient>
        <linearGradient id={`ta${id}`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={height}>
          <stop offset="0" stopColor={color} stopOpacity="0.2" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`th${id}`}>
          <stop offset="0" stopColor={color2} stopOpacity="0.75" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </radialGradient>
      </defs>
      {target !== null && (
        <line x1="0" x2={width} y1={sy(target)} y2={sy(target)} stroke="#FFE4AC" strokeOpacity="0.5" strokeDasharray="3 5" strokeLinecap="round" />
      )}
      <path d={`${d} L${ex.toFixed(1)},${height} L${pts[0][0].toFixed(1)},${height} Z`} fill={`url(#ta${id})`} style={{ opacity: drawn ? 1 : 0, transition: 'opacity 700ms ease' }} />
      <path d={d} fill="none" stroke={`url(#tl${id})`} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray={1} strokeDashoffset={drawn ? 0 : 1} style={{ transition: 'stroke-dashoffset 900ms cubic-bezier(.22,1,.36,1)' }} />
      <circle className="fx-glow" cx={ex} cy={ey} r={11} fill={`url(#th${id})`} style={{ opacity: drawn ? 1 : 0, transition: 'opacity 500ms ease 600ms' }} />
      <circle cx={ex} cy={ey} r={3.6} fill="#fff" stroke={color} strokeWidth={2} />
    </svg>
  );
}

/**
 * Spending bars: coral → peach vertical gradient, today brightest with a luminous cap.
 * Zero days render as a faint pill so the week keeps its rhythm.
 */
export function GradientBars({ values, labels, from = '#F07A62', to = '#FFCBA6', height = 56, highlightLast = true, format, max: maxIn }: { values: number[]; labels?: string[]; from?: string; to?: string; height?: number; highlightLast?: boolean; format?: (v: number) => string; max?: number }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const drawn = useDrawn();
  const n = Math.max(1, values.length);
  const W = 300;
  const labelH = labels ? 16 : 0;
  const chartH = height - labelH;
  const pos = values.map(nonNeg);
  const max = maxIn ?? Math.max(1, ...pos);
  const gap = n > 14 ? 4 : 10;
  const bw = (W - gap * (n - 1)) / n;
  return (
    <svg viewBox={`0 0 ${W} ${height}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label={format ? values.map((v, i) => `${labels?.[i] ?? i + 1}: ${format(v)}`).join(', ') : undefined}>
      <defs>
        <linearGradient id={`gb${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={to} />
          <stop offset="1" stopColor={from} />
        </linearGradient>
      </defs>
      {pos.map((_, i) => {
        const x = i * (bw + gap);
        const last = highlightLast && i === n - 1;
        if (pos[i] <= 0) return <rect key={i} x={x} y={chartH - 4} width={bw} height={4} rx={2} fill="rgba(255,255,255,0.08)" />;
        const h = Math.max(6, (pos[i] / max) * (chartH - 2));
        return (
          <g key={i} style={{ transformOrigin: `${x + bw / 2}px ${chartH}px`, transform: drawn ? 'scaleY(1)' : 'scaleY(0)', transition: `transform 650ms cubic-bezier(.22,1,.36,1) ${i * 30}ms` }}>
            <rect x={x} y={chartH - h} width={bw} height={h} rx={Math.min(6, bw / 2)} fill={`url(#gb${id})`} fillOpacity={last ? 1 : 0.5} />
            {last && <rect x={x + 2} y={chartH - h + 1.5} width={bw - 4} height={2} rx={1} fill="#fff" fillOpacity={0.6} />}
          </g>
        );
      })}
      {labels?.map((l, i) => (
        <text key={i} x={i * (bw + gap) + bw / 2} y={height - 3} textAnchor="middle" className="chart-axis" style={highlightLast && i === n - 1 ? { fill: to } : undefined}>
          {l}
        </text>
      ))}
    </svg>
  );
}

/** Segmented progress (reading): `segments` cells, the partial one filled proportionally. `null` → empty, neutral. */
export function SegmentedProgress({ value, segments = 12, color = 'var(--reading)', color2 = 'var(--reading-2)', height = 6, label }: { value: number | null; segments?: number; color?: string; color2?: string; height?: number; label?: string }) {
  const drawn = useDrawn();
  const v = value === null ? 0 : Math.max(0, Math.min(1, value));
  return (
    <div
      className="segbar"
      style={{ gridTemplateColumns: `repeat(${segments}, 1fr)`, height, '--seg-c': color, '--seg-c2': color2 } as CSSProperties}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(v * 100)}
    >
      {Array.from({ length: segments }, (_, i) => {
        const f = Math.max(0, Math.min(1, v * segments - i));
        return (
          <i key={i}>
            <b style={{ transform: `scaleX(${drawn ? f : 0})`, transitionDelay: `${i * 25}ms` }} />
          </i>
        );
      })}
    </div>
  );
}
