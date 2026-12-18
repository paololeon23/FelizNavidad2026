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

  async function getJson(params) {
    if (!configured()) throw new Error("no_url");
    const url = new URL(gasUrl());
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v != null && v !== "") url.searchParams.set(k, String(v));
    });
    const res = await fetch(url.toString(), { method: "GET", cache: "no-store" });
    if (!res.ok) throw new Error("http_" + res.status);
    return res.json();
  }

  async function postJson(body) {
    if (!configured()) throw new Error("no_url");
    const res = await fetch(gasUrl(), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("http_" + res.status);
    return res.json();
  }

  /** ¿Este DNI ya recibió entrega? (local + cola; servidor opcional) */
  async function checkYaEntregado(dni, opts) {
    const key = String(dni || "").replace(/\D/g, "").slice(-8);
    if (!/^\d{8}$/.test(key)) return { ok: false, ya_entregado: false, error: "dni_invalido" };
    const quick = !!(opts && opts.localOnly);

    const local = (AppData.listEntregas() || []).find(
      (r) => String(r.dni).replace(/\D/g, "").slice(-8) === key
    );
    if (local) {
      return { ok: true, ya_entregado: true, error: "ya_entregado", fuente: "local", entrega: local };
    }

    if (global.SyncQueue && SyncQueue.hasPendingDni(key)) {
      return { ok: true, ya_entregado: true, error: "ya_entregado", fuente: "cola" };
    }

    if (quick || !configured()) {
      return { ok: true, ya_entregado: false, fuente: "local" };
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return { ok: true, ya_entregado: false, fuente: "offline", offline: true };
    }

    try {
      const data = await getJson({ path: "check", dni: key });
      return { ...data, fuente: "server" };
    } catch (_) {
      return { ok: true, ya_entregado: false, fuente: "offline", offline: true };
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
      fundo: record.fundo,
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
      payload,
    });
    return { ...data, clientId };
  }

  async function fetchEntregas(opts) {
    opts = opts || {};
    if (!configured()) throw new Error("no_url");
    const params = {};
    if (opts.fecha) params.fecha = opts.fecha;
    if (opts.desde) params.desde = opts.desde;
    if (opts.hasta) params.hasta = opts.hasta;
    const data = await getJson(params);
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
    checkYaEntregado,
    postEntrega,
    fetchEntregas,
    login,
  };
})(window);
