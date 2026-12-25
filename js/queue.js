/**
 * Cola offline → envío en segundo plano
 * Regla de oro: NUNCA borrar un carnet de la cola si no hay confirmación del servidor.
 */
(function (global) {
  "use strict";

  const QUEUE_KEY = "qberries_cola_pendiente_2026";
  const ARCHIVE_KEY = "qberries_cola_enviados_2026"; // respaldo de enviados recientes
  let flushing = false;
  let listeners = [];
  let netListeners = [];
  let lastNet = { online: false, type: "unknown", label: "Sin red" };
  /** Fallos seguidos de red: con 2 recién se avisa "Sin red" (no por un tropiezo) */
  let failStreak = 0;
  let authListeners = [];
  /** @type {object[]|null} */
  let memQueue = null;
  /** @type {Map<string, object>|null} */
  let queueIndex = null;
  let notifyTimer = 0;

  function uuid() {
    if (global.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "q-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
  }

  function normalizeDni(dni) {
    return String(dni || "").replace(/\D/g, "").slice(-8);
  }

  function rebuildQueueIndex() {
    queueIndex = new Map();
    (memQueue || []).forEach((item) => {
      const key = normalizeDni(item && item.record && item.record.dni);
      if (/^\d{8}$/.test(key) && !queueIndex.has(key)) queueIndex.set(key, item);
    });
  }

  function hydrateQueue() {
    if (memQueue) return memQueue;
    try {
      const list = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
      memQueue = Array.isArray(list) ? list : [];
    } catch (_) {
      memQueue = [];
    }
    rebuildQueueIndex();
    return memQueue;
  }

  function persistQueue() {
    // No recortar: priorizar no perder carnets
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(memQueue || []));
    } catch (err) {
      console.warn("Cola: localStorage lleno, se mantienen en memoria", err);
      try {
        sessionStorage.setItem(QUEUE_KEY, JSON.stringify(memQueue || []));
      } catch (_) {
        /* último recurso: RAM */
      }
    }
  }

  function readQueue() {
    return hydrateQueue();
  }

  function writeQueue(list, opts) {
    memQueue = Array.isArray(list) ? list : [];
    rebuildQueueIndex();
    if (!(opts && opts.memoryOnly)) persistQueue();
    notify();
  }

  function archiveSent(item, server) {
    try {
      const prev = JSON.parse(localStorage.getItem(ARCHIVE_KEY) || "[]");
      const row = {
        id: item.id,
        dni: item.record && item.record.dni,
        at: new Date().toISOString(),
        server: server && (server.id || server.ok || true),
      };
      const next = [row].concat(Array.isArray(prev) ? prev : []);

      localStorage.setItem(ARCHIVE_KEY, JSON.stringify(next));
    } catch (_) {
      /* ignore */
    }
  }

  function notify() {
    // Agrupa UI: 600 altas no deben redibujar 600 veces
    if (notifyTimer) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = 0;
      const snap = statusSnapshot();
      listeners.forEach((fn) => {
        try {
          fn(snap);
        } catch (_) {
          /* ignore */
        }
      });
    }, 60);
  }

  function notifyNet() {
    const snap = statusSnapshot();
    netListeners.forEach((fn) => {
      try {
        fn(snap);
      } catch (_) {
        /* ignore */
      }
    });
    notify();
  }

  function pendingCount() {
    return hydrateQueue().length;
  }

  function onChange(fn) {
    if (typeof fn === "function") listeners.push(fn);
    return () => {
      listeners = listeners.filter((f) => f !== fn);
    };
  }

  function onNetChange(fn) {
    if (typeof fn === "function") netListeners.push(fn);
    return () => {
      netListeners = netListeners.filter((f) => f !== fn);
    };
  }

  function hasPendingDni(dni) {
    hydrateQueue();
    return !!(queueIndex && queueIndex.has(normalizeDni(dni)));
  }

  /** Registro pendiente completo (para modal ya entregado) */
  function getPendingByDni(dni) {
    hydrateQueue();
    const item = queueIndex && queueIndex.get(normalizeDni(dni));
    return item && item.record ? { ...item.record } : null;
  }

  /** Detecta red real: wifi / 4g / 3g / 2g / slow-2g / offline */
  function readConnection() {
    const c =
      navigator.connection ||
      navigator.mozConnection ||
      navigator.webkitConnection ||
      null;
    const navOnline = typeof navigator.onLine === "boolean" ? navigator.onLine : true;
    const effective = c && c.effectiveType ? String(c.effectiveType).toLowerCase() : "";
    const typeRaw = c && c.type ? String(c.type).toLowerCase() : "";

    let type = "unknown";
    let label = "Red";
    let online = navOnline;

    if (!navOnline) {
      type = "offline";
      label = "Sin internet";
      online = false;
    } else if (failStreak >= 2) {
      type = "offline";
      label = "Sin señal";
      online = false;
    } else if (typeRaw === "wifi" || typeRaw === "ethernet") {
      type = typeRaw;
      label = typeRaw === "wifi" ? "Wi‑Fi" : "Cable";
    } else if (effective === "4g") {
      type = "4g";
      label = "4G";
    } else if (effective === "3g") {
      type = "3g";
      label = "3G / H+";
    } else if (effective === "2g" || effective === "slow-2g") {
      type = effective;
      label = effective === "slow-2g" ? "2G lento" : "2G";
    } else if (typeRaw === "cellular") {
      type = "cellular";
      label = "Datos móviles";
    } else {
      type = "online";
      label = "En línea";
    }

    lastNet = { online, type, label, effective: effective || typeRaw || "" };
    return lastNet;
  }

  function statusSnapshot() {
    const net = lastNet.online != null ? lastNet : readConnection();
    return {
      pending: pendingCount(),
      online: !!net.online,
      type: net.type,
      label: net.label,
      effective: net.effective || "",
    };
  }

  /**
   * Prueba real de red (navigator.onLine a veces miente).
   * Usa un ping corto al propio GAS o a un recurso liviano.
   */
  async function probeOnline() {
    if (navigator.onLine === false) return false;
    if (!global.Api || !Api.configured()) return true;

    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => {
      try {
        ctrl && ctrl.abort();
      } catch (_) {
        /* ignore */
      }
    }, 12000);

    try {
      const url = new URL(Api.gasUrl());
      url.searchParams.set("_", String(Date.now()));
      const res = await fetch(url.toString(), {
        method: "GET",
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined,
      });
      // Cualquier respuesta HTTP cuenta como “hay red” (incluso 4xx)
      return !!res;
    } catch (_) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Encola — siempre conserva el carnet localmente */
  function enqueue(record) {
    const list = readQueue();
    const key = normalizeDni(record.dni);
    if (queueIndex && queueIndex.has(key)) {
      notify();
      return null;
    }
    const item = {
      id: uuid(),
      createdAt: new Date().toISOString(),
      attempts: 0,
      record: { ...record, pending_sync: true },
    };
    list.push(item);
    writeQueue(list);
    // Cache inmediato: este DNI ya no se puede volver a entregar en este celular
    if (global.Api && typeof Api.writeCheckCache === "function") {
      Api.writeCheckCache(key, item.record);
    }
    setTimeout(() => {
      flush().catch(() => {});
    }, 0);
    return item;
  }

  function serverConfirmed(server) {
    if (!server) return false;
    if (server.ya_entregado || server.error === "ya_entregado") return true;
    if (server.ok === true || server.saved === true) return true;
    // offline:true del cliente = no se envió → NO confirmar
    if (server.offline === true && !server.saved) return false;
    return false;
  }

  async function flush() {
    if (flushing) return { ok: true, busy: true };
    if (!global.Api || !Api.configured()) return { ok: true, skipped: true };

    lastNet = readConnection();
    notifyNet();
    // No se hace un ping previo: se intenta enviar y si falla queda en cola
    if (navigator.onLine === false) return { ok: true, offline: true };

    flushing = true;
    let sent = 0;
    const tried = new Set();
    try {
      while (navigator.onLine !== false) {
        const item = readQueue().find((q) => !tried.has(q.id));
        if (!item) break;
        tried.add(item.id);
        // Intentos en RAM: no reescribir 600 JSON en cada POST
        patchItem(
          item.id,
          { attempts: (item.attempts || 0) + 1, lastAttemptAt: new Date().toISOString() },
          { memoryOnly: true }
        );

        try {
          const server = await Api.postEntrega(item.record);
          if (serverConfirmed(server)) {
            archiveSent(item, server);
            writeQueue(readQueue().filter((q) => q.id !== item.id));
            sent += 1;
            continue;
          }

          // Respuesta rara / error de negocio: SE QUEDA en cola (no perder carnet)
          const error = (server && server.error) || "respuesta_invalida";
          patchItem(item.id, { lastError: error });
          if (error === "auth") {
            authListeners.forEach((fn) => fn());
            break;
          }
          if (error === "lock_timeout") break;
          // Un registro rechazado no frena a los demás
        } catch (err) {
          // Sin red / timeout: se queda pendiente SIEMPRE
          patchItem(item.id, { lastError: String((err && err.message) || "network") });
          break;
        }
      }
      return { ok: true, sent, left: readQueue().length };
    } finally {
      flushing = false;
      notify();
    }
  }

  function patchItem(id, changes, opts) {
    writeQueue(
      readQueue().map((q) => (q.id === id ? { ...q, ...changes } : q)),
      opts
    );
  }

  /** La llama Api con cada petición: así el aviso de red refleja lo real */
  function reportNetwork(ok, strong) {
    failStreak = ok ? 0 : failStreak + (strong ? 2 : 1);
    lastNet = readConnection();
    notifyNet();
  }

  function onAuthError(fn) {
    if (typeof fn === "function") authListeners.push(fn);
  }

  function bindAutoSync() {
    readConnection();
    notifyNet();

    window.addEventListener("online", () => {
      failStreak = 0;
      readConnection();
      notifyNet();
      // Subir apenas vuelva 3G / H+ / Wi‑Fi
      setTimeout(() => flush().catch(() => {}), 300);
      setTimeout(() => flush().catch(() => {}), 2000);
    });
    window.addEventListener("offline", () => {
      lastNet = { online: false, type: "offline", label: "Sin internet", effective: "" };
      notifyNet();
    });

    const conn =
      navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn && typeof conn.addEventListener === "function") {
      conn.addEventListener("change", () => {
        const net = readConnection();
        notifyNet();
        // Al mejorar a 3g/4g/wifi, empujar cola
        if (net.online) flush().catch(() => {});
      });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        readConnection();
        notifyNet();
        flush().catch(() => {});
      }
    });

    // Reintento periódico (campo con señal intermitente)
    setInterval(() => {
      readConnection();
      notifyNet();
      if (pendingCount() > 0) flush().catch(() => {});
    }, 12000);
  }

  /** Solo para el botón confirmado de borrar caché de prueba */
  function clearAll() {
    memQueue = [];
    rebuildQueueIndex();
    try {
      localStorage.removeItem(QUEUE_KEY);
      localStorage.removeItem(ARCHIVE_KEY);
      sessionStorage.removeItem(QUEUE_KEY);
    } catch (_) {
      persistQueue();
    }
    notify();
  }

  global.SyncQueue = {
    enqueue,
    flush,
    clearAll,
    pendingCount,
    hasPendingDni,
    getPendingByDni,
    onChange,
    onNetChange,
    bindAutoSync,
    list: readQueue,
    status: statusSnapshot,
    probeOnline,
    readConnection,
    reportNetwork,
    onAuthError,
  };
})(window);
