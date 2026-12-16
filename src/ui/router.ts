/* Tiny hash router: #/home, #/routine, #/insights, #/more, #/m/<module>, #/settings/<section> */
import { useSyncExternalStore } from 'react';

export type Tab = 'home' | 'routine' | 'insights' | 'more';

const getPath = () => {
  const h = location.hash.replace(/^#/, '');
  return h && h.startsWith('/') ? h : '/home';
};

const listeners = new Set<() => void>();
window.addEventListener('hashchange', () => listeners.forEach((f) => f()));

export function usePath(): string {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getPath,
  );
}

let depth = 0;
export function go(path: string) {
  if (getPath() === path) return;
  depth++;
  location.hash = path;
}
export function goTab(tab: Tab) {
  depth = 0;
  location.replace(`#/${tab}`);
}
export function back(fallback: string = '/more') {
  if (depth > 0) {
    depth--;
    history.back();
  } else location.replace(`#${fallback}`);
}

export function tabOf(path: string): Tab {
  const seg = path.split('/')[1];
  if (seg === 'home' || seg === 'routine' || seg === 'insights') return seg;
  return 'more';
}
