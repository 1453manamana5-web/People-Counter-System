const prefix = "pcs-management-shell-";
const cacheName = prefix + version;
const shell = new URL("index.html", self.registration.scope).href;
const root = new URL("../", self.registration.scope);
const assets = new Set(files.map(path => new URL(path, root).href));

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll([...assets].map(url => new Request(url, {cache:"reload"})))).then(() => self.skipWaiting()));
});
// Only announce releases whose complete offline shell installed successfully.
self.addEventListener("message", event => {
  if (event.data === "pcs-release") event.source?.postMessage({type:"pcs-release", version});
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (request.mode === "navigate" && (url.href.split(/[?#]/)[0] === shell ||
      url.href.split(/[?#]/)[0] === self.registration.scope)) {
    event.respondWith(fetch(request, {cache:"no-cache"}).catch(async () => (await caches.open(cacheName)).match(shell)));
  } else if (assets.has(url.href)) {
    const cached = () => caches.open(cacheName).then(cache => cache.match(url.href, {ignoreVary:true}));
    event.respondWith(url.pathname.endsWith("/people-counter/counter-sync.js")
      ? fetch(request).catch(cached)
      : cached().then(response => response ?? fetch(request)));
  }
});
