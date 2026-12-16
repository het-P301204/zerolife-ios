/** Security review finding 2: edits before the first pull never overwrite the account's rows. */
import { describe, it, expect, beforeAll } from 'vitest';
import { store } from '../src/data/store';
import { seedDefaults, updateSettings, getSettings, saveRoutine } from '../src/data/actions';
import { DEFAULT_ACTIVITIES } from '../src/data/defaults';

beforeAll(async () => {
  await store.open('seed-edits-' + Math.random().toString(36).slice(2));
});

describe('pre-pull edits stay local', () => {
  it('onboarding and routine edits are not queued; the pulled account rows win', async () => {
    seedDefaults({ localOnly: true });
    updateSettings({ displayName: 'Typed before sync' });
    saveRoutine(DEFAULT_ACTIVITIES.slice(0, 3));
    await store.flushWrites();
    const keys = (await store.outbox()).map((o) => o.key);
    expect(keys.some((k) => k.startsWith('settings:') || k.startsWith('routine_versions:'))).toBe(false);
    expect(getSettings().displayName).toBe('Typed before sync');

    const at = '2026-06-01T00:00:00.000Z';
    await store.applyRemote('settings', [{ id: 'main', data: { displayName: 'Account', widget: { hideWeight: true } }, client_updated_at: at, updated_at: at, created_at: at, deleted_at: null } as never]);
    await store.applyRemote('routine_versions', [{ id: 'rv:acct', effective_from: '2026-01-01', activities: DEFAULT_ACTIVITIES, client_updated_at: at, updated_at: at, created_at: at, deleted_at: null } as never]);
    await store.promoteSeeds();
    await store.flushWrites();
    expect(getSettings().displayName).toBe('Account');
    const after = (await store.outbox()).map((o) => o.key);
    expect(after.some((k) => k.startsWith('settings:') || k.startsWith('routine_versions:'))).toBe(false);
    expect(store.all('routine_versions').map((v) => v.id)).toEqual(['rv:acct']);
    // After the pull, edits sync normally.
    updateSettings({ displayName: 'Edited after sync' });
    await store.flushWrites();
    expect((await store.outbox()).some((o) => o.key === 'settings:main')).toBe(true);
  });
});
