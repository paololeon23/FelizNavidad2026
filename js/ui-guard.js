/**
 * Evita arrastre / estirado feo con mouse o dedo (imágenes, video, selección)
 */
(function () {
  "use strict";

  document.addEventListener(
    "dragstart",
    (e) => {
      const t = e.target;
      if (
        t &&
        (t.tagName === "IMG" ||
          t.tagName === "VIDEO" ||
          t.closest(".scan-viewport") ||
          t.closest(".brand-logo") ||
          t.closest(".worker-brand") ||
          t.closest(".topbar-logo"))
      ) {
        e.preventDefault();
      }
    },
    true
  );

  // Evita gestos de zoom/pinch (Safari) que deforman el layout
  document.addEventListener(
    "gesturestart",
    (e) => {
      e.preventDefault();
    },
    { passive: false }
  );

  // No seleccionar texto al arrastrar por la UI (salvo inputs)
  document.addEventListener("selectstart", (e) => {
    const t = e.target;
    if (!t) return;
    if (t.closest("input, textarea, [contenteditable='true']")) return;
    e.preventDefault();
  });

  // El alto 100dvh en varios Android queda más alto que lo visible y el
  // botón de enviar se mete debajo de la barra del sistema.
  const root = document.documentElement;
  let frame = 0;

  function measureSafe(side) {
    if (!document.body) return 0;
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    const inset = side === "top" ? "safe-area-inset-top" : "safe-area-inset-bottom";
    probe.style.cssText =
      "position:fixed;left:0;bottom:0;width:0;visibility:hidden;pointer-events:none;height:env(" +
      inset +
      ", 0px)";
    document.body.appendChild(probe);
    const px = Math.round(probe.getBoundingClientRect().height);
    probe.remove();
    return px > 0 ? px : 0;
  }

  function installedApp() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      window.matchMedia("(display-mode: minimal-ui)").matches ||
      window.navigator.standalone === true
    );
  }

  function bottomInset() {
    const env = measureSafe("bottom");
    if (env >= 24) return env;

    const android = /Android/i.test(navigator.userAgent || "");
    const screenH = window.screen && window.screen.height ? window.screen.height : 0;
    const inner = window.innerHeight || 0;
    const reserved = screenH && inner ? screenH - inner : 0;
    // Barra de 3 botones ~48px. Si el navegador ya la reservó, reserved es mayor.
    const overlaysNav = android && (installedApp() || (screenH > 0 && reserved < 40));
    if (overlaysNav) return Math.max(env, 48);
    if (installedApp()) return Math.max(env, 34);
    return env;
  }

  function visibleHeight() {
    const vv = window.visualViewport;
    const h = vv && vv.height ? vv.height : window.innerHeight;
    return Math.max(0, Math.round(h || root.clientHeight || 0));
  }

  function applyViewport() {
    frame = 0;
    const h = visibleHeight();
    if (h > 0) root.style.setProperty("--app-h", h + "px");
    const bottom = bottomInset();
    if (bottom > 0) root.style.setProperty("--safe-b", bottom + "px");
    else root.style.setProperty("--safe-b", "env(safe-area-inset-bottom, 0px)");
    const top = measureSafe("top");
    if (top > 0) root.style.setProperty("--safe-t", top + "px");
  }

  function scheduleViewport() {
    if (frame) return;
    frame = window.requestAnimationFrame(applyViewport);
  }

  applyViewport();
  window.addEventListener("resize", scheduleViewport);
  window.addEventListener("orientationchange", scheduleViewport);
  window.addEventListener("pageshow", scheduleViewport);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleViewport);
    window.visualViewport.addEventListener("scroll", scheduleViewport);
  }
})();
