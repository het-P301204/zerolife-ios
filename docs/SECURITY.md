# Security

This page describes ZeroLife's security model and records the results of the release security review. The widget and database details are in [DATABASE.md §3](DATABASE.md); the contracts are in [CONTRACTS.md](CONTRACTS.md).

## Assets and threats
| Asset | Threats considered |
|---|---|
| Personal records (journal, weight, spending, sleep) | Another user or an anonymous caller reading them; leakage through widgets, caches, logs or third parties |
| Account session | Token theft from storage or URLs; session reuse after sign-out |
| Widget device token | Theft from the device or a database dump; brute-forced pairing; replayed or forged taps |
| Other projects in the same Supabase account | Any access, modification or credential reuse |
| Integrity of history | Stale or forged writes overwriting newer data; destructive migrations |

## Controls

### Isolation
- ZeroLife uses its **own** Supabase project. Every object is named `zerolife_…`. No code, configuration or credential refers to any other project.
- There is no attendance, clock-in or out, overtime or working-hours logic.

### Database (RLS-first)
- RLS is enabled on every table, with per-operation policies scoped to `auth.uid()`.
- `anon` has **no** table privileges. Widget tables have no API access at all.
- Triggers stamp `updated_at` and keep `user_id` and `id` immutable. Writes older than the stored `client_updated_at` are ignored, so a stale device cannot overwrite newer data.
- CHECK constraints bound JSON shapes and sizes. `cover_url` must be https and resource URLs must be http(s).
- Helper functions live in a non-exposed `zerolife_private` schema. Every `SECURITY DEFINER` function pins `search_path = ''`, validates its inputs and has explicit grants. Tests assert all of this.
- Migrations are non-destructive and idempotent; a test re-applies them with data present.
- Storage uses a private bucket. Object paths are prefixed with the owner's uid and policies enforce that prefix.

### Keys and secrets
- The browser and the widget hold only the **public anon key**. The service-role key is never used by ZeroLife: not in the frontend, not in Scriptable, not in git.
- `.env*` files are git-ignored, and a scan of the repository found no keys or JWTs.

### Authentication and sessions
- Email and password via Supabase Auth. The session is stored under the `zerolife-auth` key. Session detection from the URL is off, and token fragments from email-confirmation links are stripped from the address at boot, so tokens never stay in a URL.
- After creating the owner account, sign-ups should be disabled ([INSTALL.md step 5](INSTALL.md)).
- **Sign-out** refuses to silently drop unsynced changes. It then signs out with `scope: 'local'`, which removes the stored session before any network request, so it works offline. It also deletes the account's local database partition, the `zerolife.*` keys and the cached book covers.
- **Per-account local data:** each account has its own partition (`zerolife-u-<uid>`). Offline with an expired access token, the app keeps using the stored account's partition rather than the shared pre-sign-in one.
- **First sign-in:** data entered before sign-in is merged into the account, together with its attachment files. The account's own settings document always wins, so privacy flags can never be reset this way.
- **Server-ended sessions:** if the server ends a session (refresh token rejected), the partition is deleted once nothing in it is waiting to sync.

### Widget
- **Pairing:** a one-time code (about 40 bits, 10-minute lifetime, stored as a hash). There is a global limit of 10 failed attempts per 15 minutes.
- **Device token:**
  - 256-bit and stored only as `sha256` on the server.
  - Kept in the iOS Keychain and sent only in request bodies. It is never placed in a URL and never logged.
  - Revocable from the app or by the widget itself (unpair).
  - Has a sliding 90-day expiry and a limit of 240 calls per hour.
- **Writes:** idempotent per `(device, op_id)` and limited to today or yesterday and eligible activities. Each write carries its intended status. Undo is targeted and conflict-checked. Activity ids are limited to 1–64 characters (`invalid_activity` otherwise).
- **Tap links:** every done and undo link carries a per-install link key (`k=`). The key is kept in the Keychain and never sent to the server. A link without the right key is refused before anything is read or sent, so a link in Messages, Notes or a web page cannot change data. On the small widget, a tap asks for confirmation before completing.
- **Data minimisation:** the snapshot never includes the journal, measurements, attachments, notes or passages. Privacy toggles are applied in SQL. Quote category and hidden lists are reduced to short strings.
- **Dead tokens:** on `revoked`, `invalid_token` or `expired`, the widget deletes all cached account data and shows only "Re-pair needed". After pairing, the pairing string is cleared from the clipboard.

### Shortcuts (v2)
- **Separate token kind:**
  - Shortcuts pair with their own one-time code (`kind = 'shortcuts'`) and get their own device token, stored in separate Keychain items (`zerolife.v1.shortcut*`).
  - Each kind can call only its own functions. Anything else returns `wrong_scope`, and refused calls do not count against the rate limit.
  - A Shortcuts token cannot read the widget snapshot or toggle routine entries through widget calls.
- **No credentials in shortcuts:** a shortcut only runs the Scriptable script with a small parameter. The token never appears in a shortcut definition, a URL, or the shortcut's output.
- **Server validation:**
  - Every Shortcuts write is validated in SQL (action list, value ranges, today or yesterday only, eligibility).
  - Writes are idempotent per `(device, op_id)`, so a retried shortcut cannot create duplicates.
  - Revocation works the same way as for widgets.
- **Minimal output:** overview and reminders follow the widget privacy flags. Reminder text never contains numbers or private values.
- **Server-only tables:** `zerolife_widget_counters`, `zerolife_widget_shortcut_ops` and `zerolife_widget_reminder_log` have RLS on, no policies and no API grants. They are reachable only through the security-definer functions, and "Delete all server data" clears them.
- **No service-role key** is used anywhere: not in the app, the script or a shortcut.

### Web app
- **Content-Security-Policy:**
  - `script-src 'self'`, with no inline or eval scripts.
  - Explicit `connect-src` and `img-src` allow-lists (Supabase, Open Library). The build pins the page's policy to its own Supabase project origin, so no other project can be contacted. There are no `wss:` entries.
  - `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`.
  - `frame-ancestors 'none'`, set through HTTP headers.
- **Other HTTP headers** (`vercel.json`, `public/_headers`): HSTS, `nosniff`, Referrer-Policy, Permissions-Policy (camera, microphone and geolocation off), X-Frame-Options DENY, COOP.
- **Service worker:** caches only static build assets and public Open Library covers. Authenticated API responses are never cached.
- **Inputs:** validated (amounts, dates, sizes). Money is integer paise. Exports neutralise CSV formula injection.
- **Restore and sync:** backups are validated before restore. Unknown tables, rows and columns are dropped. Sync sends only known server columns. A row the server rejects is set aside on the device instead of blocking every upload, and downloads still run when an upload fails.
- **Attachments:**
  - Allowed types only, 5 MB maximum.
  - Every image is decoded and re-encoded on the device, which removes EXIF, GPS and camera metadata. An image that cannot be decoded is refused.
  - Files download with header authentication (no signed URL).
  - "Delete all server data" removes every file first and stops before deleting records if any file removal fails.
- **Third parties:** none for analytics or ads. Open Library is contacted only on an explicit search or cover load.

## Residual risks (accepted, documented)
1. **Global pairing lockout:** anyone can trigger the 15-minute pairing lockout by guessing. Impact is availability only; a per-IP limit would need request headers.
2. **Leaked database dump:** a pairing code hash could be brute-forced offline (about 40 bits). Codes expire in 10 minutes and are single-use.
3. **Future device clock:** a PWA device clock set far in the future could make its edits win LWW until corrected. Widget writes are immune because the server clamps them.
4. **Open sign-ups until disabled:** strangers could use the free-tier quota but cannot read anyone's data. Mitigated by INSTALL step 5.
5. **No device cap:** there is no limit on how many devices one user can pair.
6. **Local device access:** data on the phone is protected by iOS device encryption and the Safari sandbox, not by an extra app passcode.
7. **PDF metadata:** receipts uploaded as PDF are stored as-is, including any author or creator fields the PDF carries. Images are always cleaned.
8. **Offline sign-out:** this device is signed out at once. The server-side revocation of the refresh token happens only if the request reaches the server; otherwise the token stays valid on the server until it expires. It is no longer stored anywhere on the device.
9. **Widget link key is a bearer key:** anyone holding a genuine widget link (only ever drawn on the owner's home screen) could replay it within its own date and activity. It is not a signature over the parameters.
10. **Rejected rows stay local:** a row the server rejects stays on the device, counted as pending, until it is edited. Sign-out warns before discarding it.
11. **Shortcut timeouts:** if a Shortcuts write reaches the server but the reply is lost, the shortcut reports "Offline — not saved". A shortcut that passes its own `op` value can retry without creating a duplicate; one that does not may create a second entry if run again.
12. **Reminders marked delivered on reply:** the `reminders` action marks a reminder as sent when the server replies. If the reply is lost, or the shortcut fails before showing its notification, that reminder is not sent again until its next eligible slot.

## Release security review
_See the "Review findings" section below for the independent review performed before release._

### Review findings
An independent Opus security review of the whole repository (app, SQL, widget, hosting config) ran on 2026-12-15. It reported 1 high, 2 medium, 5 low and 7 informational findings. It found no way for one user to reach another user's data. RLS, grants, the widget RPCs and storage policies held up under probes.

All findings were fixed. Each fix is covered by an automated test (vitest, the SQL suite or the widget suite). The fixes have not been re-reviewed by an independent reviewer, and none has been checked on a physical iPhone.

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | High | Opening the app offline with an expired session showed onboarding in the shared partition. Its settings later overwrote the account's, resetting the widget privacy flags. | The stored account's partition is used offline. On merge, the account's settings document always wins. (`tests/sync-auth.test.ts`) |
| 2 | Medium | Sign-out failed silently offline, so the session survived a reload. | `signOut({ scope: 'local' })` and explicit removal of the stored session. |
| 3 | Medium | Attachments added before sign-in lost their files when moved into the account. | Files are copied before the pre-sign-in partition is deleted. |
| 4 | Low | The covers cache and `zerolife.*` keys survived sign-out. | Both are cleared on sign-out and on "Delete data on this device". |
| 5 | Low | One bad restored row could block all syncing. | Unknown columns are dropped, rejected rows are set aside, and downloads still run. `npm run check` fails if `src/data/columns.ts` drifts from the migrations. |
| 6 | Low | "Delete all server data" could leave private files behind. | It pages through every file, checks every error, and stops before deleting records. |
| 7 | Low | Widget tap links could be triggered from any link. | Per-install link key `k=`, compared in constant time. |
| 8 | Low | Re-tapping after an undo was silently ignored. | A fresh op id is used once a tap has been undone. |
| i1 | Info | A 60-second signed URL put a token in a URL. | Header-authenticated `download()`. |
| i2 | Info | Email-confirmation tokens stayed in the URL fragment. | Stripped at boot. |
| i3 | Info | The CSP allowed every `*.supabase.co` project, plus unused `wss:` and `img-src` entries. | Pinned at build time; unused entries removed. |
| i4 | Info | The snapshot passed nested JSON in quote lists through to the widget. | Migration `20261215000400`: short strings only, capped. |
| i5 | Info | A long activity id made `set_status` return HTTP 500. | `invalid_activity` for ids outside 1–64 characters; the PWA enforces the same limit. |
| i6 | Info | HEIC photos, and JPEGs that didn't shrink, kept their EXIF and GPS data. | All images are re-encoded; undecodable images are refused. |
| i7 | Info | The pairing string stayed on the clipboard, and a dead token left cached data visible. | The clipboard is cleared and the cache wiped. |

**Hard requirements:**
- **Held:** no service-role key in the frontend; no privileged credentials in Scriptable; no secrets in git; RLS never disabled; no access to other projects; journal never in widgets; no unnecessary third parties; non-destructive migrations; widget ops carry intended state, date and op id; no service-worker caching of authenticated responses.
- **Fixed:** "caches partitioned and cleared on logout" was violated before findings 1, 2 and 4 were fixed.
- **No longer any exceptions:** "No access tokens in URLs" now holds without the earlier caveats (i1, i2).

### v2 review findings
A second independent Opus security review covered the v2 refinement (design system, intelligence layer, Shortcuts, migration `20261216000500`) on 2026-12-16. It reported no critical or high findings: 2 medium and 7 low. Every hard requirement above still held: no service-role key anywhere, tokens only in POST bodies, RLS on every new table, `security definer` functions with an empty `search_path`, and a non-destructive migration.

Findings 1–7 and 9 were fixed, each with an automated test. Finding 8 is accepted as residual risk 12. The fixes have not been re-reviewed independently or checked on a physical iPhone.

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Medium | The Shortcuts `reading` action over-counted pages at the end of a book and never marked the book finished. | Pages are counted after the cap; reaching the last page sets `completed` and the finish date. (SQL `rd5`, `rd6`) |
| 2 | Medium | Settings or routine edits made before the first download were queued and could overwrite the account's own. | Pre-download edits stay local seeds; the account's data wins. (`tests/seed-edits.test.ts`) |
| 3 | Low–medium | A row the server had rejected held the download cursor back forever. | Rejected rows no longer pin the cursor. (`tests/data-fixes.test.ts`) |
| 4 | Low | Widget input limits differed from the server's. | Widget limits match the server (weight 20–400 kg, pages 1–2000, water 1–5000 ml, topic 64 characters). |
| 5 | Low | A Shortcuts expense could carry an unknown category id. | Unknown or deleted categories become `cat_other`. (SQL `e4`) |
| 6 | Low | A quote row dated in the future could stay "current" for good. | Rows more than 5 minutes ahead are ignored. |
| 7 | Low | Privacy masking missed the Home weight change and the Insights budget share. | Both are masked. |
| 8 | Low | A reminder is marked delivered before the shortcut has shown it. | Accepted; residual risk 12. |
| 9 | Low | Pairing didn't check that the issued token was the expected kind (widget or Shortcuts). | The kind is checked; on a mismatch the new token is revoked and pairing fails. |
