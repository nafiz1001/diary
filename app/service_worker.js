/// <reference lib="webworker" />

// The publish step replaces the placeholder. A new value makes Firefox install the new files.
const version = '__APP_VERSION__';
const cachePrefix = 'diary-app-';
const cacheName = `${cachePrefix}${version}`;
const files = [
  './', 'index.html', 'style.css', 'main.js', 'bucket.js', 'bucket_config.js', 'encryption.js', 'entries.js',
  'export_formats.js', 'local_storage.js', 'sync.js', 'manifest.webmanifest',
  'icons/icon_192.png', 'icons/icon_512.png',
];

const worker = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

worker.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) =>
    cache.addAll(files.map((file) => new Request(file, { cache: 'reload' })))));
});

worker.addEventListener('activate', (event) => {
  // Other sites of the same origin have their own caches.
  event.waitUntil(caches.keys().then((names) => Promise.all(names
    .filter((name) => name.startsWith(cachePrefix) && name !== cacheName)
    .map((name) => caches.delete(name)))));
});

worker.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') worker.skipWaiting();
});

// Bucket responses have another origin and are never stored.
worker.addEventListener('fetch', (event) => {
  if (new URL(event.request.url).origin !== worker.location.origin) return;
  event.respondWith(caches.open(cacheName)
    .then((cache) => cache.match(event.request))
    .then((cached) => cached ?? fetch(event.request)));
});
