/**
 * Smoke test local (sin navegador): login, cola, catálogo
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
let failed = 0;

function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error("FAIL:", msg);
  } else {
    console.log("OK:", msg);
  }
}

const operators = [
  { dni: "70840494", pass: "708404940" },
  { dni: "46762564", pass: "467625641" },
  { dni: "70839380", pass: "708393802" },
];

const dataJs = fs.readFileSync(path.join(root, "js/data.js"), "utf8");
const codeGs = fs.readFileSync(path.join(root, "gas/Code.gs"), "utf8");

for (const op of operators) {
  assert(dataJs.includes(op.dni) && dataJs.includes(op.pass), `data.js tiene ${op.dni}`);
  assert(codeGs.includes(op.dni) && codeGs.includes(`"${op.pass}"`), `Code.gs tiene ${op.dni}`);
}

assert(codeGs.includes("function loginAuth"), "Code.gs exporta loginAuth");
assert(codeGs.includes('action === "login"'), "Code.gs acepta action login");

const queueJs = fs.readFileSync(path.join(root, "js/queue.js"), "utf8");
assert(queueJs.includes("NUNCA borrar") || queueJs.includes("SE QUEDA"), "cola no borra sin confirmación");
assert(queueJs.includes("probeOnline"), "cola prueba red real");

const appJs = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
assert(appJs.includes("Api.login"), "app usa Api.login");
assert(appJs.includes("clearSession"), "logout limpia sesión");
assert(appJs.includes("SKIP_WAITING"), "update SW controlado");
assert(!appJs.includes("AppData.AUTH"), "ya no usa admin/123456");

const apiJs = fs.readFileSync(path.join(root, "js/api.js"), "utf8");
assert(apiJs.includes("localAuth"), "login con fallback local");
assert(apiJs.includes("credenciales_invalidas"), "rechazo duro solo credenciales");

const personal = JSON.parse(
  fs.readFileSync(path.join(root, "data/personal_trabajadores.json"), "utf8")
);
const hijos = JSON.parse(
  fs.readFileSync(path.join(root, "data/hijos_trabajadores.json"), "utf8")
);
assert(Array.isArray(personal) && personal.length === 890, "catálogo 890 trabajadores");
assert(personal.some((w) => w.DNI === "70839380"), "catálogo tiene 70839380");
assert(hijos.some((h) => h.DNI_Padre === "48001631"), "hijos enlazados por DNI padre");

const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
assert(index.includes("session-restore"), "anti-parpadeo sesión");
assert(index.includes("data-user-menu"), "botón usuario");
assert(index.includes("update-banner"), "banner update");
assert(index.includes("slide-guardar"), "slider guardar");

const html = index;
assert((html.match(/id="btn-report-local"/g) || []).length === 1, "PDF local 1 vez");
assert((html.match(/id="btn-report-server"/g) || []).length === 1, "PDF oficial 1 vez");

console.log(failed ? `\n${failed} fallos` : "\nTodo OK — smoke test pasado");
process.exit(failed ? 1 : 0);
