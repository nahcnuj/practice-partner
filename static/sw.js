// Service worker for the static (GitHub Pages) build.
//
// static/build.mjs stamps __CACHE_VERSION__ (a hash of the built
// shell: JS, CSS, HTML, manifest, icons) and __PRECACHE_URLS__
// (the app shell) into this file when writing dist/sw.js, so every
// deploy that changes the shell gets a fresh cache and the old one
// is deleted on activate.
//
// Only same-origin GET requests are handled. Cross-origin requests
// — the AdSense loader and ad creatives included — are never
// intercepted and never cached; ads always come from the network
// (and simply do not appear offline).

const CACHE_NAME = "practice-partner-__CACHE_VERSION__";
const PRECACHE_URLS = __PRECACHE_URLS__;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name !== CACHE_NAME)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Ads and fonts are cross-origin: leave them to the network.
  if (url.origin !== self.location.origin) return;
  // Media range requests (if any ever appear) must not be answered
  // from a whole-response cache entry.
  if (request.headers.has("range")) return;

  if (request.mode === "navigate") {
    // Network first so a new deploy is picked up immediately;
    // offline, fall back to the cached shell.
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return (
          (await cache.match("./index.html")) ??
          (await cache.match("./")) ??
          Response.error()
        );
      }),
    );
    return;
  }

  // App-shell assets (hashed JS, CSS, icons, manifest): cache
  // first. The cache name changes with the shell contents, so a
  // stale entry cannot survive a deploy.
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(request, copy))
            .catch(() => {});
        }
        return response;
      });
    }),
  );
});
