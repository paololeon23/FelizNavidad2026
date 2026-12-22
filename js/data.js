/**
 * Catálogo: data/personal_trabajadores.json (DNI)
 * Hijos: data/hijos_trabajadores.json (DNI_Padre → trabajador)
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
  const PERSONAL_URL = "data/personal_trabajadores.json";
  const HIJOS_URL = "data/hijos_trabajadores.json";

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

  /** DNI de hijo: 8 o 9 dígitos. No recortar a 8. */
  function normalizeHijoDni(dni) {
    return String(dni || "").replace(/\D/g, "");
  }

  function cleanName(value) {
    return String(value || "")
      .replace(/\s*,\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function rangoForEdad(edad) {
    const n = Number(edad);
    if (!Number.isFinite(n) || n < 0) return "—";
    if (n <= 2) return "0-2";
    if (n <= 5) return "3-5";
    if (n <= 10) return "6-10";
    if (n <= 14) return "11-14";
    if (n <= 18) return "15-18";
    return String(n);
  }

  function mapHijo(raw) {
    const edadNum = Number(raw && raw.Edad);
    const edad = Number.isFinite(edadNum) ? edadNum : 0;
    return {
      dni: normalizeHijoDni(raw && raw.DNI_Hijo),
      nombre: cleanName(raw && raw.Nombres_Hijo),
      edad,
      fecha_nacimiento: String((raw && raw.Fecha_Nacimiento) || "").trim(),
      sexo: String((raw && raw.Sexo) || "")
        .trim()
        .toUpperCase(),
      rango: rangoForEdad(edad),
    };
  }

  function mapWorker(raw) {
    const dni = normalizeDni(raw && raw.DNI);
    return {
      dni,
      nombre: cleanName(raw && (raw["Nombres y Apellidos"] || raw.nombre)),
      area: cleanName(raw && (raw["ÁREA"] || raw.AREA || raw.area)) || "—",
      cargo: cleanName(raw && (raw.Cargo || raw.cargo)) || "—",
      fundo: cleanName(raw && (raw.Cargo || raw.cargo || raw.fundo)) || "—",
      hijos: [],
    };
  }

  function ingestCatalog(personal, hijos) {
    const next = {};
    (Array.isArray(personal) ? personal : []).forEach((row) => {
      const worker = mapWorker(row);
      if (!/^\d{8}$/.test(worker.dni) || !worker.nombre) return;
      next[worker.dni] = worker;
    });

    (Array.isArray(hijos) ? hijos : []).forEach((row) => {
      const padre = normalizeDni(row && row.DNI_Padre);
      const worker = next[padre];
      // Solo enlaza si el padre está en los 890. Huérfanos no se inventan.
      if (!worker) return;
      const hijo = mapHijo(row);
      if (!hijo.nombre) return;
      const dup = worker.hijos.some(
        (h) =>
          (hijo.dni && h.dni === hijo.dni) ||
          (!hijo.dni && h.nombre === hijo.nombre && h.fecha_nacimiento === hijo.fecha_nacimiento)
      );
      if (!dup) worker.hijos.push(hijo);
    });

    Object.keys(next).forEach((dni) => {
      next[dni].hijos.sort((a, b) => {
        if (b.edad !== a.edad) return b.edad - a.edad;
        return String(a.nombre).localeCompare(String(b.nombre), "es");
      });
    });

    WORKERS = next;
    catalogReady = true;
  }

  function fetchJson(url) {
    return fetch(url, { cache: "no-store" }).then((res) => {
      if (!res.ok) throw new Error("http_" + res.status + " " + url);
      return res.json();
    });
  }

  const ready = Promise.all([fetchJson(PERSONAL_URL), fetchJson(HIJOS_URL)])
    .then(([personal, hijos]) => {
      ingestCatalog(personal, hijos);
      return WORKERS;
    })
    .catch((err) => {
      catalogError = err;
      catalogReady = false;
      console.warn("No se pudo cargar personal/hijos", err);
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
      cargo: String((row && (row.cargo || row.fundo)) || ""),
      fundo: String((row && (row.cargo || row.fundo)) || ""),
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
   * El GET dijo que este DNI ya no está en el servidor.
   * Quita la copia local, salvo cola o guardado aún no enviado.
   */
  function dropServerEntrega(dni) {
    hydrateEntregas();
    const key = normalizeDni(dni);
    if (!/^\d{8}$/.test(key)) return false;
    if (isPendingDni(key)) return false;
    const row = entregaIndex.get(key);
    if (!row || row.pending_sync) return false;
    memEntregas = (memEntregas || []).filter(
      (item) => normalizeDni(item && item.dni) !== key
    );
    rebuildEntregaIndex();
    persistEntregas();
    return true;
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

  /** Borra entregas guardadas en este celular. El catálogo de trabajadores se queda. */
  function clearEntregas() {
    memEntregas = [];
    rebuildEntregaIndex();
    try {
      localStorage.removeItem(STORE_KEY);
    } catch (_) {
      persistEntregas();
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
    clearEntregas,
    mergeServerEntrega,
    dropServerEntrega,
    reconcileServerEntregas,
    loginLocal,
    saveSession,
    readSession,
    clearSession,
  };
})(window);
