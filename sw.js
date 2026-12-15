// Versioned Offline-First Service Worker (GitHub Pages subpath-safe & scope-isolated).
// Never touches localStorage; caches only static app shell assets relative to registration.scope.

const CACHE_SCHEMA_VERSION = 'v1.1.0';

function getScopePrefix() {
  const scopePath = new URL(self.registration.scope).pathname;
  const normalized = scopePath.replace(/^\/+|\/+$/g, '') || 'root';
  return `pf-cache-${encodeURIComponent(normalized)}-`;
}

function getCacheName() {
  return `${getScopePrefix()}${CACHE_SCHEMA_VERSION}`;
}

const PRECACHE_PATHS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/finance.js',
  './js/storage.js',
  './js/android.js',
  './js/platform.js',
  './js/store.js',
  './js/accounts.js',
  './js/transactions.js',
  './js/budget.js',
  './js/analytics.js',
  './js/charts.js',
  './js/import-export.js',
  './js/mbank-workbook.js',
  './js/mbank-worker.js',
  './js/ui.js',
  './js/app.js',
  './js/views/onboarding.js',
  './js/views/home.js',
  './js/views/analytics.js',
  './js/views/planning.js',
  './js/views/settings.js',
  './js/sheets/account-sheets.js',
  './js/sheets/transaction-sheets.js',
  './js/sheets/planning-sheets.js',
  './js/sheets/import-export-sheets.js',
  './vendor/xlsx.full.min.js',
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

function isCanonicalAppShellUrl(url, scopeUrl) {
  const indexUrl = new URL('./index.html', scopeUrl);
  const rootNoSlash = scopeUrl.pathname.length > 1 && scopeUrl.pathname.endsWith('/')
    ? scopeUrl.pathname.slice(0, -1)
    : scopeUrl.pathname;
  return (
    url.pathname === scopeUrl.pathname
    || url.pathname === rootNoSlash
    || url.pathname === indexUrl.pathname
  );
}

function isHtmlResponse(resp) {
  const contentType = (resp?.headers?.get('content-type') || '').toLowerCase();
  return contentType.includes('text/html');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(getCacheName()).then((cache) => cache.addAll(resolveScopeUrls())),
  );
});

self.addEventListener('activate', (event) => {
  const prefix = getScopePrefix();
  const currentName = getCacheName();
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith(prefix) && key !== currentName)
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

  const cacheName = getCacheName();

  if (req.mode === 'navigate' && isCanonicalAppShellUrl(url, scopeUrl)) {
    const indexKey = new URL('./index.html', scopeUrl).href;
    event.respondWith(
      caches.open(cacheName).then((cache) =>
        cache.match(indexKey).then((cached) => {
          const networkFetch = fetch(indexKey, { cache: 'no-cache' })
            .then((resp) => {
              if (resp && resp.ok && resp.type === 'basic' && isHtmlResponse(resp)) {
                const copy = resp.clone();
                event.waitUntil(cache.put(indexKey, copy).catch(() => {}));
              }
              return resp;
            })
            .catch(() => cached || Response.error());
          if (cached) {
            event.waitUntil(networkFetch.catch(() => {}));
            return cached;
          }
          return networkFetch;
        }),
      ),
    );
    return;
  }

  event.respondWith(
    caches.open(cacheName).then((cache) =>
      cache.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((resp) => {
            if (resp && resp.ok && resp.type === 'basic') {
              const copy = resp.clone();
              event.waitUntil(cache.put(req, copy).catch(() => {}));
            }
            return resp;
          })
          .catch(() => cached || Response.error());
      }),
    ),
  );
});
