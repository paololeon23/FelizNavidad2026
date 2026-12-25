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
var APP_VERSION = "1.4.7";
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
  "trabajador_nombre",
  "hijo_nombre",
  "hijo_dni",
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

  if (action === "completar_hijos") {
    if (!requireOpToken(body.token || body.auth_token)) {
      return jsonOut({ ok: false, error: "auth" });
    }
    return jsonOut(completarHijosExistentes());
  }

  if (action === "cuadrar_entregas") {
    if (!requireOpToken(body.token || body.auth_token)) {
      return jsonOut({ ok: false, error: "auth" });
    }
    return jsonOut(cuadrarEntregas());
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
      dni: dni,
      nombre: nombre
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
  var hijosPorDni = indexHijos();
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
      hijos: hijosDeFecha(hijosPorDni, dni, fecha)
    });
  }
  return out;
}

/** Lee la hoja Hijos una sola vez. Antes se releía entera por cada entrega. */
function indexHijos() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var pack = ensureHijosSheet(ss);
  var sh = pack.sh;
  var last = sh.getLastRow();
  var map = {};
  if (last < 2) return map;
  var lastCol = Math.max(sh.getLastColumn(), COLS_HIJOS.length);
  var values = sh.getRange(2, 1, last - 1, lastCol).getValues();
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var dni = onlyDni(val(pack, row, "trabajador_dni"));
    if (!/^\d{8}$/.test(dni)) continue;
    if (!map[dni]) map[dni] = [];
    map[dni].push({
      fecha: val(pack, row, "fecha_local"),
      hijo: {
        dni: String(val(pack, row, "hijo_dni") || "").replace(/\D/g, ""),
        nombre: String(val(pack, row, "hijo_nombre") || ""),
        edad: Number(val(pack, row, "hijo_edad")) || 0,
        rango: String(val(pack, row, "hijo_rango") || "")
      }
    });
  }
  return map;
}

function hijosDeFecha(map, dni, fecha) {
  var rows = map[dni] || [];
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    if (fecha && !fechaEs(rows[i].fecha, fecha)) continue;
    out.push(rows[i].hijo);
  }
  return out;
}

function listHijosForDni(dni, fecha) {
  return hijosDeFecha(indexHijos(), dni, fecha);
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
      trabajador: meta.nombre,
      hijo_dni: h.dni || h.DNI_Hijo || h.hijo_dni,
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
  setCol(pack, row, "trabajador_nombre", cell(rec.trabajador, 120).toUpperCase());
  setCol(pack, row, "hijo_dni", hijoDniCell(rec.hijo_dni));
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
  var pack = ensureNamedSheet(ss, "Hijos", COLS_HIJOS);
  if (!ordenarColumnasHijos(pack.sh)) return pack;
  PACK_MEMO.Hijos = null;
  var sh = pack.sh;
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var hdrs = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var map = mapFromHeaders(hdrs);
  pack = { sh: sh, map: map, width: packWidth(map) };
  PACK_MEMO.Hijos = pack;
  paintSheetHead(sh);
  return pack;
}

/** Deja Hijos en el orden pedido, moviendo columnas sin perder filas. */
function ordenarColumnasHijos(sh) {
  var moved = false;
  for (var i = 0; i < COLS_HIJOS.length; i++) {
    var want = i + 1;
    var lastCol = Math.max(sh.getLastColumn(), 1);
    var hdrs = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    var at = 0;
    for (var c = 0; c < hdrs.length; c++) {
      if (String(hdrs[c] || "").toLowerCase().trim() === COLS_HIJOS[i]) {
        at = c + 1;
        break;
      }
    }
    if (!at || at === want) continue;
    var dest = at > want ? want : want + 1;
    sh.moveColumns(sh.getRange(1, at, 1, 1), dest);
    moved = true;
  }
  return moved;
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
  if (pack.map.hijo_dni) cols.push(pack.map.hijo_dni);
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

/** DNI del hijo: se guarda tal cual, sin recortar (hay de 8 y de 9 dígitos) */
function hijoDniCell(raw) {
  var d = String(raw == null ? "" : raw).replace(/\D/g, "").slice(0, 12);
  return d ? "'" + d : "";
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

/** Completa filas viejas de Hijos: nombre del trabajador y DNI del hijo. No crea entregas. */
function completarHijosExistentes() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: "lock_timeout" };
  try {
    PACK_MEMO = {};
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var packE = ensureEntregasSheet(ss);
    var packH = ensureHijosSheet(ss);
    var nombres = {};
    var lastE = packE.sh.getLastRow();
    if (lastE >= 2) {
      var rowsE = packE.sh.getRange(2, 1, lastE - 1, packE.width).getValues();
      for (var i = 0; i < rowsE.length; i++) {
        var dniE = onlyDni(val(packE, rowsE[i], "trabajador_dni"));
        var nomE = String(val(packE, rowsE[i], "trabajador_nombre") || "").trim();
        if (dniE && nomE) nombres[dniE] = nomE;
      }
    }
    var lastH = packH.sh.getLastRow();
    if (lastH < 2) return { ok: true, filas: 0, dni: 0, nombre: 0, sin_cruce: 0 };
    var rowsH = packH.sh.getRange(2, 1, lastH - 1, packH.width).getValues();
    var colNom = packH.map.trabajador_nombre;
    var colDni = packH.map.hijo_dni;
    var outNom = [];
    var outDni = [];
    var nNom = 0;
    var nDni = 0;
    var sin = 0;
    for (var r = 0; r < rowsH.length; r++) {
      var padre = onlyDni(val(packH, rowsH[r], "trabajador_dni"));
      var actualNom = String(val(packH, rowsH[r], "trabajador_nombre") || "").trim();
      var actualDni = String(val(packH, rowsH[r], "hijo_dni") || "").replace(/\D/g, "");
      var hijoNom = String(val(packH, rowsH[r], "hijo_nombre") || "");
      if (!actualNom && nombres[padre]) {
        actualNom = nombres[padre];
        nNom += 1;
      }
      if (!actualDni) {
        var hallado = HIJO_DNI[claveHijo(padre, hijoNom)] || "";
        if (hallado) {
          actualDni = hallado;
          nDni += 1;
        } else if (hijoNom) {
          sin += 1;
        }
      }
      outNom.push([actualNom]);
      outDni.push([actualDni ? "'" + actualDni : ""]);
    }
    if (colNom) packH.sh.getRange(2, colNom, outNom.length, 1).setValues(outNom);
    if (colDni) {
      packH.sh.getRange(2, colDni, outDni.length, 1).setNumberFormat("@");
      packH.sh.getRange(2, colDni, outDni.length, 1).setValues(outDni);
    }
    return { ok: true, filas: rowsH.length, dni: nDni, nombre: nNom, sin_cruce: sin };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  } finally {
    lock.releaseLock();
  }
}

/** Cuadra canasta y juguetes. No crea entregas nuevas. */
function cuadrarEntregas() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: "lock_timeout" };
  try {
    PACK_MEMO = {};
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var packE = ensureEntregasSheet(ss);
    var packH = ensureHijosSheet(ss);
    var faltan = {
      "47555972": [{ dni: "79818672", nombre: "HUACCHA SAUCEDO MARITA LISETH", edad: 10, rango: "6-10" }],
      "76980187": [{ dni: "93016904", nombre: "TUCTO CAMPOS ALVARO DY ANGELO", edad: 4, rango: "3-5" }],
      "48383352": [{ dni: "79636611", nombre: "ESPINOZA VASQUEZ LUANA MAYALEN", edad: 10, rango: "6-10" }]
    };
    var last = packE.sh.getLastRow();
    if (last < 2) return { ok: true, canasta: 0, juguetes: 0 };
    var rows = packE.sh.getRange(2, 1, last - 1, packE.width).getValues();
    var nCan = 0;
    var nJug = 0;
    var hijosNuevos = 0;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (normStatus(val(packE, row, "status")) === "cancelled") continue;
      var dni = onlyDni(val(packE, row, "trabajador_dni"));
      if (!/^\d{8}$/.test(dni)) continue;
      var canasta = isChecked(val(packE, row, "canasta"));
      var juguetes = isChecked(val(packE, row, "juguetes"));
      var at = i + 2;
      if (juguetes && !canasta && packE.map.canasta) {
        packE.sh.getRange(at, packE.map.canasta).setValue(true);
        canasta = true;
        nCan += 1;
        clearDniEntregado(dni);
      }
      if (canasta && !juguetes && faltan[dni] && packE.map.juguetes) {
        packE.sh.getRange(at, packE.map.juguetes).setValue(true);
        if (packE.map.hijos_count) packE.sh.getRange(at, packE.map.hijos_count).setValue(faltan[dni].length);
        nJug += 1;
        clearDniEntregado(dni);
        if (!listHijosForDni(dni, "").length) {
          hijosNuevos += writeHijos(packH, faltan[dni], {
            fecha: normFecha(val(packE, row, "fecha_local")),
            hora: normHora(val(packE, row, "hora_escaneada")),
            dni: dni,
            nombre: String(val(packE, row, "trabajador_nombre") || "")
          });
        }
      }
    }
    return { ok: true, canasta: nCan, juguetes: nJug, hijos: hijosNuevos };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  } finally {
    lock.releaseLock();
  }
}

function claveHijo(dni, nombre) {
  var n = String(nombre || "").toUpperCase();
  try { n = n.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); } catch (e) {}
  n = n.replace(/[^A-Z0-9]+/g, " ").replace(/^\s+|\s+$/g, "");
  return String(dni || "") + "|" + n;
}

var HIJO_DNI = {
  "10456838|CORCINO BECERRA ELIANA SOFIA": "93415480",
  "18079719|ARANDA MARQUINA ADRIANO": "90892665",
  "18221117|RODRIGUEZ RODRIGUEZ FABIANA BELEN": "91706422",
  "18863592|RODRIGUEZ MUNOZ JOSEPH SMITH": "62380568",
  "18902867|MIRANDA IGLESIAS KATRIANA LUCIANA": "93199332",
  "18988314|HUAMAN ARAUJO AXEL LEONEL": "94751157",
  "19064680|LLAPO MELCHOR NILBER OLGIN": "81523299",
  "19075945|HERNANDEZ ESCOBAL YARITA YBETH": "81523282",
  "19701667|DOMINGUEZ IRAITA JORGE ANTHONY": "90425943",
  "27172236|RODRIGUEZ REVEROS AYLINI YADIRA": "81978663",
  "40322694|GRAUS RUIZ EMILI AISHA": "92813164",
  "40529770|BRICENO VALDIVIA GAEL JARED": "92694824",
  "40682928|BOCANEGRA OCAS ROSA IVANNA": "91778100",
  "40970170|SAONA RIVEROS YERCITA VERANELY": "81952979",
  "40996348|ALVAREZ GALVEZ ANGEL ADRIAN ALEJANDRO": "79945808",
  "41070370|LEON MENDEZ GESSIA JASIDA": "90978998",
  "41122865|ESCALANTE RODRIGUEZ GIANLUCA AUGUSTO": "90390975",
  "41159790|JULIAN OBESO YLIAM ESTER": "91713393",
  "41340584|FLORES ARCE KHAORIE EDITH SOLANGE": "92275400",
  "41509030|COTRINA IZQUIERDO ADRIANO GAEL": "91190970",
  "41529440|ABANTO RODRIGUEZ BACNER IVAN": "79789970",
  "41540460|JULCA POLO JHERALD JOSUE": "90203553",
  "41561056|SALDANA ORDONEZ LUNA MELEK": "92529701",
  "41613772|VIGO CAPRISTAN ELSA VALENTINA": "91389820",
  "41625610|GRAUS RUIZ EMILI AISHA": "92813164",
  "41823623|SIPIRAN TIRADO KIARA VALESKA": "90267698",
  "41834393|LUQUE MARTINEZ MATHIAS HERNANDO": "93730791",
  "41927043|RODRIGUEZ OLORTIGA JEANNIE FIORELLA": "91224754",
  "41978921|CASTRO MENGOLE YENSSAMIN DANIELITHA": "90136439",
  "41983070|GARCIA KOLQUE ANDY JEFERSON": "92101136",
  "42002758|HUAYLLA REYES YUSEIRI ANAE": "81836684",
  "42105194|AGREDA RODRIGUEZ YAMIL ADRIANO": "79583629",
  "42232876|CRUZ ALVARADO LIONEL MATHIAS": "79489457",
  "42391556|CHASNAMOTE VALENCIA NASLY CAORI": "63726561",
  "42391556|POLO DIONICIO HAROLD ALONSO": "81818016",
  "42416984|MELCHOR POLO DYLAN SAID": "81836653",
  "42436673|TORRES CASAS VALENTINO GAEL": "90520521",
  "42473643|SALDANA GOICOCHEA KEYLOR YACOB": "91850605",
  "42479113|RISCO RIOS ADRIAN VALENTINO": "79667523",
  "42485338|GARCIA GARCIA ANTHONY JHOSEP GADIEL": "91850325",
  "42587194|LOZANO YACILA ESTRELLINA MARINA": "90318220",
  "42588990|ALVARADO VARAS YAMILI ARACELI": "91812584",
  "42601264|MENDEZ LOPEZ ADRIAN MATHIAS": "92613247",
  "42603796|SANGAY TORRES ANA CRISTINA": "92175277",
  "42694960|MONZON PONCE ALESSIA XIOMARA YAMILETH": "91208532",
  "42699211|CAYPO PONCE MARVIN JHOEL": "90573117",
  "42905832|CRUZ HORNA ANGELA BRIGITH": "90913677",
  "42930820|RODRIGUEZ ARCE CAMILA YAMILET": "91336247",
  "43056531|MORENO PELAEZ OLWED FARID": "92684837",
  "43172648|GONZALES GOMEZ DULCE LUCERO": "81834940",
  "43174666|PERALTA HURTADO YASELI DAYANA": "90054863",
  "43410965|BOY CASTRO HELLEN MARIANA MELODY": "91843754",
  "43489627|VALDERRAMA AGUILAR ISAMAR ESTHER": "79931868",
  "43489627|VALDERRAMA AGUILAR MOISES FABIAN": "90784908",
  "43505320|VARGAS CHAVEZ DAYRON CAIN": "90685352",
  "43558894|GUITIERREZ DIAZ FARID SAID": "91040391",
  "43564949|RODRIGUEZ AVILA ROSA CAMILA": "90887046",
  "43583858|ALFARO PLASENCIA BRUCE ISAIAS": "81760660",
  "43662384|CUENCA TAFUR WILMER BENJAMIN": "91901342",
  "43729707|REYES GARCIA CRISTOFER MATHIAS": "81537474",
  "43729707|SARI GARCIA ALISSON ALIZZE": "92683910",
  "43734279|VALDIVIEZO GUEVARA LUIS JUNIOR": "79754735",
  "43759123|SANTOS HUAMAN KEVIN SMITH": "93693503",
  "43782678|QUITO VIGO GENESIS AYLEN": "79832245",
  "43843224|ANTICONA MUDARRA YANDI ESTRELLITA JHAVIN": "90539492",
  "43951818|JARA URIARTE KATERIN ELENA": "93313848",
  "44025729|TONGO ALCALDE ALAIA AYELET": "94690393",
  "44058786|DIOSES ALCANTARA ERICK YOSEMIR": "93178876",
  "44058786|DIOSES ALCANTARA LIAM ISMAEL": "79692338",
  "44066292|NAVIS VALVERDE YEFERSON ISMAEL": "63372542",
  "44083666|RIVEROS SAONA GRESSET AMILI": "91143323",
  "44143685|GRAUS LLAJARUNA GAEL ALEXANDER": "91732271",
  "44211424|NOLASCO ACOSTA LEONEL MATHIAS": "94286874",
  "44230986|BENITES SAMANA RAFAELLA BRIHANA": "81697601",
  "44353057|HUAYLLA RIVEROS DAILA ALITZA": "81952982",
  "44362126|RISCO VARGAS IVANNA SOPHIA": "94101819",
  "44373138|POLO DIONICIO MARVIN JHAEL": "81866706",
  "44399354|SAONA BRICENO TEOFILO GAEL": "91515040",
  "44435053|AMAYA SANCHEZ ALEXIA LIZBETH": "91657621",
  "44436351|RIVEROS LLAPO KYLIAN JENDERSON": "93163002",
  "44448394|LOPEZ OTINIANO JOSUEL ESAU": "90027407",
  "44493244|YARINGANO MONZON GENESIS NOEMI": "94653636",
  "44499086|NEYRA TORRES THAIS ALINA": "92880488",
  "44568145|RAMIREZ TICLIAHUANCA AARON GABRIEL": "93041653",
  "44571138|PUMAYALA GARCIA EDWARD JOSUE": "79942424",
  "44648366|VASQUEZ RAMIREZ NAHUM NEHEMIAS": "91895741",
  "44800209|VALLES TARAZONA ANDI YENER": "94803909",
  "45069798|GONZALES MENDOZA JUSTIN YADIEL": "82426786",
  "45206316|CARUAJULCA MOSTACERO STEVEN LIONEL": "93429818",
  "45518383|ZUMARAN GUTIERREZ JOSUE CRISTOBAL": "92051656",
  "45529546|FLORES SALAZAR ASTRID AILANY": "94283596",
  "45529546|FLORES SALAZAR KIARA ADHANARY": "90768298",
  "45601781|PERALTA JUAREZ DILAN YAIR": "91216658",
  "45608103|GAVIDIA LEON REITZEL CATALEYA": "93420105",
  "45713429|PELAES PELAEZ YON ALEXSIS": "92491357",
  "45738299|AGUSTIN HURTADO JHORDYN KARIM": "911883354",
  "45763247|GUTIERREZ TOLENTINO MAYLIN LUANA": "79589137",
  "45818791|DURAN HUARIPATA YATZURI SHANTALL": "90439084",
  "45861575|CORREA AGUIRRE ALDAIR ALESSANDRO": "92526719",
  "45972851|QUEZADA NEYRA DEIMAR GABRIEL": "79719494",
  "46023506|RIVEROS RODRIGUEZ ANDRE": "81836603",
  "46024807|CALDERON ROMERO DILAN GAEL": "92412818",
  "46241060|NIQUIN MARTINEZ KAORY ELIF": "90392988",
  "46268392|GUEVARA ROJAS ARIANA CAMILA": "94043604",
  "46403778|VARAS GONZALES JEYCOB ALEJANDRO": "90240482",
  "46406336|MENDOZA ESCOBAL JENYFER YASMIN": "81836662",
  "46471707|NIETO RUIZ DAYANA YASURITH": "91361101",
  "46506951|QUISPE RODRIGUEZ ISAAC JEREMIAS": "81376324",
  "46575304|ESCOBAL REYES SAYURI SOFIA": "82435320",
  "46632393|CARRETERO HORNA LUIS FRANCO": "79640739",
  "46724189|REYES SAONA YEYMAR": "81818054",
  "46746364|QUIROZ ROJAS GARENT DANILO": "90325665",
  "46793271|AREDO AVALOS JHONATAN ALDAIR": "91296715",
  "46877299|DIONICIO POLO JHANYURIE MARICELY": "81523265",
  "47015626|REYES POLO NOEL JAYDEN": "82022509",
  "47055637|TINEO SUAREZ RAISA ISABELLA": "92871948",
  "47177275|LUIS RIVEROS MAYKEL NEYDER": "82365354",
  "47201348|VARAS GONZALES JOSHUA YERACH": "91330391",
  "47201348|VARAS GONZALES YAMILET RAFAELA": "91330363",
  "47312853|MONZON PONCE ALESSIA XIOMARA YAMILETH": "91208532",
  "47438851|GUEVARA ROJAS AXEL GABRIEL": "92570226",
  "47480753|UTIA VILLANUEVA JORGE": "79636015",
  "47555972|HUACCHA SAUCEDO MARITA LISETH": "79818672",
  "47584769|FLORES GONZALES DYLAN STEVEN": "92197445",
  "47591336|FLORES PACHERRES ASHLY MASSIEL": "90016622",
  "47617324|SARI BRICENO ADRIEL EMANUEL": "91288459",
  "47619266|GRACIANO SAUCEDO TENCHI ESTEBAN ABEL": "90169005",
  "47703705|HORNA SAMANA EYMI SHANTALL": "93062810",
  "47735150|BALTODANO MARTINEZ EZIO SAID": "79846169",
  "47765463|AGUILAR RODRIGUEZ JADE MAEL": "94431640",
  "47773796|ESPINOZA ARENAS ALISON YAMILETH": "91204016",
  "47776604|JAUREGUI RIVERA KAORI VALERIA": "81348347",
  "47792898|ROJAS SEGURA GABY SELENY": "91909439",
  "47811732|YAHUARCANI PIZARRO ELIF CATALEYA": "930224627",
  "47917243|NURENA ANICETO DEREK MARTIN": "93411698",
  "47957013|ESPINOZA LOZANO THIAGO ESMITH": "81870345",
  "47958945|ARRESTEGUI QUIROZ MATTHEW JOSEPI": "91948481",
  "47966770|CUSQUISIBAN PABLO JARED ELIU": "90877251",
  "47969041|BOCANEGRA GARCIA JHOSELIN SOFHIA": "81814409",
  "48001631|HUACCHA ABANTO AYTANA SAHILY": "93042880",
  "48001631|HUACCHA ABANTO SAMIRA HEILEY": "90965156",
  "48043020|GALLARDO VERA EMMA LUNA": "94850458",
  "48043169|ZAVALETA BLAS VALERY LUCIANA": "91708818",
  "48055477|POLONIO ZAVALETA OSTING JUNIOR": "90888179",
  "48177347|CHINGAY TELLO JAYDEN JOSUE JAZIEL": "94399478",
  "48200435|HOYOS RAMIREZ WENDY CORALY": "79794667",
  "48248936|RUMAY BLAS ZOE VALENTINA": "91064510",
  "48255807|TARAZONA SALINAS AINARA BEATRIZ": "91871414",
  "48256963|SILVA CARRANZA ABY SARAI": "93843944",
  "48256963|SILVA CARRANZA ANA JHYREE": "91044980",
  "48256963|SILVA CARRANZA JOSIAS CALEB": "91848406",
  "48283799|GOMEZ GONZALES XIMENA ZAMANTHA": "91380133",
  "48299368|PARDO VENTURA MARCO LIAM": "81672523",
  "48320652|PARDO VENTURA MARCO LIAM": "81672523",
  "48342110|PURIZAGA PORRAS DERECK ABDIEL": "90121716",
  "48348205|PORRAS SANDOVAL KIT DEE JUNIOR": "91323356",
  "48362543|ESPINOZA ARENAS ALISON YAMILETH": "91204016",
  "48376024|ROMERO CHAVEZ ANTONELLA YAMILETH": "93408337",
  "48376024|ROMERO CHAVEZ XIMENA ALEXANDRA": "94406147",
  "48383352|ESPINOZA VASQUEZ LUANA MAYALEN": "79636611",
  "48419758|CRUZ RODRIGUEZ EDWIN RENZO": "79541996",
  "48462734|RAZURI GUEVARA ZAHORY SAMANTA": "94523595",
  "48469448|POLO POLO HERLIN CARIN": "82365876",
  "48529665|CHIGNE CORTEZ JAEL CATALEYA ARYMMAR": "81336594",
  "48533707|JULCA DIAZ LUCIANA GISELLE": "94359086",
  "48537772|CORDOVA JIMENEZ DEIVY JUNIOR": "93940725",
  "48724783|TUMBAJULCA FLORES MELANIA ARELI": "91690029",
  "48724783|TUMBAJULCA FLORES SEBASTIAN LIONEL": "92837070",
  "48877381|AMAYA AGUILAR MATHIAS DASSIEL": "93486973",
  "48877381|BAUTISTA AGUILAR DYLAN EMILIANO": "79751737",
  "48895985|CABELLOS YNCIL BRIHANA YAMILET": "90681677",
  "48949558|TENORIO ROMERO ANGEL ISMAEL": "93549628",
  "48970735|CRUZ GOMEZ PEDRO ADRIEL": "92381875",
  "48983551|JIMENEZ JARA VALENTINA THAIZ": "93513824",
  "60139680|ROJAS QUIROZ BIANCA ARLET": "92984923",
  "60208199|CACHI BLANCO EYLAN DAEL": "82373926",
  "60306417|SICCHA PAREDES FABRIZIO JHAMPIER": "81988943",
  "60340761|QUIROZ PERALTA LIAM SAMUEL": "93241925",
  "60425500|MARQUINA QUISPE MIA VALENTINA": "93888147",
  "60461339|VASQUEZ VARGAS JOSE GAEL": "94376864",
  "60467254|PAREDES RIOS DAN ALEXANDER": "93735866",
  "60501274|GUTIERREZ REYES MATIAS KENHET": "93997503",
  "60516621|ROJAS PALACIOS SAID ALEXANDER": "92135928",
  "60519815|MELCHOR RODRIGUEZ GAEL JAYSER": "82426800",
  "60876506|MUNOZ CHALAN MIA CATTALEYA": "94631284",
  "61184614|MOSTACERO ASMAT EMMY KATTLEYA": "94827056",
  "61256446|RUMAY CHARCAPE AYTTANA KALLESY": "91321978",
  "61256470|FLORES NOVOA ARLETTE ANTONELLA": "94619253",
  "61275146|SALVATIERRA MANTILLA AXEL JOAN": "92557897",
  "61300024|BARRETO REYES ARIAN ALEXIS": "93217105",
  "62178128|ULLILEN VEJARANO DHAYRON ISAAC": "93487584",
  "62240182|CORONEL MATOS CASUMY ITZAYANA": "81930987",
  "62748375|RODRIGUEZ SOTILLA ANDREA ISA": "93395101",
  "62821527|SALAZAR MOSTACERO KYLIE BRIANA": "92533339",
  "63117677|CACHI BLANCO EYLAN DAEL": "82373926",
  "63267792|POLO GERONIMO EVELYN GRETTEL": "93454428",
  "63285701|ZAVALETA BARRETO AITANA MELINA": "92889942",
  "63385744|RODRIGUEZ VERA ANGHELO JHOAO": "93842102",
  "70192702|PURIZAGA PORRAS MARIA AITANA": "91325729",
  "70367233|LOPEZ RUIZ CAMILA YAMILET": "90154093",
  "70380571|JARA SANCHEZ EITHAN GAEL CESAR": "93647821",
  "70499355|CHARCAPE AGUILAR ALESSIA SOFIA": "93868922",
  "70563390|CARDENAS RUDAS DANIELA VALENTINA": "90453595",
  "70563390|CARDENAS RUDAS IVANNA CAROLINA": "92053766",
  "70586540|RODRIGUEZ RODRIGUEZ LORIN YASMIN": "81952988",
  "70607806|VALVERDE OTINIANO NASLIT DAYANA": "79888634",
  "70612653|REYES RIVEROS YARETZI ADAI": "92668191",
  "70653354|GONZALES ALBINO ARIAN ADRYEL": "93307568",
  "70659539|FLORES VIGO ALICE BIANCA": "93674010",
  "70672397|VIGO ALBRICHET ANGELA NAOMI": "81666524",
  "70687063|VILLANUEVA MINCHOLA ALESSIA AHITANA": "93362400",
  "70749513|HUAMAN PAREDES STEVEN JHADIEL": "92099698",
  "70772480|RAMOS ROJAS HILMAR YAEL ISAN": "91818241",
  "70772480|RAMOS ROJAS YASURI YACQUELINE YULISSA": "93636364",
  "70794522|RIOS CARBAJAL IAN EMIL": "94635661",
  "70809921|MUNOZ ULLOA DECO NAYIB": "93846433",
  "70879664|VASQUEZ HUACCHA LEILANI ISABELLA": "94502088",
  "70984096|SANCHEZ SANDOVAL NICOOL ELIZABETH": "90972074",
  "71001680|GIL ARCE SAJAMY LISNEYDA": "92812317",
  "71017580|JARA LEYTON FABIANO STEPHANO": "90440871",
  "71024664|ALAYO GASPAR LESLY SIOMARA": "91735798",
  "71052484|GARCIA QUISPE BRIANA NAHOMI": "91233335",
  "71100751|RIVEROS REYES JHANSUEN": "81866752",
  "71124172|ALVA RODRIGUEZ ALEXIS GAEL": "93633225",
  "71124175|ZARATE RODRIGUEZ DILAN ESMITH": "90884459",
  "71133231|CHOLAN BRICENO ELIZABETH TATIANA": "93343168",
  "71133231|CHOLAN BRICENO THIAGO ANDRE": "94863433",
  "71233440|ESCOBAL RIVEROS LEIRI ARIANA": "79815472",
  "71255141|MENDOZA SANCHEZ AARON JESUS": "91493007",
  "71327315|PAJARES ROMERO DAFNE ALAIA": "94555336",
  "71327844|LOPEZ CABRERA GEORGINA JASIBE": "93784765",
  "71388136|ALFARO ROMAN MARA GRETTEL THAYS": "93635457",
  "71426986|ALAYO ULLOA YEIMY AINHOA": "82010417",
  "71496131|FLORES JUAREZ ALISSON CRISTHELL": "92861107",
  "71566280|NARVAEZ ZAVALETA EDER NEYMAR": "90789354",
  "71626363|GERONIMO RIVEROS DILAN ADRIAN": "93046537",
  "71626382|MELCHOR GERONIMO AXEL GAEL": "82022522",
  "71639192|JARA GONZALES THIAGO GAEL": "92792535",
  "71643798|GERONIMO ESCOBAL YORDAN SEBASTIAN": "81836671",
  "71650975|RIVEROS MELCHOR YEDLIN YELTSIN": "91441891",
  "71658909|GERONIMO HERNANDEZ JHASTIN JHONSSON": "92283746",
  "71658943|POLO RIVEROS DRAXLER": "81818043",
  "71661231|RODRIGUEZ OTINIANO FRANYELI GESABE": "93418162",
  "71664079|DIONICIO RIVEROS BISMARK JOHNNIER": "79584160",
  "71691496|POLO RIVEROS YEIDAN DRAXLER": "82022530",
  "71694687|PASCUAL DIONICIO IPMAN EDUARDO": "81952999",
  "71694687|PASCUAL DIONICIO JHANMER JHAMIR": "81523293",
  "71707499|CHAVEZ ABANTO CATTALEYA BELEN": "92724496",
  "71755111|LOYOLA VEGA AYLIN VALERIA": "93073059",
  "71760731|CASTILLO ARROYO SAID JHULEN": "90618894",
  "71767032|FLORES SANDOVAL MATEO MILER": "94376476",
  "71767080|AREDO ARGOMEDO JHEREMY DARIEL ABEL": "93467988",
  "71767080|AREDO ARGOMEDO STHIVEN GAEL": "92327392",
  "71914811|DELGADO SANCHEZ ARITZEL SANCHEZ": "94460071",
  "72009027|BLAS LOPEZ KIWDERLYN YANIRA": "90189360",
  "72009029|ANTICONA LOPEZ YORDIN NEYMAR": "91118133",
  "72022567|GALLARDO MOSQUEIRA ITZAN ADRIANO": "93653822",
  "72143108|ROJAS CARRANZA ITZEL ARIANNY": "93988046",
  "72203655|RODRIGUEZ PLASENCIA JUAN VICTOR ALEXANDRO": "92988153",
  "72211885|AMAYA AGUILAR MATHIAS DASSIEL": "93486973",
  "72468528|MORALES YNCIL ALANNA AINHOA": "81970930",
  "72743323|VALVERDE VILLANUEVA ABDAEL SEBASTIAN": "93096986",
  "72747486|PAJARES ROMERO DAFNE ALAIA": "94555336",
  "72768392|RODRIGUEZ GARCIA HANS DOMINIC GABRIEL": "93761235",
  "72787395|SILVESTRE VARGAS VALERIA NICOLE": "93500920",
  "72797659|OLIVARES FACUNDO DYLAND ADIEL": "94486634",
  "72799496|VASQUEZ MALCA EITHAN GAEL": "93088463",
  "73055633|VALENCIA LLAURY DYLAN YADIEL": "81869022",
  "73074015|ANTICONA PASTOR CRISTEL CATALEYA": "79727422",
  "73074015|ANTICONA PASTOR SARITA YASURI": "91226643",
  "73074018|ANTICONA PASTOR ALISSON IVETTE ADABELLA": "92182327",
  "73241410|FUENTES CALUA BRIANNA JAZMIN": "91996458",
  "73317860|NAVARRO CACEDA AYTHANA SOFIA": "93440114",
  "73467845|JARA RUIZ EITHAN DANIEL": "94429325",
  "73665788|TUMBAJULCA VALDIVIEZO CINTHIA MAILYN": "90437021",
  "73680549|GUTIERREZ VIDAL HANNAH DANIELA": "92235293",
  "73681464|PAREDES SAAVEDRA AINETH THAIS": "93265871",
  "73681464|PAREDES SAAVEDRA RENESME DANEYE": "90843849",
  "73780516|SANCHEZ TAFUR ZOE SALOME": "92665031",
  "73799359|VENTURO ARROYO DANNA CRISTEL": "93950514",
  "73807961|REYES ARROYO ANDERSON SEBASTIAN": "91785182",
  "73903003|ESCOBAL RIVEROS LEIRI ARIANA": "79815472",
  "73903193|ANTICONA EUSTAQUIO BRAYAN NICOLAS FARID": "91016010",
  "73949768|HUAMAN MORALES DANNA ALESSANDRA": "81336573",
  "73949768|HUAMAN MORALES JAZMIN AITANA": "93730153",
  "73993627|GONZALES GOMEZ DULCE LUCERO": "81834940",
  "74067759|VASQUEZ CHUQUIRUNA MARIA VALENTINA": "91708356",
  "74220135|GARCIA HURTADO YOSTIN AYAS": "91654649",
  "74252917|CABANILLAS HUACCHA BRIANA NAHOMI": "79934681",
  "74292710|CHUQUIRUNA CHUZO DALESKA MARTINA": "92175672",
  "74292710|CHUQUIRUNA CHUZO JHERIKO VALENTINO": "90322124",
  "74293121|ACUNA GALARRETA ANTHONY ISMAEL": "93195640",
  "74293121|ACUNA GALARRETA NOAH ADRIEL": "94534069",
  "74305386|NORIEGA IMAN JHADYEL EDER": "92392139",
  "74441118|PEREZ VALDIVIEZO ALEXA JANDIT": "92713472",
  "74477363|JULCA RIVEROS YEHEMS BRAINNER": "90149329",
  "74482919|BIBIANO VELASQUEZ EITHAN ANTONI": "94802180",
  "74709961|HUINGO CONDORLUICHO SAYURI SOLANYI MAGDIEL": "91313508",
  "74724947|HINOSTROZA MALDONADO KEYDAN ANTHONY": "93329226",
  "74730349|VASQUEZ NUNEZ ITHAM LUIS GAEL": "93490394",
  "74771478|LEYVA MORENO MARVIC JOHASIN": "92903328",
  "74857402|REYES HERNANDEZ AUSTIN OCTAVIO": "93387697",
  "74937932|HUAMAN RODRIGUEZ ENYELBERTH URIAS": "90780371",
  "74968381|QUIROZ HUAMAN AITANA YAMILETH": "93516640",
  "74983128|SILVESTRE VARGAS VALERIA NICOLE": "93500920",
  "75023887|SIPIRAN VERASTEGUI EVANS YARETH": "92133854",
  "75078533|FLORES CONDOR ROMINA LARISSA": "93484752",
  "75141739|ROJAS GOMEZ ITZEL ALISSON": "93679631",
  "75162400|HORNA JUAREZ TITO JACOB": "94743633",
  "75332630|CONCHA ORDONEZ ALISSON JAIRO": "91710567",
  "75548727|OCAS CHERO JOSE LUIS ISMAEL": "90964473",
  "75617716|CACERES TAPULLIMA HATZEL DOMINICK": "94081683",
  "75652752|ROJAS TORRES AITANA CATALEYA": "93899090",
  "75743336|SANCHEZ GARCIA THIAGO GAEL": "90498907",
  "75766870|SANCHEZ SANDOVAL NICOOL ELIZABETH": "90972074",
  "75806615|VILLANUEVA ROJAS IKER GABRIEL": "92161155",
  "75818874|CASTILLO ZAVALETA MAYKER YERICK": "92221431",
  "75843798|HUACCHA CHUQUIRUNA DAYRON KALET": "94582431",
  "75843798|HUACCHA SALDANA GHAEL LIAM": "91185520",
  "75895070|DIONICIO HERNANDEZ ALESSIA JASLYN": "81952996",
  "75959169|GUZMAN CHAVEZ ERICA CRISTHEL": "93276465",
  "75964678|RODRIGUEZ VARAS BRENDA LISETH": "79704731",
  "76021737|RODRIGUEZ VERA ANGHELO JHOAO": "93842102",
  "76039774|SOLANO IBANEZ AYDEN GADIEL": "93361916",
  "76090885|QUILICHE VERGARA DANNA RUBI": "94127625",
  "76173220|MANAYAY GUTIERREZ BRIANNA SOLANGE": "90573759",
  "76173231|VASQUEZ QUILICHE ALISON ELIZABETH": "94223063",
  "76187825|CORDOVA YUMBATO YADIEL MATEO": "92928289",
  "76204300|CCENTE JUAREZ ALESSANDRO KAEL": "93477608",
  "76293442|PAREDES QUISPE THIAGO ALESSANDRO JHAHIR": "90469310",
  "76325611|ZARATE VALDERRAMA IVANA BRIGITTE": "90195583",
  "76369755|SAUCEDO VARGAS DANNA LUCIA": "91199066",
  "76369755|SAUCEDO VARGAS LUCAS ADRIAN": "92724321",
  "76435098|VILLANUEVA CRUZ BRIANA CRISTEL": "92720476",
  "76537917|PUEMAPE ASUNCION STEVEN VALIER": "90622932",
  "76558677|RIVEROS POLO EDRIC GAEL": "81818084",
  "76648503|CASTILLO DE LA CRUZ AITHANA CAMILA": "92102659",
  "76691463|DE LOS SANTOS QUISPE CAREL ALESSANDRO": "93563571",
  "76768516|RAZURI HIDALGO ZOE AITHANA": "94118673",
  "76769404|ANTICONA PASTOR ALISSON IVETTE ADABELLA": "92182327",
  "76845437|ROSAS SALAZAR DYLAN EDERSON": "92550263",
  "76910506|CUEVA TANTA JARETH ADRIEL": "93840772",
  "76953745|BAYLON CHACON SAMY DANAE": "93185152",
  "76962248|BAUTISTA QUIROZ ALISSON EMILIA": "94772385",
  "76977946|RAMIREZ QUISPE CESAR SMITH": "91723883",
  "76980187|TUCTO CAMPOS ALVARO DY ANGELO": "93016904",
  "76988972|VASQUEZ HUACCHA EMA SOPHIA": "94277561",
  "77032583|LARA FLORES MAXELL JHOBRITSON": "91770718",
  "77056613|VARAS ALAVA XIANA CATALEYA": "92269016",
  "77066207|PAREDES MARTINEZ BELEN LUCIANITA": "93463824",
  "77129589|ROMERO FLORES MILAN YUSAK": "92634261",
  "77161163|GAMBOA CORREA MARIA AYTANA": "93984756",
  "77201666|CARRANZA GALLARDO GIA FRANCHESKA": "92000481",
  "77289202|GONZALEZ VARGAS MIA CATALEYA": "94780134",
  "77336910|LAZARO GERONIMO VALENTINA JAZIEL": "92352537",
  "77340401|TASILLA DIAZ IVANNA AYLEN": "90143039",
  "77342683|AURORA VIDAL AXEL CABANI": "92158797",
  "77347731|ROJAS QUIROZ BIANCA ARLET": "92984923",
  "77487216|DIONICIO RIVEROS EMILY DASHA": "81866786",
  "77665454|CRUZ MERCEDES HASSAN FAHRID": "91463477",
  "77703750|AGUIRRE PONCE ALINA CRISTEL": "94005397",
  "77703750|AGUIRRE PONCE NAJAIDA BRIGITH": "92433534",
  "77704422|HANCCO TORRES JEAN PIERO": "90238934",
  "77795510|VERDE POLO VALENTINA ASTRID": "90649325",
  "77799828|QUIROZ ZAVALETA JUAN JAZZIEL": "92705754",
  "77804993|SAONA RIVEROS YATZIRI LUCERO": "81866747",
  "77921480|CONTRERAS REYES KEILY EDIANY": "81978689",
  "78039265|VALENCIA CLAVO ALESSIA FERNANDA": "93057671",
  "78039265|VALENCIA CLAVO BRIANA JARUMY": "90172022",
  "80181968|AGUILAR OTINIANO CARMELITA ESTHER": "93191240",
  "80182137|CHIRINOS MACHUCA AMIRA GEORGINA": "93396096",
  "80399982|RIVEROS ROJAS DYLAN PATRICK": "81794612",
  "80447458|POLO CUEVA IVANNA KEILY": "93961137",
  "80767143|VARGAS RIVEROS LIAM CALEB": "81836633",
  "80976228|HORNA CRUZ MIA CAYETANA": "92216284"
};
