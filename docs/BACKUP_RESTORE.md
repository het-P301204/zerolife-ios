# Backup, restore, export and deletion

All of this lives in **Settings → Data**. Files are generated on your iPhone and nothing is uploaded anywhere.

## Full backup (JSON)
- **Download backup** saves `zerolife-backup-<timestamp>.json`. It contains every ZeroLife record on this device across all 29 tables, including soft-deleted tombstones, so a restore preserves deletions.
- The file **includes your private journal**. Store it somewhere you trust, such as iCloud Drive or an encrypted location.
- The owner id is stripped, so a backup can be restored into any ZeroLife account.
- Attachments (receipt or progress photos) are referenced by id, but their image bytes are not embedded. In synced mode they remain in your private storage bucket.

**How often:** weekly in on-device mode; monthly in synced mode as an extra safety net. Free Supabase projects have no point-in-time recovery.

## Restore
1. Tap **Restore from backup** and choose the file.
2. ZeroLife validates it first: it must say `app: "ZeroLife"` and `schema: 1`, every table must be known, and every row needs a valid id. Unknown tables or rows are counted and skipped, never applied. Files over 50 MB are refused.
3. Review the per-table counts, then tap **Restore**.

Restored records replace records with the same id and are stamped as the newest version, so they win on every device after sync. Nothing else is deleted.

## Exports
- **Module export:** pick a module and a format.
  - **Excel (.xlsx):** formatted with INR currency, dates, frozen headers and filters.
  - **CSV:** UTF-8 with BOM. Cells that begin with `= + - @` are prefixed with `'` to prevent formula injection.
  - **JSON.**
- **Reports:** this month, last month, this year, the last 7 days, or a custom range. Each report is one workbook covering every module. Insights also offers a report for the period on screen.
- **Money** is stored as integer paise and exported as rupees with two decimals.

## Deletion
- **Delete data on this device** (type `DELETE`): removes this device's local database and preferences. In synced mode your data downloads again when you sign in.
- **Delete all server data** (signed in; type `DELETE`): removes every ZeroLife record and private file in your account. Paired widgets stop working. Your login itself remains. Delete it in the Supabase Dashboard under Authentication → Users if you wish.
- Neither action touches any other application or project.

## Disaster recovery checklist
1. A new or replacement iPhone: install the app, sign in, and data syncs down. Pair the widget again.
2. Supabase project lost: create a new ZeroLife project ([INSTALL.md](INSTALL.md) steps 2–8), sign in, and **Restore from backup**. The restored rows sync up.
3. Local data corrupted: **Delete data on this device**, then sign in again or restore a backup.
