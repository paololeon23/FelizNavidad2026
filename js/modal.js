/**
 * Modales QBerries — success | error | warn | info | confirm
 */
(function (global) {
  "use strict";

  const ICONS = {
    success:
      '<svg viewBox="0 0 24 24" width="36" height="36"><path fill="#fff" d="M9.5 16.2 5.3 12l1.4-1.4 2.8 2.8 7.8-7.8L18.7 7z"/></svg>',
    error:
      '<svg viewBox="0 0 24 24" width="36" height="36"><path fill="#fff" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm3.5 12.1-1.4 1.4L12 13.4l-2.1 2.1-1.4-1.4 2.1-2.1-2.1-2.1 1.4-1.4L12 10.6l2.1-2.1 1.4 1.4-2.1 2.1Z"/></svg>',
    warn:
      '<svg viewBox="0 0 24 24" width="36" height="36"><path fill="#fff" d="M12 3 1 21h22Zm0 4.8 6.4 11.2H5.6Zm-1 4h2v4h-2zm0 5h2v2h-2z"/></svg>',
    info:
      '<svg viewBox="0 0 24 24" width="36" height="36"><path fill="#fff" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm1 15h-2v-6h2zm0-8h-2V7h2z"/></svg>',
    confirm:
      '<svg viewBox="0 0 24 24" width="36" height="36"><path fill="#fff" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm1 15h-2v-2h2zm0-4h-2V7h2z"/></svg>',
    loading:
      '<span class="qb-spinner" aria-hidden="true"></span>',
  };

  let root = null;
  let resolveFn = null;

  function ensure() {
    if (root) return root;
    root = document.createElement("div");
    root.id = "qb-modal";
    root.className = "qb-modal";
    root.hidden = true;
    root.innerHTML = `
      <div class="qb-modal-backdrop" data-qb-dismiss></div>
      <div class="qb-modal-sheet" role="dialog" aria-modal="true" aria-labelledby="qb-modal-title">
        <div class="qb-modal-icon" id="qb-modal-icon" aria-hidden="true"></div>
        <h2 class="qb-modal-title" id="qb-modal-title"></h2>
        <p class="qb-modal-text" id="qb-modal-text"></p>
        <div class="qb-modal-body" id="qb-modal-body" hidden></div>
        <div class="qb-modal-actions" id="qb-modal-actions"></div>
      </div>
    `;
    document.body.appendChild(root);

    root.querySelector("[data-qb-dismiss]").addEventListener("click", () => {
      if (root.dataset.dismissible === "1") close(false);
    });

    return root;
  }

  function close(result) {
    const el = ensure();
    el.hidden = true;
    el.dataset.open = "0";
    document.body.classList.remove("qb-modal-open");
    const fn = resolveFn;
    resolveFn = null;
    if (fn) fn(result);
  }

  /**
   * @param {object} opts
   * @param {'success'|'error'|'warn'|'info'|'confirm'|'loading'} [opts.type]
   * @param {string} opts.title
   * @param {string} [opts.text]
   * @param {string|HTMLElement} [opts.html]
   * @param {string} [opts.okText]
   * @param {string} [opts.cancelText]
   * @param {boolean} [opts.dismissible]
   * @returns {Promise<boolean>}
   */
  function show(opts) {
    const el = ensure();
    const type = opts.type || "info";
    const icon = el.querySelector("#qb-modal-icon");
    const title = el.querySelector("#qb-modal-title");
    const text = el.querySelector("#qb-modal-text");
    const body = el.querySelector("#qb-modal-body");
    const actions = el.querySelector("#qb-modal-actions");
    const isLoading = type === "loading";

    el.dataset.type = type;
    el.dataset.dismissible =
      opts.dismissible === false || isLoading ? "0" : "1";
    const danger = !!opts.danger;
    icon.className = `qb-modal-icon is-${danger && type === "confirm" ? "warn" : type}`;
    icon.innerHTML = danger && type === "confirm" ? ICONS.warn : ICONS[type] || ICONS.info;
    title.textContent = opts.title || "";

    if (opts.text) {
      text.hidden = false;
      text.textContent = opts.text;
    } else {
      text.hidden = true;
      text.textContent = "";
    }

    if (opts.html) {
      body.hidden = false;
      if (typeof opts.html === "string") body.innerHTML = opts.html;
      else {
        body.innerHTML = "";
        body.appendChild(opts.html);
      }
    } else {
      body.hidden = true;
      body.innerHTML = "";
    }

    actions.innerHTML = "";
    const isConfirm = type === "confirm";
    const extraButtons = Array.isArray(opts.extraButtons) ? opts.extraButtons : [];
    const tagged = extraButtons.length > 0;

    if (!isLoading) {
      const built = {};
      if (isConfirm) {
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "btn btn-soft btn-block";
        cancel.textContent = opts.cancelText || "Cancelar";
        cancel.addEventListener("click", () => close(tagged ? "cancel" : false));
        built.cancel = cancel;
      }

      const ok = document.createElement("button");
      ok.type = "button";
      ok.className = `btn btn-block ${
        opts.okClass ||
        (danger || type === "error"
          ? "btn-danger"
          : type === "warn"
            ? "btn-warn"
            : "btn-primary")
      }`;
      ok.textContent = opts.okText || (isConfirm ? "Confirmar" : "OK");
      ok.addEventListener("click", () => close(tagged ? "ok" : true));
      built.ok = ok;

      extraButtons.forEach((item) => {
        if (!item || !item.id) return;
        const extra = document.createElement("button");
        extra.type = "button";
        extra.className = `btn btn-block ${item.className || "btn-soft"}`;
        extra.textContent = item.text || item.id;
        extra.addEventListener("click", () => close(item.id));
        built[item.id] = extra;
      });

      const order = Array.isArray(opts.buttonOrder) && opts.buttonOrder.length
        ? opts.buttonOrder
        : ["cancel", "ok"].concat(extraButtons.map((item) => item && item.id).filter(Boolean));
      const seen = {};
      order.forEach((id) => {
        if (!built[id] || seen[id]) return;
        seen[id] = true;
        actions.appendChild(built[id]);
      });
      Object.keys(built).forEach((id) => {
        if (!seen[id]) actions.appendChild(built[id]);
      });

      const focusEl =
        opts.focus === "cancel" && built.cancel ? built.cancel : ok;
      requestAnimationFrame(() => focusEl.focus());
    } else {
      actions.hidden = true;
    }

    if (!isLoading) actions.hidden = false;

    el.hidden = false;
    el.dataset.open = "1";
    document.body.classList.add("qb-modal-open");

    return new Promise((resolve) => {
      resolveFn = resolve;
    });
  }

  function success(title, text, extra) {
    return show({ type: "success", title, text, ...(extra || {}) });
  }
  function error(title, text, extra) {
    return show({ type: "error", title, text, ...(extra || {}) });
  }
  function warn(title, text, extra) {
    return show({ type: "warn", title, text, ...(extra || {}) });
  }
  function info(title, text, extra) {
    return show({ type: "info", title, text, ...(extra || {}) });
  }
  function confirm(title, text, extra) {
    return show({ type: "confirm", title, text, ...(extra || {}) });
  }

  /** Modal formal de espera (sin botón, no se cierra al tocar fuera) */
  function loading(title, text) {
    show({
      type: "loading",
      title: title || "Generando documento",
      text: text || "Espere un momento, por favor…",
      dismissible: false,
    });
  }

  function hideLoading() {
    const el = ensure();
    if (el.dataset.type === "loading") close(true);
  }

  global.Modal = {
    show,
    success,
    error,
    warn,
    info,
    confirm,
    loading,
    hideLoading,
    close,
  };
})(window);
