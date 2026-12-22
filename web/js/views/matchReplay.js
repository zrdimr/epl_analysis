// @ts-check
/** Interactive 2D Match Simulation & Trackbar Replay Engine (HTML5 Canvas 60fps). */

import { clearLocalTrackingOverride, getCompetitionsData, getLocalTrackingOverride, getMatchDetail, getMatches } from "../api.js";
import { causeLabel, clearEl, compBadge, el, fmtClock, fmtNum, qualityBadge, safeUrl } from "../format.js";
import {
  ROLE_META,
  TACTICAL_ROLES,
  computeMatchAnalytics,
  findBallCarrier,
  getCumulativePossession,
  nameMatches,
  normalizeRole,
} from "../lib/matchAnalytics.js";
import { buildFullMatchCatalog, ensureMatchEvents } from "../lib/scheduleEngine.js";
import { navigate } from "../router.js";
import { appStore, replayStore } from "../store.js";

const PITCH_L = 105;
const PITCH_W = 68;

/** Base formations (normalized attacking left->right for home, mirrored for away). */
const FORMATIONS = {
  "4-3-3": [
    [6, 34, "GK", 1],
    [22, 11, "LB", 3], [20, 26, "LCB", 6], [20, 42, "RCB", 2], [22, 57, "RB", 12],
    [38, 34, "DM", 36], [42, 20, "LCM", 41], [42, 48, "RCM", 8],
    [58, 13, "LW", 11], [62, 34, "ST", 14], [58, 55, "RW", 7],
  ],
  "4-2-3-1": [
    [6, 34, "GK", 1],
    [21, 10, "LB", 3], [19, 26, "LCB", 4], [19, 42, "RCB", 5], [21, 58, "RB", 2],
    [34, 26, "DM", 6], [34, 42, "DM", 16],
    [49, 14, "LW", 11], [50, 34, "AM", 10], [49, 54, "RW", 7],
    [63, 34, "ST", 9],
  ],
  "4-4-2": [
    [6, 34, "GK", 1],
    [20, 11, "LB", 3], [18, 26, "LCB", 4], [18, 42, "RCB", 5], [20, 57, "RB", 2],
    [39, 11, "LM", 11], [38, 27, "CM", 8], [38, 41, "CM", 6], [39, 57, "RM", 7],
    [57, 25, "ST", 9], [57, 43, "ST", 10],
  ],
  "5-4-1": [
    [6, 34, "GK", 1],
    [18, 9, "LWB", 3], [15, 22, "LCB", 4], [14, 34, "CB", 5], [15, 46, "RCB", 6], [18, 59, "RWB", 2],
    [32, 13, "LM", 11], [31, 27, "CM", 8], [31, 41, "CM", 16], [32, 55, "RM", 7],
    [52, 34, "ST", 9],
  ],
  "5-3-2": [
    [6, 34, "GK", 1],
    [19, 9, "LWB", 3], [16, 22, "LCB", 4], [15, 34, "CB", 5], [16, 46, "RCB", 6], [19, 59, "RWB", 2],
    [34, 21, "CM", 8], [33, 34, "DM", 6], [34, 47, "CM", 16],
    [53, 25, "ST", 9], [53, 43, "ST", 10],
  ],
  "3-4-2-1": [
    [6, 34, "GK", 1],
    [18, 19, "LCB", 6], [16, 34, "CB", 4], [18, 49, "RCB", 5],
    [35, 9, "LWB", 3], [35, 27, "CM", 8], [35, 41, "CM", 18], [35, 59, "RWB", 2],
    [49, 23, "AM", 10], [49, 45, "AM", 7],
    [61, 34, "ST", 9],
  ],
};

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/** Deterministic pseudo-random wave so scrubber position is always repeatable. */
function drift(seed, t) {
  return Math.sin(t * 0.045 + seed * 1.7) * 2.2 + Math.cos(t * 0.019 + seed * 2.9) * 1.5;
}

const ADMIN_EVENT_TYPES = new Set(["SUB", "YELLOW_CARD", "RED_CARD", "CARD", "VAR", "INJURY"]);

/**
 * Precompute O(log E) timeline indices once per match so 60fps rendering & analytics stay ultra-fast.
 * @param {any} match
 */
function buildReplayIndex(match) {
  const allEvents = (match.events || []).slice().sort((a, b) => a.match_second - b.match_second);
  let hs = 0;
  let as_ = 0;
  let hxg = 0;
  let axg = 0;
  /** @type {Array<{ t: number, ev: any, homeScore: number, awayScore: number, homeXg: number, awayXg: number }>} */
  const cum = [];
  /** @type {any[]} */
  const playEvents = [];
  /** @type {any[]} */
  const subEvents = [];

  for (const ev of allEvents) {
    if (ev.event_type === "GOAL") {
      if (ev.team_side === "home") hs++;
      else if (ev.team_side === "away") as_++;
    }
    if (ev.xg) {
      if (ev.team_side === "home") hxg += ev.xg;
      else if (ev.team_side === "away") axg += ev.xg;
    }
    cum.push({ t: ev.match_second, ev, homeScore: hs, awayScore: as_, homeXg: hxg, awayXg: axg });
    if (ev.event_type === "SUB" && ev.player_in && ev.player_out) subEvents.push(ev);
    if (!ADMIN_EVENT_TYPES.has(ev.event_type)) playEvents.push(ev);
  }
  if (!playEvents.length) {
    playEvents.push({ match_second: 0, x: 52.5, y: 34, team_side: "home", event_type: "KICKOFF", phase: "OPEN_PLAY" });
  }
  return { allEvents, cum, playEvents, subEvents };
}

/** Binary search for last item with key(item) <= t. */
function findLastAtOrBefore(arr, t, getT) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (getT(arr[mid]) <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Compute simulated ball coordinates, tactical phase, possession chain, cumulative xG, score & momentum at `timeSec`.
 */
function sampleMatchState(match, timeSec, index) {
  const idx = index || buildReplayIndex(match);
  const { cum, playEvents } = idx;

  // 1. Exact cumulative score, xG, and latest sidebar event via O(log E) binary search
  const ci = findLastAtOrBefore(cum, timeSec, (c) => c.t);
  const cHit = ci >= 0 ? cum[ci] : null;
  const activeEvent = cHit ? cHit.ev : playEvents[0];
  const homeScore = cHit ? cHit.homeScore : 0;
  const awayScore = cHit ? cHit.awayScore : 0;
  const homeXg = cHit ? cHit.homeXg : 0;
  const awayXg = cHit ? cHit.awayXg : 0;

  // 2. Gameplay-only event bracket (excludes SUB/CARD/VAR so ball never drifts to touchline bench!)
  const pi = findLastAtOrBefore(playEvents, timeSec, (e) => e.match_second);
  const prev = pi >= 0 ? playEvents[pi] : playEvents[0];
  const next = pi + 1 < playEvents.length ? playEvents[pi + 1] : prev;

  const span = Math.max(1, next.match_second - prev.match_second);
  const localT = clamp((timeSec - prev.match_second) / span, 0, 1);

  const sincePrev = timeSec - prev.match_second;
  const untilNext = next.match_second - timeSec;
  const hasPrevArc = prev.end_x !== undefined && prev.end_x !== null && sincePrev >= 0 && sincePrev <= 14;
  const inPostGoalRestart = prev.event_type === "GOAL" && sincePrev > 14 && sincePrev <= 26 && (untilNext > 12 || next === prev);
  const inHalfTimeRestart = timeSec >= 2701 && timeSec <= 2716 && !(prev.event_type === "GOAL" && sincePrev <= 14);
  const inKickoffRestart = timeSec < 14 || inPostGoalRestart || inHalfTimeRestart;

  const hasNextAssist = next !== prev
    && next.event_type === "GOAL"
    && next.assist_x !== undefined && next.assist_x !== null
    && next.assist_y !== undefined && next.assist_y !== null
    && untilNext > 0 && untilNext <= 10;

  const baseHomePoss = clamp((match.home_possession || 50) / 100, 0.25, 0.75);
  let bx = 52.5;
  let by = 34;
  let bz = 0;
  let ballLine = null;
  let pulse = 0;
  let assistPhase = false;
  let phaseEvent = prev;
  let focusWeight = 0;
  let eventBadge = null;
  let poss = "home";
  let tacticalPhase = "OPEN PLAY · BUILD-UP";

  if (hasNextAssist) {
    // Phase 1: Assister delivers cross/pass into the scorer's finish coordinate (score stays unchanged!)
    assistPhase = true;
    phaseEvent = next;
    focusWeight = 1;
    poss = next.team_side === "away" ? "away" : "home";
    const passT = easeInOut(clamp(1 - untilNext / 10, 0, 1));
    bx = lerp(next.assist_x, next.x, passT);
    by = lerp(next.assist_y, next.y, passT);
    const isAerial = next.shot_type === "HEADER";
    bz = Math.sin(passT * Math.PI) * (isAerial ? 1.15 : 0.32);
    ballLine = { x1: next.assist_x, y1: next.assist_y, x2: next.x, y2: next.y, type: "ASSIST" };
    tacticalPhase = isAerial ? "FINAL-3RD CROSS" : "KEY PASS BUILD-UP";
    eventBadge = {
      x: lerp(next.assist_x, next.x, 0.5),
      y: lerp(next.assist_y, next.y, 0.5) - 3.5,
      text: `${isAerial ? "CROSS" : "PASS"} · ${next.assist_name || "Assist"}`,
      color: "#FACC15",
    };
  } else if (hasPrevArc) {
    // Phase 2: Shot / diving header / finish flight into the net
    phaseEvent = prev;
    focusWeight = sincePrev <= 9 ? 1 : easeInOut(clamp(1 - (sincePrev - 9) / 5, 0, 1));
    poss = prev.team_side === "away" ? "away" : "home";
    const shotT = easeInOut(clamp(sincePrev / 10, 0, 1));
    bx = lerp(prev.x, prev.end_x, shotT);
    by = lerp(prev.y, prev.end_y ?? prev.y, shotT);
    bz = Math.sin(shotT * Math.PI) * (prev.event_type === "SET_PIECE" || prev.shot_type === "HEADER" ? 0.9 : 0.55);
    ballLine = { x1: prev.x, y1: prev.y, x2: prev.end_x, y2: prev.end_y ?? prev.y, type: prev.event_type };
    pulse = clamp(1 - sincePrev / 14, 0, 1);
    if (prev.event_type === "GOAL") {
      tacticalPhase = prev.phase === "PENALTY" ? "PENALTY GOAL" : "GOAL FINISH";
      const stLabel = prev.shot_type === "HEADER" ? "DIVING HEADER"
        : prev.shot_type === "CURLER" ? "CURLER"
        : prev.shot_type === "CLOSE_RANGE" ? "CLOSE RANGE"
        : prev.shot_type === "PENALTY" ? "PENALTY"
        : "GOL!";
      eventBadge = {
        x: clamp(prev.x, 12, 93),
        y: clamp(prev.y - 4.2, 5, 62),
        text: `${stLabel} · ${prev.player_name || ""}`.trim(),
        color: "#10B981",
      };
    } else if (prev.event_type === "CORNER" || prev.event_type === "SET_PIECE") {
      tacticalPhase = "CORNER SET-PIECE";
    } else if (prev.event_type === "SAVE") {
      tacticalPhase = "GK SAVE";
    } else {
      tacticalPhase = "SHOT / CHANCE";
    }
  } else if (inKickoffRestart) {
    // Clean centre-spot kickoff at 0', 45', or right after a goal (conceding side kicks off!)
    const kickSide = inPostGoalRestart
      ? (prev.team_side === "home" ? "away" : "home")
      : inHalfTimeRestart
        ? "away"
        : "home";
    poss = kickSide;
    const prog = timeSec < 14
      ? clamp(timeSec / 14, 0, 1)
      : inHalfTimeRestart
        ? clamp((timeSec - 2701) / 15, 0, 1)
        : clamp((sincePrev - 14) / 12, 0, 1);
    const backX = kickSide === "home" ? 41.5 : 63.5;
    bx = lerp(52.5, backX, easeInOut(Math.max(0, (prog - 0.35) / 0.65)));
    by = 34 + Math.sin(prog * Math.PI) * (kickSide === "home" ? -4 : 4);
    bz = 0;
    tacticalPhase = timeSec < 14 ? "KICKOFF" : inHalfTimeRestart ? "2ND HALF KICKOFF" : "POST-GOAL RESTART";
  } else {
    // Possession-chain model between gameplay events (never naively tied to bx > 52.5!)
    const prevExitSide =
      prev.event_type === "GOAL" || prev.event_type === "SAVE" || prev.event_type === "SHOT_OFF" || prev.event_type === "BIG_CHANCE_MISS"
        ? (prev.team_side === "home" ? "away" : "home")
        : (prev.team_side === "away" ? "away" : "home");
    const nextSide = next.team_side === "away" ? "away" : next.team_side === "home" ? "home" : prevExitSide;

    if (localT < 0.25) {
      poss = prevExitSide;
    } else if (localT > 0.58) {
      poss = nextSide;
    } else {
      // Deterministic midfield battle calibrated to match.home_possession
      const osc = 0.5 + 0.5 * Math.sin(timeSec * 0.023 + (match.home_score || 0) * 1.3);
      poss = osc < baseHomePoss ? "home" : "away";
    }

    // Smooth lead-in approaching a shot/goal so scorer & assister sprint into position before the cross
    if (
      next !== prev
      && ["GOAL", "SAVE", "BIG_CHANCE_MISS", "SHOT", "SHOT_OFF", "BLOCKED_SHOT"].includes(next.event_type)
      && untilNext > 0 && untilNext <= 22
    ) {
      phaseEvent = next;
      poss = nextSide;
      focusWeight = easeInOut(clamp(1 - (untilNext - 10) / 12, 0, 1));
      tacticalPhase = "FINAL-3RD ENTRY";
    } else if (next !== prev && (next.phase === "PENALTY" || next.event_type === "PENALTY") && untilNext <= 8) {
      phaseEvent = next;
      poss = nextSide;
      tacticalPhase = "PENALTY SETUP";
    }

    // Realistic buildup ball path: starts from restart/prev anchor, circulates laterally, enters next target
    const startX = prev.event_type === "GOAL" ? 52.5 : prev.x;
    const startY = prev.event_type === "GOAL" ? 34.0 : prev.y;
    const targetX = next.assist_x != null && next.event_type === "GOAL" ? next.assist_x : next.x;
    const targetY = next.assist_y != null && next.event_type === "GOAL" ? next.assist_y : next.y;
    const pT = easeInOut(localT);
    const midEnv = Math.sin(localT * Math.PI);
    const possBiasX = poss === "home" ? 8.5 : -8.5;
    const waveX = Math.sin(timeSec * 0.055) * 9.5 + Math.cos(timeSec * 0.024) * 5.5 + possBiasX;
    const waveY = Math.cos(timeSec * 0.052) * 15 + Math.sin(timeSec * 0.029) * 6;
    bx = clamp(lerp(startX, targetX, pT) + waveX * midEnv, 5, 100);
    by = clamp(lerp(startY, targetY, pT) + waveY * midEnv, 4, 64);
    bz = 0;
    if (tacticalPhase === "OPEN PLAY · BUILD-UP") {
      tacticalPhase = (poss === "home" && bx > 68) || (poss === "away" && bx < 37)
        ? "FINAL-3RD PRESSURE"
        : "OPEN PLAY · BUILD-UP";
    }
  }

  const mom = clamp(
    (baseHomePoss * 100)
    + (poss === "home" ? 7 : -7)
    + ((bx - 52.5) * 0.32)
    + Math.sin(timeSec * 0.012) * 6,
    15,
    85
  );

  const period =
    timeSec <= 2700 ? "1st Half" :
    timeSec <= 5400 ? "2nd Half" :
    timeSec <= 6300 ? "ET 1" :
    timeSec <= 7200 ? "ET 2" : "Penalties";

  return {
    bx, by, bz, ballLine, pulse, activeEvent, phaseEvent, assistPhase, focusWeight,
    eventBadge, inKickoffRestart, tacticalPhase, homeScore, awayScore, homeXg, awayXg, poss, mom, period,
  };
}

/**
 * Credible public optical/broadcast tracking & data-licensing reference list.
 */
const CREDIBLE_TRACKING_SOURCES = [
  {
    name: "Second Spectrum / Genius Sports (EPL Official)",
    type: "PROPRIETARY",
    note: "Penyedia tracking optik & skeletal 25Hz resmi Premier League (via Football DataCo). Tidak terbuka untuk publik.",
    url: "https://www.geniussports.com",
  },
  {
    name: "SkillCorner Open Data (10Hz Broadcast Tracking)",
    type: "OPEN DATA",
    note: "Koordinat pemain & bola 10Hz gratis untuk riset/analisis dari video siaran.",
    url: "https://github.com/SkillCorner/opendata",
  },
  {
    name: "Metrica Sports Sample Data (25Hz Optical)",
    type: "OPEN DATA",
    note: "Standar emas publik koordinat 22 pemain 25Hz + event sinkron (bisa diimpor via pipeline/import_real_tracking.py).",
    url: "https://github.com/metrica-sports/sample-data",
  },
  {
    name: "StatsBomb Open Data + 360 Freeze-Frames",
    type: "OPEN DATA",
    note: "Data event teranotasi manusia & koordinat pemain terlihat di sekitar bola pada tiap aksi.",
    url: "https://github.com/statsbomb/open-data",
  },
  {
    name: "Hugging Face: peggy44/PremierLeague25-26",
    type: "CC BY-NC 4.0",
    note: "Sampel broadcast tracking SkillCorner EPL 25/26 khusus riset & edukasi non-komersial.",
    url: "https://huggingface.co/datasets/peggy44/PremierLeague25-26",
  },
  {
    name: "PySport / kloppy & SoccerNet GameState",
    type: "OPEN TOOLKIT",
    note: "Standardisasi tracking multi-provider & rekonstruksi koordinat 2D dari video broadcast.",
    url: "https://github.com/PySport/kloppy",
  },
];

/**
 * Sample REAL 10Hz/25Hz tracking keyframes if present on `match.keyframes` (Tier A ACTUAL).
 */
function sampleActualKeyframes(match, timeSec) {
  const frames = match.keyframes;
  if (!frames || frames.length < 2) return null;
  // Binary search enclosing frames
  let lo = 0;
  let hi = frames.length - 1;
  if (timeSec <= frames[0].t) {
    const f = frames[0];
    return { bx: f.ball_x, by: f.ball_y, bz: f.ball_z || 0, ballSpeedKmh: f.ball_speed_kmh ?? 0, poss: f.possession || "home", players: f.players };
  }
  if (timeSec >= frames[hi].t) {
    const f = frames[hi];
    return { bx: f.ball_x, by: f.ball_y, bz: f.ball_z || 0, ballSpeedKmh: f.ball_speed_kmh ?? 0, poss: f.possession || "home", players: f.players };
  }
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= timeSec) lo = mid;
    else hi = mid;
  }
  const f0 = frames[lo];
  const f1 = frames[hi];
  const frameDt = Math.max(0.05, f1.t - f0.t);
  const alpha = clamp((timeSec - f0.t) / frameDt, 0, 1);
  const byId = new Map(f1.players.map((p) => [p.id, p]));
  const players = f0.players.map((p0) => {
    const p1 = byId.get(p0.id) || p0;
    const stepSpd = p0.speed_kmh != null ? lerp(p0.speed_kmh, p1.speed_kmh ?? p0.speed_kmh, alpha)
      : Math.min(36, (Math.hypot(p1.x - p0.x, p1.y - p0.y) / frameDt) * 3.6);
    return {
      side: p0.side,
      num: p0.num,
      role: p0.role,
      label: p0.name || p0.role,
      x: lerp(p0.x, p1.x, alpha),
      y: lerp(p0.y, p1.y, alpha),
      speed_kmh: +stepSpd.toFixed(1),
    };
  });
  const ballStepSpd = f0.ball_speed_kmh != null
    ? lerp(f0.ball_speed_kmh, f1.ball_speed_kmh ?? f0.ball_speed_kmh, alpha)
    : Math.min(135, (Math.hypot(f1.ball_x - f0.ball_x, f1.ball_y - f0.ball_y) / frameDt) * 3.6);
  return {
    bx: lerp(f0.ball_x, f1.ball_x, alpha),
    by: lerp(f0.ball_y, f1.ball_y, alpha),
    bz: lerp(f0.ball_z || 0, f1.ball_z || 0, alpha),
    ballSpeedKmh: +ballStepSpd.toFixed(1),
    poss: f0.possession || "home",
    players,
  };
}

/**
 * Phase-aware realistic tactical player positioning (when real 25Hz tracking is unavailable).
 * Models: kickoff own-half discipline, penalty spot/box rules, corner box crowding,
 * in-possession 3-2-5 width stretch vs out-of-possession 4-4-2 compact block, & pressing triggers.
 */
function computePlayers(match, sim, timeSec, subEvents) {
  const { bx, by, poss, activeEvent } = sim;
  const hasRealLineups = Boolean(match.lineups?.home?.length === 11 && match.lineups?.away?.length === 11);

  const rawHome = hasRealLineups
    ? match.lineups.home.map((p) => ({ num: p.num, role: p.role, label: p.name, fx: p.bx, fy: p.by }))
    : (FORMATIONS[match.home_formation] || FORMATIONS["4-3-3"]).map(([fx, fy, role, num]) => ({ num, role, label: role, fx, fy }));

  const rawAway = hasRealLineups
    ? match.lineups.away.map((p) => ({ num: p.num, role: p.role, label: p.name, fx: PITCH_L - p.bx, fy: p.by }))
    : (FORMATIONS[match.away_formation] || FORMATIONS["4-3-3"]).map(([fx, fy, role, num]) => ({ num, role, label: role, fx: PITCH_L - fx, fy: PITCH_W - fy }));

  const ev = sim.phaseEvent || activeEvent || {};
  const sinceEv = timeSec - (ev.match_second ?? 0);
  const inKickoff = Boolean(sim.inKickoffRestart);
  const inPenalty = !inKickoff && (ev.event_type === "PENALTY" || ev.phase === "PENALTY") && sinceEv >= -6 && sinceEv <= 22;
  const inCorner = !inKickoff && (ev.event_type === "SET_PIECE" || ev.event_type === "CORNER" || ev.phase === "CORNER") && sinceEv >= -4 && sinceEv <= 18;
  const focusW = sim.focusWeight || 0;
  const inGoalFocus = !inKickoff && !inPenalty && !inCorner && focusW > 0.02
    && ["GOAL", "SHOT", "SAVE", "BIG_CHANCE_MISS", "SHOT_OFF", "BLOCKED_SHOT"].includes(ev.event_type);

  const shiftX = (bx - 52.5) * 0.46;
  const shiftY = (by - 34) * 0.34;

  /** @type {Array<{side:string,num:number,role:string,label:string,x:number,y:number}>} */
  const out = [];

  const placeTeam = (list, side) => {
    const isHome = side === "home";
    const isAtk = poss === side;
    const attackRight = isHome;
    const isEvAtk = ev.team_side === side;
    const atkRightEv = ev.team_side === "home";
    const takerIdx = (() => {
      if (!inPenalty || !isEvAtk) return -1;
      if (ev.player_name) {
        const hit = list.findIndex((pl) => nameMatches(ev.player_name, { label: pl.label }));
        if (hit >= 0) return hit;
      }
      const cfHit = list.findIndex((pl) => pl.role === "CF" || pl.role === "ST");
      return cfHit >= 0 ? cfHit : list.length - 1;
    })();
    const scorerIdx = inGoalFocus && isEvAtk && ev.player_name
      ? list.findIndex((pl) => nameMatches(ev.player_name, { label: pl.label }))
      : -1;
    const assisterIdx = inGoalFocus && isEvAtk && ev.assist_name && ev.assist_x != null && ev.assist_y != null
      ? list.findIndex((pl) => nameMatches(ev.assist_name, { label: pl.label }))
      : -1;

    list.forEach((p, idx) => {
      const isGk = p.role === "GK";
      let px = p.fx;
      let py = p.fy;

      if (isGk) {
        if (inGoalFocus && !isEvAtk) {
          // Defending GK holds near the goal line aligned with shot origin
          px = attackRight ? 2.4 : 102.6;
          py = clamp(34 + (ev.y - 34) * 0.16, 30.2, 37.8);
        } else {
          px = attackRight ? clamp(6 + shiftX * 0.14, 2, 13) : clamp(99 + shiftX * 0.14, 92, 103);
          py = clamp(34 + (by - 34) * 0.18, 28, 40);
        }
      } else if (inKickoff) {
        // Strict own-half discipline at 0', 45', and post-goal restarts; kicker near centre spot
        const isKicker = isAtk && (/CF|ST/.test(p.role) || idx === list.length - 1);
        if (isKicker) {
          px = attackRight ? 51.6 : 53.4;
          py = 34.0;
        } else {
          px = attackRight ? Math.min(48.8, p.fx * 0.84) : Math.max(56.2, 105 - (105 - p.fx) * 0.84);
          py = p.fy;
        }
      } else if (inPenalty) {
        const homeShoots = ev.team_side === "home";
        const boxLine = homeShoots ? 86.5 : 18.5;
        const spotX = homeShoots ? 94.0 : 11.0;
        if (idx === takerIdx) {
          px = spotX;
          py = 34;
        } else {
          const arcSpread = ((idx - 5) / 5) * 18;
          px = homeShoots ? boxLine - 2 - (idx % 3) * 2.5 : boxLine + 2 + (idx % 3) * 2.5;
          py = clamp(34 + arcSpread, 14, 54);
        }
      } else if (inCorner) {
        const atkRight = ev.team_side === "home";
        const targetX = atkRight ? 95.5 : 9.5;
        const isRestDef = p.role === "RB" || p.role === "LB";
        if (isRestDef) {
          px = atkRight ? 54 : 51;
          py = idx % 2 === 0 ? 22 : 46;
        } else if (p.role === "CB" || p.role === "LCB" || p.role === "RCB" || p.role === "CF" || p.role === "ST") {
          px = targetX + (atkRight ? -1 : 1) * (idx % 3) * 2.4;
          py = clamp(25 + (idx % 5) * 4.5, 22, 46);
        } else {
          px = atkRight ? 83 + (idx % 2) * 3 : 22 - (idx % 2) * 3;
          py = clamp(18 + (idx % 4) * 10, 14, 54);
        }
      } else {
        // Dynamic tactical morphing: Attacking stretches width (3-2-5), Defending compacts into mid-block (4-4-2)
        const wideFactor = isAtk ? 1.12 : 0.74;
        const pushX = isAtk ? (attackRight ? 10.5 : -10.5) : (attackRight ? -6.5 : 6.5);
        const isWingerOrFb = /LW|RW|LB|RB|LWB|RWB/.test(p.role);
        const wingAdvance = isAtk && isWingerOrFb ? (attackRight ? 5.8 : -5.8) : 0;

        const baseX = p.fx + shiftX + pushX + wingAdvance;
        const baseY = 34 + (p.fy - 34) * wideFactor + shiftY * (isAtk ? 0.8 : 1.15);
        const dSeed = isHome ? idx + 1 : idx + 31;
        px = clamp(baseX + drift(dSeed, timeSec) * 0.55, 8, 97);
        py = clamp(baseY + drift(dSeed + 17, timeSec) * 0.48, 4, 64);

        // Phase-accurate goal / shot / cross box positioning (anchored to real coordinates!)
        if (inGoalFocus) {
          let tx = px;
          let ty = py;
          if (idx === scorerIdx) {
            // Scorer accelerates smoothly forward into exact shot/header coordinate at moment of impact
            const runPull = sinceEv < 0
              ? easeInOut(clamp(1 - (-sinceEv) / 14, 0.1, 1))
              : 1;
            const entryX = atkRightEv ? ev.x - 8.5 : ev.x + 8.5;
            const entryY = ev.y + (p.fy < 34 ? -6.5 : p.fy > 34 ? 6.5 : 0);
            tx = lerp(entryX, ev.x, runPull);
            ty = lerp(entryY, ev.y, runPull);
          } else if (idx === assisterIdx) {
            tx = ev.assist_x;
            ty = ev.assist_y;
          } else if (isEvAtk) {
            // Attacking unit: decoy box runs + edge-of-box rest attack + CB rest defense near halfway
            if (/CB|LCB|RCB/.test(p.role)) {
              tx = atkRightEv ? 56 + (idx % 2) * 3 : 49 - (idx % 2) * 3;
              ty = clamp(24 + (p.fy - 34) * 0.9, 18, 50);
            } else if (/CF|ST/.test(p.role)) {
              // Striker decoy run pulling CBs toward near-post/six-yard line
              tx = atkRightEv ? 97.6 : 7.4;
              ty = ev.y < 34 ? 40.5 : 27.5;
            } else if (/LW|RW/.test(p.role)) {
              tx = atkRightEv ? 90.0 : 15.0;
              ty = p.fy < 34 ? 19.5 : 48.5;
            } else if (/AM|CM|DM/.test(p.role)) {
              tx = atkRightEv ? 79.5 + (idx % 3) * 2.5 : 25.5 - (idx % 3) * 2.5;
              ty = clamp(p.fy + (ev.y - 34) * 0.25, 18, 50);
            } else {
              // Opposite fullback holds midfield balance
              tx = atkRightEv ? 66.0 : 39.0;
              ty = p.fy;
            }
          } else {
            // Defending unit collapses inside and around own penalty box
            if (/CB|LCB|RCB/.test(p.role)) {
              const offsetY = p.role === "LCB" ? -4.2 : p.role === "RCB" ? 4.2 : 0;
              tx = atkRightEv ? 95.8 : 9.2;
              ty = clamp(ev.y + offsetY + (ev.y > 34 ? -1.5 : 1.5), 24, 44);
            } else if (/RB|LB|RWB|LWB/.test(p.role)) {
              tx = atkRightEv ? 93.0 : 12.0;
              ty = clamp(p.fy, 13, 55);
            } else if (/DM|CM|AM/.test(p.role)) {
              tx = atkRightEv ? 85.0 + (idx % 2) * 3.0 : 20.0 - (idx % 2) * 3.0;
              ty = clamp(24 + (p.fy - 34) * 0.65, 18, 50);
            } else {
              // Outlet winger / forward stays ready for counter
              tx = atkRightEv ? 68.0 : 37.0;
              ty = clamp(p.fy, 16, 52);
            }
          }
          // Anchor scorer/assister crisply at peak; smoothly ease everyone else
          const blend = (idx === scorerIdx || idx === assisterIdx) ? Math.max(focusW, sim.assistPhase || Math.abs(sinceEv) <= 8 ? 1 : focusW) : focusW * 0.92;
          px = lerp(px, tx, blend);
          py = lerp(py, ty, blend);
        }
      }

      out.push({ side, num: p.num, role: p.role, label: p.label, x: px, y: py });
    });
  };

  // Apply live substitution name swaps using pre-indexed subEvents (fast O(S), S <= 10)
  const subsList = subEvents || (match.events || []).filter((e) => e.event_type === "SUB" && e.player_in && e.player_out);
  const applySubs = (list, side) => {
    const cloned = list.map((p) => ({ ...p }));
    for (const sub of subsList) {
      if (sub.match_second > timeSec) break;
      if (sub.team_side !== side) continue;
      const idx = cloned.findIndex((pl) => nameMatches(sub.player_out, { label: pl.label }));
      if (idx >= 0) cloned[idx].label = sub.player_in;
    }
    return cloned;
  };

  placeTeam(applySubs(rawHome, "home"), "home");
  placeTeam(applySubs(rawAway, "away"), "away");

  // Active pressing trigger: nearest 2 defending outfield players close down the ball carrier
  if (!inKickoff && !inPenalty && !inCorner && !inGoalFocus) {
    const defSide = poss === "home" ? "away" : "home";
    const defenders = out
      .filter((p) => p.side === defSide && p.role !== "GK")
      .sort((a, b) => Math.hypot(a.x - bx, a.y - by) - Math.hypot(b.x - bx, b.y - by));
    defenders.slice(0, 2).forEach((d, rank) => {
      const pull = rank === 0 ? 0.58 : 0.30;
      d.x = lerp(d.x, bx, pull);
      d.y = lerp(d.y, by, pull);
    });
  }

  return out;
}

/**
 * Render the Match Replay View into `container` and return a cleanup function.
 * @param {HTMLElement} container
 * @param {URLSearchParams} params
 */
export async function renderMatchReplayView(container, params) {
  const season = appStore.getState().season || "2025-26";
  const [verifiedSummaries, competitionsData] = await Promise.all([
    getMatches(),
    getCompetitionsData(),
  ]);
  const fullCatalog = buildFullMatchCatalog(season, competitionsData, verifiedSummaries);

  const requestedId = params.get("match") || replayStore.getState().matchId;
  const catalogEntry = fullCatalog.find((m) => m.match_id === requestedId) || fullCatalog[0];
  let match = catalogEntry;
  if (catalogEntry.catalog_source === "VERIFIED") {
    const detailed = await getMatchDetail(catalogEntry.match_id);
    if (detailed) match = { ...catalogEntry, ...detailed };
  }
  match = ensureMatchEvents(match);

  const hasActualClip = match.tracking_tier === "ACTUAL" && (match.keyframes?.length || 0) >= 2;
  const clipMaxT = hasActualClip ? Number(match.keyframes[match.keyframes.length - 1].t || 0) : 0;
  const fullMatchSec = (match.duration_minutes || 90) * 60;
  const isShortActualClip = hasActualClip && clipMaxT > 1 && clipMaxT < fullMatchSec * 0.5;
  const durationSec = isShortActualClip ? Math.ceil(clipMaxT) : fullMatchSec;
  const startT = params.get("t") ? clamp(Number(params.get("t")), 0, durationSec) : 0;

  replayStore.setState({
    matchId: match.match_id,
    durationSec,
    timeSec: startT,
    isPlaying: false,
    ...(isShortActualClip ? { speed: 1 } : {}),
  });

  clearEl(container);

  // Header
  const totalEpl = fullCatalog.filter((m) => m.competition_id === "epl").length;
  const totalUcl = fullCatalog.filter((m) => m.competition_id === "ucl").length;
  const totalVerified = fullCatalog.filter((m) => m.catalog_source === "VERIFIED").length;

  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("h1", { class: "page-title" }, [`Match Replay 2D — Seluruh EPL & UCL (${season.replace("-", "/")})`]),
        el("p", { class: "page-subtitle" }, [
          `${fullCatalog.length} pertandingan tersedia (${totalEpl} EPL · ${totalUcl} UCL · ${totalVerified} laga terverifikasi dengan catatan/autopsy). Pilih laga mana pun di browser bawah untuk langsung diputar di trackbar 60fps.`,
        ]),
      ]),
      el("div", { class: "control-group" }, [
        el("a", {
          href: `#/tracker?match=${encodeURIComponent(match.match_id)}&season=${encodeURIComponent(season)}`,
          class: "btn btn-accent btn-sm",
          title: "Ekstrak posisi pemain nyata dari video rekaman lokal (BYOV)",
        }, ["📹 Ekstrak dari Video"]),
        el("span", { class: "badge badge-epl mono" }, [`${fullCatalog.length} Laga Aktif`]),
      ]),
    ])
  );

  // Multi-Filter Match Browser Panel
  const browserState = {
    comp: params.get("comp") || "all",
    stage: params.get("stage") || "all",
    team: params.get("team") || "all",
    source: params.get("src") || "all", // all | verified | loss
    q: params.get("q") || "",
  };

  const uniqueTeams = Array.from(
    new Set(fullCatalog.flatMap((m) => [m.home_team, m.away_team]))
  ).sort((a, b) => a.localeCompare(b));

  const uniqueStages = Array.from(new Set(fullCatalog.map((m) => m.stage))).sort((a, b) => {
    const na = Number(String(a).replace(/\D/g, "")) || 999;
    const nb = Number(String(b).replace(/\D/g, "")) || 999;
    return na - nb || a.localeCompare(b);
  });

  const browserComp = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Filter kompetisi replay" }, [
    el("option", { value: "all", selected: browserState.comp === "all" }, ["Semua Kompetisi"]),
    el("option", { value: "epl", selected: browserState.comp === "epl" }, [`EPL (${totalEpl})`]),
    el("option", { value: "ucl", selected: browserState.comp === "ucl" }, [`UCL (${totalUcl})`]),
    ...(fullCatalog.some((m) => m.competition_id === "efl") ? [el("option", { value: "efl", selected: browserState.comp === "efl" }, ["EFL Cup"])] : []),
    ...(fullCatalog.some((m) => m.competition_id === "fac") ? [el("option", { value: "fac", selected: browserState.comp === "fac" }, ["FA Cup"])] : []),
    ...(fullCatalog.some((m) => m.competition_id === "cs") ? [el("option", { value: "cs", selected: browserState.comp === "cs" }, ["Community Shield"])] : []),
  ]));

  const browserStage = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Filter matchday atau babak" }, [
    el("option", { value: "all" }, ["Semua Matchday / Babak"]),
    ...uniqueStages.map((st) => el("option", { value: st, selected: browserState.stage === st }, [st])),
  ]));

  const browserTeam = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Filter klub replay" }, [
    el("option", { value: "all" }, ["Semua Klub"]),
    ...uniqueTeams.map((tn) => el("option", { value: tn, selected: browserState.team === tn }, [tn])),
  ]));

  const browserSearch = /** @type {HTMLInputElement} */ (el("input", {
    class: "input",
    type: "search",
    placeholder: "Cari laga (mis. Arsenal, Real Madrid, MD12)…",
    value: browserState.q,
    style: { minWidth: "210px", flex: "1" },
  }));

  const chipAll = el("button", { type: "button", class: `tab-btn${browserState.source === "all" ? " active" : ""}` }, ["Semua"]);
  const chipVerified = el("button", { type: "button", class: `tab-btn${browserState.source === "verified" ? " active" : ""}` }, [`★ Verified (${totalVerified})`]);
  const chipLoss = el("button", { type: "button", class: `tab-btn${browserState.source === "loss" ? " active" : ""}` }, ["⚠ Kalah Arsenal"]);
  const shownCount = el("span", { class: "mono badge" }, ["0"]);
  const browserGrid = el("div", { class: "match-browser-grid" });

  const renderBrowserList = () => {
    const q = browserState.q.trim().toLowerCase();
    const list = fullCatalog.filter((m) => {
      if (browserState.comp !== "all" && m.competition_id !== browserState.comp) return false;
      if (browserState.stage !== "all" && m.stage !== browserState.stage) return false;
      if (browserState.team !== "all" && m.home_team !== browserState.team && m.away_team !== browserState.team) return false;
      if (browserState.source === "verified" && m.catalog_source !== "VERIFIED") return false;
      if (browserState.source === "loss" && m.arsenal_result !== "L") return false;
      if (q && !`${m.home_team} ${m.away_team} ${m.home_short} ${m.away_short} ${m.stage} ${m.competition_name} ${m.date}`.toLowerCase().includes(q)) return false;
      return true;
    });

    shownCount.textContent = `${list.length} laga`;
    clearEl(browserGrid);
    const maxRender = 180;
    if (!list.length) {
      browserGrid.appendChild(el("div", { class: "empty-state", style: { gridColumn: "1 / -1", padding: "18px" } }, ["Tidak ada pertandingan sesuai filter."]));
      return;
    }

    for (const m of list.slice(0, maxRender)) {
      const isSelected = m.match_id === match.match_id;
      const isVerified = m.catalog_source === "VERIFIED";
      browserGrid.appendChild(
        el("button", {
          type: "button",
          class: `match-tile${isSelected ? " active" : ""}`,
          onclick: () => {
            navigate("replay", {
              match: m.match_id,
              comp: browserState.comp !== "all" ? browserState.comp : undefined,
              stage: browserState.stage !== "all" ? browserState.stage : undefined,
              team: browserState.team !== "all" ? browserState.team : undefined,
              src: browserState.source !== "all" ? browserState.source : undefined,
              q: browserState.q || undefined,
            });
          },
        }, [
          el("div", { class: "match-tile-top" }, [
            el("span", { class: "mono muted" }, [`${m.competition_id.toUpperCase()} · ${m.stage}`]),
            el("span", { class: isVerified ? "badge badge-verified" : "badge badge-estimated", style: { fontSize: "9px", padding: "1px 6px" } }, [
              isVerified ? "VERIFIED" : "SIM",
            ]),
          ]),
          el("div", { class: "match-tile-score" }, [
            el("span", { class: "match-tile-teams" }, [`${m.home_short} vs ${m.away_short}`]),
            el("span", { class: "mono" }, [`${m.home_score}–${m.away_score}${m.home_pen != null ? " (p)" : ""}`]),
          ]),
          el("div", { class: "dim mono", style: { fontSize: "10.5px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, [
            `${m.date} · ${m.home_team.replace("Manchester ", "Man ")} vs ${m.away_team.replace("Manchester ", "Man ")}`,
          ]),
        ])
      );
    }
    if (list.length > maxRender) {
      browserGrid.appendChild(
        el("div", { class: "dim", style: { gridColumn: "1 / -1", fontSize: "11.5px", padding: "6px" } }, [
          `Menampilkan ${maxRender} dari ${list.length} laga. Gunakan filter Klub / Matchday / Pencarian untuk mempersempit hasil.`,
        ])
      );
    }
  };

  browserComp.addEventListener("change", () => { browserState.comp = browserComp.value; renderBrowserList(); });
  browserStage.addEventListener("change", () => { browserState.stage = browserStage.value; renderBrowserList(); });
  browserTeam.addEventListener("change", () => { browserState.team = browserTeam.value; renderBrowserList(); });
  browserSearch.addEventListener("input", () => { browserState.q = browserSearch.value; renderBrowserList(); });
  const setSrc = (src) => {
    browserState.source = src;
    chipAll.classList.toggle("active", src === "all");
    chipVerified.classList.toggle("active", src === "verified");
    chipLoss.classList.toggle("active", src === "loss");
    renderBrowserList();
  };
  chipAll.addEventListener("click", () => setSrc("all"));
  chipVerified.addEventListener("click", () => setSrc("verified"));
  chipLoss.addEventListener("click", () => setSrc("loss"));

  renderBrowserList();

  container.appendChild(
    el("section", { class: "match-browser-panel" }, [
      el("div", { class: "match-browser-controls" }, [
        browserComp,
        browserStage,
        browserTeam,
        browserSearch,
        el("div", { class: "tabs" }, [chipAll, chipVerified, chipLoss]),
        shownCount,
      ]),
      browserGrid,
    ])
  );

  // Honest Provenance Notice
  const isActual = match.tracking_tier === "ACTUAL" && (match.keyframes?.length || 0) >= 2;
  const isSim = match.catalog_source === "SIMULATED";
  const hasRealLineups = Boolean(match.lineups?.home?.length === 11);
  const hasLocalOv = Boolean(getLocalTrackingOverride(match.match_id, season));
  container.appendChild(
    el("div", { class: "notice-bar", style: { justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" } }, [
      el("div", { style: { display: "flex", alignItems: "center", gap: "10px", flex: "1", minWidth: "240px" } }, [
        el("span", {
          class: isActual ? "badge badge-verified" : isSim ? "badge badge-warning" : "badge badge-estimated",
        }, [
          isActual
            ? (isShortActualClip ? `TRACKING VIDEO AKTUAL · CLIP ${fmtClock(durationSec)}` : "TRACKING DATA AKTUAL · 25Hz/10Hz")
            : isSim
              ? "SIMULASI PREDIKTIF · GENERATED"
              : hasRealLineups
                ? "STARTING XI AKTUAL · TACTICAL_SIM"
                : "REKONSTRUKSI TAKTIS · VERIFIED SCORE",
        ]),
        el("span", {}, [match.provenance_note]),
      ]),
      hasLocalOv
        ? el("button", {
            type: "button",
            class: "btn btn-sm",
            onclick: () => {
              clearLocalTrackingOverride(match.match_id, season);
              navigate("replay", { match: match.match_id });
            },
          }, ["↺ Kembali ke Simulasi"])
        : null,
    ])
  );

  // Scoreboard
  const elClock = el("span", { class: "mono", style: { fontSize: "17px", fontWeight: "700" } }, [fmtClock(startT)]);
  const elPeriod = el("span", { class: "badge" }, ["1st Half"]);
  const elScore = el("span", { class: "score-box" }, ["0 – 0"]);
  const elXg = el("span", { class: "mono muted", style: { fontSize: "12.5px" } }, ["xG: 0.00 – 0.00"]);
  const elMom = el("span", { class: "mono muted", style: { fontSize: "12px" } }, ["Momentum: 50%"]);

  container.appendChild(
    el("div", { class: "replay-scoreboard" }, [
      el("div", { class: "score-teams" }, [
        el("span", { class: "team-swatch", style: { background: match.home_color } }),
        el("span", {}, [match.home_team]),
        elScore,
        el("span", {}, [match.away_team]),
        el("span", { class: "team-swatch", style: { background: match.away_color } }),
      ]),
      el("div", { class: "control-group", style: { gap: "12px" } }, [
        compBadge(match.competition_id),
        elPeriod,
        elClock,
        elXg,
        elMom,
      ]),
    ])
  );

  // Complete Match Statistics Strip (Possession, Shots, SoT, xG, Corners, Fouls, Offsides, Cards)
  const ms = match.match_stats || {};
  const countEv = (types, side) => match.events.filter((e) => types.includes(e.event_type) && e.team_side === side).length;
  const statItems = [
    ["Possession", `${Math.round(match.home_possession ?? 50)}% – ${Math.round(100 - (match.home_possession ?? 50))}%`],
    ["Shots", `${match.home_shots ?? "—"} – ${match.away_shots ?? "—"}`],
    ["On Target", `${ms.home_sot ?? (countEv(["GOAL", "SAVE"], "home"))} – ${ms.away_sot ?? (countEv(["GOAL", "SAVE"], "away"))}`],
    ["xG", `${fmtNum(match.home_xg, 2)} – ${fmtNum(match.away_xg, 2)}`],
    ["Corners", `${ms.home_corners ?? countEv(["CORNER", "SET_PIECE"], "home")} – ${ms.away_corners ?? countEv(["CORNER", "SET_PIECE"], "away")}`],
    ["Fouls", `${ms.home_fouls ?? countEv(["FOUL"], "home")} – ${ms.away_fouls ?? countEv(["FOUL"], "away")}`],
    ["Offsides", `${ms.home_offsides ?? countEv(["OFFSIDE"], "home")} – ${ms.away_offsides ?? countEv(["OFFSIDE"], "away")}`],
    ["Yellow", `${ms.home_yellow ?? countEv(["YELLOW_CARD", "CARD"], "home")} – ${ms.away_yellow ?? countEv(["YELLOW_CARD", "CARD"], "away")}`],
    ["Red", `${ms.home_red ?? countEv(["RED_CARD"], "home")} – ${ms.away_red ?? countEv(["RED_CARD"], "away")}`],
    ["Subs", `${countEv(["SUB"], "home")} – ${countEv(["SUB"], "away")}`],
  ];
  container.appendChild(
    el("div", { class: "match-stats-strip" },
      statItems.map(([lbl, val]) =>
        el("div", { class: "stat-pill" }, [
          el("span", { class: "stat-pill-label" }, [lbl]),
          el("span", { class: "stat-pill-val" }, [val]),
        ])
      )
    )
  );

  // Precompute O(log E) index & deterministic minute-by-minute possession, distance & 10-role KPIs
  const replayIndex = buildReplayIndex(match);
  const frameSampler = (sec) => {
    const sim = sampleMatchState(match, sec, replayIndex);
    const actualFrame = match.tracking_tier === "ACTUAL" ? sampleActualKeyframes(match, sec) : null;
    if (actualFrame) {
      sim.bx = actualFrame.bx;
      sim.by = actualFrame.by;
      sim.bz = actualFrame.bz;
      sim.poss = actualFrame.poss;
    }
    const players = actualFrame ? actualFrame.players : computePlayers(match, sim, sec, replayIndex.subEvents);
    return { sim, players };
  };
  const analyticsStep = isShortActualClip ? Math.max(0.25, +(durationSec / 80).toFixed(2)) : (durationSec > 6000 ? 10 : 6);
  const analytics = computeMatchAnalytics(
    { ...match, duration_minutes: durationSec / 60 },
    frameSampler,
    analyticsStep
  );

  // Live Ball-Carrier, Speed Kinematics & Tactical Phase HUD Strip
  const elCarrierName = el("strong", { style: { color: "#facc15" } }, ["—"]);
  const elCarrierRole = el("span", { class: "role-badge", style: { background: "#475569" } }, ["—"]);
  const elCarrierMeta = el("span", { class: "mono muted", style: { fontSize: "12px" } }, ["Durasi live: 00:00 (0.0%)"]);
  const elLiveSpeedMeta = el("span", { class: "mono badge", style: { fontSize: "11px" } }, ["⚽ 0 km/h · 🏃 0 km/h"]);
  const elPhasePill = el("span", { class: "badge badge-epl mono", style: { fontSize: "10.5px" } }, ["KICKOFF"]);
  const elCarrierNote = el("span", { class: "dim mono", style: { fontSize: "11.5px" } }, [
    match.tracking_tier === "ACTUAL" ? "Basis: Tracking Aktual" : "Basis: Simulasi Taktis",
  ]);
  container.appendChild(
    el("div", { class: "carrier-strip" }, [
      el("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, [
        el("span", { class: "carrier-pulse", "aria-hidden": "true" }),
        el("span", { class: "muted" }, ["Menguasai Bola:"]),
        elCarrierName,
        elCarrierRole,
        elCarrierMeta,
      ]),
      el("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, [
        elLiveSpeedMeta,
        elPhasePill,
        elCarrierNote,
      ]),
    ])
  );

  // Asymmetric Grid: Pitch + Trackbar (Left) | Event Feed + Autopsy (Right)
  const pitchCanvas = el("canvas", { id: "replayPitchCanvas", "aria-label": "Simulasi lapangan 2D" });
  const momCanvas = el("canvas", { class: "momentum-canvas", "aria-hidden": "true" });
  const scrubber = /** @type {HTMLInputElement} */ (el("input", {
    type: "range",
    class: "scrubber-range",
    min: 0,
    max: durationSec,
    step: 1,
    value: startT,
    "aria-label": "Trackbar waktu pertandingan dalam detik",
  }));

  const pinSymbols = {
    GOAL: "G",
    BIG_CHANCE_MISS: "!",
    CARD: "Y",
    YELLOW_CARD: "Y",
    RED_CARD: "R",
    SAVE: "S",
    PENALTY: "P",
    SET_PIECE: "⚑",
    CORNER: "⚑",
    SHOT: "•",
    SHOT_OFF: "O",
    BLOCKED_SHOT: "B",
    CHANCE: "◦",
    SUB: "⇄",
    FOUL: "F",
    OFFSIDE: "×",
    THROW_IN: "T",
    GOAL_KICK: "K",
    OUT: "O",
    INJURY: "+",
    VAR: "V",
  };
  const pinsLayer = el("div", { class: "event-pins-layer" },
    match.events
      .filter((ev) => ev.event_type !== "KICKOFF" && ev.event_type !== "WHISTLE")
      .map((ev) => {
        const pct = clamp((ev.match_second / durationSec) * 100, 1.5, 98.5);
        return el("button", {
          type: "button",
          class: `event-pin pin-${ev.event_type}`,
          style: { left: `${pct}%` },
          title: `${ev.minute_label} — ${ev.description}`,
          onclick: () => replayStore.setState({ timeSec: ev.match_second }),
        }, [pinSymbols[ev.event_type] || "•"]);
      })
  );

  const btnPlay = el("button", { class: "btn btn-primary btn-sm", type: "button" }, ["▶ Play"]);
  const btnFullscreen = el("button", { class: "btn btn-sm", type: "button", title: "Mode Layar Penuh (F)" }, ["⛶ Fullscreen"]);
  const speedSelect = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Kecepatan simulasi" },
    [1, 5, 10, 25, 60].map((sp) => el("option", { value: sp, selected: sp === replayStore.getState().speed }, [`${sp}x`]))
  ));

  // Overlay toggles
  const overlayBtns = Object.entries({
    trail: "Trail Bola",
    passNet: "Pass Net",
    voronoi: "Pitch Control",
    zones: "Zone 14",
    names: "Label Posisi",
  }).map(([key, label]) => {
    const active = replayStore.getState().overlays[key];
    const btn = el("button", {
      type: "button",
      class: `btn btn-sm${active ? " active" : ""}`,
      onclick: () => {
        const ov = replayStore.getState().overlays;
        replayStore.setState({ overlays: { ...ov, [key]: !ov[key] } });
        btn.classList.toggle("active", !ov[key]);
      },
    }, [label]);
    return btn;
  });

  const jumpToType = (types) => {
    const t = replayStore.getState().timeSec;
    const found = match.events.find((ev) => types.includes(ev.event_type) && ev.match_second > t + 1)
      || match.events.find((ev) => types.includes(ev.event_type));
    if (found) replayStore.setState({ timeSec: found.match_second });
  };

  const trackbarPanel = el("div", { class: "trackbar-panel" }, [
    el("div", { class: "scrubber-wrap" }, [momCanvas, pinsLayer, scrubber]),
    el("div", { class: "mono dim", style: { display: "flex", justifyContent: "space-between", fontSize: "11px" } }, [
      el("span", {}, ["0'"]),
      el("span", {}, ["HT 45'"]),
      el("span", {}, ["FT 90'"]),
      ...(match.duration_minutes > 90 ? [el("span", {}, ["ET 120' / PEN"])] : []),
    ]),
    el("div", { class: "playback-controls" }, [
      el("div", { class: "control-group" }, [
        el("button", { class: "btn btn-sm", type: "button", onclick: () => replayStore.setState((s) => ({ timeSec: clamp(s.timeSec - 60, 0, s.durationSec) })) }, ["◄◄ -1m"]),
        btnPlay,
        el("button", { class: "btn btn-sm", type: "button", onclick: () => replayStore.setState((s) => ({ timeSec: clamp(s.timeSec + 60, 0, s.durationSec) })) }, ["+1m ►►"]),
        el("span", { class: "dim", style: { fontSize: "12px", marginLeft: "4px" } }, ["Speed:"]),
        speedSelect,
      ]),
      el("div", { class: "control-group" }, [
        el("button", { class: "btn btn-sm", type: "button", onclick: () => jumpToType(["GOAL"]) }, ["⏭ Gol"]),
        el("button", { class: "btn btn-sm", type: "button", onclick: () => jumpToType(["YELLOW_CARD", "RED_CARD", "CARD"]) }, ["⏭ Kartu"]),
        el("button", { class: "btn btn-sm", type: "button", onclick: () => jumpToType(["SUB"]) }, ["⏭ Sub"]),
        el("button", { class: "btn btn-sm", type: "button", onclick: () => jumpToType(["BIG_CHANCE_MISS", "SHOT_OFF"]) }, ["⏭ Miss/Out"]),
      ]),
    ]),
    el("div", { class: "control-group", style: { justifyContent: "space-between", width: "100%" } }, [
      el("div", { class: "control-group" }, [
        el("span", { class: "dim", style: { fontSize: "11.5px", marginRight: "4px" } }, ["Overlay:"]),
        ...overlayBtns,
      ]),
      btnFullscreen,
    ]),
  ]);

  // Right column: live event feed with incident category filters + Loss Autopsy
  const eventNodes = new Map();
  const incidentGroups = [
    { key: "ALL", label: "Semua", types: null },
    { key: "GOAL", label: "Gol", types: ["GOAL", "PENALTY"] },
    { key: "SHOT", label: "Shot/Save", types: ["SHOT", "SHOT_OFF", "BLOCKED_SHOT", "SAVE", "BIG_CHANCE_MISS", "CHANCE"] },
    { key: "CARD", label: "Kartu", types: ["CARD", "YELLOW_CARD", "RED_CARD"] },
    { key: "SUB", label: "Ganti", types: ["SUB"] },
    { key: "OUT", label: "Out/Set-Piece", types: ["CORNER", "SET_PIECE", "THROW_IN", "GOAL_KICK", "OUT"] },
    { key: "FOUL", label: "Foul/Offside", types: ["FOUL", "OFFSIDE", "INJURY", "VAR"] },
  ];
  let activeIncidentFilter = "ALL";

  const eventFeed = el("div", { class: "event-feed" },
    match.events.map((ev) => {
      const subDetail = ev.event_type === "SUB" && ev.player_in
        ? ` [${ev.player_in} IN ← ${ev.player_out || "?"} OUT]`
        : "";
      const assistDetail = ev.assist_name ? ` (Ast: ${ev.assist_name})` : "";
      const item = el("div", {
        class: "event-item",
        dataset: { type: ev.event_type },
        role: "button",
        tabindex: "0",
        onclick: () => replayStore.setState({ timeSec: ev.match_second }),
      }, [
        el("span", { class: "mono badge", style: { justifyContent: "center" } }, [ev.minute_label]),
        el("div", {}, [
          el("div", { style: { fontWeight: "600", fontSize: "12.5px" } }, [
            `${pinSymbols[ev.event_type] || "•"} ${ev.event_type.replaceAll("_", " ")} · ${ev.team_name}`,
            ev.xg ? ` (xG ${ev.xg.toFixed(2)})` : "",
            subDetail,
            assistDetail,
          ]),
          el("div", { class: "muted", style: { fontSize: "11.5px", marginTop: "2px" } }, [ev.description]),
        ]),
      ]);
      eventNodes.set(ev.event_id, item);
      return item;
    })
  );

  const filterBtns = incidentGroups.map((grp) =>
    el("button", {
      type: "button",
      class: `btn btn-sm${grp.key === activeIncidentFilter ? " active" : ""}`,
      style: { padding: "3px 8px", fontSize: "11px" },
      onclick: () => {
        activeIncidentFilter = grp.key;
        filterBtns.forEach((b, i) => b.classList.toggle("active", incidentGroups[i].key === grp.key));
        for (const ev of match.events) {
          const node = eventNodes.get(ev.event_id);
          if (!node) continue;
          node.style.display = !grp.types || grp.types.includes(ev.event_type) ? "" : "none";
        }
      },
    }, [grp.label])
  );

  const rightCol = el("div", { style: { display: "flex", flexDirection: "column", gap: "16px" } }, [
    el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", {}, [
          el("div", { class: "card-title" }, [`All Match Incidents (${match.events.length})`]),
          el("div", { class: "card-sub" }, [`Gol, Shot/Out, Save, Corner, Kartu, Pergantian & Offside — klik untuk lompat`]),
        ]),
        qualityBadge(match.data_quality),
      ]),
      el("div", { class: "incident-filters" }, filterBtns),
      eventFeed,
    ]),
  ]);

  if (match.autopsy) {
    const a = match.autopsy;
    rightCol.appendChild(
      el("div", { class: "autopsy-card" }, [
        el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, [
          el("span", { class: "badge badge-loss" }, [`AUTOPSY: ${causeLabel(a.primary_cause)}`]),
          el("span", { class: "mono muted", style: { fontSize: "11.5px" } }, [`Severity ${a.severity_score}/100 · Istirahat ${a.days_rest_prior ?? "—"} hari`]),
        ]),
        el("div", { style: { fontWeight: "700", fontSize: "13.5px" } }, [a.headline]),
        el("p", { class: "muted", style: { fontSize: "12.5px" } }, [a.tactical_summary]),
        el("button", {
          type: "button",
          class: "btn btn-sm",
          onclick: () => replayStore.setState({ timeSec: a.turning_point_second }),
        }, ["Lompat ke Turning Point →"]),
      ])
    );
  }

  // Compact Broadcast HUD shown only in Fullscreen mode (Live Score, Clock, Phase, Carrier, Exit)
  const fsScoreEl = el("span", { class: "score-box", style: { padding: "2px 10px", fontSize: "14px" } }, ["0 – 0"]);
  const fsClockEl = el("span", { class: "mono", style: { fontWeight: "700", fontSize: "14px" } }, [fmtClock(startT)]);
  const fsPeriodEl = el("span", { class: "badge" }, ["1st Half"]);
  const fsPhaseEl = el("span", { class: "badge badge-epl mono", style: { fontSize: "10.5px" } }, ["KICKOFF"]);
  const fsCarrierEl = el("span", { class: "mono fs-carrier", style: { color: "#facc15", fontWeight: "700", fontSize: "12.5px" } }, ["★ —"]);
  const btnFsExit = el("button", { type: "button", class: "btn btn-sm", title: "Keluar Fullscreen (Esc / F)" }, ["✕ Exit"]);

  const fsHudBar = el("div", { class: "replay-fs-hud" }, [
    el("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, [
      el("span", { class: "team-swatch", style: { background: match.home_color, height: "16px", width: "7px" } }),
      el("strong", {}, [match.home_short]),
      fsScoreEl,
      el("strong", {}, [match.away_short]),
      el("span", { class: "team-swatch", style: { background: match.away_color, height: "16px", width: "7px" } }),
      fsPeriodEl,
      fsClockEl,
    ]),
    el("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, [
      fsCarrierEl,
      fsPhaseEl,
      btnFsExit,
    ]),
  ]);

  const btnPitchFsFab = el("button", {
    type: "button",
    class: "pitch-fs-fab",
    title: "Fullscreen 2D Pitch (F / Double-click)",
    "aria-label": "Toggle layar penuh 2D Pitch",
  });
  const setFsFabIcon = (isFs) => {
    btnPitchFsFab.innerHTML = isFs
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
  };
  setFsFabIcon(false);

  const pitchStageEl = el("div", { class: "pitch-stage" }, [pitchCanvas, btnPitchFsFab]);
  const replayStageShell = el("div", { class: "replay-stage-shell" }, [
    fsHudBar,
    el("div", { class: "pitch-stage-wrap" }, [pitchStageEl]),
    trackbarPanel,
  ]);

  const isReplayFullscreen = () =>
    document.fullscreenElement === replayStageShell
    || /** @type {any} */ (document).webkitFullscreenElement === replayStageShell
    || replayStageShell.classList.contains("is-pseudo-fullscreen");

  const syncFullscreenUi = () => {
    const active = isReplayFullscreen();
    btnFullscreen.textContent = active ? "✕ Exit Fullscreen" : "⛶ Fullscreen";
    btnFullscreen.classList.toggle("active", active);
    setFsFabIcon(active);
    requestAnimationFrame(() => drawMomentum());
    setTimeout(() => drawMomentum(), 120);
  };

  const toggleReplayFullscreen = async () => {
    if (isReplayFullscreen()) {
      replayStageShell.classList.remove("is-pseudo-fullscreen");
      try {
        if (document.fullscreenElement && document.exitFullscreen) await document.exitFullscreen();
        else if (/** @type {any} */ (document).webkitFullscreenElement && /** @type {any} */ (document).webkitExitFullscreen) {
          /** @type {any} */ (document).webkitExitFullscreen();
        }
      } catch {}
      syncFullscreenUi();
      return;
    }
    try {
      if (replayStageShell.requestFullscreen) {
        await replayStageShell.requestFullscreen();
      } else if (/** @type {any} */ (replayStageShell).webkitRequestFullscreen) {
        /** @type {any} */ (replayStageShell).webkitRequestFullscreen();
      } else {
        replayStageShell.classList.add("is-pseudo-fullscreen");
      }
    } catch {
      replayStageShell.classList.add("is-pseudo-fullscreen");
    }
    syncFullscreenUi();
  };

  btnFullscreen.addEventListener("click", toggleReplayFullscreen);
  btnPitchFsFab.addEventListener("click", toggleReplayFullscreen);
  btnFsExit.addEventListener("click", toggleReplayFullscreen);
  pitchCanvas.addEventListener("dblclick", toggleReplayFullscreen);
  document.addEventListener("fullscreenchange", syncFullscreenUi);
  document.addEventListener("webkitfullscreenchange", syncFullscreenUi);

  container.appendChild(
    el("div", { class: "grid-asymmetric" }, [
      replayStageShell,
      rightCol,
    ])
  );

  // 3-Tab Possession Duration, Minute-by-Minute Carrier & 10-Role In-Match KPI Studio
  let kpiTab = "players"; // "players" | "minutes" | "roles"
  let kpiSide = "all"; // "all" | "home" | "away"
  let kpiRole = "ALL";
  let kpiMode = "full"; // "full" | "live"
  const studioMount = el("div", {});
  /** @type {Map<number, HTMLElement>} */
  const minuteCellNodes = new Map();
  /** @type {Map<string, { trEl: HTMLTableRowElement, durEl: HTMLElement, shareEl: HTMLElement, barEl: HTMLElement }>} */
  const liveRowCells = new Map();
  /** @type {HTMLTableSectionElement | null} */
  let liveTbodyEl = null;
  let lastLiveOrderKey = "";
  /** @type {HTMLElement | null} */
  let liveSnapshotBadge = null;

  const fmtPoss = (sec) => fmtClock(Math.max(0, Math.round(sec)));

  const renderStudioBody = () => {
    clearEl(studioMount);
    minuteCellNodes.clear();
    liveRowCells.clear();
    liveTbodyEl = null;
    lastLiveOrderKey = "";
    liveSnapshotBadge = null;
    const curSec = replayStore.getState().timeSec;
    const liveData = kpiMode === "live" ? getCumulativePossession(analytics, curSec) : null;

    if (kpiTab === "players") {
      const sideSelect = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Filter tim" }, [
        el("option", { value: "all", selected: kpiSide === "all" }, ["Semua Tim (22+)"]),
        el("option", { value: "home", selected: kpiSide === "home" }, [match.home_team]),
        el("option", { value: "away", selected: kpiSide === "away" }, [match.away_team]),
      ]));
      const roleSelect = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Filter role" }, [
        el("option", { value: "ALL", selected: kpiRole === "ALL" }, ["Semua Role (GK→CF)"]),
        ...TACTICAL_ROLES.map((r) => el("option", { value: r, selected: kpiRole === r }, [r])),
      ]));
      const btnFull = el("button", { type: "button", class: `tab-btn${kpiMode === "full" ? " active" : ""}` }, ["Total Penuh (FT)"]);
      const btnLive = el("button", { type: "button", class: `tab-btn${kpiMode === "live" ? " active" : ""}` }, ["Live s/d Menit Ini"]);

      sideSelect.addEventListener("change", () => { kpiSide = sideSelect.value; renderStudioBody(); });
      roleSelect.addEventListener("change", () => { kpiRole = roleSelect.value; renderStudioBody(); });
      btnFull.addEventListener("click", () => { kpiMode = "full"; renderStudioBody(); });
      btnLive.addEventListener("click", () => { kpiMode = "live"; renderStudioBody(); });

      let rows = analytics.playerStats.filter((p) => {
        if (kpiSide !== "all" && p.side !== kpiSide) return false;
        if (kpiRole !== "ALL" && p.role !== kpiRole) return false;
        return true;
      });

      rows = rows.map((p) => {
        const possSec = liveData ? (liveData.map.get(p.key) || 0) : p.possSec;
        const share = liveData ? +((possSec / liveData.total) * 100).toFixed(1) : p.possShare;
        return { ...p, displayPossSec: possSec, displayShare: share };
      }).sort((a, b) => b.displayPossSec - a.displayPossSec);

      const maxShare = Math.max(1, ...rows.map((r) => r.displayShare));

      liveSnapshotBadge = el("span", { class: "mono badge" }, [
        kpiMode === "live" ? `${rows.length} pemain · s/d ${fmtClock(curSec)} · Auto-sort ↓` : `${rows.length} pemain`,
      ]);

      studioMount.appendChild(
        el("div", { class: "filter-bar", style: { marginBottom: "12px" } }, [
          sideSelect,
          roleSelect,
          el("div", { class: "tabs" }, [btnFull, btnLive]),
          liveSnapshotBadge,
        ])
      );

      const tbodyEl = /** @type {HTMLTableSectionElement} */ (el("tbody", {},
        rows.map((p) => {
          const rm = ROLE_META[p.role] || { color: "#64748B" };
          const teamColor = p.side === "home" ? match.home_color : match.away_color;
          const durEl = el("td", { class: "mono", style: { fontWeight: "700" } }, [fmtPoss(p.displayPossSec)]);
          const barEl = el("i", { class: "poss-bar-fill", style: { width: `${(p.displayShare / maxShare) * 100}%`, background: teamColor, display: "block" } });
          const shareEl = el("span", {}, [`${p.displayShare.toFixed(1)}%`]);
          const trEl = /** @type {HTMLTableRowElement} */ (el("tr", { class: p.side === "home" && match.home_short === "ARS" ? "row-arsenal" : "" }, [
            el("td", { style: { fontWeight: "600" } }, [
              `#${p.num} ${p.label}`,
              p.subMinNote ? el("span", { class: "dim mono", style: { fontSize: "10px", marginLeft: "6px" } }, [`(${p.subMinNote})`]) : null,
            ]),
            el("td", { class: "mono muted" }, [p.teamShort]),
            el("td", {}, [el("span", { class: "role-badge", style: { background: rm.color } }, [p.role])]),
            durEl,
            el("td", { class: "mono" }, [
              el("div", { style: { display: "flex", alignItems: "center", gap: "6px" } }, [
                el("span", { class: "poss-bar-inline" }, [barEl]),
                shareEl,
              ]),
            ]),
            el("td", { class: "mono muted" }, [String(p.touches)]),
            el("td", { class: "mono muted" }, [p.distKm.toFixed(2)]),
            el("td", { class: "mono", style: { color: p.topSpeedKmh >= 31 ? "var(--warning)" : "var(--text-secondary)" } }, [`${p.topSpeedKmh.toFixed(1)}`]),
            ...p.roleKpis.map((k) =>
              el("td", { class: "mono", title: k.label }, [`${k.label.split(" ")[0]}: ${k.value}`])
            ),
            el("td", { class: "mono", style: { fontWeight: "700", color: p.matchRating >= 7.8 ? "var(--elite)" : "var(--text-primary)" } }, [p.matchRating.toFixed(1)]),
          ]));
          liveRowCells.set(p.key, { trEl, durEl, shareEl, barEl });
          return trEl;
        })
      ));
      liveTbodyEl = tbodyEl;
      lastLiveOrderKey = rows.map((r) => r.key).join(",");

      studioMount.appendChild(
        el("div", { class: "table-wrap" }, [
          el("table", { class: "data-table" }, [
            el("thead", {}, [
              el("tr", {}, [
                el("th", {}, ["Pemain"]),
                el("th", {}, ["Tim"]),
                el("th", {}, ["Role"]),
                el("th", {}, ["Durasi Bola"]),
                el("th", {}, [kpiMode === "live" ? "Share % ↓ (Live)" : "Share % ↓"]),
                el("th", {}, ["Sentuhan"]),
                el("th", {}, ["Jarak (km)"]),
                el("th", {}, ["Top Spd (km/h)"]),
                el("th", {}, ["KPI 1"]),
                el("th", {}, ["KPI 2"]),
                el("th", {}, ["KPI 3"]),
                el("th", {}, ["Rating"]),
              ]),
            ]),
            tbodyEl,
          ]),
        ])
      );
    } else if (kpiTab === "minutes") {
      const curMin = Math.floor(curSec / 60) + 1;
      const grid = el("div", { class: "minute-grid" },
        analytics.minuteLog.map((ml) => {
          const isHome = ml.dominantSide === "home";
          const col = isHome ? match.home_color : match.away_color;
          const rm = ROLE_META[ml.playerRole] || { color: "#475569" };
          const cell = el("button", {
            type: "button",
            class: `minute-cell${ml.minute === curMin ? " active" : ""}`,
            onclick: () => replayStore.setState({ timeSec: ml.startSec }),
          }, [
            el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" } }, [
              el("span", { class: "mono", style: { fontWeight: "700", fontSize: "12px" } }, [`${ml.minute}'`]),
              el("span", { class: "role-badge", style: { background: rm.color, fontSize: "9px", minWidth: "26px" } }, [ml.playerRole]),
            ]),
            el("div", { style: { fontSize: "11.5px", fontWeight: "600", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%" } }, [ml.playerLabel]),
            el("div", { class: "mono muted", style: { fontSize: "10px", display: "flex", justifyContent: "space-between", width: "100%" } }, [
              el("span", { style: { color: col } }, [`${isHome ? match.home_short : match.away_short} ${isHome ? ml.homePct : 100 - ml.homePct}%`]),
              el("span", {}, [`${ml.carrierSec}s`]),
            ]),
          ]);
          minuteCellNodes.set(ml.minute, cell);
          return cell;
        })
      );
      studioMount.appendChild(
        el("p", { class: "muted", style: { fontSize: "12px", marginBottom: "10px" } }, [
          "Pemain & tim paling dominan menguasai bola pada setiap menit (1'–FT). Klik menit mana pun untuk melompat di trackbar.",
        ])
      );
      studioMount.appendChild(grid);
    } else {
      studioMount.appendChild(
        el("div", { class: "table-wrap" }, [
          el("table", { class: "data-table" }, [
            el("thead", {}, [
              el("tr", {}, [
                el("th", {}, ["Role"]),
                el("th", {}, ["KPI Utama Role"]),
                el("th", {}, [`${match.home_short} Poss`]),
                el("th", {}, [`${match.away_short} Poss`]),
                el("th", {}, [`${match.home_short} Avg Dist`]),
                el("th", {}, [`${match.away_short} Avg Dist`]),
                el("th", {}, [`${match.home_short} Final-3rd`]),
                el("th", {}, [`${match.away_short} Final-3rd`]),
                el("th", {}, ["Avg Rating (H / A)"]),
              ]),
            ]),
            el("tbody", {},
              analytics.roleSummary.map((rs) =>
                el("tr", {}, [
                  el("td", {}, [el("span", { class: "role-badge", style: { background: rs.meta.color } }, [rs.role])]),
                  el("td", { class: "muted", style: { fontSize: "12px" } }, [rs.meta.kpis.join(" · ")]),
                  el("td", { class: "mono" }, [rs.homeCount ? fmtPoss(rs.homePossSec) : "—"]),
                  el("td", { class: "mono" }, [rs.awayCount ? fmtPoss(rs.awayPossSec) : "—"]),
                  el("td", { class: "mono muted" }, [rs.homeAvgDist != null ? `${rs.homeAvgDist.toFixed(2)} km` : "—"]),
                  el("td", { class: "mono muted" }, [rs.awayAvgDist != null ? `${rs.awayAvgDist.toFixed(2)} km` : "—"]),
                  el("td", { class: "mono muted" }, [rs.homeAvgF3 != null ? `${Math.round(rs.homeAvgF3)}%` : "—"]),
                  el("td", { class: "mono muted" }, [rs.awayAvgF3 != null ? `${Math.round(rs.awayAvgF3)}%` : "—"]),
                  el("td", { class: "mono", style: { fontWeight: "700" } }, [
                    `${rs.homeAvgRating != null ? rs.homeAvgRating.toFixed(1) : "—"} / ${rs.awayAvgRating != null ? rs.awayAvgRating.toFixed(1) : "—"}`,
                  ]),
                ])
              )
            ),
          ]),
        ])
      );
    }
  };

  const studioTabs = [
    ["players", "Durasi & KPI Pemain (22+)"],
    ["minutes", `Per-Menit Ball Carrier (1'–${analytics.minuteLog.length}')`],
    ["roles", "Analisis Role (GK→CF)"],
  ].map(([key, label]) => {
    const btn = el("button", {
      type: "button",
      class: `tab-btn${kpiTab === key ? " active" : ""}`,
      onclick: () => {
        kpiTab = key;
        studioTabs.forEach((b, i) => b.classList.toggle("active", ["players", "minutes", "roles"][i] === key));
        renderStudioBody();
      },
    }, [label]);
    return btn;
  });

  renderStudioBody();

  container.appendChild(
    el("section", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", {}, [
          el("div", { class: "card-title" }, ["Possession Analytics & KPI Semua Role (GK · CB · RB · LB · DMF · CMF · AMF · RW · LW · CF)"]),
          el("div", { class: "card-sub" }, [
            match.tracking_tier === "ACTUAL"
              ? "Kalkulasi langsung dari tracking koordinat optik 25Hz AKTUAL."
              : "Kalkulasi deterministik dari simulasi taktis & event asli (total penguasaan 100% terkalibrasi).",
          ]),
        ]),
        el("div", { class: "tabs" }, studioTabs),
      ]),
      studioMount,
    ])
  );

  // Credible Sources & Tracking Transparency Panel
  const matchSources = Array.isArray(match.sources) ? match.sources : [];
  container.appendChild(
    el("section", { class: "grid-2" }, [
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Sumber Kredibel Pertandingan & Starting XI"]),
            el("div", { class: "card-sub" }, [
              hasRealLineups
                ? "Nama & posisi 22 pemain starter di lapangan menggunakan lineup resmi terverifikasi."
                : "Untuk laga tanpa Starting XI resmi terkurasi, simulasi memakai formasi & kekuatan klub aktual.",
            ]),
          ]),
          qualityBadge(match.data_quality),
        ]),
        matchSources.length
          ? el("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
              matchSources.map((src) =>
                el("a", {
                  href: safeUrl(src.url),
                  target: "_blank",
                  rel: "noopener noreferrer",
                  class: "btn btn-sm",
                  style: { justifyContent: "space-between", width: "100%" },
                }, [src.label, el("span", { class: "dim" }, ["↗"])])
              )
            )
          : el("p", { class: "muted", style: { fontSize: "12.5px" } }, [
              "Laga ini berasal dari generator jadwal/statistik tim. Impor skor & detail riil lewat `python -m pipeline.ingest_live --source openfootball --export-matches`.",
            ]),
      ]),
      el("div", { class: "card" }, [
        el("div", { class: "card-header" }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["Mengapa Posisi 2D Asli Butuh Sumber Berlisensi / Open Tracking"]),
            el("div", { class: "card-sub" }, ["Referensi industri & dataset tracking koordinat 25Hz/10Hz legal"]),
          ]),
          el("span", { class: "badge badge-epl" }, ["TRANSPARANSI"]),
        ]),
        el("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
          CREDIBLE_TRACKING_SOURCES.map((s) =>
            el("a", {
              href: safeUrl(s.url),
              target: "_blank",
              rel: "noopener noreferrer",
              style: {
                padding: "8px 10px",
                borderRadius: "8px",
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: "2px",
              },
            }, [
              el("div", { style: { display: "flex", justifyContent: "space-between", gap: "8px", alignItems: "center" } }, [
                el("strong", { style: { fontSize: "12.5px" } }, [`${s.name} ↗`]),
                el("span", { class: s.type === "PROPRIETARY" ? "badge badge-loss" : "badge badge-verified", style: { fontSize: "9.5px" } }, [s.type]),
              ]),
              el("span", { class: "muted", style: { fontSize: "11.5px" } }, [s.note]),
            ])
          )
        ),
      ]),
    ])
  );

  // Controls listeners
  btnPlay.addEventListener("click", () => {
    const s = replayStore.getState();
    replayStore.setState({ isPlaying: !s.isPlaying });
  });
  speedSelect.addEventListener("change", () => {
    replayStore.setState({ speed: Number(speedSelect.value) });
  });
  scrubber.addEventListener("input", () => {
    replayStore.setState({ timeSec: Number(scrubber.value), isPlaying: false });
  });

  // Draw momentum sparkline once
  const drawMomentum = () => {
    const rect = momCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(300, rect.width);
    const h = Math.max(40, rect.height);
    momCanvas.width = w * dpr;
    momCanvas.height = h * dpr;
    const ctx = momCanvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(8, 11, 17, 0.55)";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(148,163,184,0.22)";
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const samples = 110;
    for (let i = 0; i < samples; i++) {
      const t = (i / (samples - 1)) * durationSec;
      const st = sampleMatchState(match, t, replayIndex);
      const diff = (st.mom - 50) / 35; // -1..1
      const bw = Math.max(1.5, w / samples - 1);
      const bh = Math.min(h / 2 - 2, Math.abs(diff) * (h / 2));
      const x = (i / samples) * w;
      ctx.fillStyle = diff >= 0 ? match.home_color : match.away_color;
      ctx.globalAlpha = 0.55;
      ctx.fillRect(x, diff >= 0 ? h / 2 - bh : h / 2, bw, bh);
    }
    ctx.globalAlpha = 1;
  };
  requestAnimationFrame(drawMomentum);

  // Offscreen Broadcast Pitch Buffer (cached on resize -> zero per-frame turf/line redraw overhead)
  const pitchBuffer = document.createElement("canvas");
  let bufKey = "";
  const buildPitchBuffer = (cw, ch, dpr) => {
    const key = `${cw}x${ch}@${dpr}`;
    if (key === bufKey) return;
    bufKey = key;
    pitchBuffer.width = Math.round(cw * dpr);
    pitchBuffer.height = Math.round(ch * dpr);
    const bctx = pitchBuffer.getContext("2d");
    if (!bctx) return;
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pad = 18;
    const pw = cw - pad * 2;
    const ph = ch - pad * 2;
    const sx = (x) => pad + (x / PITCH_L) * pw;
    const sy = (y) => pad + (y / PITCH_W) * ph;
    const m2x = pw / PITCH_L;

    // Deep broadcast surround
    bctx.fillStyle = "#08241b";
    bctx.fillRect(0, 0, cw, ch);

    // 14 mowed grass bands
    const stripes = 14;
    for (let i = 0; i < stripes; i++) {
      bctx.fillStyle = i % 2 === 0 ? "#0f3f2f" : "#134c39";
      bctx.fillRect(pad + (i * pw) / stripes, pad, pw / stripes, ph);
    }

    // Subtle radial stadium floodlight sheen
    const grad = bctx.createRadialGradient(cw / 2, ch / 2, pw * 0.1, cw / 2, ch / 2, pw * 0.65);
    grad.addColorStop(0, "rgba(255,255,255,0.045)");
    grad.addColorStop(1, "rgba(0,0,0,0.22)");
    bctx.fillStyle = grad;
    bctx.fillRect(pad, pad, pw, ph);

    // Pitch lines
    bctx.strokeStyle = "rgba(241, 245, 249, 0.72)";
    bctx.lineWidth = 1.5;
    bctx.strokeRect(sx(0), sy(0), pw, ph);

    // Halfway line + Centre circle + Centre spot
    bctx.beginPath();
    bctx.moveTo(sx(52.5), sy(0));
    bctx.lineTo(sx(52.5), sy(PITCH_W));
    bctx.stroke();

    bctx.beginPath();
    bctx.arc(sx(52.5), sy(34), 9.15 * m2x, 0, Math.PI * 2);
    bctx.stroke();

    bctx.fillStyle = "rgba(241, 245, 249, 0.85)";
    bctx.beginPath();
    bctx.arc(sx(52.5), sy(34), 2.5, 0, Math.PI * 2);
    bctx.fill();

    // 18-yard & 6-yard boxes
    bctx.strokeRect(sx(0), sy(13.84), sx(16.5) - sx(0), sy(54.16) - sy(13.84));
    bctx.strokeRect(sx(88.5), sy(13.84), sx(105) - sx(88.5), sy(54.16) - sy(13.84));
    bctx.strokeRect(sx(0), sy(24.84), sx(5.5) - sx(0), sy(43.16) - sy(24.84));
    bctx.strokeRect(sx(99.5), sy(24.84), sx(105) - sx(99.5), sy(43.16) - sy(24.84));

    // Penalty spots (11m & 94m) + D-arcs outside the 18-yard box
    for (const [spotX, isLeft] of [[11, true], [94, false]]) {
      bctx.beginPath();
      bctx.arc(sx(spotX), sy(34), 2.2, 0, Math.PI * 2);
      bctx.fill();
      const ang = Math.acos(5.5 / 9.15);
      bctx.beginPath();
      if (isLeft) bctx.arc(sx(spotX), sy(34), 9.15 * m2x, -ang, ang);
      else bctx.arc(sx(spotX), sy(34), 9.15 * m2x, Math.PI - ang, Math.PI + ang);
      bctx.stroke();
    }

    // 4 Corner quarter-arcs
    const cr = Math.max(4, 1.5 * m2x);
    for (const [cx, cy, a0, a1] of [
      [sx(0), sy(0), 0, Math.PI / 2],
      [sx(105), sy(0), Math.PI / 2, Math.PI],
      [sx(105), sy(PITCH_W), Math.PI, Math.PI * 1.5],
      [sx(0), sy(PITCH_W), Math.PI * 1.5, Math.PI * 2],
    ]) {
      bctx.beginPath();
      bctx.arc(cx, cy, cr, a0, a1);
      bctx.stroke();
    }

    // Goal nets (mesh outside x=0 and x=105)
    const netDepth = Math.min(11, pad - 4);
    const gy1 = sy(30.34);
    const gy2 = sy(37.66);
    bctx.fillStyle = "rgba(241,245,249,0.12)";
    bctx.strokeStyle = "rgba(255,255,255,0.85)";
    bctx.lineWidth = 2;
    bctx.fillRect(sx(0) - netDepth, gy1, netDepth, gy2 - gy1);
    bctx.strokeRect(sx(0) - netDepth, gy1, netDepth, gy2 - gy1);
    bctx.fillRect(sx(105), gy1, netDepth, gy2 - gy1);
    bctx.strokeRect(sx(105), gy1, netDepth, gy2 - gy1);

    // Subtle team attack direction labels along top surround
    bctx.fillStyle = "rgba(241,245,249,0.45)";
    bctx.font = "700 9px JetBrains Mono, monospace";
    bctx.textBaseline = "middle";
    bctx.textAlign = "left";
    bctx.fillText(`${match.home_short} ATTACK →`, pad + 6, pad / 2);
    bctx.textAlign = "right";
    bctx.fillText(`← ${match.away_short} ATTACK`, cw - pad - 6, pad / 2);
  };

  // Smooth Low-Res Offscreen Voronoi Canvas (10x faster than main-canvas per-cell fills)
  const vorCanvas = document.createElement("canvas");
  vorCanvas.width = 56;
  vorCanvas.height = 36;
  const vorCtx = vorCanvas.getContext("2d");
  let lastVoronoiTs = 0;

  // Canvas 60fps Renderer
  const trail = /** @type {Array<{x:number,y:number}>} */ ([]);
  let lastDomSync = 0;
  let lastRenderedTime = startT;
  let lastActiveEventId = "";
  let rafId = 0;
  let lastFrame = performance.now();

  const renderPitch = (now) => {
    const dt = Math.min(0.08, (now - lastFrame) / 1000);
    lastFrame = now;

    const state = replayStore.getState();
    let t = state.timeSec;
    if (state.isPlaying) {
      t += dt * state.speed;
      if (t >= state.durationSec) {
        t = state.durationSec;
        replayStore.setState({ timeSec: t, isPlaying: false });
      } else {
        replayStore.setState({ timeSec: t });
      }
    }

    const rect = pitchCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(320, Math.round(rect.width));
    const ch = Math.max(200, Math.round(rect.height));
    if (pitchCanvas.width !== Math.round(cw * dpr) || pitchCanvas.height !== Math.round(ch * dpr)) {
      pitchCanvas.width = Math.round(cw * dpr);
      pitchCanvas.height = Math.round(ch * dpr);
    }

    const ctx = pitchCanvas.getContext("2d");
    if (ctx) {
      buildPitchBuffer(cw, ch, dpr);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(pitchBuffer, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const pad = 18;
      const pw = cw - pad * 2;
      const ph = ch - pad * 2;
      const sx = (x) => pad + (x / PITCH_L) * pw;
      const sy = (y) => pad + (y / PITCH_W) * ph;

      const sim = sampleMatchState(match, t, replayIndex);
      const actualFrame = match.tracking_tier === "ACTUAL" ? sampleActualKeyframes(match, t) : null;
      if (actualFrame) {
        sim.bx = actualFrame.bx;
        sim.by = actualFrame.by;
        sim.bz = actualFrame.bz;
        sim.poss = actualFrame.poss;
      }
      const players = actualFrame ? actualFrame.players : computePlayers(match, sim, t, replayIndex.subEvents);
      const carrier = findBallCarrier(players, sim, t);

      // 2. Optional Offscreen-Cached Voronoi Pitch Control (smooth & fast)
      if (state.overlays.voronoi && vorCtx) {
        if (now - lastVoronoiTs > 80 || !state.isPlaying) {
          lastVoronoiTs = now;
          const vw = vorCanvas.width;
          const vh = vorCanvas.height;
          vorCtx.clearRect(0, 0, vw, vh);
          for (let py = 0; py < vh; py++) {
            const my = ((py + 0.5) / vh) * PITCH_W;
            for (let px = 0; px < vw; px++) {
              const mx = ((px + 0.5) / vw) * PITCH_L;
              let bestDist = Infinity;
              let bestSide = "home";
              for (const p of players) {
                const d = (p.x - mx) ** 2 + (p.y - my) ** 2;
                if (d < bestDist) {
                  bestDist = d;
                  bestSide = p.side;
                }
              }
              vorCtx.fillStyle = bestSide === "home" ? `${match.home_color}38` : `${match.away_color}38`;
              vorCtx.fillRect(px, py, 1, 1);
            }
          }
        }
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(vorCanvas, pad, pad, pw, ph);
        ctx.restore();
      }

      // 3. Optional Zone 14 & Half-Spaces
      if (state.overlays.zones) {
        ctx.strokeStyle = "rgba(255,255,255,0.13)";
        ctx.setLineDash([4, 6]);
        ctx.lineWidth = 1;
        for (const zy of [13.84, 24.84, 43.16, 54.16]) {
          ctx.beginPath();
          ctx.moveTo(sx(0), sy(zy));
          ctx.lineTo(sx(PITCH_L), sy(zy));
          ctx.stroke();
        }
        ctx.fillStyle = "rgba(245, 158, 11, 0.09)";
        ctx.fillRect(sx(72), sy(24.84), sx(88.5) - sx(72), sy(43.16) - sy(24.84));
        ctx.setLineDash([]);
      }

      // 5. Optional Passing Network lines (connects nearest teammates of possessing team)
      if (state.overlays.passNet) {
        const teamPlayers = players.filter((p) => p.side === sim.poss);
        ctx.strokeStyle = sim.poss === "home" ? `${match.home_color}55` : `${match.away_color}55`;
        ctx.lineWidth = 1.25;
        for (let i = 0; i < teamPlayers.length; i++) {
          for (let j = i + 1; j < teamPlayers.length; j++) {
            const dist = Math.hypot(teamPlayers[i].x - teamPlayers[j].x, teamPlayers[i].y - teamPlayers[j].y);
            if (dist < 22) {
              ctx.beginPath();
              ctx.moveTo(sx(teamPlayers[i].x), sy(teamPlayers[i].y));
              ctx.lineTo(sx(teamPlayers[j].x), sy(teamPlayers[j].y));
              ctx.stroke();
            }
          }
        }
      }

      // 6. Ball trail & active event vector
      if (Math.abs(t - lastRenderedTime) > 45) {
        trail.length = 0;
      }
      lastRenderedTime = t;
      if (state.overlays.trail) {
        trail.push({ x: sim.bx, y: sim.by });
        if (trail.length > 26) trail.shift();
        if (trail.length > 2) {
          ctx.beginPath();
          trail.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(sx(pt.x), sy(pt.y));
            else ctx.lineTo(sx(pt.x), sy(pt.y));
          });
          ctx.strokeStyle = "rgba(250, 204, 21, 0.55)";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
      if (sim.ballLine) {
        ctx.strokeStyle = sim.ballLine.type === "GOAL" ? "#10B981" : sim.ballLine.type === "ASSIST" ? "#FACC15" : "#F43F5E";
        ctx.lineWidth = sim.ballLine.type === "ASSIST" ? 2.4 : 2.6;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(sx(sim.ballLine.x1), sy(sim.ballLine.y1));
        ctx.lineTo(sx(sim.ballLine.x2), sy(sim.ballLine.y2));
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (sim.eventBadge) {
        ctx.font = "700 10px JetBrains Mono, monospace";
        const bw = ctx.measureText(sim.eventBadge.text).width + 14;
        const bxPos = clamp(sx(sim.eventBadge.x) - bw / 2, pad + 4, cw - pad - bw - 4);
        const byPos = clamp(sy(sim.eventBadge.y) - 9, pad + 4, ch - pad - 20);
        ctx.fillStyle = "rgba(8, 11, 17, 0.86)";
        ctx.fillRect(bxPos, byPos, bw, 18);
        ctx.strokeStyle = sim.eventBadge.color;
        ctx.lineWidth = 1.4;
        ctx.strokeRect(bxPos, byPos, bw, 18);
        ctx.fillStyle = sim.eventBadge.color;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(sim.eventBadge.text, bxPos + bw / 2, byPos + 9);
      }

      // Event pulse ring
      if (sim.pulse > 0.02) {
        const ringR = 10 + (1 - sim.pulse) * 34;
        ctx.strokeStyle = sim.activeEvent.event_type === "GOAL"
          ? `rgba(16,185,129,${sim.pulse})`
          : `rgba(244,63,94,${sim.pulse})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(sx(sim.bx), sy(sim.by), ringR, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 7. Players (with glowing gold halo directly on active ball carrier!)
      const r = clamp(cw * 0.0155, 8, 12);
      for (const p of players) {
        const px = sx(p.x);
        const py = sy(p.y);
        const isCarrier = carrier && carrier.player.side === p.side && carrier.player.num === p.num;

        if (isCarrier) {
          const pulseWave = 0.5 + 0.5 * Math.sin(now * 0.008);
          ctx.beginPath();
          ctx.arc(px, py, r + 5 + pulseWave * 4, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(250, 204, 21, ${0.18 + pulseWave * 0.14})`;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(px, py, r + 4.5, 0, Math.PI * 2);
          ctx.strokeStyle = "#FACC15";
          ctx.lineWidth = 2.4;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(px, py + 2, r, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(0,0,0,0.3)";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fillStyle = p.side === "home" ? match.home_color : match.away_color;
        ctx.fill();
        ctx.lineWidth = isCarrier ? 2.4 : 1.8;
        ctx.strokeStyle = isCarrier ? "#FEF08A" : "#FFFFFF";
        ctx.stroke();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = `700 ${Math.max(8, Math.round(r * 0.85))}px JetBrains Mono, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(p.num), px, py + 0.5);

        if (state.overlays.names) {
          const nameTxt = isCarrier ? `★ ${p.label || p.role}` : (p.label || p.role);
          ctx.font = isCarrier ? "700 9.5px Inter, sans-serif" : "600 9px Inter, sans-serif";
          const tw = ctx.measureText(nameTxt).width + 8;
          const ly = py + r + 9;
          ctx.fillStyle = isCarrier ? "rgba(15, 23, 42, 0.86)" : "rgba(8, 11, 17, 0.62)";
          ctx.fillRect(px - tw / 2, ly - 5.5, tw, 11);
          ctx.fillStyle = isCarrier ? "#FEF08A" : "rgba(241,245,249,0.96)";
          ctx.fillText(nameTxt, px, ly + 0.5);
        }
      }

      // 8. Ball (with subtle loft shadow)
      const ballX = sx(sim.bx);
      const ballY = sy(sim.by);
      ctx.beginPath();
      ctx.arc(ballX, ballY + 2 + sim.bz * 4, 5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(0,0,0,0.38)";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(ballX, ballY - sim.bz * 6, 5.2 + sim.bz * 1.4, 0, Math.PI * 2);
      ctx.fillStyle = "#FACC15";
      ctx.fill();
      ctx.strokeStyle = "#0F172A";
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Throttle DOM text updates (~10Hz) for zero jank
      if (now - lastDomSync > 100 || !state.isPlaying) {
        lastDomSync = now;
        elClock.textContent = fmtClock(t);
        elPeriod.textContent = sim.period;
        elScore.textContent = `${sim.homeScore} – ${sim.awayScore}`;
        elXg.textContent = `xG: ${fmtNum(sim.homeXg, 2)} – ${fmtNum(sim.awayXg, 2)}`;
        elMom.textContent = `${match.home_short} Momentum: ${Math.round(sim.mom)}%`;
        scrubber.value = String(Math.round(t));
        btnPlay.textContent = state.isPlaying ? "❚❚ Pause" : "▶ Play";

        // Update Live Ball-Carrier Strip, Ball/Player Speed, Tactical Phase, Fullscreen HUD & Minute Highlight
        const nextSim = sampleMatchState(match, Math.min(durationSec, t + 0.5), replayIndex);
        const liveBallSpd = actualFrame?.ballSpeedKmh != null
          ? actualFrame.ballSpeedKmh
          : Math.min(122, +(Math.hypot(nextSim.bx - sim.bx, nextSim.by - sim.by) / 0.5 * 3.6).toFixed(1));
        let liveCarrierSpd = 0;
        if (carrier) {
          if (carrier.player.speed_kmh != null) liveCarrierSpd = Number(carrier.player.speed_kmh);
          else {
            const nextPlayers = computePlayers(match, nextSim, Math.min(durationSec, t + 0.5), replayIndex.subEvents);
            const np = nextPlayers.find((pl) => pl.side === carrier.player.side && pl.num === carrier.player.num);
            if (np) liveCarrierSpd = Math.min(34.5, +(Math.hypot(np.x - carrier.player.x, np.y - carrier.player.y) / 0.5 * 3.6).toFixed(1));
          }
        }
        elLiveSpeedMeta.textContent = `⚽ ${liveBallSpd.toFixed(1)} km/h · 🏃 ${liveCarrierSpd.toFixed(1)} km/h`;
        elPhasePill.textContent = sim.tacticalPhase || "OPEN PLAY";
        fsClockEl.textContent = elClock.textContent;
        fsPeriodEl.textContent = sim.period;
        fsScoreEl.textContent = elScore.textContent;
        fsPhaseEl.textContent = `${sim.tacticalPhase || "OPEN PLAY"} · ⚽ ${liveBallSpd.toFixed(0)} km/h`;
        if (carrier) {
          const normR = normalizeRole(carrier.player.role);
          const rm = ROLE_META[normR] || { color: "#475569" };
          const teamShort = carrier.player.side === "home" ? match.home_short : match.away_short;
          const liveP = getCumulativePossession(analytics, t);
          const cSec = liveP.map.get(carrier.key) || 0;
          const cPct = ((cSec / liveP.total) * 100).toFixed(1);
          elCarrierName.textContent = `#${carrier.player.num} ${carrier.player.label || carrier.player.role} (${teamShort})`;
          elCarrierRole.textContent = normR;
          elCarrierRole.style.background = rm.color;
          elCarrierMeta.textContent = `Durasi live: ${fmtPoss(cSec)} (${cPct}%) · Menit ${Math.floor(t / 60) + 1}'`;
          fsCarrierEl.textContent = `★ #${carrier.player.num} ${carrier.player.label || carrier.player.role} (${teamShort} · ${normR})`;
        }
        if (minuteCellNodes.size > 0) {
          const activeMin = Math.floor(t / 60) + 1;
          minuteCellNodes.forEach((node, mNum) => node.classList.toggle("active", mNum === activeMin));
        }
        if (kpiTab === "players" && kpiMode === "live" && liveRowCells.size > 0) {
          const liveP = getCumulativePossession(analytics, t);
          const sortedLive = [];
          liveRowCells.forEach((cells, key) => {
            const sec = liveP.map.get(key) || 0;
            const share = (sec / liveP.total) * 100;
            sortedLive.push({ key, cells, sec, share });
          });
          // Auto-order live table strictly descending by highest Share % (tie-break by seconds, then key)
          sortedLive.sort((a, b) => b.share - a.share || b.sec - a.sec || a.key.localeCompare(b.key));
          const maxLiveShare = Math.max(0.1, sortedLive[0]?.share || 0);
          for (const item of sortedLive) {
            item.cells.durEl.textContent = fmtPoss(item.sec);
            item.cells.shareEl.textContent = `${item.share.toFixed(1)}%`;
            item.cells.barEl.style.width = `${Math.min(100, (item.share / maxLiveShare) * 100)}%`;
          }
          const orderKey = sortedLive.map((item) => item.key).join(",");
          if (liveTbodyEl && orderKey !== lastLiveOrderKey) {
            const frag = document.createDocumentFragment();
            for (const item of sortedLive) frag.appendChild(item.cells.trEl);
            liveTbodyEl.appendChild(frag);
            lastLiveOrderKey = orderKey;
          }
          if (liveSnapshotBadge) {
            liveSnapshotBadge.textContent = `${sortedLive.length} pemain · s/d ${fmtClock(t)} · Auto-sort ↓`;
          }
        }

        if (sim.activeEvent && sim.activeEvent.event_id !== lastActiveEventId) {
          if (lastActiveEventId && eventNodes.has(lastActiveEventId)) {
            eventNodes.get(lastActiveEventId).classList.remove("active");
          }
          lastActiveEventId = sim.activeEvent.event_id;
          const activeEl = eventNodes.get(lastActiveEventId);
          if (activeEl) activeEl.classList.add("active");
        }
      }
    }

    rafId = requestAnimationFrame(renderPitch);
  };

  rafId = requestAnimationFrame(renderPitch);

  // Keyboard shortcuts
  const onKey = (e) => {
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (e.code === "Space") {
      e.preventDefault();
      replayStore.setState((s) => ({ isPlaying: !s.isPlaying }));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      replayStore.setState((s) => ({ timeSec: clamp(s.timeSec + 30, 0, s.durationSec), isPlaying: false }));
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      replayStore.setState((s) => ({ timeSec: clamp(s.timeSec - 30, 0, s.durationSec), isPlaying: false }));
    } else if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      toggleReplayFullscreen();
    } else if (e.key === "Escape" && replayStageShell.classList.contains("is-pseudo-fullscreen")) {
      replayStageShell.classList.remove("is-pseudo-fullscreen");
      syncFullscreenUi();
    }
  };
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", drawMomentum);

  return () => {
    cancelAnimationFrame(rafId);
    replayStore.setState({ isPlaying: false });
    if (isReplayFullscreen()) {
      replayStageShell.classList.remove("is-pseudo-fullscreen");
      try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen(); } catch {}
    }
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", drawMomentum);
    document.removeEventListener("fullscreenchange", syncFullscreenUi);
    document.removeEventListener("webkitfullscreenchange", syncFullscreenUi);
  };
}
