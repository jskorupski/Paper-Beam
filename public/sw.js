/* ==========================================================================
   Paperbeam Creative Studio — Offline-First Service Worker (COPPA-ZERO-NET-01)
   ========================================================================== */

const CACHE_VERSION = 'paperbeam-v0.1.0';
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const RUNTIME_CACHE = `${CACHE_VERSION}-runtime`;
const IS_LAN_DEV = self.location.port === '8443';

const APP_SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/early-install.js',
  '/favicon.ico',
  '/favicon-32x32.png',
  '/favicon-48x48.png',
  '/icon.svg',
  '/icon-maskable.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/fonts/fraunces-latin-var.woff2',
  '/fonts/plus-jakarta-sans-latin-var.woff2',
];

const CRITICAL_SHELL_URLS = new Set([
  '/',
  '/manifest.webmanifest',
  '/early-install.js',
  '/fonts/fraunces-latin-var.woff2',
  '/fonts/plus-jakarta-sans-latin-var.woff2',
]);

function isCriticalShellUrl(url) {
  return CRITICAL_SHELL_URLS.has(url) || url.startsWith('/assets/');
}

/**
 * Strips `redirected: true` before serving a cached navigation response so Chromium/Android WebAPK
 * never flashes `ERR_FAILED` on startup.
 */
async function stripRedirectFlag(response) {
  if (!response?.redirected) {
    return response;
  }
  const body = await response.clone().arrayBuffer();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

self.addEventListener('install', (event) => {
  if (IS_LAN_DEV) {
    event.waitUntil(self.skipWaiting());
    return;
  }
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);

      await Promise.all(
        APP_SHELL_URLS.map(async (url) => {
          const isCritical = isCriticalShellUrl(url);
          try {
            const res = await fetch(url, { cache: 'no-cache' });
            if (!res?.ok) {
              if (isCritical) {
                throw new Error(
                  `Critical app shell fetch failed (${url}: ${res ? res.status : 'no response'})`
                );
              }
              return;
            }
            const cleanRes = await stripRedirectFlag(res);
            await cache.put(url, cleanRes);
          } catch (err) {
            if (isCritical) throw err;
          }
        })
      );

      const indexRes = await cache.match('/');
      if (!indexRes) {
        throw new Error('Critical app shell HTML missing from cache');
      }
      const html = await indexRes.clone().text();
      const assetMatches = html.match(/\/assets\/[^"'\s>]+/g) || [];
      const uniqueAssets = [...new Set(assetMatches)];
      if (uniqueAssets.length > 0) {
        await Promise.all(
          uniqueAssets.map(async (url) => {
            if (await cache.match(url)) {
              return;
            }
            const res = await fetch(url, { cache: 'no-cache' });
            if (!res?.ok) {
              throw new Error(
                `Critical hashed asset fetch failed (${url}: ${res ? res.status : 'no response'})`
              );
            }
            const cleanRes = await stripRedirectFlag(res);
            await cache.put(url, cleanRes);
          })
        );
      }

      // Only skipWaiting automatically on initial install; never interrupt active child strokes!
      if (!self.registration.active) {
        await self.skipWaiting();
      }
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (IS_LAN_DEV || (key !== SHELL_CACHE && key !== RUNTIME_CACHE)) {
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
  if (event.data && event.data.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('fetch', (event) => {
  if (IS_LAN_DEV) return;
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname === '/version.json' ||
    url.pathname === '/sitemap.xml' ||
    url.pathname === '/robots.txt' ||
    url.pathname.startsWith('/cdn-cgi/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/node_modules/')
  ) {
    return;
  }

  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        const cachedRoot = await shellCache.match('/');
        if (cachedRoot) {
          return stripRedirectFlag(cachedRoot);
        }

        const networkResponse = await fetch(request)
          .then(async (response) => {
            if (response?.ok) {
              const cleanResponse = await stripRedirectFlag(response);
              await shellCache.put('/', cleanResponse.clone());
              return cleanResponse;
            }
            return response;
          })
          .catch(() => null);

        if (networkResponse) return stripRedirectFlag(networkResponse);

        const anyCachedShell = (await caches.match('/')) || (await caches.match('/index.html'));
        if (anyCachedShell) {
          return stripRedirectFlag(anyCachedShell);
        }

        return new Response('Offline - Paperbeam Studio Shell', {
          status: 503,
          headers: { 'Content-Type': 'text/plain' },
        });
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) {
        return stripRedirectFlag(cached);
      }

      try {
        const response = await fetch(request);
        if (response?.ok && response.type === 'basic') {
          const cleanResponse = await stripRedirectFlag(response);
          const targetCacheName = APP_SHELL_URLS.includes(url.pathname) ? SHELL_CACHE : RUNTIME_CACHE;
          const cache = await caches.open(targetCacheName);
          await cache.put(request, cleanResponse.clone());
          return cleanResponse;
        }
        return response;
      } catch {
        const fallback = await caches.match(url.pathname);
        if (fallback) return stripRedirectFlag(fallback);
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })()
  );
});
