# Rollback

## Web app
- **Vercel:** Deployments → choose the previous deployment → **Promote to Production**. It takes effect immediately.
- **Netlify / Cloudflare Pages:** Deploys → the previous deploy → **Publish deploy** or **Rollback**.

Installed apps see the "Update available" toast and switch on reload. Local data is untouched: the IndexedDB schema is versioned and only ever adds stores.

## Widget
Keep the previous `ZeroLife.js` (it is in git history). Paste it over the script in Scriptable. Pairing and the Keychain token are kept.

## Database
Migrations are **forward-only and non-destructive**: no `drop` of user data, no `truncate`, no RLS disabling. Never edit an applied migration; fix problems with a new, later-dated migration.

**Incident switches** (from [DATABASE.md §6](DATABASE.md)). Run them in the ZeroLife project only.

- **Disable the widget API immediately.** Data is untouched and the PWA is unaffected.
  ```sql
  revoke execute on function public.zerolife_pair_device(text, text),
                             public.zerolife_widget_snapshot(text, text),
                             public.zerolife_widget_set_status(text, text, date, text, text),
                             public.zerolife_widget_undo(text, text, date, text),
                             public.zerolife_widget_unpair(text)
    from anon, authenticated;
  ```
- **Revoke every paired device:**
  ```sql
  update public.zerolife_widget_devices set revoked_at = now() where revoked_at is null;
  ```
- **Stop new pairings only:** `revoke execute on function public.zerolife_create_pairing_code(text) from authenticated;`
- **Suspected key leak.** The anon key is public by design and protected by RLS, so this is about everything else:
  - Rotate the JWT secret and API keys in Project Settings → API, then rebuild the app with the new anon key.
  - Revoke all devices with the SQL above, then pair again.
- **Restore re-enabled state:** re-run the relevant migration file. It is idempotent and restores functions, grants and policies.

## Data rollback
Free Supabase projects have no point-in-time recovery. Use an app backup instead: Settings → Data → **Restore from backup**. See [BACKUP_RESTORE.md](BACKUP_RESTORE.md).
