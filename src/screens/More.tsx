/* More: a control centre. Large tiles for Cybersecurity and Self-growth, a grid of life modules with
   real stats (no descriptions), compact module shortcuts and quick access to settings. */
import { useMemo, type CSSProperties } from 'react';
import { m } from 'motion/react';
import {
  Scale, IndianRupee, BookOpen, Dumbbell, ShieldCheck, Mic, Repeat, Target, ListTodo, Moon, Droplet, Timer, NotebookPen, CalendarDays, Quote, ScrollText, Trophy, Settings, Search,
  Palette, Smartphone, EyeOff, KeyRound, Bell, Database, Cloud, Gauge, type LucideIcon,
} from 'lucide-react';
import { useTable } from '../data/store';
import { useSettings } from '../data/actions';
import { useToday } from '../domain/hooks';
import { minutesBetween, sleepDuration, waterOn } from '../domain/metrics';
import { go } from '../ui/router';
import { Wordmark, MadeBy } from '../ui/kit';
import { GlassIcon, useInteractionFx } from '../ui/glass';
import { StatusMark } from '../ui/controls';
import { MODULE, type ModuleKey } from '../ui/tokens';
import { openSearch, prefetchSearch } from '../ui/search-state';
import { motionAllowed } from '../ui/perf';
import { startOfWeek, startOfMonth, dow, fmtShortDate } from '../lib/date';
import { cls } from '../lib/util';

let revealed = false;
const live = <T extends { deleted_at?: string | null }>(xs: T[]) => xs.filter((x) => !x.deleted_at);
const hm = (min: number) => `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0')}m`;

export default function More() {
  const s = useSettings();
  const today = useToday();
  const learning = useTable('learning_logs');
  const growth = useTable('growth_logs');
  const sleep = useTable('sleep_logs');
  const water = useTable('water_logs');
  const focus = useTable('focus_sessions');
  const goals = useTable('goals');
  const habits = useTable('habits');
  const habitLogs = useTable('habit_logs');
  const tasks = useTable('tasks');
  const journal = useTable('journal_entries');

  const wk = startOfWeek(today);
  const stats = useMemo(() => {
    const lastSleep = live(sleep)
      .filter((l) => l.local_date <= today)
      .sort((a, b) => (a.local_date < b.local_date ? 1 : -1))
      .map(sleepDuration)
      .find((d): d is number => d !== null);
    const scheduled = live(habits).filter((h) => !h.archived && h.days.includes(dow(today)));
    const doneIds = new Set(live(habitLogs).filter((l) => l.local_date === today && l.status === 'done').map((l) => l.habit_id));
    return {
      cyber: minutesBetween(learning, wk, today),
      growth: minutesBetween(growth, wk, today),
      sleep: lastSleep ?? null,
      water: waterOn(water, today),
      focus: live(focus)
        .filter((f) => f.local_date === today && f.kind !== 'break')
        .reduce((a, f) => a + (f.actual_min ?? (f.completed ? f.planned_min : 0)), 0),
      goals: live(goals).filter((g) => g.status === 'active').length,
      habits: { done: scheduled.filter((h) => doneIds.has(h.id)).length, total: scheduled.length },
      tasks: live(tasks).filter((t) => !t.completed_at).length,
      journal: live(journal).filter((j) => j.local_date >= startOfMonth(today) && j.local_date <= today).length,
    };
  }, [learning, growth, sleep, water, focus, goals, habits, habitLogs, tasks, journal, wk, today]);

  const cyberGoal = s.learning.cyberWeeklyMin ?? s.learning.weeklyMinutesGoal;
  const growthGoal = s.learning.growthWeeklyMin;
  const first = !revealed && motionAllowed();
  revealed = true;
  const enter = (i: number) => (first ? { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.03 * i, type: 'spring' as const, stiffness: 420, damping: 34 } } : {});

  const tiles: { key: ModuleKey; path: string; label: string; Icon: LucideIcon; value: string; unit?: string }[] = [
    { key: 'sleep', path: '/m/sleep', label: 'Sleep', Icon: Moon, value: stats.sleep === null ? '—' : hm(stats.sleep) },
    { key: 'water', path: '/m/water', label: 'Hydration', Icon: Droplet, value: (stats.water / 1000).toFixed(1), unit: `/ ${(s.water.dailyMl / 1000).toFixed(1)} L` },
    { key: 'focus', path: '/m/focus', label: 'Focus', Icon: Timer, value: String(stats.focus), unit: 'min' },
    { key: 'goals', path: '/m/goals', label: 'Goals', Icon: Target, value: String(stats.goals), unit: 'active' },
    { key: 'habits', path: '/m/habits', label: 'Habits', Icon: Repeat, value: stats.habits.total ? `${stats.habits.done}/${stats.habits.total}` : '—', unit: stats.habits.total ? 'today' : undefined },
    { key: 'tasks', path: '/m/tasks', label: 'Tasks', Icon: ListTodo, value: String(stats.tasks), unit: 'open' },
    { key: 'journal', path: '/m/journal', label: 'Journal', Icon: NotebookPen, value: String(stats.journal), unit: 'this month' },
    { key: 'calendar', path: '/m/calendar', label: 'Calendar', Icon: CalendarDays, value: fmtShortDate(today) },
    { key: 'wisdom', path: '/m/wisdom', label: 'Wisdom', Icon: Quote, value: String(s.quotes.favorites.length), unit: 'saved' },
  ];
  const minis: { key: ModuleKey; path: string; label: string; Icon: LucideIcon }[] = [
    { key: 'weight', path: '/m/weight', label: 'Weight', Icon: Scale },
    { key: 'expense', path: '/m/expenses', label: 'Expenses', Icon: IndianRupee },
    { key: 'reading', path: '/m/reading', label: 'Reading', Icon: BookOpen },
    { key: 'fitness', path: '/m/gym', label: 'Gym', Icon: Dumbbell },
    { key: 'wisdom', path: '/m/gita', label: 'Gita', Icon: ScrollText },
    { key: 'gold', path: '/m/achievements', label: 'Awards', Icon: Trophy },
  ];
  const access: { path: string; label: string; Icon: LucideIcon; color: string }[] = [
    { path: '/settings/appearance', label: 'Appearance', Icon: Palette, color: '#A5D2FF' },
    { path: '/settings/widgets', label: 'Widgets', Icon: Smartphone, color: MODULE.cyber.c },
    { path: '/settings/privacy', label: 'Privacy', Icon: EyeOff, color: MODULE.calendar.c },
    { path: '/settings/security', label: 'Security', Icon: KeyRound, color: MODULE.fitness.c },
    { path: '/settings/reminders', label: 'Reminders', Icon: Bell, color: MODULE.focus.c },
    { path: '/settings/data', label: 'Backup', Icon: Database, color: MODULE.reading.c },
    { path: '/settings/account', label: 'Account', Icon: Cloud, color: '#B9A0FF' },
    { path: '/settings/appearance', label: s.performanceMode === 'saver' ? 'Saver' : s.performanceMode === 'enhanced' ? 'Enhanced' : 'Balanced', Icon: Gauge, color: MODULE.goals.c },
  ];

  return (
    <div className="screen more">
      <div className="topbar">
        <h1 className="h-title">More</h1>
        <div className="row" style={{ gap: 8 }}>
          <StatusMark />
          <button type="button" className="icon-btn" onPointerDown={prefetchSearch} onClick={openSearch} aria-label="Search">
            <Search size={19} />
          </button>
          <button type="button" className="icon-btn" onClick={() => go('/settings')} aria-label="Settings">
            <Settings size={19} />
          </button>
        </div>
      </div>

      <m.div className="cc-hero" {...enter(0)}>
        <HeroTile tone="cyber" Icon={ShieldCheck} label="Cybersecurity" minutes={stats.cyber} goal={cyberGoal} onOpen={() => go('/m/cyber')} />
        <HeroTile tone="growth" Icon={Mic} label="Self-growth" minutes={stats.growth} goal={growthGoal} onOpen={() => go('/m/growth')} />
      </m.div>

      <m.div className="cc-grid" {...enter(1)}>
        {tiles.map((t) => (
          <button key={t.key} type="button" className="cc-tile" style={{ '--accent': MODULE[t.key].c } as CSSProperties} onClick={() => go(t.path)} aria-label={`${t.label}: ${t.value}${t.unit ? ` ${t.unit}` : ''}`}>
            <GlassIcon icon={t.Icon} color={t.key} size={34} />
            <span className="cc-label">{t.label}</span>
            <span className="cc-value num">
              {t.value}
              {t.unit && <small>{t.unit}</small>}
            </span>
          </button>
        ))}
      </m.div>

      <m.div className="cc-minis" {...enter(2)}>
        {minis.map((t) => (
          <button key={t.path} type="button" className="cc-mini" onClick={() => go(t.path)}>
            <GlassIcon icon={t.Icon} color={t.key} size={40} />
            <span>{t.label}</span>
          </button>
        ))}
      </m.div>

      <h2 className="h-section">Settings</h2>
      <m.div className="cc-access" {...enter(3)}>
        {access.map((a, i) => (
          <button key={`${a.path}-${i}`} type="button" className="cc-access-btn" onClick={() => go(a.path)}>
            <GlassIcon icon={a.Icon} color={a.color} size={30} />
            <span>{a.label}</span>
          </button>
        ))}
      </m.div>

      <div className="more-foot">
        <Wordmark size={20} />
        <MadeBy />
      </div>
    </div>
  );
}

function HeroTile({ tone, Icon, label, minutes, goal, onOpen }: { tone: 'cyber' | 'growth'; Icon: LucideIcon; label: string; minutes: number; goal: number | null; onOpen: () => void }) {
  const { ref, handlers } = useInteractionFx<HTMLButtonElement>();
  const ratio = goal ? Math.min(1, minutes / goal) : null;
  return (
    <button ref={ref} type="button" className={cls('cc-big has-fx', `tone-${tone}`)} style={{ '--accent': MODULE[tone].c, '--accent-2': MODULE[tone].c2 } as CSSProperties} onClick={onOpen} {...handlers} aria-label={`${label}: ${minutes} minutes this week`}>
      <GlassIcon icon={Icon} color={tone} size={44} />
      <span className="cc-big-label">{label}</span>
      <span className="cc-big-value num">
        {minutes}
        <small>min</small>
      </span>
      <span className="cc-big-sub tiny">{goal ? `of ${goal} this week` : 'this week'}</span>
      <span className="cc-big-bar" aria-hidden>
        <i style={{ transform: `scaleX(${ratio ?? 0})` }} />
      </span>
      <span className="fx-layer" aria-hidden />
    </button>
  );
}
