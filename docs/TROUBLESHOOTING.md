# Troubleshooting

## App

| Symptom | Likely cause | Fix |
|---|---|---|
| Blank screen after an update | Old cached files from the service worker | Close the app completely and reopen it. If that fails: Safari → Settings → Advanced → Website Data → remove your domain (this deletes local data, so sync or back up first). |
| "Update available" keeps appearing | A new version was deployed | Tap **Reload**; your data is kept. |
| Sync chip shows "offline" | No network | Keep using the app; changes wait in the outbox and sync automatically when you are back online. |
| Sync error mentioning the network or a server error | Supabase project paused or unreachable | Open the Supabase Dashboard and restore the ZeroLife project. Then Settings → Account & sync → **Sync now**. |
| "Sign in again" or an auth error | Session expired or password changed | Settings → Account & sync → sign in. Pending local changes are kept. |
| Signing out warns about unsynced changes | Some changes have not reached the server | Get online, tap **Sync now**, then sign out. Signing out anyway deletes those changes from the device. |
| Data looks different on two devices | Not synced yet, or edits made offline on both | Sync both. The most recent edit to each record wins. |
| A routine change doesn't affect past days | By design | Schedule versions apply from today onward. Past days keep the schedule that applied then. |
| Streak didn't increase | The day hasn't reached your threshold (default 75% of eligible activities) | Mark activities that don't apply as **Not applicable** (rest, sick, other). They leave the denominator. |
| The bedtime activity didn't complete | Bedtime needs the actual time, and it must be on or before "in bed by" (Settings → Goals & targets) | Open the bedtime activity and enter the time, or log sleep. |
| Excel file won't open | Download interrupted | Export again. Files are generated on the device; try CSV as an alternative. |
| Book search finds nothing | Offline, or Open Library unreachable | Add the book manually; search is optional. |
| Storage "Not granted" in Settings → Data | Safari didn't grant persistent storage | Install to the Home Screen and use the app regularly. Keep backups or use sync. |

## Widget (Scriptable)

| Symptom | Fix |
|---|---|
| "Pair this iPhone" or "Re-pair needed" | Settings → Widgets → **Create pairing code**, copy it, and run ZeroLife in Scriptable. A revoked or expired device token shows this. |
| Pairing says invalid code | Codes are single-use and expire after 10 minutes, and pairing locks for 15 minutes after repeated failures. Create a fresh code. |
| Widget shows "stale" or an old time | iOS decides refresh timing. Open the ZeroLife script in Scriptable once to force a refresh. Check the Supabase project isn't paused. |
| Tapping a card opens Scriptable | Expected on iOS: the tap runs the script, which records the action, and then you return. See [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md). |
| Tap recorded but the widget didn't change | Wait for iOS to re-render or open the script once. Offline taps are queued and sent on the next run; taps older than 2 days are dropped with a note. |
| The wrong layout appears | Edit Widget → Parameter must be exactly `checklist` or `overview`. |
| "Rate limited" | More than 240 calls per hour from one device. It resets within the hour. |

## Database (owner)
- **Verify the project before any SQL**: the ZeroLife name and ref. See [DATABASE.md §5](DATABASE.md).
- To disable the widget immediately or revoke every device, see [ROLLBACK.md](ROLLBACK.md).
- Local SQL tests: `npm run test:sql`.

## Getting diagnostics
- App: Settings → Account & sync shows the last sync time and last error. Settings → About shows the version.
- Widget: run ZeroLife inside Scriptable. The menu shows the last refresh and sync status. Tokens are never logged.
