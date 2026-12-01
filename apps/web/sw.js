/* EcoPrompt Coach — Offline Service Worker (PLAN.md Step 38)
 *
 * All model catalogs and precomputed coefficients live inside
 * vendor/core.bundle.js, so pre-caching the app shell makes the entire
 * Coach, Compare, Model Explorer, Library, Share Target, and Team Rollup
 * work 100% offline in airplane mode with zero network telemetry.
 */
'use strict';

const CACHE_NAME = 'ecoprompt-pwa-v2.2.1';
const PRECACHE_URLS = [
  './',
  './index.html',
  './privacy.html',
  './styles.css',
  './theme-init.js',
  './app.js',
  './favicon.svg',
  './manifest.webmanifest',
  './vendor/core.bundle.js',
  './fonts/newsreader-latin-500.woff2',
  './fonts/newsreader-italic-400.woff2',
  './fonts/inter-latin.woff2',
  './fonts/ibm-plex-mono-latin-400.woff2'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith('ecoprompt-pwa-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const exact = await cache.match(event.request);
      if (exact) return exact;
      const scopePath = new URL(self.registration.scope).pathname;
      const isAppRoot = reqUrl.pathname === scopePath || reqUrl.pathname === `${scopePath}index.html`;
      if (event.request.mode === 'navigate' && isAppRoot) {
        const shell = (await cache.match('./index.html')) || (await cache.match('./'));
        if (shell) return shell;
      }
      const response = await fetch(event.request);
      if (response && response.ok) {
        cache.put(event.request, response.clone());
      }
      return response;
    })
  );
});
