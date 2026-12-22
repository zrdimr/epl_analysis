// @ts-check
/** Side-by-side Player Comparison view (up to 4 players + Radar Overlay). */

import { getPlayersDataset } from "../api.js";
import { renderRadarChart } from "../components/charts.js";
import { clearEl, el, fmtKpi, fmtNum, qualityBadge } from "../format.js";
import { appStore, clearComparePlayers, toggleComparePlayer } from "../store.js";

const COLORS = ["#EF0107", "#38BDF8", "#10B981", "#F59E0B"];

/** @param {HTMLElement} container @param {URLSearchParams} [_params] @param {{ skipDefault?: boolean }} [opts] */
export async function renderCompareView(container, _params = undefined, opts = {}) {
  const dataset = await getPlayersDataset();
  const allRows = dataset.players || [];
  const kpiDefs = dataset.kpi_definitions || {};
  clearEl(container);

  const uniquePlayers = Array.from(
    new Map(
      [...allRows]
        .sort((a, b) => (a.competition_id === "all" ? -1 : b.competition_id === "all" ? 1 : 0))
        .map((p) => [p.canonical_player_id, p])
    ).values()
  ).sort((a, b) => a.display_name.localeCompare(b.display_name));

  const validIdSet = new Set(uniquePlayers.map((p) => p.canonical_player_id));
  let selectedIds = appStore.getState().compareIds.filter((id) => validIdSet.has(id));
  if (!selectedIds.length && !opts.skipDefault) {
    // Sensible season-aware default showcase
    const preferred = ["pl_viktor-gyokeres", "pl_erling-haaland", "pl_bukayo-saka", "pl_kai-havertz"];
    selectedIds = preferred.filter((id) => validIdSet.has(id)).slice(0, 3);
    if (!selectedIds.length) selectedIds = uniquePlayers.slice(0, 3).map((p) => p.canonical_player_id);
    appStore.setState({ compareIds: selectedIds });
  }

  const chosen = selectedIds
    .map((id) => uniquePlayers.find((p) => p.canonical_player_id === id))
    .filter(Boolean);

  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("h1", { class: "page-title" }, ["Bandingkan Pemain (Head-to-Head & Radar)"]),
        el("p", { class: "page-subtitle" }, [
          "Pilih hingga 4 pemain untuk membandingkan persentil KPI posisi, kontribusi menit bermain, dan efisiensi secara berdampingan. Sel hijau menandai nilai terbaik per metrik.",
        ]),
      ]),
      el("button", {
        class: "btn btn-sm",
        type: "button",
        onclick: () => {
          clearComparePlayers();
          renderCompareView(container, undefined, { skipDefault: true });
        },
      }, ["Reset Pilihan"]),
    ])
  );

  // Quick Add Dropdown
  const picker = /** @type {HTMLSelectElement} */ (el("select", { class: "select" }, [
    el("option", { value: "" }, ["+ Tambah pemain ke perbandingan…"]),
    ...uniquePlayers.map((p) =>
      el("option", { value: p.canonical_player_id }, [`${p.display_name} (${p.team_name} · ${p.primary_position})`])
    ),
  ]));
  picker.addEventListener("change", () => {
    if (picker.value) {
      toggleComparePlayer(picker.value);
      renderCompareView(container, undefined, { skipDefault: true });
    }
  });

  container.appendChild(
    el("div", { class: "filter-bar" }, [
      picker,
      ...chosen.map((p, idx) =>
        el("button", {
          type: "button",
          class: "badge",
          style: { borderColor: COLORS[idx % COLORS.length], color: "var(--text-primary)", cursor: "pointer", padding: "5px 10px" },
          onclick: () => {
            toggleComparePlayer(p.canonical_player_id);
            renderCompareView(container, undefined, { skipDefault: true });
          },
        }, [`● ${p.display_name} (${p.primary_position}) ✕`])
      ),
    ])
  );

  if (!chosen.length) {
    container.appendChild(el("div", { class: "card empty-state" }, ["Pilih minimal 1 pemain di atas atau centang dari Tabel Pemain & KPI."]));
    return;
  }

  const primaryPos = chosen[0].primary_position;
  const defs = kpiDefs[primaryPos] || [];
  const samePos = chosen.every((p) => p.primary_position === primaryPos);

  const radarBox = el("div", { style: { maxWidth: "360px", margin: "0 auto" } });
  renderRadarChart(
    radarBox,
    defs.map((d) => d.label),
    chosen.map((p, idx) => ({
      name: p.display_name,
      color: COLORS[idx % COLORS.length],
      values: defs.map((d) => p.percentiles?.[d.key] ?? 0),
    }))
  );

  /** @type {Array<{ label: string, display: string[], nums?: Array<number | null>, lowerBetter?: boolean }>} */
  const tableRows = [
    { label: "Klub", display: chosen.map((p) => p.team_name) },
    { label: "Posisi", display: chosen.map((p) => `${p.primary_position} · ${p.sub_position}`) },
    { label: "Kompetisi", display: chosen.map((p) => p.competition_name) },
    { label: "Main / Start", display: chosen.map((p) => `${p.appearances} / ${p.starts}`), nums: chosen.map((p) => p.appearances) },
    { label: "Menit", display: chosen.map((p) => `${p.minutes}'`), nums: chosen.map((p) => p.minutes) },
    { label: "Rating Index", display: chosen.map((p) => fmtNum(p.rating_index, 1)), nums: chosen.map((p) => p.rating_index) },
    ...defs.map((d) => ({
      label: `${d.label} (Total)`,
      display: chosen.map((p) => fmtKpi(p.kpis?.[d.key], p.minutes, d, "total")),
      nums: chosen.map((p) => (p.kpis?.[d.key] != null ? Number(p.kpis[d.key]) : null)),
      lowerBetter: Boolean(d.lowerBetter),
    })),
    ...defs.filter((d) => d.per90).map((d) => ({
      label: `${d.label} / 90`,
      display: chosen.map((p) => fmtKpi(p.kpis?.[d.key], p.minutes, d, "per90")),
      nums: chosen.map((p) => (p.kpis?.[d.key] != null && p.minutes > 0 ? (Number(p.kpis[d.key]) / p.minutes) * 90 : null)),
      lowerBetter: Boolean(d.lowerBetter),
    })),
  ];

  container.appendChild(
    el("section", { class: "grid-asymmetric" }, [
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Matriks Perbandingan KPI"]),
            el("div", { class: "card-sub" }, [
              samePos
                ? `Seluruh pemain berada di peer-group posisi ${primaryPos}`
                : `Catatan: pemain berbeda posisi — metrik memakai skema ${primaryPos}`,
            ]),
          ]),
          qualityBadge("ESTIMATED"),
        ]),
        el("div", { class: "table-wrap" }, [
          el("table", { class: "data-table" }, [
            el("thead", {}, [
              el("tr", {}, [
                el("th", {}, ["Metrik"]),
                ...chosen.map((p, idx) =>
                  el("th", { style: { color: COLORS[idx % COLORS.length] } }, [p.display_name])
                ),
              ]),
            ]),
            el("tbody", {},
              tableRows.map((row) => {
                let bestVal = null;
                if (row.nums && chosen.length > 1) {
                  const valid = row.nums.filter((v) => v !== null && !Number.isNaN(v));
                  if (valid.length > 1) {
                    bestVal = row.lowerBetter ? Math.min(...valid) : Math.max(...valid);
                  }
                }
                return el("tr", {}, [
                  el("td", { class: "muted" }, [row.label]),
                  ...row.display.map((val, idx) => {
                    const num = row.nums ? row.nums[idx] : null;
                    const isBest = bestVal !== null && num !== null && num === bestVal;
                    return el("td", { class: `mono${isBest ? " cell-best" : ""}` }, [val]);
                  }),
                ]);
              })
            ),
          ]),
        ]),
      ]),
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Overlay Radar Persentil (0–100)"]),
            el("div", { class: "card-sub" }, ["Dibandingkan terhadap peer-group posisi"]),
          ]),
        ]),
        radarBox,
        el("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px", justifyContent: "center", marginTop: "10px" } },
          chosen.map((p, idx) =>
            el("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px" } }, [
              el("i", { style: { width: "10px", height: "10px", borderRadius: "50%", background: COLORS[idx % COLORS.length], display: "inline-block" } }),
              p.display_name,
            ])
          )
        ),
      ]),
    ])
  );
}
