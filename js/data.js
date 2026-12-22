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
  /** @type {object[]|null} */
  let memEntregas = null;
  /** @type {Map<string, object>|null} */
  let entregaIndex = null;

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

  function rebuildEntregaIndex() {
    entregaIndex = new Map();
    (memEntregas || []).forEach((row) => {
      const key = normalizeDni(row && row.dni);
      if (/^\d{8}$/.test(key) && !entregaIndex.has(key)) {
        entregaIndex.set(key, row);
      }
    });
  }

  function hydrateEntregas() {
    if (memEntregas) return memEntregas;
    try {
      const list = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
      memEntregas = Array.isArray(list) ? list : [];
    } catch (_) {
      memEntregas = [];
    }
    rebuildEntregaIndex();
    return memEntregas;
  }

  function persistEntregas() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(memEntregas || []));
    } catch (err) {
      console.warn("Entregas: localStorage lleno, se mantienen en memoria", err);
    }
  }

  function listEntregas() {
    return hydrateEntregas().slice();
  }

  /** Búsqueda O(1) por DNI — no recorre 600 filas en cada escaneo */
  function findEntrega(dni) {
    hydrateEntregas();
    return (entregaIndex && entregaIndex.get(normalizeDni(dni))) || null;
  }

  function saveEntrega(record) {
    hydrateEntregas();
    const key = normalizeDni(record && record.dni);
    if (/^\d{8}$/.test(key) && entregaIndex.has(key)) {
      return entregaIndex.get(key);
    }
    memEntregas.unshift(record);
    if (/^\d{8}$/.test(key)) entregaIndex.set(key, record);
    persistEntregas();
    return record;
  }

  function isPendingDni(dni) {
    return !!(
      global.SyncQueue &&
      typeof SyncQueue.hasPendingDni === "function" &&
      SyncQueue.hasPendingDni(dni)
    );
  }

  /** Espejo del servidor: si otro operador registró o cambió, este celular se actualiza */
  function mergeServerEntrega(row) {
    hydrateEntregas();
    const key = normalizeDni(row && row.dni);
    if (!/^\d{8}$/.test(key)) return null;
    if (isPendingDni(key)) return entregaIndex.get(key) || null;

    const next = {
      dni: key,
      nombre: String((row && row.nombre) || ""),
      area: String((row && row.area) || ""),
      fundo: String((row && row.fundo) || ""),
      canasta: !!(row && row.canasta),
      regalos: !!(row && (row.regalos != null ? row.regalos : row.juguetes)),
      juguetes: !!(row && (row.juguetes != null ? row.juguetes : row.regalos)),
      hijos: Array.isArray(row && row.hijos) ? row.hijos : [],
      fecha: String((row && row.fecha) || ""),
      fecha_iso: String((row && (row.fecha_iso || row.fecha)) || ""),
      hora: String((row && row.hora) || ""),
      pending_sync: false,
      fuente: "server",
    };

    const prev = entregaIndex.get(key);
    if (prev) {
      Object.assign(prev, next, {
        hijos: next.hijos.length ? next.hijos : prev.hijos || [],
        at: prev.at || next.fecha_iso,
      });
      persistEntregas();
      return prev;
    }

    memEntregas.unshift(next);
    entregaIndex.set(key, next);
    persistEntregas();
    return next;
  }

  /**
   * Quita del celular lo que el servidor ya no tiene (cancelado / corregido),
   * sin tocar cola pendiente ni guardados aún no enviados.
   */
  function reconcileServerEntregas(seen) {
    hydrateEntregas();
    const keep = [];
    let changed = false;
    (memEntregas || []).forEach((row) => {
      const key = normalizeDni(row && row.dni);
      if (!/^\d{8}$/.test(key)) {
        keep.push(row);
        return;
      }
      if (row.pending_sync || isPendingDni(key) || (seen && seen[key])) {
        keep.push(row);
        return;
      }
      changed = true;
    });
    if (!changed) return;
    memEntregas = keep;
    rebuildEntregaIndex();
    persistEntregas();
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
    findEntrega,
    listEntregas,
    mergeServerEntrega,
    reconcileServerEntregas,
    loginLocal,
    saveSession,
    readSession,
    clearSession,
  };
})(window);
