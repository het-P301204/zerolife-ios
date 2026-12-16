/* Bottom sheets (drag to dismiss, keyboard-aware; optional glass), swipe-to-dismiss toasts with undo, and confirm dialogs. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m, useDragControls, type PanInfo } from 'motion/react';
import { X, CircleCheck, CircleAlert, Info } from 'lucide-react';
import { cls } from '../lib/util';

/* ─── Sheet ─── */
function useKeyboardInset(active: boolean) {
  const [kb, setKb] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return;
    const on = () => setKb(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    on();
    vv.addEventListener('resize', on);
    vv.addEventListener('scroll', on);
    return () => {
      vv.removeEventListener('resize', on);
      vv.removeEventListener('scroll', on);
      setKb(0);
    };
  }, [active]);
  return kb;
}

/**
 * Bottom sheet. `glass` renders real translucency (use for compact sheets such as Quick Add or Search;
 * Saver / no-blur fall back to solid). `ariaLabel` names the dialog when `title` is not a string.
 */
export function Sheet({ open, onClose, title, children, footer, glass = false, ariaLabel, className }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; footer?: ReactNode; glass?: boolean; ariaLabel?: string; className?: string }) {
  const kb = useKeyboardInset(open);
  const controls = useDragControls();
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);
  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > 110 || info.velocity.y > 650) onClose();
  };
  // Portal to <body>: screens live inside .app's stacking context, which sits below the nav and FAB.
  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <m.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.22 }} onClick={onClose} />
          <m.div
            className={cls('sheet', glass && 'is-glass', className)}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
            style={{ bottom: kb, maxHeight: kb ? `calc(100dvh - ${kb}px - var(--safe-top) - 12px)` : undefined, paddingBottom: kb ? 12 : undefined }}
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', stiffness: 420, damping: 40, mass: 0.9 }}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            dragListener={false}
            dragControls={controls}
            onDragEnd={onDragEnd}
          >
            <div className="sheet-grab" style={{ touchAction: 'none', paddingBottom: 2 }} onPointerDown={(e) => controls.start(e)}>
              <div className="sheet-handle" />
              {title !== undefined && (
                <div className="sheet-head">
                  <h2>{title}</h2>
                  <button className="icon-btn sm" onClick={onClose} aria-label="Close">
                    <X size={18} />
                  </button>
                </div>
              )}
            </div>
            <div className="sheet-body">{children}</div>
            {footer && <div style={{ padding: '8px 20px 4px', flex: 'none' }}>{footer}</div>}
          </m.div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/* ─── Toasts ─── */
interface ToastItem {
  id: number;
  text: string;
  kind: 'ok' | 'err' | 'info';
  action?: { label: string; run: () => void };
}
let toasts: ToastItem[] = [];
const listeners = new Set<() => void>();
let seq = 0;
const emit = () => listeners.forEach((f) => f());
function dismissToast(id: number) {
  toasts = toasts.filter((x) => x.id !== id);
  emit();
}
export function toast(text: string, opts: { kind?: ToastItem['kind']; action?: ToastItem['action']; ms?: number } = {}) {
  const t: ToastItem = { id: ++seq, text, kind: opts.kind ?? 'ok', action: opts.action };
  // At most two at once: a third stacked toast covers the whole Routine hero during quick completions.
  toasts = [...toasts.slice(-1), t];
  emit();
  setTimeout(() => dismissToast(t.id), opts.ms ?? (opts.action ? 5000 : 2600));
}
export function Toasts() {
  const list = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => toasts,
  );
  return (
    <div className="toasts" aria-live="polite">
      <AnimatePresence>
        {list.map((t) => (
          <m.div
            key={t.id}
            className="toast"
            role={t.kind === 'err' ? 'alert' : 'status'}
            initial={{ opacity: 0, y: -16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -14, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 520, damping: 38 }}
            drag
            dragConstraints={{ top: 0, bottom: 0, left: 0, right: 0 }}
            dragElastic={{ top: 0.7, bottom: 0.08, left: 0.6, right: 0.6 }}
            dragSnapToOrigin
            onDragEnd={(_, info) => {
              if (info.offset.y < -28 || info.velocity.y < -320 || Math.abs(info.offset.x) > 90 || Math.abs(info.velocity.x) > 600) dismissToast(t.id);
            }}
          >
            {t.kind === 'ok' ? <CircleCheck size={18} color="var(--ok)" aria-hidden /> : t.kind === 'err' ? <CircleAlert size={18} color="var(--danger)" aria-hidden /> : <Info size={18} color="var(--info)" aria-hidden />}
            <span className="grow">{t.text}</span>
            {t.action && (
              <button
                className="link-btn"
                style={{ minHeight: 36, padding: '6px 8px' }}
                onClick={() => {
                  t.action!.run();
                  dismissToast(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
          </m.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/* ─── Confirm ─── */
interface ConfirmReq {
  title: string;
  body?: string;
  confirm?: string;
  danger?: boolean;
  typed?: string; // require typing this word
  resolve: (v: boolean) => void;
}
let confirmReq: ConfirmReq | null = null;
const cl = new Set<() => void>();
export function confirmDialog(o: Omit<ConfirmReq, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    confirmReq = { ...o, resolve };
    cl.forEach((f) => f());
  });
}
export function ConfirmHost() {
  const req = useSyncExternalStore(
    (fn) => {
      cl.add(fn);
      return () => cl.delete(fn);
    },
    () => confirmReq,
  );
  const [typed, setTyped] = useState('');
  const close = (v: boolean) => {
    req?.resolve(v);
    confirmReq = null;
    setTyped('');
    cl.forEach((f) => f());
  };
  return (
    <AnimatePresence>
      {req && (
        <>
          <m.div className="scrim" style={{ zIndex: 69 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => close(false)} />
          <m.div className="dialog" role="alertdialog" aria-modal="true" initial={{ opacity: 0, scale: 0.94, x: '-50%', y: '-46%' }} animate={{ opacity: 1, scale: 1, x: '-50%', y: '-50%' }} exit={{ opacity: 0, scale: 0.96 }} transition={{ type: 'spring', stiffness: 480, damping: 34 }}>
            <h3 style={{ margin: '0 0 6px', fontSize: 18, letterSpacing: '-0.01em' }}>{req.title}</h3>
            {req.body && <p className="muted small" style={{ margin: '0 0 16px' }}>{req.body}</p>}
            {req.typed && <input className="input" style={{ marginBottom: 14 }} placeholder={`Type ${req.typed} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" />}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn ghost sm" onClick={() => close(false)}>
                Cancel
              </button>
              <button className={`btn sm ${req.danger ? 'danger' : ''}`} disabled={Boolean(req.typed) && typed.trim().toUpperCase() !== req.typed} onClick={() => close(true)}>
                {req.confirm ?? 'Confirm'}
              </button>
            </div>
          </m.div>
        </>
      )}
    </AnimatePresence>
  );
}
