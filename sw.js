// The Pages build replaces this with the commit SHA so each release gets a
// fresh all-or-nothing shell. An open session keeps its matching modules.
const RELEASE = '6a662506b9f08ede94d9237c6c71e99715d1e297';
const scope = new URL(self.registration.scope);
const cachePrefix = 'billiard-tool-shell:' + scope.href + ':';
const cacheName = cachePrefix + RELEASE;
const shellPaths = [
  'index.html',
  'adjusted-route.mjs',
  'cloth-physics.mjs',
  'mirror-method.mjs',
  'photo-detection.mjs',
  'photo-session.mjs',
  'route-advisor.mjs',
  'scene-state.mjs',
  'side-spin-physics.mjs',
  'simulation-step.mjs',
  'assets/wechat-pay.png',
];
const shellUrls = new Set(shellPaths.map(path => new URL(path, scope).href));
const entry = new URL('index.html', scope).href;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    Array.from(shellUrls, url => new Request(url, { cache: 'reload' })),
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName)
      .map(key => caches.delete(key)),
  )));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // The app has one entry page. Keep query options on the browser URL, but
  // don't cache individual query variants or any user photos.
  const isEntry = request.mode === 'navigate' && (
    url.origin === scope.origin && (url.pathname === scope.pathname ||
    url.pathname === new URL(entry).pathname)
  );
  const key = isEntry ? entry : url.href;
  if (!shellUrls.has(key)) return;
  event.respondWith(caches.open(cacheName).then(async cache => {
    const response = await cache.match(key);
    return response || fetch(request);
  }));
});
