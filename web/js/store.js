// @ts-check
/** Lightweight decoupled Pub/Sub state stores (App state vs 60fps Replay state). */

/**
 * @template T
 * @param {T} initialState
 */
export function createStore(initialState) {
  /** @type {T} */
  let state = initialState;
  /** @type {Set<(s: T) => void>} */
  const listeners = new Set();

  return {
    getState: () => state,
    /** @param {Partial<T> | ((prev: T) => Partial<T>)} patch */
    setState(patch) {
      const next = typeof patch === "function" ? patch(state) : patch;
      state = { ...state, ...next };
      for (const fn of listeners) fn(state);
    },
    /** @param {(s: T) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const savedTheme = (() => {
  try { return localStorage.getItem("pitchiq_theme") || "dark"; } catch { return "dark"; }
})();

const savedCompare = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem("pitchiq_compare") || "[]");
    return Array.isArray(raw) ? raw.slice(0, 4) : [];
  } catch { return []; }
})();

const savedSeason = (() => {
  try {
    const s = localStorage.getItem("pitchiq_season");
    return s === "2026-27" ? "2026-27" : "2025-26";
  } catch { return "2025-26"; }
})();

export const appStore = createStore({
  theme: savedTheme,
  season: savedSeason, // "2025-26" | "2026-27"
  storageMode: "detecting", // "sqlite" | "json-api" | "static-json"
  compareIds: /** @type {string[]} */ (savedCompare),
  activeRoute: "overview",
});

/** @param {"2025-26" | "2026-27"} season */
export function setActiveSeason(season) {
  const next = season === "2026-27" ? "2026-27" : "2025-26";
  try { localStorage.setItem("pitchiq_season", next); } catch {}
  appStore.setState({ season: next });
}

export function toggleComparePlayer(playerId) {
  const cur = appStore.getState().compareIds;
  let next;
  if (cur.includes(playerId)) {
    next = cur.filter((id) => id !== playerId);
  } else if (cur.length >= 4) {
    next = [...cur.slice(1), playerId];
  } else {
    next = [...cur, playerId];
  }
  try { localStorage.setItem("pitchiq_compare", JSON.stringify(next)); } catch {}
  appStore.setState({ compareIds: next });
}

export function clearComparePlayers() {
  try { localStorage.setItem("pitchiq_compare", "[]"); } catch {}
  appStore.setState({ compareIds: [] });
}

/** High-frequency match replay store — Canvas subscribes outside DOM rendering. */
export const replayStore = createStore({
  matchId: "ucl-final-psg-ars",
  timeSec: 0,
  durationSec: 7500,
  isPlaying: false,
  speed: 10,
  overlays: {
    trail: true,
    passNet: true,
    voronoi: false,
    zones: true,
    names: true,
  },
});
