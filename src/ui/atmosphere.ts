/**
 * Adaptive atmosphere: a time-of-day accent for headers and hero accents only (never semantic colours).
 * Evaluated on open, on resume (visibilitychange) and on render. No timers, no animated backgrounds.
 * Off when `settings.atmosphere` is false or in Saver mode; the brand lavender is used instead.
 */
import { useEffect, useState } from 'react';
import { zonedParts } from '../lib/date';
import { ATMOSPHERE, type AtmospherePhase } from './tokens';
import type { PerformanceMode } from '../data/tables';

export const BRAND_ACCENT = '#CBADFF';

/** 05–12 morning · 12–17 afternoon · 17–21 evening · 21–05 night (local time in the user's timezone). */
export function phaseAt(tz: string, now: Date = new Date()): AtmospherePhase {
  const h = zonedParts(now, tz).hour;
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 17) return 'afternoon';
  if (h >= 17 && h < 21) return 'evening';
  return 'night';
}

export interface Atmosphere {
  phase: AtmospherePhase;
  accent: string; // hex
  active: boolean;
}

function resolve(enabled: boolean, mode: PerformanceMode, tz: string): Atmosphere {
  const phase = phaseAt(tz);
  const active = enabled && mode !== 'saver';
  return { phase, accent: active ? ATMOSPHERE[phase] : BRAND_ACCENT, active };
}

/** Applies `--atmos` and `data-atmos` on <html>; returns the current atmosphere. Call once (App). */
export function useAtmosphere(enabled: boolean, mode: PerformanceMode, tz: string): Atmosphere {
  const [a, setA] = useState(() => resolve(enabled, mode, tz));
  // Re-evaluated on every render of the caller (cheap) and on resume.
  const next = resolve(enabled, mode, tz);
  if (next.phase !== a.phase || next.accent !== a.accent || next.active !== a.active) setA(next);
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') setA(resolve(enabled, mode, tz));
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [enabled, mode, tz]);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--atmos', a.accent);
    root.dataset.atmos = a.active ? a.phase : 'off';
  }, [a]);
  return a;
}
