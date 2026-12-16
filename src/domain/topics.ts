/**
 * Learning topics (docs/V2_CONTRACTS.md §A).
 *
 * - Until the first edit `settings.learning.topics` is empty and the defaults are derived from
 *   CYBER_CATEGORIES / GROWTH_CATEGORIES (without "Custom"), ids `t_<module>_<slug>`.
 * - The first edit materialises both modules' lists into settings, then edits apply to that list.
 * - Names are unique per module among active (non-archived) topics, case-insensitively.
 * - Removal is archive-only; logs are never touched. Logs store the topic id in `category`;
 *   older logs that stored a name resolve by case-insensitive name.
 */
import { useMemo } from 'react';
import type { GrowthLog, ISODate, LearningLog, LearningModule, LearningTopic, SettingsData } from '../data/tables';
import { CYBER_CATEGORIES, GROWTH_CATEGORIES } from '../data/defaults';
import { getSettings, updateSettings, useSettings } from '../data/actions';
import { addDays, startOfWeek } from '../lib/date';
import { uid } from '../lib/util';

export const TOPIC_NAME_MAX = 60;
const MODULES: LearningModule[] = ['cyber', 'growth'];
const PALETTE: Record<LearningModule, string[]> = {
  cyber: ['#83C8FF', '#6FB6F2', '#8FD3E8', '#9DB8EB', '#7FA7F5', '#A5D2FF', '#76C7D9'],
  growth: ['#F3A2D7', '#E8A9C9', '#F2A7C3', '#D8BBFC', '#EDA4D6', '#F0B6A8', '#E4AB96'],
};
const ICON: Record<LearningModule, string> = { cyber: 'shield', growth: 'mic' };

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

/** The built-in defaults for a module (stable ids, order = category order). */
export function defaultTopics(module: LearningModule): LearningTopic[] {
  const names = (module === 'cyber' ? CYBER_CATEGORIES : GROWTH_CATEGORIES).filter((n) => n !== 'Custom');
  const pal = PALETTE[module];
  return names.map((name, i) => ({
    id: `t_${module}_${slugify(name)}`,
    module,
    name,
    color: pal[i % pal.length],
    icon: ICON[module],
    order: i,
    archived: false,
    weeklyTargetMin: null,
  }));
}

const byOrder = (a: LearningTopic, b: LearningTopic) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Every topic of a module (archived included), ordered. Uses the defaults until the list is materialised. */
export function topicsOf(module: LearningModule, learning: Pick<SettingsData['learning'], 'topics'> = getSettings().learning): LearningTopic[] {
  const stored = Array.isArray(learning.topics) ? learning.topics.filter((t) => t && t.module === module) : [];
  return (stored.length ? stored : defaultTopics(module)).slice().sort(byOrder);
}

/** All topics of both modules in their stored form (materialising defaults where needed). */
function materialised(): LearningTopic[] {
  const learning = getSettings().learning;
  return MODULES.flatMap((m) => topicsOf(m, learning));
}

function save(all: LearningTopic[]) {
  const s = getSettings();
  updateSettings({ learning: { ...s.learning, topics: all } });
}

const key = (name: string) => name.trim().toLocaleLowerCase();

function cleanName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (!n) throw new Error('Give the topic a name.');
  if (n.length > TOPIC_NAME_MAX) throw new Error(`Keep the name under ${TOPIC_NAME_MAX} characters.`);
  return n;
}

function assertUnique(all: LearningTopic[], module: LearningModule, name: string, exceptId: string | null) {
  const k = key(name);
  const clash = all.find((t) => t.module === module && !t.archived && t.id !== exceptId && key(t.name) === k);
  if (clash) throw new Error(`A topic called "${clash.name}" already exists.`);
}

/** Active topics (or all, with `includeArchived`) of a module, ordered; re-computed only when settings change. */
export function useTopics(module: LearningModule, opts: { includeArchived?: boolean } = {}): LearningTopic[] {
  const s = useSettings();
  const includeArchived = Boolean(opts.includeArchived);
  return useMemo(() => {
    const all = topicsOf(module, s.learning);
    return includeArchived ? all : all.filter((t) => !t.archived);
  }, [module, s.learning, includeArchived]);
}

export function addTopic(module: LearningModule, t: { name: string; color: string; icon: string; weeklyTargetMin: number | null }): LearningTopic {
  const all = materialised();
  const name = cleanName(t.name);
  assertUnique(all, module, name, null);
  const mine = all.filter((x) => x.module === module);
  const topic: LearningTopic = {
    id: uid('t_'),
    module,
    name,
    color: t.color || PALETTE[module][mine.length % PALETTE[module].length],
    icon: t.icon || ICON[module],
    order: mine.reduce((m, x) => Math.max(m, x.order), -1) + 1,
    archived: false,
    weeklyTargetMin: cleanTarget(t.weeklyTargetMin),
  };
  save([...all, topic]);
  return topic;
}

function cleanTarget(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10080) : null;
}

function findIndex(all: LearningTopic[], id: string): number {
  const i = all.findIndex((t) => t.id === id);
  if (i < 0) throw new Error('That topic no longer exists.');
  return i;
}

/** Rename / recolour / change icon / target / order. Renames are checked for duplicates. */
export function updateTopic(id: string, patch: Partial<Omit<LearningTopic, 'id' | 'module'>>): void {
  const all = materialised();
  const i = findIndex(all, id);
  const cur = all[i];
  const next: LearningTopic = { ...cur };
  if (patch.name !== undefined) next.name = cleanName(patch.name);
  if (patch.color !== undefined && typeof patch.color === 'string' && patch.color) next.color = patch.color;
  if (patch.icon !== undefined && typeof patch.icon === 'string' && patch.icon) next.icon = patch.icon;
  if (patch.weeklyTargetMin !== undefined) next.weeklyTargetMin = cleanTarget(patch.weeklyTargetMin);
  if (patch.order !== undefined && Number.isFinite(patch.order)) next.order = Number(patch.order);
  if (patch.archived !== undefined) next.archived = Boolean(patch.archived);
  if (!next.archived && (next.name !== cur.name || cur.archived)) assertUnique(all, cur.module, next.name, id);
  all[i] = next;
  save(all);
}

/** Hide a topic from pickers. Its logs keep their history and still resolve. */
export function archiveTopic(id: string): void {
  updateTopic(id, { archived: true });
}

/** Bring an archived topic back; refused if an active topic now has the same name. */
export function restoreTopic(id: string): void {
  updateTopic(id, { archived: false });
}

/** Apply a new order; ids not listed keep their relative order after the listed ones. */
export function reorderTopics(module: LearningModule, orderedIds: string[]): void {
  const all = materialised();
  const mine = all.filter((t) => t.module === module).sort(byOrder);
  const pos = new Map<string, number>();
  orderedIds.forEach((id) => {
    if (!pos.has(id)) pos.set(id, pos.size);
  });
  const ordered = [...mine.filter((t) => pos.has(t.id)).sort((a, b) => pos.get(a.id)! - pos.get(b.id)!), ...mine.filter((t) => !pos.has(t.id))];
  const order = new Map(ordered.map((t, i) => [t.id, i]));
  save(all.map((t) => (order.has(t.id) ? { ...t, order: order.get(t.id)! } : t)));
}

/** Resolve a log's `category` to a topic: by id, then case-insensitive name (active before archived). */
export function resolveTopic(module: LearningModule, category: string, topics: LearningTopic[] = topicsOf(module)): LearningTopic | null {
  if (typeof category !== 'string' || !category) return null;
  const mine = topics.filter((t) => t.module === module);
  const byId = mine.find((t) => t.id === category) ?? defaultTopics(module).find((t) => t.id === category && !mine.some((m) => m.id === t.id));
  if (byId) return mine.find((t) => t.id === byId.id) ?? byId;
  const k = key(category);
  return mine.find((t) => !t.archived && key(t.name) === k) ?? mine.find((t) => t.archived && key(t.name) === k) ?? null;
}

/** Display name for a log category (topic name, or the stored text when it matches no topic). */
export function topicLabel(module: LearningModule, category: string, topics?: LearningTopic[]): string {
  return resolveTopic(module, category, topics)?.name ?? category;
}

/* ─── Per-topic statistics ─── */

export interface TopicStats {
  topicId: string;
  minutes: number; // all-time logged minutes
  sessions: number; // all-time log count
  weekMinutes: number; // Monday-based week containing `today`
  streak: number; // consecutive days with a log, ending today (or yesterday when today has none yet)
  lastDate: ISODate | null;
  /** weekMinutes / weeklyTargetMin, uncapped; null when the topic has no target (never an invented %). */
  targetProgress: number | null;
}

type TopicLog = Pick<LearningLog | GrowthLog, 'local_date' | 'category' | 'duration_min'> & { deleted_at?: string | null };

/** Stats for every topic of a module, plus `unassigned` for logs whose category matches no topic. */
export function topicStatsAll(module: LearningModule, logs: TopicLog[], today: ISODate, topics: LearningTopic[] = topicsOf(module)): { byTopic: Map<string, TopicStats>; unassigned: { minutes: number; sessions: number } } {
  const mine = topics.filter((t) => t.module === module);
  const weekStart = startOfWeek(today);
  const acc = new Map<string, { minutes: number; sessions: number; week: number; dates: Set<ISODate>; last: ISODate | null }>();
  for (const t of mine) acc.set(t.id, { minutes: 0, sessions: 0, week: 0, dates: new Set(), last: null });
  const unassigned = { minutes: 0, sessions: 0 };
  const cache = new Map<string, LearningTopic | null>();
  for (const l of logs) {
    if (!l || l.deleted_at || l.local_date > today) continue;
    let topic = cache.get(l.category);
    if (topic === undefined) cache.set(l.category, (topic = resolveTopic(module, l.category, mine)));
    const mins = Math.max(0, Number(l.duration_min) || 0);
    const a = topic ? acc.get(topic.id) : undefined;
    if (!a) {
      unassigned.minutes += mins;
      unassigned.sessions++;
      continue;
    }
    a.minutes += mins;
    a.sessions++;
    if (l.local_date >= weekStart) a.week += mins;
    a.dates.add(l.local_date);
    if (!a.last || l.local_date > a.last) a.last = l.local_date;
  }
  const byTopic = new Map<string, TopicStats>();
  for (const t of mine) {
    const a = acc.get(t.id)!;
    byTopic.set(t.id, {
      topicId: t.id,
      minutes: a.minutes,
      sessions: a.sessions,
      weekMinutes: a.week,
      streak: streakOf(a.dates, today),
      lastDate: a.last,
      targetProgress: t.weeklyTargetMin && t.weeklyTargetMin > 0 ? a.week / t.weeklyTargetMin : null,
    });
  }
  return { byTopic, unassigned };
}

export function topicStats(module: LearningModule, topicId: string, logs: TopicLog[], today: ISODate, topics?: LearningTopic[]): TopicStats | null {
  return topicStatsAll(module, logs, today, topics).byTopic.get(topicId) ?? null;
}

function streakOf(dates: Set<ISODate>, today: ISODate): number {
  let d = dates.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (dates.has(d) && n < 3660) {
    n++;
    d = addDays(d, -1);
  }
  return n;
}
