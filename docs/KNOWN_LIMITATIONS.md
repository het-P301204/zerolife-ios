# Known limitations

This page lists, plainly, what ZeroLife does **not** do and where iOS sets the limits.

## Not validated on a physical device
- **No part of ZeroLife has been run on a physical iPhone or in Scriptable yet.**
- The web app was checked only in a desktop browser at 393 × 852, which emulates the iPhone 15 size.
- The widget was checked only with a mocked Scriptable runtime and approximate layout estimates.
- Until [DEVICE_TEST_CHECKLIST.md](DEVICE_TEST_CHECKLIST.md) is completed on a real iPhone, treat these as unverified:
  - the iOS-specific behaviour (safe areas, keyboard, Home Screen install, storage durability);
  - every widget rendering detail (fonts, SF Symbols, heights).

## iOS widget constraints (Scriptable)
- **Tapping a widget opens Scriptable briefly.**
  - A tap on a card or Undo uses a `scriptable:///run/…` deep link. iOS opens Scriptable, the script records the action, then you return to the Home Screen.
  - iOS 17 interactive widget buttons now exist in Scriptable's docs, but this release uses deep links. They are documented and predictable, and they carry an explicit intended state, date and op id.
- **iOS decides when widgets refresh.** ZeroLife asks for about 60 minutes, and iOS may refresh less often, especially in Low Power Mode. After a tap the widget re-renders from the server snapshot.
- **The widget works only in synced mode.** It needs the Supabase backend. In on-device mode there is nothing for it to read.
- **Unpairing.** Unpair from the widget menu while online so the server revokes the token. If you unpair offline, also revoke the device in Settings → Widgets.

## Notifications and reminders
- **A web page on iOS cannot schedule local notifications.**
  - Web Push on iOS 16.4+ works only for Home Screen web apps, and it needs a push server. This build includes no push server.
  - ZeroLife therefore makes **no claim** of push reminders.
  - Two honest alternatives are offered instead:
    - **Calendar alerts:** Settings → Reminders exports a calendar file (`.ics`) with alerts that iOS Calendar delivers natively.
    - **Shortcuts automation:** a Personal Automation (Time of Day) runs the ZeroLife Scriptable script with the `reminders` action. The server applies the same eligibility rules as the app (done, skipped, rest, vacation, quiet hours, office hours, daily cap) and returns only what is still due, so the automation can show a notification. See [SHORTCUTS.md](SHORTCUTS.md).
  - **Design note:** smart reminders through web push were considered. Web Push needs a push server running all the time, which conflicts with the ₹0, no-paid-infrastructure rule, so it was not built.
- Changing reminder times in the calendar route means importing a fresh calendar file and deleting the old events.
- Whether iOS asks for confirmation before running a time-of-day automation depends on the iOS version; check it on your iPhone.

## Shortcuts
- Shortcuts run through Scriptable's **Run Script** action, so the access token stays in the iOS Keychain and never appears in a shortcut definition or URL.
- Shortcut writes are not queued offline. Without a connection the result is "Offline — not saved".
  - If a request times out after the server saved it, the same message appears. Pass an `op` value in the shortcut to retry safely without a duplicate.
- Not yet verified on a device:
  - Keychain access from the Shortcuts extension;
  - "Run In App" off;
  - dictionary output.
- A reminder returned by the `reminders` action counts as delivered once the server replies. If the reply is lost or the shortcut fails before notifying, it is not repeated until its next eligible slot.
- The `reading` action records pages and updates the book, but it does not tick the routine's `read` activity. Use the `routine` action for that.

## Health data
- ZeroLife does **not** read Apple Health. Web apps and Scriptable widgets cannot access HealthKit.
- Sleep, weight and workouts are entered by you.

## Storage and sync
- Safari can evict website storage if the site is unused for a long time. Installing to the Home Screen and the app's persistent-storage request make this less likely, but only sync or a backup file protects your data.
- Sync is last-writer-wins per record, based on the device clock. Two devices editing the same record while offline: the later edit wins.
- A free Supabase project pauses after a period of inactivity. While paused, the app keeps working offline and the widget shows cached data. Restore the project from the Dashboard.
- Settings and routine edits made before the first download on a new device stay on that device only. If the account already has settings or a routine, the account's version wins and the local edit is dropped.
- Downloads fetch all changes since the last sync in one request. A very large first download (years of data) may be slow on a weak connection; paged downloads are a possible future improvement.
- Attachments (receipts, progress photos, covers) are limited to 5 MB each. Images are compressed on the device.

## Content
- **Bhagavad Gita:** the source counts 701 verses because chapter 13 has 35, including Arjuna's opening question. Many editions count 700. ZeroLife keeps the source numbering.
- **Hindi and Gujarati:**
  - Licensed full translations are **not** included.
  - The 108 curated verses have short **ZeroLife interpretations** in hi and gu, clearly labelled as interpretations, not translations.
  - These still need a proofread by a native speaker.
  - Other verses show English only, with a visible note.
- **English translation:** Swami Sivananda's English text is public domain in India. Its copyright status elsewhere was not assessed.
- **Quotes:** the 2,717 quotes are original to ZeroLife, written for this app. They are not attributed to real people.

## Browser support
- The v2 design uses CSS `color-mix()` and `backdrop-filter`, which need Safari 16.2 or later (iOS 16.2+). On older iOS versions some tints and glass effects fall back to flat colours.

## Scope boundaries (by design)
- No attendance, clock-in or clock-out, overtime or working-hours calculation. Office hours appear only as a protected band in the routine.
- No integration with, or access to, any other application or its data.
- No analytics, ads or third-party trackers.
- Open Library is contacted only when you search for a book or load a cover.

## Not implemented in this release
- Push notifications (see above).
- Apple Health integration.
- A pattern channel for widget quotes: the widget has no history to learn from, so it uses context 70 / Gita 20 / random 10, while the app uses the full 50 / 20 / 20 / 10 mix.
- Multiple user profiles on one device; one account per device partition is supported.
- Server-side scheduled jobs; housekeeping runs opportunistically inside the RPCs.
