/**
 * In-memory reactive store backed by IndexedDB, with a coalescing outbox.
 *
 * Personal data volumes are small (thousands of rows), so every table is held in
 * memory for instant, synchronous reads. Every write is:
 *   1. stamped (client_updated_at, created_at),
 *   2. applied to memory and listeners notified (UI updates immediately),
 *   3. persisted to IndexedDB together with an outbox entry, in one transaction,
 *   4. scheduled for sync (debounced) when a backend + session exist.
 * Nothing is ever dropped silently: outbox entries leave only after the server accepted them.
 */
import { useSyncExternalStore } from 'react';
import { TABLES, type Envelope, type TableMap, type TableName } from './tables';
import { openZL, loadAll, getMeta, setMeta, type OutboxItem, type ZLDB } from './db';
import { opId, tsMs } from '../lib/util';

type Listener = () => void;
export const SEED_STAMP = '2000-01-01T00:00:00.000Z';
type AnyRow = Envelope & Record<string, unknown>;

export interface SyncStatus {
  configured: boolean;
  signedIn: boolean;
  online: boolean;
  syncing: boolean;
  pending: number;
  lastSyncAt: string | null;
  lastError: string | null;
}

class Store {
  partition = 'local';
  db: ZLDB | null = null;
  ready = false;
  private tables = new Map<TableName, Map<string, AnyRow>>();
  private versions = new Map<TableName, number>();
  private cache = new Map<TableName, { v: number; rows: AnyRow[] }>();
  private listeners = new Map<string, Set<Listener>>();
  private writeChain: Promise<unknown> = Promise.resolve();
  private pendingKeys = new Set<string>();
  /** Outbox keys the server rejected: not pushed until edited, so they must not hold the pull cursor. */
  private blockedKeys = new Set<string>();
  /** `table:id` of seed rows kept on this device only (not queued) until the first successful pull. */
  private localSeeds = new Set<string>();
  onLocalWrite: (() => void) | null = null;

  status: SyncStatus = {
    configured: false,
    signedIn: false,
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    syncing: false,
    pending: 0,
    lastSyncAt: null,
    lastError: null,
  };

  constructor() {
    for (const t of TABLES) {
      this.tables.set(t, new Map());
      this.versions.set(t, 0);
    }
  }

  async open(partition: string) {
    if (this.db) this.db.close();
    this.partition = partition;
    this.db = await openZL(partition);
    const data = await loadAll(this.db);
    for (const t of TABLES) {
      const m = new Map<string, AnyRow>();
      for (const r of data[t] as AnyRow[]) m.set(r.id, r);
      this.tables.set(t, m);
      this.bump(t, false);
    }
    const outbox = (await this.db.getAllKeys('outbox')) as string[];
    this.pendingKeys = new Set(outbox);
    this.blockedKeys = new Set(((await this.db.getAll('outbox')) as OutboxItem[]).filter((it) => it.blocked).map((it) => it.key));
    this.localSeeds = new Set((await getMeta<string[]>(this.db, 'localSeeds')) ?? []);
    const lastSyncAt = (await getMeta<string>(this.db, 'lastSyncAt')) ?? null;
    this.ready = true;
    this.setStatus({ pending: outbox.length, lastSyncAt });
    this.emit('*');
  }

  /* ─── reads ─── */
  get<T extends TableName>(table: T, id: string): TableMap[T] | undefined {
    const r = this.tables.get(table)!.get(id);
    return r && !r.deleted_at ? (r as unknown as TableMap[T]) : undefined;
  }
  getRaw(table: TableName, id: string): AnyRow | undefined {
    return this.tables.get(table)!.get(id);
  }
  /** Non-deleted rows; stable array identity until the table changes. */
  all<T extends TableName>(table: T): TableMap[T][] {
    const v = this.versions.get(table)!;
    const c = this.cache.get(table);
    if (c && c.v === v) return c.rows as unknown as TableMap[T][];
    const rows: AnyRow[] = [];
    for (const r of this.tables.get(table)!.values()) if (!r.deleted_at) rows.push(r);
    this.cache.set(table, { v, rows });
    return rows as unknown as TableMap[T][];
  }
  allRaw(table: TableName): AnyRow[] {
    return [...this.tables.get(table)!.values()];
  }
  hasPending(table: TableName, id: string) {
    return this.pendingKeys.has(`${table}:${id}`);
  }
  isEmpty(): boolean {
    for (const t of TABLES) if (this.tables.get(t)!.size) return false;
    return true;
  }

  /* ─── writes ─── */
  put<T extends TableName>(table: T, row: Partial<TableMap[T]> & { id: string }, opts: { stampAt?: string } = {}): TableMap[T] {
    const now = opts.stampAt ?? new Date().toISOString();
    const prev = this.tables.get(table)!.get(row.id);
    const next = {
      ...(prev ?? {}),
      ...row,
      created_at: prev?.created_at ?? (row as AnyRow).created_at ?? now,
      client_updated_at: now,
    } as AnyRow;
    if (!('deleted_at' in row) && prev?.deleted_at) next.deleted_at = null;
    this.tables.get(table)!.set(row.id, next);
    this.bump(table);
    const item: OutboxItem = { key: `${table}:${row.id}`, table, id: row.id, op_id: opId(), queued_at: now, attempts: 0 };
    this.pendingKeys.add(item.key);
    this.blockedKeys.delete(item.key); // a new edit is retried
    this.setStatus({ pending: this.pendingKeys.size });
    this.persist(async (db) => {
      const tx = db.transaction([table, 'outbox'], 'readwrite');
      await tx.objectStore(table).put(next);
      await tx.objectStore('outbox').put(item);
      await tx.done;
    });
    this.onLocalWrite?.();
    return next as unknown as TableMap[T];
  }

  patch<T extends TableName>(table: T, id: string, patch: Partial<TableMap[T]>): TableMap[T] | undefined {
    const prev = this.tables.get(table)!.get(id);
    if (!prev) return undefined;
    return this.put(table, { ...(prev as object), ...patch, id } as Partial<TableMap[T]> & { id: string });
  }

  remove(table: TableName, id: string) {
    const prev = this.tables.get(table)!.get(id);
    if (!prev || prev.deleted_at) return;
    this.put(table, { ...(prev as object), id, deleted_at: new Date().toISOString() } as never);
  }

  /**
   * Seed rows that must lose to any real edit (ancient client_updated_at).
   * `localOnly`: keep the row on this device without queueing it (signed in, before the first pull),
   * so a default can never be pushed over the account's real data; see promoteSeeds().
   */
  seed<T extends TableName>(table: T, row: Partial<TableMap[T]> & { id: string }, opts: { localOnly?: boolean } = {}) {
    if (this.tables.get(table)!.has(row.id)) return;
    if (!opts.localOnly) {
      this.put(table, row, { stampAt: SEED_STAMP });
      return;
    }
    const next = { ...row, created_at: SEED_STAMP, client_updated_at: SEED_STAMP } as unknown as AnyRow;
    this.tables.get(table)!.set(row.id, next);
    this.bump(table);
    this.localSeeds.add(`${table}:${row.id}`);
    const seeds = [...this.localSeeds];
    this.persist(async (db) => {
      await db.put(table, next);
      await setMeta(db, 'localSeeds', seeds);
    });
  }

  /**
   * After the first successful pull: queue the local-only seeds the account still lacks, and drop
   * those it does not need (a routine seed is dropped when the account has any routine version).
   */
  async promoteSeeds() {
    if (!this.localSeeds.size) return;
    for (const key of [...this.localSeeds]) {
      const [table, ...rest] = key.split(':');
      const id = rest.join(':');
      const t = table as TableName;
      const row = this.tables.get(t)?.get(id);
      this.localSeeds.delete(key);
      if (!row || row.client_updated_at !== SEED_STAMP) continue; // replaced by the server's copy
      const others = [...this.tables.get(t)!.values()].some((r) => r.id !== id && !r.deleted_at);
      if (t === 'routine_versions' && others) {
        this.tables.get(t)!.delete(id);
        this.bump(t);
        await this.persist((db) => db.delete(t, id));
        continue;
      }
      this.put(t, { ...(row as object), id } as never, { stampAt: SEED_STAMP });
    }
    const seeds = [...this.localSeeds];
    await this.persist((db) => setMeta(db, 'localSeeds', seeds));
  }
  /** Whether local-only seeds are still waiting for the first pull (signed in, never synced down). */
  hasLocalSeeds() {
    return this.localSeeds.size > 0;
  }
  /**
   * Edit made before the first pull (security review finding 2): stored as a local-only seed, so it
   * never overwrites the account's copy. The pulled row replaces it; if the account has none,
   * promoteSeeds() sends it with the seed stamp, so any real server edit still wins.
   */
  putSeed<T extends TableName>(table: T, row: Partial<TableMap[T]> & { id: string }) {
    const next = { ...row, created_at: SEED_STAMP, client_updated_at: SEED_STAMP, deleted_at: null } as unknown as AnyRow;
    this.tables.get(table)!.set(row.id, next);
    this.bump(table);
    this.localSeeds.add(`${table}:${row.id}`);
    const seeds = [...this.localSeeds];
    this.persist(async (db) => {
      await db.put(table, next);
      await setMeta(db, 'localSeeds', seeds);
    });
    return next as unknown as TableMap[T];
  }
  isLocalSeed(table: TableName, id: string) {
    return this.localSeeds.has(`${table}:${id}`);
  }

  /** Merge rows pulled from the server (last-writer-wins on client_updated_at; local pending edits win until pushed). */
  /**
   * Returns the number of rows applied and the oldest `updated_at` among rows skipped because a local
   * edit is pending — the pull cursor must not move past those, or they would never be fetched again.
   */
  async applyRemote(table: TableName, rows: AnyRow[]): Promise<{ changed: number; minSkipped: number | null }> {
    const m = this.tables.get(table)!;
    const changed: AnyRow[] = [];
    let minSkipped: number | null = null;
    for (const r of rows) {
      if (this.pendingKeys.has(`${table}:${r.id}`)) {
        // The local edit still wins. A blocked edit is never pushed until edited again, so it must
        // not hold the cursor back (that would re-download everything since on every pull).
        if (this.blockedKeys.has(`${table}:${r.id}`)) continue;
        const u = tsMs(r.updated_at);
        if (Number.isFinite(u) && (minSkipped === null || u < minSkipped)) minSkipped = u;
        continue;
      }
      if (this.localSeeds.delete(`${table}:${r.id}`)) void this.persist((db) => setMeta(db, 'localSeeds', [...this.localSeeds]));
      const local = m.get(r.id);
      if (!local || tsMs(r.client_updated_at) >= tsMs(local.client_updated_at) || tsMs(r.updated_at) > tsMs(local.updated_at)) {
        const clean = { ...r };
        m.set(r.id, clean);
        changed.push(clean);
      }
    }
    if (!changed.length) return { changed: 0, minSkipped };
    this.bump(table);
    await this.persist(async (db) => {
      const tx = db.transaction(table, 'readwrite');
      for (const r of changed) await tx.store.put(r);
      await tx.done;
    });
    return { changed: changed.length, minSkipped };
  }

  /* ─── outbox ─── */
  async outbox(): Promise<OutboxItem[]> {
    if (!this.db) return [];
    return (await this.db.getAll('outbox')) as OutboxItem[];
  }
  async ackOutbox(items: OutboxItem[]) {
    if (!this.db) return;
    const tx = this.db.transaction('outbox', 'readwrite');
    for (const it of items) {
      const cur = (await tx.store.get(it.key)) as OutboxItem | undefined;
      // Only remove if the row was not edited again while the push was in flight.
      if (cur && cur.op_id === it.op_id) {
        await tx.store.delete(it.key);
        this.pendingKeys.delete(it.key);
        this.blockedKeys.delete(it.key);
      }
    }
    await tx.done;
    this.setStatus({ pending: this.pendingKeys.size });
  }
  async failOutbox(items: OutboxItem[], err: string) {
    if (!this.db) return;
    const tx = this.db.transaction('outbox', 'readwrite');
    for (const it of items) {
      const cur = (await tx.store.get(it.key)) as OutboxItem | undefined;
      if (cur) await tx.store.put({ ...cur, attempts: cur.attempts + 1 });
    }
    await tx.done;
    this.setStatus({ lastError: err });
  }
  /** Set aside rows the server rejected (bad data): kept locally and counted as pending, retried once edited. */
  async blockOutbox(items: OutboxItem[], err: string) {
    if (!this.db) return;
    const tx = this.db.transaction('outbox', 'readwrite');
    for (const it of items) {
      const cur = (await tx.store.get(it.key)) as OutboxItem | undefined;
      if (cur && cur.op_id === it.op_id) {
        await tx.store.put({ ...cur, attempts: cur.attempts + 1, blocked: err.slice(0, 300) });
        this.blockedKeys.add(it.key);
      }
    }
    await tx.done;
  }
  async blockedCount(): Promise<number> {
    return (await this.outbox()).filter((it) => it.blocked).length;
  }
  /** Re-queue every live row (used when adopting local data into an account). */
  async enqueueAll() {
    for (const t of TABLES) for (const r of this.tables.get(t)!.values()) this.put(t, { ...r });
  }

  async meta<T>(key: string): Promise<T | undefined> {
    return this.db ? getMeta<T>(this.db, key) : undefined;
  }
  async setMeta(key: string, value: unknown) {
    if (this.db) await setMeta(this.db, key, value);
  }

  /* ─── status & subscriptions ─── */
  setStatus(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch };
    this.emit('status');
  }
  subscribe(key: string, fn: Listener) {
    let s = this.listeners.get(key);
    if (!s) this.listeners.set(key, (s = new Set()));
    s.add(fn);
    return () => s!.delete(fn);
  }
  private emit(key: string) {
    this.listeners.get(key)?.forEach((f) => f());
    if (key !== '*' && key !== 'status') this.listeners.get('*')?.forEach((f) => f());
  }
  private bump(table: TableName, notify = true) {
    this.versions.set(table, this.versions.get(table)! + 1);
    if (notify) this.emit(table);
  }
  private persist(fn: (db: ZLDB) => Promise<void>) {
    const db = this.db;
    if (!db) return Promise.resolve();
    this.writeChain = this.writeChain.then(() => fn(db)).catch((e) => {
      console.error('[zerolife] storage write failed', e);
      this.setStatus({ lastError: 'Could not save to device storage' });
    });
    return this.writeChain;
  }
  flushWrites() {
    return this.writeChain;
  }
}

export const store = new Store();

/* ─── React bindings ─── */
export function useTable<T extends TableName>(table: T): TableMap[T][] {
  return useSyncExternalStore(
    (fn) => store.subscribe(table, fn),
    () => store.all(table),
  );
}

export function useRow<T extends TableName>(table: T, id: string | null | undefined): TableMap[T] | undefined {
  const rows = useTable(table);
  return id ? rows.find((r) => r.id === id) : undefined;
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (fn) => store.subscribe('status', fn),
    () => store.status,
  );
}

export function useStoreReady(): boolean {
  return useSyncExternalStore(
    (fn) => store.subscribe('*', fn),
    () => store.ready,
  );
}
