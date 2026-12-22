// @ts-check
/** Zero-dependency High-DPI SVG/Canvas charting utilities for PitchIQ 25/26. */

import { hideTooltip, showTooltip } from "../format.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  return node;
}

/**
 * Horizontal bar chart with interactive tooltips.
 * @param {HTMLElement} container
 * @param {Array<{ label: string, value: number, color?: string, sub?: string }>} items
 * @param {{ suffix?: string }} [opts]
 */
export function renderHorizontalBars(container, items, opts = {}) {
  container.innerHTML = "";
  const maxVal = Math.max(1, ...items.map((d) => Math.abs(d.value)));
  const wrap = document.createElement("div");
  wrap.style.display = "flex";
  wrap.style.flexDirection = "column";
  wrap.style.gap = "10px";

  for (const item of items) {
    const row = document.createElement("div");
    row.style.cursor = "default";
    const head = document.createElement("div");
    head.style.cssText = "display:flex;justify-content:space-between;gap:8px;font-size:12px;margin-bottom:4px;";
    const lbl = document.createElement("span");
    lbl.textContent = item.label;
    lbl.style.color = "var(--text-primary)";
    const val = document.createElement("span");
    val.className = "mono";
    val.style.fontWeight = "600";
    val.textContent = `${item.value}${opts.suffix || ""}`;
    head.append(lbl, val);

    const track = document.createElement("div");
    track.style.cssText = "height:8px;border-radius:999px;background:rgba(148,163,184,.18);overflow:hidden;";
    const fill = document.createElement("div");
    fill.style.height = "100%";
    fill.style.borderRadius = "999px";
    fill.style.width = `${(Math.abs(item.value) / maxVal) * 100}%`;
    fill.style.background = item.color || "var(--epl)";
    track.appendChild(fill);

    row.append(head, track);
    row.addEventListener("mousemove", (e) => {
      showTooltip(e, item.label, [`Nilai: ${item.value}${opts.suffix || ""}`, ...(item.sub ? [item.sub] : [])]);
    });
    row.addEventListener("mouseleave", hideTooltip);
    wrap.appendChild(row);
  }
  container.appendChild(wrap);
}

/**
 * Grouped dual bar chart (e.g. Scored vs Conceded per time band or phase).
 * @param {HTMLElement} container
 * @param {Array<{ label: string, a: number, b: number }>} rows
 * @param {{ aLabel: string, bLabel: string, aColor?: string, bColor?: string }} opts
 */
export function renderGroupedBarChart(container, rows, opts) {
  container.innerHTML = "";
  const w = 520;
  const h = 230;
  const pad = { t: 24, r: 16, b: 42, l: 34 };
  const iw = w - pad.l - pad.r;
  const ih = h - pad.t - pad.b;
  const maxVal = Math.max(1, ...rows.flatMap((r) => [r.a, r.b])) * 1.15;

  const svg = svgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: "230", role: "img" });
  const aColor = opts.aColor || "#10B981";
  const bColor = opts.bColor || "#F43F5E";

  // Grid lines
  for (let i = 0; i <= 4; i++) {
    const gy = pad.t + (ih * i) / 4;
    svg.appendChild(svgEl("line", { x1: pad.l, y1: gy, x2: w - pad.r, y2: gy, stroke: "var(--border-subtle)", "stroke-dasharray": "3 3" }));
    const labelVal = Math.round(maxVal * (1 - i / 4));
    const tx = svgEl("text", { x: pad.l - 6, y: gy + 4, "text-anchor": "end", fill: "var(--text-muted)", "font-size": 10, "font-family": "JetBrains Mono, monospace" });
    tx.textContent = String(labelVal);
    svg.appendChild(tx);
  }

  const slot = iw / Math.max(1, rows.length);
  const bw = Math.min(20, slot * 0.34);

  rows.forEach((r, idx) => {
    const cx = pad.l + idx * slot + slot / 2;
    const ah = (r.a / maxVal) * ih;
    const bh = (r.b / maxVal) * ih;

    const ra = svgEl("rect", { x: cx - bw - 2, y: pad.t + ih - ah, width: bw, height: Math.max(2, ah), rx: 4, fill: aColor });
    const rb = svgEl("rect", { x: cx + 2, y: pad.t + ih - bh, width: bw, height: Math.max(2, bh), rx: 4, fill: bColor });

    const onMove = (e) => showTooltip(e, r.label, [`${opts.aLabel}: ${r.a}`, `${opts.bLabel}: ${r.b}`]);
    ra.addEventListener("mousemove", onMove);
    rb.addEventListener("mousemove", onMove);
    ra.addEventListener("mouseleave", hideTooltip);
    rb.addEventListener("mouseleave", hideTooltip);
    svg.append(ra, rb);

    const lbl = svgEl("text", { x: cx, y: h - 18, "text-anchor": "middle", fill: "var(--text-secondary)", "font-size": 10 });
    lbl.textContent = r.label.length > 10 ? `${r.label.slice(0, 9)}…` : r.label;
    svg.appendChild(lbl);
  });

  // Legend
  const leg = document.createElement("div");
  leg.style.cssText = "display:flex;gap:14px;font-size:11.5px;color:var(--text-secondary);margin-top:6px;justify-content:center;";
  leg.innerHTML = "";
  for (const [text, color] of [[opts.aLabel, aColor], [opts.bLabel, bColor]]) {
    const item = document.createElement("span");
    item.style.cssText = "display:inline-flex;align-items:center;gap:6px;";
    const dot = document.createElement("i");
    dot.style.cssText = `width:10px;height:10px;border-radius:3px;background:${color};display:inline-block;`;
    item.append(dot, document.createTextNode(text));
    leg.appendChild(item);
  }
  container.append(svg, leg);
}

/**
 * Dual-series line chart (e.g. Monthly xG For vs xG Against & Rest Days).
 * @param {HTMLElement} container
 * @param {Array<Record<string, any>>} data
 * @param {string} xKey
 * @param {Array<{ key: string, label: string, color: string }>} series
 */
export function renderLineChart(container, data, xKey, series) {
  container.innerHTML = "";
  const w = 580;
  const h = 240;
  const pad = { t: 20, r: 20, b: 36, l: 38 };
  const iw = w - pad.l - pad.r;
  const ih = h - pad.t - pad.b;

  const allVals = data.flatMap((d) => series.map((s) => Number(d[s.key] || 0)));
  const maxVal = Math.max(1, ...allVals) * 1.15;
  const minVal = 0;

  const xPos = (i) => pad.l + (i / Math.max(1, data.length - 1)) * iw;
  const yPos = (v) => pad.t + ih - ((v - minVal) / (maxVal - minVal || 1)) * ih;

  const svg = svgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: "240" });
  const gradId = `lineArea-${Math.random().toString(36).slice(2, 8)}`;
  if (series.length) {
    const defs = svgEl("defs");
    const lg = svgEl("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" });
    lg.append(
      svgEl("stop", { offset: "0%", "stop-color": series[0].color, "stop-opacity": "0.22" }),
      svgEl("stop", { offset: "100%", "stop-color": series[0].color, "stop-opacity": "0.0" })
    );
    defs.appendChild(lg);
    svg.appendChild(defs);
  }
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (ih * i) / 4;
    svg.appendChild(svgEl("line", { x1: pad.l, y1: y, x2: w - pad.r, y2: y, stroke: "var(--border-subtle)", "stroke-dasharray": "3 3" }));
    const t = svgEl("text", { x: pad.l - 6, y: y + 4, "text-anchor": "end", fill: "var(--text-muted)", "font-size": 10, "font-family": "JetBrains Mono, monospace" });
    t.textContent = (maxVal * (1 - i / 4)).toFixed(1);
    svg.appendChild(t);
  }

  data.forEach((d, i) => {
    const lbl = svgEl("text", { x: xPos(i), y: h - 12, "text-anchor": "middle", fill: "var(--text-secondary)", "font-size": 10.5 });
    lbl.textContent = String(d[xKey]);
    svg.appendChild(lbl);
  });

  series.forEach((s, sIdx) => {
    const ptsArr = data.map((d, i) => `${xPos(i)},${yPos(Number(d[s.key] || 0))}`);
    if (sIdx === 0 && data.length >= 2) {
      const areaPts = `${xPos(0)},${pad.t + ih} ${ptsArr.join(" ")} ${xPos(data.length - 1)},${pad.t + ih}`;
      svg.appendChild(svgEl("polygon", { points: areaPts, fill: `url(#${gradId})` }));
    }
    svg.appendChild(svgEl("polyline", { points: ptsArr.join(" "), fill: "none", stroke: s.color, "stroke-width": 2.6, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    data.forEach((d, i) => {
      const cx = xPos(i);
      const cy = yPos(Number(d[s.key] || 0));
      const c = svgEl("circle", { cx, cy, r: 4.2, fill: s.color, stroke: "var(--bg-card)", "stroke-width": 1.8 });
      const hit = svgEl("circle", { cx, cy, r: 10, fill: "transparent", style: "cursor:pointer" });
      const onMove = (e) => showTooltip(e, String(d[xKey]), series.map((ss) => `${ss.label}: ${d[ss.key]}`));
      hit.addEventListener("mousemove", onMove);
      hit.addEventListener("mouseleave", hideTooltip);
      svg.append(c, hit);
    });
  });

  const leg = document.createElement("div");
  leg.style.cssText = "display:flex;gap:14px;font-size:11.5px;color:var(--text-secondary);margin-top:6px;justify-content:center;flex-wrap:wrap;";
  for (const s of series) {
    const item = document.createElement("span");
    item.style.cssText = "display:inline-flex;align-items:center;gap:6px;";
    const dot = document.createElement("i");
    dot.style.cssText = `width:12px;height:3px;border-radius:2px;background:${s.color};display:inline-block;`;
    item.append(dot, document.createTextNode(s.label));
    leg.appendChild(item);
  }
  container.append(svg, leg);
}

/**
 * Scatter Quadrant Plot (e.g. xPts Delta vs Finishing Delta — Wasted Potential).
 * @param {HTMLElement} container
 * @param {Array<{ label: string, x: number, y: number, highlight?: boolean }>} pts
 * @param {{ xLabel: string, yLabel: string }} opts
 */
export function renderScatterQuadrant(container, pts, opts) {
  container.innerHTML = "";
  const w = 520;
  const h = 290;
  const pad = { t: 22, r: 24, b: 42, l: 48 };
  const iw = w - pad.l - pad.r;
  const ih = h - pad.t - pad.b;

  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const xAbs = Math.max(5, ...xs.map((v) => Math.abs(v))) * 1.15;
  const yAbs = Math.max(3, ...ys.map((v) => Math.abs(v))) * 1.15;

  const sx = (v) => pad.l + ((v + xAbs) / (2 * xAbs)) * iw;
  const sy = (v) => pad.t + ih - ((v + yAbs) / (2 * yAbs)) * ih;

  const svg = svgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: "290" });
  // Quadrant backgrounds
  svg.appendChild(svgEl("rect", { x: sx(0), y: pad.t, width: w - pad.r - sx(0), height: sy(0) - pad.t, fill: "rgba(16,185,129,0.08)" }));
  svg.appendChild(svgEl("rect", { x: pad.l, y: sy(0), width: sx(0) - pad.l, height: pad.t + ih - sy(0), fill: "rgba(244,63,94,0.08)" }));

  // Axes & tick labels
  svg.appendChild(svgEl("line", { x1: pad.l, y1: sy(0), x2: w - pad.r, y2: sy(0), stroke: "var(--border)", "stroke-dasharray": "4 4" }));
  svg.appendChild(svgEl("line", { x1: sx(0), y1: pad.t, x2: sx(0), y2: h - pad.b, stroke: "var(--border)", "stroke-dasharray": "4 4" }));

  for (const xv of [-Math.round(xAbs * 0.75), 0, Math.round(xAbs * 0.75)]) {
    const tx = svgEl("text", { x: sx(xv), y: h - pad.b + 14, "text-anchor": "middle", fill: "var(--text-muted)", "font-size": 9.5, "font-family": "JetBrains Mono, monospace" });
    tx.textContent = xv > 0 ? `+${xv}` : String(xv);
    svg.appendChild(tx);
  }
  for (const yv of [-Math.round(yAbs * 0.75), 0, Math.round(yAbs * 0.75)]) {
    const ty = svgEl("text", { x: pad.l - 6, y: sy(yv) + 3, "text-anchor": "end", fill: "var(--text-muted)", "font-size": 9.5, "font-family": "JetBrains Mono, monospace" });
    ty.textContent = yv > 0 ? `+${yv}` : String(yv);
    svg.appendChild(ty);
  }

  const xLbl = svgEl("text", { x: w / 2, y: h - 6, "text-anchor": "middle", fill: "var(--text-secondary)", "font-size": 10.5 });
  xLbl.textContent = opts.xLabel;
  const yLbl = svgEl("text", { x: 13, y: h / 2, "text-anchor": "middle", fill: "var(--text-secondary)", "font-size": 10.5, transform: `rotate(-90 13 ${h / 2})` });
  yLbl.textContent = opts.yLabel;
  svg.append(xLbl, yLbl);

  const q1 = svgEl("text", { x: w - pad.r - 6, y: pad.t + 14, "text-anchor": "end", fill: "var(--elite)", "font-size": 9.5, "font-weight": "600" });
  q1.textContent = "Klinis & Overperform";
  const q3 = svgEl("text", { x: pad.l + 6, y: h - pad.b - 6, fill: "var(--waste)", "font-size": 9.5, "font-weight": "600" });
  q3.textContent = "Potensi Terbuang";
  svg.append(q1, q3);

  /** @type {Array<{ lx: number, ly: number }>} */
  const placedLabels = [];
  for (const p of pts) {
    const cx = sx(p.x);
    const cy = sy(p.y);
    const color = p.highlight ? "#EF0107" : p.x >= 0 ? "#10B981" : "#F43F5E";
    const c = svgEl("circle", { cx, cy, r: p.highlight ? 8 : 6, fill: color, stroke: "var(--bg-card)", "stroke-width": p.highlight ? 2.4 : 1.5, opacity: 0.94, style: "cursor:pointer" });
    const rightSide = cx > w - pad.r - 80;
    let ly = cy + 3;
    const lx = rightSide ? cx - 10 : cx + 10;
    // Simple label collision nudge
    for (const prev of placedLabels) {
      if (Math.abs(prev.lx - lx) < 62 && Math.abs(prev.ly - ly) < 12) {
        ly += ly <= cy ? -11 : 11;
      }
    }
    placedLabels.push({ lx, ly });
    const lbl = svgEl("text", {
      x: lx,
      y: ly,
      "text-anchor": rightSide ? "end" : "start",
      fill: p.highlight ? "var(--text-primary)" : "var(--text-secondary)",
      "font-size": 9.5,
      "font-weight": p.highlight ? "700" : "500",
    });
    lbl.textContent = p.label.replace("Manchester ", "Man ").replace("United", "Utd");
    c.addEventListener("mousemove", (e) => {
      showTooltip(e, p.label, [`${opts.xLabel}: ${p.x > 0 ? "+" : ""}${p.x}`, `${opts.yLabel}: ${p.y > 0 ? "+" : ""}${p.y}`]);
    });
    c.addEventListener("mouseleave", hideTooltip);
    svg.append(c, lbl);
  }
  container.appendChild(svg);
}

/**
 * Half-pitch Shot Map (Attacking Goal on Right).
 * @param {HTMLElement} container
 * @param {Array<{ x: number, y: number, xg: number, outcome: string, player: string, match: string, minute: string }>} shots
 */
export function renderShotMap(container, shots) {
  container.innerHTML = "";
  const w = 440;
  const h = 300;
  const svg = svgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: "300" });
  svg.style.borderRadius = "10px";
  svg.style.background = "linear-gradient(180deg, #0f3d2e, #124837)";
  svg.style.border = "1px solid var(--border)";

  // Map attacking half x:[65..105] -> [20..420], y:[0..68] -> [20..280]
  const sx = (x) => 20 + ((x - 65) / 40) * (w - 40);
  const sy = (y) => 20 + (y / 68) * (h - 40);

  // Subtle mowed grass stripes inside half-pitch
  for (let i = 0; i < 6; i++) {
    if (i % 2 === 0) {
      const sw = (w - 40) / 6;
      svg.appendChild(svgEl("rect", { x: 20 + i * sw, y: 20, width: sw, height: h - 40, fill: "rgba(255,255,255,0.035)" }));
    }
  }
  // Pitch markings
  svg.appendChild(svgEl("rect", { x: 20, y: 20, width: w - 40, height: h - 40, fill: "none", stroke: "rgba(241,245,249,0.55)", "stroke-width": 1.5 }));
  // Penalty box (88.5 -> 105, y: 13.84 -> 54.16)
  svg.appendChild(svgEl("rect", { x: sx(88.5), y: sy(13.84), width: sx(105) - sx(88.5), height: sy(54.16) - sy(13.84), fill: "none", stroke: "rgba(241,245,249,0.6)", "stroke-width": 1.5 }));
  // 6-yard box
  svg.appendChild(svgEl("rect", { x: sx(99.5), y: sy(24.84), width: sx(105) - sx(99.5), height: sy(43.16) - sy(24.84), fill: "none", stroke: "rgba(241,245,249,0.6)", "stroke-width": 1.5 }));
  // Penalty spot + D-arc
  svg.appendChild(svgEl("circle", { cx: sx(94), cy: sy(34), r: 2.4, fill: "rgba(241,245,249,0.85)" }));
  const arcR = (9.15 / 40) * (w - 40);
  const dTopY = sy(34) - Math.sin(Math.acos(5.5 / 9.15)) * ((9.15 / 68) * (h - 40));
  const dBotY = sy(34) + Math.sin(Math.acos(5.5 / 9.15)) * ((9.15 / 68) * (h - 40));
  svg.appendChild(svgEl("path", {
    d: `M ${sx(88.5)} ${dTopY} A ${arcR} ${(9.15 / 68) * (h - 40)} 0 0 0 ${sx(88.5)} ${dBotY}`,
    fill: "none",
    stroke: "rgba(241,245,249,0.55)",
    "stroke-width": 1.4,
  }));
  // Goal mouth
  svg.appendChild(svgEl("line", { x1: sx(105), y1: sy(30.34), x2: sx(105), y2: sy(37.66), stroke: "#fff", "stroke-width": 4 }));

  const colorMap = { GOAL: "#10B981", MISS: "#F43F5E", SAVED: "#38BDF8", BLOCKED: "#F59E0B" };
  for (const s of shots) {
    const px = sx(Math.max(66, Math.min(104.5, s.x)));
    const py = sy(Math.max(2, Math.min(66, s.y)));
    const r = Math.max(5, Math.min(16, 4 + s.xg * 22));
    const c = svgEl("circle", {
      cx: px,
      cy: py,
      r,
      fill: colorMap[s.outcome] || "#94A3B8",
      "fill-opacity": s.outcome === "GOAL" ? 0.92 : 0.72,
      stroke: "#fff",
      "stroke-width": s.outcome === "GOAL" ? 2 : 1.1,
    });
    c.addEventListener("mousemove", (e) => {
      showTooltip(e, `${s.player} (${s.minute})`, [s.match, `Hasil: ${s.outcome}`, `xG: ${s.xg.toFixed(2)}`]);
    });
    c.addEventListener("mouseleave", hideTooltip);
    svg.appendChild(c);
  }

  const leg = document.createElement("div");
  leg.style.cssText = "display:flex;gap:12px;justify-content:center;font-size:11.5px;margin-top:8px;color:var(--text-secondary);flex-wrap:wrap;";
  for (const [k, col] of [["GOAL", "#10B981"], ["SAVED", "#38BDF8"], ["MISS", "#F43F5E"], ["BLOCKED", "#F59E0B"]]) {
    const item = document.createElement("span");
    item.style.cssText = "display:inline-flex;align-items:center;gap:5px;";
    const dot = document.createElement("i");
    dot.style.cssText = `width:9px;height:9px;border-radius:50%;background:${col};display:inline-block;`;
    item.append(dot, document.createTextNode(k));
    leg.appendChild(item);
  }
  container.append(svg, leg);
}

/**
 * Multi-player Radar Chart (Percentile 0..100).
 * @param {HTMLElement} container
 * @param {string[]} axes
 * @param {Array<{ name: string, color: string, values: number[] }>} series
 */
export function renderRadarChart(container, axes, series) {
  container.innerHTML = "";
  const size = 320;
  const cx = size / 2;
  const cy = size / 2;
  const maxR = 110;
  const svg = svgEl("svg", { viewBox: `0 0 ${size} ${size}`, width: "100%", height: "320" });

  // Rings + subtle percentile tick numbers
  for (const ring of [25, 50, 75, 100]) {
    const r = (ring / 100) * maxR;
    const pts = axes.map((_, i) => {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
      return `${cx + Math.cos(ang) * r},${cy + Math.sin(ang) * r}`;
    }).join(" ");
    svg.appendChild(svgEl("polygon", { points: pts, fill: "none", stroke: "var(--border)" }));
    if (ring === 50 || ring === 100) {
      const rt = svgEl("text", { x: cx + 4, y: cy - r + 10, fill: "var(--text-muted)", "font-size": 8.5, "font-family": "JetBrains Mono, monospace" });
      rt.textContent = String(ring);
      svg.appendChild(rt);
    }
  }

  axes.forEach((ax, i) => {
    const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
    svg.appendChild(svgEl("line", { x1: cx, y1: cy, x2: cx + Math.cos(ang) * maxR, y2: cy + Math.sin(ang) * maxR, stroke: "var(--border-subtle)" }));
    const lx = cx + Math.cos(ang) * (maxR + 22);
    const ly = cy + Math.sin(ang) * (maxR + 22) + 4;
    const txt = svgEl("text", { x: lx, y: ly, "text-anchor": "middle", fill: "var(--text-secondary)", "font-size": 10.5, "font-weight": "600" });
    txt.textContent = ax;
    svg.appendChild(txt);
  });

  for (const s of series) {
    const coords = s.values.map((v, i) => {
      const clampedV = Math.max(5, Math.min(100, v));
      const r = (clampedV / 100) * maxR;
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
      return { x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, val: v, axis: axes[i] };
    });
    const pts = coords.map((pt) => `${pt.x},${pt.y}`).join(" ");
    svg.appendChild(svgEl("polygon", { points: pts, fill: s.color, "fill-opacity": 0.2, stroke: s.color, "stroke-width": 2.2 }));
    for (const pt of coords) {
      const dot = svgEl("circle", { cx: pt.x, cy: pt.y, r: 3.6, fill: s.color, stroke: "var(--bg-card)", "stroke-width": 1.4, style: "cursor:pointer" });
      dot.addEventListener("mousemove", (e) => {
        showTooltip(e, `${s.name} — ${pt.axis}`, [`Persentil: ${Math.round(pt.val)}p / 100`]);
      });
      dot.addEventListener("mouseleave", hideTooltip);
      svg.appendChild(dot);
    }
  }

  container.appendChild(svg);
}

/**
 * Tiny inline SVG sparkline for last 5 ratings.
 * @param {number[]} values
 */
export function renderSparklineSvg(values) {
  if (!values || !values.length) return document.createTextNode("—");
  const w = 62;
  const h = 20;
  const min = Math.min(...values, 6.0);
  const max = Math.max(...values, 9.0);
  const pts = values
    .map((v, i) => {
      const x = 2 + (i / Math.max(1, values.length - 1)) * (w - 4);
      const y = h - 3 - ((v - min) / (max - min || 1)) * (h - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const svg = svgEl("svg", { width: w, height: h, viewBox: `0 0 ${w} ${h}` });
  const trendUp = values[values.length - 1] >= values[0];
  svg.appendChild(svgEl("polyline", { points: pts, fill: "none", stroke: trendUp ? "#10B981" : "#F43F5E", "stroke-width": 1.8, "stroke-linejoin": "round" }));
  return svg;
}
