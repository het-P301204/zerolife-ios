# ZeroLife with iOS Shortcuts

ZeroLife's Scriptable script (`ZeroLife.js`, the one behind the widgets) also works as a Shortcuts action. A shortcut can log an expense, weight, reading, gym, learning or water entry, or complete a routine activity. It can also get a short overview or today's due reminders. It uses Scriptable's **Run Script** action with a dictionary.

- **One token, kept out of shortcuts.** Shortcuts use their own token, stored in the iOS Keychain (`zerolife.v1.shortcutToken`). A shortcut never contains a token, key or URL with a token. If you share a shortcut, nothing secret goes with it.
- **No screens.** In Shortcuts mode the script shows no alerts or widgets. It returns one short line, or a dictionary for overview and reminders.
- **Nothing is saved silently.** If ZeroLife can't be reached, you get `Offline — not saved` and nothing is queued.

---

## 1. One-time setup

1. Install Scriptable and the ZeroLife script (see [widget/README.md](../widget/README.md) §1).
2. In ZeroLife, open Settings → Widgets and create a pairing code of the **Shortcuts** kind, then copy the pairing string. A Shortcuts pairing string contains `"t":"shortcuts"`; a widget string doesn't.
3. In Scriptable, run **ZeroLife → Pair Shortcuts**. You'll see **Shortcuts paired ✦**.

Widget pairing and Shortcuts pairing are separate:
- Pairing or unpairing one never touches the other.
- **Pair Shortcuts** refuses a widget code, and **Pair device** refuses a Shortcuts code.
- On the server, each token can call only its own functions.

## 2. The Run Script action

Every recipe below uses the same two actions.

1. **Dictionary.** Add the keys for your action (see §3). Set amounts, minutes and so on to the **Number** type. Text such as `250` also works.
2. **Run Script** (from the Scriptable app). Configure it like this:

| Field | Value |
|---|---|
| Script | `ZeroLife` (the script's name in Scriptable) |
| Parameter | the **Dictionary** from step 1 (tap the field and pick the magic variable) |
| Run In App | **Off** |
| Other inputs (texts, images, URLs, files) | leave empty |

The result of **Run Script** is what ZeroLife returned. Pass it to **Show Result**, **Show Notification** or **Speak Text**.

You can also set Parameter to plain text: either a bare action name such as `overview`, or dictionary JSON such as `{"action":"expense","amount":250}`.

## 3. Actions

Optional keys for every logging action:
- `date`: `"today"` (the default), `"yesterday"` or `YYYY-MM-DD`. ZeroLife accepts only today and yesterday.
- `op`: your own id for safe retries, 1–120 letters, digits or `_ . : -`. The same `op` is applied only once.

| `action` | Keys | Example dictionary |
|---|---|---|
| `expense` | `amount` in rupees (up to 2 decimals). Optional: `category` (an id such as `cat_food`), `payment_method` (`upi`, `cash`, `debit`, `credit`, `bank`, `other`), `merchant` (up to 80 characters) | `{"action":"expense","amount":250,"category":"cat_food","payment_method":"upi"}` |
| `weight` | `kg`, up to 2 decimals | `{"action":"weight","kg":79.4}` |
| `reading` | either `pages` (pages read now) or `page` (the page you're on, for your current book) | `{"action":"reading","pages":15}` |
| `gym` | none. Completes today's gym routine entry | `{"action":"gym"}` |
| `cyber` / `growth` | `minutes` (1–1440). Optional: `topic` | `{"action":"cyber","minutes":45,"topic":"ISO 27001"}` |
| `water` | `ml` | `{"action":"water","ml":500}` |
| `routine` | `activity_id`. In the default routine: `sleep8`, `walk`, `read`, `growth`, `cyber`, `gym`, `explore`, `bedtime` | `{"action":"routine","activity_id":"walk"}` |
| `overview` | optional `format`: `"json"` (the default, a dictionary) or `"text"` (one line) | `{"action":"overview","format":"text"}` |
| `reminders` | optional `format`: `"text"` (the default; one line per due reminder, **no output** when nothing is due) or `"json"` (`{count, due:[{key, title, body}]}`) | `{"action":"reminders"}` |

**Amounts.** Rupees are converted to paise exactly:
- `99.5` → ₹99.50 and `19.99` → ₹19.99.
- More than 2 decimals is refused, as are `0`, negative amounts and amounts above ₹1 crore.
- Commas are refused too (`1,250`), so `250,50` can't be misread. Write `1250` or `1250.50`.

**Expense categories.** The built-in ids are:
- `cat_food`, `cat_groceries`, `cat_fuel`, `cat_transport`, `cat_shopping`
- `cat_gym`, `cat_education`, `cat_books`, `cat_entertainment`
- `cat_subscriptions`, `cat_bills`, `cat_health`, `cat_travel`, `cat_other`

Categories you added yourself have their own ids.

## 4. Results and messages

A logging action returns ZeroLife's one-sentence confirmation. Every failure is a single line, and no message contains your values or the token:

| Output | Meaning |
|---|---|
| `Not paired — in Scriptable run ZeroLife → Pair Shortcuts.` | No Shortcuts token on this iPhone (a paired widget doesn't count) |
| `Offline — not saved` | ZeroLife couldn't be reached. Nothing was saved or queued: run it again when you're online |
| `Offline — ZeroLife could not be reached.` | The same, for `overview` and `reminders` |
| `Invalid input — …` | The dictionary is missing a key or has a bad value. The message names the key. Nothing was sent |
| `Shortcuts access was revoked — pair again …` | Revoked in the app, or by **Unpair Shortcuts**. Also `… expired after 90 days unused` and `… token not recognised` |
| `This is not a Shortcuts token — pair again …` | The stored token belongs to a widget. Pair again with a Shortcuts code |
| `Not scheduled for that day — nothing saved.` | That routine activity isn't scheduled for that date |
| `Too many requests — try again in a few minutes.` | Rate limit |
| `Not saved — ZeroLife could not save this right now. Try again.` | A server error |

A request can time out after ZeroLife has already saved it, though this is rare. If you see `Offline — not saved` on a weak connection, check the app before logging again. A shortcut that passes its own `op` can simply be run again.

## 5. Siri, Home Screen and Back Tap

- **Siri.** The shortcut's name is the phrase. A shortcut named "Log water" runs when you say "Hey Siri, log water". To give a value by voice, put **Ask for Input** (type Number) before the Dictionary and use its answer as the value.
- **Home Screen icon.** In the shortcut, tap the share button (or the name menu) → **Add to Home Screen**, then pick a name and icon.
- **Back Tap.** Settings → Accessibility → Touch → Back Tap can run any shortcut on a double or triple tap.

## 6. Open a part of ZeroLife (no token)

Use the **Open URLs** action with your ZeroLife address (`<APP_URL>`):

- `<APP_URL>/#/m/<module>` opens a module. Modules:
  - `weight`, `expenses`, `reading`, `gym`, `cyber`, `growth`, `habits`, `goals`, `tasks`
  - `sleep`, `water`, `focus`, `journal`, `calendar`, `wisdom`, `gita`, `achievements`
- `<APP_URL>/#/add/<kind>` opens the quick-add sheet. Kinds: `weight`, `expense`, `reading`, `workout`, `cyber`, `growth`, `water`, `journal`.

These links carry no token and no data; ZeroLife opens and signs in as usual. If you installed ZeroLife on the Home Screen as a web app, iOS may open these links in Safari rather than in the installed app. Check this on your iPhone.

## 7. Daily reminders (a recipe)

1. Shortcuts → **Automation** → **New Automation** (a personal automation) → **Time of Day**. Pick a time, for example 7:30 PM, and repeat **Daily**.
2. Add **Run Script**: Script `ZeroLife`, Parameter a Dictionary with `action` = `reminders`, Run In App **Off**.
3. Add **If**. Input: the **Shortcut Result** from Run Script. Condition: **has any value**.
4. Inside the If, add **Show Notification** with the Shortcut Result as its text.
5. **End If.**

How it behaves:
- **What is due.** ZeroLife works out what's due from your reminder settings: enabled reminders whose time has passed, for activities that are scheduled and not yet done, outside quiet hours and office hours (bedtime excepted), each at most once a day and no more than your daily maximum.
- **Several times a day.** You can add automations at several times; ZeroLife doesn't repeat a reminder that was already delivered.
- **Nothing due.** The script returns nothing, so the If is false and no notification appears.
- **Offline.** The output is `Offline — ZeroLife could not be reached.`, which appears as a notification so you know it didn't check.

**Check this on your iPhone.** Whether an automation runs without asking depends on your iOS version and the automation type. Some versions offer a "Run Immediately" option for time-of-day automations; others ask for confirmation or show a notification first. Scriptable may also need to be allowed to run from automations. ZeroLife can't guarantee that a reminder automation runs with no interaction.

## 8. Privacy and safety

- **Token.** The token lives only in the Keychain. It is sent only in the JSON body of HTTPS requests, never in a URL, a shortcut, the output or a log.
- **Reminders and overview.** Reminder text contains no numbers or private values. The overview follows your widget privacy settings: hidden metrics stay hidden.
- **Who can run it.** Anyone who can run shortcuts on your unlocked iPhone can run these actions, as with any shortcut. Only run shortcuts you trust: one shared with you could call ZeroLife too.
- **Unpair.** Scriptable → ZeroLife → **Unpair Shortcuts** revokes the token in ZeroLife and removes it from the iPhone. Your widgets stay paired. You can also revoke the Shortcuts device in ZeroLife → Settings → Widgets → Paired devices. If ZeroLife can't be reached, Unpair Shortcuts still removes the token from the iPhone and tells you to revoke it there.

## 9. Troubleshooting

| You see | Do this |
|---|---|
| No output at all | Check that Parameter is set to the Dictionary. Without a parameter the script does nothing in Shortcuts. For `reminders`, no output means nothing is due |
| `Not paired …` although the widget works | Shortcuts need their own pairing: Scriptable → ZeroLife → Pair Shortcuts |
| "This is a widget code" when pairing | Create a **Shortcuts** pairing code in ZeroLife; widget codes can't be used for Shortcuts |
| `Invalid input — "amount" …` | Use a number such as `250` or `99.5`, without commas or more than 2 decimals |
| The automation asks before running | Depends on iOS (see §7). Check the automation's options on your iPhone |
