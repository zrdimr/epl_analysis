// @ts-check
/** Custom Windowed Virtualized Player KPI Table (Position-Specific GK/DF/MF/FW) + Player 360 Modal. */

import { getPlayersDataset } from "../api.js";
import { renderRadarChart, renderSparklineSvg } from "../components/charts.js";
import {
  clearEl,
  compBadge,
  downloadCsv,
  el,
  fmtKpi,
  fmtNum,
  pctColor,
  qualityBadge,
} from "../format.js";
import { appStore, toggleComparePlayer } from "../store.js";

const ROW_HEIGHT = 48;
const OVERSCAN = 6;

/** Open Player 360° Profile Drawer Modal. */
export function openPlayerModal(player, allRows, kpiDefs) {
  const overlay = document.getElementById("modalOverlay");
  const panel = document.getElementById("modalPanel");
  if (!overlay || !panel) return;

  const splits = allRows.filter((r) => r.canonical_player_id === player.canonical_player_id);
  const defs = kpiDefs[player.primary_position] || [];
  const radarBox = el("div", { style: { maxWidth: "320px", margin: "0 auto" } });

  clearEl(panel);
  panel.appendChild(
    el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", marginBottom: "14px" } }, [
      el("div", {}, [
        el("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "6px" } }, [
          el("span", { class: player.is_arsenal ? "badge badge-arsenal" : "badge" }, [player.team_name]),
          el("span", { class: "badge badge-epl" }, [`${player.primary_position} · ${player.sub_position}`]),
          player.is_new_signing_2526 ? el("span", { class: "badge badge-elite" }, [appStore.getState().season === "2026-27" ? "Rekrutan 26/27" : "Rekrutan 25/26"]) : null,
          qualityBadge(player.data_quality),
        ]),
        el("h2", { style: { fontSize: "22px" } }, [player.display_name]),
        el("div", { class: "muted mono", style: { fontSize: "12px" } }, [
          `Usia ${player.age} · ${player.country} · #${player.shirt_number ?? "—"} · ${player.appearances} Main (${player.starts} Start) · ${player.minutes}'`,
        ]),
      ]),
      el("button", { class: "icon-btn", type: "button", onclick: () => { overlay.hidden = true; } }, ["✕"]),
    ])
  );

  // Percentile Radar
  const axes = defs.map((d) => d.label);
  const values = defs.map((d) => player.percentiles?.[d.key] ?? 50);
  renderRadarChart(radarBox, axes, [
    { name: player.display_name, color: player.is_arsenal ? "#EF0107" : "#38BDF8", values },
  ]);

  panel.appendChild(
    el("div", { class: "grid-2", style: { alignItems: "center", marginBottom: "16px" } }, [
      el("div", {}, [
        el("div", { style: { fontWeight: "700", fontSize: "13px", marginBottom: "6px" } }, ["Persentil KPI Posisi (0–100)"]),
        radarBox,
      ]),
      el("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
        defs.map((d) => {
          const pct = player.percentiles?.[d.key] ?? 0;
          return el("div", {}, [
            el("div", { style: { display: "flex", justifyContent: "space-between", fontSize: "12px" } }, [
              el("span", { title: d.tip }, [d.label]),
              el("span", { class: "mono" }, [`${fmtKpi(player.kpis[d.key], player.minutes, d, "total")} (${pct}p)`]),
            ]),
            el("div", { style: { height: "5px", background: "rgba(148,163,184,0.2)", borderRadius: "4px", marginTop: "3px", overflow: "hidden" } }, [
              el("div", { style: { height: "100%", width: `${pct}%`, background: pctColor(pct) } }),
            ]),
          ]);
        })
      ),
    ])
  );

  // Multi-comp splits
  panel.appendChild(el("div", { style: { fontWeight: "700", fontSize: "13px", marginBottom: "8px" } }, ["Breakdown Lintas Kompetisi"]));
  panel.appendChild(
    el("div", { class: "table-wrap" }, [
      el("table", { class: "data-table" }, [
        el("thead", {}, [
          el("tr", {}, [
            el("th", {}, ["Kompetisi"]),
            el("th", {}, ["Main"]),
            el("th", {}, ["Start"]),
            el("th", {}, ["Menit"]),
            el("th", {}, ["Rating"]),
            el("th", {}, ["Tren 5 Laga"]),
          ]),
        ]),
        el("tbody", {},
          splits.map((s) =>
            el("tr", {}, [
              el("td", {}, [compBadge(s.competition_id)]),
              el("td", { class: "mono" }, [s.appearances]),
              el("td", { class: "mono" }, [s.starts]),
              el("td", { class: "mono" }, [`${s.minutes}'`]),
              el("td", { class: "mono", style: { fontWeight: "700" } }, [fmtNum(s.rating_index, 1)]),
              el("td", {}, [renderSparklineSvg(s.form_last5)]),
            ])
          )
        ),
      ]),
    ])
  );

  overlay.hidden = false;
}

/**
 * Render Players & Position KPI Virtualized Table.
 * @param {HTMLElement} container
 * @param {URLSearchParams} params
 */
export async function renderPlayersView(container, params) {
  const dataset = await getPlayersDataset();
  const allRows = dataset.players || [];
  const kpiDefs = dataset.kpi_definitions || {};
  clearEl(container);

  const uniqueTeams = Array.from(new Map(allRows.map((p) => [p.team_id, p.team_name])).entries())
    .sort((a, b) => a[1].localeCompare(b[1]));

  const state = {
    position: (params.get("pos") || "FW").toUpperCase(),
    competition: params.get("comp") || "all",
    team: params.get("team") || "all",
    minMinutes: Number(params.get("min") || 0),
    search: params.get("q") || "",
    mode: /** @type {"total" | "per90"} */ ("total"),
    sortBy: "rating_index",
    sortDir: /** @type {"asc" | "desc"} */ ("desc"),
    arsenalFirst: false,
  };
  if (!["GK", "DF", "MF", "FW"].includes(state.position)) state.position = "FW";

  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("h1", { class: "page-title" }, ["Tabel Analisis Pemain & KPI Spesifik Posisi"]),
        el("p", { class: "page-subtitle" }, [
          "Mendukung virtualized windowing 60fps, toggle Total vs Per-90, filter menit minimum, pin skuad Arsenal, perbandingan maks. 4 pemain, & export CSV.",
        ]),
      ]),
      el("button", { class: "btn btn-sm", type: "button", id: "btnExportCsv" }, ["↓ Export CSV"]),
    ])
  );

  container.appendChild(
    el("div", { class: "notice-bar" }, [
      qualityBadge("ESTIMATED"),
      el("span", {}, [dataset.provenance_note]),
    ])
  );

  // Position Tabs
  const posTabs = ["FW", "MF", "DF", "GK"].map((pos) => {
    const labels = { FW: "FW (Penyerang)", MF: "MF (Gelandang)", DF: "DF (Bek)", GK: "GK (Kiper)" };
    return el("button", {
      type: "button",
      class: `tab-btn${state.position === pos ? " active" : ""}`,
      dataset: { pos },
      onclick: () => {
        state.position = pos;
        state.sortBy = "rating_index";
        state.sortDir = "desc";
        posTabs.forEach((b) => b.classList.toggle("active", b.dataset.pos === pos));
        refreshData();
      },
    }, [labels[pos]]);
  });

  const searchInput = /** @type {HTMLInputElement} */ (el("input", {
    class: "input",
    type: "search",
    placeholder: "Cari pemain / negara…",
    value: state.search,
    style: { minWidth: "180px" },
  }));

  const compSelect = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Filter kompetisi" }, [
    el("option", { value: "all", selected: state.competition === "all" }, ["Semua Kompetisi"]),
    el("option", { value: "epl", selected: state.competition === "epl" }, ["Premier League (EPL)"]),
    el("option", { value: "ucl", selected: state.competition === "ucl" }, ["Champions League (UCL)"]),
  ]));

  const teamSelect = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Filter klub" }, [
    el("option", { value: "all" }, ["Semua Klub"]),
    ...uniqueTeams.map(([id, name]) => el("option", { value: id, selected: state.team === id }, [name])),
  ]));

  const minLabel = el("span", { class: "mono", style: { minWidth: "46px" } }, [`${state.minMinutes}'`]);
  const minSlider = /** @type {HTMLInputElement} */ (el("input", {
    type: "range",
    min: 0,
    max: 3000,
    step: 90,
    value: state.minMinutes,
    "aria-label": "Minimum menit bermain",
  }));

  const btnTotal = el("button", { type: "button", class: "tab-btn active" }, ["Total"]);
  const btnPer90 = el("button", { type: "button", class: "tab-btn" }, ["Per 90"]);
  const btnPinArs = el("button", { type: "button", class: "btn btn-sm" }, ["⛨ Pin Arsenal"]);
  const countBadge = el("span", { class: "mono badge" }, ["0 pemain"]);

  container.appendChild(
    el("div", { class: "filter-bar" }, [
      el("div", { class: "tabs" }, posTabs),
      searchInput,
      compSelect,
      teamSelect,
      el("div", { class: "filter-field" }, ["Min:", minSlider, minLabel]),
      el("div", { class: "tabs" }, [btnTotal, btnPer90]),
      btnPinArs,
      countBadge,
    ])
  );

  // Virtualized Table Container
  const headerRow = el("div", { class: "vtable-header" });
  const spacer = el("div", { class: "vtable-spacer" });
  const viewport = el("div", { class: "vtable-viewport" }, [spacer]);
  container.appendChild(
    el("div", { class: "vtable-shell" }, [
      el("div", { class: "vtable-scroll-x" }, [headerRow, viewport]),
    ])
  );

  /** @type {any[]} */
  let filteredRows = [];

  const getColumns = () => {
    const defs = kpiDefs[state.position] || [];
    const baseCols = [
      { key: "cmp", label: "Cmp", width: "44px", sortable: false },
      { key: "display_name", label: "Pemain", width: "196px", sortable: true },
      { key: "team_name", label: "Klub / Komp", width: "176px", sortable: true },
      { key: "appearances", label: "Main", width: "58px", right: true, sortable: true },
      { key: "minutes", label: "Menit", width: "70px", right: true, sortable: true },
      { key: "rating_index", label: "Rtg", width: "62px", right: true, sortable: true },
      { key: "form", label: "Form 5", width: "74px", sortable: false },
    ];
    const dynCols = defs.map((d) => ({
      key: d.key,
      label: state.mode === "per90" && d.per90 ? `${d.label}/90` : d.label,
      width: "84px",
      right: true,
      sortable: true,
      tip: d.tip,
      def: d,
    }));
    return [...baseCols, ...dynCols];
  };

  const renderHeader = () => {
    const cols = getColumns();
    headerRow.style.gridTemplateColumns = cols.map((c) => c.width).join(" ");
    clearEl(headerRow);
    for (const c of cols) {
      const sorted = state.sortBy === c.key;
      const arrow = sorted ? (state.sortDir === "desc" ? " ↓" : " ↑") : "";
      const th = el("div", {
        class: `vtable-th${c.right ? " right" : ""}${sorted ? " sorted" : ""}`,
        title: c.tip || c.label,
        onclick: c.sortable
          ? () => {
              if (state.sortBy === c.key) state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
              else {
                state.sortBy = c.key;
                state.sortDir = c.def?.lowerBetter ? "asc" : "desc";
              }
              refreshData();
            }
          : null,
      }, [`${c.label}${arrow}`]);
      headerRow.appendChild(th);
    }
  };

  const renderVisibleWindow = () => {
    const cols = getColumns();
    const gridTemplate = cols.map((c) => c.width).join(" ");
    const totalHeight = filteredRows.length * ROW_HEIGHT;
    spacer.style.height = `${totalHeight}px`;

    const scrollTop = viewport.scrollTop;
    const viewH = viewport.clientHeight || 540;
    const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const endIdx = Math.min(filteredRows.length, Math.ceil((scrollTop + viewH) / ROW_HEIGHT) + OVERSCAN);
    const compareIds = appStore.getState().compareIds;

    clearEl(spacer);
    if (filteredRows.length === 0) {
      spacer.appendChild(el("div", { class: "empty-state" }, ["Tidak ada pemain sesuai filter saat ini."]));
      return;
    }

    for (let i = startIdx; i < endIdx; i++) {
      const p = filteredRows[i];
      const isCmp = compareIds.includes(p.canonical_player_id);
      const row = el("div", {
        class: `vtable-row${p.is_arsenal ? " is-arsenal" : ""}`,
        style: { top: `${i * ROW_HEIGHT}px`, gridTemplateColumns: gridTemplate },
      });

      // Checkbox Compare
      const cb = /** @type {HTMLInputElement} */ (el("input", {
        type: "checkbox",
        checked: isCmp,
        "aria-label": `Bandingkan ${p.display_name}`,
        onchange: () => {
          toggleComparePlayer(p.canonical_player_id);
          renderVisibleWindow();
        },
      }));
      row.appendChild(el("div", { class: "vtable-td" }, [cb]));

      // Name + badge
      row.appendChild(el("div", { class: "vtable-td" }, [
        el("button", {
          type: "button",
          class: "player-name-btn",
          onclick: () => openPlayerModal(p, allRows, kpiDefs),
        }, [p.display_name]),
      ]));

      // Team + Comp mini pill (distinguishes All Comps vs EPL vs UCL rows cleanly)
      row.appendChild(el("div", { class: "vtable-td muted" }, [
        el("span", { style: { overflow: "hidden", textOverflow: "ellipsis", flex: "1", minWidth: "0" } }, [
          p.team_name.replace("Manchester ", "Man ").replace(" & Hove Albion", "").replace("United", "Utd"),
        ]),
        compBadge(p.competition_id),
      ]));

      row.appendChild(el("div", { class: "vtable-td right mono" }, [`${p.appearances}`]));
      row.appendChild(el("div", { class: "vtable-td right mono muted" }, [`${p.minutes}'`]));
      row.appendChild(el("div", { class: "vtable-td right mono", style: { fontWeight: "700", color: p.rating_index >= 8 ? "var(--elite)" : "var(--text-primary)" } }, [fmtNum(p.rating_index, 1)]));
      row.appendChild(el("div", { class: "vtable-td" }, [renderSparklineSvg(p.form_last5)]));

      // Position KPI columns with percentile micro-bar
      for (const c of cols.slice(7)) {
        const raw = p.kpis?.[c.key];
        const pct = p.percentiles?.[c.key] ?? 0;
        const formatted = fmtKpi(raw, p.minutes, c.def, state.mode);
        row.appendChild(
          el("div", { class: "vtable-td right mono" }, [
            el("div", { class: "pct-cell" }, [
              el("span", {}, [formatted]),
              el("div", { class: "pct-bar" }, [
                el("div", { class: "pct-fill", style: { width: `${pct}%`, background: pctColor(pct) } }),
              ]),
            ]),
          ])
        );
      }
      spacer.appendChild(row);
    }
  };

  const refreshData = () => {
    const q = state.search.trim().toLowerCase();
    filteredRows = allRows.filter((p) => {
      if (p.primary_position !== state.position) return false;
      if (state.competition !== "all" && p.competition_id !== state.competition) return false;
      if (state.team !== "all" && p.team_id !== state.team) return false;
      if (p.minutes < state.minMinutes) return false;
      if (q && !`${p.display_name} ${p.team_name} ${p.country} ${p.sub_position}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const getVal = (row) => {
      if (state.sortBy in row) return row[state.sortBy];
      const raw = row.kpis?.[state.sortBy];
      const def = (kpiDefs[state.position] || []).find((d) => d.key === state.sortBy);
      if (state.mode === "per90" && def && def.per90 && raw != null) {
        return row.minutes > 0 ? (Number(raw) / row.minutes) * 90 : 0;
      }
      return raw ?? -9999;
    };

    const mult = state.sortDir === "desc" ? -1 : 1;
    filteredRows.sort((a, b) => {
      if (state.arsenalFirst && a.is_arsenal !== b.is_arsenal) return a.is_arsenal ? -1 : 1;
      const va = getVal(a);
      const vb = getVal(b);
      if (typeof va === "string" || typeof vb === "string") return String(va).localeCompare(String(vb)) * mult;
      return (Number(va) - Number(vb)) * mult;
    });

    countBadge.textContent = `${filteredRows.length} baris`;
    renderHeader();
    viewport.scrollTop = 0;
    renderVisibleWindow();
  };

  // Wire controls
  searchInput.addEventListener("input", () => { state.search = searchInput.value; refreshData(); });
  compSelect.addEventListener("change", () => { state.competition = compSelect.value; refreshData(); });
  teamSelect.addEventListener("change", () => { state.team = teamSelect.value; refreshData(); });
  minSlider.addEventListener("input", () => {
    state.minMinutes = Number(minSlider.value);
    minLabel.textContent = `${state.minMinutes}'`;
    refreshData();
  });
  btnTotal.addEventListener("click", () => {
    state.mode = "total";
    btnTotal.classList.add("active");
    btnPer90.classList.remove("active");
    refreshData();
  });
  btnPer90.addEventListener("click", () => {
    state.mode = "per90";
    btnPer90.classList.add("active");
    btnTotal.classList.remove("active");
    refreshData();
  });
  btnPinArs.addEventListener("click", () => {
    state.arsenalFirst = !state.arsenalFirst;
    btnPinArs.classList.toggle("active", state.arsenalFirst);
    refreshData();
  });
  viewport.addEventListener("scroll", renderVisibleWindow, { passive: true });

  const exportBtn = document.getElementById("btnExportCsv");
  if (exportBtn) {
    exportBtn.addEventListener("click", () => {
      const defs = kpiDefs[state.position] || [];
      const headers = ["Pemain", "Klub", "Kompetisi", "Posisi", "Main", "Start", "Menit", "Rating", ...defs.map((d) => `${d.label}_${state.mode}`)];
      const rows = filteredRows.map((p) => [
        p.display_name, p.team_name, p.competition_name, p.sub_position, p.appearances, p.starts, p.minutes, p.rating_index,
        ...defs.map((d) => fmtKpi(p.kpis[d.key], p.minutes, d, state.mode)),
      ]);
      const seasonSlug = (appStore.getState().season || "2025-26").replace("-", "");
      downloadCsv(`pitchiq_${seasonSlug}_${state.position}_${state.mode}.csv`, headers, rows);
    });
  }

  const unsubCompare = appStore.subscribe(() => renderVisibleWindow());
  refreshData();
  return () => unsubCompare();
}
