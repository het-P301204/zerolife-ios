/**
 * ZeroLife data contract.
 *
 * Every synced record lives in a Postgres table named `zerolife_<table>` in the
 * independent ZeroLife Supabase project, and in an IndexedDB object store of the
 * same short name on the device. Field names are snake_case and identical on
 * both sides so the sync layer can move rows without per-table mapping.
 *
 * Envelope (present on every synced table):
 *   user_id            uuid   — owner; primary key is (user_id, id)
 *   id                 text   — client-generated; deterministic for natural keys
 *   created_at         timestamptz
 *   updated_at         timestamptz — set by the server on every write (pull cursor)
 *   client_updated_at  timestamptz — set by the client; last-writer-wins guard
 *   deleted_at         timestamptz | null — soft delete (tombstone for sync)
 */

export type ISODate = string; // YYYY-MM-DD (local calendar date in the user's timezone)
export type ISOTime = string; // full ISO timestamp

export interface Envelope {
  id: string;
  user_id?: string | null;
  created_at: ISOTime;
  updated_at?: ISOTime | null;
  client_updated_at: ISOTime;
  deleted_at?: ISOTime | null;
}

/* ───────────────────────── Settings ───────────────────────── */

export type PerformanceMode = 'saver' | 'balanced' | 'enhanced';
export type WeightMode = 'loss' | 'gain' | 'maintain';
export type QuoteMode = 'general' | 'gita' | 'mixed' | 'gym_discipline' | 'custom';
export type GitaLang = 'en' | 'hi' | 'gu';
export type LearningModule = 'cyber' | 'growth';

/** A user-managed learning topic (cybersecurity or self-growth). Learning/growth logs store the topic id in `category`. */
export interface LearningTopic {
  id: string; // defaults: `t_<module>_<slug>`; custom: uid('t_')
  module: LearningModule;
  name: string; // unique per module (case-insensitive) among non-archived topics
  color: string; // hex
  icon: string; // icon key, see ui/icons.tsx
  order: number;
  archived: boolean; // archived topics keep their history; never deleted
  weeklyTargetMin: number | null; // null = no target → neutral progress, never an invented %
}

export interface LifeScoreWeights {
  routine: number;
  fitness: number;
  cyber: number;
  reading: number;
  growth: number;
}

export interface SettingsData {
  displayName: string;
  timezone: string; // IANA, default Asia/Kolkata
  currency: 'INR';
  onboarded: boolean;
  performanceMode: PerformanceMode;
  ambientMotion: boolean; // continuous ambient drift; off by default, enhanced only
  atmosphere: boolean; // time-of-day accent on headers/hero (evaluated on open/resume/render, never on a timer)
  privacy: { maskInApp: boolean }; // mask weight, spending and goal numbers in the app until tapped
  achievementsEnabled: boolean;
  celebrationAnimations: boolean;
  /** fraction of eligible activities that must be completed for a day to count toward the streak */
  streakThreshold: number;
  office: { start: string; end: string; enabled: boolean }; // "10:30" / "18:30"
  weightGoal: {
    mode: WeightMode;
    startKg: number | null;
    targetKg: number | null;
    startDate: ISODate | null;
    targetDate: ISODate | null;
  };
  gym: { weeklyTarget: number; monthlyTarget: number };
  reading: { dailyPages: number; yearlyBooks: number; primaryBookId: string | null };
  expenses: { monthlyBudgetMinor: number | null };
  water: { dailyMl: number };
  sleep: { targetHours: number; bedtimeBy: string }; // "23:30"
  learning: {
    weeklyMinutesGoal: number | null;
    cyberWeeklyMin: number | null;
    growthWeeklyMin: number | null;
    topics: LearningTopic[]; // empty → defaults from domain/topics.ts are used until the first edit
  };
  lifeScore: { enabled: boolean; weights: LifeScoreWeights };
  quotes: {
    mode: QuoteMode;
    categories: string[];
    hidden: string[];
    favorites: string[];
    custom: { id: string; t: string; c: string }[];
    gitaLang: GitaLang;
    showSanskrit: boolean;
    engine: {
      contextual: boolean; // ZeroWisdom context-aware selection
      mix: { context: number; pattern: number; gita: number; random: number }; // selection channels, normalised
      minRotateMin: number; // 45
      maxRotateMin: number; // 120
    };
  };
  widget: {
    hideWeight: boolean;
    hideExpenses: boolean;
    hideReadingTitle: boolean;
  };
  reminders: {
    enabled: boolean;
    quietStart: string; // "23:30"
    quietEnd: string; // "06:30"
    officeQuiet: boolean; // no non-essential reminders during office hours
    maxPerDay: number; // frequency cap across all reminders
    items: Record<string, { on: boolean; time: string }>;
  };
}

export interface SettingsRow extends Envelope {
  id: 'main';
  data: SettingsData;
}

/* ───────────────────────── Routine ───────────────────────── */

export type ActivityKind = 'sleep' | 'walk' | 'read' | 'growth' | 'cyber' | 'gym' | 'explore' | 'bedtime' | 'custom';
export type RoutineBlock = 'morning' | 'evening' | 'anytime';

export interface ActivityDef {
  id: string; // stable, e.g. "sleep8", "gym"; custom: "c_<random>"
  name: string; // "Slept for at least 8 hours"
  short: string; // "Sleep 8h" (widget card title)
  sub: string; // "Last night" (widget card subtitle)
  icon: string; // icon key, see ui/icons.tsx
  block: RoutineBlock;
  days: number[]; // 0 = Sunday … 6 = Saturday
  kind: ActivityKind;
}

/** A routine schedule effective from a date until the next version. Past versions are never rewritten. */
export interface RoutineVersion extends Envelope {
  effective_from: ISODate;
  activities: ActivityDef[];
}

export type EntryStatus = 'pending' | 'completed' | 'skipped' | 'not_applicable';
export type EntryReason = 'rest' | 'sick' | 'vacation' | 'other' | null;
export type EntrySource = 'app' | 'widget' | 'auto';

/** id = `re:<local_date>:<activity_id>` (deterministic, unique per day+activity) */
export interface RoutineEntry extends Envelope {
  local_date: ISODate;
  activity_id: string;
  status: EntryStatus;
  reason: EntryReason;
  note: string | null;
  completed_at: ISOTime | null;
  actual_time: string | null; // e.g. actual bedtime "23:10"
  source: EntrySource;
  op_id: string | null;
}

export interface Vacation extends Envelope {
  start_date: ISODate;
  end_date: ISODate;
  note: string | null;
}

/* ───────────────────────── Weight & body ───────────────────────── */

export interface WeightLog extends Envelope {
  local_date: ISODate;
  weight_kg: number; // numeric(6,2)
  note: string | null;
}

export interface BodyMeasurement extends Envelope {
  local_date: ISODate;
  waist_cm: number | null;
  chest_cm: number | null;
  hips_cm: number | null;
  arm_cm: number | null;
  thigh_cm: number | null;
  neck_cm: number | null;
  body_fat_pct: number | null;
  photo_attachment_id: string | null;
  note: string | null;
}

/* ───────────────────────── Gym ───────────────────────── */

export type WorkoutType = 'push' | 'pull' | 'legs' | 'upper' | 'lower' | 'full' | 'cardio' | 'custom';
export interface ExerciseSet { reps: number | null; kg: number | null }
export interface Exercise { name: string; sets: ExerciseSet[] }

export interface Workout extends Envelope {
  local_date: ISODate;
  type: WorkoutType;
  title: string | null;
  duration_min: number | null;
  exercises: Exercise[];
  notes: string | null;
}

/* ───────────────────────── Reading ───────────────────────── */

export type BookStatus = 'reading' | 'want' | 'completed' | 'paused' | 'abandoned';

export interface Book extends Envelope {
  title: string;
  author: string | null;
  genre: string | null;
  total_pages: number | null;
  current_page: number;
  status: BookStatus;
  start_date: ISODate | null;
  finish_date: ISODate | null;
  rating: number | null; // 1–5
  notes: string | null;
  cover_url: string | null; // https only
  cover_attachment_id: string | null;
  passages: { id: string; text: string; page: number | null }[];
  sort: number;
}

export interface ReadingSession extends Envelope {
  book_id: string;
  local_date: ISODate;
  start_page: number | null;
  end_page: number | null;
  pages: number;
  duration_min: number | null;
  note: string | null;
}

/* ───────────────────────── Expenses ───────────────────────── */

export type PaymentMethod = 'cash' | 'upi' | 'debit' | 'credit' | 'bank' | 'other';

export interface ExpenseCategory extends Envelope {
  name: string;
  icon: string;
  color: string; // hex
  sort: number;
  archived: boolean;
}

/** Money is stored as integer minor units (paise). */
export interface Expense extends Envelope {
  local_date: ISODate;
  amount_minor: number; // > 0, integer
  currency: 'INR';
  category_id: string;
  merchant: string | null;
  payment_method: PaymentMethod;
  notes: string | null;
  receipt_attachment_id: string | null;
  recurring_id: string | null;
  is_refund: boolean; // refunds subtract from every total (amount stays positive)
}

export type Cadence = 'weekly' | 'monthly' | 'yearly';

export interface RecurringExpense extends Envelope {
  name: string;
  amount_minor: number;
  category_id: string;
  payment_method: PaymentMethod;
  cadence: Cadence;
  next_date: ISODate;
  is_subscription: boolean;
  active: boolean;
  notes: string | null;
  anchor_day: number | null; // 1–31; monthly/yearly occurrences stay on this day, clamped per month
}

/* ───────────────────────── Learning & growth ───────────────────────── */

export interface LearningLog extends Envelope {
  local_date: ISODate;
  topic: string;
  category: string;
  duration_min: number | null;
  resources: string | null;
  notes: string | null;
  takeaways: string | null;
  practical: string | null;
  status: 'completed' | 'in_progress';
}

export interface LearningResource extends Envelope {
  title: string;
  url: string | null;
  category: string;
  status: 'todo' | 'in_progress' | 'done';
  notes: string | null;
}

export interface Certification extends Envelope {
  name: string;
  provider: string | null;
  target_date: ISODate | null;
  status: 'planned' | 'studying' | 'scheduled' | 'passed' | 'paused';
  progress_pct: number; // 0–100
  notes: string | null;
}

export interface GrowthLog extends Envelope {
  local_date: ISODate;
  category: string;
  activity: string;
  duration_min: number | null;
  notes: string | null;
  learned: string | null;
  reflection: string | null;
  resources: string | null;
  rating: number | null; // self-rated progress 1–5
}

/* ───────────────────────── Habits, goals, tasks ───────────────────────── */

export interface Habit extends Envelope {
  name: string;
  icon: string;
  color: string;
  days: number[]; // scheduled weekdays
  target_value: number | null; // quantity habits, e.g. 20 (pushups)
  unit: string | null;
  reminder_time: string | null;
  archived: boolean;
  sort: number;
}

/** id = `hl:<habit_id>:<local_date>` */
export interface HabitLog extends Envelope {
  habit_id: string;
  local_date: ISODate;
  value: number | null;
  status: 'done' | 'skipped' | 'rest';
  note: string | null;
}

export interface Goal extends Envelope {
  title: string;
  horizon: 'short' | 'long';
  type: 'numeric' | 'checklist';
  start_value: number | null;
  target_value: number | null;
  current_value: number | null;
  unit: string | null;
  target_date: ISODate | null;
  milestones: { id: string; title: string; done: boolean }[];
  status: 'active' | 'achieved' | 'paused' | 'dropped';
  notes: string | null;
}

export interface Task extends Envelope {
  title: string;
  notes: string | null;
  priority: 1 | 2 | 3 | 4; // 1 = highest
  due_date: ISODate | null;
  recurrence: 'none' | 'daily' | 'weekly' | 'monthly';
  subtasks: { id: string; title: string; done: boolean }[];
  reminder_at: ISOTime | null;
  completed_at: ISOTime | null;
}

/* ───────────────────────── Sleep, water, focus, journal, calendar ───────────────────────── */

/** id = `sl:<local_date>` where local_date is the WAKE-UP date */
export interface SleepLog extends Envelope {
  local_date: ISODate;
  bedtime: ISOTime | null;
  wake_time: ISOTime | null;
  duration_min: number | null;
  quality: number | null; // 1–5
  note: string | null;
}

export interface WaterLog extends Envelope {
  local_date: ISODate;
  ml: number;
}

export interface FocusSession extends Envelope {
  local_date: ISODate;
  kind: 'pomodoro' | 'custom' | 'break';
  label: string | null;
  started_at: ISOTime;
  ended_at: ISOTime | null;
  planned_min: number;
  actual_min: number | null;
  completed: boolean;
}

export interface JournalEntry extends Envelope {
  local_date: ISODate;
  title: string | null;
  body: string;
  mood: number | null; // 1–5
  gratitude: string[];
  achievements: string[];
  tags: string[];
}

export interface CalendarEvent extends Envelope {
  title: string;
  local_date: ISODate;
  start_time: string | null;
  end_time: string | null;
  notes: string | null;
  color: string | null;
}

/* ───────────────────────── Wisdom & achievements ───────────────────────── */

/** id = `qh:<source>:<slot>` with slot 0..199 — bounded by construction (see docs/V2_CONTRACTS.md §B). */
export interface QuoteHistory extends Envelope {
  quote_id: string;
  shown_at: ISOTime;
  source: 'app' | 'widget';
  tags: string[] | null; // ZeroWisdom context tags the quote was chosen for
}

/** id = `gv:<ch>.<v>` */
export interface GitaProgress extends Envelope {
  ch: number;
  v: number;
  read_at: ISOTime | null;
  favorite: boolean;
  reflection: string | null;
}

/** id = `ach:<key>` */
export interface AchievementUnlock extends Envelope {
  key: string;
  unlocked_at: ISOTime;
}

/** Metadata for a private file in storage bucket `zerolife-private` at `<user_id>/<id>`. */
export interface Attachment extends Envelope {
  kind: 'receipt' | 'photo' | 'cover';
  mime: string;
  size: number;
  storage_path: string | null; // null until uploaded
  local_date: ISODate | null;
}

/* ───────────────────────── Registry ───────────────────────── */

export interface TableMap {
  settings: SettingsRow;
  routine_versions: RoutineVersion;
  routine_entries: RoutineEntry;
  vacations: Vacation;
  weight_logs: WeightLog;
  body_measurements: BodyMeasurement;
  workouts: Workout;
  books: Book;
  reading_sessions: ReadingSession;
  expense_categories: ExpenseCategory;
  expenses: Expense;
  recurring_expenses: RecurringExpense;
  learning_logs: LearningLog;
  learning_resources: LearningResource;
  certifications: Certification;
  growth_logs: GrowthLog;
  habits: Habit;
  habit_logs: HabitLog;
  goals: Goal;
  tasks: Task;
  sleep_logs: SleepLog;
  water_logs: WaterLog;
  focus_sessions: FocusSession;
  journal_entries: JournalEntry;
  events: CalendarEvent;
  quote_history: QuoteHistory;
  gita_progress: GitaProgress;
  achievements: AchievementUnlock;
  attachments: Attachment;
}

export type TableName = keyof TableMap;

export const TABLES: TableName[] = [
  'settings',
  'routine_versions',
  'routine_entries',
  'vacations',
  'weight_logs',
  'body_measurements',
  'workouts',
  'books',
  'reading_sessions',
  'expense_categories',
  'expenses',
  'recurring_expenses',
  'learning_logs',
  'learning_resources',
  'certifications',
  'growth_logs',
  'habits',
  'habit_logs',
  'goals',
  'tasks',
  'sleep_logs',
  'water_logs',
  'focus_sessions',
  'journal_entries',
  'events',
  'quote_history',
  'gita_progress',
  'achievements',
  'attachments',
];

/** Tables whose rows carry a `local_date` column (indexed for date-range queries). */
export const DATED_TABLES: TableName[] = [
  'routine_entries',
  'weight_logs',
  'body_measurements',
  'workouts',
  'reading_sessions',
  'expenses',
  'learning_logs',
  'growth_logs',
  'habit_logs',
  'sleep_logs',
  'water_logs',
  'focus_sessions',
  'journal_entries',
  'events',
];

/** Never sent to widget endpoints under any circumstances. */
export const PRIVATE_TABLES: TableName[] = ['journal_entries', 'attachments', 'body_measurements'];
