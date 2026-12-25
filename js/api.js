/**
 * Cliente Web App Google Apps Script — Entregas Navidad
 */
(function (global) {
  "use strict";

  function gasUrl() {
    const u = (global.AppConfig && AppConfig.GAS_URL) || "";
    return String(u).trim().replace(/\/$/, "");
  }

  function configured() {
    return /^https:\/\//i.test(gasUrl());
  }

  function uuid() {
    if (global.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "cid-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
  }

  const TOKEN_KEY = "qb_op_token_v1";

  function saveToken(token) {
    const t = String(token || "").trim();
    if (!t) return;
    try {
      localStorage.setItem(TOKEN_KEY, t);
    } catch (_) {
      /* ignore */
    }
  }

  function readToken() {
    try {
      return String(localStorage.getItem(TOKEN_KEY) || "").trim();
    } catch (_) {
      return "";
    }
  }

  function limaParts(d) {
    const dt = d || new Date();
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Lima",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(dt);
    const get = (t) => parts.find((p) => p.type === t)?.value || "";
    return {
      fecha: `${get("year")}-${get("month")}-${get("day")}`,
      hora: `${get("hour")}:${get("minute")}`,
    };
  }

  /** Ninguna petición puede quedarse colgada con señal débil */
  async function requestJson(url, options, ms) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (ctrl) ctrl.abort();
    }, ms);
    let answered = false;
    try {
      const res = await fetch(url, { ...options, signal: ctrl ? ctrl.signal : undefined });
      answered = true;
      reportNetwork(true);
      if (!res.ok) throw new Error("http_" + res.status);
      return await res.json();
    } catch (err) {
      if (!answered) reportNetwork(false);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function reportNetwork(ok) {
    if (global.SyncQueue && typeof SyncQueue.reportNetwork === "function") {
      SyncQueue.reportNetwork(ok);
    }
  }

  async function getJson(params, ms) {
    if (!configured()) throw new Error("no_url");
    const url = new URL(gasUrl());
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v != null && v !== "") url.searchParams.set(k, String(v));
    });
    const token = readToken();
    if (token) url.searchParams.set("token", token);
    url.searchParams.set("_", String(Date.now()));
    return requestJson(url.toString(), { method: "GET", cache: "no-store" }, ms || 15000);
  }

  async function postJson(body) {
    if (!configured()) throw new Error("no_url");
    return requestJson(
      gasUrl(),
      {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(body),
      },
      30000
    );
  }

  const CHECK_CACHE_KEY = "qb_ya_entregado_cache_v1";
  let memCheckMap = null;

  function normalizeEntregaDetail(raw, dniFallback) {
    if (!raw || typeof raw !== "object") return null;
    const juguetes = !!(raw.juguetes != null ? raw.juguetes : raw.regalos);
    return {
      dni: String(raw.dni || dniFallback || "").replace(/\D/g, "").slice(-8),
      nombre: String(raw.nombre || ""),
      fecha: String(raw.fecha || raw.fecha_iso || ""),
      hora: String(raw.hora || raw.hora_escaneada || ""),
      canasta: !!raw.canasta,
      juguetes,
      regalos: juguetes,
    };
  }

  function loadCheckMap() {
    if (memCheckMap) return memCheckMap;
    try {
      const parsed = JSON.parse(localStorage.getItem(CHECK_CACHE_KEY) || "{}");
      memCheckMap = parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      memCheckMap = {};
    }
    return memCheckMap;
  }

  function persistCheckMap() {
    try {
      localStorage.setItem(CHECK_CACHE_KEY, JSON.stringify(memCheckMap || {}));
    } catch (_) {
      /* ignore */
    }
  }

  function readCheckCache(dni) {
    try {
      const map = loadCheckMap();
      const row = map && map[dni];
      if (!row || !row.ya_entregado) return null;
      return {
        ok: true,
        ya_entregado: true,
        error: "ya_entregado",
        fuente: "cache",
        entrega: normalizeEntregaDetail(row.entrega, dni),
      };
    } catch (_) {
      return null;
    }
  }

  /**
   * Cache local del check (espejo del GET).
   * Se actualiza SIEMPRE que llega un DNI nuevo o una respuesta del servidor:
   * guardar local → POST ok → GET ya_entregado → cola sincronizada.
   */
  function clearCheckCache() {
    memCheckMap = {};
    try {
      localStorage.removeItem(CHECK_CACHE_KEY);
      localStorage.removeItem("qb_entregas_backup_at_v1");
    } catch (_) {
      persistCheckMap();
    }
  }

  function dropCheckCache(dni) {
    const key = String(dni || "").replace(/\D/g, "").slice(-8);
    if (!/^\d{8}$/.test(key)) return;
    try {
      const map = loadCheckMap();
      if (map && map[key]) {
        delete map[key];
        persistCheckMap();
      }
    } catch (_) {
      /* ignore */
    }
  }

  function writeCheckCache(dni, entrega) {
    const key = String(dni || "").replace(/\D/g, "").slice(-8);
    if (!/^\d{8}$/.test(key)) return;
    try {
      const map = loadCheckMap();
      const prev = map[key] && map[key].entrega ? map[key].entrega : null;
      const next = normalizeEntregaDetail(entrega, key) || { dni: key };
      // Si la nueva respuesta trae más detalle, no pisar con vacío
      const merged = {
        dni: key,
        nombre: next.nombre || (prev && prev.nombre) || "",
        fecha: next.fecha || (prev && prev.fecha) || "",
        hora: next.hora || (prev && prev.hora) || "",
        canasta: !!(next.canasta || (prev && prev.canasta)),
        juguetes: !!(next.juguetes || (prev && prev.juguetes)),
        regalos: !!(next.juguetes || next.regalos || (prev && (prev.juguetes || prev.regalos))),
      };
      // Preferir canasta/juguetes del payload nuevo si viene completo
      if (entrega && typeof entrega === "object") {
        if ("canasta" in entrega) merged.canasta = !!entrega.canasta;
        if ("juguetes" in entrega || "regalos" in entrega) {
          merged.juguetes = !!(
            entrega.juguetes != null ? entrega.juguetes : entrega.regalos
          );
          merged.regalos = merged.juguetes;
        }
      }
      map[key] = {
        ya_entregado: true,
        at: new Date().toISOString(),
        entrega: merged,
      };
      persistCheckMap();
    } catch (_) {
      /* ignore */
    }
  }

  /**
   * Check síncrono: local + cola + cache GET.
   * Usar antes de guardar para no dejar pasar un DNI ya bloqueado.
   */
  function peekYaEntregado(dni) {
    const key = String(dni || "").replace(/\D/g, "").slice(-8);
    if (!/^\d{8}$/.test(key)) return { ok: false, ya_entregado: false, error: "dni_invalido" };

    const local =
      AppData && typeof AppData.findEntrega === "function"
        ? AppData.findEntrega(key)
        : (AppData.listEntregas() || []).find(
            (r) => String(r.dni).replace(/\D/g, "").slice(-8) === key
          );
    if (local) {
      const entrega = normalizeEntregaDetail(local, key);
      if (!readCheckCache(key)) writeCheckCache(key, entrega);
      return { ok: true, ya_entregado: true, error: "ya_entregado", fuente: "local", entrega };
    }

    if (global.SyncQueue && SyncQueue.hasPendingDni(key)) {
      const pending =
        typeof SyncQueue.getPendingByDni === "function"
          ? SyncQueue.getPendingByDni(key)
          : null;
      const entrega = normalizeEntregaDetail(pending, key);
      writeCheckCache(key, entrega);
      return {
        ok: true,
        ya_entregado: true,
        error: "ya_entregado",
        fuente: "cola",
        entrega,
      };
    }

    const cached = readCheckCache(key);
    if (cached) return cached;

    return { ok: true, ya_entregado: false, fuente: "local" };
  }

  function localHold(dni) {
    const key = String(dni || "").replace(/\D/g, "").slice(-8);
    if (global.SyncQueue && SyncQueue.hasPendingDni(key)) {
      const pending =
        typeof SyncQueue.getPendingByDni === "function"
          ? SyncQueue.getPendingByDni(key)
          : null;
      return {
        ok: true,
        ya_entregado: true,
        error: "ya_entregado",
        fuente: "cola",
        entrega: normalizeEntregaDetail(pending, key),
      };
    }
    const local =
      AppData && typeof AppData.findEntrega === "function"
        ? AppData.findEntrega(key)
        : null;
    if (local && local.pending_sync) {
      return {
        ok: true,
        ya_entregado: true,
        error: "ya_entregado",
        fuente: "local",
        entrega: normalizeEntregaDetail(local, key),
      };
    }
    return null;
  }

  /** ¿Este DNI ya recibió entrega? Con red: GET fresco del servidor, luego verifica. */
  async function checkYaEntregado(dni, opts) {
    const key = String(dni || "").replace(/\D/g, "").slice(-8);
    if (!/^\d{8}$/.test(key)) return { ok: false, ya_entregado: false, error: "dni_invalido" };
    const quick = !!(opts && opts.localOnly);

    if (quick || !configured()) {
      return peekYaEntregado(key);
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      const offlineHit = peekYaEntregado(key);
      if (offlineHit.ya_entregado) return offlineHit;
      return { ok: true, ya_entregado: false, fuente: "offline", offline: true };
    }

    try {
      const data = await getJson({ path: "check", dni: key });
      if (data && data.error === "auth") {
        return { ok: false, ya_entregado: false, error: "auth", fuente: "server" };
      }
      if (data && data.ya_entregado) {
        const entrega = normalizeEntregaDetail(data.entrega, key);
        writeCheckCache(key, entrega);
        if (global.AppData && typeof AppData.mergeServerEntrega === "function") {
          AppData.mergeServerEntrega(entrega);
        }
        return { ...data, entrega, fuente: "server" };
      }

      // Servidor dice que NO está: solo se sostiene si este celular aún no lo envió
      const hold = localHold(key);
      if (hold) return hold;

      dropCheckCache(key);
      if (global.AppData && typeof AppData.dropServerEntrega === "function") {
        AppData.dropServerEntrega(key);
      }
      return { ...(data || {}), ok: true, ya_entregado: false, fuente: "server" };
    } catch (_) {
      const fallback = peekYaEntregado(key);
      if (fallback.ya_entregado) return fallback;
      return { ok: true, ya_entregado: false, fuente: "offline", offline: true };
    }
  }

  let lastServerRev = "";
  let syncingServer = false;

  function campaignRange() {
    return { desde: "2026-12-01", hasta: "2026-12-31" };
  }

  function applyServerSnapshot(rows, rev) {
    const seen = {};
    (rows || []).forEach((row) => {
      const key = String((row && row.dni) || "").replace(/\D/g, "").slice(-8);
      if (!/^\d{8}$/.test(key)) return;
      seen[key] = true;
      writeCheckCache(key, row);
      if (global.AppData && typeof AppData.mergeServerEntrega === "function") {
        AppData.mergeServerEntrega(row);
      }
    });

    try {
      const map = loadCheckMap();
      Object.keys(map || {}).forEach((dni) => {
        if (seen[dni]) return;
        if (global.SyncQueue && SyncQueue.hasPendingDni(dni)) return;
        const local =
          global.AppData && typeof AppData.findEntrega === "function"
            ? AppData.findEntrega(dni)
            : null;
        if (local && local.pending_sync) return;
        delete map[dni];
      });
      persistCheckMap();
    } catch (_) {
      /* ignore */
    }

    if (global.AppData && typeof AppData.reconcileServerEntregas === "function") {
      AppData.reconcileServerEntregas(seen);
    }
    if (rev) lastServerRev = String(rev);
    try {
      localStorage.setItem(
        "qb_entregas_backup_at_v1",
        JSON.stringify({ at: new Date().toISOString(), total: (rows || []).length, rev: lastServerRev })
      );
    } catch (_) {
      /* ignore */
    }
  }

  async function fetchServerSnapshot() {
    let lite = null;
    try {
      lite = await getJson({ path: "sync" });
      if (lite && lite.error === "auth") return lite;
      if (lite && lite.ok && lite.sync && Array.isArray(lite.entregas)) return lite;
    } catch (_) {
      /* el listado con hijos es demasiado pesado para la fila */
    }
    // No caer al listado con hijos: ese GET relee la hoja y pone lenta la fila
    return lite || { ok: false, error: "sync_invalido" };
  }

  /** Trae el GET nuevo del servidor y actualiza cache + entregas del celular */
  async function syncServerEntregas(opts) {
    opts = opts || {};
    if (!configured()) return { ok: false, error: "no_url" };
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return { ok: false, offline: true };
    }
    if (syncingServer) return { ok: true, busy: true };
    syncingServer = true;
    try {
      if (!opts.force) {
        try {
          const ping = await getJson({});
          const rev = ping && ping.rev != null ? String(ping.rev) : "";
          if (rev && lastServerRev && rev === lastServerRev) {
            return { ok: true, unchanged: true, rev };
          }
        } catch (_) {
          /* si el ping falla, igual intentamos el snapshot */
        }
      }
      const snap = await fetchServerSnapshot();
      if (snap && snap.error === "auth") return snap;
      if (!snap || !snap.ok || !Array.isArray(snap.entregas)) {
        return { ok: false, error: (snap && snap.error) || "sync_invalido" };
      }
      applyServerSnapshot(snap.entregas, snap.rev || "");
      return {
        ok: true,
        rev: lastServerRev,
        total: snap.entregas.length,
        fuente: "server",
      };
    } catch (_) {
      return { ok: false, offline: true };
    } finally {
      syncingServer = false;
    }
  }

  /** Guarda entrega en Sheets + hijos */
  async function postEntrega(record) {
    const when = limaParts();
    const clientId = uuid();
    const payload = {
      dni: record.dni,
      nombre: record.nombre,
      area: record.area,
      cargo: record.cargo || record.fundo,
      fundo: record.cargo || record.fundo,
      canasta: !!record.canasta,
      juguetes: !!(record.regalos != null ? record.regalos : record.juguetes),
      regalos: !!(record.regalos != null ? record.regalos : record.juguetes),
      hijos: record.hijos || [],
      fecha_local: record.fecha_iso || when.fecha,
      hora_escaneada: record.hora || when.hora,
      hora_local: record.hora || when.hora,
    };

    if (!configured()) {
      // Sin URL: no fingir guardado en servidor (la cola lo reintentará)
      return { ok: false, saved: false, offline: true, clientId, error: "no_url" };
    }

    const data = await postJson({
      clientId,
      type: "entrega",
      token: readToken(),
      payload,
    });

    // Cada alta / duplicado del servidor → cache al día (GET siguiente ya lo tiene)
    const dniKey = String(payload.dni || "").replace(/\D/g, "").slice(-8);
    if (data && (data.saved || data.ya_entregado || data.duplicate)) {
      writeCheckCache(
        dniKey,
        data.entrega || {
          dni: dniKey,
          nombre: payload.nombre,
          fecha: payload.fecha_local,
          hora: payload.hora_escaneada,
          canasta: payload.canasta,
          juguetes: payload.juguetes,
          regalos: payload.regalos,
        }
      );
      lastServerRev = "";
    }

    return { ...data, clientId };
  }

  async function fetchEntregas(opts) {
    opts = opts || {};
    if (!configured()) throw new Error("no_url");
    const params = {};
    if (opts.fecha) params.fecha = opts.fecha;
    if (opts.desde) params.desde = opts.desde;
    if (opts.hasta) params.hasta = opts.hasta;
    // El PDF oficial arma listas largas: se le da más tiempo
    const data = await getJson(params, 180000);
    return data;
  }

  /**
   * Login operador: valida en Code.gs (pass exacta).
   * Si no hay red / GAS viejo / timeout → espejo local (mismos 3 usuarios).
   */
  async function login(user, pass) {
    const dni = String(user || "").replace(/\D/g, "").slice(-8);
    const clave = String(pass == null ? "" : pass);

    function localAuth() {
      if (global.AppData && typeof AppData.loginLocal === "function") {
        return { ...AppData.loginLocal(dni, clave), fuente: "local" };
      }
      return { ok: false, error: "credenciales_invalidas", fuente: "local" };
    }

    if (!/^\d{8}$/.test(dni) || !clave) {
      return {
        ok: false,
        error: !clave ? "clave_vacia" : "usuario_invalido",
        message: "Usa tu DNI (8 dígitos) y contraseña asignada",
        fuente: "local",
      };
    }

    if (configured() && navigator.onLine !== false) {
      try {
        const ctrl =
          typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = setTimeout(() => {
          try {
            ctrl && ctrl.abort();
          } catch (_) {
            /* ignore */
          }
        }, 6000);

        let data;
        try {
          const res = await fetch(gasUrl(), {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify({ action: "login", user: dni, pass: clave }),
            signal: ctrl ? ctrl.signal : undefined,
          });
          if (!res.ok) throw new Error("http_" + res.status);
          data = await res.json();
        } finally {
          clearTimeout(timer);
        }

        if (data && data.ok && data.auth) {
          if (data.token) saveToken(data.token);
          return { ...data, fuente: "server" };
        }

        // Solo rechazo duro si el servidor SÍ validó credenciales
        const hard =
          data &&
          (data.error === "credenciales_invalidas" ||
            data.error === "usuario_invalido" ||
            data.error === "clave_vacia");
        if (hard) return { ...data, fuente: "server" };

        // GAS viejo / respuesta rara → fallback local (offline-capable)
        return localAuth();
      } catch (_) {
        return localAuth();
      }
    }

    return localAuth();
  }

  global.Api = {
    configured,
    gasUrl,
    limaParts,
    readToken,
    saveToken,
    checkYaEntregado,
    peekYaEntregado,
    writeCheckCache,
    dropCheckCache,
    clearCheckCache,
    normalizeEntregaDetail,
    postEntrega,
    fetchEntregas,
    syncServerEntregas,
    login,
  };
})(window);
