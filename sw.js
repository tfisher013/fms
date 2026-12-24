// Keeps a copy of the app on the phone so it opens without a connection.
// Change the version whenever any file in this folder changes.
const CACHE = 'fms-sync-test-1';
const FILES = ['./', 'app.js', 'vendor/jsQR.js', 'manifest.webmanifest', 'icon.png'];

self.addEventListener('install', e => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  await self.skipWaiting();
})()));

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const name of await caches.keys()) {
    if (name.startsWith('fms-sync-test-') && name !== CACHE) await caches.delete(name);
  }
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => (await (await caches.open(CACHE)).match(e.request, { ignoreSearch: true })) ?? fetch(e.request))());
});
