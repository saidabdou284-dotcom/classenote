// Service worker ClassNote
// - met en cache les fichiers de l'interface (HTML, CSS, JS, icônes)
// - affiche offline.html quand il n'y a pas de connexion
// - ne met JAMAIS en cache les données (/api, fiches, justificatifs)

const CACHE = 'classenote-v1';
const SHELL = [
  '/offline.html',
  '/style.css',
  '/app.js',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);

  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // Données privées: toujours le réseau, jamais de cache
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/fiche/')) return;

  // Ouverture d'une page: réseau d'abord, page hors-ligne si pas de connexion
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }

  // Fichiers statiques: réseau d'abord (toujours à jour), cache en secours
  e.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
