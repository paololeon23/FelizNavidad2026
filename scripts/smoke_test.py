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
workers = json.loads((root / "data/trabajadores.json").read_text(encoding="utf-8"))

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
ok("70839380" in workers.get("byDni", {}), "worker 70839380")
ok("qberries-entrega-v33" in sw, "sw cache bump")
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
ok("localOnly" in app, "check local first on scan")

print("\nFAILS" if failed else "\nALL PASS", failed)
sys.exit(1 if failed else 0)
