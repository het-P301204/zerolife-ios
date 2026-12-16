# ZeroLife v2 refinement — shared contracts

The lead owns this file. Agents implement against it; anything that needs a change goes to the lead first. The base contracts in [CONTRACTS.md](CONTRACTS.md) still apply.

## A. Settings model (implemented in `src/data/tables.ts`, `src/data/defaults.ts`)
New fields on `SettingsData`:
- `atmosphere: boolean`: adaptive time-of-day accent. Default on; Saver mode turns it off.
- `privacy.maskInApp: boolean`: masks weight, spending and goal numbers in the app until tapped.
- `learning.cyberWeeklyMin`, `learning.growthWeeklyMin`: weekly minute targets, `null` = none. `learning.topics: LearningTopic[]`.
- `lifeScore: { enabled, weights: { routine 30, fitness 20, cyber 20, reading 15, growth 15 } }`.
- `quotes.engine: { contextual, mix: { context 50, pattern 20, gita 20, random 10 }, minRotateMin 45, maxRotateMin 120 }`.
- `reminders.officeQuiet` (default true), `reminders.maxPerDay` (default 4).
- New quote categories: `rest_balance`, `knowledge_learning`, `mindful_spending`, `gratitude`, `fresh_start`, `humility`. Their source files are `content-src/quotes/<id>.json`.

**Topics.** `learning.topics` stays empty until the user's first edit. Until then, `domain/topics.ts` derives the defaults from `CYBER_CATEGORIES` / `GROWTH_CATEGORIES` (without "Custom"):
- Ids are `t_<module>_<slug>`.
- New learning and growth logs store the topic **id** in `category`. Older logs whose `category` is a name are resolved by case-insensitive name match.
- Archived topics keep their history; topic removal is archive-only.

## B. ZeroWisdom quote engine
- **Context tags** (fixed vocabulary): `missed_gym`, `repeat_missed_gym`, `gym_target_met`, `short_sleep`, `late_bedtime`, `missed_walk`, `missed_reading`, `missed_cyber`, `missed_growth`, `over_budget`, `many_missed`, `all_done`, `long_streak`, `rest_day`, `goal_achieved`, `normal`.
- **Tag map:** a single source of truth, `content-src/wisdom-tags.json`, of the form `{ "<tag>": { "quote": [categories…], "gita": [gita cats…] } }`. `scripts/build-content.mjs` copies it into `src/content/wisdom-tags.json` and into `public/widget/quotes.json` as `tagMap`.
- **"Missed" rules:**
  - An activity is "missed" only when its time window has ended. Morning activities end at office start (10:30); evening activities at 23:59, so they are evaluated the next day. `sleep8` refers to last night.
  - An activity counts as missed only when it is eligible and not completed or exempt.
  - Missing data is never treated as a miss. `short_sleep` needs a recorded sleep log under target; `late_bedtime` needs a recorded actual bedtime after `sleep.bedtimeBy`.
- **History is bounded by construction:**
  - `quote_history.id` = `qh:<source>:<slot>`, where `slot = counter % 200`. The counter is kept in device meta (app) or server-side (widget).
  - Column `tags text[]` holds the context tags at selection time, `null` for manual picks.
  - At most 200 rows per source per user.
- **Rotation:**
  - The *current quote* is the newest non-deleted `quote_history` row (any source) with `shown_at` in the last 24 h.
  - `nextAt = shown_at + (min + fnv1a(quote_id) % (max − min + 1)) minutes`.
  - `fnv1a`: 32-bit FNV-1a over UTF-16 code units: `h = 0x811c9dc5; for each c: h ^= c; h = Math.imul(h, 0x01000193) >>> 0`.
  - Before `nextAt`, keep showing the current quote. After it, select a new one and write a row.
  - A rotation is evaluated on: app open, resume, a meaningful record change, a new day, a widget refresh, or a manual shuffle (manual always selects). There are no timers or polling.
- **Selection:**
  - Weighted channels: context (tags → categories), pattern (tags from the last 7 days), gita (curated verses matching the tags, any verse if none match), random.
  - Empty channels give their weight to the others.
  - Excluded: the last 30 shown (by `shown_at`) and hidden quotes. Favourites are unaffected.
  - Deterministic when given an RNG.

## C. Widget snapshot v2 (SQL ↔ widget)
New function `zerolife_widget_snapshot_v2(p_token text, p_shown_quote text default null, p_shown_tags text[] default null) → jsonb`. It returns the v1 payload plus:
- `data_version: 2`
- `quotes.current: { id, shown_at, tags, source } | null`: as defined in §B. Ids are sanitised `[A-Za-z0-9_.:-]{1,64}`; tags are at most 12 vocabulary strings.
- `quotes.engine: { contextual, min_rotate_min, max_rotate_min }`

`p_shown_quote` / `p_shown_tags` record the widget's own pick into the next widget slot. v1 stays callable and unchanged.

## D. Integration tokens and Shortcuts (SQL ↔ widget script ↔ PWA)
- **Device kind:** `zerolife_widget_devices.kind text not null default 'widget'`, one of `widget` | `shortcuts`; pairing codes carry it too. Each kind can call only its own RPCs, else `{ok:false, error:'wrong_scope'}`.
- **Pairing:** `zerolife_create_integration_code(p_kind text, p_device_name text default null)` (authenticated) works like `create_pairing_code`. The pairing string JSON gains `"t": "shortcuts"`, absent for a widget.
- **`zerolife_shortcut_log(p_token, p_op_id, p_action, p_payload jsonb, p_local_date date default null)`:**
  - Idempotent per (device, op_id); date limited to today or yesterday.
  - Actions and payloads:
    - `weight {kg}`
    - `expense {amount_minor, category_id?, payment_method?, merchant?}`
    - `reading {pages}`, or `{page}` for the primary or current book
    - `gym {}` (completes the gym routine entry)
    - `cyber {minutes, topic?}`, `growth {minutes, topic?}` (also complete their routine activities)
    - `water {ml}`
    - `routine {activity_id}`
  - Returns `{ok, action, id, summary}` (summary is a short neutral sentence) or `{ok:false, error}`.
  - Codes: the base codes plus `wrong_scope`, `invalid_action`, `invalid_payload`.
- **`zerolife_shortcut_overview(p_token)`:** a compact overview plus a `text` line. The widget privacy flags apply.
- **`zerolife_shortcut_reminders(p_token)`:** returns `{ok, due:[{key, title, body}]}`, computed with the rules in §E and deduplicated server-side (bounded log). Bodies contain no numbers or private values.
- **Script (`widget/ZeroLife.js`):**
  - When run from Shortcuts (`args.shortcutParameter`), it calls these RPCs with the Keychain item `zerolife.v1.shortcutToken`.
  - It returns output via `Script.setShortcutOutput`.
  - "Pair Shortcuts" stores that token. Tokens are never placed in shortcut definitions or URLs.
- **Shortcuts mode (as built in the widget script):**
  - When `args.shortcutParameter` is non-null and the script is not running in a widget, it parses the parameter: a dictionary, its JSON text, or a bare action name.
  - It makes one RPC with the Shortcuts token in the JSON body, calls `Script.setShortcutOutput` once (text, or a dictionary for overview and for reminders with `format:"json"`), then calls `Script.complete()`. It presents no UI.
  - Writes are never queued offline; their output is `Offline — not saved`. A request that times out after the server saved it is also reported this way, so a shortcut may pass `op` to retry safely.
  - Each run uses a fresh `p_op_id` unless the parameter supplies `op` (`[A-Za-z0-9_.:-]{1,120}`).
  - Amounts are converted from rupees to paise exactly. More than 2 decimals, commas, ≤ 0 and amounts over ₹1 crore are refused before any request.
- **Pairing kinds:**
  - The pairing JSON's `t` is absent or `"widget"` for widget codes, and `"shortcuts"` for Shortcuts codes. Any other value is rejected, and each pairing menu refuses the other kind before making a request.
  - Both kinds are redeemed with `zerolife_pair_device(p_code, p_device_name)`. Tokens match `^zl[a-z]_[0-9a-f]{64}$` (the server issues `zlw_` for both kinds).
  - Shortcuts credentials live in the Keychain items `zerolife.v1.shortcutToken`, `zerolife.v1.shortcutSupabaseUrl`, `zerolife.v1.shortcutAnonKey` and `zerolife.v1.shortcutAppUrl`, never in the widget items, and the widget items never hold Shortcuts credentials.
  - "Unpair Shortcuts" calls `zerolife_widget_unpair` with the Shortcuts token, which the server accepts for either kind (only for that device's own row). The token is then forgotten locally, whatever the answer.
- **Snapshot fallback:**
  - The widget calls `zerolife_widget_snapshot_v2`. On 404, PGRST202 or 42883 it uses v1 (without `p_shown_tags`) for 24 h; a one-off v2 server error uses v1 for that refresh only.
  - Local files: `quote_current.json` (current quote with `at`, `tags`, `src`) and `quote_state.json` (last 30 ids). Both are deleted when the token is dead.
- **Widget quote mix:** the widget has no pattern history, so it uses context 70 / Gita 20 / random 10. The pattern share is folded into context. The app uses the full 50/20/20/10 mix from §B.

## E. Reminder eligibility (shared rules; TS for the app, SQL for Shortcuts)
A reminder `key` is due at time `t` only if **all** of these hold:
1. It is enabled.
2. Its configured time is ≤ `t`.
3. Its activity is scheduled today and not completed, skipped or exempt, and today is not a vacation day.
4. `t` is not in quiet hours.
5. `t` is not in office hours when `officeQuiet` is on (bedtime is exempt).
6. It has not been delivered today.
7. Today's delivered count is below `maxPerDay`.

Copy is encouraging and never guilt-based. Test vectors live in `docs/fixtures/reminder-cases.json`; both implementations run them.

## F. Domain APIs the UI consumes (`src/domain/*`, owned by the intelligence agent)
The signatures are stubbed in the repo now. Implementations replace the stubs; the signatures do not change without the lead.
- `wisdomEngine.ts`: `detectContext(input): WisdomContext`, `selectQuote(...)`, `nextRotationAt(...)`.
- `useWisdom.ts`: keeps its current return shape and adds `tags` and `nextAt`.
- `lifeScore.ts`: `computeLifeScore(input): LifeScore`, `useLifeScore(period)`.
- `brief.ts`: `useDailyBrief(): DailyBrief`.
- `search.ts`: `searchAll(query, opts): SearchPage`. It is local-first over the store, works offline, and never contacts a server.
- `reminders.ts`: `dueReminders(now, input): ReminderDue[]`.
- `topics.ts`: `useTopics(module)`, `addTopic`, `updateTopic`, `archiveTopic`, `restoreTopic`, `reorderTopics`, `resolveTopic`.

## G. Visual tokens (owned by the design agent; consumed by the widget for parity)
| Token | Hex |
|---|---|
| Base (Home) | #110E19 |
| Obsidian (widget) | #101117 |
| Graphite (widget) | #1D1E26 |
| Signature ring gradient | #8864F9 → #CBADFF → #F3A6DC → #FFE4AC |
| Weight | lavender |
| Expenses | coral / peach |
| Reading | champagne-gold |
| Gym | mint / emerald |
| Cyber | sapphire / cyan |
| Growth | rose-gold / orchid |
| Zen wisdom | #101816 / #1C2C26 / #9AB49D / #D6BD88 / #F5EFDF |

Routine activity colours:

| Activity | Hex |
|---|---|
| Sleep | #A8A5FF |
| Walk | #C5EC95 |
| Read | #F8CF85 |
| Growth | #F3A2D7 |
| Cyber | #83C8FF |
| Gym | #82E3B1 |
| Explore | #91DFE6 |
| Bedtime | #C5A4FF |

Atmosphere accents:

| Time | Hex |
|---|---|
| Morning | #F5C28E |
| Afternoon | #A5D2FF |
| Evening | #EDA4D6 |
| Night | #C4A2FF |

## H. Decisions from the Phase 1 audit (`docs/DEFECTS.md`)
- **Refunds (D-25):**
  - `zerolife_expenses.is_refund boolean not null default false`. `amount_minor` stays positive.
  - Every total is **net**: expenses minus refunds. This covers month, week, budget use, category totals, the snapshot `expenses.month_minor` and exports.
  - A correction is an edit of the original row.
- **Recurring anchor (D-03):**
  - `zerolife_recurring_expenses.anchor_day smallint null` (1–31).
  - Monthly and yearly cadences advance from the anchor day, clamped to the month's length, so a 31st never drifts to the 28th. Feb 29 falls on Feb 28 in other years.
  - When `anchor_day` is null, the day of the current `next_date` is used.
- **Weight progress (D-05)**, the single rule used by the app, the SQL snapshot (`weight.progress`) and the widget:
  - `start` = `weightGoal.startKg`, or else the earliest weigh-in.
  - `loss`: `(start − cur) / (start − target)`. `gain`: `(cur − start) / (target − start)`. Both are clamped to 0–1.
  - `null` when the span is ≤ 0 or any value is missing.
  - `maintain`: `1 − |cur − target| / 2`, clamped (a ±2 kg band). It needs only `cur` and `target`; no start weight.
- **Streak window (D-18):** both the app and the snapshot look back 730 days.
- **Activities by kind (D-23):** gym, reading and other module statistics find their routine activity by `kind`, not by a fixed id, in both TS and SQL.
- **Seeds (D-01):**
  - On a signed-in device, default rows are seeded **locally only** until the first successful pull.
  - After that pull, a seed is sent to the server only if the account still lacks that row. A routine seed is also never sent when the account has any routine version.
