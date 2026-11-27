// ДИМ service worker: app shell (network-first), OSM tiles (cache-first, capped), API never cached here (IndexedDB in app).
const SHELL = 'dym-shell-v1', TILES = 'dym-tiles-v1', MAX_TILES = 400;
self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['./', './index.html', './icon.svg', './manifest.webmanifest']))); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.pathname.includes('/api/')) return;
  if (u.hostname.endsWith('tile.openstreetmap.org')) {
    e.respondWith(caches.open(TILES).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const r = await fetch(e.request);
      if (r.ok || r.type === 'opaque') { c.put(e.request, r.clone()); c.keys().then((k) => k.length > MAX_TILES && c.delete(k[0])); }
      return r;
    }));
    return;
  }
  if (u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) caches.open(SHELL).then((c) => c.put(e.request, r.clone())); return r; })
    .catch(() => caches.match(e.request).then((h) => h || caches.match('./index.html'))));
});
