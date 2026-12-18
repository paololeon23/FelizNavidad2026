/**
 * Escáner QR: getUserMedia + BarcodeDetector + jsQR
 * Anti-bugs: stream vivo, gen, pause/busy, dedupe, DNI 8 dígitos, corte de tracks
 */
(function (global) {
  "use strict";

  const DEDUPE_MS = 2200;
  const LOOP_MS = 140;

  let videoEl = null;
  let canvasEl = null;
  let ctx = null;
  let stream = null;
  let gen = 0;
  let looping = false;
  let paused = false;
  let busy = false;
  let pendingCode = null;
  let lastCode = "";
  let lastAt = 0;
  const seen = new Map();
  let detector = null;
  let onCode = null;
  let onStatus = null;

  function setStatus(msg) {
    if (typeof onStatus === "function") onStatus(msg);
  }

  function hasLiveStream() {
    if (!stream) return false;
    const tracks = stream.getVideoTracks();
    return tracks.some((t) => t.readyState === "live");
  }

  function videoReady() {
    return (
      videoEl &&
      videoEl.srcObject &&
      videoEl.readyState >= 2 &&
      videoEl.videoWidth > 0
    );
  }

  function stopTracks() {
    if (!stream) return;
    try {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (_) {
          /* ignore */
        }
      });
    } catch (_) {
      /* ignore */
    }
    stream = null;
    if (videoEl) {
      try {
        videoEl.srcObject = null;
      } catch (_) {
        /* ignore */
      }
    }
  }

  async function getCameraStream() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Cámara no disponible en este navegador");
    }

    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
    } catch (err) {
      return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
    }
  }

  function initDetector() {
    detector = null;
    if (typeof BarcodeDetector === "undefined") return;
    try {
      detector = new BarcodeDetector({ formats: ["qr_code"] });
    } catch (_) {
      detector = null;
    }
  }

  function normalizeDni(raw) {
    if (raw == null) return null;
    let s = String(raw).trim();

    try {
      if (s.startsWith("{") || s.startsWith("[")) {
        const j = JSON.parse(s);
        s = String(j.dni || j.DNI || j.codigo || j.code || j.id || s);
      }
    } catch (_) {
      /* not JSON */
    }

    if (/^https?:\/\//i.test(s) || s.includes("?")) {
      try {
        const u = new URL(s, location.origin);
        const q =
          u.searchParams.get("dni") ||
          u.searchParams.get("DNI") ||
          u.searchParams.get("id") ||
          u.searchParams.get("code");
        if (q) s = q;
        else {
          const parts = u.pathname.split("/").filter(Boolean);
          if (parts.length) s = parts[parts.length - 1];
        }
      } catch (_) {
        /* ignore */
      }
    }

    const digits = s.replace(/\D/g, "");
    if (digits.length >= 8) return digits.slice(-8);
    if (/^\d{8}$/.test(s)) return s;
    return null;
  }

  function remember(code) {
    const now = Date.now();
    lastCode = code;
    lastAt = now;
    seen.set(code, now);
    for (const [k, t] of seen) {
      if (now - t > 60000) seen.delete(k);
    }
  }

  function isDupe(code) {
    const now = Date.now();
    if (code === lastCode && now - lastAt < DEDUPE_MS) return true;
    const prev = seen.get(code);
    if (prev && now - prev < DEDUPE_MS) return true;
    return false;
  }

  function emit(raw) {
    const dni = normalizeDni(raw);
    if (!dni) return;

    if (paused || busy) {
      pendingCode = dni;
      return;
    }

    if (isDupe(dni)) return;

    remember(dni);
    if (typeof onCode === "function") onCode(dni, raw);
  }

  function flushPending() {
    if (paused || busy || !pendingCode) return;
    const code = pendingCode;
    pendingCode = null;
    if (isDupe(code)) return;
    remember(code);
    if (typeof onCode === "function") onCode(code, code);
  }

  async function readFrame(myGen) {
    if (myGen !== gen || !videoReady() || paused) return null;

    const w = videoEl.videoWidth;
    const h = videoEl.videoHeight;
    if (!w || !h) return null;

    if (canvasEl.width !== w || canvasEl.height !== h) {
      canvasEl.width = w;
      canvasEl.height = h;
    }

    ctx.drawImage(videoEl, 0, 0, w, h);

    // 1) BarcodeDetector nativo
    if (detector) {
      try {
        const codes = await detector.detect(canvasEl);
        if (myGen !== gen) return null;
        if (codes && codes.length) {
          const raw = codes[0].rawValue || codes[0].rawData || "";
          if (raw) return String(raw);
        }
      } catch (_) {
        /* fallback jsQR */
      }
    }

    // 2) jsQR
    if (typeof jsQR === "function") {
      try {
        const image = ctx.getImageData(0, 0, w, h);
        const result = jsQR(image.data, image.width, image.height, {
          inversionAttempts: "dontInvert",
        });
        if (myGen !== gen) return null;
        if (result && result.data) return String(result.data);
      } catch (_) {
        /* ignore */
      }
    }

    return null;
  }

  async function loop(myGen) {
    if (myGen !== gen) return;
    looping = true;

    try {
      const raw = await readFrame(myGen);
      if (myGen !== gen) return;
      if (raw) emit(raw);
    } catch (_) {
      /* ignore frame errors */
    }

    if (myGen === gen && looping) {
      setTimeout(() => loop(myGen), LOOP_MS);
    }
  }

  async function start(opts) {
    videoEl = opts.video;
    canvasEl = opts.canvas;
    onCode = opts.onCode || null;
    onStatus = opts.onStatus || null;
    ctx = canvasEl.getContext("2d", { willReadFrequently: true });

    initDetector();

    // No abrir cámara dos veces si el stream ya está vivo en el mismo <video>
    if (hasLiveStream() && videoEl.srcObject === stream && videoReady()) {
      setStatus("Cámara lista · apunta al QR");
      if (!looping) {
        const myGen = gen;
        loop(myGen);
      }
      return stream;
    }

    gen += 1;
    const myGen = gen;
    looping = false;
    stopTracks();

    setStatus("Solicitando cámara…");

    let media;
    try {
      media = await getCameraStream();
    } catch (err) {
      if (myGen !== gen) return null;
      setStatus("No se pudo abrir la cámara");
      throw err;
    }

    if (myGen !== gen) {
      try {
        media.getTracks().forEach((t) => t.stop());
      } catch (_) {
        /* ignore */
      }
      return null;
    }

    stream = media;
    videoEl.srcObject = stream;
    videoEl.setAttribute("playsinline", "true");
    videoEl.muted = true;

    try {
      await videoEl.play();
    } catch (_) {
      /* autoplay policies — shutter can retry */
    }

    setStatus("Apunta al QR del trabajador");

    loop(myGen);
    return stream;
  }

  function stop() {
    gen += 1;
    looping = false;
    stopTracks();
    setStatus("Cámara detenida");
  }

  function setPaused(v) {
    paused = !!v;
    if (!paused) flushPending();
  }

  function setBusy(v) {
    busy = !!v;
    if (!busy) flushPending();
  }

  function clearDedupe() {
    lastCode = "";
    lastAt = 0;
    seen.clear();
    pendingCode = null;
  }

  global.Scanner = {
    start,
    stop,
    setPaused,
    setBusy,
    clearDedupe,
    normalizeDni,
    hasLiveStream,
  };
})(window);
