// Keeps the app's own files so it opens without a connection. It never touches your data.
const CACHE = "daybook-shell";
const FILES = ["./", "app.css", "shared.css", "app.js", "shared.js", "jsQR.js", "outfit.woff2", "icon-180.png", "icon-192.png", "icon-512.png", "manifest.webmanifest"];

self.addEventListener("install", e => e.waitUntil(
  caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(clients.claim()));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), saved = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request, { cache: "no-cache" }).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    if (!saved) return fresh;
    // Newest version if it comes quickly, otherwise the saved one.
    return Promise.race([fresh.then(r => r.ok ? r : saved), new Promise(r => setTimeout(r, 2500, saved))]).catch(() => saved);
  })());
});
