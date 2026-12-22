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
    const net = readConnection();
    if (!net.online) return false;
    if (!global.Api || !Api.configured()) return net.online;

    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => {
      try {
        ctrl && ctrl.abort();
      } catch (_) {
        /* ignore */
      }
    }, 4500);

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

    const net = readConnection();
    notifyNet();
    if (!net.online) return { ok: true, offline: true };

    // Confirmar red real (sirve en 3G / H+ / Wi‑Fi inestable)
    const alive = await probeOnline();
    if (!alive) {
      lastNet = { ...lastNet, online: false, type: "offline", label: "Sin internet" };
      notifyNet();
      return { ok: true, offline: true, probed: false };
    }
    if (!lastNet.online) {
      lastNet = { ...readConnection(), online: true };
      notifyNet();
    }

    flushing = true;
    let sent = 0;
    try {
      let list = readQueue();
      while (list.length) {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          lastNet = { online: false, type: "offline", label: "Sin internet", effective: "" };
          notifyNet();
          break;
        }

        const item = list[0];
        const nextAttempts = (item.attempts || 0) + 1;
        // Persistir intento sin sacar de la cola
        list[0] = { ...item, attempts: nextAttempts, lastAttemptAt: new Date().toISOString() };
        // Intentos en RAM: no reescribir 600 JSON en cada POST
        writeQueue(list, { memoryOnly: true });

        try {
          const server = await Api.postEntrega(item.record);
          if (serverConfirmed(server)) {
            archiveSent(item, server);
            list = list.slice(1);
            writeQueue(list);
            sent += 1;
            continue;
          }

          // Respuesta rara / error de negocio: SE QUEDA en cola (no perder carnet)
          list[0] = {
            ...list[0],
            lastError: (server && server.error) || "respuesta_invalida",
          };
          writeQueue(list);
          break;
        } catch (err) {
          // Sin red / timeout: se queda pendiente SIEMPRE
          list[0] = {
            ...list[0],
            lastError: String((err && err.message) || "network"),
          };
          writeQueue(list);
          break;
        }
      }
      return { ok: true, sent, left: readQueue().length };
    } finally {
      flushing = false;
      notify();
    }
  }

  function bindAutoSync() {
    readConnection();
    notifyNet();

    window.addEventListener("online", () => {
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
  };
})(window);
