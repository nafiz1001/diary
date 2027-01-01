const cacheName = "diary-feasibility-check-2";
const files = ["./", "index.html", "check.js", "bucket.js", "manifest.webmanifest",
  "icons/icon_192.png", "icons/icon_512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(files)));
});

// Bucket requests have another origin and must never come from a cache.
self.addEventListener("fetch", (event) => {
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(caches.match(event.request).then((cached) => cached ?? fetch(event.request)));
});
