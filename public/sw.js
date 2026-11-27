// Eenvoudige service worker: app-shell offline beschikbaar, API altijd live.
const CACHE = 'wegenwerken-v3';
const SHELL = ['/', '/styles.css', '/app.js', '/common.js', '/geo.js', '/icon.svg', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // netwerk eerst, cache als terugval
  e.respondWith(
    fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request))
  );
});

// ---- pushmeldingen ----
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { titel: 'Wegenwerken', tekst: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(String(d.titel || 'Wegenwerken').slice(0, 120), {
    body: String(d.tekst || '').slice(0, 240), icon: '/icon.svg', badge: '/icon.svg', tag: d.tag || 'wegenwerken',
    data: { url: typeof d.url === 'string' && d.url.startsWith('/') ? d.url : '/' },   // enkel relatieve links
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((lijst) => {
    const open = lijst.find((c) => c.url.startsWith(self.location.origin));
    return open ? open.navigate(url).then((c) => c && c.focus()) : self.clients.openWindow(url);
  }));
});
