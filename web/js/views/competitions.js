// @ts-check
/** EPL (20 teams) & UCL (36 teams + Knockout Bracket) standings view. */

import { getCompetitionsData } from "../api.js";
import { clearEl, el, fmtNum, qualityBadge } from "../format.js";

/** @param {string} zone */
function zoneColor(zone) {
  const map = {
    CHAMPION: "#EF0107",
    UCL: "#3B82F6",
    R16_SEEDED: "#10B981",
    UEL: "#F59E0B",
    PLAYOFF_SEEDED: "#38BDF8",
    PLAYOFF_UNSEEDED: "#A78BFA",
    UECL: "#14B8A6",
    RELEGATED: "#F43F5E",
    ELIMINATED: "#64748B",
  };
  return map[zone] || "transparent";
}

/** @param {HTMLElement} container */
export async function renderCompetitionsView(container) {
  const data = await getCompetitionsData();
  clearEl(container);

  let activeTab = "epl";
  let onlyEnglish = false;
  let sortKey = "rank";
  let sortDir = "asc";

  const eplComp = (data.competitions || []).find((c) => c.competition_id === "epl");
  const uclComp = (data.competitions || []).find((c) => c.competition_id === "ucl");
  const seasonLabel = eplComp?.season || "2025/26";
  const is2627 = seasonLabel === "2026/27";
  const uclTotalCount = data.ucl_standings.length;

  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("h1", { class: "page-title" }, [`Klasemen EPL (20) & UEFA Champions League (${uclTotalCount})`]),
        el("p", { class: "page-subtitle" }, [
          `Musim ${seasonLabel} (${eplComp?.format || ""}) lengkap dengan metrik lanjutan (xG, xGA, xPts, PPDA, Field Tilt%). Klik header kolom untuk sortir interaktif.`,
        ]),
      ]),
    ])
  );

  const tableHost = el("div", {});

  const sortCols = [
    { key: "rank", label: "#", ascDefault: true },
    { key: "team_name", label: "Klub", ascDefault: true },
    { key: "played", label: "P" },
    { key: "won", label: "W" },
    { key: "drawn", label: "D" },
    { key: "lost", label: "L", ascDefault: true },
    { key: "gf", label: "GF-GA" },
    { key: "gd", label: "GD" },
    { key: "points", label: "Pts" },
    { key: "xg", label: "xG / xGA" },
    { key: "xpts", label: "xPts (Δ)" },
    { key: "ppda", label: "PPDA", ascDefault: true },
    { key: "field_tilt", label: "Field Tilt" },
    { key: null, label: "Data" },
  ];

  const renderTable = () => {
    clearEl(tableHost);
    const isEpl = activeTab === "epl";
    let rows = [...(isEpl ? data.epl_standings : data.ucl_standings)];
    if (!isEpl && onlyEnglish) rows = rows.filter((r) => r.is_english);

    const mult = sortDir === "desc" ? -1 : 1;
    rows.sort((a, b) => {
      const va = a[sortKey];
      const vb = b[sortKey];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === "string") return va.localeCompare(String(vb)) * mult;
      return (Number(va) - Number(vb)) * mult;
    });

    const legendItems = isEpl
      ? [["CHAMPION", "Juara / #1"], ["UCL", "Zona UCL"], ["UEL", "Zona UEL"], ["UECL", "Conference"], ["RELEGATED", "Degradasi"]]
      : [["R16_SEEDED", "Top 8 (Langsung R16)"], ["PLAYOFF_SEEDED", "#9–16 Play-off Unggulan"], ["PLAYOFF_UNSEEDED", "#17–24 Play-off"], ["ELIMINATED", "Gugur"]];

    tableHost.appendChild(
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, [
              isEpl ? `Premier League ${seasonLabel} (${eplComp?.format || "38 Laga"})` : `UCL ${seasonLabel} League Phase (${uclComp?.format || ""})`,
            ]),
            el("div", { class: "card-sub" }, [
              isEpl
                ? (is2627 ? "Snapshot mid-season MD16 · Hull, Coventry & Ipswich promosi" : "Arsenal Juara (#1) · West Ham, Burnley & Wolves Degradasi")
                : (is2627 ? "Top 8 lolos langsung R16 · MD7–MD8 dimainkan Januari 2027" : "Top 8 lolos langsung R16 · #9–24 Play-off · #25–36 Gugur (baris #13–36 GF/GA bertanda PARTIAL)"),
            ]),
          ]),
          !isEpl
            ? el("button", {
                type: "button",
                class: `btn btn-sm${onlyEnglish ? " active" : ""}`,
                onclick: () => {
                  onlyEnglish = !onlyEnglish;
                  renderTable();
                },
              }, [onlyEnglish ? "✓ Hanya Wakil Inggris" : "Filter Wakil Inggris"])
            : qualityBadge("VERIFIED"),
        ]),
        el("div", { class: "table-wrap" }, [
          el("table", { class: "data-table" }, [
            el("thead", {}, [
              el("tr", {},
                sortCols.map((c) => {
                  const isSorted = c.key && sortKey === c.key;
                  const arrow = isSorted ? (sortDir === "desc" ? " ↓" : " ↑") : "";
                  return el("th", {
                    class: c.key ? `sortable-th${isSorted ? " sorted" : ""}` : "",
                    onclick: c.key
                      ? () => {
                          if (sortKey === c.key) sortDir = sortDir === "desc" ? "asc" : "desc";
                          else {
                            sortKey = c.key;
                            sortDir = c.ascDefault ? "asc" : "desc";
                          }
                          renderTable();
                        }
                      : null,
                  }, [`${c.label}${arrow}`]);
                })
              ),
            ]),
            el("tbody", {},
              rows.map((r) => {
                const delta = r.xpts !== null && r.xpts !== undefined ? +(r.points - r.xpts).toFixed(1) : null;
                return el("tr", { class: r.is_arsenal ? "row-arsenal" : "" }, [
                  el("td", { class: "mono" }, [
                    el("span", { class: "zone-dot", style: { background: zoneColor(r.zone) } }),
                    String(r.rank),
                  ]),
                  el("td", { style: { fontWeight: r.is_arsenal ? "700" : "600" } }, [
                    r.team_name,
                    r.is_english && !isEpl ? " " : "",
                    r.is_english && !isEpl ? el("span", { class: "badge badge-epl", style: { marginLeft: "4px" } }, ["ENG"]) : null,
                  ]),
                  el("td", { class: "mono" }, [r.played]),
                  el("td", { class: "mono" }, [r.won]),
                  el("td", { class: "mono" }, [r.drawn]),
                  el("td", { class: "mono" }, [r.lost]),
                  el("td", { class: "mono muted" }, [`${r.gf}-${r.ga}`]),
                  el("td", { class: "mono" }, [fmtNum(r.gd, 0, true)]),
                  el("td", { class: "mono", style: { fontWeight: "700" } }, [r.points]),
                  el("td", { class: "mono muted" }, [`${fmtNum(r.xg, 1)} / ${fmtNum(r.xga, 1)}`]),
                  el("td", { class: "mono" }, [
                    fmtNum(r.xpts, 1),
                    " ",
                    delta !== null
                      ? el("span", { class: delta >= 0 ? "text-elite" : "text-waste" }, [`(${fmtNum(delta, 1, true)})`])
                      : "",
                  ]),
                  el("td", { class: "mono muted" }, [fmtNum(r.ppda, 1)]),
                  el("td", { class: "mono muted" }, [`${fmtNum(r.field_tilt, 1)}%`]),
                  el("td", {}, [qualityBadge(r.data_quality)]),
                ]);
              })
            ),
          ]),
        ]),
        el("div", { class: "zone-legend" },
          legendItems.map(([zk, label]) =>
            el("span", { class: "zone-legend-item" }, [
              el("span", { class: "zone-dot", style: { background: zoneColor(zk), marginRight: "0" } }),
              label,
            ])
          )
        ),
      ])
    );

    if (!isEpl) {
      const koList = data.ucl_knockout || [];
      tableHost.appendChild(
        el("div", { class: "card", style: { marginTop: "16px" } }, [
          el("div", { class: "card-header" }, [
            el("div", {}, [
              el("div", { class: "card-title" }, [
                is2627 ? "Status Babak Gugur UCL 2026/27 (Belum Dimulai)" : "Jalur Knockout UCL 2025/26 (Arsenal & Juara PSG)",
              ]),
              el("div", { class: "card-sub" }, [
                is2627 ? "Play-off dimulai Februari 2027 setelah MD7–MD8 rampung pada Januari 2027" : "Menuju Final Puskás Aréna Budapest, 30 Mei 2026",
              ]),
            ]),
            el("a", {
              href: is2627 ? "#/replay?match=ucl26-md6-ars-rma" : "#/replay?match=ucl-final-psg-ars",
              class: "btn btn-sm btn-primary",
            }, [is2627 ? "▶ Replay ARS 2–4 RMA" : "▶ Replay Final"]),
          ]),
          koList.length
            ? el("div", { class: "table-wrap" }, [
                el("table", { class: "data-table" }, [
                  el("thead", {}, [
                    el("tr", {}, [
                      el("th", {}, ["Babak"]),
                      el("th", {}, ["Laga"]),
                      el("th", {}, ["Leg 1 / 2"]),
                      el("th", {}, ["Agregat"]),
                      el("th", {}, ["Pemenang"]),
                      el("th", {}, ["Catatan"]),
                    ]),
                  ]),
                  el("tbody", {},
                    koList.map((k) =>
                      el("tr", { class: k.is_arsenal ? "row-arsenal" : "" }, [
                        el("td", { class: "mono" }, [k.round_name]),
                        el("td", { style: { fontWeight: "600" } }, [`${k.home_team} vs ${k.away_team}`]),
                        el("td", { class: "mono muted" }, [`${k.leg1_score || "—"} · ${k.leg2_score || "—"}`]),
                        el("td", { class: "mono", style: { fontWeight: "700" } }, [k.aggregate_score]),
                        el("td", {}, [el("span", { class: "badge badge-elite" }, [k.winner])]),
                        el("td", { class: "muted" }, [k.notes || "—"]),
                      ])
                    )
                  ),
                ]),
              ])
            : el("div", { class: "empty-state", style: { padding: "20px" } }, [
                "Drawing babak gugur UCL 2026/27 akan terisi otomatis setelah Matchday 8 berakhir (Januari 2027).",
              ]),
        ])
      );
    }
  };

  const tabEpl = el("button", { type: "button", class: "tab-btn active" }, ["Premier League (20)"]);
  const tabUcl = el("button", { type: "button", class: "tab-btn" }, [`Champions League (${uclTotalCount})`]);
  tabEpl.addEventListener("click", () => {
    activeTab = "epl";
    sortKey = "rank";
    sortDir = "asc";
    tabEpl.classList.add("active");
    tabUcl.classList.remove("active");
    renderTable();
  });
  tabUcl.addEventListener("click", () => {
    activeTab = "ucl";
    sortKey = "rank";
    sortDir = "asc";
    tabUcl.classList.add("active");
    tabEpl.classList.remove("active");
    renderTable();
  });

  container.appendChild(el("div", { class: "tabs" }, [tabEpl, tabUcl]));
  container.appendChild(tableHost);
  renderTable();
}
