# Installing ZeroLife

ZeroLife runs in two modes:

- **On-device mode (no backend).** Build and deploy the web app only. Everything is stored privately in Safari on your iPhone. Widgets and multi-device sync are not available. Back up regularly from Settings → Data.
- **Synced mode (recommended).** Adds your own independent ZeroLife Supabase project for sync, cloud backup and the two widgets.

> **Isolation rule.** ZeroLife always gets its **own, new** Supabase project. Never reuse, modify or point it at any other project. Never use or copy another project's keys.

---

## Requirements

- A computer with Node.js 20 or later and npm.
- An iPhone running iOS 17 or later (iPhone 15 is the design target) with Safari.
- A Supabase account (free tier) for synced mode.
- A static host with HTTPS, such as Vercel, Netlify or Cloudflare Pages. All have free tiers; see [COSTS.md](COSTS.md).
- The free **Scriptable** app from the App Store, for the widgets.

---

## The 12 steps

### 1. Get the code and install dependencies
```bash
npm install
npm run check      # typecheck, lint, unit tests and SQL tests; everything should pass
```

### 2. Create the ZeroLife Supabase project (once)
1. Sign in at <https://supabase.com/dashboard> and choose your organization.
2. Click **New project** and name it **ZeroLife**. Pick a strong database password (store it in your password manager) and the region closest to you (for India: Mumbai, `ap-south-1`).
3. Choose the **Free** plan. ZeroLife never needs a paid plan, so do not upgrade billing.
4. Wait until the project is ready.

Create it only once. If a ZeroLife project already exists, reuse it instead of creating a duplicate.

### 3. Verify you are in the right project
Before running any SQL, check both of these:
- The project name in the Dashboard header says **ZeroLife**.
- The ref in the address bar (`/project/<ref>`) is the one you just created.

### 4. Apply the migrations (in order)
Open SQL Editor → New query. Paste each file, run it, and confirm it succeeds:
1. `supabase/migrations/20261215000100_zerolife_core.sql`
2. `supabase/migrations/20261215000200_zerolife_widgets.sql`
3. `supabase/migrations/20261215000300_zerolife_storage.sql`
4. `supabase/migrations/20261215000400_zerolife_hardening.sql`
5. `supabase/migrations/20261216000500_zerolife_v2.sql` (v2: snapshot v2, Shortcuts, refunds, recurring anchor day)

All five are non-destructive and safe to re-run. Apply them in this order. Later files redefine functions from earlier ones, so re-running an older file on its own would bring back older function versions. If you ever re-run one, re-run every later file after it, in order. If you use the CLI instead, see [DATABASE.md §5](DATABASE.md).

Then run the post-apply checks in [DATABASE.md §5 "After applying"](DATABASE.md). The expected results:
- 33 tables
- RLS policies present
- `anon` has no table access
- the private bucket is not public

### 5. Create your account, then close sign-ups
1. Authentication → Providers → Email: keep it enabled. Turning on "Confirm email" is recommended.
2. Deploy the app (steps 6–8), open it, and create your account in **Settings → Account & sync**.
3. **Then turn off public sign-ups:** Authentication → Settings → disable "Allow new users to sign up". The anon key is public by design, so this stops strangers from creating accounts on your project. Row Level Security already isolates any data they could store.

### 6. Configure the app build
Copy `.env.example` to `.env.local` (this file is git-ignored) and fill in:
```
VITE_SUPABASE_URL=https://<your-zerolife-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<the anon / publishable key from Project Settings → API>
VITE_APP_URL=https://<your deployed domain>
```
**Never** put the `service_role` key here or anywhere in the app or widget.

### 7. Build
```bash
npm run build        # outputs dist/
npm run preview      # optional local check at http://localhost:4173
```

### 8. Deploy (HTTPS static hosting)
- **Vercel:** import the repository. `vercel.json` already sets the build command, the output folder (`dist`) and the security headers. Add the three `VITE_…` variables under Project → Settings → Environment Variables, then deploy.
- **Netlify / Cloudflare Pages:** build command `npm run build`, publish directory `dist`. `public/_headers` supplies the security headers. Add the same environment variables.

Then set **Authentication → URL Configuration → Site URL** in Supabase to your deployed URL.

### 9. Add ZeroLife to the iPhone Home Screen
1. Open your deployed URL in **Safari** on the iPhone.
2. Tap Share → **Add to Home Screen** → Add.
3. Open ZeroLife from the Home Screen icon. Installed web apps get more durable storage and full-screen display. Complete onboarding and sign in.

### 10. Install the widget script in Scriptable
1. Install **Scriptable** from the App Store.
2. In ZeroLife, open **Settings → Widgets & Shortcuts → Copy script**. (Fallback: open `https://<your domain>/widget/ZeroLife.js` in Safari, tap and hold the text → Select All → Copy.)
3. In Scriptable, tap **+**, paste the script, and name it exactly **ZeroLife**.

### 11. Pair the widget (one-time code)
1. In ZeroLife, go to **Settings → Widgets → Create pairing code**, then **Copy pairing string**. The code is single-use and expires after 10 minutes.
2. In Scriptable, run **ZeroLife** and choose **Pair device**. A copied `ZLPAIR1:…` string is detected automatically; otherwise paste it.
3. The script exchanges the code for its own revocable device token and stores it in the iOS Keychain. Your password and the service-role key are never involved.

### 12. Add the two widgets
1. Long-press the Home Screen → **+** → Scriptable → choose **Medium** → Add Widget.
2. Long-press the new widget → Edit Widget. Set **Script = ZeroLife** and **Parameter = `checklist`**, and leave **When Interacting** at its default (the widget sets its own tap links). This is the Daily Discipline widget.
3. Add a second medium Scriptable widget the same way with **Parameter = `overview`**.
4. Small and large sizes also work. See [widget/README.md](../widget/README.md) for what each tap does.

---

## Optional: reminders
In **Settings → Reminders**, choose your times and tap **Add … to Calendar**. Open the downloaded `.ics` file and tap **Add All**. iOS Calendar then delivers the alerts; see [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) for why ZeroLife uses Calendar.

## Updating
Deploy a new build. The app shows an "Update available" toast and reloads when you accept. For the widget, paste the new `widget/ZeroLife.js` over the old script; you do not need to pair again.

## Uninstalling
1. In the app: Settings → Data → **Delete all server data**, then **Delete data on this device**.
2. Remove the Home Screen icon and the widgets.
3. Optionally, delete the ZeroLife Supabase project in the Dashboard. That deletes only ZeroLife.
