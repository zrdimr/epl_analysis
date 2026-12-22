// @ts-check
/** Overview Executive Pulse view for EPL, UCL & Arsenal 2025/26. */

import { getOverview } from "../api.js";
import { clearEl, el, qualityBadge } from "../format.js";

/** @param {HTMLElement} container */
export async function renderOverviewView(container) {
  const data = await getOverview();
  const isLive = Boolean(data.is_live_season);
  const seasonLabel = data.season || "2025/26";
  const heroReplayId = isLive ? "epl26-md16-ars-mun" : "ucl-final-psg-ars";
  const heroReplayLabel = isLive ? "▶ Putar ARS 3–2 MUN" : "▶ Putar Final UCL";
  clearEl(container);

  container.appendChild(
    el("section", { class: "hero-banner" }, [
      el("div", {}, [
        el("div", { style: { display: "flex", gap: "8px", marginBottom: "10px", flexWrap: "wrap" } }, [
          el("span", { class: "badge badge-arsenal" }, [isLive ? "ARSENAL #1 EPL 26/27 (LIVE)" : "ARSENAL EPL CHAMPIONS 25/26"]),
          el("span", { class: "badge badge-ucl" }, [isLive ? "UCL #9 (MD6)" : "UCL RUNNER-UP · BUDAPEST"]),
          el("span", { class: "badge badge-verified" }, [`DATA AS OF ${data.as_of_date}`]),
        ]),
        el("h1", { class: "hero-title" }, [data.headline]),
        el("p", { class: "page-subtitle" }, [data.subheadline]),
      ]),
      el("div", { class: "hero-actions" }, [
        el("a", { href: "#/arsenal", class: "btn btn-primary" }, ["Buka Arsenal War Room →"]),
        el("a", { href: `#/replay?match=${heroReplayId}`, class: "btn btn-accent" }, [heroReplayLabel]),
        el("a", { href: "#/players", class: "btn" }, ["Tabel KPI Pemain"]),
      ]),
    ])
  );

  // KPI Grid
  container.appendChild(
    el("section", { class: "grid-kpi" },
      data.kpis.map((k) =>
        el("div", { class: `kpi-card tone-${k.tone || "neutral"}` }, [
          el("div", { class: "kpi-top" }, [
            el("span", { class: "kpi-label" }, [k.label]),
            qualityBadge(k.quality),
          ]),
          el("div", { class: "kpi-value" }, [k.value]),
          el("div", { class: "kpi-delta" }, [k.delta]),
          el("div", { class: "kpi-sub" }, [k.sub]),
        ])
      )
    )
  );

  // Narrative Timeline + English 6 Dual-Competition Tax
  const narrativeCard = el("div", { class: "card card-arsenal" }, [
    el("div", { class: "card-header" }, [
      el("div", {}, [
        el("div", { class: "card-title" }, [`Alur Musim Arsenal ${seasonLabel}`]),
        el("div", { class: "card-sub" }, [isLive ? "Perkembangan musim berjalan hingga Desember 2026" : "4 fase penentu dari awal musim hingga Final Budapest"]),
      ]),
      el("a", { href: "#/forensics", class: "btn btn-sm" }, ["Bedah Kekalahan →"]),
    ]),
    el("div", {},
      data.season_narrative.map((item) =>
        el("div", { class: "timeline-item" }, [
          el("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "3px" } }, [
            el("span", { class: "mono badge" }, [item.phase]),
            el("strong", {}, [item.title]),
          ]),
          el("p", { class: "muted", style: { fontSize: "12.5px" } }, [item.detail]),
        ])
      )
    ),
  ]);

  const eng6Table = el("table", { class: "data-table" }, [
    el("thead", {}, [
      el("tr", {}, [
        el("th", {}, ["Klub Inggris"]),
        el("th", {}, ["EPL"]),
        el("th", {}, ["UCL LP"]),
        el("th", {}, ["Beban Ganda"]),
      ]),
    ]),
    el("tbody", {},
      data.english_six_comparison.map((t) =>
        el("tr", { class: t.team === "Arsenal" ? "row-arsenal" : "" }, [
          el("td", { style: { fontWeight: "600" } }, [t.team]),
          el("td", { class: "mono" }, [`#${t.epl_rank} (${t.epl_pts})`]),
          el("td", { class: "mono" }, [`#${t.ucl_rank} (${t.ucl_pts})`]),
          el("td", {}, [
            el("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, [
              el("div", { style: { width: "58px", height: "6px", borderRadius: "4px", background: "rgba(148,163,184,0.2)", overflow: "hidden" } }, [
                el("div", { style: { width: `${t.dual_tax_index}%`, height: "100%", background: t.dual_tax_index >= 88 ? "#F43F5E" : "#38BDF8" } }),
              ]),
              el("span", { class: "mono muted", style: { fontSize: "11.5px" } }, [`${t.dual_tax_index}`]),
            ]),
          ]),
        ])
      )
    ),
  ]);

  const eng6Card = el("div", { class: "card" }, [
    el("div", { class: "card-header" }, [
      el("div", {}, [
        el("div", { class: "card-title" }, [`Dampak Dual-Competition: ${data.english_six_comparison.length} Wakil Inggris UCL`]),
        el("div", { class: "card-sub" }, [`Perbandingan posisi EPL vs League Phase UCL ${seasonLabel}`]),
      ]),
      el("span", { class: "badge badge-epl" }, ["EPL × UCL"]),
    ]),
    el("div", { class: "table-wrap" }, [eng6Table]),
    el("p", { class: "dim", style: { fontSize: "11.5px", marginTop: "10px" } }, [
      isLive
        ? "Sorotan 26/27: Aston Villa lolos via gelar Europa League; Man Utd sempat #19 EPL namun bertahan di zona play-off UCL."
        : "Sorotan: Tottenham finis #4 di League Phase UCL namun terperosok #17 di EPL; Arsenal menjadi satu-satunya klub yang finis #1 di keduanya.",
    ]),
  ]);

  container.appendChild(el("section", { class: "grid-asymmetric" }, [narrativeCard, eng6Card]));
}
