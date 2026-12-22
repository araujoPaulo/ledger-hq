import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// The production policy, read from the Caddy file that serves it so preview (and
// therefore every e2e test) cannot drift from it.
function productionCsp(): string {
  const caddy = readFileSync(new URL('../../docker/app.caddy', import.meta.url), 'utf8')
  const policy = /^\s*Content-Security-Policy "([^"]+)"/m.exec(caddy)?.[1]
  if (!policy) throw new Error('Content-Security-Policy not found in docker/app.caddy')
  return policy
}

export default defineConfig(({ isPreview }) => ({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon-192.png', 'icon-512.png', 'icon-maskable.png'],
      manifest: {
        name: 'Ledger HQ',
        short_name: 'Ledger HQ',
        lang: 'pt-PT',
        dir: 'ltr',
        start_url: '/',
        display: 'standalone',
        background_color: '#f8fafc',
        theme_color: '#0f172a',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,woff2,png,svg}'],
        // ExcelJS is larger than the rest of the app and only the import pages load it, online.
        globIgnores: ['**/exceljs*.js'],
        navigateFallback: '/index.html',
        // Without this, Workbox's own NavigationRoute (registered ahead of
        // every rule below, and matching before them regardless of array
        // order, since Workbox special-cases navigation requests) answers
        // ANY `mode === 'navigate'` request — including a receipt URL under
        // `/api/v1/...` — from the precached app shell. That is exactly
        // what "open in new tab" on a receipt link does on a phone when
        // `<a download>` doesn't save: the natural fallback gesture, and it
        // would silently hand back index.html saved as "recibo.pdf".
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // This one read has its own IndexedDB-backed offline fallback
            // (resolveEnvelope in vault/unlock.ts) that the generic
            // NetworkFirst cache below would otherwise shadow: NetworkFirst
            // resolves *successfully* from a stale cache entry when offline,
            // so the fallback's catch-based offline detection never fires.
            // NetworkOnly makes an offline fetch to this URL genuinely
            // reject instead. Must stay ahead of the generic NetworkFirst
            // rule below — Workbox's router matches routes in array order,
            // first match wins.
            urlPattern: ({ url, request }) =>
              url.pathname === '/api/v1/auth/vault-envelope' && request.method === 'GET',
            handler: 'NetworkOnly' as const,
          },
          {
            // `apps/web/src/search/api.ts` makes a distinct URL per
            // debounced keystroke prefix, so the generic `api-reads` rule
            // below would otherwise cache roughly one entry per keystroke —
            // LRU-evicting the client-register reads the offline story
            // depends on (its `maxEntries: 200` is sized for that register,
            // not for a search session), and writing client names and
            // charge descriptions into Cache Storage per prefix along the
            // way. Must stay ahead of the generic rule — Workbox's router
            // matches routes in array order, first match wins — same
            // reason the vault-envelope rule above is ordered first.
            urlPattern: ({ url }) => url.pathname === '/api/v1/search',
            handler: 'NetworkOnly' as const,
          },
          {
            // A downloaded receipt must never land in `api-reads`. That
            // cache holds plaintext in Cache Storage for 24 hours on every
            // device that opens one — the gap docs/security-model.md
            // already names for the client register; there is no reason to
            // widen it to document images. Same ordering rule as above:
            // Workbox matches in array order, first match wins, so this
            // must stay ahead of the generic NetworkFirst rule.
            //
            // The *list* route deliberately stays on NetworkFirst:
            // filenames and sizes are metadata of the kind already cached.
            urlPattern: ({ url, request }) =>
              /^\/api\/v1\/obligations\/[^/]+\/attachments\/[^/]+$/.test(url.pathname) && request.method === 'GET',
            handler: 'NetworkOnly' as const,
          },
          {
            // Same reason and same ordering constraint as the receipts rule above.
            // The list route stays on NetworkFirst: names and dates are metadata of the kind already cached.
            urlPattern: ({ url, request }) =>
              /^\/api\/v1\/clients\/[^/]+\/fiscal-profile\/activity-documents\/[^/]+$/.test(url.pathname) &&
              request.method === 'GET',
            handler: 'NetworkOnly' as const,
          },
          {
            // Reads degrade to the last known state, clearly marked as stale.
            urlPattern: ({ url, request }) =>
              url.pathname.startsWith('/api/v1') && request.method === 'GET',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-reads',
              networkTimeoutSeconds: 5,
              // This cache holds the complete client register in plaintext
              // (names, tax IDs, dates of birth, notes, ...) in the
              // browser's Cache Storage — there is no vault/encryption
              // layer over it (see docs/security-model.md). 24 hours still
              // covers the "see yesterday's state while offline" goal
              // without leaving a week of PII sitting on a lost device.
              expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 },
            },
          },
          // Writes fail loudly rather than pretending to succeed. Workbox's
          // Route binds to exactly one HTTP method (workbox-routing's
          // `HTTPMethod` is a single-value union, not an array), so each
          // write verb needs its own entry to actually be intercepted —
          // a single rule with no `method` defaults to 'GET' and would
          // silently never match a write.
          ...(['POST', 'PUT', 'PATCH', 'DELETE'] as const).map((method) => ({
            urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/api/v1'),
            handler: 'NetworkOnly' as const,
            method,
          })),
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:3000', changeOrigin: true } },
  },
  // The brief's `webServer` entry runs `vite preview`, not `vite dev` — and
  // `server.proxy` above has no effect there, since `preview` is a distinct
  // server with its own config block. Without this, the e2e suite's API
  // calls would 404 against the static preview server instead of reaching
  // the API.
  preview: {
    port: 4173,
    proxy: { '/api': { target: 'http://localhost:3000', changeOrigin: true } },
    // Only when previewing: the image build (docker/Dockerfile.web) does not copy docker/app.caddy.
    headers: isPreview ? { 'Content-Security-Policy': productionCsp() } : {},
  },
}))
