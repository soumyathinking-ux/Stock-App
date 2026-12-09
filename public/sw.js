// Service worker: lets the app open (with your last-saved data) when offline,
// and makes it installable. Network-first, so updates show up immediately when
// online. Only caches this site's own files — never market data or Google calls.
const CACHE = 'stock-app-v2';
const SHELL = [
  './', 'index.html', 'style.css', 'drive.js', 'config.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'js/main.js', 'js/api.js', 'js/format.js', 'js/ui.js', 'js/chart.js', 'js/store.js', 'js/portfolio.js', 'js/components.js',
  'js/views/shared.js', 'js/views/home.js', 'js/views/portfolio.js', 'js/views/watchlist.js', 'js/views/news.js', 'js/views/stock.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))),
  );
});
