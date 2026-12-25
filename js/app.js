/**
 * QBerries · Entrega de Canastas y Juguetes — app principal
 */
(function () {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  /** Solo celular / tablet (bloquea PC de escritorio) */
  function isMobileOrTablet() {
    const ua = navigator.userAgent || "";
    const mobileUA =
      /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet|Silk|Kindle/i.test(
        ua
      );
    // iPadOS 13+ se reporta como Macintosh
    const iPadDesktopUA =
      navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1;
    const touch =
      (navigator.maxTouchPoints || 0) > 0 || "ontouchstart" in window;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const narrow = Math.min(window.innerWidth, window.innerHeight) <= 1024;

    if (mobileUA || iPadDesktopUA) return true;
    if (touch && (coarse || narrow)) return true;
    return false;
  }

  function enforceDeviceGate() {
    const gate = $("#desktop-gate");
    const app = $("#app");
    const allowed = isMobileOrTablet();
    document.body.classList.toggle("is-desktop-blocked", !allowed);
    document.body.classList.remove("booting");
    if (gate) gate.hidden = allowed;
    if (app) app.hidden = !allowed;
    return allowed;
  }

  if (!enforceDeviceGate()) {
    window.addEventListener("resize", enforceDeviceGate);
    return;
  }
  document.body.classList.add("is-mobile-forced");

  const views = {
    login: $("#view-login"),
    scan: $("#view-scan"),
    entrega: $("#view-entrega"),
  };

  let currentWorker = null;
  let sessionOk = false;
  let sessionUser = AppData.readSession();
  let cameraStarted = false;
  let entregasSesion = Number(sessionStorage.getItem("qb_entregas") || 0) || 0;
  let waitingWorker = null;
  /** Evita doble modal (check local + GET server) del mismo DNI */
  let yaEntregadoLockDni = "";
  let yaEntregadoShowing = false;

  function updateEntregasCount() {
    const el = $("#entregas-count");
    if (el) el.textContent = String(entregasSesion);
  }
  updateEntregasCount();

  function updateSyncUi(snap) {
    const s = snap || SyncQueue.status();
    $$("[data-pending-count]").forEach((el) => {
      el.textContent = String(s.pending || 0);
    });
    $$("[data-sync-pending]").forEach((el) => {
      el.classList.toggle("has-pending", (s.pending || 0) > 0);
      el.title =
        (s.pending || 0) > 0
          ? `${s.pending} carnet(s) pendiente(s) de enviar`
          : "Sin pendientes · todo enviado";
    });
    $$("[data-sync-net]").forEach((el) => {
      el.classList.toggle("is-online", !!s.online);
      el.classList.toggle("is-offline", !s.online);
      el.title = s.online
        ? `Conectado · ${s.label || "En línea"}`
        : "Sin internet · se guardará en cola";
    });
    $$("[data-net-label]").forEach((el) => {
      el.textContent = s.online ? s.label || "En línea" : "Sin red";
    });
  }

  SyncQueue.onChange(updateSyncUi);
  SyncQueue.onNetChange(updateSyncUi);
  SyncQueue.bindAutoSync();
  updateSyncUi();
  setTimeout(() => SyncQueue.flush().catch(() => {}), 400);

  function showView(name) {
    Object.entries(views).forEach(([key, el]) => {
      if (!el) return;
      const active = key === name;
      el.classList.toggle("is-active", active);
      el.hidden = !active;
    });
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function nowParts() {
    const d = new Date();
    return {
      fecha: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`,
      hora: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      iso: d.toISOString(),
    };
  }

  function enterApp(user) {
    sessionOk = true;
    sessionUser = AppData.saveSession(user);
    document.documentElement.classList.add("session-restore");
    Voice.warmUp();
    if (AppData.ready) AppData.ready.catch(() => {});
    showView("scan");
    startCameraFromGesture();
    startServerSync();
    SyncQueue.flush().catch(() => {});
  }

  async function downloadPdfCelular() {
    Modal.loading(
      "Generando PDF",
      "Espere un momento. Estamos preparando el reporte del celular…"
    );
    try {
      const result = await Report.downloadLocalPdf();
      Modal.hideLoading();
      await Modal.success(
        "PDF local listo",
        `Se descargó el reporte con ${result.total} entrega(s), orden A–Z.`
      );
      return true;
    } catch (err) {
      Modal.hideLoading();
      if (err && err.message === "empty") {
        await Modal.warn("Sin entregas", "Aún no hay registros en este celular.");
      } else {
        await Modal.error("No se pudo crear el PDF", "Intenta de nuevo.");
      }
      return false;
    } finally {
      Modal.hideLoading();
    }
  }

  async function wipeTestCache() {
    const locales = (AppData.listEntregas && AppData.listEntregas()) || [];
    const pending =
      SyncQueue && typeof SyncQueue.pendingCount === "function"
        ? SyncQueue.pendingCount()
        : 0;
    const first = await Modal.confirm(
      "¿Borrar caché?",
      `Hay ${locales.length} entrega(s) y ${pending} pendiente(s) en este celular.\n\nPara guardar la prueba, descarga primero el PDF celular. Después borra todo y comienza de cero. La sesión se mantiene.`,
      {
        okText: "Borrar todo",
        cancelText: "Cancelar",
        danger: true,
        focus: "cancel",
        buttonOrder: ["pdf", "ok", "cancel"],
        extraButtons: [
          { id: "pdf", text: "PDF celular", className: "btn-accent" },
        ],
      }
    );
    if (first === "pdf") {
      await downloadPdfCelular();
      return wipeTestCache();
    }
    if (first !== "ok") return;

    const sure = await Modal.confirm(
      "Confirmar borrado",
      "Se eliminan las entregas, la cola y el caché de este celular. La sesión se mantiene para comenzar de cero.",
      {
        okText: "Sí, borrar todo",
        cancelText: "No",
        danger: true,
        focus: "cancel",
      }
    );
    if (sure !== true && sure !== "ok") return;

    if (AppData.clearEntregas) AppData.clearEntregas();
    if (Api.clearCheckCache) Api.clearCheckCache();
    if (SyncQueue && typeof SyncQueue.clearAll === "function") SyncQueue.clearAll();
    entregasSesion = 0;
    try {
      sessionStorage.setItem("qb_entregas", "0");
    } catch (_) {
      /* ignore */
    }
    updateEntregasCount();
    updateSyncUi();

    Modal.loading("Actualizando", "Trayendo el GET nuevo del servidor…");
    try {
      if (Api.syncServerEntregas) await Api.syncServerEntregas({ force: true });
    } catch (_) {
      /* si no hay red, el celular queda en cero hasta el próximo GET */
    }
    Modal.hideLoading();

    const restored = ((AppData.listEntregas && AppData.listEntregas()) || []).length;
    await Modal.success(
      "Caché borrado",
      restored
        ? `El celular quedó limpio. El servidor devolvió ${restored} entrega(s) oficiales.`
        : "El celular quedó en cero. Ya puedes comenzar de nuevo."
    );
  }

  async function logoutOperator() {
    const name = (sessionUser && sessionUser.nombre) || "operador";
    const action = await Modal.confirm(
      "¿Cambiar de usuario?",
      `${name}\n\nSolo cierra la sesión. No se borran entregas ni la cola pendiente.\n\nBorrar caché es para la prueba: limpia este celular y deja empezar de cero.`,
      {
        okText: "Cerrar sesión",
        cancelText: "Seguir",
        extraButtons: [
          { id: "wipe", text: "Borrar caché", className: "btn-danger" },
        ],
      }
    );
    if (action === "wipe") {
      await wipeTestCache();
      return;
    }
    if (action !== "ok" && action !== true) return;

    closeSession();
  }

  function closeSession() {
    sessionOk = false;
    sessionUser = null;
    AppData.clearSession();
    document.documentElement.classList.remove("session-restore");
    Scanner.stop();
    cameraStarted = false;
    Voice.cancel();
    // NO borrar localStorage de entregas ni SyncQueue
    showView("login");
  }

  let sessionExpiredShowing = false;

  /** El servidor rechazó la sesión: se pide ingresar otra vez, sin perder pendientes */
  async function handleSessionExpired() {
    if (!sessionOk || sessionExpiredShowing) return;
    // No cortar un formulario a medias; la cola vuelve a avisar en segundos
    if (!views.scan.classList.contains("is-active")) return;
    sessionExpiredShowing = true;
    Scanner.setPaused(true);
    Voice.speakNow("Inicia sesión");
    const pending = SyncQueue.pendingCount();
    await Modal.warn(
      "Sesión vencida",
      pending
        ? `Tienes ${pending} entrega(s) guardada(s) en este celular. No se pierden: se envían al iniciar sesión.`
        : "Vuelve a iniciar sesión para seguir."
    );
    sessionExpiredShowing = false;
    closeSession();
  }
  SyncQueue.onAuthError(handleSessionExpired);

  /* —— Login —— */
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = $("#login-user").value.trim();
    const pass = $("#login-pass").value;
    const err = $("#login-error");
    const btn = e.submitter || $("#login-form button[type='submit']");
    if (btn) btn.disabled = true;

    try {
      const auth = await Api.login(user, pass);
      if (auth && auth.ok && auth.auth) {
        err.hidden = true;
        enterApp({ dni: auth.dni, nombre: auth.nombre });
        return;
      }
      err.hidden = false;
      Voice.speakNow("Acceso denegado");
      await Modal.error(
        "No se pudo iniciar sesión",
        (auth && auth.message) ||
          "Usuario o contraseña incorrectos. Usa tu DNI y clave asignada."
      );
    } catch (_) {
      err.hidden = false;
      await Modal.error(
        "Error de conexión",
        "No se pudo validar. Revisa internet e intenta de nuevo."
      );
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $$("[data-user-menu]").forEach((btn) => {
    btn.addEventListener("click", () => {
      logoutOperator();
    });
  });

  /* —— Cámara / QR —— */
  async function startCameraFromGesture(opts) {
    const quiet = !!(opts && opts.quiet);
    Voice.warmUp();
    Scanner.setPaused(false);
    Scanner.setBusy(false);
    const status = $("#scan-status");
    if (status) status.textContent = "Abriendo cámara…";
    try {
      await Scanner.start({
        video: $("#scan-video"),
        canvas: $("#scan-canvas"),
        onCode: handleScan,
        onStatus: (msg) => {
          const s = $("#scan-status");
          if (s) s.textContent = msg;
        },
      });
      cameraStarted = true;
      $("#scan-video")?.closest(".scan-viewport")?.classList.add("is-locked");
    } catch (err) {
      cameraStarted = false;
      if (status) {
        status.textContent =
          "Toca el botón blanco o la pantalla para abrir la cámara";
      }
      if (!quiet) {
        Modal.warn(
          "Cámara no disponible",
          "Permite el acceso a la cámara o ingresa el DNI manualmente abajo."
        );
      }
    }
  }

  $("#btn-scan-shutter").addEventListener("click", () => {
    if (!sessionOk) return;
    startCameraFromGesture();
  });

  // Tocar el visor también abre la cámara (más rápido en campo)
  $("#scan-video")?.closest(".scan-viewport")?.addEventListener("click", () => {
    if (!sessionOk) return;
    if (Scanner.hasLiveStream()) return;
    startCameraFromGesture();
  });

  $("#manual-dni-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = $("#manual-dni").value;
    const dni = Scanner.normalizeDni(raw);
    if (!dni) {
      Modal.warn("DNI inválido", "Ingresa un DNI de 8 dígitos para continuar.");
      return;
    }
    $("#manual-dni").value = "";
    handleScan(dni);
  });

  function formatFechaDisplay(raw) {
    const s = String(raw || "").trim();
    if (!s) return "—";
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    return s;
  }

  function formatHoraDisplay(raw) {
    const s = String(raw || "").trim();
    if (!s) return "—";
    // 14:30 → 2:30 pm
    const m = s.match(/^(\d{1,2}):(\d{2})/);
    if (!m) return s;
    let h = Number(m[1]);
    const min = m[2];
    const ap = h >= 12 ? "pm" : "am";
    h = h % 12;
    if (h === 0) h = 12;
    return `${h}:${min} ${ap}`;
  }

  function siNo(v) {
    return v ? "Sí" : "No";
  }

  function buildYaEntregadoHtml(worker, check) {
    const e =
      (check && check.entrega) ||
      (Api.normalizeEntregaDetail && Api.normalizeEntregaDetail(check && check.entrega)) ||
      {};
    const nombre = (worker && worker.nombre) || e.nombre || "Trabajador";
    const dni = (worker && worker.dni) || e.dni || "—";
    const canasta = !!(e.canasta);
    const juguetes = !!(e.juguetes != null ? e.juguetes : e.regalos);
    const fecha = formatFechaDisplay(e.fecha || e.fecha_iso);
    const hora = formatHoraDisplay(e.hora || e.hora_escaneada);

    return {
      text: `${nombre} (DNI ${dni}) ya tiene entrega registrada. Solo se permite una vez.`,
      html: `
        <ul class="ya-detail">
          <li><span>Canasta</span><strong class="${canasta ? "is-yes" : "is-no"}">${siNo(canasta)}</strong></li>
          <li><span>Juguetes</span><strong class="${juguetes ? "is-yes" : "is-no"}">${siNo(juguetes)}</strong></li>
          <li><span>Fecha</span><strong>${escapeHtml(fecha)}</strong></li>
          <li><span>Hora</span><strong>${escapeHtml(hora)}</strong></li>
        </ul>`,
    };
  }

  function clearWorkerCard() {
    const name = $("#worker-name");
    const dni = $("#worker-dni");
    const area = $("#worker-area");
    const cargo = $("#worker-cargo");
    if (name) name.textContent = "—";
    if (dni) dni.textContent = "—";
    if (area) area.textContent = "—";
    if (cargo) cargo.textContent = "—";
  }

  function paintWorkerCard(worker) {
    if (!worker) {
      clearWorkerCard();
      return;
    }
    $("#worker-name").textContent = worker.nombre || "—";
    $("#worker-dni").textContent = worker.dni || "—";
    $("#worker-area").textContent = worker.area || "—";
    $("#worker-cargo").textContent = worker.cargo || worker.fundo || "—";
  }

  function backToScanAfterYa() {
    currentWorker = null;
    clearWorkerCard();
    yaEntregadoLockDni = "";
    yaEntregadoShowing = false;
    resetSlideConfirm();
    Scanner.clearDedupe();
    Scanner.setBusy(false);
    Scanner.setPaused(false);
    showView("scan");
    startCameraFromGesture({ quiet: true });
  }

  /** Modal: ya se entregó + Canasta/Juguetes Sí|No + fecha/hora */
  function showYaEntregadoModal(worker, check) {
    const dni = String((worker && worker.dni) || (check && check.entrega && check.entrega.dni) || "")
      .replace(/\D/g, "")
      .slice(-8);
    if (yaEntregadoShowing && yaEntregadoLockDni === dni) {
      return Promise.resolve(true);
    }
    yaEntregadoShowing = true;
    yaEntregadoLockDni = dni;

    if (Voice.speakQueued) Voice.speakQueued("Ya entregado");
    else Voice.speakNow("Ya entregado");
    const packed = buildYaEntregadoHtml(worker, check);
    return Modal.warn("Ya se entregó el regalo", packed.text, {
      html: packed.html,
      okText: "OK",
      dismissible: true,
    }).then(() => {
      backToScanAfterYa();
      return true;
    });
  }

  let scanGate = 0;

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((resolve) => {
        setTimeout(() => resolve({ ok: false, timeout: true }), ms);
      }),
    ]);
  }

  /** Con señal mala no se hace esperar a la fila */
  async function checkServer(dni) {
    const wait = SyncQueue.status().online ? 8000 : 2500;
    let check;
    try {
      check = await withTimeout(Api.checkYaEntregado(dni), wait);
    } catch (_) {
      check = { ok: false, timeout: true };
    }
    if (check && check.timeout) SyncQueue.reportNetwork(false, true);
    return check;
  }

  async function openEntregaFromScan(worker, dni) {
    const gate = ++scanGate;

    // Corta al tiro el nombre anterior y pinta el nuevo, antes del GET
    Voice.cancel();
    clearWorkerCard();
    paintWorkerCard(worker);
    Voice.speakScanned(worker.nombre);

    Scanner.setBusy(true);
    Scanner.setPaused(true);
    // No dejar el formulario visible mientras se verifica
    showView("scan");
    const status = $("#scan-status");
    if (status) status.textContent = worker.nombre;

    const canAskServer =
      Api.configured() &&
      typeof navigator !== "undefined" &&
      navigator.onLine !== false;

    // Sin red: solo local / cola / último GET guardado
    if (!canAskServer) {
      const local = Api.peekYaEntregado
        ? Api.peekYaEntregado(dni)
        : { ya_entregado: false };
      if (local && local.ya_entregado) {
        await showYaEntregadoModal(worker, local);
        return;
      }
    }

    // Con internet: GET fresco del servidor ANTES de mostrar checks/slider
    if (canAskServer) {
      Modal.loading(
        worker.nombre || "Verificando entrega",
        "Espera un momento. Estamos confirmando si ya recibió el regalo…"
      );
      const check = await checkServer(dni);
      if (gate !== scanGate) {
        Modal.hideLoading();
        return;
      }
      Modal.hideLoading();

      if (check && (check.timeout || check.offline)) {
        const backup = Api.peekYaEntregado
          ? Api.peekYaEntregado(dni)
          : { ya_entregado: false };
        if (backup && backup.ya_entregado) {
          await showYaEntregadoModal(worker, backup);
          return;
        }
        // Sin GET: se usa el respaldo local. Si ahí no está, se puede registrar y queda en cola.
      }

      if (check && check.error === "auth") {
        Scanner.setBusy(false);
        await handleSessionExpired();
        return;
      }

      if (check && check.ya_entregado) {
        await showYaEntregadoModal(worker, check);
        return;
      }
    }

    if (gate !== scanGate) return;

    const scanned = Api.limaParts();
    const display = nowParts();
    openEntrega(worker, {
      hora_escaneada: scanned.hora,
      fecha_iso: scanned.fecha,
      fecha_display: display.fecha,
      scanned_at: new Date().toISOString(),
    });
    resetSlideConfirm();
  }

  function handleScan(dni) {
    // Lookup síncrono en memoria (el JSON ya debe estar cargado)
    const worker = AppData.findWorker(dni);
    if (worker) {
      openEntregaFromScan(worker, dni);
      return;
    }

    // Solo si el catálogo aún no cargó (caso raro): no bloquear UI
    if (AppData.ready && !AppData.isReady()) {
      const status = $("#scan-status");
      if (status) status.textContent = "Cargando lista…";
      AppData.ready
        .then(() => {
          const w = AppData.findWorker(dni);
          if (!w) {
            Voice.speakNow("No encontrado");
            Modal.error(
              "Trabajador no encontrado",
              `No hay registro con DNI ${dni} en la lista de trabajadores.`
            );
            return;
          }
          openEntregaFromScan(w, dni);
        })
        .catch(() => {
          Voice.speakNow("No encontrado");
        });
      return;
    }

    Voice.speakNow("No encontrado");
    Modal.error(
      "Trabajador no encontrado",
      `No hay registro con DNI ${dni} en la lista de trabajadores.`
    );
  }

  /* —— Entrega —— */
  function openEntrega(worker, scanMeta) {
    const meta = scanMeta || {};
    currentWorker = {
      ...worker,
      hijos: (worker.hijos || []).map((h) => ({ ...h })),
      hora_escaneada: meta.hora_escaneada || Api.limaParts().hora,
      fecha_iso: meta.fecha_iso || Api.limaParts().fecha,
      fecha_display: meta.fecha_display || nowParts().fecha,
      scanned_at: meta.scanned_at || new Date().toISOString(),
    };

    paintWorkerCard(currentWorker);
    $("#chk-canasta").checked = false;
    $("#chk-regalos").checked = false;
    syncRegalosPorHijos();
    syncCheckTiles();
    renderHijos();

    Scanner.setPaused(true);
    showView("entrega");
  }

  function workerTieneHijos(worker) {
    return !!(worker && Array.isArray(worker.hijos) && worker.hijos.length);
  }

  /** Juguetes solo si el DNI tiene hijos en hijos_trabajadores.json */
  function syncRegalosPorHijos() {
    const chk = $("#chk-regalos");
    const tile = $("#tile-regalos");
    const sub = $("#regalos-sub");
    const ok = workerTieneHijos(currentWorker);
    if (chk) {
      chk.disabled = !ok;
      if (!ok) chk.checked = false;
    }
    if (tile) {
      tile.classList.toggle("is-locked", !ok);
      tile.setAttribute("aria-disabled", ok ? "false" : "true");
      tile.title = ok ? "" : "Sin hijos registrados: no corresponde juguetes";
    }
    if (sub) sub.textContent = ok ? "Juguetes" : "Sin hijos";
  }

  function syncCheckTiles() {
    $$(".check-tile").forEach((tile) => {
      const input = tile.querySelector("input");
      tile.classList.toggle("is-checked", !!(input && input.checked && !input.disabled));
    });
  }

  $$(".check-tile input").forEach((input) => {
    input.addEventListener("change", () => {
      if (input.id === "chk-regalos" && !workerTieneHijos(currentWorker)) {
        input.checked = false;
      }
      syncCheckTiles();
    });
  });

  $("#tile-regalos")?.addEventListener("click", (e) => {
    if (!workerTieneHijos(currentWorker)) {
      e.preventDefault();
      const chk = $("#chk-regalos");
      if (chk) chk.checked = false;
      syncCheckTiles();
    }
  });

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function initialOf(name) {
    const t = String(name || "").trim();
    return t ? t.charAt(0).toUpperCase() : "?";
  }

  function sexoLabel(sexo) {
    const s = String(sexo || "").toUpperCase();
    if (s === "F") return "F";
    if (s === "M") return "M";
    return "—";
  }

  /** Hijos solo lectura: tabla enlazada por DNI del trabajador */
  function renderHijos() {
    const listEl = $("#hijos-list");
    const body = $("#hijos-body");
    const table = listEl ? listEl.querySelector(".hijos-table") : null;
    const countEl = $("#hijos-count");
    const list = currentWorker?.hijos || [];
    if (countEl) countEl.textContent = String(list.length);
    if (!listEl) return;

    if (!list.length) {
      if (table) table.hidden = true;
      let empty = listEl.querySelector(".hijos-empty");
      if (!empty) {
        empty = document.createElement("p");
        empty.className = "hijos-empty";
        listEl.appendChild(empty);
      }
      empty.hidden = false;
      empty.textContent = "Sin hijos registrados en la base de datos";
      if (body) body.innerHTML = "";
      return;
    }

    if (table) table.hidden = false;
    const empty = listEl.querySelector(".hijos-empty");
    if (empty) empty.hidden = true;
    if (!body) return;

    body.innerHTML = list
      .map(
        (hijo) => `
      <tr>
        <td class="hijo-name">${escapeHtml(hijo.nombre || "—")}</td>
        <td>${escapeHtml(hijo.dni || "—")}</td>
        <td>${Number.isFinite(Number(hijo.edad)) ? Number(hijo.edad) : "—"}</td>
        <td>${escapeHtml(sexoLabel(hijo.sexo))}</td>
      </tr>`
      )
      .join("");
  }

  $("#btn-back-scan").addEventListener("click", () => {
    currentWorker = null;
    clearWorkerCard();
    Voice.cancel();
    resetSlideConfirm();
    Scanner.clearDedupe();
    Scanner.setBusy(false);
    Scanner.setPaused(false);
    showView("scan");
    const status = $("#scan-status");
    if (status) status.textContent = "Listo · escanea el siguiente QR";
    startCameraFromGesture({ quiet: true });
  });

  async function guardarEntregaRapido() {
    if (!currentWorker) return false;

    const canasta = $("#chk-canasta").checked;
    const regalos = workerTieneHijos(currentWorker) && $("#chk-regalos").checked;

    if (!canasta && !regalos) {
      return false;
    }

    // Con red: el GET nuevo manda. La cola de este celular sí se sostiene.
    const yaLocal = Api.peekYaEntregado
      ? Api.peekYaEntregado(currentWorker.dni)
      : { ya_entregado: false };

    const canAskServer =
      Api.configured() &&
      typeof navigator !== "undefined" &&
      navigator.onLine !== false;
    if (canAskServer && yaLocal && yaLocal.ya_entregado && yaLocal.fuente === "cola") {
      showYaEntregadoModal(currentWorker, yaLocal);
      resetSlideConfirm();
      return false;
    }
    if (canAskServer) {
      Modal.loading(
        "Verificando entrega",
        "Confirmando en el servidor antes de guardar…"
      );
      // Si la sesión venció, se guarda igual y la cola pide ingresar otra vez
      const check = await checkServer(currentWorker.dni);
      Modal.hideLoading();
      if (check && (check.timeout || check.offline)) {
        const backup = Api.peekYaEntregado
          ? Api.peekYaEntregado(currentWorker.dni)
          : { ya_entregado: false };
        if (backup && backup.ya_entregado) {
          showYaEntregadoModal(currentWorker, backup);
          resetSlideConfirm();
          return false;
        }
      }
      if (check && check.ya_entregado) {
        showYaEntregadoModal(currentWorker, check);
        resetSlideConfirm();
        return false;
      }
    } else if (yaLocal && yaLocal.ya_entregado) {
      showYaEntregadoModal(currentWorker, yaLocal);
      resetSlideConfirm();
      return false;
    }

    const record = {
      dni: currentWorker.dni,
      nombre: currentWorker.nombre,
      area: currentWorker.area,
      cargo: currentWorker.cargo || currentWorker.fundo,
      fundo: currentWorker.cargo || currentWorker.fundo,
      canasta,
      regalos,
      juguetes: regalos,
      hijos: (currentWorker.hijos || []).filter((h) => (h.nombre || "").trim()),
      fecha: currentWorker.fecha_display || nowParts().fecha,
      fecha_iso: currentWorker.fecha_iso || Api.limaParts().fecha,
      hora: currentWorker.hora_escaneada || Api.limaParts().hora,
      at: currentWorker.scanned_at || new Date().toISOString(),
      pending_sync: true,
    };

    AppData.saveEntrega(record);
    SyncQueue.enqueue(record);
    if (Api.writeCheckCache) Api.writeCheckCache(record.dni, record);

    entregasSesion += 1;
    sessionStorage.setItem("qb_entregas", String(entregasSesion));
    updateEntregasCount();
    showConfirm(record);
    return true;
  }

  /* —— Slider guardar —— */
  const slideEl = $("#slide-guardar");
  const slideKnob = slideEl?.querySelector(".slide-knob");
  const slideHint = slideEl?.querySelector(".slide-hint");
  let slideX = 0;
  let slideDragging = false;
  let slideStartX = 0;
  let slideMax = 0;

  function resetSlideConfirm() {
    if (!slideEl || !slideKnob) return;
    slideEl.classList.remove("is-done");
    slideX = 0;
    slideKnob.style.transform = "translateX(0px)";
    if (slideHint) {
      slideHint.textContent = "Desliza para enviar";
      slideHint.style.opacity = "1";
    }
  }

  function markSlideDone() {
    if (!slideEl || !slideKnob) return;
    const max = slideMaxTravel();
    slideEl.classList.add("is-done");
    slideKnob.style.transform = `translateX(${max}px)`;
    if (slideHint) {
      slideHint.style.opacity = "1";
      slideHint.textContent = "Enviado";
    }
  }

  function slideMaxTravel() {
    if (!slideEl || !slideKnob) return 0;
    const track = slideEl.querySelector(".slide-track");
    if (!track) return 0;
    return Math.max(0, track.clientWidth - slideKnob.offsetWidth - 8);
  }

  function onSlideMove(clientX) {
    if (!slideDragging || !slideKnob) return;
    const dx = clientX - slideStartX;
    slideX = Math.max(0, Math.min(slideMax, dx));
    slideKnob.style.transform = `translateX(${slideX}px)`;
    if (slideHint) {
      slideHint.style.opacity = String(Math.max(0.15, 1 - slideX / (slideMax || 1)));
    }
  }

  function onSlideEnd() {
    if (!slideDragging) return;
    slideDragging = false;
    const reached = slideMax > 0 && slideX >= slideMax * 0.82;
    if (!reached) {
      resetSlideConfirm();
      return;
    }

    // Validar ANTES de decir "Guardado"
    const canasta = $("#chk-canasta")?.checked;
    const regalos = $("#chk-regalos")?.checked;
    if (!canasta && !regalos) {
      Voice.speakNow("Selecciona entrega");
      resetSlideConfirm();
      Modal.warn(
        "Falta seleccionar entrega",
        "Marca Canasta y/o Regalos (Juguetes) antes de guardar."
      );
      return;
    }

    guardarEntregaRapido().then((saved) => {
      if (saved) markSlideDone();
      else resetSlideConfirm();
    });
  }

  if (slideEl && slideKnob) {
    const start = (clientX) => {
      if (slideEl.classList.contains("is-done")) return;
      slideDragging = true;
      slideMax = slideMaxTravel();
      slideStartX = clientX - slideX;
    };

    slideKnob.addEventListener(
      "pointerdown",
      (e) => {
        e.preventDefault();
        slideKnob.setPointerCapture?.(e.pointerId);
        start(e.clientX);
      },
      { passive: false }
    );
    slideKnob.addEventListener("pointermove", (e) => onSlideMove(e.clientX));
    slideKnob.addEventListener("pointerup", onSlideEnd);
    slideKnob.addEventListener("pointercancel", onSlideEnd);

    // También arrastrar desde la pista
    slideEl.addEventListener(
      "pointerdown",
      (e) => {
        if (e.target === slideKnob || slideKnob.contains(e.target)) return;
        if (slideEl.classList.contains("is-done")) return;
        e.preventDefault();
        start(e.clientX);
        onSlideMove(e.clientX);
      },
      { passive: false }
    );
    window.addEventListener("pointermove", (e) => {
      if (slideDragging) onSlideMove(e.clientX);
    });
    window.addEventListener("pointerup", onSlideEnd);
  }

  $("#btn-guardar").addEventListener("click", () => {
    const canasta = $("#chk-canasta")?.checked;
    const regalos = $("#chk-regalos")?.checked;
    if (!canasta && !regalos) {
      Modal.warn(
        "Falta seleccionar entrega",
        "Marca Canasta y/o Regalos (Juguetes) antes de guardar."
      );
      return;
    }
    guardarEntregaRapido();
  });

  let serverSyncTimer = 0;
  async function pullServerIfChanged(force) {
    if (!sessionOk || !Api.syncServerEntregas) return;
    try {
      await Api.syncServerEntregas({ force: !!force });
    } catch (_) {
      /* el escaneo igual pide GET fresco */
    }
  }

  function startServerSync() {
    pullServerIfChanged(true);
    if (serverSyncTimer) return;
    serverSyncTimer = setInterval(() => {
      pullServerIfChanged(false);
    }, 8000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") pullServerIfChanged(true);
    });
    window.addEventListener("online", () => {
      pullServerIfChanged(true);
    });
    if (SyncQueue && typeof SyncQueue.onChange === "function") {
      SyncQueue.onChange(() => {
        pullServerIfChanged(false);
      });
    }
  }

  function showConfirm(record) {
    $("#sum-nombre").textContent = record.nombre;
    $("#sum-dni").textContent = record.dni;
    $("#sum-canasta").textContent = record.canasta ? "Entregada" : "No";
    $("#sum-regalos").textContent = record.regalos ? "Entregados" : "No";
    $("#sum-fecha").textContent = record.fecha;
    $("#sum-hora").textContent = (() => {
      const h = String(record.hora || "");
      const m = h.match(/^(\d{1,2}):(\d{2})/);
      if (!m) return h;
      let hr = Number(m[1]);
      const ap = hr >= 12 ? "pm" : "am";
      hr = hr % 12 || 12;
      return `${String(hr).padStart(2, "0")}:${m[2]} ${ap}`;
    })();

    $("#modal-ok").hidden = false;
    Voice.speakNow("Listo. Siguiente");
  }

  /** Tras OK: vuelve al escáner listo para el siguiente trabajador */
  function readyNextWorker() {
    $("#modal-ok").hidden = true;
    currentWorker = null;
    clearWorkerCard();
    resetSlideConfirm();
    Scanner.clearDedupe();
    Scanner.setBusy(false);
    Scanner.setPaused(false);
    showView("scan");
    updateEntregasCount();
    updateSyncUi();

    const status = $("#scan-status");
    if (status) {
      status.textContent = `Listo · siguiente QR (${entregasSesion} entregas)`;
    }

    // Cámara activa de inmediato para fila rápida
    startCameraFromGesture({ quiet: true });
    SyncQueue.flush().catch(() => {});
  }

  $("#btn-modal-ok").addEventListener("click", readyNextWorker);
  $("#modal-ok .modal-backdrop").addEventListener("click", readyNextWorker);

  // Fecha default = hoy Lima
  (function initReportFecha() {
    const input = $("#report-fecha");
    if (!input) return;
    input.value = Api.limaParts().fecha;
  })();

  $("#btn-report-local").addEventListener("click", async () => {
    Scanner.setPaused(true);
    try {
      await downloadPdfCelular();
    } finally {
      if (views.scan.classList.contains("is-active")) Scanner.setPaused(false);
    }
  });

  $("#btn-report-server").addEventListener("click", async () => {
    if (!Api.configured()) {
      await Modal.warn(
        "Falta configurar el servidor",
        "Pega la URL del Web App en js/config.js (GAS_URL)."
      );
      return;
    }

    const hoy = Api.limaParts().fecha;
    const input = $("#report-fecha");
    if (input) input.value = hoy;
    // Temporada Navidad: varios días de entrega
    const desde = `${hoy.slice(0, 4)}-12-01`;
    const hasta = `${hoy.slice(0, 4)}-12-31`;

    Scanner.setPaused(true);
    Modal.loading(
      "Generando PDF oficial",
      "Espere un momento. Estamos consultando el registro y armando el documento…"
    );
    try {
      const result = await Report.downloadServerPdf({ desde, hasta });
      Modal.hideLoading();
      await Modal.success(
        "PDF listo",
        `Se descargó el reporte oficial · ${result.total} entrega(s), orden A–Z.`
      );
    } catch (err) {
      Modal.hideLoading();
      if (err && err.message === "empty") {
        await Modal.warn(
          "Sin datos",
          "No hay entregas registradas en la temporada."
        );
      } else {
        await Modal.error(
          "No se pudo generar el PDF",
          "Revisa la conexión e intenta de nuevo."
        );
      }
    } finally {
      Modal.hideLoading();
      if (views.scan.classList.contains("is-active")) Scanner.setPaused(false);
    }
  });

  /* —— Session restore (sin parpadeo: class session-restore ya en <html>) —— */
  const needsToken =
    Api.configured() &&
    typeof navigator !== "undefined" &&
    navigator.onLine !== false &&
    !(Api.readToken && Api.readToken());

  if (sessionUser && sessionUser.dni && !needsToken) {
    sessionOk = true;
    showView("scan");
    $("#scan-status").textContent = "Abriendo cámara…";
    startCameraFromGesture({ quiet: true });
    startServerSync();
  } else {
    if (needsToken && sessionUser && sessionUser.dni) {
      AppData.clearSession();
      sessionUser = null;
    }
    document.documentElement.classList.remove("session-restore");
    showView("login");
  }

  /* —— Service Worker + aviso de actualización (Netlify) —— */
  function showUpdateBanner(worker) {
    waitingWorker = worker || waitingWorker;
    const banner = $("#update-banner");
    if (banner) banner.hidden = false;
  }

  function hideUpdateBanner() {
    const banner = $("#update-banner");
    if (banner) banner.hidden = true;
  }

  $("#btn-update-app")?.addEventListener("click", () => {
    hideUpdateBanner();
    // Sesión en localStorage se conserva al recargar
    if (waitingWorker) {
      waitingWorker.postMessage({ type: "SKIP_WAITING" });
    } else if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: "SKIP_WAITING" });
    }
    // Si ya está listo el nuevo SW
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (reg && reg.waiting) reg.waiting.postMessage({ type: "SKIP_WAITING" });
    });
  });

  if ("serviceWorker" in navigator) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (refreshing) return;
      refreshing = true;
      // Recarga limpia — no cierra sesión (localStorage)
      window.location.reload();
    });

    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js")
        .then((reg) => {
          if (reg.waiting) showUpdateBanner(reg.waiting);

          reg.addEventListener("updatefound", () => {
            const nw = reg.installing;
            if (!nw) return;
            nw.addEventListener("statechange", () => {
              if (
                nw.state === "installed" &&
                navigator.serviceWorker.controller
              ) {
                showUpdateBanner(nw);
              }
            });
          });

          // Revisa updates al volver a la app / periódicamente
          setInterval(() => {
            reg.update().catch(() => {});
          }, 60000);
          document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") {
              reg.update().catch(() => {});
            }
          });
        })
        .catch(() => {
          /* file:// u offline */
        });
    });
  }
})();
