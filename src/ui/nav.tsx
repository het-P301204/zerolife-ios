/* Liquid glass navigation: 4 tabs with a sliding (rubber) indicator, plus a separate Quick Add FAB.
   Translucent with backdrop blur; solid fallback in Saver, without blur support, or with Reduce Transparency.
   The indicator is a single element moved with a CSS transform: no layout animation, nothing idle. */
import type { CSSProperties, ReactNode } from 'react';
import { House, ListChecks, ChartNoAxesColumn, LayoutGrid, Plus } from 'lucide-react';
import { goTab, type Tab } from './router';
import { cls } from '../lib/util';

const ITEMS: { id: Tab; label: string; Icon: typeof House }[] = [
  { id: 'home', label: 'Home', Icon: House },
  { id: 'routine', label: 'Routine', Icon: ListChecks },
  { id: 'insights', label: 'Insights', Icon: ChartNoAxesColumn },
  { id: 'more', label: 'More', Icon: LayoutGrid },
];

/** `trailing` renders beside the bar inside the same safe-area row (App passes the Quick Add FAB). */
export function GlassNav({ active, trailing }: { active: Tab; trailing?: ReactNode }) {
  const i = Math.max(0, ITEMS.findIndex((x) => x.id === active));
  return (
    <div className="nav-wrap">
      <nav className="glass-nav" aria-label="Primary" style={{ '--i': i } as CSSProperties}>
        <span className="nav-ind" aria-hidden />
        {ITEMS.map(({ id, label, Icon }) => (
          <button key={id} type="button" className={cls('nav-item', active === id && 'active')} onClick={() => goTab(id)} aria-current={active === id ? 'page' : undefined}>
            <Icon size={22} strokeWidth={active === id ? 2.3 : 2} aria-hidden />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      {trailing}
    </div>
  );
}

export function QuickAddFab({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="fab" onClick={onOpen} aria-label="Quick add">
      <Plus size={28} strokeWidth={2.4} aria-hidden />
    </button>
  );
}
