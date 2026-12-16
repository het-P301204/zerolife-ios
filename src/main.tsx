import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { store } from './data/store';
import { backendConfigured, initAuth, openPartitionFor, syncNow, installSyncTriggers } from './data/backend';
import { seedDefaults, applyRecurring } from './data/actions';
import { requestPersistence } from './data/db';
import { App } from './App';

/**
 * Email-confirmation and recovery links put tokens in the URL fragment. The app does not consume them
 * (sign-in is by password), so remove them before anything else can read, log or share the URL.
 */
function stripAuthFragment() {
  if (/(?:^|[#&?])(access_token|refresh_token|provider_token|token_hash|error_description)=/.test(location.hash)) {
    history.replaceState(null, '', `${location.pathname}${location.search}#/home`);
  }
}

async function boot() {
  stripAuthFragment();
  let userId: string | null = null;
  if (backendConfigured) {
    try {
      userId = await initAuth(async (s, prev) => {
        // A sign-out we did not start (the server rejected the refresh token) drops the old partition if fully synced.
        await openPartitionFor(s?.user.id ?? null, { dropPrevious: !s && Boolean(prev) });
        store.setStatus({ signedIn: Boolean(s) });
        if (s) await syncNow();
        seedDefaults({ localOnly: Boolean(s) && !(await store.meta('pullCursor')) });
      });
    } catch (e) {
      console.warn('[zerolife] auth init failed; continuing offline', e);
    }
  }
  await openPartitionFor(userId);
  store.setStatus({ configured: backendConfigured, signedIn: Boolean(userId), online: navigator.onLine });
  // Pull before seeding so a new device never shadows real data with defaults.
  if (userId && navigator.onLine) await Promise.race([syncNow(), new Promise((r) => setTimeout(r, 4000))]);
  // Signed in but never pulled (new device, offline first launch, slow first sync): show defaults
  // locally without queueing them, so they can never overwrite the account's real data (D-01).
  seedDefaults({ localOnly: Boolean(userId) && !(await store.meta('pullCursor')) });
  applyRecurring();
  installSyncTriggers();
  void requestPersistence();

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
