/**
 * IndexedDB persistence. One database per account partition:
 *   zerolife-local       — used before sign-in (or when no backend is configured)
 *   zerolife-u-<userId>  — per signed-in account; deleted on sign-out
 */
import { openDB, type IDBPDatabase } from 'idb';
import { TABLES, type TableName } from './tables';

export interface OutboxItem {
  key: string; // `${table}:${id}` — coalesces repeated edits of one row
  table: TableName;
  id: string;
  op_id: string;
  queued_at: string;
  attempts: number;
  /** Set when the server rejected this row's data; skipped by sync until the row is edited again. */
  blocked?: string;
}

export interface BlobItem {
  id: string;
  blob: Blob;
}

const VERSION = 1;

export type ZLDB = IDBPDatabase;

export async function openZL(partition: string): Promise<ZLDB> {
  return openDB(`zerolife-${partition}`, VERSION, {
    upgrade(db) {
      for (const t of TABLES) {
        if (!db.objectStoreNames.contains(t)) db.createObjectStore(t, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
    },
    blocked() {
      /* another tab holds an older version open */
    },
  });
}

export async function deleteZL(partition: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(`zerolife-${partition}`);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

export async function loadAll(db: ZLDB) {
  const out: Partial<Record<TableName, unknown[]>> = {};
  const tx = db.transaction(TABLES, 'readonly');
  await Promise.all(
    TABLES.map(async (t) => {
      out[t] = await tx.objectStore(t).getAll();
    }),
  );
  await tx.done;
  return out as Record<TableName, unknown[]>;
}

export async function getMeta<T>(db: ZLDB, key: string): Promise<T | undefined> {
  const r = await db.get('meta', key);
  return r?.value as T | undefined;
}
export async function setMeta(db: ZLDB, key: string, value: unknown) {
  await db.put('meta', { key, value });
}

/** Ask the browser not to evict our data under storage pressure (best effort; Safari may ignore). */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (navigator.storage?.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch {
    /* ignore */
  }
  return false;
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (e) return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    /* ignore */
  }
  return null;
}
