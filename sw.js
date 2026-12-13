const CACHE_NAME = "levfin-v5-20261212-nucleo-compartilhado";
const APP_SHELL = [
  "./",
  "./index.html",
  "./core/finance-core.js?v=20261212-nucleo-compartilhado",
  "./core/levantamento-app.js?v=20261212-nucleo-compartilhado",
  "./core/levantamento.css?v=20261212-nucleo-compartilhado",
  "./core/levantamento.html?v=20261212-nucleo-compartilhado",
  "./host/pages/pages-adapters.js?v=20261212-nucleo-compartilhado",
  "./host/pages/pages-bootstrap.js?v=20261212-nucleo-compartilhado",
  "./host/pages/pages.css?v=20261212-nucleo-compartilhado",
  "./manifest.webmanifest",
  "./assets/logo-levvfinn.svg?v=20261212-nucleo-compartilhado",
  "./icons/favicon.svg?v=20261212-nucleo-compartilhado",
  "./icons/icon-192.svg?v=20261212-nucleo-compartilhado",
  "./icons/icon-512.svg?v=20261212-nucleo-compartilhado",
  "./icons/icon-maskable-512.svg?v=20261212-nucleo-compartilhado",
  "./icons/apple-touch-icon.svg?v=20261212-nucleo-compartilhado"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function isNetworkFirstRequest(request, url) {
  if (request.mode === "navigate") return true;
  return /(?:^|\/)(?:index\.html|core\/(?:finance-core|levantamento-app)\.js|core\/levantamento\.(?:css|html)|host\/pages\/pages-(?:adapters|bootstrap)\.js|host\/pages\/pages\.css)$/.test(url.pathname);
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (request.mode === "navigate") {
      const shell = await cache.match("./index.html");
      if (shell) return shell;
    }
    throw error;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok) {
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    isNetworkFirstRequest(request, url)
      ? networkFirst(request)
      : cacheFirst(request)
  );
});
