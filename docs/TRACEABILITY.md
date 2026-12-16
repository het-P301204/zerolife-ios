# Requirements traceability matrix

**Verification key**
- **U**: Vitest unit test (`tests/`)
- **S**: PGlite SQL/RLS test (`supabase/tests/`)
- **W**: widget test with mocked Scriptable (`widget/test/`)
- **P**: checked in a desktop browser preview at 393 × 852
- **D**: physical iPhone. **No D checks have been done yet**; see [DEVICE_TEST_CHECKLIST.md](DEVICE_TEST_CHECKLIST.md).

**Status key**
- ✅ implemented and verified as noted
- 🟡 implemented, but device verification pending
- ⛔ blocked on owner action
- ✖ not implemented (reason given)

| # | Requirement | Where | Verified | Status |
|---|---|---|---|---|
| **Product & platform** |||||
| 1 | Single React + TS + Vite Safari PWA, iPhone 15 (393 × 852) | `src/`, `vite.config.ts`, `index.html` | P, build | 🟡 |
| 2 | Two Scriptable widgets from one script (`checklist`, `overview`) | `widget/ZeroLife.js` | W | 🟡 |
| 3 | Independent ZeroLife Supabase backend (its own new project) | `supabase/migrations/*`, [INSTALL.md](INSTALL.md) | S (local) | ⛔ project not created yet |
| 4 | Branding: tagline, "Made with ❤️ by Het" (red heart) | `ui/kit.tsx` `MadeBy`, widget footer | P, W | 🟡 |
| **Design** |||||
| 5 | Midnight Lavender palette (exact hex tokens) | `styles/app.css` `:root` | P | 🟡 |
| 6 | Transparent liquid-glass floating nav, exactly 4 tabs | `ui/nav.tsx`, `.glass-nav` | P | 🟡 |
| 7 | Separate quick-add FAB → sheet with 8 actions | `ui/nav.tsx`, `screens/QuickAdd.tsx` | P | 🟡 |
| 8 | React Bits concepts adapted (Glass, Pill Nav, Bento, Spotlight, Border Glow, CountUp, BlurText, Shiny, Gradient, Star Border, Click Spark, Stack, Animated List) | `ui/kit.tsx`, `ui/nav.tsx`, `screens/Routine.tsx`, CSS | P | 🟡 |
| 9 | Battery rules: no continuous animation by default, no WebGL, pause when hidden, Reduce Motion | `ui/perf.ts`, CSS `.app-hidden`, reduced-motion rules | P | 🟡 |
| 10 | Performance modes: Saver, Balanced (default), Enhanced | Settings → Performance & motion | P | 🟡 |
| **Daily routine** |||||
| 11 | 8 default activities; morning and evening blocks; office 10:30–18:30 protected | `data/defaults.ts`, `screens/Routine.tsx` | U, P | 🟡 |
| 12 | Statuses pending, completed, skipped, not_applicable | `data/tables.ts`, `actions.setActivityStatus` | U, S | ✅ |
| 13 | Denominator = eligible only; rest and vacation never failures | `domain/routine.ts` | U, S | ✅ |
| 14 | Schedule versions with history (tie-break on edit time) | `routine.sortVersions`, `actions.saveRoutine` | U, S | ✅ |
| 15 | Sleep logic: morning covers last night; bedtime covers tonight, needs actual time | `actions.logSleep`, Routine sheet | U (duration), P | 🟡 |
| 16 | Daily reset at Asia/Kolkata midnight | `lib/date.ts`, `hooks.useToday`, SQL `local_today` | U, S | ✅ |
| 17 | Streaks with configurable threshold; pending today never breaks | `routine.currentStreak` | U, S | ✅ |
| **Modules** |||||
| 18 | Weight (goal modes, averages, trend, measurements, photos) | `modules/Weight.tsx`, `metrics.weightStats` | U, P | 🟡 |
| 19 | Gym single source of truth (routine ∪ workouts), PRs, calendar | `modules/Gym.tsx`, `metrics.gymDays` | U, S, P | 🟡 |
| 20 | Reading (shelf, sessions, timer, challenge, Open Library optional) | `modules/Reading.tsx` | P | 🟡 |
| 21 | Expenses in integer paise (INR), budget, recurring, receipts, Excel | `modules/Expenses.tsx`, `lib/util`, `lib/xlsx` | U, P | 🟡 |
| 22 | Cybersecurity learning; self-improvement | `modules/Learning.tsx` | P | 🟡 |
| 23 | Habits, goals, tasks | `modules/Life.tsx` | P | 🟡 |
| 24 | Sleep, hydration, focus (timestamp timer), journal, calendar | `modules/Wellbeing.tsx` | U (ICS/time), P | 🟡 |
| 25 | Journal never exposed to widgets | SQL snapshot excludes it; widget has no journal path | S, W | ✅ |
| 26 | Insights: daily, weekly, monthly, yearly, per-activity, morning vs evening, heatmaps, annual review | `screens/Insights.tsx` | P | 🟡 |
| 27 | Achievements (First Step … Year of Growth) | `domain/achievements.ts`, `modules/Wisdom.tsx` | P | 🟡 |
| **Content** |||||
| 28 | 2,000+ original quotes, de-duplicated | `content-src/quotes`, `scripts/build-content.mjs` | build report (2,717) | ✅ |
| 29 | Verified Gita corpus: Sanskrit, transliteration, English; hi/gu only where licensed, gaps labelled | `content-src/gita`, `modules/Wisdom.tsx` | `validate-gita-src.mjs`, P | ✅ (hi/gu interpretations need a native proofread) |
| 30 | Persistent no-repeat shuffle; quote of the day | `domain/quotes.ts` | U | ✅ |
| **Data & platform** |||||
| 31 | Offline-first: IndexedDB plus outbox; SW caches static files only | `data/store.ts`, `vite.config.ts` | U, P | ✅ |
| 32 | Sync push/pull, LWW, idempotent, event-driven (no polling) | `data/backend.ts`, SQL | U (merge, push with a fake client), S | 🟡 (no live backend yet) |
| 33 | Caches partitioned by account; cleared on logout | `backend.openPartitionFor`, `signOutAndClear`, `clearDeviceExtras` | U (`sync-auth.test.ts`), security review | ✅ |
| 34 | Export (XLSX/CSV/JSON), reports, backup, validated restore | `lib/exporter.ts`, Settings → Data | U, P | ✅ |
| 35 | Settings, onboarding | `screens/Settings.tsx`, `Onboarding.tsx` | P | 🟡 |
| 36 | Notifications: no false claims | Settings → Reminders (`.ics` export), [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) | U (ICS) | 🟡 |
| **Widgets** |||||
| 37 | W1: ring far left, two advancing cards, streak, dots, Undo, branding | `widget/ZeroLife.js` | W | 🟡 |
| 38 | W2: quote first, four rings (weight lavender, expenses peach, reading gold, gym mint), sync indicator | `widget/ZeroLife.js` | W | 🟡 |
| 39 | Secure pairing; scoped, revocable, hashed tokens in Keychain; self-unpair | SQL widget migration, widget | S, W | 🟡 |
| 40 | Idempotent widget ops carrying intended state, local date and unique op id; targeted undo | SQL `widget_set_status` / `widget_undo` | S, W | ✅ |
| 41 | About 60-minute refresh; honest about iOS limits | widget `refreshAfterDate`, docs | W | 🟡 |
| **Security** |||||
| 42 | RLS on every table; anon has no table access; no service-role key in the frontend or widget | migrations, `.env.example` | S, grep | ✅ |
| 43 | No secrets in git; no tokens in URLs | `.gitignore`, widget body-only token, header-auth downloads, auth-fragment strip | W, U, grep | ✅ |
| 44 | Non-destructive migrations only | migrations | S (re-apply test) | ✅ |
| 45 | No attendance, clock-in or overtime features; no access to other projects | whole repo | code review | ✅ |
| 46 | CSP and security headers; CSP pinned to the project's Supabase origin | `index.html`, `vite.config.ts`, `vercel.json`, `public/_headers` | build | 🟡 (verify on deployed host) |
| **Process & delivery** |||||
| 47 | Tests: lint, typecheck, unit, RLS, offline, widget | `npm run check` (170 unit, 52 SQL), widget tests (63) | all green | ✅ |
| 47a | Independent security review and Opus UI/UX review before release | [SECURITY.md](SECURITY.md#review-findings) | findings fixed and tested | ✅ (fixes not re-reviewed; no device check) |
| 48 | Docs: README, install, troubleshooting, security, limitations, backup, costs, rollback, traceability, device checklist, notices | `README.md`, `docs/` | — | ✅ |
| 49 | Deployment | `vercel.json`, `_headers` | — | ⛔ needs owner's hosting account |
| 50 | Physical device validation | [DEVICE_TEST_CHECKLIST.md](DEVICE_TEST_CHECKLIST.md) | — | ⛔ not performed |

## v2 refinement (branch `zerolife-refine`)

| # | Requirement | Where | Verified | Status |
|---|---|---|---|---|
| **Design (20 approved improvements)** |||||
| V1 | Signature luminous rings (gradient, ticks, end dot, shine only on change) | `ui/ring.tsx` | P | 🟡 |
| V2 | Multicolour glass activity icons (8 colours) | `ui/glass.tsx`, `ui/tokens.ts`, widget | P, W | 🟡 |
| V3 | Luxury bento Home (weight, expenses, reading, gym, wisdom) | `screens/Home.tsx`, `HomeCards.tsx` | P | 🟡 |
| V4 | Liquid glass nav (4 tabs) and separate Quick Add | `ui/nav.tsx`, `screens/QuickAdd.tsx` | P | 🟡 |
| V5 | Premium routine cards (one ring, two cards, spring check, Undo, perfect-day state, office separator) | `screens/Routine.tsx` | P (incl. fast-undo fix) | 🟡 |
| V6 | Precision analytics with meaningful denominators | `screens/Insights.tsx`, `domain/metrics.ts` | U, P | 🟡 |
| V7 | Expanding glass Quick Add, 8 actions | `screens/QuickAdd.tsx` | code review | 🟡 |
| V8 | Minimal Zen wisdom, Gita browsing, crossfade | `screens/modules/Wisdom.tsx` | P | 🟡 |
| V9 | Premium entry sheets (amount, ruler, page increments; success only after save) | `screens/forms.tsx`, `ui/ruler.tsx` | code review | 🟡 |
| V10 | Adaptive atmosphere, event-driven, can be disabled | `ui/atmosphere.ts` | code review | 🟡 |
| V11 | Obsidian Glass widgets from one script | `widget/ZeroLife.js` | W (layout estimates) | 🟡 |
| V12 | Control Centre More and Settings | `screens/More.tsx`, `screens/Settings.tsx` | P | 🟡 |
| V13 | Micro-interactions 150–350 ms, reduced motion respected | `styles/motion.css`, `ui/perf.ts` | P (0 infinite animations) | 🟡 |
| V14 | Empty, loading and sync states | all screens | P | 🟡 |
| V15 | Calendar with mini rings and honest states | `screens/modules/Wellbeing.tsx` | P | 🟡 |
| V16 | History screens: grouping, filters, swipe edit or remove, undo, confirmation | `ui/history.tsx` | code review | 🟡 |
| V17 | Digital bookshelf | `screens/modules/Reading.tsx` | P | 🟡 |
| V18 | Fitness and weight dashboards that respect the goal mode | `Weight.tsx`, `Gym.tsx`, `metrics.weightProgress` | U, P | 🟡 |
| V19 | Expense dashboard; net totals reconcile; refunds; no savings or investments | `Expenses.tsx`, `metrics.netMinor` | U, S, P | 🟡 |
| V20 | Cyber and Self-growth with custom topic management (no duplicates; archive keeps history) | `Learning.tsx`, `domain/topics.ts` | U, P | 🟡 |
| **Intelligence (6 approved features)** |||||
| I1 | ZeroWisdom engine (context, 50/20/20/10, event-driven 45–120 min rotation, bounded history, no fabricated quotes) | `domain/wisdomEngine.ts`, `wisdomRuntime.ts` | U, S, W | ✅ |
| I2 | Personal Life Score (weights, no double counting, missing data handled, no artificial 100) | `domain/lifeScore.ts` | U, P | ✅ |
| I3 | Smart Daily Brief (3–5 items, deterministic) | `domain/brief.ts` | U, P | ✅ |
| I4 | Global search (grouped, typo-tolerant, local-first, sensitive values masked) | `domain/search.ts`, `screens/Search.tsx` | U | ✅ |
| I5 | Smart reminders (eligibility rules shared with SQL; no guilt) | `domain/reminders.ts`, SQL, `docs/fixtures/reminder-cases.json` | U, S (31 cases each) | 🟡 (no web push; see limitations) |
| I6 | iOS Shortcuts (scoped, revocable tokens; server validation; idempotent; setup guide) | migration 000500, widget, `docs/SHORTCUTS.md` | S, W | 🟡 |
| **Platform** |||||
| P1 | Functional audit and defect fixes | `docs/DEFECTS.md` | U (15 regression tests) | ✅ |
| P2 | Storage simulation over 1, 3, 5 and 10 years | `supabase/tests/storage-sim.mjs`, `docs/STORAGE.md` | PGlite | ✅ |
| P3 | Three performance modes; battery rules | `ui/perf.ts`, `docs/DESIGN_SYSTEM.md` | P | 🟡 (no device battery measurement) |
| P4 | Migration 000500 applied remotely | — | — | ⛔ needs owner's Supabase project |
