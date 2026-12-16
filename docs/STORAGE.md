# ZeroLife — storage, request and egress estimate

How much of a Supabase project one ZeroLife user consumes over time: database size (measured),
attachment storage (estimated), and monthly API requests and egress (estimated from the sync
model). Reproduce the measurements with:

```bash
node supabase/tests/storage-sim.mjs            # 1, 3, 5 and 10 years (about 45 s)
node supabase/tests/storage-sim.mjs --json out.json
```

> **These are PGlite measurements** (PostgreSQL 19 compiled to WASM, the same engine the SQL
> tests use), not numbers from a hosted project. Hosted Postgres overhead differs: Supabase's own
> schemas (auth, storage, realtime and so on), WAL, autovacuum bloat from updates, and TOAST
> behaviour all add to it. Treat the table sizes as the ZeroLife share and check the real total in
> **Dashboard → Reports → Database**.
>
> **Plan quotas: verify in the Supabase dashboard.** This repository cannot see the account. The
> comparison below uses **500 MB** as the free-tier planning figure for database size. Check the
> current database, storage and egress quotas on the project's billing / usage page before relying
> on them.

## 1. Simulated data (one heavy single user)

All 5 migrations are applied, and deterministic data is generated for `N × 365` days ending on
2026-12-16 (seeded PRNG). Text fields use realistic lengths, and ids follow the app's `uid()` shape.

| Data | Volume used | Notes |
|---|---|---|
| Routine entries | 8 / day | 8 activities every day; 72 % completed, 10 % skipped, 3 % exempt |
| Weight logs | ~0.9 / day | |
| Expenses | ~3 / day (Poisson) | 60 % with merchant, 10 % with notes, 2 % refunds |
| Reading sessions | ~0.85 / day | a new book about every 300 pages (~10–12 books / year, with passages) |
| Learning / growth logs | 75 % / 65 % of days | notes, takeaways and so on of 50–120 chars |
| Water logs | 4–8 / day | |
| Journal entries | 30 % of days | ~700-char body, gratitude list, tags |
| Quote history | bounded | 200 app + 200 widget ring slots (V2 §B), full from year 1 |
| Widget ops / Shortcuts ops / reminder log | bounded | steady state: 90 days (360 rows), 90 days (180 rows), 30 days (90 rows) |
| **Extras** (extra modules, so the estimate errs high) | | sleep 0.95 / day, workouts ~0.7 / day (5 exercises × 4 sets in jsonb), habit logs ~2.4 / day, focus sessions ~1 / day, tasks ~1.5 / day, events 0.4 / day, body measurements weekly, Gita progress up to 700 verses, goals, vacations, certifications, resources, achievements |
| Attachments | **none in the DB** | files live in the Storage bucket; see §4 |

## 2. Database size (PGlite measurements)

`pg_total_relation_size` (heap + TOAST + indexes) summed over the 36 `zerolife_*` tables, after
`VACUUM ANALYZE`, plus `pg_database_size` for the whole PGlite database (which includes about
10.4 MB of system catalogs).

| Horizon | Synced rows | ZeroLife tables (incl. indexes) | of which indexes | PGlite database total | Database total vs 500 MB |
|---|---:|---:|---:|---:|---:|
| empty (migrated) | 0 | 1.00 MB | — | 10.43 MB | 2.1 % |
| **1 year** | 10,856 | **6.06 MB** | 2.36 MB | 15.76 MB | 3.2 % |
| **3 years** | 31,564 | **11.71 MB** | 4.11 MB | 21.46 MB | 4.3 % |
| **5 years** | 51,546 | **17.30 MB** | 5.87 MB | 27.06 MB | 5.4 % |
| **10 years** | 102,708 | **31.41 MB** | 10.26 MB | 41.18 MB | 8.2 % |

**Growth: about 2.8 MB of ZeroLife table data per year** (from year 1 to year 10). At that rate
the 500 MB planning figure is decades away. Even if hosted overhead doubled the ZeroLife share and
Supabase's own schemas took about 30 MB, ten years would stay under 20 % of 500 MB
(2 × 31 + 30 ≈ 93 MB). Indexes are about a third of the ZeroLife total. Each synced table has its primary key, the `(user_id, updated_at)`
pull-cursor index and, for dated tables, `(user_id, local_date)`.

### Highest-growth tables

| Table | Rows (10 y) | 1 y | 3 y | 5 y | 10 y | Growth / year |
|---|---:|---:|---:|---:|---:|---:|
| `routine_entries` | 29,200 | 0.77 MB | 2.13 MB | 3.48 MB | 6.88 MB | **0.68 MB** |
| `workouts` (extra) | 2,536 | 0.52 MB | 1.36 MB | 2.20 MB | 4.31 MB | 0.42 MB |
| `water_logs` | 21,938 | 0.48 MB | 1.24 MB | 1.96 MB | 3.90 MB | 0.38 MB |
| `expenses` | 10,949 | 0.34 MB | 0.84 MB | 1.38 MB | 2.65 MB | 0.26 MB |
| `habit_logs` (extra) | 8,810 | 0.28 MB | 0.70 MB | 1.08 MB | 2.10 MB | 0.20 MB |
| `journal_entries` | 1,097 | 0.22 MB | 0.48 MB | 0.73 MB | 1.41 MB | 0.13 MB |
| `tasks` (extra) | 5,527 | 0.20 MB | 0.46 MB | 0.72 MB | 1.38 MB | 0.13 MB |
| `learning_logs` | 2,716 | 0.20 MB | 0.45 MB | 0.68 MB | 1.26 MB | 0.12 MB |
| `focus_sessions` (extra) | 3,932 | 0.19 MB | 0.38 MB | 0.56 MB | 1.05 MB | 0.10 MB |
| `growth_logs` | 2,363 | 0.19 MB | 0.36 MB | 0.52 MB | 0.95 MB | 0.08 MB |
| `sleep_logs` (extra) | 3,481 | 0.16 MB | 0.30 MB | 0.47 MB | 0.84 MB | 0.08 MB |
| `reading_sessions` | 3,099 | 0.17 MB | 0.30 MB | 0.45 MB | 0.82 MB | 0.07 MB |
| `weight_logs` | 3,308 | 0.16 MB | 0.30 MB | 0.45 MB | 0.81 MB | 0.07 MB |

**Bounded by construction (constant size):**
- `quote_history`: 400 rows, 0.19 MB
- `zerolife_widget_ops`: 360 rows, 0.28 MB
- `zerolife_widget_shortcut_ops`: 180 rows, 0.13 MB
- `zerolife_widget_reminder_log`: 90 rows, 0.06 MB
- `zerolife_widget_counters` and `zerolife_widget_devices`: a few rows each

All other tables stay under 0.5 MB after 10 years.

The routine table dominates because it gets 8 rows a day, by design. If this ever mattered, it
would be the first candidate for archiving. Nothing in this project needs that.

## 3. RPC timing on the loaded data (PGlite, single-threaded WASM)

These timings are medians of 10–15 warm calls. Native Postgres is normally several times faster
than PGlite.

| | 1 y | 3 y | 5 y | 10 y |
|---|---:|---:|---:|---:|
| `zerolife_widget_snapshot_v2` | 29.5 ms | 51.1 ms | 57.1 ms | 53.2 ms |
| `zerolife_widget_snapshot` (v1) | 30.1 ms | 50.8 ms | 56.6 ms | 55.1 ms |
| routine history alone, 400-day window | 22.1 ms | 25.2 ms | 26.3 ms | 26.0 ms |
| routine history alone, **730-day window** (§H D-18) | 24.7 ms | 43.9 ms | 50.2 ms | 47.6 ms |
| `zerolife_shortcut_overview` | 2.9 ms | 2.6 ms | 3.1 ms | 3.9 ms |
| `zerolife_shortcut_reminders` | 3.5 ms | 3.1 ms | 3.1 ms | 3.2 ms |
| `zerolife_shortcut_log` (water) | 1.7 ms | 2.1 ms | 1.7 ms | 1.3 ms |

The snapshot cost is bounded by its 731-day window, not by the total history. It stops growing
once two years of data exist. The 730-day window roughly doubles the history part compared with
400 days, from about 26 ms to about 48 ms in PGlite. That is well within the widget's hourly
refresh and any statement timeout.

## 4. Attachment storage (estimate; not in the database)

Images are re-encoded on the device to at most 1600 px as JPEG q0.82 (`src/data/files.ts`), so
they are about 250–400 KB each. The bucket allows at most 5 MB per object. Assuming 300 KB per
image:

| Usage | Per year |
|---|---:|
| Receipts, ~4 / month | ~14 MB |
| Progress photos, ~1 / week | ~16 MB |
| Book covers uploaded, ~12 / year | ~4 MB |
| **Total** | **~30–35 MB / year (~0.3 GB in 10 years)** |

Compare this with the plan's **file storage** quota; verify it in the Supabase dashboard. Book
covers given as https URLs cost nothing.

## 5. Monthly API requests and egress for one user (estimate)

The sync model (`src/data/backend.ts`) is event-driven and never polls:
- a pull on start, resume (if a sync is pending or the last one was more than 120 s ago) and
  coming back online;
- a debounced push and pull after local writes;
- PostgREST upserts in chunks of 200 rows per table.

The widget refreshes about every 60 minutes, and Shortcuts are run by the user or a personal
automation.

| Source | Assumption | Requests / month | Response bytes each | Egress / month |
|---|---|---:|---:|---:|
| Widget snapshot (v2) | ~24 / day | 720 | 9.3 KB (measured; fixed size, mostly the 731-day history arrays) | ~6.7 MB |
| Widget taps (set_status / undo) | ~3 / day | 90 | ~0.3 KB | <0.1 MB |
| App pulls, nothing changed | ~12 opens / resumes a day | 360 | 0.6 KB (measured) | ~0.2 MB |
| Sync after local writes | ~10 bursts / day × (1–3 upserts + 1 pull) | ~900 | upserts ~0.1 KB; pulls carry the changed rows | ~0.8 MB (a typical day of changes is 29 rows = 12.7 KB measured, counted about twice for the 120 s cursor overlap) |
| Auth token refresh | ~10 / day | 300 | ~1.5 KB | ~0.5 MB |
| Shortcuts (log, reminders, overview) | ~11 / day | 330 | 0.05–0.6 KB (measured) | ~0.1 MB |
| Storage uploads / downloads | a few | ~20 | files are downloaded once per device, then cached in IndexedDB | — |
| HTTP response headers | ~0.5 KB per response | | | ~1.4 MB |
| **Total** | | **≈ 2,700 (range 2,000–4,000)** | | **≈ 10 MB / month** (uncompressed upper bound; less with gzip) |

A second device (for example an iPad) adds its own pulls and token refreshes, roughly +1,000
requests and +2 MB a month.

**One-off costs:** a full first sync on a new device or after a reinstall downloads every row as
one `zerolife_pull('-infinity')` response:

| Data on the account | Full sync download | PGlite query time |
|---|---:|---:|
| 1 year | 4.5 MB | 0.3 s |
| 3 years | 13.2 MB | 0.8 s |
| 5 years | 21.6 MB | 1.4 s |
| 10 years | 43.0 MB | 3.0 s |

These are uncompressed JSON sizes.

Compare the egress with the plan's egress quota; verify it in the Supabase dashboard. At about
10 MB a month, plus the occasional full sync, a single user uses a very small fraction of any
plausible quota. API request counts are not the limiting factor at this scale.

## 6. Observations and recommendations

1. **Database size is not a constraint.** The estimate is about 6 MB after one year and about
   31 MB after ten years of heavy use (ZeroLife tables, PGlite). Re-measure on the hosted
   project once a year: Dashboard → Reports → Database, or
   `select pg_size_pretty(pg_database_size(current_database()))`.
2. **Recommendation: page the initial pull.** The single-response full pull is the one item that
   grows without bound (43 MB of JSON at 10 years). Before the account holds several years of
   data, consider a paged first sync. This would be a new, additive RPC (for example per table
   with a row limit and a cursor) plus a client change. The existing `zerolife_pull` signature
   stays.
3. **Egress is dominated by the widget snapshot.** Its size is fixed at 9.3 KB because of the
   731-day history arrays. Halving the refresh rate, or compressing the history (run-length or
   bit-packing), would be the levers if egress ever mattered.
4. **Unbounded growth is limited to user-entered records.** Every server-generated log is
   bounded:
   - widget ops and Shortcuts ops: 90 days;
   - reminder log: 30 days;
   - widget quote history: a 200-slot ring;
   - pairing codes and attempts: 1 day.

   The pre-v2 widget quote rows (`qh:w:<uuid>`, at most one an hour) are left in place, because
   migrations never delete data. They stop growing once the v2 migration is applied.
