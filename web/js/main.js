// @ts-check
/** Main entry point for PitchIQ 25/26 Zero-Build Vanilla JS SPA. */

import { getCompetitionsData, getMatches, getPlayersDataset, initApi } from "./api.js";
import { buildFullMatchCatalog } from "./lib/scheduleEngine.js";
import { clearEl, el } from "./format.js";
import { navigate, parseHash } from "./router.js";
import { appStore, clearComparePlayers, setActiveSeason } from "./store.js";
import { renderArsenalView } from "./views/arsenal.js";
import { renderCompareView } from "./views/compare.js";
import { renderCompetitionsView } from "./views/competitions.js";
import { renderForensicsView } from "./views/forensics.js";
import { renderHighlightsView } from "./views/highlights.js";
import { renderMatchReplayView } from "./views/matchReplay.js";
import { renderMethodologyView } from "./views/methodology.js";
import { renderOverviewView } from "./views/overview.js";
import { renderPlayersView } from "./views/players.js";
import { renderVideoTrackerView } from "./views/videoTracker.js";

/** @type {Record<string, (c: HTMLElement, p: URLSearchParams) => Promise<void | (() => void)>>} */
const ROUTES = {
  overview: renderOverviewView,
  arsenal: renderArsenalView,
  competitions: renderCompetitionsView,
  forensics: renderForensicsView,
  replay: renderMatchReplayView,
  tracker: renderVideoTrackerView,
  players: renderPlayersView,
  compare: renderCompareView,
  highlights: renderHighlightsView,
  methodology: renderMethodologyView,
};

/** @type {null | (() => void)} */
let activeCleanup = null;

async function renderCurrentRoute() {
  const view = document.getElementById("appView");
  if (!view) return;
  const { route, params } = parseHash();
  const key = ROUTES[route] ? route : "overview";

  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }

  appStore.setState({ activeRoute: key });
  document.querySelectorAll(".nav-item").forEach((a) => {
    a.classList.toggle("active", a.getAttribute("data-route") === key);
  });
  closeMobileNav();

  clearEl(view);
  view.appendChild(el("div", { class: "loading-skeleton" }, ["Memuat modul analisis…"]));
  try {
    const cleanup = await ROUTES[key](view, params);
    if (typeof cleanup === "function") activeCleanup = cleanup;
    view.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  } catch (err) {
    clearEl(view);
    view.appendChild(
      el("div", { class: "card", style: { borderColor: "var(--waste)" } }, [
        el("h2", { style: { color: "var(--waste)", marginBottom: "8px" } }, ["Gagal memuat tampilan"]),
        el("p", { class: "muted" }, [String(err?.message || err)]),
        el("p", { class: "dim", style: { marginTop: "8px", fontSize: "12px" } }, [
          "Pastikan aplikasi dijalankan lewat server HTTP (`python run.py` atau `python -m http.server 8000 --directory web`), bukan membuka index.html via file://.",
        ]),
      ])
    );
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try { localStorage.setItem("pitchiq_theme", theme); } catch {}
}

let sidebarResizeTimer = 0;

function getSavedSidebarCollapsed() {
  try { return localStorage.getItem("pitchiq_sidebar_collapsed") === "1"; } catch { return false; }
}

function applySidebarCollapsed(collapsed, persist = false) {
  const shell = document.getElementById("appShell") || document.querySelector(".app-shell");
  const btn = document.getElementById("btnToggleSidebar");
  if (shell) shell.classList.toggle("sidebar-collapsed", collapsed);
  if (btn) {
    btn.setAttribute("aria-expanded", String(!collapsed));
    btn.setAttribute("title", collapsed ? "Expand menu kiri (Ctrl+B)" : "Collapse menu kiri (Ctrl+B)");
  }
  if (persist) {
    try { localStorage.setItem("pitchiq_sidebar_collapsed", collapsed ? "1" : "0"); } catch {}
  }
  clearTimeout(sidebarResizeTimer);
  sidebarResizeTimer = window.setTimeout(() => {
    window.dispatchEvent(new Event("resize"));
  }, 220);
}

function toggleSidebarCollapsed() {
  const shell = document.getElementById("appShell") || document.querySelector(".app-shell");
  const next = !shell?.classList.contains("sidebar-collapsed");
  applySidebarCollapsed(next, true);
}

function closeMobileNav() {
  document.getElementById("sidebar")?.classList.remove("open");
  document.getElementById("sidebarBackdrop")?.classList.remove("open");
}

function syncCompareUI(state) {
  const count = state.compareIds.length;
  const navPill = document.getElementById("compareNavCount");
  const tray = document.getElementById("compareTray");
  const trayText = document.getElementById("compareTrayText");
  if (navPill) {
    navPill.hidden = count === 0;
    navPill.textContent = String(count);
  }
  if (tray && trayText) {
    tray.hidden = count === 0 || state.activeRoute === "compare";
    trayText.textContent = `${count} pemain dipilih untuk perbandingan`;
  }
}

function syncStorageStatus(state) {
  const dot = document.getElementById("storageDot");
  const lbl = document.getElementById("storageLabel");
  if (!dot || !lbl) return;
  if (state.storageMode === "sqlite") {
    dot.classList.add("online");
    lbl.textContent = "FastAPI + SQLite Aktif";
  } else if (state.storageMode === "json-api") {
    dot.classList.add("online");
    lbl.textContent = "FastAPI + JSON Slice Aktif";
  } else if (state.storageMode === "static-json") {
    dot.classList.remove("online");
    lbl.textContent = "Mode Statis JSON (Offline)";
  }
  dot.setAttribute("title", lbl.textContent || "");
}

function syncSeasonUI(state) {
  const is2627 = state.season === "2026-27";
  const brandSeason = document.getElementById("brandSeason");
  const focusBadge = document.getElementById("arsenalFocusBadge");
  const arsPill = document.getElementById("arsenalNavCount");
  if (brandSeason) brandSeason.textContent = is2627 ? "26/27" : "25/26";
  if (focusBadge) {
    focusBadge.textContent = is2627
      ? "Arsenal 26/27: CS 🏆 · EPL · UCL · EFL · FA"
      : "Arsenal 25/26: EPL 🏆 · UCL · EFL · FA";
  }
  if (arsPill) arsPill.textContent = is2627 ? "5" : "4";
  document.querySelectorAll("#seasonSwitcher .tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-season") === state.season);
  });
}

async function openCommandSearch() {
  const overlay = document.getElementById("modalOverlay");
  const panel = document.getElementById("modalPanel");
  if (!overlay || !panel) return;

  const [playersData, verifiedMatches, compData] = await Promise.all([
    getPlayersDataset(),
    getMatches(),
    getCompetitionsData(),
  ]);
  const matches = buildFullMatchCatalog(appStore.getState().season || "2025-26", compData, verifiedMatches);
  const uniquePlayers = Array.from(
    new Map((playersData.players || []).map((p) => [p.canonical_player_id, p])).values()
  );

  const input = /** @type {HTMLInputElement} */ (el("input", {
    class: "input",
    type: "search",
    placeholder: "Ketik nama pemain, klub, atau laga…",
    style: { width: "100%", fontSize: "15px", padding: "11px 14px" },
  }));
  const results = el("div", { style: { display: "flex", flexDirection: "column", gap: "6px", marginTop: "12px", maxHeight: "360px", overflowY: "auto" } });

  const renderMatches = () => {
    const q = input.value.trim().toLowerCase();
    clearEl(results);
    const hitPlayers = uniquePlayers
      .filter((p) => !q || `${p.display_name} ${p.team_name}`.toLowerCase().includes(q))
      .slice(0, 6);
    const hitMatches = matches
      .filter((m) => !q || `${m.home_team} ${m.away_team} ${m.stage} ${m.competition_name}`.toLowerCase().includes(q))
      .slice(0, 5);

    if (!hitPlayers.length && !hitMatches.length) {
      results.appendChild(el("div", { class: "empty-state" }, ["Tidak ada hasil."]));
      return;
    }

    for (const m of hitMatches) {
      results.appendChild(
        el("button", {
          type: "button",
          class: "btn",
          style: { justifyContent: "space-between", width: "100%" },
          onclick: () => {
            overlay.hidden = true;
            navigate("replay", { match: m.match_id });
          },
        }, [
          `▶ ${m.home_short} ${m.home_score}–${m.away_score} ${m.away_short} (${m.stage})`,
          el("span", { class: "dim mono" }, [m.competition_id.toUpperCase()]),
        ])
      );
    }

    for (const p of hitPlayers) {
      results.appendChild(
        el("button", {
          type: "button",
          class: "btn",
          style: { justifyContent: "space-between", width: "100%" },
          onclick: () => {
            overlay.hidden = true;
            navigate("players", { pos: p.primary_position, q: p.display_name });
          },
        }, [
          `👤 ${p.display_name} — ${p.team_name}`,
          el("span", { class: "dim mono" }, [p.primary_position]),
        ])
      );
    }
  };

  clearEl(panel);
  panel.appendChild(
    el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" } }, [
      el("strong", { style: { fontSize: "15px" } }, ["Pencarian Cepat (Ctrl+K)"]),
      el("button", { class: "icon-btn", type: "button", onclick: () => { overlay.hidden = true; } }, ["✕"]),
    ])
  );
  panel.append(input, results);
  input.addEventListener("input", renderMatches);
  renderMatches();
  overlay.hidden = false;
  setTimeout(() => input.focus(), 30);
}

async function bootstrap() {
  applyTheme(appStore.getState().theme);
  applySidebarCollapsed(getSavedSidebarCollapsed(), false);
  appStore.subscribe((st) => {
    syncCompareUI(st);
    syncStorageStatus(st);
    syncSeasonUI(st);
  });

  document.querySelectorAll("#seasonSwitcher .tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = /** @type {"2025-26"|"2026-27"} */ (btn.getAttribute("data-season") || "2025-26");
      if (next !== appStore.getState().season) {
        setActiveSeason(next);
        // Reset match query param when switching season so replay loads a valid match
        const { route } = parseHash();
        if (route === "replay") navigate("replay");
        else renderCurrentRoute();
      }
    });
  });

  document.getElementById("btnThemeToggle")?.addEventListener("click", () => {
    const next = appStore.getState().theme === "dark" ? "light" : "dark";
    applyTheme(next);
    appStore.setState({ theme: next });
  });

  document.getElementById("btnOpenNav")?.addEventListener("click", () => {
    document.getElementById("sidebar")?.classList.add("open");
    document.getElementById("sidebarBackdrop")?.classList.add("open");
  });
  document.getElementById("btnToggleSidebar")?.addEventListener("click", toggleSidebarCollapsed);
  document.getElementById("brandMarkToggle")?.addEventListener("click", () => {
    if (window.innerWidth > 900) toggleSidebarCollapsed();
  });
  document.getElementById("btnCloseNav")?.addEventListener("click", closeMobileNav);
  document.getElementById("sidebarBackdrop")?.addEventListener("click", closeMobileNav);
  document.getElementById("btnClearCompare")?.addEventListener("click", clearComparePlayers);
  document.getElementById("btnCmdSearch")?.addEventListener("click", openCommandSearch);

  document.getElementById("modalOverlay")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) e.currentTarget.hidden = true;
  });

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openCommandSearch();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
      if (window.innerWidth > 900) {
        e.preventDefault();
        toggleSidebarCollapsed();
      }
    } else if (e.key === "Escape") {
      const overlay = document.getElementById("modalOverlay");
      if (overlay) overlay.hidden = true;
      closeMobileNav();
    }
  });

  window.addEventListener("hashchange", renderCurrentRoute);

  await initApi();
  syncCompareUI(appStore.getState());
  syncStorageStatus(appStore.getState());
  syncSeasonUI(appStore.getState());
  await renderCurrentRoute();
}

bootstrap();
