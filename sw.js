// Offline support.
// Every release has its own cache, filled completely before it is used, so
// the app never runs with a mix of old and new files. Change VERSION (and the
// same value in js/version.js) with every release.
const VERSION = '2.2.0';
const CACHE = 'eyetest-' + VERSION;
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icon-180.png',
  'icon-512.png',
  'css/app.css',
  'js/acuity.js',
  'js/app.js',
  'js/glyphs.js',
  'js/report.js',
  'js/staircase.js',
  'js/store.js',
  'js/version.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  event.respondWith(
    caches.open(CACHE)
      .then((cache) => cache.match(request, { ignoreSearch: true }))
      .then((cached) => cached || fetch(request))
  );
});
