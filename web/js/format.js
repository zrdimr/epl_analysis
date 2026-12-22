// @ts-check
/** Safe DOM utilities, formatters, CSV exporter, and UI helper badges. */

/**
 * Create a DOM element safely using textContent for strings (XSS-safe).
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {Array<Node|string|number|null|undefined|false>} [children]
 * @returns {HTMLElement}
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = String(v);
    else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
    else if (k === "dataset" && typeof v === "object") {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, "");
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/**
 * Clear container safely.
 * @param {HTMLElement} container
 */
export function clearEl(container) {
  while (container.firstChild) container.removeChild(container.firstChild);
}

/**
 * Validate external URL before setting href/src.
 * @param {string | null | undefined} url
 * @returns {string}
 */
export function safeUrl(url) {
  if (!url) return "#";
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
  } catch {
    return "#";
  }
  return "#";
}

/**
 * @param {number | null | undefined} val
 * @param {number} [digits]
 * @param {boolean} [signed]
 */
export function fmtNum(val, digits = 0, signed = false) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
  const n = Number(val);
  const str = n.toFixed(digits);
  return signed && n > 0 ? `+${str}` : str;
}

/**
 * Convert raw KPI value according to Total vs Per-90 toggle.
 * @param {number | null | undefined} raw
 * @param {number} minutes
 * @param {{ per90?: boolean, suffix?: string, signed?: boolean }} def
 * @param {"total" | "per90"} mode
 */
export function fmtKpi(raw, minutes, def, mode) {
  if (raw === null || raw === undefined || Number.isNaN(Number(raw))) return "—";
  let v = Number(raw);
  const isRate = mode === "per90" && Boolean(def.per90);
  if (isRate) {
    v = minutes > 0 ? (v / minutes) * 90 : 0;
    return fmtNum(v, 2, Boolean(def.signed));
  }
  const digits = def.suffix === "%" ? 1 : Number.isInteger(v) ? 0 : 1;
  return `${fmtNum(v, digits, Boolean(def.signed))}${def.suffix || ""}`;
}

/**
 * @param {number} pct
 */
export function pctColor(pct) {
  if (pct >= 85) return "#10B981";
  if (pct >= 65) return "#38BDF8";
  if (pct >= 40) return "#94A3B8";
  return "#F43F5E";
}

/**
 * @param {string} quality
 */
export function qualityBadge(quality) {
  const q = (quality || "ESTIMATED").toUpperCase();
  const cls =
    q === "VERIFIED" ? "badge badge-verified" :
    q === "PARTIAL" ? "badge badge-partial" :
    "badge badge-estimated";
  const label =
    q === "VERIFIED" ? "VERIFIED" :
    q === "PARTIAL" ? "PARTIAL" :
    "ESTIMATED";
  return el("span", { class: cls, title: `Status kualitas data: ${label}` }, [label]);
}

/**
 * @param {string} compId
 */
export function compBadge(compId) {
  const c = (compId || "").toLowerCase();
  const map = {
    epl: { cls: "badge badge-epl", text: "EPL" },
    ucl: { cls: "badge badge-ucl", text: "UCL" },
    cs: { cls: "badge badge-elite", text: "Shield" },
    efl: { cls: "badge badge-warning", text: "EFL Cup" },
    fac: { cls: "badge badge-arsenal", text: "FA Cup" },
    all: { cls: "badge badge-arsenal", text: "All Comps" },
  };
  const info = map[c] || { cls: "badge", text: c.toUpperCase() };
  return el("span", { class: info.cls }, [info.text]);
}

/**
 * Translate autopsy cause code into readable Indonesian label.
 * @param {string} code
 */
export function causeLabel(code) {
  const map = {
    TRANSITION: "Transisi Defensif",
    SET_PIECE: "Bola Mati / Udara",
    FINISHING_WASTE: "Pemborosan xG",
    FATIGUE: "Kelelahan & Rotasi",
    GAME_STATE: "Manajemen Unggul",
    TACTICAL_MATCHUP: "Taktik Lawan",
    PENALTY_DISCIPLINE: "Penalti & Disiplin",
  };
  return map[code] || code;
}

/**
 * @param {number} seconds
 */
export function fmtClock(seconds) {
  const clamped = Math.max(0, Math.floor(seconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Download array of objects as RFC4180 CSV file.
 * @param {string} filename
 * @param {string[]} headers
 * @param {Array<Array<string|number|null|undefined>>} rows
 */
export function downloadCsv(filename, headers, rows) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = [headers.map(esc).join(",")];
  for (const r of rows) lines.push(r.map(esc).join(","));
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}

/**
 * Show floating tooltip near mouse coordinates.
 * @param {MouseEvent} evt
 * @param {string} title
 * @param {string[]} lines
 */
export function showTooltip(evt, title, lines) {
  const tip = document.getElementById("chartTooltip");
  if (!tip) return;
  clearEl(tip);
  tip.appendChild(el("div", { style: { fontWeight: "700", marginBottom: "4px" } }, [title]));
  for (const line of lines) {
    tip.appendChild(el("div", { class: "muted mono", style: { fontSize: "11.5px" } }, [line]));
  }
  tip.hidden = false;
  const pad = 14;
  const left = Math.min(window.innerWidth - 280, evt.clientX + pad);
  const top = Math.min(window.innerHeight - 130, evt.clientY + pad);
  tip.style.left = `${Math.max(10, left)}px`;
  tip.style.top = `${Math.max(10, top)}px`;
}

export function hideTooltip() {
  const tip = document.getElementById("chartTooltip");
  if (tip) tip.hidden = true;
}
