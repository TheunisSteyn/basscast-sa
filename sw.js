/* BassCast SA service worker
 *
 * What it does
 *  - Pre-caches the app shell (page, PWA files, icons, offline page), so the app opens and the saved
 *    forecast, spots, notes and log still work offline.
 *  - The pinned map libraries are not downloaded at install: the page only loads them the first time
 *    the Map tab opens, and they are cached then (integrity-checked), so the map works offline after
 *    one online visit. Libraries an older release already cached are carried over on install.
 *  - The page's own scripts and styles carry a release tag (app.js?v=2026.12.02 in index.html). They are matched by their
 *    exact URL and served cache first, so a page only ever runs the files of its own release.
 *  - The app page is served from the cache straight away and refreshed in the background. The cached
 *    page always belongs to this worker's release: a page from a newer release is never stored here;
 *    the browser finds the newer sw.js, installs it, and pwa.js offers "Reload" once it is ready.
 *  - Libraries are checked against the same integrity hashes as the page, so a tampered CDN file
 *    is never saved into the cache.
 *  - Never touches live data: Open-Meteo weather and map tiles go straight to the network.
 *    The app keeps its own last forecast and labels it "Offline, last updated ..." itself.
 *
 * Releasing a new version: set APP_VERSION in app.js, every ?v= in index.html and offline.html,
 * ASSET_V and the ?v= in SHELL below to the same value, and VERSION to the same date.
 * tests/run-tests.mjs checks that they all agree.
 */
const ASSET_V = '2026.12.02';
const VERSION = 'v7-2026-12-02';
const SHELL_CACHE = 'basscast-shell-' + VERSION;
const RUNTIME_CACHE = 'basscast-runtime-' + VERSION;

// Relative to this file, so it works under /basscast-sa/ on GitHub Pages.
// The app page is cached once, under the scope root ('./', the start_url and the address people share);
// requests for index.html are answered with the same copy. The two 512px icons are only used by the browser when installing, so they are not pre-cached.
const PAGE = './';
const OFFLINE = './offline.html';
const SHELL = [
  PAGE,
  './offline.html',
  './offline.js?v=2026.12.02',
  './manifest.webmanifest',
  './theme.js?v=2026.12.02',
  './app.js?v=2026.12.02',
  './maplibre-loader.js?v=2026.12.02',
  './effects.js?v=2026.12.02',
  './pwa.js?v=2026.12.02',
  './pwa.css?v=2026.12.02',
  './icons/icon.svg',
  './icons/favicon.svg',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-maskable-192.png'
];
// Pages are revalidated with the server (a cheap 304 when unchanged); everything else uses the
// browser's normal cache, which the versioned URLs make safe and which avoids downloading twice.
const REVALIDATE = new Set([PAGE, OFFLINE]);

// Version-pinned libraries the map loads (app.js MAP_LIBS adds them on first Map open). They never
// change at these URLs, so caching is safe. The hashes match MAP_LIBS in app.js and the worker hash
// in maplibre-loader.js; keep them in step if a library version ever changes.
const LIB_INTEGRITY = {
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css': 'sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js': 'sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH',
  'https://unpkg.com/maplibre-gl@6.15.0/dist/maplibre-gl.css': 'sha384-S+OnE5M4U3Qc2nR0RgljGrVs06xqfRg8L7uFk/pOF5+sRuSDG4oKkqKZmFrx7w09',
  'https://unpkg.com/maplibre-gl@6.15.0/dist/maplibre-gl.mjs': 'sha384-f3IomKpQJ9QgLFg9JJeeIXKzhYFCZFLXDs4FbQLY13Y1uiaEctrT8RHbumCfpsAc',
  // Fetched by maplibre-loader.js, which holds the same hash.
  'https://unpkg.com/maplibre-gl@6.15.0/dist/maplibre-gl-worker.mjs': 'sha384-bFMCdo+41ozOqjqQ5s+XmCW14ORz7o11KR04vuUouko65bE1KkGqbN3/z4wUS5Q4',
  'https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js': 'sha384-tXYNKOHx4T02jMP7YYCtBxPIv1B5gaA5mcVPBzqMp6d7VzWzxJgI2aWF/nJLrQdS'
};
const LIBS = Object.keys(LIB_INTEGRITY);

// Live data: always network, never cached by the worker.
const LIVE_HOSTS = [
  'api.open-meteo.com',
  'tiles.openfreemap.org',
  'server.arcgisonline.com',
  'tile.openstreetmap.org'
];

const NET_TIMEOUT_MS = 4000;

// True when every ?v= in a page matches this worker's release (and there is at least one).
function pageMatches(text) {
  const vs = [...text.matchAll(/[?]v=([^"'&\s>]+)/g)].map(m => m[1]);
  return vs.length > 0 && vs.every(v => v === ASSET_V);
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    // The shell must cache completely, or this version does not install.
    await Promise.all(SHELL.map(async u => {
      const res = await fetch(new Request(u, REVALIDATE.has(u) ? { cache: 'no-cache' } : {}));
      if (!res.ok) throw new Error('BassCast: could not cache ' + u);
      // A page from another release (a stale server copy) would load files this worker does not have.
      if (REVALIDATE.has(u) && !pageMatches(await res.clone().text())) throw new Error('BassCast: ' + u + ' is not release ' + ASSET_V);
      await shell.put(u, res);
    }));
    // Map libraries are fetched only when the map is first opened, never here. Copies an older
    // release already holds are moved across (no download), so the map keeps working offline.
    const runtime = await caches.open(RUNTIME_CACHE);
    const older = (await caches.keys()).filter(n => n.startsWith('basscast-runtime-') && n !== RUNTIME_CACHE);
    await Promise.all(LIBS.map(async url => {
      try {
        if (await runtime.match(url)) return;
        for (const n of older) {
          const res = await (await caches.open(n)).match(url);
          if (res && res.ok) { await runtime.put(url, res); return; }
        }
      } catch (e) { /* fetched again on the next online map visit */ }
    }));
    // From this release on, an open page asks before switching (pwa.js "Reload"), so the new worker
    // waits. Pages from v6 and older have no such prompt, so for them it takes over straight away.
    const names = await caches.keys();
    if (names.some(n => /^basscast-shell-v[1-6]-/.test(n))) await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, RUNTIME_CACHE]);
    const names = await caches.keys();
    await Promise.all(names
      .filter(n => n.startsWith('basscast-') && !keep.has(n))
      .map(n => caches.delete(n)));
    // Preload is switched off: it can hand back a page from the browser's HTTP cache (GitHub Pages
    // allows 10 minutes), which could then run with newer scripts. Pages are fetched below instead.
    if (self.registration.navigationPreload) {
      try { await self.registration.navigationPreload.disable(); } catch (e) {}
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;

  // Live data and anything not listed below: let the browser handle it normally.
  if (LIVE_HOSTS.some(h => url.hostname === h || url.hostname.endsWith('.' + h))) return;

  if (req.mode === 'navigate') {
    if (url.origin === self.location.origin) event.respondWith(handleNavigation(event));
    return;
  }

  if (url.origin === self.location.origin) {
    // Versioned own files: exact URL, cache first. Each release's files live at their own URLs.
    if (url.searchParams.has('v')) event.respondWith(versionedAsset(req, url));
    // Anything else of ours that runs as code (none is expected) still follows the network.
    else if (/\.(m?js|css)$/.test(url.pathname)) event.respondWith(networkFirst(event, req, SHELL_CACHE));
    else event.respondWith(staleWhileRevalidate(req, SHELL_CACHE));
    return;
  }

  if (LIBS.includes(url.href)) {
    event.respondWith(cacheFirst(req, RUNTIME_CACHE, LIB_INTEGRITY[url.href]));
    return;
  }

  // Google Fonts: stylesheet refreshes in the background, font files are immutable.
  if (url.hostname === 'fonts.googleapis.com') {
    event.respondWith(staleWhileRevalidate(req, RUNTIME_CACHE));
    return;
  }
  if (url.hostname === 'fonts.gstatic.com') {
    event.respondWith(cacheFirst(req, RUNTIME_CACHE));
    return;
  }
  // Everything else (other third parties) is not intercepted.
});

function isAppPage(url) {
  const scopePath = new URL(self.registration.scope).pathname;
  return url.pathname === scopePath || url.pathname === scopePath + 'index.html';
}

async function handleNavigation(event) {
  const cache = await caches.open(SHELL_CACHE);
  const url = new URL(event.request.url);
  // 'no-cache' asks the server whether the page changed (a cheap 304 when it has not).
  // 'manual' keeps redirects as a navigation expects.
  const network = fetch(event.request.url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'manual' });

  if (isAppPage(url)) {
    const cached = await cache.match(PAGE);
    // Keep the cached page fresh for next time, but only with a page from this worker's release.
    // A newer page means a new sw.js is out: the browser installs it and pwa.js offers "Reload".
    const refresh = network.then(async res => {
      if (res && res.ok && res.type === 'basic' && pageMatches(await res.clone().text())) await cache.put(PAGE, res.clone());
      return res;
    });
    if (cached) {
      // Straight from the cache, so a weak signal at the dam never holds up the app. The refresh is
      // only held open for a few seconds, so it never long delays a new version the user accepted.
      event.waitUntil(promiseTimeout(refresh, NET_TIMEOUT_MS).catch(() => {}));
      return cached;
    }
    // First visit (nothing cached yet): wait for the network.
    try { return await refresh; } catch (e) { return offlinePage(cache); }
  }

  // Any other page of the site: network, then a cached copy, then the offline page.
  try { return await network; } catch (e) {
    return (await cache.match(event.request)) || offlinePage(cache);
  }
}

async function offlinePage(cache) {
  return (await cache.match(OFFLINE)) || new Response('BassCast SA is offline.', {
    status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
}

async function versionedAsset(req, url) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req);
    // Only this release's files are kept; another release's would never be asked for again.
    if (res && res.ok && res.type === 'basic' && url.searchParams.get('v') === ASSET_V) await cache.put(req, res.clone());
    return res;
  } catch (e) {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  const fresh = fetch(req).then(res => {
    // Only whole answers: a 206 (Range) response cannot be stored and would reject.
    if (res && res.status === 200) cache.put(req, res.clone()).catch(() => {});
    return res;
  }).catch(() => null);
  if (cached) { fresh.catch(() => {}); return cached; }
  const res = await fresh;
  return res || new Response('', { status: 504, statusText: 'Offline' });
}

// Unversioned code of ours: network when it answers in time, else the cached copy (exact URL).
async function networkFirst(event, req, cacheName) {
  const cache = await caches.open(cacheName);
  const network = fetch(new Request(req, { cache: 'no-cache' })).then(res => {
    if (res && res.ok && res.type === 'basic') cache.put(req, res.clone());
    return res;
  });
  try {
    return await promiseTimeout(network, NET_TIMEOUT_MS);
  } catch (e) {
    const cached = await cache.match(req);
    if (cached) { event.waitUntil(network.catch(() => {})); return cached; }
    try { return await network; } catch (err) {
      return new Response('', { status: 504, statusText: 'Offline' });
    }
  }
}

async function cacheFirst(req, cacheName, integrity) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    // With a known hash, fetch with it, so a file that does not match is never cached.
    const res = await fetch(integrity ? new Request(req.url, { mode: 'cors', credentials: 'omit', integrity }) : req);
    if (res && (res.ok || (!integrity && res.type === 'opaque'))) cache.put(req, res.clone());
    return res;
  } catch (e) {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

function promiseTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}
