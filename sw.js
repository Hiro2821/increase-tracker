const CACHE = 'finance-dashboard-shell-v1';
const scope = self.registration.scope;
const files = ['./', './index.html', './styles.css', './app.mjs', './finance.mjs', './muse.mjs',
  './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'];
const urls = new Set(files.map(file => new URL(file, scope).href));
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(files.map(file => new Request(new URL(file, scope), { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('finance-dashboard-shell-') && key !== CACHE).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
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
