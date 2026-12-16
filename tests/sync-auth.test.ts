/**
 * Sign-in state, partition adoption, sync and server deletion — the paths the security review
 * flagged. Supabase is replaced by an in-memory fake; IndexedDB is fake-indexeddb (tests/setup.ts).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string } },
  signOutError: null as null | { message: string },
  upsert: (_t: string, _rows: Record<string, unknown>[]) => ({ error: null as null | { message: string }, status: 201 }),
  upserts: [] as { t: string; rows: Record<string, unknown>[] }[],
  rpcs: [] as string[],
  files: [] as string[],
  listError: null as null | { message: string },
  removeError: null as null | { message: string },
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: fake.session } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => ({ error: fake.signOutError }),
    },
    from: (t: string) => ({
      upsert: async (rows: Record<string, unknown>[]) => {
        fake.upserts.push({ t, rows });
        return fake.upsert(t, rows);
      },
    }),
    rpc: async (name: string) => {
      fake.rpcs.push(name);
      if (name === 'zerolife_pull') return { data: { server_time: new Date().toISOString(), rows: {} }, error: null };
      return { data: { ok: true }, error: null };
    },
    storage: {
      from: () => ({
        list: async (_p: string, o: { limit: number; offset?: number }) =>
          fake.listError ? { data: null, error: fake.listError } : { data: fake.files.slice(o.offset ?? 0, (o.offset ?? 0) + o.limit).map((name) => ({ name })), error: null },
        remove: async (paths: string[]) => {
          if (fake.removeError) return { data: null, error: fake.removeError };
          fake.files = fake.files.filter((f) => !paths.some((p) => p.endsWith(`/${f}`)));
          return { data: [], error: null };
        },
        upload: async () => ({ error: null }),
        download: async () => ({ data: null, error: { message: 'none' } }),
      }),
    },
  }),
}));

/** A Storage stand-in whose keys are own enumerable properties, like the real localStorage. */
function memStorage() {
  const s: Record<string, string> = {};
  Object.defineProperties(s, {
    getItem: { value: (k: string) => (Object.prototype.hasOwnProperty.call(s, k) ? s[k] : null) },
    setItem: { value: (k: string, v: string) => void (s[k] = String(v)) },
    removeItem: { value: (k: string) => void delete s[k] },
  });
  return s as unknown as Storage;
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

type Backend = typeof import('../src/data/backend');
type StoreMod = typeof import('../src/data/store');
let be: Backend;
let store: StoreMod['store'];

beforeAll(async () => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'sb_publishable_TESTKEY');
  vi.stubGlobal('localStorage', memStorage());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  be = await import('../src/data/backend');
  store = (await import('../src/data/store')).store;
});

beforeEach(() => {
  fake.upserts = [];
  fake.rpcs = [];
  fake.upsert = () => ({ error: null, status: 201 });
});

describe('offline start with an expired session', () => {
  it('keeps the stored account instead of falling back to the shared pre-sign-in data', async () => {
    fake.session = null; // getSession() returns nothing: the access token expired and refresh failed offline
    localStorage.setItem('zerolife-auth', JSON.stringify({ access_token: 'x', refresh_token: 'y', user: { id: A, email: 'a@example.com' } }));
    expect(await be.initAuth(() => {})).toBe(A);
    expect(be.accountEmail()).toBe('a@example.com');
  });
  it('ignores a malformed stored session', async () => {
    localStorage.setItem('zerolife-auth', '{"user":{"id":"../../etc"}}');
    expect(await be.initAuth(() => {})).toBe(null);
    localStorage.removeItem('zerolife-auth');
  });
});

describe('adopting pre-sign-in data', () => {
  it("never replaces the account's settings, but keeps other rows and attachment files", async () => {
    await store.open(`u-${B}`);
    store.put('settings', { id: 'main', data: { marker: 'account', hideWeight: true } as never });
    await store.flushWrites();
    await store.open('local');
    store.put('settings', { id: 'main', data: { marker: 'local', hideWeight: false } as never });
    store.put('water_logs', { id: 'wl1', local_date: '2026-12-15', ml: 250 });
    store.put('attachments', { id: 'att1', kind: 'receipt', mime: 'image/jpeg', size: 3, storage_path: null, local_date: '2026-12-15' });
    await store.flushWrites();
    await store.db!.put('blobs', { id: 'att1', blob: new Blob(['abc']) });

    await be.openPartitionFor(B);
    expect(store.partition).toBe(`u-${B}`);
    expect((store.get('settings', 'main')!.data as unknown as { marker: string }).marker).toBe('account');
    expect(store.get('water_logs', 'wl1')?.ml).toBe(250);
    const blob = (await store.db!.get('blobs', 'att1')) as { blob: Blob } | undefined;
    expect(blob?.blob.size).toBe(3);
  });
  it('adopts local settings into an account without any, stamped so any server copy wins', async () => {
    await store.open('local');
    store.put('settings', { id: 'main', data: { marker: 'local' } as never });
    await store.flushWrites();
    await be.openPartitionFor(C);
    const s = store.getRaw('settings', 'main')!;
    expect((s.data as { marker: string }).marker).toBe('local');
    expect(s.client_updated_at).toBe('2000-01-01T00:00:00.000Z');
  });
});

describe('sync', () => {
  beforeAll(async () => {
    fake.session = { user: { id: A, email: 'a@example.com' } };
    await be.initAuth(() => {});
    await be.openPartitionFor(A);
    for (const it of await store.outbox()) await store.ackOutbox([it]);
  });

  it('sends only server columns', async () => {
    store.put('water_logs', { id: 'ok1', local_date: '2026-12-15', ml: 100, bogus: 'from a newer version' } as never);
    await store.flushWrites();
    await be.syncNow();
    const sent = fake.upserts.find((u) => u.t === 'zerolife_water_logs')!.rows[0];
    expect(sent).not.toHaveProperty('bogus');
    expect(sent).not.toHaveProperty('updated_at');
    expect(sent.user_id).toBe(A);
    expect(store.status.pending).toBe(0);
  });

  it('a rejected row is set aside; the rest of its batch still syncs', async () => {
    fake.upsert = (_t, rows) => (rows.some((r) => r.id === 'bad') ? { error: { message: 'violates check constraint' }, status: 400 } : { error: null, status: 201 });
    store.put('water_logs', { id: 'good', local_date: '2026-12-15', ml: 200 });
    store.put('water_logs', { id: 'bad', local_date: '2026-12-15', ml: -1 });
    await store.flushWrites();
    await be.syncNow();
    const ob = await store.outbox();
    expect(ob.map((o) => o.key)).toEqual(['water_logs:bad']);
    expect(ob[0].blocked).toMatch(/check constraint/);
    expect(store.status.lastError).toMatch(/1 change was rejected/);
    expect(fake.rpcs).toContain('zerolife_pull');

    fake.upserts = [];
    await be.syncNow();
    expect(fake.upserts.flatMap((u) => u.rows).some((r) => r.id === 'bad')).toBe(false);

    fake.upsert = () => ({ error: null, status: 201 });
    store.patch('water_logs', 'bad', { ml: 300 }); // editing the row retries it
    await store.flushWrites();
    await be.syncNow();
    expect(await store.outbox()).toHaveLength(0);
    expect(store.status.lastError).toBeNull();
  });

  it('still downloads when the upload fails', async () => {
    fake.upsert = () => ({ error: { message: 'Failed to fetch' }, status: 0 });
    store.put('water_logs', { id: 'net', local_date: '2026-12-15', ml: 50 });
    await store.flushWrites();
    await be.syncNow();
    expect(fake.rpcs).toContain('zerolife_pull');
    expect(store.status.lastError).toMatch(/Network unavailable/);
    expect((await store.outbox()).some((o) => o.key === 'water_logs:net' && !o.blocked)).toBe(true);
  });
});

describe('deleting server data', () => {
  it('stops before deleting records when files cannot be listed or removed', async () => {
    fake.files = ['f1', 'f2'];
    fake.listError = { message: 'boom' };
    await expect(be.deleteServerData()).rejects.toThrow(/Nothing was deleted/);
    fake.listError = null;
    fake.removeError = { message: 'denied' };
    await expect(be.deleteServerData()).rejects.toThrow(/records were kept/);
    expect(fake.rpcs).not.toContain('zerolife_delete_my_data');
    fake.removeError = null;
  });
  it('pages through every file before deleting records', async () => {
    fake.files = Array.from({ length: 105 }, (_, i) => `file${i}`);
    await be.deleteServerData();
    expect(fake.files).toHaveLength(0);
    expect(fake.rpcs).toContain('zerolife_delete_my_data');
  });
});

describe('sign-out', () => {
  it('signs this device out and clears it even when the server cannot be reached', async () => {
    localStorage.setItem('zerolife-auth', JSON.stringify({ user: { id: A } }));
    localStorage.setItem('zerolife.focusTimer', '{"label":"private"}');
    fake.signOutError = { message: 'Failed to fetch' };
    const r = await be.signOutAndClear(true);
    expect(r.ok).toBe(true);
    expect(localStorage.getItem('zerolife-auth')).toBeNull();
    expect(localStorage.getItem('zerolife.focusTimer')).toBeNull();
    expect(store.partition).toBe('local');
    expect(be.getSession()).toBeNull();
  });
});

describe('backup restore and ids', () => {
  it('drops fields the server does not know, so one stray key cannot block a sync batch', async () => {
    const { restoreBackup } = await import('../src/lib/exporter');
    const rep = await restoreBackup({ app: 'ZeroLife', schema: 1, tables: { water_logs: [{ id: 'r1', local_date: '2026-12-14', ml: 330, futureField: 1, user_id: 'someone-else' }] } } as never);
    expect(rep.ok).toBe(true);
    const row = store.getRaw('water_logs', 'r1')!;
    expect(row).not.toHaveProperty('futureField');
    expect(row).not.toHaveProperty('user_id');
    expect(row.ml).toBe(330);
  });
  it('activity ids follow the widget limit (1–64 chars, no control characters)', async () => {
    const { isValidActivityId } = await import('../src/data/actions');
    expect(isValidActivityId('walk')).toBe(true);
    expect(isValidActivityId('x'.repeat(64))).toBe(true);
    expect(isValidActivityId('x'.repeat(65))).toBe(false);
    expect(isValidActivityId('')).toBe(false);
    expect(isValidActivityId('a\nb')).toBe(false);
    expect(isValidActivityId('a\u007f')).toBe(false);
  });
});
