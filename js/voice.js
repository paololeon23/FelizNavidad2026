/**
 * Voz nativa — speechSynthesis
 * Prioridad: decir el NOMBRE al instante del QR (sin demora de búsqueda)
 */
(function (global) {
  "use strict";

  let preferredVoice = null;
  let keepAliveTimer = null;
  let speakToken = 0;
  let warmed = false;
  const ua = navigator.userAgent || "";
  const isAndroid = /Android/i.test(ua);
  const isIOS =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1);
  const needsSpeakKick = isAndroid || isIOS;

  function loadVoices() {
    const voices = speechSynthesis.getVoices() || [];
    if (!voices.length) return;

    const esPe = voices.find((v) => /es-PE/i.test(v.lang));
    const esLatam = voices.find((v) => /es-(MX|AR|CO|CL|PE|US)/i.test(v.lang));
    const esAny = voices.find((v) => /^es/i.test(v.lang));
    const female = voices.find(
      (v) =>
        /^es/i.test(v.lang) &&
        /female|femenina|maria|paulina|sabina|monica|lucia|carmen|sofia|elena/i.test(
          v.name
        )
    );

    preferredVoice = esPe || female || esLatam || esAny || voices[0] || null;
  }

  if (typeof speechSynthesis !== "undefined") {
    loadVoices();
    speechSynthesis.onvoiceschanged = loadVoices;
  }

  function prepareSpeakText(raw) {
    if (raw == null) return "";
    let t = String(raw);
    t = t.replace(/https?:\/\/\S+/gi, " ");
    t = t.replace(/www\.\S+/gi, " ");
    t = t.replace(/\{[\s\S]*?\}/g, " ");
    t = t.replace(/\[[\s\S]*?\]/g, " ");
    t = t.replace(/\b\d{8}\b/g, " ");
    t = t.replace(/\bDNI\s*:?\s*\d+/gi, " ");
    t = t.replace(/[|_#@$%^*=<>{}[\]\\]+/g, " ");
    t = t.replace(/[^\p{L}\p{N}\s.,;:¡!¿?\-']/gu, " ");
    t = t.replace(/\s+/g, " ").trim();
    return t;
  }

  function prepareSpeakName(raw) {
    let t = prepareSpeakText(raw);
    t = t.replace(/\d+/g, " ").replace(/\s+/g, " ").trim();
    return t;
  }

  /**
   * Nombre completo para voz: no recortar.
   * Pasa de MAYÚSCULAS a lectura natural (Acuña Felix...).
   */
  function shortSpeakName(raw) {
    const full = prepareSpeakName(raw);
    if (!full) return "";
    const small = { de: 1, del: 1, la: 1, las: 1, los: 1, y: 1, e: 1 };
    return full
      .split(/\s+/)
      .filter(Boolean)
      .map((part, i) => {
        const lower = part.toLocaleLowerCase("es-PE");
        if (i > 0 && small[lower]) return lower;
        return lower.charAt(0).toLocaleUpperCase("es-PE") + lower.slice(1);
      })
      .join(" ");
  }

  function stopKeepAlive() {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  }

  function startKeepAlive(token) {
    stopKeepAlive();
    if (!isAndroid) return;
    keepAliveTimer = setInterval(() => {
      try {
        if (token !== speakToken) return;
        if (speechSynthesis.speaking) speechSynthesis.resume();
      } catch (_) {
        /* ignore */
      }
    }, 4000);
  }

  function hardCancel() {
    stopKeepAlive();
    try {
      speechSynthesis.pause();
    } catch (_) {
      /* ignore */
    }
    try {
      speechSynthesis.cancel();
    } catch (_) {
      /* ignore */
    }
  }

  function utter(text, token, opts) {
    if (typeof speechSynthesis === "undefined") return;
    if (token !== speakToken) return;

    const u = new SpeechSynthesisUtterance(text);
    u.lang = (preferredVoice && preferredVoice.lang) || "es-PE";
    if (preferredVoice) u.voice = preferredVoice;
    const rate = opts && opts.rate != null ? opts.rate : isAndroid ? 1.02 : 1.06;
    u.rate = rate;
    u.pitch = 1;
    u.volume = 1;

    u.onend = () => {
      if (token === speakToken) stopKeepAlive();
    };
    u.onerror = () => {
      if (token === speakToken) stopKeepAlive();
    };

    startKeepAlive(token);
    try {
      speechSynthesis.speak(u);
      if (isAndroid) {
        try {
          speechSynthesis.resume();
        } catch (_) {
          /* ignore */
        }
      }
    } catch (_) {
      stopKeepAlive();
    }
  }

  /** Habla YA — sin cola */
  function speakNow(text, opts) {
    const clean = prepareSpeakText(text);
    if (!clean || typeof speechSynthesis === "undefined") return;

    speakToken += 1;
    const token = speakToken;
    hardCancel();

    const kick = () => {
      if (token !== speakToken) return;
      utter(clean, token, opts);
    };

    // En celular, cancel() no corta al instante: hay que esperar un tick
    // o el nombre anterior sigue pegado unos segundos junto al nuevo.
    if (needsSpeakKick) {
      setTimeout(kick, 70);
    } else {
      kick();
    }
  }

  function speak(text) {
    speakNow(text);
  }

  function speakName(name, prefix) {
    speakNameNow(name, prefix);
  }

  function speakNameNow(name, prefix) {
    const n = shortSpeakName(name);
    if (!n) return;
    const phrase = prefix ? `${prepareSpeakText(prefix)} ${n}` : n;
    speakNow(phrase);
  }

  /**
   * Al escanear QR: SOLO el nombre (sin “Escaneado”) para no robar tiempo.
   * Debe llamarse en el mismo tick del detect, con el worker ya en memoria.
   */
  function speakScanned(name) {
    const n = shortSpeakName(name);
    if (!n) return;
    // Corta cualquier nombre anterior y lee el nuevo completo
    speakNow(n, { rate: isAndroid ? 0.96 : 1.0 });
  }

  /** Sigue hablando sin cortar el nombre que ya empezó */
  function speakQueued(text) {
    const clean = prepareSpeakText(text);
    if (!clean || typeof speechSynthesis === "undefined") return;
    utter(clean, speakToken);
  }

  /** Despierta el motor de voz en el gesto de login/cámara */
  function warmUp() {
    if (warmed || typeof speechSynthesis === "undefined") return;
    warmed = true;
    loadVoices();
    try {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0.01;
      u.rate = 2;
      speechSynthesis.speak(u);
      speechSynthesis.cancel();
    } catch (_) {
      /* ignore */
    }
  }

  function cancel() {
    speakToken += 1;
    hardCancel();
  }

  global.Voice = {
    speak,
    speakName,
    speakNow,
    speakNameNow,
    speakScanned,
    speakQueued,
    warmUp,
    prepareSpeakText,
    prepareSpeakName,
    shortSpeakName,
    cancel,
  };
})(window);
