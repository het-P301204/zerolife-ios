/**
 * Supabase connection (lazy-loaded) and synchronisation.
 *
 * The ZeroLife backend is an independent Supabase project. The browser only ever
 * holds the public anon key; Row Level Security restricts every row to its owner.
 * Sync is event-driven — app start, local writes (debounced), coming back online,
 * returning to the foreground — never a polling loop.
 */
import type { SupabaseClient, Session } from '@supabase/supabase-js';
import { store, SEED_STAMP } from './store';
import { TABLES, type TableName } from './tables';
import type { OutboxItem, BlobItem } from './db';
import { deleteZL } from './db';
import { COLUMNS } from './columns';
import { tsMs } from '../lib/util';

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY_ = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
export const APP_URL = (import.meta.env.VITE_APP_URL as string | undefined) || (typeof location !== 'undefined' ? location.origin : '');

export const backendConfigured = Boolean(URL_ && KEY_ && /^https:\/\//.test(URL_));

/** localStorage key of the Supabase session (access + refresh token). */
const AUTH_KEY = 'zerolife-auth';
/** Service-worker cache of public book covers (see vite.config.ts) — cleared on sign-out. */
const COVERS_CACHE = 'zl-public-covers';

let clientPromise: Promise<SupabaseClient> | null = null;
export function getClient(): Promise<SupabaseClient> {
  if (!backendConfigured) return Promise.reject(new Error('Backend not configured'));
  if (!clientPromise) {
    clientPromise = import('@supabase/supabase-js').then(({ createClient }) =>
      createClient(URL_!, KEY_!, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: AUTH_KEY },
        global: { headers: { 'x-client-info': 'zerolife-pwa' } },
      }),
    );
  }
  return clientPromise;
}

export function supabaseInfo() {
  return { url: URL_ ?? '', anonKey: KEY_ ?? '' };
}

/* ─── session ─── */
let session: Session | null = null;
/** The account whose local partition is open. Can be set while `session` is null: offline with an expired token. */
let partitionUser: string | null = null;
let manualSignOut = false;
export const getSession = () => session;

/**
 * The account a stored session belongs to, read without a network call. When the app opens offline
 * after the access token expired, `getSession()` returns null but the refresh token is still stored and
 * will be refreshed once online. The app must keep using that account's partition meanwhile — falling
 * back to the shared pre-sign-in partition would show onboarding and later overwrite the account's settings.
 */
function storedAccount(): { id: string; email: string | null } | null {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    if (!raw) return null;
    const u = (JSON.parse(raw) as { user?: { id?: unknown; email?: unknown } })?.user;
    if (typeof u?.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(u.id)) return null;
    return { id: u.id, email: typeof u.email === 'string' ? u.email : null };
  } catch {
    return null;
  }
}

/** Email of the signed-in account, also while offline with an expired session. */
export function accountEmail(): string | null {
  return session?.user.email ?? storedAccount()?.email ?? null;
}

/**
 * Start auth and return the account whose data should be shown (or null for on-device mode).
 * `onChange(next, prevUserId)` runs when the account changes: sign-in, sign-out, or the server ending the session.
 */
export async function initAuth(onChange: (s: Session | null, prevUserId: string | null) => void): Promise<string | null> {
  if (!backendConfigured) return null;
  const sb = await getClient();
  try {
    const { data } = await sb.auth.getSession();
    session = data.session;
  } catch {
    session = null;
  }
  partitionUser = session?.user.id ?? storedAccount()?.id ?? null;
  sb.auth.onAuthStateChange((_e, next) => {
    const hadSession = Boolean(session);
    session = next;
    const id = next?.user.id ?? null;
    if (manualSignOut) return; // signOutAndClear handles the partition itself
    if (id !== partitionUser) {
      const prev = partitionUser;
      partitionUser = id;
      // Deferred: never call back into supabase-js from inside its auth callback.
      setTimeout(() => onChange(next, prev), 0);
    } else if (next && !hadSession) {
      // An expired session was refreshed after coming back online: sync what was saved meanwhile.
      setTimeout(() => void syncNow(), 0);
    }
  });
  return partitionUser;
}

export async function signIn(email: string, password: string) {
  const sb = await getClient();
  const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw new Error(error.message);
}

export async function signUp(email: string, password: string) {
  const sb = await getClient();
  const { data, error } = await sb.auth.signUp({ email: email.trim(), password });
  if (error) throw new Error(error.message);
  return { needsConfirmation: !data.session };
}

/**
 * Sign this device out. `scope: 'local'` removes the stored session before any network request, so
 * signing out never depends on connectivity (the request only revokes the refresh token server-side).
 */
export async function signOut() {
  manualSignOut = true;
  try {
    const sb = await getClient();
    const { error } = await sb.auth.signOut({ scope: 'local' });
    if (error) console.warn('[zerolife] server-side sign-out failed; this device is signed out regardless');
  } catch {
    /* network or client failure: the local session is removed below either way */
  }
  // Belt and braces: the device must never keep a refresh token after sign-out.
  for (const k of Object.keys(localStorage)) if (k === AUTH_KEY || k.startsWith(`${AUTH_KEY}-`)) localStorage.removeItem(k);
  session = null;
  partitionUser = null;
}

/** Remove per-account data that lives outside IndexedDB: small UI keys and the covers cache. */
export async function clearDeviceExtras() {
  for (const k of Object.keys(localStorage)) if (k.startsWith('zerolife.')) localStorage.removeItem(k);
  try {
    await globalThis.caches?.delete(COVERS_CACHE);
  } catch {
    /* Cache Storage unavailable */
  }
}

/* ─── account partitioning ─── */
/**
 * Switch the local database to the given account. Local (pre-sign-in) data is adopted into the
 * account the first time, so nothing typed before signing in is lost — but the account's own
 * settings always win over pre-sign-in settings (privacy flags, quotes, budget, time zone).
 *
 * `dropPrevious`: the server ended the previous account's session (not a user sign-out). Its
 * partition is deleted when everything in it has synced; unsynced changes are kept for the next sign-in.
 */
export async function openPartitionFor(userId: string | null, opts: { dropPrevious?: boolean } = {}) {
  if (!userId) {
    const prev = store.partition;
    if (prev === 'local' && store.ready) return;
    const drop = Boolean(opts.dropPrevious) && prev.startsWith('u-') && store.status.pending === 0;
    await store.flushWrites();
    await store.open('local');
    if (drop) await deleteZL(prev);
    return;
  }
  const target = `u-${userId}`;
  if (store.partition === target && store.ready) return;
  let adopt: Map<TableName, Record<string, unknown>[]> | null = null;
  let blobs: BlobItem[] = [];
  if (store.partition === 'local' && store.ready && !store.isEmpty()) {
    adopt = new Map();
    for (const t of TABLES) adopt.set(t, store.allRaw(t) as Record<string, unknown>[]);
    await store.flushWrites();
    blobs = ((await store.db?.getAll('blobs')) ?? []) as BlobItem[];
  }
  await store.flushWrites();
  await store.open(target);
  if (adopt) {
    // Learn what the account already holds before merging, so pre-sign-in rows never shadow it.
    if (session?.user.id === userId && navigator.onLine) {
      try {
        await pull();
      } catch {
        /* offline or server error: settings are still adopted with a seed stamp below, so any server copy wins */
      }
    }
    for (const [t, rows] of adopt) {
      for (const r of rows) {
        const existing = store.getRaw(t, r.id as string);
        // A pre-sign-in default routine must never shadow the account's own routine versions.
        if (t === 'routine_versions' && r.client_updated_at === SEED_STAMP && store.all('routine_versions').length) continue;
        if (t === 'settings') {
          // Never replace the account's settings document; without one, adopt ours as a seed any real copy beats.
          if (!existing) store.put(t, { ...(r as object), id: r.id as string } as never, { stampAt: SEED_STAMP });
          continue;
        }
        if (!existing || tsMs(existing.client_updated_at) < tsMs(r.client_updated_at)) {
          store.put(t, { ...(r as object), id: r.id as string } as never, { stampAt: String(r.client_updated_at) });
        }
      }
    }
    // Attachment files live in their own object store: copy them before the local partition is deleted.
    const db = store.db;
    if (blobs.length && db) {
      const tx = db.transaction('blobs', 'readwrite');
      for (const b of blobs) if (!(await tx.store.get(b.id))) await tx.store.put(b);
      await tx.done;
    }
    await store.flushWrites();
    await deleteZL('local');
  }
}

/** Sign out: data that has not reached the server yet is reported, never silently discarded. */
export async function signOutAndClear(force = false): Promise<{ ok: boolean; pending: number }> {
  const pending = store.status.pending;
  if (pending > 0 && !force) return { ok: false, pending };
  const part = store.partition;
  await signOut();
  await store.flushWrites();
  store.db?.close();
  if (part.startsWith('u-')) await deleteZL(part);
  await clearDeviceExtras();
  await store.open('local');
  store.setStatus({ signedIn: false, lastSyncAt: null, lastError: null });
  return { ok: true, pending: 0 };
}

/* ─── sync engine ─── */
let syncing: Promise<void> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 5000;

export function scheduleSync(delay = 1500) {
  if (!backendConfigured || !session) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => void syncNow(), delay);
}

export function syncNow(): Promise<void> {
  if (!backendConfigured || !session || !navigator.onLine) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    store.setStatus({ syncing: true });
    try {
      // A failed upload must not stop downloads: other devices' changes still arrive.
      let pushError: unknown = null;
      try {
        await push();
      } catch (e) {
        pushError = e;
      }
      await pull();
      if (pushError) throw pushError;
      const at = new Date().toISOString();
      await store.setMeta('lastSyncAt', at);
      const blocked = await store.blockedCount();
      store.setStatus({ lastSyncAt: at, lastError: blocked ? `${blocked} change${blocked > 1 ? 's were' : ' was'} rejected by the server and kept on this device. Editing ${blocked > 1 ? 'them' : 'it'} retries.` : null });
      retryDelay = 5000;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      store.setStatus({ lastError: friendlyError(msg) });
      // Back off only while there is something to send and the app is visible.
      if (store.status.pending > 0 && document.visibilityState === 'visible') {
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void syncNow(), retryDelay);
        retryDelay = Math.min(retryDelay * 3, 5 * 60_000);
      }
    } finally {
      store.setStatus({ syncing: false });
      syncing = null;
    }
  })();
  return syncing;
}

function friendlyError(msg: string) {
  if (/fetch|network|Failed to fetch|Load failed/i.test(msg)) return 'Network unavailable — changes are saved on this device.';
  if (/JWT|token|auth/i.test(msg)) return 'Session expired — sign in again to sync.';
  return msg.slice(0, 160);
}

/** Only server columns are sent: a stray field (e.g. from a newer backup) must not fail a batch. */
function toServerRow(table: TableName, r: Record<string, unknown>, userId: string) {
  const out: Record<string, unknown> = { user_id: userId };
  for (const c of COLUMNS[table]) if (c !== 'user_id' && c !== 'updated_at' && c in r) out[c] = r[c];
  return out;
}

/** HTTP statuses that mean "the server rejected this data" (retrying the same row cannot help). */
const isDataRejection = (status: number) => status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);

async function push() {
  const items = (await store.outbox()).filter((it) => !it.blocked);
  if (!items.length) return;
  const sb = await getClient();
  const userId = session!.user.id;
  const byTable = new Map<TableName, OutboxItem[]>();
  for (const it of items) {
    const arr = byTable.get(it.table) ?? [];
    arr.push(it);
    byTable.set(it.table, arr);
  }
  // Attachments: upload pending files before their metadata rows.
  await uploadPendingBlobs(sb, userId);
  for (const [table, list] of byTable) {
    for (let i = 0; i < list.length; i += 200) {
      const slice = list.slice(i, i + 200);
      const gone = slice.filter((it) => !store.getRaw(table, it.id));
      if (gone.length) await store.ackOutbox(gone);
      const chunk = slice.filter((it) => store.getRaw(table, it.id));
      const rows = chunk.map((it) => toServerRow(table, store.getRaw(table, it.id)!, userId));
      if (rows.length) {
        const { error, status } = await sb.from(`zerolife_${table}`).upsert(rows, { onConflict: 'user_id,id' });
        if (error) {
          if (!isDataRejection(status)) {
            await store.failOutbox(chunk, error.message);
            throw new Error(error.message);
          }
          // One bad row must not block the rest: retry one by one and set aside only the rows the server rejects.
          for (let j = 0; j < chunk.length; j++) {
            const one = await sb.from(`zerolife_${table}`).upsert([rows[j]], { onConflict: 'user_id,id' });
            if (!one.error) await store.ackOutbox([chunk[j]]);
            else if (isDataRejection(one.status)) await store.blockOutbox([chunk[j]], one.error.message);
            else {
              await store.failOutbox([chunk[j]], one.error.message);
              throw new Error(one.error.message);
            }
          }
          continue;
        }
      }
      await store.ackOutbox(chunk);
    }
  }
}

async function pull() {
  const sb = await getClient();
  const cursor = (await store.meta<string>('pullCursor')) ?? '-infinity';
  const since = cursor === '-infinity' ? cursor : new Date(tsMs(cursor) - 120_000).toISOString();
  const { data, error } = await sb.rpc('zerolife_pull', { p_since: since });
  if (error) throw new Error(error.message);
  const payload = data as { server_time: string; rows: Record<string, Record<string, unknown>[]> };
  let max = cursor === '-infinity' ? '' : cursor;
  let minSkipped: number | null = null;
  for (const t of TABLES) {
    const rows = payload.rows?.[t];
    if (!rows?.length) continue;
    for (const r of rows) if (tsMs(r.updated_at) > tsMs(max)) max = String(r.updated_at);
    const res = await store.applyRemote(t, rows as never);
    if (res.minSkipped !== null && (minSkipped === null || res.minSkipped < minSkipped)) minSkipped = res.minSkipped;
  }
  // Never move past a row skipped for a pending local edit: it must arrive again on a later pull.
  if (minSkipped !== null && minSkipped - 1 < tsMs(max)) max = new Date(minSkipped - 1).toISOString();
  if (max) await store.setMeta('pullCursor', max);
  // Defaults seeded before the first pull are sent only if the account still lacks them.
  await store.promoteSeeds();
}

/* ─── private files ─── */
const BUCKET = 'zerolife-private';

async function uploadPendingBlobs(sb: SupabaseClient, userId: string) {
  const db = store.db;
  if (!db) return;
  for (const a of store.all('attachments')) {
    if (a.storage_path) continue;
    const item = (await db.get('blobs', a.id)) as { blob: Blob } | undefined;
    if (!item) continue;
    const path = `${userId}/${a.id}`;
    const { error } = await sb.storage.from(BUCKET).upload(path, item.blob, { contentType: a.mime, upsert: true });
    if (error) throw new Error(error.message);
    store.patch('attachments', a.id, { storage_path: path });
  }
}

export async function attachmentUrl(id: string): Promise<string | null> {
  const db = store.db;
  if (db) {
    const item = (await db.get('blobs', id)) as { blob: Blob } | undefined;
    if (item) return URL.createObjectURL(item.blob);
  }
  const a = store.get('attachments', id);
  if (!a?.storage_path || !session) return null;
  const sb = await getClient();
  try {
    // Authenticated download (Authorization header) — no token ever appears in a URL.
    const { data: blob, error } = await sb.storage.from(BUCKET).download(a.storage_path);
    if (error || !blob) return null;
    await store.db?.put('blobs', { id, blob });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

/* ─── widget pairing & devices ─── */
/** Pair a Scriptable widget (`widget`) or the Shortcuts integration (`shortcuts`, docs/V2_CONTRACTS.md §D). */
export async function createPairingString(deviceName: string, kind: 'widget' | 'shortcuts' = 'widget'): Promise<{ pairing: string; code: string; expires_at: string }> {
  const sb = await getClient();
  const { data, error } =
    kind === 'widget'
      ? await sb.rpc('zerolife_create_pairing_code', { p_device_name: deviceName })
      : await sb.rpc('zerolife_create_integration_code', { p_kind: kind, p_device_name: deviceName });
  if (error) throw new Error(error.message);
  const r = data as { ok: boolean; code: string; expires_at: string; error?: string };
  if (!r.ok) throw new Error(r.error ?? 'Could not create pairing code');
  const json = JSON.stringify(kind === 'widget' ? { u: URL_, k: KEY_, a: APP_URL, c: r.code } : { u: URL_, k: KEY_, a: APP_URL, c: r.code, t: kind });
  const b64 = btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { pairing: `ZLPAIR1:${b64}`, code: r.code, expires_at: r.expires_at };
}

export interface WidgetDevice {
  id: string;
  kind?: 'widget' | 'shortcuts';
  name: string;
  created_at: string;
  last_seen_at: string | null;
  expires_at: string;
  revoked_at: string | null;
}
export async function listDevices(): Promise<WidgetDevice[]> {
  const sb = await getClient();
  const { data, error } = await sb.rpc('zerolife_list_devices');
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : ((data as { devices?: WidgetDevice[] })?.devices ?? [])) as WidgetDevice[];
}
export async function revokeDevice(id: string) {
  const sb = await getClient();
  const { data, error } = await sb.rpc('zerolife_revoke_device', { p_device_id: id });
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Delete every ZeroLife record of this account on the server (and its private files). Never touches
 * anything else. Files go first and every step is checked: if any file cannot be removed, the records
 * are left in place so nothing private is orphaned in storage.
 */
export async function deleteServerData() {
  const sb = await getClient();
  const userId = session?.user.id;
  if (!userId) throw new Error('Not signed in');
  const bucket = sb.storage.from(BUCKET);
  const PAGE = 100;
  const paths: string[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list(userId, { limit: PAGE, offset });
    if (error) throw new Error(`Could not list your files: ${error.message}. Nothing was deleted.`);
    if (!data?.length) break;
    paths.push(...data.map((f) => `${userId}/${f.name}`));
    if (data.length < PAGE) break;
  }
  for (let i = 0; i < paths.length; i += PAGE) {
    const { error } = await bucket.remove(paths.slice(i, i + PAGE));
    if (error) throw new Error(`Could not delete your files: ${error.message}. Your records were kept; try again.`);
  }
  const { data: left, error: checkError } = await bucket.list(userId, { limit: 1 });
  if (checkError || left?.length) throw new Error('Some files could not be deleted. Your records were kept; try again.');
  const { data, error } = await sb.rpc('zerolife_delete_my_data');
  if (error) throw new Error(error.message);
  return data;
}

/* ─── lifecycle triggers ─── */
export function installSyncTriggers() {
  store.onLocalWrite = () => scheduleSync();
  window.addEventListener('online', () => {
    store.setStatus({ online: true });
    void syncNow();
  });
  window.addEventListener('offline', () => store.setStatus({ online: false }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const last = store.status.lastSyncAt ? Date.parse(store.status.lastSyncAt) : 0;
      if (store.status.pending > 0 || Date.now() - last > 120_000) void syncNow();
    } else if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  });
}
