/**
 * Micro-interaction controls. All motion is 150–350 ms, transform/opacity only, and finite.
 *   HoldButton   — hold-to-confirm for destructive actions
 *   SpringCheck  — drawn check with a spring pop
 *   StatusMark   — sync / state pill (synced, pending, offline, error, expired, local)
 *   Sensitive    — privacy mask for numbers (settings.privacy.maskInApp), tap to reveal
 *   PressGlare   — wrapper adding a glare sweep on press (Enhanced/Balanced, never Saver)
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Cloud, CloudOff, CircleDashed, CircleAlert, KeyRound, Smartphone, Eye } from 'lucide-react';
import { useSettings } from '../data/actions';
import { useSyncStatus, type SyncStatus } from '../data/store';
import { backendConfigured, syncNow } from '../data/backend';
import { go } from './router';
import { cls, haptic } from '../lib/util';

/* ─── HoldButton ─── */
export interface HoldButtonProps {
  onConfirm: () => void;
  children: ReactNode;
  /** Hold duration in ms (default 1000). */
  ms?: number;
  /** Danger styling (default true). */
  danger?: boolean;
  sm?: boolean;
  block?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}
/** Press and hold to confirm. A fill sweeps across while held; releasing early cancels. Keyboard: hold Enter/Space. */
export function HoldButton({ onConfirm, children, ms = 1000, danger = true, sm, block, disabled, ariaLabel, className }: HoldButtonProps) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const cancel = () => {
    window.clearTimeout(timer.current);
    setHolding(false);
  };
  const start = () => {
    if (disabled) return;
    window.clearTimeout(timer.current);
    setHolding(true);
    haptic();
    timer.current = window.setTimeout(() => {
      setHolding(false);
      haptic('success');
      onConfirm();
    }, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={cls('btn hold-btn', danger ? 'danger' : 'secondary', sm && 'sm', block && 'block', holding && 'is-holding', className)}
      style={{ '--hold-ms': `${ms}ms` } as CSSProperties}
      disabled={disabled}
      aria-label={ariaLabel ? `${ariaLabel}. Press and hold to confirm` : undefined}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          start();
        }
      }}
      onKeyUp={cancel}
    >
      <span className="hold-fill" aria-hidden />
      <span className="hold-label">{children}</span>
      {!ariaLabel && <span className="sr-only"> (press and hold to confirm)</span>}
    </button>
  );
}

/* ─── SpringCheck ─── */
/** A check mark that draws itself and pops with a spring when `on` becomes true. Decorative. */
export function SpringCheck({ on, size = 18, strokeWidth = 3, className }: { on: boolean; size?: number; strokeWidth?: number; className?: string }) {
  return (
    <svg className={cls('spring-check', on && 'on', className)} width={size} height={size} viewBox="0 0 24 24" aria-hidden focusable="false">
      <path d="M5 12.6l4.3 4.3L19.2 7" pathLength={1} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ─── StatusMark ─── */
export type SyncState = 'synced' | 'pending' | 'syncing' | 'offline' | 'error' | 'expired' | 'local';
export function syncStateOf(st: SyncStatus): SyncState {
  if (!backendConfigured || !st.signedIn) return 'local';
  if (st.lastError?.startsWith('Session expired')) return 'expired';
  if (!st.online) return 'offline';
  if (st.syncing) return 'syncing';
  if (st.lastError && !st.lastError.startsWith('Network')) return 'error';
  if (st.pending > 0 || st.lastError) return 'pending';
  return 'synced';
}
const SYNC_META: Record<SyncState, { label: (st: SyncStatus) => string; Icon: typeof Cloud }> = {
  synced: { label: () => 'Synced', Icon: Cloud },
  pending: { label: (st) => (st.pending ? `${st.pending} pending` : 'Pending'), Icon: Cloud },
  syncing: { label: () => 'Syncing', Icon: CircleDashed },
  offline: { label: () => 'Offline', Icon: CloudOff },
  error: { label: () => 'Retry', Icon: CircleAlert },
  expired: { label: () => 'Sign in', Icon: KeyRound },
  local: { label: () => 'On device', Icon: Smartphone },
};
/**
 * Compact sync state. Green synced, amber pending, grey offline, coral error (tap retries),
 * lavender expired session (tap opens Account). Cached data keeps showing while it refreshes.
 */
export function StatusMark({ hideWhenLocal = true, className }: { hideWhenLocal?: boolean; className?: string }) {
  const st = useSyncStatus();
  const state = syncStateOf(st);
  if (state === 'local' && (hideWhenLocal || !backendConfigured)) return null;
  const { label, Icon } = SYNC_META[state];
  const action = state === 'error' ? () => void syncNow() : state === 'expired' || state === 'local' ? () => go('/settings/account') : undefined;
  const content = (
    <>
      <i className="status-dot" aria-hidden />
      <Icon size={13} aria-hidden />
      <span>{label(st)}</span>
    </>
  );
  return action ? (
    <button type="button" className={cls('status-mark', `is-${state}`, className)} onClick={action} aria-label={`Sync: ${label(st)}`}>
      {content}
    </button>
  ) : (
    <span className={cls('status-mark', `is-${state}`, className)} role="status" aria-label={`Sync: ${label(st)}`}>
      {content}
    </span>
  );
}

/* ─── Sensitive ─── */
/**
 * Masks a value when Settings → Privacy → "Mask numbers in app" is on. Tap to reveal, tap again to hide.
 * Renders a real <button> while masked, so place it outside other buttons (BentoCard keeps it valid).
 */
export function Sensitive({ children, label = 'Value', className, passive = false }: { children: ReactNode; label?: string; className?: string; /** Non-interactive mask (a span, no reveal) for use inside another button, e.g. search rows. */ passive?: boolean }) {
  const s = useSettings();
  const [shown, setShown] = useState(false);
  if (!s.privacy.maskInApp) return <>{children}</>;
  if (passive)
    return (
      <span className={cls('sensitive is-masked is-passive', className)} role="img" aria-label={`${label} hidden`}>
        <span className="sensitive-value" aria-hidden>
          {children}
        </span>
      </span>
    );
  return (
    <button
      type="button"
      className={cls('sensitive', shown ? 'is-shown' : 'is-masked', className)}
      onClick={(e) => {
        e.stopPropagation();
        setShown((v) => !v);
      }}
      aria-label={shown ? `${label}. Tap to hide` : `${label} hidden. Tap to reveal`}
      aria-pressed={shown}
    >
      <span className="sensitive-value" aria-hidden={!shown}>
        {children}
      </span>
      {!shown && <Eye size={13} className="sensitive-eye" aria-hidden />}
    </button>
  );
}

/* ─── PressGlare ─── */
/** Adds a one-shot glare sweep when pressed. Pure CSS (`:active`), so there is no JS cost. */
export function PressGlare({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={cls('press-glare', className)} style={style}>
      {children}
    </div>
  );
}
