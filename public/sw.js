const SW_VERSION = '2026-12-09-v2';
const STATIC_CACHE = `elevn-static-${SW_VERSION}`;
const PUBLIC_CACHE = `elevn-public-${SW_VERSION}`;

const PRECACHE_PUBLIC_URLS = [
  '/offline',
  '/manifest.webmanifest',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/icons/icon-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/favicon.ico',
];

const PUBLIC_ASSET_SET = new Set(PRECACHE_PUBLIC_URLS);

const OFFLINE_EMERGENCY_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>ELEVN — Offline</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8f7ef; color: #193e32; display: grid; place-items: center; min-height: 100dvh; padding: 24px; }
    .card { max-width: 460px; width: 100%; background: #fffef8; border: 1px solid #d9dbce; border-radius: 12px; padding: 28px; }
    .eyebrow { font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #596451; margin-bottom: 8px; }
    h1 { font-size: 22px; margin: 0 0 10px; }
    p { font-size: 14px; line-height: 1.6; color: #47594a; margin: 0 0 18px; }
    a, button { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 10px 16px; border-radius: 6px; font-size: 14px; font-weight: 600; cursor: pointer; text-decoration: none; }
    button { background: #193e32; color: #f8f7ef; border: none; margin-right: 10px; }
    a { background: transparent; color: #193e32; border: 1px solid #afb7a4; }
  </style>
</head>
<body>
  <main class="card">
    <div class="eyebrow">ELEVN Connectivity</div>
    <h1>You are currently offline</h1>
    <p>ELEVN could not reach the server. No athlete data was fabricated or queued while disconnected.</p>
    <button type="button" onclick="window.location.reload()">Try Reconnecting</button>
    <a href="/">Dashboard</a>
  </main>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(PUBLIC_CACHE).then(async (cache) => {
      await Promise.all(
        PRECACHE_PUBLIC_URLS.map(async (url) => {
          try {
            const response = await fetch(new Request(url, { cache: 'reload', credentials: 'omit' }));
            if (response && response.ok && response.type === 'basic') {
              await cache.put(url, response);
            }
          } catch {
            // Skip individual optional precache failure cleanly so SW installation does not break app access
          }
        })
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key.startsWith('elevn-') && key !== STATIC_CACHE && key !== PUBLIC_CACHE) {
            return caches.delete(key);
          }
          return Promise.resolve(false);
        })
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'ELEVN_SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'ELEVN_CLEAR_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) =>
        Promise.all(
          keys.map((key) => (key.startsWith('elevn-') && key !== PUBLIC_CACHE ? caches.delete(key) : Promise.resolve(false)))
        )
      )
    );
  }
});

function isCacheablePublicAsset(url) {
  if (url.pathname.startsWith('/icons/')) return true;
  return PUBLIC_ASSET_SET.has(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept or cache API routes, downloads, RSC flight requests, or Next.js Server Actions.
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/_next/data/') ||
    url.searchParams.has('_rsc') ||
    request.headers.has('next-action') ||
    request.headers.has('rsc') ||
    request.headers.has('next-router-state-tree')
  ) {
    return;
  }

  // Document navigations: always network-first (live authenticated SSR) with clean offline page fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          const cachedOffline = await caches.match('/offline', { cacheName: PUBLIC_CACHE });
          if (cachedOffline) return cachedOffline;
          return new Response(OFFLINE_EMERGENCY_HTML, {
            status: 503,
            statusText: 'Service Unavailable',
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          });
        }
      })()
    );
    return;
  }

  // Only cache content-hashed immutable production Next.js assets; never cache unhashed dev bundles (webpack.js, main-app.js, app/**/page.js).
  const isHashedNextStaticAsset =
    url.pathname.startsWith('/_next/static/media/') ||
    /[.-][a-f0-9]{8,}\.(?:js|css)$/i.test(url.pathname);

  if (url.pathname.startsWith('/_next/static/') && isHashedNextStaticAsset) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request, { cacheName: STATIC_CACHE });
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
          const cache = await caches.open(STATIC_CACHE);
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })()
    );
    return;
  }

  // Public branding, manifest, icons, and offline shell asset: cache with background refresh.
  if (isCacheablePublicAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(PUBLIC_CACHE);
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === 'basic') {
              cache.put(request, response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => null);
        if (cached) return cached;
        const networkRes = await networkPromise;
        if (networkRes) return networkRes;
        return new Response('', { status: 503, statusText: 'Offline' });
      })()
    );
  }
});
