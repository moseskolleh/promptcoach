/* EcoPrompt Coach — Offline Service Worker (PLAN.md Step 38)
 *
 * All model catalogs and precomputed coefficients live inside
 * vendor/core.bundle.js, so pre-caching the app shell makes the entire
 * Coach, Compare, Model Explorer, Library, Share Target, and Team Rollup
 * work 100% offline in airplane mode with zero network telemetry.
 *
 * CACHE_NAME is a hash of every file under apps/web, written by
 * scripts/sync-sw.js (`npm run sync`): any change to the app changes the
 * name, so visitors get the new version instead of a stale cache.
 * Don't edit it by hand; `npm run check` fails when it is stale.
 */
'use strict';

const CACHE_NAME = 'ecoprompt-pwa-010831ebd57f';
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

/** The page an offline visit to the playground gets: plain, self-contained. */
function playgroundOffline(appPath) {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="dark light">
<title>The playground needs a connection · EcoPrompt Coach</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; box-sizing: border-box;
    font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; background: #000; color: #e8eae4; }
  main { max-width: 34rem; }
  h1 { font: 500 1.7rem/1.2 Georgia, serif; margin: 0 0 12px; }
  p { margin: 0 0 14px; color: #b5bbae; }
  a { color: #7cfc00; }
  @media (prefers-color-scheme: light) {
    body { background: #f4f6f0; color: #161914; }
    p { color: #4a5245; }
    a { color: #1a7a1a; }
  }
</style>
</head>
<body>
<main>
  <h1>The playground needs a connection</h1>
  <p>The extension playground isn’t saved for offline use, so it opens only when you’re online.</p>
  <p>Everything else works offline: the coach, Compare, Models, your Library and Teams.</p>
  <p><a href="${appPath}">Back to EcoPrompt Coach</a></p>
</main>
</body>
</html>`;
  return new Response(html, {
    status: 503,
    statusText: 'Offline',
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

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
  const scopePath = new URL(self.registration.scope).pathname;
  // The extension playground is deployed beside the app at /demo/ but is
  // not part of it: leave it to the network so it never goes stale. Offline,
  // opening it gets a short page that says so, not the browser's error.
  if (reqUrl.pathname.startsWith(`${scopePath}demo/`)) {
    if (event.request.mode === 'navigate') {
      event.respondWith(fetch(event.request).catch(() => playgroundOffline(scopePath)));
    }
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const exact = await cache.match(event.request);
      if (exact) return exact;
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
