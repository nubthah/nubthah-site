/* نُبذة: يشتغل بدون نت. الصفحات من النت أولًا، ولو ما فيه نت ناخذ آخر نسخة محفوظة */
const C = 'nb-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url); if (u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (r.mode !== 'navigate' && !/\.(png|webmanifest|svg|woff2?|jpg)$/.test(u.pathname)) return;
  e.respondWith(fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); } return res; })
    .catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || caches.match('/'))));
});
