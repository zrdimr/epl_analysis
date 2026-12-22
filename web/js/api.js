// @ts-check
/** API client with automatic fallback from FastAPI (/api/v1/*) to static JSON slices. */

import { appStore } from "./store.js";

/** @type {Map<string, any>} */
const cache = new Map();
/** In-browser ACTUAL tracking overrides (seamless fallback when server isn't restarted or static mode). */
/** @type {Map<string, { keyframes: any[], source_label: string, saved_at: string }>} */
const localTrackingMemory = new Map();
/** @type {boolean | null} */
let apiAvailable = null;

export function clearApiCache() {
  cache.clear();
}

/**
 * Persist extracted ACTUAL keyframes in browser memory + sessionStorage so Match Replay 2D
 * plays them immediately even without server restart or in zero-install static mode.
 * @param {string} matchId
 * @param {string} season
 * @param {any[]} keyframes
 * @param {string} sourceLabel
 */
export function saveLocalTrackingOverride(matchId, season, keyframes, sourceLabel) {
  const key = `${season}:${matchId}`;
  const rec = { keyframes, source_label: sourceLabel, saved_at: new Date().toISOString() };
  localTrackingMemory.set(key, rec);
  try {
    sessionStorage.setItem(`pitchiq_track_${key}`, JSON.stringify(rec));
  } catch {
    // sessionStorage quota exceeded -> in-memory map still works for entire session!
  }
  cache.clear();
}

/** @param {string} matchId @param {string} [season] */
export function getLocalTrackingOverride(matchId, season) {
  const s = season || currentSeason();
  const key = `${s}:${matchId}`;
  if (localTrackingMemory.has(key)) return localTrackingMemory.get(key);
  try {
    const raw = sessionStorage.getItem(`pitchiq_track_${key}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      localTrackingMemory.set(key, parsed);
      return parsed;
    }
  } catch {}
  return null;
}

/** @param {string} matchId @param {string} [season] */
export function clearLocalTrackingOverride(matchId, season) {
  const s = season || currentSeason();
  const key = `${s}:${matchId}`;
  localTrackingMemory.delete(key);
  try { sessionStorage.removeItem(`pitchiq_track_${key}`); } catch {}
  cache.clear();
}

async function detectBackend() {
  if (apiAvailable !== null) return apiAvailable;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1400);
    const res = await fetch("/api/v1/health", { signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) {
      const json = await res.json();
      apiAvailable = true;
      appStore.setState({ storageMode: json.storage_mode === "sqlite" ? "sqlite" : "json-api" });
      return true;
    }
  } catch {
    // Running statically (e.g. `python -m http.server --directory web`)
  }
  apiAvailable = false;
  appStore.setState({ storageMode: "static-json" });
  return false;
}

function currentSeason() {
  return appStore.getState().season || "2025-26";
}

/** @param {string} key */
async function loadStatic(key) {
  const season = currentSeason();
  const basePath = season === "2025-26" ? "./data/v1" : `./data/v1/${season}`;
  const cacheKey = `static:${season}:${key}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const res = await fetch(`${basePath}/${key}.json`);
  if (!res.ok) throw new Error(`Gagal memuat ${basePath}/${key}.json (${res.status})`);
  const data = await res.json();
  cache.set(cacheKey, data);
  return data;
}

/** @param {string} path */
async function loadApi(path) {
  const season = currentSeason();
  const sep = path.includes("?") ? "&" : "?";
  const url = `/api/v1${path}${sep}season=${encodeURIComponent(season)}`;
  const cacheKey = `api:${season}:${path}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API error ${res.status} pada ${path}`);
  const data = await res.json();
  cache.set(cacheKey, data);
  return data;
}

export async function initApi() {
  return detectBackend();
}

export async function getOverview() {
  return (await detectBackend()) ? loadApi("/overview") : loadStatic("overview");
}

export async function getCompetitionsData() {
  if (await detectBackend()) {
    const [comps, epl, ucl] = await Promise.all([
      loadApi("/competitions"),
      loadApi("/competitions/epl/standings"),
      loadApi("/competitions/ucl/standings"),
    ]);
    return {
      competitions: comps.competitions,
      epl_standings: epl.standings,
      ucl_standings: ucl.standings,
      ucl_knockout: ucl.knockout || [],
    };
  }
  return loadStatic("competitions");
}

export async function getArsenalWarRoom() {
  return (await detectBackend()) ? loadApi("/arsenal/war-room") : loadStatic("arsenal");
}

export async function getForensics() {
  return (await detectBackend()) ? loadApi("/forensics") : loadStatic("forensics");
}

export async function getMatches() {
  let list;
  if (await detectBackend()) {
    const res = await loadApi("/matches");
    list = res.matches;
  } else {
    const raw = await loadStatic("matches");
    list = raw.matches;
  }
  const s = currentSeason();
  return list.map((m) => {
    const ov = getLocalTrackingOverride(m.match_id, s);
    return ov ? { ...m, tracking_tier: "ACTUAL", keyframe_count: ov.keyframes.length } : m;
  });
}

/** @param {string} matchId */
export async function getMatchDetail(matchId) {
  let detail;
  if (await detectBackend()) detail = await loadApi(`/matches/${encodeURIComponent(matchId)}`);
  else {
    const raw = await loadStatic("matches");
    detail = raw.matches.find((m) => m.match_id === matchId) || raw.matches[0];
  }
  const ov = getLocalTrackingOverride(matchId, currentSeason());
  if (ov && detail) {
    return {
      ...detail,
      tracking_tier: "ACTUAL",
      keyframes: ov.keyframes,
      provenance_note: `TRACKING VIDEO AKTUAL (${ov.keyframes.length} keyframes · ${ov.source_label}). Koordinat 2D + kecepatan lari & bola hasil ekstraksi video realtime.`,
    };
  }
  return detail;
}

export async function getPlayersDataset() {
  if (await detectBackend()) return loadApi("/players?limit=3000");
  return loadStatic("players");
}

/** @param {string} playerId */
export async function getPlayerProfile(playerId) {
  if (await detectBackend()) return loadApi(`/players/${encodeURIComponent(playerId)}`);
  const data = await loadStatic("players");
  const splits = data.players.filter((p) => p.canonical_player_id === playerId);
  if (!splits.length) return null;
  const profile = splits.find((p) => p.competition_id === "all") || splits[0];
  return { profile, splits, kpi_definitions: data.kpi_definitions };
}

export async function getHighlightsAndRepos() {
  if (await detectBackend()) {
    const [hl, rp, mt] = await Promise.all([
      loadApi("/highlights"),
      loadApi("/repos"),
      loadApi("/methodology"),
    ]);
    return {
      highlights: hl.highlights,
      repos: rp.repos,
      provenance_tiers: mt.provenance_tiers,
      kpi_glossary: mt.kpi_glossary,
      limitations: mt.limitations,
    };
  }
  return loadStatic("highlights_repos");
}
