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
})();
