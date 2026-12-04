const ACTIVE_CACHE_PREFIX = 'mira-v3-';

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    const staleCacheNames = cacheNames.filter((name) => name.startsWith('mira-') && !name.startsWith(ACTIVE_CACHE_PREFIX));
    await Promise.all(staleCacheNames.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});
