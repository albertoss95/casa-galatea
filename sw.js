/* Modo sin conexión: guarda la app (no los datos, que van en IndexedDB). */
var CACHE = 'inventario-casa-v10';
var FILES = [
  './', './index.html', './css/styles.css', './js/text.js', './js/seed.js', './js/plano.js',
  './js/config.js', './js/cloud.js', './js/cloud-store.js', './js/storage.js', './js/app.js',
  './vendor/three/three.min.js', './vendor/three/OrbitControls.js', './js/view3d.js',
  './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

// Red primero (así se ven los cambios al instante); caché si no hay red.
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(function (res) {
    var copy = res.clone();
    caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
    return res;
  }).catch(function () { return caches.match(e.request); }));
});
