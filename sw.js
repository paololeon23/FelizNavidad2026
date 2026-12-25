/* QBerries Entrega — Service Worker (offline + update controlado) */
const CACHE = "qberries-entrega-v62";
const FONT_CACHE = "qberries-fuentes";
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
    caches.open(CACHE).then((cache) =>
      cache.addAll(ASSETS.map((url) => new Request(url, { cache: "reload" })))
    ).then(() => {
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
      Promise.all(keys.filter((k) => k !== CACHE && k !== FONT_CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

/** Copia guardada del archivo, aunque se pida con otro ?v= */
function fromCache(req, isNav) {
  return caches.open(CACHE).then((c) =>
    c.match(req)
      .then((hit) => hit || c.match(req, { ignoreSearch: true }))
      .then((hit) => hit || (isNav ? c.match("./index.html") : undefined))
  );
}

/** Red primero; si no hay red o tarda más de 3 s, sale la copia guardada */
function networkFirst(event, isNav) {
  const req = event.request;
  const network = fetch(req).then((res) => {
    if (res && res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy));
    }
    return res;
  });
  event.waitUntil(network.catch(() => {}));

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      fromCache(req, isNav).then((hit) => hit && resolve(hit));
    }, 3000);
    network.then(
      (res) => {
        clearTimeout(timer);
        resolve(res);
      },
      () => {
        clearTimeout(timer);
        fromCache(req, isNav).then((hit) => resolve(hit || Response.error()));
      }
    );
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  // HTML: network-first para detectar deploys Netlify
  const url = new URL(req.url);

  // Letras de Google: copia primero, para no frenar la pantalla sin señal
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    event.respondWith(
      caches.open(FONT_CACHE).then((c) =>
        c.match(req).then(
          (hit) =>
            hit ||
            fetch(req).then((res) => {
              if (res && (res.ok || res.type === "opaque")) c.put(req, res.clone());
              return res;
            })
        )
      )
    );
    return;
  }

  // GET del servidor (Apps Script): nunca cachear. Siempre el dato nuevo.
  if (url.origin !== self.location.origin) {
    event.respondWith(fetch(req, { cache: "no-store" }));
    return;
  }
  const isNav =
    req.mode === "navigate" ||
    (req.headers.get("accept") || "").includes("text/html");

  if (isNav && url.origin === self.location.origin) {
    event.respondWith(networkFirst(event, true));
    return;
  }

  // JS/CSS: red primero para no quedar con lógica vieja; si no hay red, cache
  const isAppShell =
    url.origin === self.location.origin &&
    /\.(?:js|css|html|json)$/i.test(url.pathname);

  if (isAppShell) {
    event.respondWith(networkFirst(event, false));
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
