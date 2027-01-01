const version = 'pcs-counter-v59';
const assets = 'pcs-counter-model-assets-v1';
const shell = ['classic.html?v=1','classic-style.css?v=1','classic-camera.css?v=1','classic-station-ui.mjs?v=1','classic-camera-ui.mjs?v=1','festival.svg?v=1','station-language.mjs?v=2','station-meaning.mjs?v=1','./', 'index.html', 'style.css?v=25', 'camera.css?v=6','station-start.mjs?v=23','luxnora-station.mjs?v=4','camera-ui.mjs?v=6','preview.mjs?v=3','app.js?v=34',
  'ledger-ui.mjs?v=54','local-ui.mjs?v=16','station-ui.mjs?v=19',
  'ledger.mjs?v=3', 'luxnora-mark.svg?v=17', 'luxnora-core.mjs?v=18', 'station-command.mjs?v=18', 'connection.mjs?v=17', 'adaptive-ui.mjs?v=18', 'adaptive-environment.mjs?v=17', 'adaptive-calibration.mjs?v=17', 'assignment.mjs?v=1', 'tracker.mjs?v=22', 'detection.mjs?v=17',
  'body-check.mjs?v=19', 'vision.mjs?v=19', 'records.mjs?v=21', 'health.mjs?v=17', 'torso.mjs?v=19', 'torso-decoder.mjs?v=18'];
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
