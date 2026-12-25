import json
import pathlib
import sys

root = pathlib.Path(__file__).resolve().parents[1]
failed = 0


def ok(cond, msg):
    global failed
    if cond:
        print("OK:", msg)
    else:
        failed += 1
        print("FAIL:", msg)


data = (root / "js/data.js").read_text(encoding="utf-8")
code = (root / "gas/Code.gs").read_text(encoding="utf-8")
app = (root / "js/app.js").read_text(encoding="utf-8")
api = (root / "js/api.js").read_text(encoding="utf-8")
queue = (root / "js/queue.js").read_text(encoding="utf-8")
index = (root / "index.html").read_text(encoding="utf-8")
voice = (root / "js/voice.js").read_text(encoding="utf-8")
sw = (root / "sw.js").read_text(encoding="utf-8")
modal = (root / "js/modal.js").read_text(encoding="utf-8")
personal = json.loads((root / "data/personal_trabajadores.json").read_text(encoding="utf-8"))
hijos = json.loads((root / "data/hijos_trabajadores.json").read_text(encoding="utf-8"))
workers_by_dni = {str(r.get("DNI")): r for r in personal}

ops = [
    ("70840494", "708404940"),
    ("46762564", "467625641"),
    ("70839380", "708393802"),
]
for d, p in ops:
    ok(d in data and p in data, f"data.js {d}")
    ok(d in code and p in code, f"Code.gs {d}")

ok("function loginAuth" in code, "loginAuth")
ok('action === "login"' in code, "POST login")
ok("Api.login" in app, "app Api.login")
ok("AppData.AUTH" not in app, "no admin auth")
ok("localAuth" in api, "fallback local")
ok("probeOnline" in queue, "probeOnline")
ok("speakScanned" in voice and "warmUp" in voice, "voice scan")
ok("session-restore" in index and "data-user-menu" in index, "session+user")
ok("update-banner" in index, "update banner")
ok("slide-guardar" in index, "slider")
ok(len(personal) == 890, "890 trabajadores")
ok("70839380" in workers_by_dni, "worker 70839380")
ok(any(h.get("DNI_Padre") == "48001631" for h in hijos), "hijos enlazados 48001631")
_linked = {}
for h in hijos:
    padre = str(h.get("DNI_Padre") or "")
    if padre in workers_by_dni:
        _linked.setdefault(padre, []).append(h)
ok(len(_linked) == 351, "351 trabajadores con hijos enlazados")
ok(len(_linked.get("48001631", [])) == 2, "48001631 tiene 2 hijos")
ok(
    sum(1 for h in hijos if str(h.get("DNI_Padre")) not in workers_by_dni) == 147,
    "147 hijos huerfanos no se enlazan",
)
ok("personal_trabajadores.json" in data and "hijos_trabajadores.json" in data, "data.js carga personal+hijos")
ok("hijos-table" in index and "hijos-body" in index, "tabla de hijos")
ok("qberries-entrega-v62" in sw, "sw cache bump")
ok("indexHijos" in code and "listHijosForDni(dni, fecha)" not in code.split("function listEntregas")[1].split("function indexHijos")[0], "listado lee hijos una sola vez")
ok("campaignRange(), 60000" not in api, "sync del celular no usa el listado pesado")
ok("ignoreSearch" in sw and "networkFirst" in sw, "abre sin internet con los archivos guardados")
ok("requestJson" in api and "AbortController" in api, "ninguna peticion queda colgada")
ok("reportNetwork" in queue and "onAuthError" in queue and "handleSessionExpired" in app, "sesion vencida no traba la cola")
report = (root / "js/report.js").read_text(encoding="utf-8")
ok('"Trabajador", w: 71' in report and '"Fecha / hora", w: 32' in report and "fitName" in report, "pdf ensancha trabajador y reduce fecha")
ok("report.js?v=60" in index, "cache bust report.js")
ok("app.js?v=61" in index and "voice.js?v=54" in index, "cache bust app.js")
ok("css/app.css?v=58" in index, "cache bust css")
ok("border-collapse: separate" in (root / "css/app.css").read_text(encoding="utf-8") and "border: 1.5px solid #8eae88" in (root / "css/app.css").read_text(encoding="utf-8"), "tabla de hijos cerrada con borde")
ok("ui-guard.js?v=59" in index, "cache bust ui-guard")
guard = (root / "js/ui-guard.js").read_text(encoding="utf-8")
css = (root / "css/app.css").read_text(encoding="utf-8")
ok("dni-typing" in guard and "manual-dni" in guard, "al escribir DNI el campo queda a la vista")
ok("body.dni-typing .scan-viewport" in css and "color: #143016" in css, "input DNI visible con teclado abierto")
ok("visualViewport" in guard and "--app-h" in guard and "bottomInset" in guard, "alto visible y margen inferior del celular")
ok("height: var(--app-h, 100dvh)" in css and "max(env(safe-area-inset-bottom, 0px), 24px)" in css and "Math.max(env, 24)" in guard, "boton enviar baja la mitad y sigue sobre la barra")
ok("@media (max-height: 480px)" in (root / "css/app.css").read_text(encoding="utf-8") and ".qb-modal-actions .btn" in (root / "css/app.css").read_text(encoding="utf-8"), "modal de cache cabe en celular horizontal")
ok("Borrar caché" in app and "wipeTestCache" in app, "boton borrar cache en menu usuario")
ok("clearEntregas" in data and "clearCheckCache" in api and "clearAll" in queue, "borrado de cache local de prueba")
ok("PDF celular" in app and "downloadPdfCelular" in app, "pdf celular antes de borrar cache")
ok('buttonOrder: ["pdf", "ok", "cancel"]' in app and "danger: true" in app, "borrar cache primero PDF y luego borrado en rojo")
ok("buttonOrder" in modal and "opts.danger" in modal, "modal permite orden y accion peligrosa")
ok("Desliza para enviar" in index and "Desliza para enviar" in app, "slider enviar visible")
ok(".entrega-scroll {\n  flex: 1 1 auto;\n  min-height: 0;" in (root / "css/app.css").read_text(encoding="utf-8"), "scroll entrega no empuja el boton")
ok('"cargo"' in code and "cargoDeFila" in code, "GAS guarda cargo no fundo")
ok("worker-cargo" in index and "worker-fundo" not in index, "chip Cargo directo")
ok("dropServerEntrega" in data and "dropServerEntrega" in api, "GET libre quita copia local si se borro en servidor")
ok("clearDniEntregado" in code and "GET check lee SIEMPRE la hoja" in code, "GET check lee hoja y suelta cache si se borro")
ok('yaLocal.fuente === "cola"' in app, "con red el GET manda al guardar")
ok("parts.slice(0, 3)" not in voice, "voz lee nombre completo")
ok("speakQueued" in voice and "speakQueued" in app, "ya entregado no corta el nombre")
ok("needsSpeakKick" in voice and "speechSynthesis.pause()" in voice, "nuevo escaneo corta el nombre anterior")
ok("paintWorkerCard(worker)" in app and "worker.nombre || \"Verificando entrega\"" in app, "al escanear pinta el nombre nuevo al tiro")
ok("syncRegalosPorHijos" in app and "tile-regalos" in index, "juguetes solo si hay hijos")
ok("workerTieneHijos(currentWorker) && $(\"#chk-regalos\").checked" in app, "guardar no manda juguetes sin hijos")
ok("personal_trabajadores.json" in sw and "hijos_trabajadores.json" in sw, "SW cachea catalogo nuevo")
ok("qb_entregas_backup_at_v1" in api, "respaldo local con fecha")
ok("check.timeout || check.offline" in app, "sin red usa respaldo")
ok('error: "auth"' in api, "GET auth no finge no entregado")
ok("syncServerEntregas" in api and "path: \"sync\"" in api, "sync GET servidor")
ok("sheetRev" in code and "listEntregasLite" in code, "rev + sync GAS")
ok("getLastUpdated" not in code, "ping sin getLastUpdated")
ok("1.4.7" in code and "1.4.6" not in code, "version GAS 1.4.7")
ok("function cuadrarEntregas" in code and "71661231" not in code.split("function cuadrarEntregas")[1][:400], "cuadra canasta si hay juguetes")
ok('"47555972"' in code and '"76980187"' in code and '"48383352"' in code, "agrega juguetes a quien tiene hijos y canasta")
ok(
    '"trabajador_dni",\n  "trabajador_nombre",\n  "hijo_nombre",\n  "hijo_dni"' in code.replace("\r\n", "\n"),
    "columnas Hijos: D trabajador, E hijo, F DNI del hijo",
)
ok("ordenarColumnasHijos" in code and "moveColumns" in code, "reordena la hoja Hijos sin perder filas")
ok("hijoDniCell" in code and "nombre: nombre" in code, "POST escribe nombre del trabajador y DNI del hijo")
ok("function completarHijosExistentes" in code and '"48001631|HUACCHA ABANTO AYTANA SAHILY"' in code, "completa DNI de hijos ya guardados")
ok("url.origin !== self.location.origin" in sw, "SW no cachea GET externo")
ok("pullServerIfChanged" in app, "app pide GET nuevo sola")
ok("Confirmando en el servidor antes de guardar" in app, "revalida GET al guardar")
ok("makeOpToken" in code and "requireOpToken" in code, "token operador GAS")
ok("Login solo por POST" in code, "login no va por GET")
ok("saveToken" in api and "qb_op_token_v1" in api, "cliente guarda token")
ok("slice(0, 500)" not in data, "no recorte 500 entregas")
ok("findEntrega" in data, "indice DNI entregas")
ok("MAX_ENTREGAS" not in data, "sin tope de entregas")
ok("queueIndex" in queue, "indice cola")
ok("CHECK_CACHE_MAX" not in api, "cache check sin tope")
ok("last - 4999" not in code, "Sheets lee todas las filas")
ok("assets/icono.png" in (root / "manifest.json").read_text(encoding="utf-8"), "manifest icono")
ok("apple-mobile-web-app-capable" in index, "ios install meta")
ok("mobile-web-app-capable" in index, "android install meta")
ok("Ya se entregó el regalo" in app, "modal ya entregó título")
ok("ya-detail" in app, "modal canasta/juguetes detalle")
ok("writeCheckCache" in api, "cache GET check cliente")
ok("peekYaEntregado" in api, "peek sync bloqueo")
ok("normalizeEntregaCache" in code, "cache GET detalle GAS")
ok("readEntregaCache" in code, "lee cache JSON GAS")
ok("getPendingByDni" in queue, "cola detalle pendiente")
ok("Canasta" in app and "Juguetes" in app, "modal filas canasta/juguetes")
ok(index.count('id="btn-report-local"') == 1, "pdf local")
ok(index.count('id="btn-report-server"') == 1, "pdf server")
ok("clearSession" in app and "NO borrar" in app, "logout keeps data")
ok("Verificando entrega" in app, "loading antes de abrir entrega")
ok("peekYaEntregado" in app, "bloqueo local antes del formulario")

print("\nFAILS" if failed else "\nALL PASS", failed)
sys.exit(1 if failed else 0)
