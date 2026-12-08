
const CACHE_NAME = 'finanzas-cache-v7';

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './main.js',
  './firebase.js',
  './transactions-service.js',
  './accounts-service.js',
  './core-utils.js',
  './categories.js',
  './app/state.js',
  './app/dom.js',
  './app/notify.js',
  './app/balances.js',
  './app/selectors.js',
  './app/data-window.js',
  './features/auth-ui.js',
  './features/backup.js',
  './features/maintenance.js',
  './features/merchants.js',
  './features/ocr-parser.js',
  './features/shortcut-token.js',
  './features/shortcuts.js',
  './features/statistics.js',
  './manifest.webmanifest',
  './apple-touch-icon.png',
  './assets/icon-192.png',
  './icon-512.png',
  './Logo.png',
  'https://cdn.jsdelivr.net/npm/chart.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)).then(self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then(cacheNames =>
        Promise.all(
          cacheNames
            .filter(cacheName => cacheName !== CACHE_NAME)
            .map(cacheName => caches.delete(cacheName))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  e.respondWith(
    caches.match(request).then(cached => {
      const fetchPromise = fetch(request).then(networkResponse => {
        if (networkResponse && networkResponse.status === 200 && request.url.startsWith(self.location.origin)) {
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return networkResponse;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
