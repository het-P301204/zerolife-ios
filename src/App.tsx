import { lazy, Suspense, useEffect, useState } from 'react';
import { AnimatePresence, LazyMotion, MotionConfig, domMax, m } from 'motion/react';
import { usePath, tabOf } from './ui/router';
import { GlassNav, QuickAddFab } from './ui/nav';
import { Toasts, ConfirmHost, toast } from './ui/overlays';
import { useApplyPerformance, useReducedMotionPref } from './ui/perf';
import { useAtmosphere } from './ui/atmosphere';
import { useSearchOpen } from './ui/search-state';
import { useSettings } from './data/actions';
import { useAchievementSync } from './domain/useAchievements';
import { Home } from './screens/Home';
import { Routine } from './screens/Routine';
import { QuickAddSheet, openQuickAdd, QUICK_KINDS, type QuickKind } from './screens/QuickAdd';
import { Skeleton } from './ui/kit';

const Insights = lazy(() => import('./screens/Insights'));
const More = lazy(() => import('./screens/More'));
const Settings = lazy(() => import('./screens/Settings'));
const Onboarding = lazy(() => import('./screens/Onboarding'));
const Modules = lazy(() => import('./screens/modules'));
const SearchSheet = lazy(() => import('./screens/Search'));

function Fallback() {
  return (
    <div className="screen">
      <Skeleton h={28} w="40%" />
      <div style={{ height: 16 }} />
      <Skeleton h={160} r={24} />
      <div style={{ height: 12 }} />
      <Skeleton h={110} r={20} />
    </div>
  );
}

export function App() {
  const path = usePath();
  const s = useSettings();
  const reduced = useReducedMotionPref();
  const searchOpen = useSearchOpen();
  // Search is lazy: mount it on first open and keep it mounted so its sheet can animate out.
  const [searchMounted, setSearchMounted] = useState(false);
  if (searchOpen && !searchMounted) setSearchMounted(true);
  useApplyPerformance(s.performanceMode, s.ambientMotion);
  useAtmosphere(s.atmosphere, s.performanceMode, s.timezone);
  useAchievementSync(); // D-19: app-wide unlocks; renders nothing, no timers while idle.
  const tab = tabOf(path);

  useEffect(() => {
    // Service worker: prompt for updates instead of reloading mid-entry.
    if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
    import('virtual:pwa-register').then(({ registerSW }) => {
      const update = registerSW({
        onNeedRefresh() {
          toast('Update ready', { kind: 'info', ms: 12000, action: { label: 'Reload', run: () => void update(true) } });
        },
        onOfflineReady() {
          toast('Ready to work offline', { kind: 'info' });
        },
      });
    });
  }, []);

  useEffect(() => {
    // Deep links like #/add/expense (e.g. from an iOS Shortcut). Only known actions are honoured.
    const mt = path.match(/^\/add\/(\w+)$/);
    if (mt) {
      const kind = QUICK_KINDS.includes(mt[1] as QuickKind) ? (mt[1] as QuickKind) : null;
      location.replace('#/home');
      openQuickAdd(kind);
      return;
    }
    // New screen starts at the top.
    window.scrollTo(0, 0);
  }, [path]);

  let screen;
  if (path.startsWith('/home') || path === '/') screen = <Home />;
  else if (path.startsWith('/routine')) screen = <Routine key={path} initial={path.split('/')[2]} />;
  else if (path.startsWith('/insights')) screen = <Insights />;
  else if (path.startsWith('/settings')) screen = <Settings path={path} />;
  else if (path.startsWith('/m/')) screen = <Modules path={path} />;
  else screen = <More />;

  return (
    <MotionConfig reducedMotion={reduced || s.performanceMode === 'saver' ? 'always' : 'user'}>
      <LazyMotion features={domMax} strict>
        <div className="atmos" aria-hidden />
        <div className="app">
          <Suspense fallback={<Fallback />}>
            <AnimatePresence mode="wait" initial={false}>
              <m.main key={path.split('/').slice(0, 3).join('/')} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}>
                {screen}
              </m.main>
            </AnimatePresence>
          </Suspense>
        </div>
        <GlassNav active={tab} trailing={<QuickAddFab onOpen={() => openQuickAdd()} />} />
        <QuickAddSheet />
        {searchMounted && (
          <Suspense fallback={null}>
            <SearchSheet />
          </Suspense>
        )}
        <Toasts />
        <ConfirmHost />
        {!s.onboarded && (
          <Suspense fallback={null}>
            <Onboarding />
          </Suspense>
        )}
      </LazyMotion>
    </MotionConfig>
  );
}
