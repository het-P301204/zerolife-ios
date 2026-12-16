/**
 * Performance & battery governance.
 *   saver     — no glow, reduced transparency (solid surfaces instead of backdrop blur), minimal motion
 *   balanced  — default: static premium effects (gradients, glass chrome) plus short interaction animations
 *   enhanced  — richer interaction-triggered effects (spotlight, glare, glass sheets); still nothing idle
 * Nothing in ZeroLife animates continuously: no rAF loops, particles, shaders or animated gradients.
 * Finite animations stop entirely while the app is hidden (`.app-hidden`).
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { PerformanceMode } from '../data/tables';

const mq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const mqTransparency = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-reduced-transparency: reduce)') : null;

export function useReducedMotionPref(): boolean {
  return useSyncExternalStore(
    (fn) => {
      mq?.addEventListener('change', fn);
      return () => mq?.removeEventListener('change', fn);
    },
    () => Boolean(mq?.matches),
  );
}

let currentMode: PerformanceMode = 'balanced';
const modeListeners = new Set<() => void>();
export const perfMode = () => currentMode;
/** Re-renders when the performance mode changes. */
export function usePerfMode(): PerformanceMode {
  return useSyncExternalStore(
    (fn) => {
      modeListeners.add(fn);
      return () => modeListeners.delete(fn);
    },
    () => currentMode,
  );
}
/** Motion budget for JS-driven animation (CountUp, ring sweeps, sheet springs). */
export const motionAllowed = () => currentMode !== 'saver' && !mq?.matches && document.visibilityState === 'visible';
/** Glow, shine and spotlight effects (never in Saver). */
export const effectsAllowed = () => currentMode !== 'saver';
/** Interaction-only extras (spotlight, glare) reserved for Enhanced. */
export const richEffects = () => currentMode === 'enhanced' && !mq?.matches;
/** Backdrop blur is worth its cost (not in Saver, supported, transparency not reduced). */
export const blurAllowed = () =>
  currentMode !== 'saver' && !mqTransparency?.matches && typeof CSS !== 'undefined' && (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'));

export function useApplyPerformance(mode: PerformanceMode, ambient: boolean) {
  useEffect(() => {
    currentMode = mode;
    const root = document.documentElement;
    root.classList.remove('perf-saver', 'perf-balanced', 'perf-enhanced');
    root.classList.add(`perf-${mode}`);
    root.classList.toggle('ambient', mode === 'enhanced' && ambient && !mq?.matches);
    root.classList.toggle('no-blur', !blurAllowed());
    modeListeners.forEach((f) => f());
  }, [mode, ambient]);

  useEffect(() => {
    const onVis = () => document.documentElement.classList.toggle('app-hidden', document.visibilityState !== 'visible');
    onVis();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
}
