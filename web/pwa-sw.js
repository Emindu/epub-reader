const CACHE = 'read-web-shell-__BUILD__';
const SHELL = __SHELL__;
// Voice and OCR files, by content hash. They are large and rarely change, so
// they stay on the device across app updates instead of being downloaded again.
const KEPT_CACHE = 'read-web-kept-v1';
const KEPT = __KEPT__;
const keptKey = path => path + '?kept=' + KEPT[path];
const SPARE_BYTES = 150 * 1024 * 1024;       // always leave this much room for books

// Hashed files never change under one name: take them from the previous
// version's cache, or let the browser's own cache answer.
async function addToShell(cache, url) {
  if (url.startsWith('/assets/')) {
    const old = await caches.match(url, { ignoreVary: true });
    if (old) return cache.put(url, old);
    return cache.add(url);
  }
  return cache.add(new Request(url, { cache: 'no-cache' }));
}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => Promise.all(SHELL.map(url => addToShell(cache, url)))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys())
      if (key.startsWith('read-web-shell-') && key !== CACHE) await caches.delete(key);
    const kept = await caches.open(KEPT_CACHE);
    const current = new Set(Object.keys(KEPT).map(keptKey));
    for (const request of await kept.keys()) {
      const url = new URL(request.url);
      if (!current.has(url.pathname + url.search)) await kept.delete(request);
    }
  })());
});

async function keptFile(event, path) {
  const cache = await caches.open(KEPT_CACHE).catch(() => null);
  const cached = await cache?.match(keptKey(path), { ignoreVary: true }).catch(() => null);
  if (cached) return cached;
  // Check with the server: the browser's own copy may be the previous version.
  const response = await fetch(new Request(event.request, { cache: 'no-cache' }));
  if (cache && response.ok && !response.headers.get('content-type')?.includes('text/html')) {
    const copy = response.clone();
    event.waitUntil((async () => {
      const { quota = Infinity, usage = 0 } = await navigator.storage?.estimate?.() ?? {};
      if (quota - usage > SPARE_BYTES) await cache.put(keptKey(path), copy);
      else await copy.body?.cancel();
    })().catch(() => {}));
  }
  return response;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.pathname.startsWith('/api/') || request.headers.has('authorization') ||
      request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    // Saved articles can reopen offline through the same prefix links.
    if (url.pathname === '/' || url.pathname === '/share' || /^\/(?:https?[:%]|(?:save|listen|read|summary|map)\/|(?:[\w-]+\.)+[a-z]{2,}\/)/i.test(url.pathname)) {
      event.respondWith(fetch(request).catch(async () => {
        const cache = await caches.open(CACHE);
        return (await cache.match('/')) || Response.error();
      }));
    }
    return;
  }

  if (Object.hasOwn(KEPT, url.pathname)) {
    event.respondWith(keptFile(event, url.pathname));
    return;
  }

  const shellAsset = SHELL.includes(url.pathname);
  if (!shellAsset && !/^\/assets\/[^/]+-[\w-]{8}\.[\w]+$/.test(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // The browser adds an Origin header to module requests. Shell files are
    // public static assets and have the same bytes as the install request.
    const cached = shellAsset
      ? await cache.match(url.pathname, { ignoreVary: true })
      : await cache.match(request, { ignoreVary: true });
    if (cached) return cached;
    const response = await fetch(request);
    // Large downloads can exceed browser storage quotas.
    const size = Number(response.headers.get('content-length'));
    if (response.ok && size > 0 && size < 8 * 1024 * 1024 &&
        !response.headers.get('content-type')?.includes('text/html')) {
      await cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  })());
});
