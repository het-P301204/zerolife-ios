# Architecture

```
 iPhone
 ┌──────────────────────────────────────────────┐        ┌──────────────────────────────┐
 │ ZeroLife PWA (Safari, Home Screen)            │        │ ZeroLife Supabase project    │
 │  React UI ─ hooks ─ in-memory Store           │  HTTPS │  Auth (email+password)       │
 │                 │        ▲                    │ ─────► │  public.zerolife_* (RLS)     │
 │                 ▼        │ applyRemote        │  push  │  zerolife_pull() RPC         │
 │        IndexedDB  (rows + outbox, per account)│ ◄───── │  private storage bucket      │
 │  Service worker: static assets only           │  pull  │  widget RPCs (token-scoped)  │
 └──────────────────────────────────────────────┘        └──────────────┬───────────────┘
 ┌──────────────────────────────────────────────┐                       │
 │ Scriptable: ZeroLife.js (checklist/overview) │ ── snapshot / set_status / undo ─┘
 │  token in Keychain · cache · offline op queue│     (anon key + device token in body)
 └──────────────────────────────────────────────┘
```

## Data layer
- **Contract:** `src/data/tables.ts` defines 29 synced tables. Each shares an envelope: `id, user_id, created_at, updated_at, client_updated_at, deleted_at`.
  - Ids are text and often deterministic, such as `re:<date>:<activity>`, `sl:<wakeDate>` or `hl:<habit>:<date>`. Repeated writes therefore converge instead of duplicating.
  - Money is integer paise.
- **Store** (`src/data/store.ts`):
  - Every write updates memory synchronously, so the UI is instant. In one IndexedDB transaction it then persists the row and a coalesced outbox entry keyed `table:id`.
  - Deletes are soft (tombstones), so they sync.
- **Partitions:** each account gets its own database (`zerolife-u-<userId>`). Data typed before the first sign-in (`zerolife-local`) is adopted into the account. Sign-out deletes the partition, after warning about unsynced changes.
- **Sync** (`src/data/backend.ts`, lazy-loaded) is event-driven only, never a polling loop. Triggers:
  - app start
  - a local write, debounced 1.5 s
  - coming online
  - returning to the foreground

  Each sync runs these steps in order:
  1. **Push:** upload blobs, then upsert per table on `(user_id, id)`.
  2. **Pull:** `zerolife_pull(since)` with a 2-minute overlap.
  3. **Merge:** last-writer-wins on `client_updated_at`, compared as instants. Pending local edits win until they are pushed.
  4. **Retry:** on failure, back off, but only while items are pending and the app is visible.
- **Server:** triggers stamp `updated_at` (the pull cursor), protect `user_id` and `id`, and ignore stale writes. RLS restricts every row to `auth.uid()`.

## Domain
Pure functions with unit tests:
- `routine.ts`: versions, eligibility, summaries, streaks, consistency.
- `metrics.ts`: weight, expenses, reading, gym, sleep.
- `quotes.ts`: pools, quote of the day, persistent shuffle bag.
- `achievements.ts`.

React hooks in `domain/hooks.ts` memoise on table identity.

**Routine rules**
- The version for a date is the one with the greatest `effective_from ≤ date`. Ties go to the newest `client_updated_at`.
- Eligible activities are those scheduled minus not-applicable ones. Days with nothing eligible (rest or vacation) are skipped by streaks.
- A pending today never breaks the streak.

**Gym:** a gym day counts if the gym routine entry is completed **or** a workout exists. That single rule is shared by app, widget and SQL.

**Sleep:** the morning "Sleep 8h" activity covers the previous night. The "Bed" activity covers the coming night and needs the actual time.

## UI
- **Hash router** (`ui/router.ts`). There are 4 tabs (Home, Routine, Insights, More) plus `#/m/<module>` and `#/settings/<section>`. Module screens, Insights, Settings and the content bundles are code-split.
- **Design system:** `styles/app.css` (Midnight Lavender tokens) and `ui/kit.tsx` (Ring, CountUp, BlurText, Card with spotlight, StarBorder, sheets, toasts).
- **Motion:** `motion/react` with LazyMotion. Springs are used for navigation and sheets; everything else is finite.

## Performance and battery
| Mode | Effects |
|---|---|
| Battery Saver | No backdrop blur, no glows or spotlight, minimal transitions |
| Balanced (default) | Glass nav blur, short transitions, **no continuous animation** |
| Enhanced | Spotlight cards, blurred sheets, optional ambient drift (off by default) |

In every mode:
- No WebGL.
- All animations pause when the page is hidden (`.app-hidden`).
- Reduce Motion disables motion.
- Timers (reading and focus) are timestamp-based. They tick once per second only while visible.
- The day boundary uses one timeout to local midnight plus a visibility re-check, not polling.

**Bundle**
- The initial JS is about 170 KB gzipped.
- Supabase (about 57 KB) loads only when a backend is configured.
- Quotes (about 76 KB) and the Gita (about 152 KB) load on demand.

## Widget
`widget/ZeroLife.js` is one script with two layouts, chosen by the widget parameter.
- It reads one snapshot RPC per refresh, which keeps the private journal off the device.
- Taps are deep links carrying an explicit intended status, local date and a unique op id. The server applies each op idempotently.
- Undo targets a specific op id.
- An offline queue, a cache and a sync indicator are included.
- The device token is stored in the Keychain; see [DATABASE.md §3](DATABASE.md).

## Security boundaries
See [SECURITY.md](SECURITY.md).
