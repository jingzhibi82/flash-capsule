/* 闪念胶囊 Service Worker：导航请求网络优先、静态资源缓存优先 */
const CACHE = "pia-v12";
const ASSETS = ["./", "./index.html", "./style.css", "./app.js", "./manifest.json", "./bang.html", "./pia-dict.js"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // 第三方 API（LLM/Gist）不走缓存
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request).then(r => {
        caches.open(CACHE).then(c => c.put("./index.html", r.clone()));
        return r;
      }).catch(() => caches.match("./index.html"))
    );
  } else {
    e.respondWith(
      caches.match(e.request).then(r => r || fetch(e.request).then(r2 => {
        caches.open(CACHE).then(c => c.put(e.request, r2.clone()));
        return r2;
      }))
    );
  }
});
