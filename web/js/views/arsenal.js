// @ts-check
/** Arsenal 2025/26 All-Competitions War Room (EPL, UCL, EFL Cup, FA Cup). */

import { getArsenalWarRoom } from "../api.js";
import { renderLineChart } from "../components/charts.js";
import { clearEl, el, qualityBadge } from "../format.js";

/** @param {HTMLElement} container */
export async function renderArsenalView(container) {
  const data = await getArsenalWarRoom();
  clearEl(container);

  const is2627 = data.season === "2026/27";
  let selectedComp = "all";

  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("div", { style: { display: "flex", gap: "8px", marginBottom: "6px", flexWrap: "wrap" } }, [
          el("span", { class: "badge badge-arsenal" }, [data.club]),
          el("span", { class: "badge" }, [`Manajer: ${data.manager}`]),
          el("span", { class: "badge" }, [`Sporting Director: ${data.sporting_director}`]),
        ]),
        el("h1", { class: "page-title" }, [`Arsenal ${data.season} — All-Competitions War Room`]),
        el("p", { class: "page-subtitle" }, [
          `Rekap lengkap ${data.all_competitions_summary.played} laga, ${data.all_competitions_summary.goals_for} gol masuk, ${data.all_competitions_summary.goals_against} kebobolan di seluruh ${data.all_competitions_summary.competitions_count} kompetisi (${data.all_competitions_summary.finals_reached} final, ${data.all_competitions_summary.trophies_won} trofi). ${data.all_competitions_summary.key_note}`,
        ]),
      ]),
      el("a", { href: "#/forensics", class: "btn btn-primary" }, [is2627 ? "Bedah Kekalahan 26/27 →" : "Bedah 8 Kekalahan / Gugur →"]),
    ])
  );

  // Competition Tracker Cards (auto-fit handles 4 comps in 25/26 & 5 comps in 26/27 cleanly)
  container.appendChild(
    el("section", { class: "grid-auto-fit" },
      data.competitions_tracker.map((c) => {
        const tone =
          c.status === "CHAMPION" ? "elite" :
          c.status === "ACTIVE" ? "epl" :
          c.status === "RUNNER_UP" ? "warning" :
          "waste";
        const badgeTone = tone === "waste" ? "loss" : tone;
        return el("div", { class: `kpi-card tone-${tone}` }, [
          el("div", { class: "kpi-top" }, [
            el("span", { class: "kpi-label" }, [c.name]),
            el("span", { class: `badge badge-${badgeTone}` }, [c.badge]),
          ]),
          el("div", { class: "kpi-value", style: { fontSize: "20px" } }, [c.points_or_round]),
          el("div", { class: "kpi-delta" }, [`${c.record} · ${c.goals}`]),
          el("div", { class: "kpi-sub" }, [c.note]),
        ]);
      })
    )
  );

  // Monthly Load & xG Arc
  const loadChartBox = el("div", { class: "chart-box" });
  const months = data.monthly_load_arc || [];
  const monthRange = months.length >= 2 ? `${months[0].month} – ${months[months.length - 1].month}` : "";
  const loadCard = el("div", { class: "card" }, [
    el("div", { class: "card-header" }, [
      el("div", {}, [
        el("div", { class: "card-title" }, [`Trajektori xG & Beban Jadwal per Bulan (${monthRange})`]),
        el("div", { class: "card-sub" }, [
          is2627
            ? "Performa xG For konsisten di atas 1.8/90, dengan lonjakan xG Against pada jadwal padat Desember (vs Real Madrid & Man Utd)"
            : "Terlihat jelas penurunan tajam xG For & lonjakan xG Against pada puncak jadwal Maret–April (3.1 hari istirahat)",
        ]),
      ]),
      qualityBadge("ESTIMATED"),
    ]),
    loadChartBox,
  ]);
  container.appendChild(loadCard);
  renderLineChart(loadChartBox, data.monthly_load_arc, "month", [
    { key: "xg_for_per90", label: "xG For / 90", color: "#10B981" },
    { key: "xg_against_per90", label: "xG Against / 90", color: "#F43F5E" },
    { key: "pts_rate", label: "PPG Rate", color: "#38BDF8" },
  ]);

  // Filterable Results Tables + Signings Board
  const resultsMount = el("div", { class: "table-wrap" });

  const uclCount = data.ucl_campaign_results.length;
  const eflCount = data.domestic_cup_results.filter((r) => r.comp === "EFL Cup").length;
  const facCount = data.domestic_cup_results.filter((r) => r.comp === "FA Cup").length;
  const csCount = data.domestic_cup_results.filter((r) => r.comp === "Shield").length;
  const allCount = uclCount + data.domestic_cup_results.length;

  const renderResults = () => {
    clearEl(resultsMount);
    const uclRows = data.ucl_campaign_results.map((m) => ({ ...m, comp: "UCL" }));
    const domRows = data.domestic_cup_results.map((m) => ({ ...m, stage: m.round }));
    let combined = [];
    if (selectedComp === "all") combined = [...uclRows, ...domRows];
    else if (selectedComp === "ucl") combined = uclRows;
    else if (selectedComp === "efl") combined = domRows.filter((r) => r.comp === "EFL Cup");
    else if (selectedComp === "fac") combined = domRows.filter((r) => r.comp === "FA Cup");
    else if (selectedComp === "cs") combined = domRows.filter((r) => r.comp === "Shield");
    combined.sort((a, b) => a.date.localeCompare(b.date));

    resultsMount.appendChild(
      el("table", { class: "data-table" }, [
        el("thead", {}, [
          el("tr", {}, [
            el("th", {}, ["Tanggal"]),
            el("th", {}, ["Komp"]),
            el("th", {}, ["Babak"]),
            el("th", {}, ["Lawan"]),
            el("th", {}, ["Skor"]),
            el("th", {}, ["Status"]),
            el("th", {}, ["Aksi"]),
          ]),
        ]),
        el("tbody", {},
          combined.map((r) =>
            el("tr", { class: r.result === "L" ? "row-arsenal" : "" }, [
              el("td", { class: "mono muted" }, [r.date]),
              el("td", {}, [el("span", { class: "badge" }, [r.comp])]),
              el("td", { class: "mono" }, [r.stage]),
              el("td", { style: { fontWeight: "600" } }, [`${r.opponent} (${r.venue})`]),
              el("td", { class: "mono", style: { fontWeight: "700" } }, [r.score]),
              el("td", {}, [
                el("span", { class: `badge badge-${r.result === "W" ? "elite" : r.result === "L" ? "loss" : "warning"}` }, [
                  r.result === "W" ? "Menang" : r.result === "L" ? "Kalah / Gugur" : "Imbang",
                ]),
              ]),
              el("td", {}, [
                r.match_id
                  ? el("a", { href: `#/replay?match=${r.match_id}`, class: "btn btn-sm" }, ["▶ Replay"])
                  : el("span", { class: "dim" }, ["—"]),
              ]),
            ])
          )
        ),
      ])
    );
  };

  const tabDefs = [
    ["all", `Semua (${allCount})`],
    ["ucl", `UCL (${uclCount})`],
    ["efl", `EFL (${eflCount})`],
    ...(facCount > 0 ? [["fac", `FA (${facCount})`]] : []),
    ...(csCount > 0 ? [["cs", `Shield (${csCount})`]] : []),
  ];
  const tabBtns = tabDefs.map(([key, label]) => {
    const btn = el("button", {
      type: "button",
      class: `tab-btn${key === selectedComp ? " active" : ""}`,
      onclick: () => {
        selectedComp = key;
        tabBtns.forEach((b, i) => b.classList.toggle("active", tabDefs[i][0] === key));
        renderResults();
      },
    }, [label]);
    return btn;
  });

  renderResults();

  const signingsCard = el("div", { class: "card" }, [
    el("div", { class: "card-header" }, [
      el("div", {}, [
        el("div", { class: "card-title" }, [is2627 ? "Dampak Transfer Musim Panas 2026/27" : "Dampak Rekrutan Musim Panas 2025/26"]),
        el("div", { class: "card-sub" }, [is2627 ? "Bruno Guimarães, Konsa, Hincapié, Tzolis, Meslier & Dowman" : "Fondasi skuad juara EPL & finalis UCL"]),
      ]),
      el("a", { href: "#/players?team=arsenal", class: "btn btn-sm" }, ["Lihat KPI Skuad →"]),
    ]),
    el("div", { style: { display: "flex", flexDirection: "column", gap: "10px" } },
      data.summer_2526_signings.map((s) =>
        el("div", { style: { padding: "10px 12px", borderRadius: "10px", background: "var(--bg-input)", border: "1px solid var(--border-subtle)" } }, [
          el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" } }, [
            el("div", {}, [
              el("strong", {}, [s.name]),
              el("span", { class: "dim", style: { fontSize: "11.5px", marginLeft: "6px" } }, [`← ${s.from_club} (${s.fee})`]),
            ]),
            el("span", { class: "mono badge badge-elite" }, [s.rating.toFixed(1)]),
          ]),
          el("div", { class: "muted", style: { fontSize: "12px", marginTop: "4px" } }, [s.impact]),
        ])
      )
    ),
  ]);

  container.appendChild(
    el("section", { class: "grid-asymmetric" }, [
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, [
              is2627 ? "Jalur Lengkap Community Shield, UCL & EFL Cup" : "Jalur Lengkap UCL, EFL Cup & FA Cup",
            ]),
            el("div", { class: "card-sub" }, ["Klik ▶ Replay untuk membuka simulasi trackbar laga kunci"]),
          ]),
          el("div", { class: "tabs" }, tabBtns),
        ]),
        resultsMount,
      ]),
      signingsCard,
    ])
  );
}
