const CACHE = 'read-web-shell-__BUILD__';
const SHELL = __SHELL__;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache =>
    cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' })))
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('read-web-shell-') && key !== CACHE)
      .map(key => caches.delete(key))
  )));
});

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

  const shellAsset = SHELL.includes(url.pathname);
  if (!shellAsset && !/^\/assets\/[^/]+-[\w-]{8}\.[\w]+$/.test(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // The browser adds an Origin header to module requests. Shell files are
    // public static assets and have the same bytes as the install request.
    const cached = shellAsset
      ? await cache.match(url.pathname, { ignoreVary: true })
      : await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    // Large voice and OCR downloads can exceed browser storage quotas.
    const size = Number(response.headers.get('content-length'));
    if (response.ok && size > 0 && size < 8 * 1024 * 1024 &&
        !response.headers.get('content-type')?.includes('text/html')) {
      await cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  })());
});
