const version = 'pcs-counter-v55';
const assets = 'pcs-counter-model-assets-v1';
const shell = ['station-language.mjs?v=1','station-meaning.mjs?v=1','./', 'index.html', 'style.css?v=24', 'camera.css?v=5','station-start.mjs?v=19','luxnora-station.mjs?v=3','camera-ui.mjs?v=5','preview.mjs?v=3','app.js?v=30',
  'ledger-ui.mjs?v=50','local-ui.mjs?v=12','station-ui.mjs?v=18',
  'ledger.mjs?v=3', 'luxnora-mark.svg?v=17', 'luxnora-core.mjs?v=18', 'station-command.mjs?v=18', 'connection.mjs?v=17', 'adaptive-ui.mjs?v=17', 'adaptive-environment.mjs?v=17', 'adaptive-calibration.mjs?v=17', ...['tracker','detection','body-check','vision','records','health','torso','torso-decoder']
    .map(name => name + (name==='records' ? '.mjs?v=21' : name==='tracker' ? '.mjs?v=19' : '.mjs?v=17'))];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => /^pcs-counter-v\d+$/.test(key) && key !== version).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});
function modelAsset(url) {
  return (url.origin === 'https://cdn.jsdelivr.net' &&
    /^\/npm\/(?:@mediapipe\/tasks-vision@0\.10\.35|@tensorflow\/tfjs(?:-backend-wasm)?@4\.22\.0|@tensorflow-models\/body-pix@2\.2\.1)\//.test(url.pathname)) ||
    (url.origin === 'https://storage.googleapis.com' &&
      /^\/(?:mediapipe-models\/object_detector\/efficientdet_lite0\/float16\/1\/|tfjs-models\/savedmodel\/bodypix\/mobilenet\/(?:quant2\/)?)/.test(url.pathname));
}
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET') return;
  if (modelAsset(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(assets);
      const hit = await cache.match(request);
      if (hit) return hit;
      const response = await fetch(request);
      if (response.ok || response.type === 'opaque') await cache.put(request, response.clone());
      return response;
    })());
    return;
  }
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(async response => response.ok ? response : (await (await caches.open(version)).match('./')) || response)
      .catch(async () => (await caches.open(version)).match('./')));
    return;
  }
  if (shell.includes(url.pathname.slice(scope.pathname.length) + url.search)) {
    event.respondWith(caches.open(version).then(cache => cache.match(request)).then(hit => hit || fetch(request)));
  }
});
