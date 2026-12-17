/* ==========================================================================
   PaperBeam Creative Studio — Offline-First Service Worker (COPPA-ZERO-NET-01)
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

function getPathnameFromUrl(urlOrRequest) {
  const raw = typeof urlOrRequest === 'string' ? urlOrRequest : urlOrRequest?.url;
  if (!raw) return '';
  try {
    return new URL(raw, self.location.origin).pathname;
  } catch {
    return raw;
  }
}

function isValidResponseForPath(pathOrUrl, response) {
  if (!response?.ok) return false;
  const pathname = getPathnameFromUrl(pathOrUrl).toLowerCase();
  const ct = (response.headers?.get('content-type') || '').toLowerCase();
  if (pathname === '/' || pathname === '/index.html') {
    return ct.includes('text/html');
  }
  if (pathname.endsWith('.js') || pathname.endsWith('.mjs')) {
    return (ct.includes('javascript') || ct.includes('ecmascript')) && !ct.includes('text/html');
  }
  if (pathname.endsWith('.css')) {
    return ct.includes('text/css') && !ct.includes('text/html');
  }
  if (pathname.endsWith('.json') || pathname.endsWith('.webmanifest')) {
    return (ct.includes('json') || ct.includes('manifest')) && !ct.includes('text/html');
  }
  if (pathname.endsWith('.svg')) {
    return ct.includes('svg') && !ct.includes('text/html');
  }
  if (
    pathname.endsWith('.png') ||
    pathname.endsWith('.ico') ||
    pathname.endsWith('.jpg') ||
    pathname.endsWith('.jpeg') ||
    pathname.endsWith('.webp')
  ) {
    return ct.includes('image/') && !ct.includes('text/html');
  }
  return !ct.includes('text/html');
}

async function hasPoisonedPreviousShellCache() {
  try {
    const keys = await caches.keys();
    for (const key of keys) {
      if (key !== SHELL_CACHE && key.endsWith('-shell')) {
        const prevCache = await caches.open(key);
        const prevKeys = await prevCache.keys();
        if (prevKeys.length === 0) continue;
        const prevIndex = await prevCache.match('/');
        if (!isValidResponseForPath('/', prevIndex)) {
          return true;
        }
        const prevHtml = await prevIndex.clone().text();
        const prevAssets = [...new Set(prevHtml.match(/\/assets\/[^"'\s>]+/g) || [])];
        for (const assetUrl of prevAssets) {
          const prevAsset = await prevCache.match(assetUrl);
          if (!isValidResponseForPath(assetUrl, prevAsset)) {
            return true;
          }
        }
      }
      if (key !== RUNTIME_CACHE && key.endsWith('-runtime')) {
        const prevRuntime = await caches.open(key);
        const reqs = await prevRuntime.keys();
        for (const req of reqs) {
          const pathname = getPathnameFromUrl(req.url);
          if (!pathname.startsWith('/assets/')) continue;
          const cached = await prevRuntime.match(req);
          if (!isValidResponseForPath(pathname, cached)) {
            return true;
          }
        }
      }
    }
  } catch {
    return true;
  }
  return false;
}

async function matchValidFromVersionedCaches(requestOrUrl) {
  const pathname = getPathnameFromUrl(requestOrUrl);
  for (const cacheName of [SHELL_CACHE, RUNTIME_CACHE]) {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(requestOrUrl);
    if (!cached) continue;
    if (isValidResponseForPath(pathname, cached)) {
      return cached;
    }
    await cache.delete(requestOrUrl);
  }
  return null;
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
      try {
        const cache = await caches.open(SHELL_CACHE);

        await Promise.all(
          APP_SHELL_URLS.map(async (url) => {
            const isCritical = isCriticalShellUrl(url);
            try {
              const res = await fetch(url, { cache: isCritical ? 'reload' : 'no-cache' });
              if (!isValidResponseForPath(url, res)) {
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
        if (!isValidResponseForPath('/', indexRes)) {
          throw new Error('Critical app shell HTML missing or invalid in cache');
        }
        const html = await indexRes.clone().text();
        if (!html.includes('id="app-shell"')) {
          throw new Error('Critical app shell HTML missing #app-shell root');
        }
        const assetMatches = html.match(/\/assets\/[^"'\s>]+/g) || [];
        const uniqueAssets = [...new Set(assetMatches)];
        const expectedAssets = APP_SHELL_URLS.filter((u) => u.startsWith('/assets/'));
        if (expectedAssets.length > 0) {
          const assetSet = new Set(uniqueAssets);
          for (const expectedAsset of expectedAssets) {
            if (!assetSet.has(expectedAsset)) {
              throw new Error(`App shell HTML asset skew detected (missing ${expectedAsset})`);
            }
          }
        }
        if (uniqueAssets.length > 0) {
          await Promise.all(
            uniqueAssets.map(async (url) => {
              const existing = await cache.match(url);
              if (isValidResponseForPath(url, existing)) {
                return;
              }
              const res = await fetch(url, { cache: 'reload' });
              if (!isValidResponseForPath(url, res)) {
                throw new Error(
                  `Critical hashed asset fetch failed (${url}: ${res ? res.status : 'no response'})`
                );
              }
              const cleanRes = await stripRedirectFlag(res);
              await cache.put(url, cleanRes);
            })
          );
        }

        // Only skipWaiting automatically on initial install or to heal a poisoned shell cache!
        if (!self.registration.active || (await hasPoisonedPreviousShellCache())) {
          await self.skipWaiting();
        }
      } catch (err) {
        await caches.delete(SHELL_CACHE).catch(() => undefined);
        throw err;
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
          if (isValidResponseForPath('/', cachedRoot)) {
            return stripRedirectFlag(cachedRoot);
          }
          await shellCache.delete('/');
        }

        const networkResponse = await fetch(request)
          .then(async (response) => {
            if (isValidResponseForPath('/', response)) {
              const cleanResponse = await stripRedirectFlag(response);
              await shellCache.put('/', cleanResponse.clone());
              return cleanResponse;
            }
            return response;
          })
          .catch(() => null);

        if (networkResponse) return stripRedirectFlag(networkResponse);

        const anyCachedShell = (await caches.match('/')) || (await caches.match('/index.html'));
        if (isValidResponseForPath('/', anyCachedShell)) {
          return stripRedirectFlag(anyCachedShell);
        }

        return new Response('Offline - PaperBeam Studio Shell', {
          status: 503,
          headers: { 'Content-Type': 'text/plain' },
        });
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await matchValidFromVersionedCaches(request);
      if (cached) {
        return stripRedirectFlag(cached);
      }

      try {
        const response = await fetch(request);
        if (response?.ok && response.type === 'basic' && isValidResponseForPath(url.pathname, response)) {
          const cleanResponse = await stripRedirectFlag(response);
          const targetCacheName = APP_SHELL_URLS.includes(url.pathname) ? SHELL_CACHE : RUNTIME_CACHE;
          const cache = await caches.open(targetCacheName);
          await cache.put(request, cleanResponse.clone());
          return cleanResponse;
        }
        if (url.pathname.startsWith('/assets/') && !isValidResponseForPath(url.pathname, response)) {
          return new Response('', { status: 404, statusText: 'Asset Not Found' });
        }
        return response;
      } catch {
        const fallback = await matchValidFromVersionedCaches(url.pathname);
        if (fallback) return stripRedirectFlag(fallback);
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })()
  );
});
