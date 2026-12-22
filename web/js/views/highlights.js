// @ts-check
/** Legal Highlights Hub & Curated GitHub Repositories Lab (Recording, Tracking, Highlights, Data). */

import { getHighlightsAndRepos } from "../api.js";
import { appStore } from "../store.js";
import { clearEl, compBadge, el, safeUrl } from "../format.js";

/** @param {HTMLElement} container */
export async function renderHighlightsView(container) {
  const data = await getHighlightsAndRepos();
  clearEl(container);

  const categories = ["Semua", ...Array.from(new Set(data.repos.map((r) => r.category)))];
  let activeCat = "Semua";

  const seasonTag = appStore.getState().season === "2026-27" ? "2026/27" : "2025/26";
  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("h1", { class: "page-title" }, [`Highlight Resmi & Katalog Repositori GitHub (${seasonTag})`]),
        el("p", { class: "page-subtitle" }, [
          `Akses highlight resmi legal untuk laga kunci ${seasonTag}, plus kurasi repositori open-source terbaik untuk rekam lokal (OBS), auto-highlight (YOLO/Audio), tracking homography, dataset, & visualisasi 2D.`,
        ]),
      ]),
    ])
  );

  container.appendChild(
    el("div", { class: "notice-bar" }, [
      el("span", { class: "badge badge-verified" }, ["LEGAL COMPLIANCE"]),
      el("span", {}, [
        "Aplikasi ini mematuhi hak siar EPL/UEFA dan tidak menyediakan ripping/bypass DRM. Script perekaman/auto-clipping di folder companion-video/ hanya ditujukan untuk rekaman lokal yang Anda miliki secara sah (Bring Your Own Video).",
      ]),
    ])
  );

  // Official Highlights Cards
  container.appendChild(
    el("section", {}, [
      el("h2", { style: { fontSize: "17px", marginBottom: "12px" } }, [`Highlight Pertandingan Kunci ${seasonTag}`]),
      el("div", { class: "grid-3" },
        data.highlights.map((h) =>
          el("article", { class: "card", style: { display: "flex", flexDirection: "column", gap: "10px" } }, [
            el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" } }, [
              compBadge(h.competition_id),
              el("span", { class: "mono muted", style: { fontSize: "11.5px" } }, [h.match_date]),
            ]),
            el("div", { style: { fontWeight: "700", fontSize: "14px" } }, [h.title]),
            el("div", { class: "dim", style: { fontSize: "12px" } }, [`Sumber: ${h.source_name}`]),
            el("div", { style: { display: "flex", gap: "8px", marginTop: "auto", flexWrap: "wrap" } }, [
              el("a", {
                href: safeUrl(h.external_url),
                target: "_blank",
                rel: "noopener noreferrer",
                class: "btn btn-sm btn-primary",
              }, ["↗ Buka Video Resmi"]),
              h.match_id
                ? el("a", { href: `#/replay?match=${h.match_id}`, class: "btn btn-sm" }, ["▶ Simulasi Trackbar"])
                : null,
            ]),
          ])
        )
      ),
    ])
  );

  // Filterable GitHub Repos Lab
  const repoGrid = el("div", { class: "grid-2" });
  const renderRepos = () => {
    clearEl(repoGrid);
    const list = activeCat === "Semua" ? data.repos : data.repos.filter((r) => r.category === activeCat);
    for (const r of list) {
      repoGrid.appendChild(
        el("article", { class: "card", style: { display: "flex", flexDirection: "column", gap: "8px" } }, [
          el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, [
            el("span", { class: "badge badge-epl" }, [r.category]),
            el("span", { class: "mono dim", style: { fontSize: "11px" } }, [r.stack]),
          ]),
          el("a", {
            href: safeUrl(r.url),
            target: "_blank",
            rel: "noopener noreferrer",
            style: { fontWeight: "700", fontSize: "15px", color: "var(--text-primary)" },
          }, [`${r.name} ↗`]),
          el("p", { class: "muted", style: { fontSize: "12.5px" } }, [r.role_in_pitchiq]),
          el("div", { class: "dim", style: { fontSize: "11.5px", marginTop: "auto" } }, [`Lisensi/Catatan: ${r.license_note}`]),
        ])
      );
    }
  };

  const catBtns = categories.map((cat) => {
    const btn = el("button", {
      type: "button",
      class: `tab-btn${cat === activeCat ? " active" : ""}`,
      onclick: () => {
        activeCat = cat;
        catBtns.forEach((b, i) => b.classList.toggle("active", categories[i] === cat));
        renderRepos();
      },
    }, [cat]);
    return btn;
  });

  renderRepos();

  container.appendChild(
    el("section", { style: { display: "flex", flexDirection: "column", gap: "12px" } }, [
      el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" } }, [
        el("h2", { style: { fontSize: "17px" } }, [`Repositori GitHub Terkurasi (${data.repos.length})`]),
        el("div", { class: "tabs" }, catBtns),
      ]),
      repoGrid,
    ])
  );
}
