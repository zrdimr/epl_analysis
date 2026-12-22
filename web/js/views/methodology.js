// @ts-check
/** Methodology, Data Provenance Rules & Indonesian KPI Glossary. */

import { getHighlightsAndRepos } from "../api.js";
import { clearEl, el } from "../format.js";

/** @param {HTMLElement} container */
export async function renderMethodologyView(container) {
  const data = await getHighlightsAndRepos();
  clearEl(container);

  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("h1", { class: "page-title" }, ["Metodologi, Provenance Data & Kamus KPI"]),
        el("p", { class: "page-subtitle" }, [
          "Prinsip utama PitchIQ (2025/26 & 2026/27) adalah kejujuran data: membedakan dengan tegas antara fakta resmi terverifikasi, estimasi analitik, dan rekonstruksi taktis.",
        ]),
      ]),
    ])
  );

  container.appendChild(
    el("section", { class: "grid-3" },
      (data.provenance_tiers || []).map((t) =>
        el("div", { class: "card" }, [
          el("span", { class: "badge badge-epl" }, [t.tier]),
          el("div", { style: { fontWeight: "700", fontSize: "14px", margin: "10px 0 6px" } }, [t.badge]),
          el("p", { class: "muted", style: { fontSize: "12.5px" } }, [t.detail]),
        ])
      )
    )
  );

  container.appendChild(
    el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", {}, [
          el("div", { class: "card-title" }, ["Kamus Istilah KPI Sepak Bola"]),
          el("div", { class: "card-sub" }, ["Referensi cepat metrik lanjutan yang digunakan di seluruh aplikasi"]),
        ]),
      ]),
      el("div", { class: "grid-2" },
        (data.kpi_glossary || []).map((g) =>
          el("div", { style: { padding: "10px 12px", borderRadius: "10px", background: "var(--bg-input)", border: "1px solid var(--border-subtle)" } }, [
            el("div", { class: "mono", style: { fontWeight: "700", color: "var(--epl)", marginBottom: "3px" } }, [g.term]),
            el("div", { class: "muted", style: { fontSize: "12.5px" } }, [g.meaning]),
          ])
        )
      ),
    ])
  );

  container.appendChild(
    el("div", { class: "card card-arsenal" }, [
      el("div", { class: "card-header" }, [
        el("div", { class: "card-title" }, ["Transparansi Batasan & Kepatuhan"]),
      ]),
      el("ul", { style: { margin: "0", paddingLeft: "18px", display: "flex", flexDirection: "column", gap: "8px" } },
        (data.limitations || []).map((lim) => el("li", { class: "muted", style: { fontSize: "13px" } }, [lim]))
      ),
    ])
  );
}
