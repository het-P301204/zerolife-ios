import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * Pin the page's Content-Security-Policy to this build's own Supabase project. The static hosting
 * headers allow https://*.supabase.co (they cannot know the project); browsers enforce both policies,
 * so the narrower meta policy wins and no other Supabase project can be contacted.
 */
function pinSupabaseCsp(supabaseUrl: string | undefined): Plugin {
  let origin: string | null = null;
  try {
    const u = new URL(supabaseUrl ?? '');
    if (u.protocol === 'https:') origin = u.origin;
  } catch {
    origin = null;
  }
  return {
    name: 'zerolife-pin-supabase-csp',
    transformIndexHtml(html) {
      return origin ? html.replace(/https:\/\/\*\.supabase\.co/g, origin) : html;
    },
  };
}

export default defineConfig(({ mode }) => ({
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [
    react(),
    pinSupabaseCsp(loadEnv(mode, process.cwd(), 'VITE_').VITE_SUPABASE_URL),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icons/*.png', 'icons/*.svg', 'splash/*.png', 'widget/*.json', 'widget/*.js'],
      manifest: {
        id: '/',
        name: 'ZeroLife',
        short_name: 'ZeroLife',
        description: 'Become 1% better every day.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#110E19',
        theme_color: '#110E19',
        categories: ['lifestyle', 'productivity', 'health'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Public, static assets only. Authenticated API responses are never cached by the service worker.
        globPatterns: ['**/*.{js,css,html,svg,png,webp,woff2,json}'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/widget\//],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === 'https://covers.openlibrary.org',
            handler: 'CacheFirst',
            options: {
              cacheName: 'zl-public-covers',
              expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 90 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  build: {
    target: ['es2022', 'safari16'],
    cssTarget: ['safari16'],
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@supabase')) return 'supabase';
          if (id.includes('src/content/gita')) return 'gita';
          if (id.includes('src/content/quotes')) return 'quotes';
          return undefined;
        },
      },
    },
  },
  server: { port: 5173 },
}));
