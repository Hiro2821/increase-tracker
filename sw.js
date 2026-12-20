// Bump the shell version whenever a precached file changes.
const scope = self.registration.scope;
const CACHE_PREFIX = 'finance-dashboard-shell:' + scope + ':';
const CACHE = CACHE_PREFIX + '15';
const files = ['./', './index.html', './styles.css', './app.mjs', './finance.mjs', './muse.mjs',
  './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'];
const urls = new Set(files.map(file => new URL(file, scope).href));
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(files.map(file => new Request(new URL(file, scope), { cache: 'reload' })))));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => (key.startsWith(CACHE_PREFIX) || key.startsWith('finance-dashboard-shell-v')) && key !== CACHE).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});
self.addEventListener('message', event => {
  if (event.data === 'ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting());
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.search = '';
  if (!urls.has(url.href)) return;
  event.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(url.href);
    return cached ?? fetch(event.request);
  }));
});
