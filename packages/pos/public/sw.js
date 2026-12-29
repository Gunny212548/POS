// Auto-updating POS PWA Service Worker:
// - Precache core app shell on install so first-visit offline reload always succeeds.
// - Navigation (HTML): network-first, caching '/' ONLY for basic 200 text/html responses.
// - Static assets: allowlisted paths only, never caching API or authenticated/no-store responses.
const CACHE = 'pos-shell-v30';
const PRECACHE_URLS = ['/', '/logo.png', '/icon.svg', '/manifest.webmanifest'];
const STATIC_ASSET_RE = /^\/(assets\/.+|logo\.png|icon\.svg|manifest\.webmanifest)$/;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) =>
        Promise.allSettled(
          PRECACHE_URLS.map((u) =>
            fetch(u, { cache: 'reload' }).then((res) => {
              if (isCacheableResponse(res)) return c.put(u, res);
            }),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isCacheableResponse(res) {
  if (!res || !res.ok || res.type !== 'basic') return false;
  const cc = (res.headers.get('cache-control') || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private')) return false;
  return true;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (req.headers.has('authorization')) return;
  // Normalize repeated leading slashes so //api/... can never bypass /api/ exclusion
  const normalizedPath = url.pathname.replace(/^\/+/, '/');
  if (normalizedPath.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (isCacheableResponse(res) && ct.includes('text/html')) {
            const copy = res.clone();
            e.waitUntil(caches.open(CACHE).then((c) => c.put('/', copy)));
          }
          return res;
        })
        .catch(async () => (await caches.match('/')) || new Response('Offline', { status: 503 })),
    );
    return;
  }

  // Only cache explicitly allowlisted static assets (prevents cache poisoning & unbounded growth)
  if (!STATIC_ASSET_RE.test(normalizedPath)) return;
  const cacheKey = url.origin + normalizedPath;

  e.respondWith(
    caches.match(cacheKey).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (isCacheableResponse(res)) {
            const copy = res.clone();
            e.waitUntil(caches.open(CACHE).then((c) => c.put(cacheKey, copy)));
          }
          return res;
        })
        .catch(() => cached || new Response('Offline', { status: 503 }));
      return cached ?? network;
    }),
  );
});
