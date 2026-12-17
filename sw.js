"use strict";
const cachePrefix = "moonpage-study-";
const cacheName = cachePrefix + "fc2e3e19fd14f605d637";
const base = new URL(self.registration.scope);
const assets = ["./", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png", "support/"];
const urls = assets.map(path => new URL(path, base).href);

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(urls.map(url => new Request(url, {cache: "reload"})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    for (const key of await caches.keys()) {
      if (key.startsWith(cachePrefix) && key !== cacheName) await caches.delete(key);
    }
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== base.origin) return;
  if (url.pathname === base.pathname + "index.html") url.pathname = base.pathname;
  url.search = "";
  url.hash = "";
  if (!urls.includes(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const saved = await cache.match(url.href);
    if (saved) return saved;
    const fresh = await fetch(url.href, {cache:"reload"});
    if (fresh.ok) await cache.put(url.href, fresh.clone());
    return fresh;
  })());
});

self.addEventListener("message", event => {
  if (event.data !== "offline-status") return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const saved = await cache.match(base.href);
    event.ports[0].postMessage(Boolean(saved));
  })());
});
