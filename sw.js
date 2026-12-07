// Versioned Offline-First Service Worker (GitHub Pages subpath-safe).
// Never touches localStorage; caches only static app shell assets relative to registration.scope.

const CACHE_VERSION = 'pf-cache-v1.0.5';

const PRECACHE_PATHS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/finance.js',
  './js/storage.js',
  './js/accounts.js',
  './js/transactions.js',
  './js/budget.js',
  './js/analytics.js',
  './js/charts.js',
  './js/import-export.js',
  './js/mbank-workbook.js',
  './js/mbank-worker.js',
  './vendor/xlsx.full.min.js',
  './js/ui.js',
  './js/app.js',
  './js/android.js',
  './icons/ledger-v2-favicon.svg',
  './icons/ledger-v2-icon-192.png',
  './icons/ledger-v2-icon-512.png',
  './icons/ledger-v2-icon-maskable-512.png',
  './icons/ledger-v2-apple-touch-icon.png',
];

function resolveScopeUrls() {
  const scope = self.registration.scope;
  return PRECACHE_PATHS.map((rel) => new URL(rel, scope).href);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(resolveScopeUrls())),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('pf-cache-') && key !== CACHE_VERSION)
          .map((key) => caches.delete(key)),
      ),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const scopeUrl = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scopeUrl.pathname)) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match(new URL('./index.html', self.registration.scope).href).then((cached) => {
        const networkFetch = fetch(req)
          .then((resp) => {
            if (resp && resp.ok) {
              const copy = resp.clone();
              caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
            }
            return resp;
          })
          .catch(() => cached);
        return cached || networkFetch;
      }),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
        }
        return resp;
      });
    }),
  );
});
