/**
 * QBerries · Entrega Canastas y Juguetes — Google Apps Script
 * Pegar en Extensiones → Apps Script. Implementar como Web App:
 *   Ejecutar como: yo   ·   Quién tiene acceso: Cualquiera
 *
 * Hojas: Entregas, Hijos
 * Un trabajador (DNI) solo puede registrarse UNA vez (toda la campaña).
 *
 * POST { clientId, type: "entrega", payload: {...} }
 * GET  /exec                         → ping
 * GET  /exec?fecha=YYYY-MM-DD        → entregas de esa fecha
 * GET  /exec?desde=&hasta=           → rango
 * GET  /exec?dni=70839380            → ¿ya entregó?
 * GET  /exec?path=check&dni=...      → { ok, ya_entregado }
 *
 * Tras pegar: guardar → setupSheets() una vez → Implementar.
 */

var CACHE_TTL_SEC = 21600;
var APP_VERSION = "1.4.2";
var TZ = "America/Lima";
var TOKEN_TTL_MS = 18 * 60 * 60 * 1000;

/** Solo estas 3 personas pueden iniciar sesión en la app */
var OPERATORS = [
  {
    dni: "70840494",
    nombre: "MARIALENA MEDALITH CHÁVEZ ARGOMEDO",
    pass: "708404940"
  },
  {
    dni: "46762564",
    nombre: "ELIANA BEATRIZ MUÑOZ TORRES",
    pass: "467625641"
  },
  {
    dni: "70839380",
    nombre: "PAOLO LEON ANTUNEZ",
    pass: "708393802"
  }
];

var COLS_ENTREGAS = [
  "fecha_local",
  "hora_escaneada",
  "trabajador_dni",
  "trabajador_nombre",
  "area",
  "cargo",
  "canasta",
  "juguetes",
  "hijos_count",
  "status",
  "client_id"
];

var COLS_HIJOS = [
  "fecha_local",
  "hora_escaneada",
  "trabajador_dni",
  "hijo_nombre",
  "hijo_edad",
  "hijo_rango"
];

var PACK_MEMO = {};

function doGet(e) {
  var q = (e && e.parameter) ? e.parameter : {};
  var path = String(q.path || q.ruta || "").toLowerCase();
  var dni = onlyDni(q.dni || q.documento || "");

  // Nunca login por GET: la clave no debe viajar en la URL
  if (path === "login" || q.login === "1") {
    return jsonOut({ ok: false, error: "usa_post", message: "Login solo por POST" });
  }

  if (path === "setup") {
    return jsonOut({ ok: false, error: "prohibido" });
  }

  // Ping liviano para detectar red (sin listar entregas)
  // rev cambia si hay un alta o una baja en Entregas
  if (!path && !q.fecha && !q.desde && !q.hasta && !dni && q.check !== "1") {
    return jsonOut({
      ok: true,
      ping: true,
      version: APP_VERSION,
      app: "QBerries Entrega Navidad",
      time: new Date().toISOString(),
      timezone: TZ,
      rev: sheetRev()
    });
  }

  if (!requireOpToken(q.token || q.auth_token)) {
    return jsonOut({ ok: false, error: "auth", message: "Sesion invalida. Vuelve a iniciar sesion." });
  }

  if (path === "sync") {
    return jsonOut({
      ok: true,
      sync: true,
      version: APP_VERSION,
      rev: sheetRev(),
      entregas: listEntregasLite()
    });
  }

  if (path === "check" || q.check === "1" || (dni && !q.fecha && !q.desde && path !== "reporte")) {
    return jsonOut(checkEntrega(dni));
  }

  var range = dateRangeFromQuery(q);
  var list = listEntregas(range.desde, range.hasta);
  return jsonOut({
    ok: true,
    ping: true,
    version: APP_VERSION,
    app: "QBerries Entrega Navidad",
    time: new Date().toISOString(),
    timezone: TZ,
    fecha: range.desde === range.hasta ? range.desde : "",
    desde: range.desde,
    hasta: range.hasta,
    total: list.length,
    entregas: list
  });
}

function doPost(e) {
  var raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : "";
  var body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    return jsonOut({ ok: false, error: "json_invalido" });
  }

  var action = String(body.action || body.accion || body.type || "").toLowerCase();
  if (action === "login") {
    return jsonOut(loginAuth(body.user || body.usuario || body.dni, body.pass || body.password || body.clave));
  }
  if (action === "check") {
    if (!requireOpToken(body.token || body.auth_token)) {
      return jsonOut({ ok: false, error: "auth", ya_entregado: false });
    }
    return jsonOut(checkEntrega(onlyDni(body.dni)));
  }

  if (isEntregaPayload(body)) {
    if (!requireOpToken(body.token || body.auth_token)) {
      return jsonOut({ ok: false, saved: false, error: "auth" });
    }
    return saveEntrega(body);
  }

  return jsonOut({ ok: false, error: "peticion_desconocida" });
}

/**
 * Valida DNI + contraseña exacta contra OPERATORS.
 * user = DNI (8 dígitos). pass debe coincidir carácter por carácter.
 */
function appSecret() {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty("APP_SECRET");
  if (!secret) {
    secret = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty("APP_SECRET", secret);
  }
  return secret;
}

function hmacHex(text) {
  var raw = Utilities.computeHmacSha256Signature(String(text), appSecret());
  return Utilities.base64EncodeWebSafe(raw);
}

function makeOpToken(dni) {
  var exp = Date.now() + TOKEN_TTL_MS;
  var payload = String(dni) + "|" + String(exp);
  return Utilities.base64EncodeWebSafe(payload + "|" + hmacHex(payload));
}

function requireOpToken(token) {
  try {
    var raw = Utilities.newBlob(Utilities.base64DecodeWebSafe(String(token || ""))).getDataAsString();
    var parts = String(raw || "").split("|");
    if (parts.length !== 3) return false;
    var dni = onlyDni(parts[0]);
    var exp = Number(parts[1]);
    var sig = String(parts[2] || "");
    if (!/^\d{8}$/.test(dni) || !exp || Date.now() > exp) return false;
    if (hmacHex(dni + "|" + parts[1]) !== sig) return false;
    for (var i = 0; i < OPERATORS.length; i++) {
      if (OPERATORS[i].dni === dni) return true;
    }
    return false;
  } catch (e) {
    return false;
  }
}

function loginAuth(userRaw, passRaw) {
  var user = onlyDni(userRaw);
  var pass = String(passRaw == null ? "" : passRaw);
  if (!/^\d{8}$/.test(user)) {
    return { ok: false, error: "usuario_invalido", message: "Usuario debe ser DNI de 8 digitos" };
  }
  if (!pass) {
    return { ok: false, error: "clave_vacia", message: "Ingresa la contraseña" };
  }

  var i;
  for (i = 0; i < OPERATORS.length; i++) {
    var op = OPERATORS[i];
    if (op.dni === user && op.pass === pass) {
      return {
        ok: true,
        auth: true,
        dni: op.dni,
        nombre: op.nombre,
        token: makeOpToken(op.dni),
        version: APP_VERSION
      };
    }
  }

  return {
    ok: false,
    error: "credenciales_invalidas",
    message: "Usuario o contraseña incorrectos"
  };
}

function isEntregaPayload(body) {
  if (!body || typeof body !== "object") return false;
  if (body.payload && typeof body.payload === "object") return true;
  if (body.clientId && (body.type === "entrega" || body.type === "navidad")) return true;
  return false;
}

function checkEntrega(dni) {
  if (!/^\d{8}$/.test(dni)) {
    return { ok: false, error: "dni_invalido", ya_entregado: false };
  }
  var hit = findEntregaByDni(dni);
  if (hit) {
    return {
      ok: true,
      ya_entregado: true,
      error: "ya_entregado",
      entrega: normalizeEntregaCache(hit)
    };
  }
  return { ok: true, ya_entregado: false };
}

function saveEntrega(body) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonOut({ ok: false, error: "lock_timeout" });
  }
  try {
    var clientId = String(body.clientId || "").trim();
    if (clientId && clientIdSeen(clientId)) {
      return jsonOut({ ok: true, saved: true, duplicate: true, ya_entregado: true });
    }

    var p = body.payload || body;
    var dni = onlyDni(p.dni || p.trabajador_dni);
    if (!/^\d{8}$/.test(dni)) {
      return jsonOut({ ok: false, error: "dni_invalido" });
    }

    var existing = findEntregaByDni(dni);
    if (existing) {
      if (clientId) clientIdMark(clientId);
      var existingNorm = normalizeEntregaCache(existing);
      markDniEntregado(dni, existingNorm);
      return jsonOut({
        ok: false,
        saved: false,
        ya_entregado: true,
        duplicate: true,
        error: "ya_entregado",
        entrega: existingNorm
      });
    }

    var fecha = fechaDelPedido(p.fecha_local || p.fecha);
    var hora = cell(p.hora_escaneada || p.hora_local || p.hora, 20) || limaHora();
    var nombre = cell(p.nombre || p.trabajador_nombre, 120).toUpperCase();
    var area = cell(p.area, 60);
    var cargo = cell(p.cargo || p.fundo, 80);
    var canasta = boolCheck(p.canasta);
    var juguetes = boolCheck(p.juguetes != null ? p.juguetes : p.regalos);
    var hijos = Array.isArray(p.hijos) ? p.hijos : [];
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var packE = ensureEntregasSheet(ss);
    var packH = ensureHijosSheet(ss);

    appendEntrega(packE, {
      fecha: fecha,
      hora: hora,
      dni: dni,
      nombre: nombre,
      area: area,
      cargo: cargo,
      canasta: canasta,
      juguetes: juguetes,
      hijos_count: hijos.length,
      status: "confirmed",
      client_id: clientId
    });

    writeHijos(packH, hijos, {
      fecha: fecha,
      hora: hora,
      dni: dni
    });

    // (checks canasta/juguetes se insertan en appendEntrega)

    if (clientId) clientIdMark(clientId);
    var savedEntrega = {
      dni: dni,
      nombre: nombre,
      fecha: fecha,
      hora: hora,
      canasta: canasta,
      juguetes: juguetes,
      regalos: juguetes
    };
    markDniEntregado(dni, savedEntrega);

    return jsonOut({
      ok: true,
      saved: true,
      duplicate: false,
      ya_entregado: false,
      dni: dni,
      hijos: hijos.length,
      entrega: savedEntrega
    });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

/**
 * GET check lee SIEMPRE la hoja. Un registro nuevo o un cambio
 * (canasta/juguetes/cancelado) se ve en el siguiente GET, sin cache viejo.
 * El cache se reescribe despues, como espejo, nunca como verdad unica.
 */
function findEntregaByDni(dni) {
  if (!/^\d{8}$/.test(dni)) return null;

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var pack = ensureEntregasSheet(ss);
  var sh = pack.sh;
  var last = sh.getLastRow();
  if (last < 2) {
    clearDniEntregado(dni);
    return null;
  }
  var lastCol = Math.max(sh.getLastColumn(), COLS_ENTREGAS.length);
  var start = 2;
  var values = sh.getRange(start, 1, last - start + 1, lastCol).getValues();
  for (var i = values.length - 1; i >= 0; i--) {
    var row = values[i];
    if (onlyDni(val(pack, row, "trabajador_dni")) !== dni) continue;
    if (normStatus(val(pack, row, "status")) === "cancelled") continue;
    var hit = normalizeEntregaCache({
      dni: dni,
      nombre: String(val(pack, row, "trabajador_nombre") || ""),
      fecha: normFecha(val(pack, row, "fecha_local")),
      hora: normHora(val(pack, row, "hora_escaneada")),
      canasta: isChecked(val(pack, row, "canasta")),
      juguetes: isChecked(val(pack, row, "juguetes")),
      regalos: isChecked(val(pack, row, "juguetes"))
    });
    markDniEntregado(dni, hit);
    return hit;
  }

  clearDniEntregado(dni);
  return null;
}

function sheetRev() {
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Entregas");
    if (!sh) return "0";
    var last = sh.getLastRow();
    if (last < 2) return "1:" + String(last);
    var lastCol = Math.max(sh.getLastColumn(), 1);
    var hdrs = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    var map = mapFromHeaders(hdrs);
    var col = map.trabajador_dni || 3;
    var dnis = sh.getRange(2, col, last - 1, 1).getValues();
    var acc = last;
    for (var i = 0; i < dnis.length; i++) {
      var d = onlyDni(dnis[i][0]);
      for (var c = 0; c < d.length; c++) {
        acc = ((acc << 5) - acc + d.charCodeAt(c)) | 0;
      }
    }
    return String(last) + ":" + String(acc);
  } catch (e) {
    return "0";
  }
}

/** Lista liviana para que cada celular se ponga al dia (sin hijos, sin tope) */
function listEntregasLite() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var pack = ensureEntregasSheet(ss);
  var sh = pack.sh;
  var last = sh.getLastRow();
  if (last < 2) return [];
  var lastCol = Math.max(sh.getLastColumn(), COLS_ENTREGAS.length);
  var values = sh.getRange(2, 1, last - 1, lastCol).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    if (normStatus(val(pack, row, "status")) === "cancelled") continue;
    var dni = onlyDni(val(pack, row, "trabajador_dni"));
    if (!/^\d{8}$/.test(dni)) continue;
    out.push({
      dni: dni,
      nombre: String(val(pack, row, "trabajador_nombre") || ""),
      area: String(val(pack, row, "area") || ""),
      cargo: cargoDeFila(pack, row),
      fundo: cargoDeFila(pack, row),
      canasta: isChecked(val(pack, row, "canasta")),
      juguetes: isChecked(val(pack, row, "juguetes")),
      regalos: isChecked(val(pack, row, "juguetes")),
      fecha: normFecha(val(pack, row, "fecha_local")),
      hora: normHora(val(pack, row, "hora_escaneada"))
    });
  }
  return out;
}

function listEntregas(desde, hasta) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var pack = ensureEntregasSheet(ss);
  var sh = pack.sh;
  var last = sh.getLastRow();
  if (last < 2) return [];
  var lastCol = Math.max(sh.getLastColumn(), COLS_ENTREGAS.length);
  var start = 2;
  var values = sh.getRange(start, 1, last - start + 1, lastCol).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var fecha = normFecha(val(pack, row, "fecha_local"));
    if (!fecha || fecha < desde || fecha > hasta) continue;
    if (normStatus(val(pack, row, "status")) === "cancelled") continue;
    var dni = onlyDni(val(pack, row, "trabajador_dni"));
    if (!/^\d{8}$/.test(dni)) continue;
    out.push({
      dni: dni,
      nombre: String(val(pack, row, "trabajador_nombre") || ""),
      area: String(val(pack, row, "area") || ""),
      cargo: cargoDeFila(pack, row),
      fundo: cargoDeFila(pack, row),
      canasta: isChecked(val(pack, row, "canasta")),
      juguetes: isChecked(val(pack, row, "juguetes")),
      regalos: isChecked(val(pack, row, "juguetes")),
      hijos_count: Number(val(pack, row, "hijos_count")) || 0,
      fecha: fecha,
      hora: normHora(val(pack, row, "hora_escaneada")),
      hijos: listHijosForDni(dni, fecha)
    });
  }
  return out;
}

function listHijosForDni(dni, fecha) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var pack = ensureHijosSheet(ss);
  var sh = pack.sh;
  var last = sh.getLastRow();
  if (last < 2) return [];
  var lastCol = Math.max(sh.getLastColumn(), COLS_HIJOS.length);
  var start = 2;
  var values = sh.getRange(start, 1, last - start + 1, lastCol).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    if (onlyDni(val(pack, row, "trabajador_dni")) !== dni) continue;
    if (fecha && !fechaEs(val(pack, row, "fecha_local"), fecha)) continue;
    out.push({
      nombre: String(val(pack, row, "hijo_nombre") || ""),
      edad: Number(val(pack, row, "hijo_edad")) || 0,
      rango: String(val(pack, row, "hijo_rango") || "")
    });
  }
  return out;
}

function appendEntrega(pack, rec) {
  var at = pack.sh.getLastRow() + 1;
  stampDniColumns(pack.sh, pack, at, 1);
  pack.sh.getRange(at, 1, 1, pack.width).setValues([entregaRow(pack, rec)]);
  try {
    if (pack.map.canasta) {
      var cCan = pack.sh.getRange(at, pack.map.canasta);
      cCan.insertCheckboxes();
      cCan.setValue(!!rec.canasta);
    }
    if (pack.map.juguetes) {
      var cJug = pack.sh.getRange(at, pack.map.juguetes);
      cJug.insertCheckboxes();
      cJug.setValue(!!rec.juguetes);
    }
  } catch (eChk) {
    /* si falla checkbox, ya quedó TRUE/FALSE en la celda */
  }
}

function writeHijos(pack, hijos, meta) {
  if (!hijos || !hijos.length) return 0;
  var rows = [];
  for (var i = 0; i < hijos.length; i++) {
    var h = hijos[i] || {};
    var nom = cell(h.nombre, 80);
    if (!nom) continue;
    rows.push(hijoRow(pack, {
      fecha: meta.fecha,
      hora: meta.hora,
      dni: meta.dni,
      nombre: nom,
      edad: Number(h.edad) || 0,
      rango: cell(h.rango, 20)
    }));
  }
  if (!rows.length) return 0;
  var writeAt = pack.sh.getLastRow() + 1;
  stampDniColumns(pack.sh, pack, writeAt, rows.length);
  pack.sh.getRange(writeAt, 1, rows.length, pack.width).setValues(rows);
  return rows.length;
}

function entregaRow(pack, rec) {
  var row = [];
  for (var i = 0; i < pack.width; i++) row.push("");
  setCol(pack, row, "fecha_local", fechaCell(rec.fecha));
  setCol(pack, row, "hora_escaneada", rec.hora);
  setCol(pack, row, "trabajador_dni", dniCell(rec.dni));
  setCol(pack, row, "trabajador_nombre", rec.nombre);
  setCol(pack, row, "area", rec.area);
  setCol(pack, row, "cargo", rec.cargo || rec.fundo);
  setCol(pack, row, "canasta", !!rec.canasta);
  setCol(pack, row, "juguetes", !!rec.juguetes);
  setCol(pack, row, "hijos_count", rec.hijos_count || 0);
  setCol(pack, row, "status", rec.status || "confirmed");
  setCol(pack, row, "client_id", cell(rec.client_id, 80));
  return row;
}

function hijoRow(pack, rec) {
  var row = [];
  for (var i = 0; i < pack.width; i++) row.push("");
  setCol(pack, row, "fecha_local", fechaCell(rec.fecha));
  setCol(pack, row, "hora_escaneada", rec.hora);
  setCol(pack, row, "trabajador_dni", dniCell(rec.dni));
  setCol(pack, row, "hijo_nombre", rec.nombre);
  setCol(pack, row, "hijo_edad", rec.edad);
  // Forzar texto: Sheets convierte "3-5" / "6-10" en fechas
  setCol(pack, row, "hijo_rango", "'" + String(rec.rango || ""));
  return row;
}

function ensureEntregasSheet(ss) {
  return ensureNamedSheet(ss, "Entregas", COLS_ENTREGAS);
}

function ensureHijosSheet(ss) {
  return ensureNamedSheet(ss, "Hijos", COLS_HIJOS);
}

function ensureNamedSheet(ss, name, headers) {
  if (PACK_MEMO[name]) return PACK_MEMO[name];
  var sh = sheetReady(ss, name, headers);
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var hdrs = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var map = mapFromHeaders(hdrs);
  // Hoja vieja: la columna fundo ahora es cargo
  if (name === "Entregas" && map.fundo && !map.cargo) {
    sh.getRange(1, map.fundo).setValue("cargo").setFontWeight("bold");
    map.cargo = map.fundo;
    delete map.fundo;
  }
  for (var j = 0; j < headers.length; j++) {
    if (!map[headers[j]]) {
      var col = sh.getLastColumn() + 1;
      sh.getRange(1, col).setValue(headers[j]).setFontWeight("bold");
      map[headers[j]] = col;
    }
  }
  paintSheetHead(sh);
  var pack = { sh: sh, map: map, width: packWidth(map) };
  PACK_MEMO[name] = pack;
  return pack;
}

function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  PACK_MEMO = {};
  var e = ensureEntregasSheet(ss);
  var h = ensureHijosSheet(ss);
  paintSheetHead(e.sh);
  paintSheetHead(h.sh);
}

/* ——— helpers ——— */

function clientIdSeen(clientId) {
  if (!clientId) return false;
  try {
    if (CacheService.getScriptCache().get("id:" + clientId)) return true;
  } catch (e) { /* ignore */ }
  return false;
}

function clientIdMark(clientId) {
  if (!clientId) return;
  try {
    CacheService.getScriptCache().put("id:" + clientId, "1", CACHE_TTL_SEC);
  } catch (e) { /* ignore */ }
}

function normalizeEntregaCache(raw) {
  var e = raw && typeof raw === "object" ? raw : {};
  var juguetes = !!(e.juguetes != null ? e.juguetes : e.regalos);
  return {
    dni: onlyDni(e.dni) || "",
    nombre: String(e.nombre || ""),
    fecha: String(e.fecha || ""),
    hora: String(e.hora || ""),
    canasta: !!e.canasta,
    juguetes: juguetes,
    regalos: juguetes,
    cached: !!e.cached
  };
}

function readEntregaCache(dni) {
  try {
    var raw = CacheService.getScriptCache().get("ent:" + dni);
    if (!raw) return null;
    // Legacy: solo marcaba "1" → hit sin detalle
    if (raw === "1") return { hit: true, completo: false, entrega: null };
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { hit: true, completo: false, entrega: null };
    }
    var entrega = normalizeEntregaCache(parsed);
    var completo = !!(entrega.fecha || entrega.hora || entrega.nombre);
    return { hit: true, completo: completo, entrega: entrega };
  } catch (e) {
    return null;
  }
}

/** Guarda en cache GET el detalle completo (canasta / juguetes / fecha / hora) */
function clearDniEntregado(dni) {
  if (!/^\d{8}$/.test(String(dni || ""))) return;
  try {
    CacheService.getScriptCache().remove("ent:" + dni);
  } catch (e) { /* ignore */ }
}

function markDniEntregado(dni, entrega) {
  if (!/^\d{8}$/.test(String(dni || ""))) return;
  try {
    var payload = normalizeEntregaCache(
      entrega && typeof entrega === "object"
        ? Object.assign({ dni: dni }, entrega)
        : { dni: dni }
    );
    // Si no hay detalle, al menos marca presencia (y el próximo check irá a Sheets)
    var value = payload.fecha || payload.hora || payload.nombre
      ? JSON.stringify(payload)
      : "1";
    CacheService.getScriptCache().put("ent:" + dni, value, CACHE_TTL_SEC);
  } catch (e) { /* ignore */ }
}

function boolCheck(v) {
  if (v === true || v === 1 || v === "1" || v === "TRUE" || v === "true") return true;
  if (v === false || v === 0 || v === "0" || v === "FALSE" || v === "false") return false;
  var s = String(v || "").toLowerCase();
  return s === "si" || s === "sí" || s === "entregada" || s === "entregados" || s === "x" || s === "✓";
}

function isChecked(v) {
  return boolCheck(v);
}

function setCol(pack, row, name, value) {
  var col = pack.map[name];
  if (!col) return;
  row[col - 1] = value == null ? "" : value;
}

function val(pack, row, name) {
  var col = pack.map[name];
  if (!col) return "";
  return row[col - 1];
}

function cargoDeFila(pack, row) {
  var cargo = String(val(pack, row, "cargo") || "").trim();
  if (cargo) return cargo;
  return String(val(pack, row, "fundo") || "").trim();
}

function mapFromHeaders(hdrs) {
  var map = {};
  for (var i = 0; i < hdrs.length; i++) {
    var key = String(hdrs[i] || "").toLowerCase().trim();
    if (key) map[key] = i + 1;
  }
  return map;
}

function packWidth(map) {
  var w = 0;
  for (var k in map) {
    if (map[k] > w) w = map[k];
  }
  return w;
}

function sheetReady(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (sh) return sh;
  sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  sh.getRange(1, 1, 1, headers.length).setFontWeight("bold");
  sh.setFrozenRows(1);
  return sh;
}

function paintSheetHead(sh) {
  var last = Math.max(sh.getLastColumn(), 1);
  var head = sh.getRange(1, 1, 1, last);
  head.setBackground("#5A9E28");
  head.setFontColor("#ffffff");
  head.setFontWeight("bold");
  head.setHorizontalAlignment("center");
  sh.setFrozenRows(1);
  sh.setRowHeight(1, 32);
}

function stampDniColumns(sh, pack, startRow, rowCount) {
  if (!sh || startRow < 2 || rowCount < 1) return;
  var cols = [];
  if (pack.map.trabajador_dni) cols.push(pack.map.trabajador_dni);
  for (var i = 0; i < cols.length; i++) {
    sh.getRange(startRow, cols[i], rowCount, 1).setNumberFormat("@");
  }
}

function onlyDni(raw) {
  if (typeof raw === "number" && isFinite(raw)) raw = String(Math.round(raw));
  var s = String(raw == null ? "" : raw).replace(/\D/g, "");
  if (s.length > 8) s = s.slice(-8);
  if (s.length >= 6 && s.length < 8) s = ("00000000" + s).slice(-8);
  return s;
}

function dniCell(raw) {
  var d = onlyDni(raw);
  return /^\d{8}$/.test(d) ? "'" + d : d;
}

function cell(v, max) {
  var s = String(v == null ? "" : v);
  s = s.replace(/[\u0000-\u001f]/g, " ").trim();
  if (/^[=+\-@|]/.test(s)) s = "'" + s;
  return s.slice(0, max || 180);
}

function limaFecha() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
}

function limaHora() {
  return Utilities.formatDate(new Date(), TZ, "HH:mm");
}

function fechaDelPedido(raw) {
  var hoy = limaFecha();
  var inDate = String(raw || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inDate)) return hoy;
  return inDate;
}

function fechaCell(iso) {
  var s = String(iso || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? "'" + s : s;
}

function fechaEs(v, fecha) {
  if (!fecha) return false;
  if (String(v || "").indexOf(fecha) >= 0) return true;
  return normFecha(v) === fecha;
}

function normFecha(v) {
  if (Object.prototype.toString.call(v) === "[object Date]" && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, TZ, "yyyy-MM-dd");
  }
  var s = String(v || "").trim();
  var m = s.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "";
}

function normHora(v) {
  if (Object.prototype.toString.call(v) === "[object Date]" && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, TZ, "HH:mm");
  }
  var s = String(v || "").trim();
  var m = s.match(/(\d{1,2}):(\d{2})/);
  if (!m) return limaHora();
  return ("0" + m[1]).slice(-2) + ":" + m[2];
}

function normStatus(v) {
  var s = String(v || "").toLowerCase();
  if (s === "cancelled" || s === "cancelada" || s === "cancelado") return "cancelled";
  return "confirmed";
}

function dateRangeFromQuery(q) {
  var hoy = limaFecha();
  var fecha = String(q.fecha || q.date || "").slice(0, 10);
  var desde = String(q.desde || q.from || "").slice(0, 10);
  var hasta = String(q.hasta || q.to || "").slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return { desde: fecha, hasta: fecha };
  if (/^\d{4}-\d{2}-\d{2}$/.test(desde) && /^\d{4}-\d{2}-\d{2}$/.test(hasta)) {
    return desde <= hasta ? { desde: desde, hasta: hasta } : { desde: hasta, hasta: desde };
  }
  return { desde: hoy, hasta: hoy };
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
