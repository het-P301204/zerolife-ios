# ZeroLife widget (Scriptable)

*Become 1% better every day.* Made with ❤️ by Het

`ZeroLife.js` is a single [Scriptable](https://scriptable.app) script. It renders two home-screen widgets, chosen by the widget **Parameter**:

| Parameter | Widget | Sizes |
|---|---|---|
| `checklist` (default) | **Daily Discipline**: a metallic routine ring, streak, your next two activities, Undo and eight status dots for the day | small · **medium** · large |
| `overview` | **Personal Progress & Motivation**: a ZeroWisdom quote first (general, Bhagavad Gita or your own, chosen to fit your day), then Weight, Expenses, Reading and Gym rings | small · **medium** · large |

Medium is the main size for both. Small is a **reduced view** (see [What each size shows](#what-each-size-shows)).

The look is **Obsidian Glass**:
- an obsidian background (#101117) with graphite glass cards (#1D1E26);
- each activity in its own colour (Sleep, Walk, Read, Growth, Cyber, Gym, Explore, Bedtime);
- metallic rings with round caps, a luminous end dot and, on rings of 50 pt and larger, precision ticks.

The routine ring uses ZeroLife's signature gradient (violet → lavender → rose → champagne). The metric rings use their module colours: lavender (weight), peach (expenses), champagne (reading) and mint (gym). Rings are drawn once and cached as images, so redraws are cheap on battery.

The same script also runs **from the Shortcuts app** (log an expense or weight, get reminders, and so on) with its own separate token. See [docs/SHORTCUTS.md](../docs/SHORTCUTS.md).

The script holds no URLs, keys or tokens. Pairing stores everything in the iOS Keychain.

---

## 1. Install

1. Install **Scriptable** from the App Store (free). You need iOS 17 or later.
2. Get the script. In ZeroLife open **Settings → Widgets & Shortcuts → Copy script**, then
   in Scriptable tap **+**, paste, and rename the script **ZeroLife** (tap the title).
   - If copying fails, tap **Open script** (it is served at **`<APP_URL>/widget/ZeroLife.js`**), then
     tap and hold the text → **Select All** → **Copy**.

   Or save `widget/ZeroLife.js` to **iCloud Drive → Scriptable**.
3. Run it once (tap the script). A menu opens.

To update later, paste the new version over the old script. The script never downloads code at
run time; the only files it fetches are your data and the quote pack.

> Deep links use the script's current name (`Script.name()`), so any name works. If you rename the
> script later, existing widgets keep their old links until their next refresh.

## 2. Pair this iPhone

1. In the ZeroLife app, open **Settings → Widgets → Create pairing code**, then tap **Copy pairing
   string**. You get a `ZLPAIR1:…` string. The code inside is single-use and valid for 10 minutes.
2. In Scriptable run **ZeroLife → Pair device**. If the code is on the clipboard it is detected
   automatically. Otherwise paste it into the text field.
3. You'll see **Paired ✦** and a preview of Daily Discipline.

The device token is returned once. It goes into the Keychain (`zerolife.v1.deviceToken`) and is never
shown or logged. A device that goes unused for 90 days expires: the widget then shows **Re-pair
needed**, and you repeat these steps.

**Shortcuts are paired separately** (menu → **Pair Shortcuts**, with a Shortcuts pairing string that
contains `"t":"shortcuts"`).
- **Separate token.** That token goes into its own Keychain item (`zerolife.v1.shortcutToken`), next to its own copy of the server address and key.
- **Kinds can't be swapped.** **Pair device** refuses a Shortcuts string and **Pair Shortcuts** refuses a widget string, before anything is sent, so one kind of token can never be stored as the other.
- **Independent.** Pairing, re-pairing or unpairing one leaves the other untouched.

See [docs/SHORTCUTS.md](../docs/SHORTCUTS.md).

## 3. Add the two widgets

1. Long-press the Home Screen → **Edit → Add Widget** → **Scriptable** → choose **Medium** → **Add Widget**.
2. Long-press the new widget → **Edit Widget**:
   - **Script:** `ZeroLife`
   - **Parameter:** `checklist`
   - **When Interacting:** leave it at the default (the widget sets its own tap links).
3. Repeat with a second widget and set **Parameter** to `overview`. Use **Large** if you want the full
   layout with all labels, the quote reference and weight deltas.

### What each size shows

| | Small (reduced view) | Medium | Large |
|---|---|---|---|
| **Daily Discipline** (`checklist`) | Progress ring, streak and your **next** activity. The header shows the streak, or the sync state when the data isn't fresh. No Undo, no second card, no dot row. Tapping asks for confirmation first, e.g. **"Mark Sleep 8h done?"** (see §4). | Header with the date and sync state (a mint dot when fresh). The routine ring stays on the left, the compact streak below it. On the right, your next two pending activities as glass cards that advance as you complete them (a dimmed **Later today** badge for an evening item before 6:30 PM). Eight status dots in activity colours, Undo, and the credit. | Everything in medium, plus the full date, "N of M done", best streak, the streak rule and a dot row with every activity of the day. |
| **Personal Progress & Motivation** (`overview`) | A quote (up to 5 lines), its category, or for the Gita **ॐ GITA**, the chapter and verse and a **PARAPHRASE** tag, the date (or the sync state) and the credit. **No metric rings**: four rings at 22 pt would leave the quote 3 lines and their labels below a readable size. Tapping shuffles. | **Quote first**: the category row (date, category and the **⇄ Shuffle** pill), the quote (up to 3 lines; for the Gita, 2 lines plus the reference and **PARAPHRASE** tag), a thin champagne accent line, then four compact metallic rings in one row (e.g. `79.4kg` · `₹8,450` · `p. 130` · `18/22`), with the sync state and credit at the bottom. | Wordmark and tagline, a longer quote with its reference, the champagne accent line, four labelled rings with a detail line each (weight change, budget, book title, sessions this month), sync state and credit. |

Activity icons and completed dots use each activity's colour. Text is never set below 9 pt (labels)
or 10 pt (numbers); an unusually long name may still shrink slightly to fit on one line.

**Weight ring** (V2_CONTRACTS §H). When ZeroLife sends `weight.progress` the ring shows it. Otherwise the widget works it out the same way:
- **Start.** Your start weight, or else your earliest weigh-in.
- **Losing.** (start − now) / (start − target).
- **Gaining.** (now − start) / (target − start).
- **Maintaining.** Full when you're on target and empty 2 kg away (a ±2 kg band).

The ring stays empty (no %) when a value is missing or the start is already past the target. It still shows how far you are from the goal ("1.4 kg to goal"). **Set goal** appears only when no target weight is set.

## 4. What taps do

iOS widgets cannot run code in place, so **every tap opens Scriptable for a moment**. The script applies
the change and confirms it with a banner such as **"✓ Walk done · 4 of 8 done today"**. Swipe back home
afterwards. Allow notifications for Scriptable the first time, or the banner can't appear.

Prefer to see the updated widget instead? In Scriptable run **ZeroLife → Tap feedback** to switch
between the banner and the widget preview.

| Where | Action |
|---|---|
| Activity card (medium, large) | Marks that activity **completed** for the day shown (`zl=done`). Each card link carries a one-time op id, so tapping the same card twice before the widget refreshes is harmless. Tapping it again **after an Undo** marks it done again (it is sent as a new tap). |
| "Later today" card (evening item before 6:30 PM) | Same as above. It is dimmed only as a reminder. |
| Small Daily Discipline (anywhere) | Marks your **next** activity done, like a card. When everything is done it opens the app instead. Links drawn by older versions still ask first. |
| ↶ Undo (left side of the footer) | Reverts your last tap for that day (`zl=undo`). The tap target is the whole left part of the footer, not just the word. It is dimmed when there is nothing to undo. Tapping it twice undoes once; tapping it again after a newer tap undoes that tap. |
| Category row / **⇄ Shuffle** pill (medium, large) · whole small Overview | Shows the next quote now (`zl=shuffle`). |
| Anywhere else on Daily Discipline | Marks your **next** activity done. When everything is done it opens the ZeroLife web app (`zl=open`). |
| Anywhere else on Overview | Opens the ZeroLife web app in Safari (`zl=open`). |
| Setup / error card | Opens the ZeroLife menu in Scriptable. |

**Only this widget's links can change data.** Every done / undo link the widget draws carries
`k=`, a random key created on this iPhone at pairing. The key is stored in the Keychain and never
sent to the server. A `zl=done` or `zl=undo` link without the right key is refused before anything
is read or sent, with "This link didn't come from your ZeroLife widget." This covers links from
Messages, Notes, a QR code or a web page. Re-pairing creates a new key. After updating the script,
links that are still on screen were drawn without a key, so they are refused until the widget
redraws (or run **Refresh now** and wait for the next refresh).

**Offline taps** are saved locally, shown immediately and sent before the next sync. A tap older than
2 days is dropped (the server accepts only today and yesterday), and the widget says
"1 offline tap expired" so nothing is silently lost.

**Undo always names the tap it reverts.** The server is told the op id of the tap being undone:
this iPhone's most recent tap for that day, including one that was queued offline and sent later.
If this iPhone made no tap that day, it is the latest tap shown in the widget. So a late or offline
undo can never revert a newer change made on another device. Undoing a tap that is still waiting
offline simply removes it from the queue (plus a targeted undo, in case it had already reached the
server). If there is nothing left to undo, because the tap was already undone or never arrived,
you get a short "Nothing to undo" note and a fresh view. It is not an error.

## 5. Refresh (what to expect)

- Each widget asks iOS to refresh in about 60 minutes. It asks a little earlier around 6:30 PM, when
  evening cards un-dim, and just after midnight. **iOS decides the real timing.** It can be later,
  especially in Low Power Mode or when the phone is rarely used.
- After a tap, Scriptable's preview is updated immediately. The **home-screen** widget catches up on its
  next refresh. Scriptable has no way to force that sooner.
- One refresh makes one snapshot request. Both widgets share a cache, so if one fetched less than
  10 minutes ago the other reuses its data.
- The sync state is always visible:

  | Indicator | Meaning |
  |---|---|
  | Mint "Synced 9:12 AM" | Fresh data |
  | Gold "Cached · 3h ago" | Data is more than 3 hours old |
  | Grey "Offline" | The last fetch failed |
  | Gold "1 pending sync" | Offline taps are waiting to be sent |
  | Peach "Re-pair needed" | The token was revoked, expired or not recognised: every cached ZeroLife value on the phone is deleted and only this message shows. (If only the app key was rejected, the cached data stays visible but flagged.) |

  Where it appears:
  - **Medium and large Overview:** in the footer, always (including "Synced …").
  - **Medium Daily Discipline:** in the header, after the date. A short label (**4H AGO**, **OFFLINE**,
    **2 PENDING**, **RE-PAIR**) when the data isn't fresh, the full notice (e.g. "1 offline tap
    expired"), or a mint dot when it is fresh.
  - **Large Daily Discipline:** in the header, in place of "DAILY DISCIPLINE", whenever the data isn't
    fresh.
  - **Small widgets:** in the header as a coloured dot and a short label, such as **4H AGO**,
    **OFFLINE**, **2 PENDING** or **RE-PAIR**, in place of the streak or the date. Nothing extra is
    shown while the data is fresh.
- **ZeroWisdom quotes** (V2_CONTRACTS §B, §C). The widget reads `zerolife_widget_snapshot_v2`, which
  also returns the quote you're currently seeing in ZeroLife and the rotation settings.
  - **Follows the app.** The widget shows that same quote until its rotation time: `shown_at` + 45–120
    minutes, a fixed number per quote, derived from its id. So the widget and the app agree.
  - **Picks a new quote at rotation time**, on the first refresh after it:
    - 70%: from categories that fit the day's context. ZeroLife sends tags such as `missed_gym`,
      `short_sleep`, `all_done` or `long_streak`, and the pack's `tagMap` turns them into categories.
    - 20%: a Bhagavad Gita verse that fits, or any verse if none does.
    - 10%: any quote.
    - A channel with nothing in it gives its share to the others. Without a `tagMap` (an older pack),
      or with contextual quotes turned off, every pick is plain random.
  - **Avoids repeats.** The last 30 quotes and anything you hid are skipped.
  - **Reports back.** The next refresh tells ZeroLife what was shown (`p_shown_quote`, `p_shown_tags`),
    so the app continues from it.
  - **Shuffle** always picks a new quote right away (with no context tags).
  - **Fallback.** If the server doesn't have the v2 snapshot yet, the widget falls back to
    `zerolife_widget_snapshot` (v1). It then tries v2 again a day later.
- The quote pack is downloaded from `<APP_URL>/widget/quotes.json` and cached for 7 days. If it is
  unavailable, six built-in lines are used. Gita verses always carry **ॐ GITA**, the chapter and verse,
  and a **PARAPHRASE** tag.
- **Your own quotes** (ZeroLife quote settings) arrive with each sync, up to 200. They follow the
  app's rules:
  - they join the **General** and **Mixed** pools;
  - in **Custom** mode you get the categories you selected (plus Gita if selected) and your own quotes;
  - **Gita** and **Gym & Discipline** modes don't include them;
  - quotes you hid stay hidden.

  Your own quotes appear even before the quote pack has downloaded, labelled **PERSONAL**, or with
  their category if you gave them one.

## 6. Privacy

- **Token:** stored only in the iOS Keychain. It is sent only in the JSON body of HTTPS POST requests,
  never in a URL, deep link, log or alert.
- **Link key:** a separate random key (`zerolife.v1.linkKey`, Keychain). It appears only in the
  widget's own tap links, is compared in constant time and is never sent to the server or logged.
- **Clipboard:** after a successful pairing, the clipboard is cleared if it still holds that pairing
  string (it contains the project key and the one-time code).
- **Dead token:** when the server answers `revoked`, `invalid_token` or `expired`, these are deleted at
  once:
  - the cached snapshot (weight, spending, name and more);
  - queued taps and tap history;
  - your own quotes and the quote rotation files;
  - rendered rings.

  The widget shows only "Re-pair needed". This doesn't touch the Shortcuts pairing.
- **Shortcuts token:** kept in its own Keychain items:
  - `zerolife.v1.shortcutToken`;
  - `zerolife.v1.shortcutSupabaseUrl`, `zerolife.v1.shortcutAnonKey` and `zerolife.v1.shortcutAppUrl`.

  It is used only when the script runs from the Shortcuts app, and only in request bodies. It never
  appears in a shortcut, a URL or the output. Shortcuts writes (money, weight and so on) are never
  queued offline: you get "Offline — not saved".
- **Cache:** the latest snapshot, a small state file and the rendered images live in Scriptable's private
  **Library** folder (`zerolife/`). That folder is not visible in the Files app and is not synced
  to iCloud.
- **Server-side privacy:** metrics you hide in ZeroLife (Settings → Widgets → Widget privacy) are
  removed by the server before they reach the phone. The widget shows a lock and "Hidden" for weight
  and spending, and "Current book" for a hidden book title. Journal entries, attachments and body
  measurements are never sent to widget endpoints.
- **Expenses:** the widget shows spend and budget use. It never shows savings.
- **Unpair:** Scriptable → ZeroLife → **Unpair** first asks the server to revoke this device
  (`zerolife_widget_unpair`; only this iPhone, your other devices are untouched). It then removes the
  Keychain entries and every cached file, whatever the answer.
  - If ZeroLife can't be reached, or doesn't confirm, the alert says so. Finish in **ZeroLife →
    Settings → Widgets → Paired devices → Revoke**.
  - A token that was already revoked or unknown counts as unpaired.
  - Re-pairing also retires the previous token automatically.
  - Unpair leaves Shortcuts paired. **Unpair Shortcuts** does the same for the Shortcuts token (server
    revoke first, then the Keychain items) and leaves the widget paired.

## 7. Troubleshooting

| You see | Do this |
|---|---|
| **Connect ZeroLife** | The script isn't paired yet. Run it in Scriptable → Pair device. |
| **Re-pair needed** | The device was revoked or was inactive for 90 days. In ZeroLife → Settings → Widgets → Create pairing code, then Scriptable → ZeroLife → Re-pair device. |
| "This link didn't come from your ZeroLife widget." | The link wasn't drawn by this widget: it came from elsewhere, or was drawn before an update or a re-pair. Nothing was changed. Use the widget itself, or wait for it to redraw. |
| **Waiting for first sync** | Paired, but the server has never been reached. Check your connection, then Scriptable → ZeroLife → Refresh now. |
| **Offline / Cached · 3h ago** | iOS hasn't let the widget refresh, or the network failed. Run **Refresh now** from the menu to check. |
| **"YESTERDAY ·" in the header** | The phone was offline across midnight. Taps still apply to yesterday until the next sync. |
| Wrong widget shown | Check the Parameter: exactly `checklist` or `overview`. |
| Tapping does nothing / opens the wrong script | Edit Widget → Script must be `ZeroLife`. If you renamed the script, wait for a refresh. |
| "Pairing code not recognised" | Copy the full text that starts with `ZLPAIR1:` (Settings → Widgets → Create pairing code → Copy pairing string). Codes are single-use and expire after 10 minutes. |
| "Nothing to undo" | That tap was already undone (maybe on another device) or never reached ZeroLife. The preview shows the current state. |
| "Unpaired on this iPhone" | The server couldn't confirm. Revoke the device in ZeroLife → Settings → Widgets → Paired devices. |
| "Something went wrong" card | Run ZeroLife in Scriptable to see the message, then send it to Het. |
| Quote never changes | Each quote stays for 45–120 minutes (the same quote as in the app), and changes on the next widget refresh after that. iOS decides when that refresh happens. Tap the category row to shuffle now. |
| Quotes don't seem to match your day | The quote pack has no `tagMap` yet, or contextual quotes are off in ZeroLife. Picks are then plain random. |
| Shortcuts: "Not paired …" although the widget works | Shortcuts have their own token: Scriptable → ZeroLife → **Pair Shortcuts** (see [docs/SHORTCUTS.md](../docs/SHORTCUTS.md)). |
| "This is a widget code" / "This is a Shortcuts code" | You pasted the other kind of pairing string. Create the right kind in ZeroLife. |

## 8. Development

```bash
node widget/test/widget.test.mjs     # Node 22, no dependencies
```

The test loads `ZeroLife.js` in a fresh `vm` context with strict mocks of the Scriptable API. The mocks
only accept members documented at scriptable.app/docs, so an invented API fails the test. The test
covers:
- the pure logic:
  - card selection, streak, INR grouping, deep links, the op queue, undo targets and sync status;
  - weight progress per mode (§H: loss, gain, maintain, sent `progress`, Set goal) and expense maths;
  - ZeroWisdom: FNV-1a, the rotation time, keep vs pick, tagMap channels and their weights, exclusions, and the pool including your own quotes;
  - Shortcuts: parameter validation, exact rupee → paise conversion, output formats and error lines.
- full widget and Shortcuts runs against an in-memory server double that follows CONTRACTS §3 and
  V2_CONTRACTS §C/§D:
  - snapshot v2 with the v1 fallback, and quote reporting;
  - targeted undo, nothing_to_undo / conflict, offline taps and undos, another device tapping in between;
  - pairing, re-pairing and unpairing, with widget and Shortcuts tokens kept apart;
  - every Shortcuts action, retries with `op`, and offline / revoked / wrong-scope output with no UI.
- a rough layout-height check for every size, plus a UI check over every size and state:
  - no text below 9 pt (labels) or 10 pt (numbers);
  - equal-size values in the medium metric row that fit their column (by a rough text-width estimate);
  - the Undo and Shuffle tap-target sizes;
  - the activity colours, ring cache keys and ticks, and the champagne accent line;
  - the small-widget confirm dialog.

Source layout inside `ZeroLife.js`: §1 pure logic (no Scriptable globals) · §2 storage and network ·
§3 drawing (backgrounds and rings via `DrawContext`, cached as PNGs) · §4 widgets · §5 in-app actions and
menu · §6 entry point. Layout measurements for every family live in the `LAYOUT` table at the top.
