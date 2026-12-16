# Estimated running costs

**Expected cost: ₹0 per month** for one person, using free tiers. Pricing and quotas change, so **verify on each provider's pricing page** before relying on this. ZeroLife never requires a paid plan, and billing should never be upgraded without a deliberate decision.

| Service | Plan | What ZeroLife uses | Notes (verify current limits) |
|---|---|---|---|
| Supabase | Free | One small Postgres database (text rows), a private Storage bucket (attachments ≤ 5 MB each), Auth for one user, about 24 widget snapshots per device per day | Free projects **pause after inactivity**; restore from the Dashboard. No point-in-time recovery, so use app backups. <https://supabase.com/pricing> |
| Vercel / Netlify / Cloudflare Pages | Free / Hobby | Static hosting of about 3 MB of assets, HTTPS | Check each provider's terms for personal use. |
| Scriptable | Free app | Widget runtime | — |
| Open Library | Free public API | Optional book search and covers, on demand | Be gentle: requests happen only when you search. |

## Rough usage estimate (one user)
- **Database:** a few thousand rows per year, about 1–5 MB per year.
- **Storage:** depends on photos. 100 compressed photos is about 20–40 MB.
- **Egress:**
  - Widget snapshots are a few KB each. At about 24 per day per widget device, that is roughly 2–5 MB per month.
  - App sync is incremental.
- **Auth:** 1 monthly active user.

All of this is far below the free quotas at the time of writing.
