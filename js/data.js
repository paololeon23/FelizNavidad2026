/**
 * Catálogo de trabajadores desde data/trabajadores.json
 */
(function (global) {
  "use strict";

  /** Espejo de Code.gs OPERATORS — solo para login offline */
  const OPERATORS = [
    {
      dni: "70840494",
      nombre: "MARIALENA MEDALITH CHÁVEZ ARGOMEDO",
      pass: "708404940",
    },
    {
      dni: "46762564",
      nombre: "ELIANA BEATRIZ MUÑOZ TORRES",
      pass: "467625641",
    },
    {
      dni: "70839380",
      nombre: "PAOLO LEON ANTUNEZ",
      pass: "708393802",
    },
  ];
  const RANGOS = ["0-2", "3-5", "6-10", "11-14", "15-18"];
  const STORE_KEY = "qberries_entregas_2026";
  const SESSION_KEY = "qb_session_v1";
  const CATALOG_URL = "data/trabajadores.json";

  /** @type {Record<string, object>} */
  let WORKERS = {};
  let catalogReady = false;
  let catalogError = null;

  function normalizeDni(dni) {
    return String(dni || "").replace(/\D/g, "").slice(-8);
  }

  function mapEntry(dni, raw) {
    const nombre = String((raw && raw.nombre) || "").trim();
    const area = String((raw && (raw.cargo || raw.area)) || "Cosecha").trim();
    return {
      dni,
      nombre,
      area,
      fundo: String((raw && raw.fundo) || "").trim() || "—",
      hijos: Array.isArray(raw && raw.hijos) ? raw.hijos : [],
    };
  }

  function ingestByDni(byDni) {
    const next = {};
    Object.keys(byDni || {}).forEach((key) => {
      const dni = normalizeDni(key);
      if (!/^\d{8}$/.test(dni)) return;
      next[dni] = mapEntry(dni, byDni[key]);
    });
    WORKERS = next;
    catalogReady = true;
  }

  const ready = fetch(CATALOG_URL, { cache: "no-store" })
    .then((res) => {
      if (!res.ok) throw new Error("http_" + res.status);
      return res.json();
    })
    .then((data) => {
      ingestByDni((data && data.byDni) || data || {});
      return WORKERS;
    })
    .catch((err) => {
      catalogError = err;
      catalogReady = false;
      console.warn("No se pudo cargar trabajadores.json", err);
      return WORKERS;
    });

  function findWorker(dni) {
    const key = normalizeDni(dni);
    return WORKERS[key] || null;
  }

  function listEntregas() {
    try {
      const list = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function saveEntrega(record) {
    const list = listEntregas();
    list.unshift(record);
    localStorage.setItem(STORE_KEY, JSON.stringify(list.slice(0, 500)));
    return record;
  }

  function loginLocal(user, pass) {
    const dni = normalizeDni(user);
    const clave = String(pass == null ? "" : pass);
    const op = OPERATORS.find((o) => o.dni === dni && o.pass === clave);
    if (!op) {
      return { ok: false, error: "credenciales_invalidas" };
    }
    return { ok: true, auth: true, dni: op.dni, nombre: op.nombre, offline: true };
  }

  function saveSession(user) {
    const payload = {
      dni: String(user.dni || ""),
      nombre: String(user.nombre || ""),
      at: new Date().toISOString(),
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(payload));
    return payload;
  }

  function readSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !data.dni) return null;
      return data;
    } catch (_) {
      return null;
    }
  }

  /** Cierra sesión de operador — NO borra entregas ni cola */
  function clearSession() {
    localStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem("qb_session");
    sessionStorage.removeItem("qb_entregas");
  }

  global.AppData = {
    get WORKERS() {
      return WORKERS;
    },
    OPERATORS,
    SESSION_KEY,
    RANGOS,
    ready,
    isReady: () => catalogReady,
    catalogError: () => catalogError,
    findWorker,
    saveEntrega,
    listEntregas,
    loginLocal,
    saveSession,
    readSession,
    clearSession,
  };
})(window);
