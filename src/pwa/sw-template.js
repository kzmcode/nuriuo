/* ぬりうお Service Worker（ビルド時に生成）。
 * 作品データ（IndexedDB）には一切触れない。削除するのはこのアプリが作った旧版の配信キャッシュだけ。
 * 新版は waiting のまま待機し、画面側が作業中でないことを確かめて SKIP_WAITING を送ったときだけ有効化する。
 */
const BUILD_ID = __NURIUO_BUILD_ID__;
const PRECACHE = __NURIUO_PRECACHE__;
const ENGINE_PREFIX = __NURIUO_ENGINE_PREFIX__;
const ENGINE_CACHE = __NURIUO_ENGINE_CACHE__;
const APP_CACHE_PREFIX = 'nuriuo-app-';
const APP_CACHE = APP_CACHE_PREFIX + BUILD_ID;
const ENGINE_CACHE_PREFIX = 'nuriuo-engine-';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) => cache.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter(
            (k) =>
              (k.startsWith(APP_CACHE_PREFIX) && k !== APP_CACHE) ||
              (k.startsWith(ENGINE_CACHE_PREFIX) && k !== ENGINE_CACHE),
          )
          .map((k) => caches.delete(k)),
      ),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  if (data.type === 'GET_BUILD_ID' && event.ports[0]) event.ports[0].postMessage({ buildId: BUILD_ID });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  const enginePrefix = new URL(ENGINE_PREFIX, scope).pathname;

  if (url.pathname.startsWith(enginePrefix)) {
    // 8th Wall 配布物: 初回はネットワーク、取得できたものだけ保存（オフライン完全対応を主張しない）。
    event.respondWith(
      caches.open(ENGINE_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  if (url.pathname.startsWith(new URL('./checks/', scope).pathname)) {
    // 実機検証用の単独ページ（public/checks/）。アプリのHTMLに差し替えず、キャッシュもしない。
    return;
  }

  if (req.mode === 'navigate') {
    // HTML は常にこの SW と同じビルドのものを返し、旧HTMLと新JSの混在を避ける。
    event.respondWith(
      caches.open(APP_CACHE).then(async (cache) => (await cache.match('./')) || fetch(req)),
    );
    return;
  }

  event.respondWith(
    caches.open(APP_CACHE).then(async (cache) => (await cache.match(req)) || fetch(req)),
  );
});
