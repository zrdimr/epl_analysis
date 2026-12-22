// @ts-check
/** Forensic Football Analysis: Goal Anatomy, Loss Root-Cause Autopsy & Wasted Potential. */

import { getForensics, getMatches } from "../api.js";
import { appStore } from "../store.js";

function appStoreSeasonLabel() {
  return appStore.getState().season === "2026-27" ? "2026/27 LIVE" : "2025/26";
}
import {
  renderGroupedBarChart,
  renderHorizontalBars,
  renderScatterQuadrant,
  renderShotMap,
} from "../components/charts.js";
import { causeLabel, clearEl, compBadge, el, qualityBadge } from "../format.js";

/** @param {HTMLElement} container */
export async function renderForensicsView(container) {
  const [forensics, matches] = await Promise.all([getForensics(), getMatches()]);
  const losses = matches.filter((m) => m.arsenal_result === "L" && m.autopsy);
  const totalScored = forensics.goal_anatomy.arsenal_goals_by_phase.reduce((s, p) => s + p.scored, 0);
  const totalConceded = forensics.goal_anatomy.arsenal_goals_by_phase.reduce((s, p) => s + p.conceded, 0);
  const seasonTag = appStoreSeasonLabel();
  const is2627 = appStore.getState().season === "2026-27";
  clearEl(container);

  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("h1", { class: "page-title" }, [`Anatomi Gol, Akar Kekalahan & Potensi yang Dibuang (${seasonTag})`]),
        el("p", { class: "page-subtitle" }, [
          `Bedah multi-sudut pandang: bagaimana ${totalScored} gol Arsenal tercipta, mengapa ${losses.length} laga kekalahan/gugur terjadi, dan di mana xG/poin terbuang.`,
        ]),
      ]),
    ])
  );

  container.appendChild(
    el("div", { class: "notice-bar" }, [
      qualityBadge("ESTIMATED"),
      el("span", {}, [forensics.provenance_note]),
    ])
  );

  // Section 1: Wasted Potential KPI strip
  container.appendChild(
    el("section", { class: "grid-4" },
      forensics.wasted_potential.arsenal_metrics.map((m) =>
        el("div", { class: `kpi-card tone-${m.tone}` }, [
          el("span", { class: "kpi-label" }, [m.label]),
          el("div", { class: "kpi-value" }, [m.value]),
          el("div", { class: "kpi-sub" }, [m.sub]),
        ])
      )
    )
  );

  // Section 2: Goal Anatomy Grid
  const phaseBox = el("div", { class: "chart-box" });
  const zoneBox = el("div", { class: "chart-box" });
  const bandBox = el("div", { class: "chart-box" });
  const shotBox = el("div", { class: "chart-box" });

  container.appendChild(
    el("section", { class: "grid-2" }, [
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Terjadinya Gol Berdasarkan Fase Permainan"]),
            el("div", { class: "card-sub" }, [`Gol masuk (${totalScored}) vs kebobolan (${totalConceded})`]),
          ]),
        ]),
        phaseBox,
      ]),
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Distribusi Zona Assist & Penciptaan Gol"]),
            el("div", { class: "card-sub" }, ["Half-space kanan (Saka/Ødegaard) & Set-Piece menjadi mesin utama"]),
          ]),
        ]),
        zoneBox,
      ]),
    ])
  );

  container.appendChild(
    el("section", { class: "grid-2" }, [
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Profil Menit Cetak vs Kebobolan (Time-Band)"]),
            el("div", { class: "card-sub" }, [
              is2627
                ? "Kerentanan tertinggi sejauh ini pada menit 61'–75' (6 gol) & 46'–60' (5 gol)"
                : "Kerentanan tertinggi Arsenal muncul pada menit 61'–75' (termasuk Final EFL & UCL)",
            ]),
          ]),
        ]),
        bandBox,
      ]),
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Peta Tembakan Sampel Laga Kunci (Shot Map)"]),
            el("div", { class: "card-sub" }, ["Ukuran titik = nilai xG · arahkan kursor untuk detail pemain & laga"]),
          ]),
        ]),
        shotBox,
      ]),
    ])
  );

  renderGroupedBarChart(
    phaseBox,
    forensics.goal_anatomy.arsenal_goals_by_phase.map((p) => ({ label: p.phase.split(" ")[0], a: p.scored, b: p.conceded })),
    { aLabel: "Gol Masuk", bLabel: "Kebobolan", aColor: "#10B981", bColor: "#F43F5E" }
  );
  renderHorizontalBars(
    zoneBox,
    forensics.goal_anatomy.goals_by_assist_zone.map((z) => ({
      label: z.zone,
      value: z.goals,
      color: z.zone.includes("Set-Piece") ? "#F59E0B" : z.zone.includes("Right") ? "#EF0107" : "#38BDF8",
      sub: `Porsi: ${z.share}% dari ${totalScored} gol`,
    })),
    { suffix: " gol" }
  );
  renderGroupedBarChart(
    bandBox,
    forensics.goal_anatomy.time_band_profile.map((b) => ({ label: b.band, a: b.scored, b: b.conceded })),
    { aLabel: "Gol Masuk", bLabel: "Kebobolan", aColor: "#38BDF8", bColor: "#EF0107" }
  );
  renderShotMap(shotBox, forensics.goal_anatomy.shot_map_sample);

  // Section 3: Loss Root-Cause Autopsy (All 8 Arsenal defeats/exits)
  const causeBox = el("div", {});
  renderHorizontalBars(
    causeBox,
    forensics.loss_cause_distribution.map((c) => ({
      label: c.label,
      value: c.count,
      color: c.color,
      sub: `Muncul di ${c.share_pct}% dari ${losses.length} laga kalah/gugur`,
    })),
    { suffix: " laga" }
  );

  container.appendChild(
    el("div", { class: "card card-arsenal" }, [
      el("div", { class: "card-header" }, [
        el("div", {}, [
          el("div", { class: "card-title" }, [`Taksonomi Akar Masalah ${losses.length} Kekalahan / Gugur Arsenal`]),
          el("div", { class: "card-sub" }, ["Satu laga bisa memiliki penyebab primer dan sekunder secara bersamaan"]),
        ]),
      ]),
      causeBox,
    ])
  );

  container.appendChild(
    el("section", { class: "grid-2" },
      losses.map((m) => {
        const a = m.autopsy;
        return el("article", { class: "autopsy-card" }, [
          el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, [
            el("div", { style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } }, [
              compBadge(m.competition_id),
              el("span", { class: "badge badge-loss" }, [causeLabel(a.primary_cause)]),
              el("span", { class: "mono muted", style: { fontSize: "11.5px" } }, [m.date]),
            ]),
            el("span", { class: "mono badge" }, [`Severity ${a.severity_score}/100`]),
          ]),
          el("div", { style: { fontSize: "16px", fontWeight: "700" } }, [
            `${m.home_short} ${m.home_score}–${m.away_score} ${m.away_short}`,
            m.home_pen != null ? ` (${m.home_pen}–${m.away_pen} pen)` : "",
            ` · ${m.stage}`,
          ]),
          el("div", { style: { fontWeight: "600", fontSize: "13px" } }, [a.headline]),
          el("p", { class: "muted", style: { fontSize: "12.5px" } }, [a.tactical_summary]),
          el("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px", fontSize: "11.5px" }, class: "mono muted" }, [
            el("span", {}, [`xG ARS ${a.arsenal_xg} vs ${a.opponent_xg}`]),
            el("span", {}, [`BCM: ${a.big_chances_missed}`]),
            el("span", {}, [`Istirahat: ${a.days_rest_prior} hari`]),
          ]),
          el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap", marginTop: "4px" } }, [
            el("span", { class: "dim", style: { fontSize: "11.5px", flex: "1" } }, [`Pelajaran: ${a.lesson_learned}`]),
            el("a", {
              href: `#/replay?match=${m.match_id}&t=${a.turning_point_second}`,
              class: "btn btn-sm btn-primary",
            }, ["▶ Buka Turning Point"]),
          ]),
        ]);
      })
    )
  );

  // Section 4: Wasted Potential Quadrant + Points Dropped
  const scatterBox = el("div", { class: "chart-box" });
  const dropBox = el("div", { class: "chart-box" });
  container.appendChild(
    el("section", { class: "grid-asymmetric" }, [
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, [`Kuadran Potensi Terbuang EPL ${seasonTag}`]),
            el("div", { class: "card-sub" }, ["xPts Delta (Pts − xPts) vs Finishing Delta (GF − xG)"]),
          ]),
        ]),
        scatterBox,
      ]),
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Poin Terbuang dari Posisi Unggul"]),
            el("div", { class: "card-sub" }, [`Big 6 EPL ${seasonTag} (semakin rendah semakin disiplin)`]),
          ]),
        ]),
        dropBox,
      ]),
    ])
  );

  renderScatterQuadrant(
    scatterBox,
    forensics.wasted_potential.epl_xpts_delta.map((t) => ({
      label: t.team,
      x: t.delta,
      y: t.gf_xg_delta,
      highlight: t.is_arsenal,
    })),
    { xLabel: "Points − xPts", yLabel: "Goals − xG" }
  );
  renderHorizontalBars(
    dropBox,
    forensics.wasted_potential.points_dropped_from_winning.map((p) => ({
      label: p.team,
      value: p.dropped,
      color: p.team === "Arsenal" ? "#10B981" : "#F43F5E",
      sub: `${p.dropped} poin hilang saat sudah sempat memimpin`,
    })),
    { suffix: " pts" }
  );

  // Section 5: Multi-perspective Tactical Cards
  container.appendChild(
    el("section", { class: "grid-4" },
      forensics.tactical_perspectives.map((t) =>
        el("div", { class: "card" }, [
          el("span", { class: "badge badge-epl" }, [t.title]),
          el("div", { class: "mono", style: { fontWeight: "700", fontSize: "14px", margin: "10px 0 6px" } }, [t.metric]),
          el("p", { class: "muted", style: { fontSize: "12px" } }, [t.insight]),
        ])
      )
    )
  );
}
