/* Global Search open state. Tiny and eager, so any screen can open the lazily loaded Search sheet. */
import { useSyncExternalStore } from 'react';

let open = false;
const ls = new Set<() => void>();
const set = (v: boolean) => {
  open = v;
  ls.forEach((f) => f());
};
export const openSearch = () => set(true);
export const closeSearch = () => set(false);
export function useSearchOpen(): boolean {
  return useSyncExternalStore(
    (fn) => {
      ls.add(fn);
      return () => ls.delete(fn);
    },
    () => open,
  );
}
/** Warm the Search chunk on first touch of a search button (so opening feels instant). */
let warmed = false;
export function prefetchSearch() {
  if (warmed) return;
  warmed = true;
  void import('../screens/Search');
}
