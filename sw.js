// Versioned Offline-First Service Worker (GitHub Pages subpath-safe & scope-isolated).
// Never touches localStorage; caches only static app shell assets relative to registration.scope.
// App shell (index.html + JS/CSS) is served consistently Cache-First from a single versioned cache;
// updates are delivered by bumping CACHE_SCHEMA_VERSION (new SW install → fresh precache).

const CACHE_SCHEMA_VERSION = 'v1.2.1';
const CACHE_VERSION_PATTERN = /^v\d+(\.\d+)*$/;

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
  './js/app.js',
  './js/domain/accounts.js',
  './js/domain/analytics.js',
  './js/domain/budget.js',
  './js/domain/finance.js',
  './js/domain/mbank-review.js',
  './js/domain/transactions.js',
  './js/io/import-export.js',
  './js/io/mbank-workbook.js',
  './js/io/mbank-worker.js',
  './js/platform/android.js',
  './js/platform/runtime.js',
  './js/platform/storage.js',
  './js/sheets/account-sheets.js',
  './js/sheets/import-export-sheets.js',
  './js/sheets/planning-sheets.js',
  './js/sheets/transaction-sheets.js',
  './js/ui/charts.js',
  './js/ui/components.js',
  './js/ui/store.js',
  './js/views/analytics.js',
  './js/views/home.js',
  './js/views/onboarding.js',
  './js/views/planning.js',
  './js/views/settings.js',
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

// Bypass the browser HTTP cache during precache so the new version is fetched consistently.
// In environments without a Request constructor (e.g. Node VM tests) fall back to plain URL strings.
function buildPrecacheRequests() {
  const urls = resolveScopeUrls();
  if (typeof Request === 'undefined') return urls;
  return urls.map((href) => new Request(href, { cache: 'reload' }));
}

function getRootNoSlash(scopeUrl) {
  return scopeUrl.pathname.length > 1 && scopeUrl.pathname.endsWith('/')
    ? scopeUrl.pathname.slice(0, -1)
    : scopeUrl.pathname;
}

function isCanonicalAppShellUrl(url, scopeUrl) {
  const indexUrl = new URL('./index.html', scopeUrl);
  return (
    url.pathname === scopeUrl.pathname
    || url.pathname === getRootNoSlash(scopeUrl)
    || url.pathname === indexUrl.pathname
  );
}

function isHtmlResponse(resp) {
  const contentType = (resp?.headers?.get('content-type') || '').toLowerCase();
  return contentType.includes('text/html');
}

function isOwnedStaleCache(key, prefix, currentName) {
  return (
    typeof key === 'string'
    && key.startsWith(prefix)
    && CACHE_VERSION_PATTERN.test(key.slice(prefix.length))
    && key !== currentName
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(getCacheName()).then((cache) => cache.addAll(buildPrecacheRequests())),
  );
});

self.addEventListener('activate', (event) => {
  const prefix = getScopePrefix();
  const currentName = getCacheName();
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => isOwnedStaleCache(key, prefix, currentName))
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
  const rootNoSlash = getRootNoSlash(scopeUrl);
  if (!url.pathname.startsWith(scopeUrl.pathname) && url.pathname !== rootNoSlash) return;

  const cacheName = getCacheName();

  if (req.mode === 'navigate' && isCanonicalAppShellUrl(url, scopeUrl)) {
    const indexKey = new URL('./index.html', scopeUrl).href;
    const rootKey = new URL('./', scopeUrl).href;
    event.respondWith(
      caches.open(cacheName).then((cache) =>
        cache.match(indexKey)
          .then((cached) => cached || cache.match(rootKey))
          .then((cached) => {
            // Consistent Cache-First: never overwrite the cached shell in this cache version,
            // so index.html always matches the cache-first JS/CSS modules.
            if (cached) return cached;
            return fetch(indexKey, { cache: 'no-cache' })
              .then((resp) => {
                if (resp && resp.ok && resp.type === 'basic' && isHtmlResponse(resp)) {
                  const copy = resp.clone();
                  event.waitUntil(cache.put(indexKey, copy).catch(() => {}));
                }
                return resp;
              })
              .catch(() => Response.error());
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
          .catch(() => Response.error());
      }),
    ),
  );
});
