<p align="center">
  <img src="docs/media/banner.svg" alt="ZeroLife: become 1% better every day" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-C5A4FF?style=flat-square"></a>
  <img alt="iPhone PWA" src="https://img.shields.io/badge/iPhone-PWA-F3A6DC?style=flat-square&logo=apple&logoColor=white">
  <img alt="Offline first" src="https://img.shields.io/badge/offline-first-7FD1B9?style=flat-square">
  <img alt="Free to host" src="https://img.shields.io/badge/hosting-%E2%82%B90-FFD6A5?style=flat-square">
  <img alt="React 19 and TypeScript" src="https://img.shields.io/badge/React%2019-TypeScript-83C8FF?style=flat-square&logo=react&logoColor=white">
</p>

<p align="center">
  <b>A private, beautiful self-improvement app for your iPhone.</b><br>
  Daily routine, fitness, weight, money, reading and wisdom in one Home Screen app, plus widgets and Shortcuts.<br>
  Your data stays on your phone and in <i>your own</i> free database. No ads, no tracking, no AI service reading your life.
</p>

---

## See it in motion

<table>
  <tr>
    <td align="center"><img src="docs/media/onboarding.gif" width="230" alt="First run: enter a name and start"><br><sub><b>30-second setup</b></sub></td>
    <td align="center"><img src="docs/media/routine.gif" width="230" alt="Completing routine activities fills the ring"><br><sub><b>Tap to complete, watch the ring fill</b></sub></td>
    <td align="center"><img src="docs/media/home.gif" width="230" alt="Scrolling the bento-style Home screen"><br><sub><b>Your whole day at a glance</b></sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/media/insights.gif" width="230" alt="Insights with rings, streaks and Life Score"><br><sub><b>Honest insights and a Life Score</b></sub></td>
    <td align="center"><img src="docs/media/quickadd.gif" width="230" alt="Quick add sheet and wisdom quotes"><br><sub><b>Quick add and daily wisdom</b></sub></td>
    <td align="center"><img src="docs/media/expenses.png" width="230" alt="Expense dashboard"><br><sub><b>Spending, with refunds netted</b></sub></td>
  </tr>
</table>

<sub>Recorded from a real build with fictional sample data ("Alex"). Not anyone's real records.</sub>

<details>
<summary><b>More screens</b></summary>
<br>
<p align="center">
  <img src="docs/media/home.png" width="190" alt="Home">
  <img src="docs/media/routine.png" width="190" alt="Routine">
  <img src="docs/media/insights.png" width="190" alt="Insights">
  <img src="docs/media/weight.png" width="190" alt="Weight">
</p>
<p align="center">
  <img src="docs/media/reading.png" width="190" alt="Reading">
  <img src="docs/media/wisdom.png" width="190" alt="Wisdom">
  <img src="docs/media/gita.png" width="190" alt="Bhagavad Gita">
  <img src="docs/media/more.png" width="190" alt="More">
</p>
</details>

---

## Why ZeroLife

- **Feels native.** Glass navigation, luminous progress rings, haptics and smooth motion, tuned for iPhone 15 (393 × 852) and installed from Safari to your Home Screen.
- **Private by design.** Works fully offline. Sync is optional and goes only to a Supabase project **you** own, protected by row-level security. Journal entries never appear in widgets.
- **Honest progress.** Streaks, insights and the Life Score count only days you actually recorded. Rest and vacation days never count as failures.
- **Light on battery.** Three performance modes (Saver, Balanced, Enhanced). No endless animations, no WebGL, and everything pauses in the background.
- **Free to run.** Supabase free tier plus a free static host. About 2.8 MB of data a year.

## What's inside

| | |
|---|---|
| 🗓️ **Daily routine** | Eight editable activities in morning and evening blocks, around optional office hours. Skip, rest and vacation days, history and heatmaps. |
| 💪 **Fitness & weight** | Gym attendance linked to your routine, workouts and PRs, weight goal (lose, gain or maintain) with 7- and 30-day trends. |
| 💸 **Expenses** | Categories, budget, recurring bills, refunds netted from every total, receipts, Excel export. No bank logins, ever. Currently INR. |
| 📚 **Reading** | Bookshelf, page logging, reading timer, yearly challenge and finish estimates. Optional Open Library search. |
| 🛡️ **Growth** | Cybersecurity learning and self-growth with your own topics and weekly targets. |
| 🌙 **Life** | Habits, goals, tasks, sleep, water, focus timer, a private journal and a unified calendar. |
| 🕉️ **Wisdom** | 2,717 original quotes and the complete Bhagavad Gita (701 verses: Sanskrit, transliteration, English). |
| ✨ **Intelligence** | Context-aware quotes, Life Score (0–100), a Daily Brief, offline search and smart reminder rules. All computed on your phone. |
| 📱 **Widgets & Shortcuts** | Two Home Screen widgets via the free Scriptable app, and Siri Shortcuts to log anything in a tap. |
| 💾 **Your data** | Full JSON backup and restore, XLSX, CSV and JSON exports, delete everything any time. |

---

## Get it on your iPhone

ZeroLife is **self-hosted**: you run your own copy, so your data is yours alone. It takes about 20 minutes and costs nothing.

**You need:** a computer with Node.js 20+, a free [Supabase](https://supabase.com) account, a free [Cloudflare](https://dash.cloudflare.com/sign-up) account (or Vercel or Netlify), and an iPhone with Safari.

### 1. Get the code
```bash
git clone https://github.com/het-P301204/zerolife-ios.git
cd zerolife-ios
npm install
npm run check          # everything should pass
```

### 2. Create your own database
```bash
npx supabase login                                   # opens your browser
npx supabase projects create ZeroLife --region ap-south-1   # pick the region nearest you; you type the password
npx supabase link --project-ref <your-project-ref>
npx supabase db push --remote                        # applies the 5 migrations in supabase/migrations
```
Prefer clicking? Create the project in the Supabase dashboard and follow [docs/INSTALL.md](docs/INSTALL.md).

### 3. Configure the build
Copy `.env.example` to `.env.local` and fill in your project's **URL** and **anon key** (Dashboard → Project Settings → API). Never use the `service_role` key anywhere.

### 4. Deploy (Cloudflare Pages)
```bash
npx wrangler login
npx wrangler pages project create zerolife --production-branch main --force   # --force keeps it on classic Pages
# put the address it prints (https://<name>.pages.dev) into VITE_APP_URL in .env.local
npm run build
npx wrangler pages deploy dist --project-name zerolife
```
The build writes `dist/_headers`, so Cloudflare serves the same strict security headers as `vercel.json` does on Vercel.

### 5. Finish in Supabase
- **Authentication → URL Configuration:** set the Site URL to your `pages.dev` address so email confirmation links open your app.
- Open your app, create your account in **Settings → Account & sync**, then turn off **Allow new users to sign up** (Authentication → Settings) so nobody else can use your project.

### 6. Install on your iPhone
Open your address in **Safari** → Share → **Add to Home Screen**. For widgets, follow the quick guide [docs/ADD_WIDGETS.md](docs/ADD_WIDGETS.md) (tap an activity on the widget and it's marked done). For Siri and Shortcuts, see [docs/SHORTCUTS.md](docs/SHORTCUTS.md).

> **Just want to try it?** `npm run dev` runs it locally in on-device mode with no database at all.

---

## Security and privacy

- Row-level security on every table; the anon key alone can read nothing.
- No service-role key in the app, the widget or Shortcuts. Widget and Shortcuts tokens are revocable, scoped and kept in the iOS Keychain, and never put in URLs.
- Strict Content-Security-Policy, HSTS and no framing. Images are re-encoded on the device to strip location data.
- Non-destructive migrations only. Two independent security reviews, findings fixed ([docs/SECURITY.md](docs/SECURITY.md)).

## Built with

React 19 · TypeScript · Vite · vite-plugin-pwa · Motion · lucide-react · IndexedDB (idb) · Supabase (Postgres + RLS) · Scriptable · Vitest · PGlite

```bash
npm run dev       # local dev server (on-device mode without .env.local)
npm run check     # typecheck + lint + 172 unit tests + 52 SQL/RLS tests
npm run build     # content → headers → typecheck → production bundle
node widget/test/widget.test.mjs   # 65 widget tests (Scriptable mocked)
```

## Documentation

| | |
|---|---|
| [INSTALL](docs/INSTALL.md) · [TROUBLESHOOTING](docs/TROUBLESHOOTING.md) | Full setup and fixes |
| [SECURITY](docs/SECURITY.md) · [DATABASE](docs/DATABASE.md) | Security model, schema, RLS, reviews |
| [ARCHITECTURE](docs/ARCHITECTURE.md) · [DESIGN_SYSTEM](docs/DESIGN_SYSTEM.md) | How it fits together, design tokens and motion rules |
| [INTELLIGENCE](docs/INTELLIGENCE.md) · [SHORTCUTS](docs/SHORTCUTS.md) | Life Score, quotes, reminders, Shortcuts actions |
| [BACKUP_RESTORE](docs/BACKUP_RESTORE.md) · [STORAGE](docs/STORAGE.md) · [COSTS](docs/COSTS.md) | Your data, growth over 10 years, running costs |
| [KNOWN_LIMITATIONS](docs/KNOWN_LIMITATIONS.md) · [DEVICE_TEST_CHECKLIST](docs/DEVICE_TEST_CHECKLIST.md) | What iOS can't do, and the on-device test list |

## Honest status

Built and fully tested on a computer (unit, SQL/RLS and widget tests, desktop browser at iPhone size). The widgets and Shortcuts have not yet been verified on a physical iPhone. See [KNOWN_LIMITATIONS](docs/KNOWN_LIMITATIONS.md). Issues and pull requests are welcome.

## Licence

[MIT](LICENSE) for the code. The Bhagavad Gita texts and other bundled works keep their own terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<p align="center"><sub>Made with ❤️ by Het</sub></p>
