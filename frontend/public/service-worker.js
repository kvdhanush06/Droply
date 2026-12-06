const CACHE_PREFIX = 'droply-static-';
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const SHELL_URL = '/';

function isPrivatePath(pathname) {
  return pathname === '/room' || pathname.startsWith('/room/');
}

function isApplicationAsset(pathname) {
  return pathname.startsWith('/assets/') ||
    /^\/(?:theme\.js|favicon\.(?:ico|svg)|icon(?:-maskable)?-\d+\.png|apple-touch-icon\.png|og-image\.(?:png|svg)|manifest\.webmanifest)$/.test(pathname);
}

function shellAssetUrls(html) {
  const urls = new Set();
  for (const [, tagName, attributes] of html.matchAll(/<(script|link)\b([^>]*)>/gi)) {
    const attributeName = tagName.toLowerCase() === 'script' ? 'src' : 'href';
    const attribute = new RegExp('\\b' + attributeName + '\\s*=\\s*(?:"([^"]+)"|\'([^\']+)\')', 'i').exec(attributes);
    const value = attribute?.[1] ?? attribute?.[2];
    if (!value) continue;

    try {
      const url = new URL(value, self.location.origin);
      if (
        url.origin === self.location.origin &&
        !url.search &&
        !url.hash &&
        (url.pathname.startsWith('/assets/') || url.pathname === '/theme.js') &&
        /\.(?:js|css)$/i.test(url.pathname)
      ) {
        urls.add(url.pathname);
      }
    } catch {
      // Ignore malformed or non-URL asset attributes.
    }
  }
  return [...urls];
}

function isCacheableResponse(response) {
  if (!response || response.status !== 200 || (response.type !== 'basic' && response.type !== 'default')) return false;
  if (response.headers.get('cache-control')?.toLowerCase().includes('no-store')) return false;
  if (response.headers.get('cache-control')?.toLowerCase().includes('private')) return false;
  if (response.headers.has('set-cookie')) return false;
  return true;
}

function hasExpectedAssetType(pathname, response) {
  const type = response.headers.get('content-type')?.toLowerCase() ?? '';
  const normalizedPath = pathname.toLowerCase();
  if (normalizedPath.endsWith('.js')) return type.includes('javascript') || type.includes('ecmascript');
  if (normalizedPath.endsWith('.css')) return type.includes('text/css');
  return !type.includes('text/html');
}

function shouldIgnoreRequest(request, url) {
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search || url.hash) return true;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return true;
  if (url.pathname === '/ws' || url.pathname.startsWith('/ws/')) return true;
  return isPrivatePath(url.pathname);
}

self.addEventListener('install', (event) => {
  // Precache the public HTML shell and only the same-origin hashed JS/CSS
  // bundles it references. There is deliberately no skipWaiting(): updates
  // wait until the old controlled clients have closed.
  event.waitUntil((async () => {
    const shell = await fetch(SHELL_URL);
    if (!isCacheableResponse(shell) || !shell.headers.get('content-type')?.includes('text/html')) {
      throw new Error('The public app shell could not be precached.');
    }

    const assetUrls = shellAssetUrls(await shell.clone().text());
    if (assetUrls.length === 0) throw new Error('The public app shell references no cacheable bundles.');
    const assets = await Promise.all(assetUrls.map(async (url) => {
      const response = await fetch(url);
      if (!isCacheableResponse(response) || !hasExpectedAssetType(url, response)) {
        throw new Error('A public app asset could not be precached.');
      }
      return [url, response];
    }));

    const cache = await caches.open(CACHE_NAME);
    await cache.put(SHELL_URL, shell);
    await Promise.all(assets.map(([url, response]) => cache.put(url, response)));
  })());
});

self.addEventListener('activate', (event) => {
  // Do not claim existing clients. The browser's normal waiting lifecycle
  // keeps an update from replacing the worker while an active room is open.
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)),
    )),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (shouldIgnoreRequest(request, url)) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request);
        if (isCacheableResponse(response) && response.headers.get('content-type')?.includes('text/html')) {
          await cache.put(SHELL_URL, response.clone());
        }
        return response;
      } catch {
        return (await cache.match(SHELL_URL)) || Response.error();
      }
    })());
    return;
  }

  if (!isApplicationAsset(url.pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) return cached;

    const response = await fetch(request);
    if (isCacheableResponse(response) && hasExpectedAssetType(url.pathname, response)) {
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
