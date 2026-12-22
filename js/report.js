/**
 * PDF formal QBerries — reporte de entregas (azul, centrado, con bordes)
 */
(function (global) {
  "use strict";

  const LOGO_URL = "assets/logo-qberries.png";
  let logoDataUrl = null;

  function getJsPDF() {
    const g = global.jspdf || global.jsPDF;
    if (g && g.jsPDF) return g.jsPDF;
    return null;
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function asciiSafe(s) {
    return String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ñ/g, "n")
      .replace(/Ñ/g, "N");
  }

  function stamp() {
    const d = new Date();
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  }

  function loadLocal() {
    if (global.AppData && typeof AppData.listEntregas === "function") {
      return AppData.listEntregas();
    }
    try {
      const list = JSON.parse(localStorage.getItem("qberries_entregas_2026") || "[]");
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function loadLogo() {
    if (logoDataUrl) return Promise.resolve(logoDataUrl);
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = img.naturalWidth || 256;
          c.height = img.naturalHeight || 256;
          c.getContext("2d").drawImage(img, 0, 0);
          logoDataUrl = c.toDataURL("image/png");
          resolve(logoDataUrl);
        } catch (_) {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = LOGO_URL;
    });
  }

  function fechaLarga(isoOrEs) {
    const s = String(isoOrEs || "");
    let d;
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) d = new Date(s.slice(0, 10) + "T12:00:00");
    else if (/^\d{2}\/\d{2}\/\d{4}/.test(s)) {
      const [dd, mm, yy] = s.split(/[\/\s]/);
      d = new Date(`${yy}-${mm}-${dd}T12:00:00`);
    } else d = new Date();
    try {
      return d.toLocaleDateString("es-PE", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
      });
    } catch (_) {
      return s;
    }
  }

  function sortByNombre(list) {
    return [...list].sort((a, b) =>
      asciiSafe(a.nombre || "").localeCompare(asciiSafe(b.nombre || ""), "es", {
        sensitivity: "base",
      })
    );
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  /** Normaliza fecha a MM-DD-YYYY */
  function toUsDate(raw) {
    const s = String(raw || "").trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
      const [y, m, d] = s.slice(0, 10).split("-");
      return `${m}-${d}-${y}`;
    }
    if (/^\d{2}\/\d{2}\/\d{4}/.test(s)) {
      const [d, m, y] = s.split(/[\/\s]/);
      return `${m}-${d}-${y}`;
    }
    if (/^\d{2}-\d{2}-\d{4}/.test(s)) return s.slice(0, 10);
    return "";
  }

  /** 24h o 12h → "04:30 am" */
  function toAmPm(rawHora) {
    const s = String(rawHora || "").trim().toLowerCase();
    if (!s) return "";
    const ampmMatch = s.match(/^(\d{1,2}):(\d{2})\s*(a\.?\s*m\.?|p\.?\s*m\.?|am|pm)$/i);
    if (ampmMatch) {
      let h = Number(ampmMatch[1]);
      const min = ampmMatch[2];
      const ap = /p/i.test(ampmMatch[3]) ? "pm" : "am";
      if (h === 0) h = 12;
      if (h > 12) h = h - 12;
      return `${pad2(h)}:${min} ${ap}`;
    }
    const m24 = s.match(/^(\d{1,2}):(\d{2})/);
    if (!m24) return s;
    let h = Number(m24[1]);
    const min = m24[2];
    const ap = h >= 12 ? "pm" : "am";
    h = h % 12;
    if (h === 0) h = 12;
    return `${pad2(h)}:${min} ${ap}`;
  }

  /** Ej: 12-20-2026  04:30 am */
  function formatFechaHora(r) {
    const fecha =
      toUsDate(r.fecha_iso || r.fecha_local || r.fecha) ||
      toUsDate((r.at || "").slice(0, 10));
    const hora = toAmPm(r.hora || r.hora_escaneada || r.hora_local || "");
    if (fecha && hora) return `${fecha}  ${hora}`;
    if (fecha) return fecha;
    if (hora) return hora;
    return "—";
  }

  function textCenter(doc, text, x, width, baselineY) {
    doc.text(asciiSafe(text), x + width / 2, baselineY, { align: "center" });
  }

  function fitName(doc, text, maxW) {
    const value = asciiSafe(text || "—");
    const limit = Math.max(8, maxW - 2.6);
    doc.setFont("helvetica", "bold");
    let size = 7;
    doc.setFontSize(size);
    while (size > 6.2 && doc.getTextWidth(value) > limit) {
      size = Math.round((size - 0.2) * 10) / 10;
      doc.setFontSize(size);
    }
    if (doc.getTextWidth(value) <= limit) return { size, lines: [value] };

    const words = value.split(/\s+/).filter(Boolean);
    const lines = [];
    let current = "";
    words.forEach((word) => {
      const trial = current ? current + " " + word : word;
      if (!current || doc.getTextWidth(trial) <= limit) current = trial;
      else {
        lines.push(current);
        current = word;
      }
    });
    if (current) lines.push(current);
    if (lines.length <= 2 && lines.every((line) => doc.getTextWidth(line) <= limit)) {
      return { size, lines };
    }
    return { size, lines: [value] };
  }

  async function buildPdf(rawList, meta) {
    const JsPDF = getJsPDF();
    if (!JsPDF) throw new Error("jsPDF no cargó");
    const list = sortByNombre(rawList || []);
    if (!list.length) throw new Error("empty");

    const logo = await loadLogo();
    const doc = new JsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 12;
    const tableW = pageW - margin * 2;

    // Solo azul / gris — sin verde
    const ink = {
      navy: [15, 55, 95],
      mid: [36, 82, 130],
      soft: [232, 240, 248],
      line: [190, 208, 226],
      border: [150, 175, 200],
      muted: [90, 110, 130],
      text: [22, 40, 62],
      yes: [15, 55, 95],
      no: [120, 135, 150],
      white: [255, 255, 255],
      row: [244, 248, 252],
    };

    const cols = [
      { key: "n", t: "N°", w: 9 },
      { key: "dni", t: "DNI", w: 20 },
      { key: "nombre", t: "Trabajador", w: 71 },
      { key: "area", t: "Area", w: 22 },
      { key: "canasta", t: "Canasta", w: 16 },
      { key: "juguetes", t: "Juguetes", w: 16 },
      { key: "hora", t: "Fecha / hora", w: 32 },
    ];
    const sumW = cols.reduce((a, c) => a + c.w, 0);
    if (sumW !== tableW) cols[2].w += tableW - sumW;

    function colX(index) {
      let x = margin;
      for (let i = 0; i < index; i++) x += cols[i].w;
      return x;
    }

    function drawOuterBox(x, y, w, h) {
      doc.setDrawColor(ink.border[0], ink.border[1], ink.border[2]);
      doc.setLineWidth(0.18);
      doc.rect(x, y, w, h, "S");
    }

    function drawHeaderRow(y) {
      const h = 9;
      doc.setFillColor(ink.navy[0], ink.navy[1], ink.navy[2]);
      doc.rect(margin, y, tableW, h, "F");
      doc.setDrawColor(ink.border[0], ink.border[1], ink.border[2]);
      doc.setLineWidth(0.18);
      doc.rect(margin, y, tableW, h, "S");

      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      cols.forEach((c, i) => {
        const x = colX(i);
        if (i > 0) {
          doc.setDrawColor(140, 170, 200);
          doc.setLineWidth(0.12);
          doc.line(x, y, x, y + h);
        }
        textCenter(doc, c.t, x, c.w, y + 6);
      });
      return h;
    }

    function rowHeight(r) {
      const fitted = fitName(doc, String(r.nombre || "—"), cols[2].w);
      return fitted.lines.length > 1 ? 11.4 : 8.5;
    }

    function drawDataRow(r, i, y) {
      const fitted = fitName(doc, String(r.nombre || "—"), cols[2].w);
      const h = fitted.lines.length > 1 ? 11.4 : 8.5;
      if (i % 2 === 0) {
        doc.setFillColor(ink.row[0], ink.row[1], ink.row[2]);
        doc.rect(margin, y, tableW, h, "F");
      } else {
        doc.setFillColor(255, 255, 255);
        doc.rect(margin, y, tableW, h, "F");
      }

      doc.setDrawColor(ink.line[0], ink.line[1], ink.line[2]);
      doc.setLineWidth(0.12);
      doc.rect(margin, y, tableW, h, "S");

      const values = [
        String(i + 1),
        String(r.dni || "—"),
        fitted.lines.join(" "),
        asciiSafe(String(r.area || "—")).slice(0, 14),
        r.canasta ? "Si" : "No",
        r.regalos || r.juguetes ? "Si" : "No",
        formatFechaHora(r),
      ];

      cols.forEach((c, ci) => {
        const x = colX(ci);
        if (ci > 0) {
          doc.line(x, y, x, y + h);
        }

        const val = values[ci];
        const isFlag = ci === 4 || ci === 5;
        const isWhen = ci === 6;
        if (isFlag) {
          const ok = val === "Si";
          doc.setFont("helvetica", ok ? "bold" : "normal");
          doc.setTextColor(
            ok ? ink.yes[0] : ink.no[0],
            ok ? ink.yes[1] : ink.no[1],
            ok ? ink.yes[2] : ink.no[2]
          );
          doc.setFontSize(7.4);
        } else if (isWhen) {
          doc.setFont("helvetica", "normal");
          doc.setTextColor(ink.text[0], ink.text[1], ink.text[2]);
          doc.setFontSize(6.6);
        } else {
          doc.setFont("helvetica", ci === 2 ? "bold" : "normal");
          doc.setTextColor(ink.text[0], ink.text[1], ink.text[2]);
          doc.setFontSize(ci === 2 ? fitted.size : 7.4);
        }
        if (ci === 2 && fitted.lines.length > 1) {
          textCenter(doc, fitted.lines[0], x, c.w, y + 4.6);
          textCenter(doc, fitted.lines[1], x, c.w, y + 8.6);
        } else {
          textCenter(doc, val, x, c.w, y + (h > 9 ? 7.2 : 5.6));
        }
      });

      return h;
    }

    let y = 11;

    // Header con logo (colores del logo intactos) + textos azul
    if (logo) {
      try {
        doc.addImage(logo, "PNG", margin, y, 17, 17);
      } catch (_) {
        /* ignore */
      }
    }

    doc.setTextColor(ink.navy[0], ink.navy[1], ink.navy[2]);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.text(asciiSafe("QBerries"), margin + 21, y + 7);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(ink.mid[0], ink.mid[1], ink.mid[2]);
    doc.text(
      asciiSafe(meta.subtitle || "Entrega de canastas y juguetes — Navidad"),
      margin + 21,
      y + 13
    );

    const rightX = pageW - margin;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(ink.navy[0], ink.navy[1], ink.navy[2]);
    doc.text(asciiSafe(fechaLarga(meta.fechaLabel || new Date().toISOString())), rightX, y + 7, {
      align: "right",
    });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(ink.muted[0], ink.muted[1], ink.muted[2]);
    doc.text(
      asciiSafe(`Generado: ${new Date().toLocaleString("es-PE")}`),
      rightX,
      y + 12.5,
      { align: "right" }
    );

    y = 32;
    doc.setDrawColor(ink.border[0], ink.border[1], ink.border[2]);
    doc.setLineWidth(0.25);
    doc.line(margin, y, pageW - margin, y);
    y += 7;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(ink.navy[0], ink.navy[1], ink.navy[2]);
    doc.text(asciiSafe(meta.banner || "REPORTE DE ENTREGAS"), pageW / 2, y, { align: "center" });
    y += 5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(ink.muted[0], ink.muted[1], ink.muted[2]);
    doc.text(asciiSafe(meta.sourceNote || "Registro oficial de entregas"), pageW / 2, y, {
      align: "center",
    });
    y += 7;

    // Resumen con bordes, texto centrado
    const canastas = list.filter((r) => r.canasta).length;
    const juguetes = list.filter((r) => r.regalos || r.juguetes).length;
    const gap = 4;
    const cardW = (tableW - gap * 2) / 3;
    const cardH = 16;
    const cards = [
      { label: "Trabajadores", value: String(list.length) },
      { label: "Canastas", value: String(canastas) },
      { label: "Juguetes", value: String(juguetes) },
    ];
    cards.forEach((c, i) => {
      const x = margin + i * (cardW + gap);
      doc.setFillColor(ink.soft[0], ink.soft[1], ink.soft[2]);
      doc.rect(x, y, cardW, cardH, "F");
      drawOuterBox(x, y, cardW, cardH);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(ink.mid[0], ink.mid[1], ink.mid[2]);
      textCenter(doc, c.label, x, cardW, y + 5.5);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(14);
      doc.setTextColor(ink.navy[0], ink.navy[1], ink.navy[2]);
      textCenter(doc, c.value, x, cardW, y + 12.5);
    });
    y += cardH + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(ink.navy[0], ink.navy[1], ink.navy[2]);
    doc.text(asciiSafe("Listado de trabajadores (orden alfabetico)"), pageW / 2, y, {
      align: "center",
    });
    y += 5;

    // Tabla con bordes (se cierra por página)
    let tableTop = y;
    let headerH = drawHeaderRow(y);
    y += headerH;

    function closeTableFrame() {
      doc.setDrawColor(ink.border[0], ink.border[1], ink.border[2]);
      doc.setLineWidth(0.2);
      doc.rect(margin, tableTop, tableW, y - tableTop, "S");
    }

    list.forEach((r, i) => {
      if (y + rowHeight(r) > pageH - 16) {
        closeTableFrame();
        doc.addPage();
        y = 14;
        tableTop = y;
        headerH = drawHeaderRow(y);
        y += headerH;
      }
      y += drawDataRow(r, i, y);
    });

    closeTableFrame();

    // Pie
    doc.setDrawColor(ink.border[0], ink.border[1], ink.border[2]);
    doc.setLineWidth(0.2);
    doc.line(margin, pageH - 14, pageW - margin, pageH - 14);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.8);
    doc.setTextColor(ink.navy[0], ink.navy[1], ink.navy[2]);
    doc.text(
      asciiSafe("Documento de uso interno · exclusivo QBerries · no distribuir fuera de la empresa"),
      pageW / 2,
      pageH - 9.5,
      { align: "center" }
    );
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(ink.muted[0], ink.muted[1], ink.muted[2]);
    doc.text(asciiSafe("QBerries · Entrega de canastas y juguetes — Navidad"), pageW / 2, pageH - 5.5, {
      align: "center",
    });

    const name = `QBerries_Entregas_${meta.tag || "oficial"}_${stamp()}.pdf`;
    doc.save(name);
    return { name, total: list.length };
  }

  async function downloadLocalPdf() {
    return buildPdf(loadLocal(), {
      subtitle: "Entrega de canastas y juguetes — Navidad",
      banner: "REPORTE DE ENTREGAS",
      sourceNote: "Registro del dispositivo · orden alfabetico por nombre",
      tag: "local",
      fechaLabel: new Date().toISOString(),
    });
  }

  async function downloadServerPdf(opts) {
    if (!global.Api || !Api.configured()) throw new Error("no_url");
    const data = await Api.fetchEntregas(opts || {});
    const list = Array.isArray(data.entregas) ? data.entregas : [];
    const rango =
      data.desde && data.hasta && data.desde !== data.hasta
        ? `${data.desde} al ${data.hasta}`
        : data.fecha || data.desde || "";
    return buildPdf(list, {
      subtitle: "Entrega de canastas y juguetes — Navidad",
      banner: "REPORTE DE ENTREGAS",
      sourceNote: asciiSafe(
        rango
          ? `Registro oficial · ${rango} · ${list.length} trabajador(es) · orden A-Z`
          : `Registro oficial · ${list.length} trabajador(es) · orden A-Z`
      ),
      tag: "oficial",
      fechaLabel: data.fecha || data.hasta || data.desde || new Date().toISOString(),
    });
  }

  global.Report = {
    downloadPdf: downloadLocalPdf,
    downloadLocalPdf,
    downloadServerPdf,
    loadEntregas: loadLocal,
  };
})(window);
