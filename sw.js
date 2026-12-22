/* QBerries Entrega — Service Worker (offline + update controlado) */
const CACHE = "qberries-entrega-v53";
const ASSETS = [
  "./",
  "./index.html",
  "./css/app.css",
  "./js/app.js",
  "./js/config.js",
  "./js/api.js",
  "./js/data.js",
  "./js/queue.js",
  "./js/modal.js",
  "./js/report.js",
  "./js/ui-guard.js",
  "./js/scanner.js",
  "./js/voice.js",
  "./js/vendor/jsqr.js",
  "./js/vendor/jspdf.umd.min.js",
  "./data/personal_trabajadores.json",
  "./data/hijos_trabajadores.json",
  "./manifest.json",
  "./assets/icono.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-192-maskable.png",
  "./icons/icon-512-maskable.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-64.png",
  "./assets/logo-qberries.png",
  "./assets/arandano.png",
  "./assets/papa-noel.png",
  "./img/gifts.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => {
      // Primera vez: activa ya. Si hay SW viejo, espera botón "Actualizar"
      if (!self.registration.active) return self.skipWaiting();
    })
  );
});

self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data === "SKIP_WAITING" || event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  // HTML: network-first para detectar deploys Netlify
  const url = new URL(req.url);

  // GET del servidor (Apps Script): nunca cachear. Siempre el dato nuevo.
  if (url.origin !== self.location.origin) {
    event.respondWith(fetch(req, { cache: "no-store" }));
    return;
  }
  const isNav =
    req.mode === "navigate" ||
    (req.headers.get("accept") || "").includes("text/html");

  if (isNav && url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((c) => c || caches.match("./index.html")))
    );
    return;
  }

  // JS/CSS: red primero para no quedar con lógica vieja; si no hay red, cache
  const isAppShell =
    url.origin === self.location.origin &&
    /\.(?:js|css|html|json)$/i.test(url.pathname);

  if (isAppShell) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((c) => c || caches.match("./index.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const fetched = fetch(req)
        .then((res) => {
          if (res && res.ok && url.origin === self.location.origin) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);

      return cached || fetched;
    })
  );
});
