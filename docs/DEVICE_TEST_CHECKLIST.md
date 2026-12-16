# Physical device test checklist

**Status: NOT RUN.** No check on this list has been performed on a physical iPhone or in Scriptable. Mark each item with the device, iOS version and date when you test it. Do not mark anything as passed without actually doing it on the device.

Target: iPhone 15 (393 × 852 pt), latest iOS, Safari, Home Screen install.

## A. Install and shell
- [ ] Safari → Share → Add to Home Screen shows the ZeroLife icon (lavender ring, Z) and the name "ZeroLife".
- [ ] Launching from the Home Screen opens full screen (standalone) with the splash image, no Safari chrome, and a translucent status bar.
- [ ] Safe areas: the header clears the Dynamic Island, and the glass nav clears the home indicator.
- [ ] The glass nav blurs the content behind it (Balanced mode), shows the active pill, and has exactly 4 tabs.
- [ ] The quick-add button opens the sheet with all 8 actions; each one opens its form.
- [ ] Sheets drag down to dismiss from the handle. With the keyboard open, the focused field stays visible and the sheet sits above the keyboard.
- [ ] Inputs don't zoom the page on focus (16 px font).
- [ ] Rotation stays portrait. VoiceOver reads the buttons with sensible labels.
- [ ] Reduce Motion (Settings → Accessibility) removes transitions and sparks.
- [ ] Battery Saver mode removes blur and glows. Enhanced mode shows the spotlight.
- [ ] Offline (Airplane Mode): the app opens, all screens work, and edits are kept. After reconnecting they sync.
- [ ] Update flow: deploy a new build, see the "Update available" toast, reload, and the data is intact.

## B. Daily routine
- [ ] Day resets at local midnight (IST). Check the day before and after 00:00.
- [ ] The two hero cards advance as activities complete. Swipe left completes. Undo restores the last change.
- [ ] Skipped, Not applicable (rest/sick/other) and notes work. Not applicable leaves the denominator.
- [ ] Bedtime asks for the actual time. On time completes it; late records the time only.
- [ ] Logging sleep ≥ target completes "Sleep 8h" for that morning.
- [ ] Logging a workout completes Gym. Marking Gym done shows as a gym day in the Gym module (single source of truth).
- [ ] Vacation mode: days show as vacation and the streak is not broken.
- [ ] Editing the routine (Settings → Daily routine) applies from today; past days are unchanged.
- [ ] The office-hours band shows 10:30–18:30; evening items are labelled "later" before 18:30.

## C. Modules (spot checks)
- [ ] Weight: log, goal, chart ranges, measurement with photo (camera and library).
- [ ] A library photo (including one shot in HEIC) attaches. A downloaded copy has no location data in its details.
- [ ] Expenses: add with ₹ amounts (paise), receipt photo, budget, recurring, search. The Excel export opens in Numbers or Excel with ₹ formatting.
- [ ] Reading: add a book (manual and Open Library), log pages, timer survives locking the phone, finish a book.
- [ ] Habits, Goals, Tasks, Sleep, Water, Focus (timer keeps time while backgrounded), Journal (search), Calendar.
- [ ] Wisdom: quote of the day stays stable all day; shuffle doesn't repeat; favourite and hide work.
- [ ] Gita: chapters, verse with Sanskrit (Devanagari renders), transliteration, English; hi and gu interpretations show their labels; reflection saves.
- [ ] Insights week/month/year numbers match the data entered. The annual report downloads.
- [ ] Achievements unlock from real data only.

## D. Data
- [ ] Backup downloads to Files; restore on a second device or a fresh install restores everything.
- [ ] Delete data on this device requires typing DELETE and works.
- [ ] Reminders: the `.ics` imports into Calendar with "Add All", and alerts fire at the chosen times.

## E. Sync and account (synced mode)
- [ ] Sign up, then disable sign-ups in Supabase. Sign in on a second device and the data appears.
- [ ] Edit on device A, open device B (foreground), and the change appears.
- [ ] Sign out with pending changes warns; sign out clears the device.
- [ ] Sign out in Airplane Mode: after reopening the app it is signed out and shows no account data.
- [ ] Open the app offline more than an hour after last use: your own data and settings show (no onboarding). Back online, sync resumes and the widget privacy settings are unchanged.
- [ ] Attachments uploaded on A display on B.

## F. Widgets (Scriptable)
- [ ] The script installs from `/widget/ZeroLife.js`; pairing from the clipboard succeeds and the token lands in the Keychain.
- [ ] **checklist** (medium): ring on the far left, two pending cards, streak, footer dots, Undo, "Made with ❤️ by Het". Check the small and large sizes too.
- [ ] Tapping a card opens Scriptable, records completion and returns. The PWA shows the change after sync.
- [ ] Undo reverts exactly the last tap, including after an offline queued tap.
- [ ] On the small checklist widget, a tap asks "Mark … done?". Cancel changes nothing.
- [ ] A copied widget link with the `k=` part removed or changed, opened from Notes, is refused with "This link didn't come from your ZeroLife widget." and changes nothing.
- [ ] After done → Undo, tapping the same card again completes it.
- [ ] After pairing, the clipboard no longer holds the pairing string.
- [ ] **overview** (medium): quote first; rings for weight (lavender), expenses (peach), reading (gold), gym (mint); sync indicator; branding. Small and large render.
- [ ] Privacy toggles (hide weight, spending, book title) reflect on the widget. The journal never appears.
- [ ] Revoking the device in the app makes the widget show "Re-pair needed" and no personal data (weight, spending, name). Unpair from the widget menu revokes on the server.
- [ ] Refresh: the widget updates within about an hour; the stale indicator appears when the data is old.
- [ ] Fonts, SF Symbols and ✦ / ॐ glyphs render. Nothing is clipped at the iPhone 15 widget sizes. Medium overview values (`79.4kg`, `₹8,450`, `p. 130`, `18/22`) fit at the same size, and the Undo and Shuffle tap areas respond across their full width.
- [ ] Battery: no noticeable drain from the widget over a day (Settings → Battery).
