// Makes the app shell open without a network. Board data is not cached here: that lives
// in IndexedDB (Yjs), and API calls always go to the server.
const CACHE = 'mirro-shell-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('message', (e) => {
  // the page tells us which files it loaded before this worker took over
  if (e.data?.type === 'cache') e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(e.data.urls.map((u) => c.add(u)))));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  if (e.request.mode === 'navigate') {
    // always prefer the network, so a deploy is picked up on the next visit
    if (url.pathname.startsWith('/api') || url.pathname === '/health') return;
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            e.waitUntil(caches.open(CACHE).then((c) => c.put('/', copy)));
          }
          return res;
        })
        .catch(async () => (await caches.match('/')) ?? Response.error()),
    );
    return;
  }

  // file names in /assets contain a content hash, so a cached copy can never be out of date
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.match(e.request, { ignoreVary: true }).then((hit) => hit ?? fetch(e.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)));
        }
        return res;
      })),
    );
  }
});
