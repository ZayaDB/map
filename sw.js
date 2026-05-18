const CACHE = "mongolia-nav-v3";

const ASSETS = [
  "./",
  "./index.html",
  "./css/style.css",
  "./js/offline-store.js",
  "./js/app.js",
  "./data/route.json",
  "./manifest.json",
  "./icons/icon.svg",
  "./netlify.toml",
  "https://api.mapbox.com/mapbox-gl-js/v3.9.0/mapbox-gl.css",
  "https://api.mapbox.com/mapbox-gl-js/v3.9.0/mapbox-gl.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (url.origin.includes("api.mapbox.com") && url.pathname.includes("/directions/")) {
    return;
  }

  if (request.method !== "GET") return;

  if (url.pathname.endsWith("/config.js")) {
    event.respondWith(fetch(request));
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((res) => {
          if (res.ok && url.origin === self.location.origin) {
            caches.open(CACHE).then((c) => c.put(request, res.clone()));
          }
          return res;
        })
        .catch(() => cached);

      return cached || network;
    })
  );
});
