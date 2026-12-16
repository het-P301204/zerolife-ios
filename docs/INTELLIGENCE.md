# ZeroLife intelligence modules

Pure, local-first domain logic behind ZeroWisdom, the Personal Life Score, the Smart Daily Brief, Global Search, Reminders and Learning Topics. Everything runs on the in-memory store, works offline, uses no timers or polling, and never invents numbers. Contracts: [V2_CONTRACTS.md](V2_CONTRACTS.md) §A, §B, §E, §F and §H.

| Module | Files | Tests |
|---|---|---|
| ZeroWisdom | `src/domain/wisdomEngine.ts` (pure), `wisdomRuntime.ts` (store), `useWisdom.ts` (hook), `content-src/wisdom-tags.json` | `tests/intel-wisdom.test.ts` |
| Life Score | `src/domain/lifeScore.ts` | `tests/intel-lifescore.test.ts` |
| Daily Brief | `src/domain/brief.ts` | `tests/intel-brief.test.ts` |
| Search | `src/domain/search.ts` | `tests/intel-search.test.ts` |
| Reminders | `src/domain/reminders.ts` (pure), `remindersStore.ts` (store), `docs/fixtures/reminder-cases.json` | `tests/intel-reminders.test.ts` |
| Topics | `src/domain/topics.ts` | `tests/intel-topics.test.ts` |
| Shared | `src/domain/windows.ts` (activity windows) | (covered by the above) |

Gym days, net spend and kind lookup come from the shared helpers in `src/domain/metrics.ts` (`gymDays`, `kindIds`, `gymAttendance`, `gymDayStatus`, `spendBetween`), so the app, the Life Score and the snapshot agree.

## Activity windows (shared)

An open window is never a miss.
- A `morning` activity's window closes at `office.start` (default 10:30) on its own date. This holds even when office hours are switched off.
- `evening` and `anytime` activities close at the end of their date, so they are judged on the next day.
- `windowEnded(activity, date, today, nowMin, office)` is the single implementation.

## 1. ZeroWisdom

### Context detection: `detectContext(input) → { tags, primary }`
The function is pure. `gatherContextInput(today, now)` builds the input from the store: the last 8 days of scheduled activities with their statuses, today's routine version, workout dates, sleep logs, net month spend against the budget, gym days this month against the target, a 30-day streak, goals and quote history.

**Misses** count only for windows that closed in the last 24 hours:
- yesterday's evening items, all day;
- yesterday's morning items, until today's morning window closes;
- today's morning items, after office start.

A **miss** needs all of the following:
- The activity is eligible and not completed or exempt (`not_applicable`).
- The day is not a vacation.
- The day was **tracked**: at least one entry was recorded that day. A day with no entries at all is unknown, never a miss.
- For gym, no workout was logged that day.
- `sleep8` and `bedtime` count only when explicitly `skipped`. Their real signal is the sleep log.

| Tag | Rule (real data only) |
|---|---|
| `missed_gym` | gym missed in the window |
| `repeat_missed_gym` | gym missed, and the previous eligible, tracked gym day was missed too (rest, vacation and unknown days are skipped). Replaces `missed_gym`. |
| `missed_walk` / `missed_reading` / `missed_cyber` / `missed_growth` | that kind missed in the window |
| `many_missed` | ≥ 3 misses in the window |
| `short_sleep` | today's sleep log has a duration below `sleep.targetHours` |
| `late_bedtime` | last night's recorded bedtime (sleep log, else yesterday's bedtime entry `actual_time`) is after `sleep.bedtimeBy`. Compared on an evening axis, so 00:40 counts as after 23:30. |
| `over_budget` | budget set and net month-to-date spend (refunds subtracted) is above it |
| `gym_target_met` | gym days this month ≥ monthly target (> 0) |
| `long_streak` | routine streak ≥ 7 |
| `goal_achieved` | a goal with status `achieved` changed in the last 7 days |
| `all_done` | every eligible activity completed today or yesterday |
| `rest_day` | today is a vacation, every activity today is exempt, today's gym is exempt (rest/sick), or gym is part of the routine but not scheduled today (planned rest) |
| `normal` | nothing applies (never an empty list) |

**Ranking**
- Achievements lead (`goal_achieved`, `all_done`, `gym_target_met`, `long_streak`), then `rest_day`, then at most **two** setbacks.
- On a rest or vacation day all setbacks are dropped. Recovery is never a failure.
- **Anti-flooding.** Each setback's "leads" are counted: how many history rows in the last 7 days had it as `tags[0]`.
  - Setbacks sort by leads, then by base priority, so a setback that has just led gives way to a fresh one.
  - Once the top setback has led twice, `normal` leads instead.

### Tag map
`content-src/wisdom-tags.json` is the single source. `scripts/build-content.mjs` validates it (fixed vocabulary, string arrays, a warning for categories with no quotes). It then copies the map to `src/content/wisdom-tags.json` and adds it to `public/widget/quotes.json` as `tagMap`.

Empty lists, as used by `normal`, mean "no preference": the context channel uses the whole pool.

| Tag | Quote categories | Gita categories |
|---|---|---|
| missed_gym | discipline, consistency | discipline, consistency, focus_on_actions |
| repeat_missed_gym | patience_resilience, mental_strength | handling_failure, mental_strength, responsibility |
| gym_target_met | success_ambition, patience_resilience | karma, consistency |
| short_sleep | rest_balance | self_control, emotional_balance |
| late_bedtime | self_improvement, rest_balance | self_control, discipline |
| missed_walk | fresh_start, consistency | consistency, karma |
| missed_reading | knowledge_learning | self_awareness, personal_growth |
| missed_cyber | productivity_focus, success_ambition | focus_on_actions, purpose |
| missed_growth | confidence_courage | courage, overcoming_fear |
| over_budget | mindful_spending | self_control, detachment |
| many_missed | patience_resilience, fresh_start | handling_failure, patience |
| all_done | success_ambition, gratitude | karma, detachment |
| long_streak | consistency, humility | humility, consistency |
| rest_day | rest_balance | inner_peace, emotional_balance |
| goal_achieved | self_improvement, life_purpose | personal_growth, purpose |
| normal | (any) | (any) |

### Selection: `selectQuote(input)` / `selectQuoteDetailed(input)`
**Pool.** The mode's pool comes from `buildPool` with hidden quotes removed. It splits into text quotes (general + custom) and curated verses.

**Exclusions**
- The quotes of the last 30 history rows by `shown_at`.
- If that would empty the pool, only the most recent `poolSize − 1` are excluded, so a quote never repeats back-to-back while another exists.
- Favourites are unaffected.

**Channels.** Weights come from `settings.quotes.engine.mix` (default 50/20/20/10).

| Channel | What it draws from |
|---|---|
| context | A tag is picked by rank (weight 1/(i+1)), then a uniform quote from its categories. Custom quotes join by their `c`. |
| pattern | Tags from the last 7 days (once per local day, `normal` excluded), weighted by frequency. |
| gita | Verses whose `cats` meet the tag's Gita categories, ranked like context; any verse if none match. |
| random | The whole remaining pool. |

A channel with no candidates gives its weight to the others. If every weight is zero, random is used. With an injected `rng` the selection is deterministic. Gita picks go through `gitaToQuote`, so `id` `g:<ch>.<v>`, `ref` `Chapter X · Verse Y` and `paraphrase` stay intact.

### Rotation (`evaluateWisdom`, `useWisdom`)
- **Current quote.** The newest non-deleted `quote_history` row from **any** source (the widget's included) with `shown_at` in the last 24 h.
- **When to keep it.** Before `nextRotationAt(quote_id, shown_at, min, max)` (§B FNV-1a formula), the current quote stays.
- **When to select.** After that time, or when the current quote has left the pool (mode change, hidden, deleted custom), a new quote is selected and one row is written.
- **Shuffle.** Always selects, and writes `tags: null`.
- **Contextual off.** With `engine.contextual === false`, selection is a plain random pick from the mode's pool, and `tags` is null.
- **Row format.** `qh:app:<slot>` with `slot ∈ 0..199`. The next slot follows the newest `qh:app:*` row, so devices on one account continue one sequence. Store meta `quoteSlot` holds the counter for an empty history. History is bounded by construction.
- **Triggers.** The hook evaluates on mount, on `visibilitychange` to visible, when `today` changes, and when routine, vacation, sleep, expense, workout, goal or quote settings change. It never runs on a timer.
- **Idempotence.** Evaluation reads the store synchronously and only writes when a rotation is due, so repeated or concurrent evaluations (StrictMode, resume plus a record change) write at most once.
- **Hook additions.** `useWisdom` keeps its v1 return shape and adds:
  - `tags`: the displayed row's tags, `[]` for manual picks;
  - `nextAt`: epoch ms;
  - `prev()` / `next()` / `canPrev` / `canNext`: a view over up to 30 recent rows that writes nothing;
  - `source`: which client picked the displayed quote.

## 2. Personal Life Score

`computeLifeScore({ from, to, today, nowMin, settings, versions, vacations, entries, workouts, readingSessions, learningLogs, growthLogs })`

### Eligible days
A day in `[from, min(to, today)]` is eligible when it is not a vacation, a routine version is in force, and **something was recorded on it**: a routine entry that is not pending, or a workout, reading, learning or growth log. Days the app was not used (including a fresh install) lower coverage, never the score, because missing data is never a failure. Future days are never counted.
- An exempt activity (`not_applicable`) leaves the denominator.
- A day on which every activity is exempt is a rest day.
- **Today** counts an activity only when it is completed or its window has closed. An early completion is real data; a pending item inside its window is not a miss.

### Categories (the overlap rule: each activity is measured once)
| Category | Measures | Method |
|---|---|---|
| routine | sleep8, walk, explore, bedtime and custom activities: kinds with **no module of their own** | completed ÷ counted |
| fitness | gym | `gymAttendance` over scheduled, non-rest days. Expected = Σ due days × min(1, `gym.monthlyTarget` ÷ scheduled gym days in that month), pro-rated per calendar month. Actual = gym days (`gymDays` with `kindIds(…,'gym')`: completed gym-kind entry ∪ workout, one per date), extras included. Score = actual ÷ expected, capped at 100. |
| cyber | cyber activity and learning logs | With `learning.cyberWeeklyMin`: minutes ÷ (weekly × eligible days ÷ 7). Without it: completion of the cyber activity. |
| growth | growth activity and growth logs | Same, with `learning.growthWeeklyMin`. |
| reading | read activity and sessions | With sessions in the period and `reading.dailyPages > 0`: pages ÷ (dailyPages × eligible days). Otherwise: completion of the read activity. |

Gym, cyber, read and growth activities are **never** part of routine discipline, so a completed gym day is counted once, under fitness.

For the target-based categories, a day is eligible when:
- it is not a rest day;
- the category's activity is not exempt;
- for today: the activity's window has closed, the activity is completed, or something was logged.

### Combining
- A category with no usable data is `null` and excluded. Its weight is 0.
- Weights come from `settings.lifeScore.weights`. Negative or non-finite weights count as 0. They are normalised over eligible categories only.
- `score = round(Σ wᵢ·sᵢ)`, clamped to 0–100. It is null when no category is eligible or every eligible weight is 0.
- `coverage` is the share of the configured weight that had data.
- Category `coverage` is the share of eligible days on which the category had something to measure.
- Extras per category: `mode` (`completion` | `target`), `actual`, `expected`.
- Nothing defaults to 100. A routine with nothing completed scores 0, and no data at all gives null.

`useLifeScore(period, offset)` covers a week (Monday-based) or a calendar month, `offset` periods back. It returns `{ current, previous }`, memoised on the table arrays (stable until a table changes), settings, today, and whether today's morning window has closed. `settings.lifeScore.enabled` is left to the UI.

## 3. Smart Daily Brief

`useDailyBrief()` wraps the pure `computeBrief(input)`.

**Phase** (`briefPhase`)
- morning: before `office.start`;
- afternoon: during office hours;
- evening: from office end until one hour before `sleep.bedtimeBy`;
- night: after that. 00:00–03:59 still belongs to the night.
- With office hours off, the boundaries are 12:00 and 17:00.

| Phase | Items, most relevant first |
|---|---|
| morning | sleep duration (if logged); pending morning items, each with a route (collapsed to "N left" if they don't fit); current book |
| afternoon | done vs eligible (calm, never `pending`); goals due within 7 days; configured reminders still ahead today whose activity is open |
| evening | gym tonight; reading; pending cyber/growth; other remaining items; bedtime target (always last) |
| night | the day's completion (neutral or good); wins; achievements unlocked today; bedtime (the only `pending` item) |

- **Completed items disappear** from every list.
- **Missing data** shows as missing ("Sleep · Not logged"), never as zero.
- **After midnight** the night summary covers the day that just ended.
- **Item count.** There are always 3–5 items, each with an `href`. Fallbacks are real: status, the not-logged marker, the bedtime target, tomorrow's first item, the wisdom library.
- **Memoisation.** `createBriefMemo` recomputes only when an input changes: identity for tables and settings, value for primitives. The hook re-renders on resume instead of running a timer.

## 4. Global Search

`searchAll(query, { kinds, limit = 20 (max 100), offset, quotes, today })`

**Sources.** Expenses (merchant, notes, category name, amount, refund), weight, workouts, books, reading sessions, topics, learning and growth logs (topic ids resolved to names), journal, goals, tasks and habits. Quotes: custom quotes are always searched; general and curated Gita quotes are searched when passed preloaded in `quotes`.

**Matching**
- Case-insensitive substring per term (AND across terms), using `indexOf` only. User input is never compiled into a RegExp.
- Typo tolerance: edit distance ≤ 1 for terms of 5+ characters, applied to short fields only.
- Dates: `2026-12-14`, `2026-12`, `14/12/2026`, `14 dec [2026]`, `dec 14`, `dec 2026`, `dec`, `today`, `yesterday`, `tomorrow`. Month names and the day words also match as text.

**Ranking.** Field weight × (whole word 3, word start 2, inside 1), then date descending, then kind order, then id. The order is stable.

**Results**
- `match` holds highlight ranges inside `title`.
- `sensitive: true` marks weight and expense results. The UI should mask them when `privacy.maskInApp` is on.
- Journal results carry the title, or a first-line excerpt of at most 40 characters, plus a snippet of at most about 72 characters around the match. The body is never returned.

**Limits.** The query is capped at 100 characters and 8 terms. Documents are cached per table array identity.

## 5. Reminders

`dueReminders(now, input)` implements §E exactly. It is pure, and `docs/fixtures/reminder-cases.json` is the shared test vector set: 31 cases, a JSON Schema, the rules and the key map, run by both the TS and the SQL implementation.

**Key map**

| Key | Linked to | Due while |
|---|---|---|
| `morning` | any scheduled `morning`-block activity | one is pending |
| `reading` | `kind:read` | the activity is pending |
| `cyber` | `kind:cyber` | the activity is pending |
| `growth` | `kind:growth` | the activity is pending |
| `gym` | `kind:gym` | the activity is pending |
| `bedtime` | `kind:bedtime` | the activity is pending. Exempt from office hours only. |
| `weight` | no activity | not in `done`: a weight log exists today |
| `water` | no activity | not in `done`: today's water ≥ `water.dailyMl` |
| `goals`, `weekly` | no activity | Sundays only |
| any other key | no activity | daily |

**Rules**
- `reminders.enabled` is a master switch, and each item needs `on`.
- Times must be strict `HH:MM`. An invalid time is never due.
- Quiet hours are `[start, end)`, wrap past midnight, and apply to bedtime too. `start == end` means no quiet hours.
- The office block is `[start, end)`. It applies only when `officeQuiet` and `office.enabled` are both on.
- The cap is `maxPerDay − distinct delivered`. Results are ordered by configured time, then key (code points).

**Copy** is short, kind and free of digits, names and private values.

`remindersStore.ts` builds the input from the store (`reminderInputFor`, `dueRemindersNow`). It also keeps a bounded, today-only delivered log in store meta `remindersDelivered`.

## 6. Learning Topics

- **Defaults.** Until the first edit, `settings.learning.topics` stays empty. The defaults are `CYBER_CATEGORIES` / `GROWTH_CATEGORIES` without "Custom", with ids `t_<module>_<slug>` (for example `t_cyber_iso_27001`) and a module palette.
- **Materialising.** The first add, update, archive, restore or reorder writes both modules' lists into settings.
- **Names.** Names are trimmed and limited to 60 characters. They are unique per module among active topics, compared case-insensitively. A clash throws an `Error` with a message the UI can show.
- **Archive.** Archiving never touches logs. Archived topics still resolve, and their name becomes free. Restoring is refused while an active topic holds the name.
- **Resolution.** `resolveTopic(module, category)` matches by id first, then by case-insensitive name, preferring active topics over archived ones. `topicLabel` returns a display name.
- **Stats.** `topicStatsAll` / `topicStats` return all-time minutes and sessions, minutes this Monday-based week, a day streak, the last date, and `targetProgress` (week minutes ÷ `weeklyTargetMin`, uncapped, null without a target). Logs that match no topic are reported as `unassigned`.

## Notes for UI and SQL authors

- **Signatures.** `computeLifeScore`, `dueReminders` and `selectQuote`'s `history` now take named input interfaces (`LifeScoreInput`, `ReminderInput`, `HistoryLike`). Each is a compatible refinement of the stub types; `dueReminders` requires the fixture input shape.
- **`quote_history.tags`.** The PWA writes `tags`. The column is in `columns.ts` and in migration `20261216000500_zerolife_v2.sql` (D-22).
- **Legacy rows.** Rows written by v1 (`qh:app:<date>:<quoteId>`) are left alone. A server-side cleanup can tombstone them.
- **Reminders master switch.** `reminders.enabled` defaults to `false` and is the master switch for due reminders. The settings screen must expose it.
- **SQL parity.** The SQL must follow the fixture's `key_map`: the `morning` block rule, the `done` keys and the Sunday-only keys.
