// Offline cache for the Drum Charts web app. build.py fills in VERSION and FILES; a new version
// replaces the old cache the next time the app is opened with a connection.
const VERSION = 'a511ce4a78';
const FILES = ["./", "index.html", "shim.js", "manifest.webmanifest", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "i18n.js", "app.js", "editor.js", "songfiles.js", "app.css", "opensheetmusicdisplay.min.js", "sounds.js", "locales/ca.js", "locales/de.js", "locales/en.js", "locales/es.js", "locales/fr.js", "locales/it.js"];
const CACHE = 'drumcharts-' + VERSION;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('drumcharts-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});
