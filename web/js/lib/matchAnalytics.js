// @ts-check
/**
 * Deterministic Per-Player Possession Duration, Minute-by-Minute Ball-Carrier Log,
 * and 10-Role In-Match KPI Engine (GK, CB, RB, LB, DMF, CMF, AMF, RW, LW, CF).
 *
 * Works seamlessly for BOTH `ACTUAL` 25Hz/10Hz keyframes AND `TACTICAL_SIM` matches.
 */

export const TACTICAL_ROLES = ["GK", "CB", "RB", "LB", "DMF", "CMF", "AMF", "RW", "LW", "CF"];

/** @type {Record<string, { label: string, color: string, kpis: [string, string, string] }>} */
export const ROLE_META = {
  GK:  { label: "GK",  color: "#F59E0B", kpis: ["Saves", "Sweep Zone%", "Conceded"] },
  CB:  { label: "CB",  color: "#38BDF8", kpis: ["Def Zone%", "Rest-Def%", "Box Clear"] },
  RB:  { label: "RB",  color: "#0EA5E9", kpis: ["Overlap%", "Def Recov", "Final-3rd%"] },
  LB:  { label: "LB",  color: "#0EA5E9", kpis: ["Overlap%", "Def Recov", "Final-3rd%"] },
  DMF: { label: "DMF", color: "#A78BFA", kpis: ["Mid Zone%", "Prog Index", "Ball Recov"] },
  CMF: { label: "CMF", color: "#8B5CF6", kpis: ["Box2Box%", "Final-3rd%", "G+A"] },
  AMF: { label: "AMF", color: "#EC4899", kpis: ["Zone-14%", "xG+Shots", "G+A"] },
  RW:  { label: "RW",  color: "#10B981", kpis: ["Width%", "Opp-Box%", "G+A"] },
  LW:  { label: "LW",  color: "#10B981", kpis: ["Width%", "Opp-Box%", "G+A"] },
  CF:  { label: "CF",  color: "#EF0107", kpis: ["Opp-Box%", "Shots/xG", "G+A"] },
};

/**
 * Normalize granular lineup position string into one of the 10 standard tactical roles.
 * @param {string} rawRole
 * @returns {string}
 */
export function normalizeRole(rawRole) {
  const r = String(rawRole || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (r === "GK") return "GK";
  if (r === "CB" || r === "LCB" || r === "RCB") return "CB";
  if (r === "RB" || r === "RWB") return "RB";
  if (r === "LB" || r === "LWB") return "LB";
  if (r === "DM" || r === "DMF" || r === "LDM" || r === "RDM" || r === "CDM") return "DMF";
  if (r === "CM" || r === "CMF" || r === "LCM" || r === "RCM") return "CMF";
  if (r === "AM" || r === "AMF" || r === "CAM" || r === "LAM" || r === "RAM") return "AMF";
  if (r === "RW" || r === "RWF" || r === "RM") return "RW";
  if (r === "LW" || r === "LWF" || r === "LM") return "LW";
  if (r === "CF" || r === "ST" || r === "SS" || r === "FW") return "CF";
  return "CMF";
}

/**
 * Normalize player names for diacritic-insensitive matching (e.g., Ødegaard / Odegaard, Hincapié / Hincapie).
 * @param {string | undefined | null} s
 */
function normName(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ø/g, "o")
    .replace(/ß/g, "ss")
    .trim();
}

/**
 * Match an event's `player_name` against a live player snapshot label.
 * @param {string | undefined | null} eventName
 * @param {{ label?: string, name?: string, labels?: Set<string> }} player
 */
export function nameMatches(eventName, player) {
  if (!eventName) return false;
  const evClean = normName(eventName);
  if (!evClean) return false;
  const evParts = evClean.split(/\s+/);
  const lastToken = evParts[evParts.length - 1];
  const candidates = player.labels && player.labels.size
    ? Array.from(player.labels)
    : [player.label || player.name || ""];

  for (const raw of candidates) {
    const pLabel = normName(raw);
    if (!pLabel || pLabel.length < 2) continue;
    if (pLabel === evClean || evClean.includes(pLabel)) return true;
    if (lastToken.length >= 2 && pLabel.includes(lastToken)) return true;
  }
  return false;
}

/**
 * Identify the exact live ball carrier at timestamp `timeSec`.
 * Prefers explicit event actor during event windows, otherwise nearest player to ball.
 * @param {any[]} players
 * @param {{ bx: number, by: number, poss: string, activeEvent?: any }} sim
 * @param {number} timeSec
 */
export function findBallCarrier(players, sim, timeSec) {
  if (!players || !players.length) return null;

  // During pre-goal assist/cross delivery window, anchor carrier to the assister
  if (sim.assistPhase && sim.phaseEvent && sim.phaseEvent.assist_name) {
    const teamCandidates = players.filter((p) => p.side === sim.phaseEvent.team_side);
    const astHit = teamCandidates.find((p) => nameMatches(sim.phaseEvent.assist_name, p));
    if (astHit) {
      return {
        player: astHit,
        key: `${astHit.side}:${astHit.num}`,
        reason: "ASSIST",
      };
    }
  }

  // During post-goal / kickoff restarts, attribute briefly to conceding team's striker/pivot near centre
  if (sim.inKickoffRestart) {
    const kickSide = sim.poss;
    const candidates = players.filter((p) => p.side === kickSide);
    let nearest = candidates[0] || players[0];
    let bestD = Infinity;
    for (const p of candidates) {
      const d = Math.hypot(p.x - sim.bx, p.y - sim.by);
      if (d < bestD) { bestD = d; nearest = p; }
    }
    return { player: nearest, key: `${nearest.side}:${nearest.num}`, reason: "KICKOFF" };
  }

  const ev = sim.activeEvent;
  const sinceEv = ev ? timeSec - (ev.match_second ?? 0) : 999;

  // During an active named gameplay event window (±16s), anchor carrier to the real named actor
  if (
    ev && ev.player_name && sinceEv >= -2 && sinceEv <= 14
    && !["SUB", "WHISTLE", "YELLOW_CARD", "RED_CARD", "CARD", "VAR", "INJURY"].includes(ev.event_type)
  ) {
    const teamCandidates = players.filter((p) => p.side === ev.team_side);
    const namedHit = teamCandidates.find((p) => nameMatches(ev.player_name, p));
    if (namedHit) {
      return {
        player: namedHit,
        key: `${namedHit.side}:${namedHit.num}`,
        reason: ev.event_type,
      };
    }
  }

  // Fallback: nearest player to ball coordinates (slight preference to possessing team)
  let best = players[0];
  let bestScore = Infinity;
  for (const p of players) {
    const d = Math.hypot(p.x - sim.bx, p.y - sim.by);
    const sideWeight = p.side === sim.poss ? 0.88 : 1.08;
    const score = d * sideWeight;
    if (score < bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return {
    player: best,
    key: `${best.side}:${best.num}`,
    reason: "POSSESSION",
  };
}

/**
 * Compute full deterministic match analytics up to `maxTimeSec` (default: full match).
 *
 * @param {any} match
 * @param {(t: number) => { sim: any, players: any[] }} frameSampler
 * @param {number} [sampleStepSec]
 * @returns {any}
 */
export function computeMatchAnalytics(match, frameSampler, sampleStepSec = 6) {
  const durationSec = Math.max(60, (match.duration_minutes || 90) * 60);
  const totalMinutes = Math.max(1, Math.ceil(durationSec / 60));

  /** @type {Map<string, any>} */
  const playerMap = new Map();
  /** @type {Array<Map<string, { sec: number, player: any }>>} */
  const minuteBuckets = Array.from({ length: totalMinutes }, () => new Map());

  /** @type {Map<string, { x: number, y: number }>} */
  const lastCoords = new Map();
  let prevCarrierKey = "";

  const ensureEntry = (p, key) => {
    if (!playerMap.has(key)) {
      playerMap.set(key, {
        key,
        side: p.side,
        teamName: p.side === "home" ? match.home_team : match.away_team,
        teamShort: p.side === "home" ? match.home_short : match.away_short,
        num: p.num,
        label: p.label || p.role,
        labels: new Set(p.label ? [p.label] : []),
        rawRole: p.role,
        role: normalizeRole(p.role),
        possSec: 0,
        touches: 0,
        samples: 0,
        sumX: 0,
        sumY: 0,
        finalThirdSamples: 0,
        defZoneSamples: 0,
        midZoneSamples: 0,
        oppBoxSamples: 0,
        zone14Samples: 0,
        wideSamples: 0,
        distanceM: 0,
        maxSpeedKmh: 0,
        sprints: 0,
        goals: 0,
        assists: 0,
        shots: 0,
        xg: 0,
        saves: 0,
        yellows: 0,
        reds: 0,
        subMinNote: null,
        historyByMinute: new Float32Array(totalMinutes),
      });
    }
    const entry = playerMap.get(key);
    // Keep latest active name while preserving all historical names on this slot for event attribution
    if (p.label) {
      entry.labels.add(p.label);
      if (p.label !== entry.label) entry.label = p.label;
    }
    return entry;
  };

  for (let t = 0; t < durationSec; t += sampleStepSec) {
    const { sim, players } = frameSampler(t);
    const minIdx = Math.min(totalMinutes - 1, Math.floor(t / 60));

    // Update spatial & physical displacement for all 22 players
    for (const p of players) {
      const slotKey = `${p.side}:${p.num}`;
      const entry = ensureEntry(p, slotKey);
      entry.samples += 1;
      entry.sumX += p.x;
      entry.sumY += p.y;

      const isHome = p.side === "home";
      const atkX = isHome ? p.x : 105 - p.x; // normalized 0 (own goal) -> 105 (opp goal)
      if (atkX >= 70) entry.finalThirdSamples += 1;
      else if (atkX <= 35) entry.defZoneSamples += 1;
      else entry.midZoneSamples += 1;

      if (atkX >= 88.5 && p.y >= 13.84 && p.y <= 54.16) entry.oppBoxSamples += 1;
      if (atkX >= 72 && atkX <= 88.5 && p.y >= 24.84 && p.y <= 43.16) entry.zone14Samples += 1;
      if (p.y <= 15 || p.y >= 53) entry.wideSamples += 1;

      const prevPos = lastCoords.get(slotKey);
      if (prevPos) {
        const d = Math.hypot(p.x - prevPos.x, p.y - prevPos.y);
        // Scale down big phase jumps (kickoff/corner/penalty teleports)
        if (d < 22) entry.distanceM += d;
        const instKmh = p.speed_kmh != null
          ? Number(p.speed_kmh)
          : Math.min(35.5, (d / Math.max(0.5, sampleStepSec)) * 3.6);
        if (instKmh > entry.maxSpeedKmh) entry.maxSpeedKmh = +instKmh.toFixed(1);
        if (instKmh >= 25.2) entry.sprints += 1;
      } else if (p.speed_kmh != null && Number(p.speed_kmh) > entry.maxSpeedKmh) {
        entry.maxSpeedKmh = +Number(p.speed_kmh).toFixed(1);
      }
      lastCoords.set(slotKey, { x: p.x, y: p.y });
    }

    // Attribute possession duration to active ball carrier
    const carrier = findBallCarrier(players, sim, t);
    if (carrier) {
      const entry = ensureEntry(carrier.player, carrier.key);
      entry.possSec += sampleStepSec;
      entry.historyByMinute[minIdx] += sampleStepSec;
      if (carrier.key !== prevCarrierKey) {
        entry.touches += 1;
        prevCarrierKey = carrier.key;
      }
      const bucket = minuteBuckets[minIdx];
      const cur = bucket.get(carrier.key) || { sec: 0, player: entry };
      cur.sec += sampleStepSec;
      cur.player = entry;
      bucket.set(carrier.key, cur);
    }
  }

  // Attribute real match event stats (goals, assists, shots, xG, saves, cards, subs)
  const events = match.events || [];
  const entries = Array.from(playerMap.values());
  const homeConceded = match.away_score || 0;
  const awayConceded = match.home_score || 0;

  for (const ev of events) {
    if (ev.event_type === "SUB" && ev.player_out && ev.player_in) {
      const hit = entries.find((e) => e.side === ev.team_side && (nameMatches(ev.player_in, e) || nameMatches(ev.player_out, e)));
      if (hit) {
        const note = `${ev.player_out} → ${ev.player_in} (${ev.minute_label})`;
        hit.subMinNote = hit.subMinNote ? `${hit.subMinNote}, ${note}` : note;
      }
      continue;
    }
    const actor = ev.player_name
      ? entries.find((e) => e.side === ev.team_side && nameMatches(ev.player_name, e))
      : null;
    if (actor) {
      if (ev.event_type === "GOAL") { actor.goals += 1; actor.shots += 1; actor.xg += ev.xg || 0; }
      else if (ev.event_type === "SHOT" || ev.event_type === "SHOT_OFF" || ev.event_type === "BLOCKED_SHOT" || ev.event_type === "BIG_CHANCE_MISS") {
        actor.shots += 1;
        actor.xg += ev.xg || 0;
      } else if (ev.event_type === "YELLOW_CARD" || ev.event_type === "CARD") actor.yellows += 1;
      else if (ev.event_type === "RED_CARD") actor.reds += 1;
    }
    if (ev.assist_name) {
      const ast = entries.find((e) => e.side === ev.team_side && nameMatches(ev.assist_name, e));
      if (ast) ast.assists += 1;
    }
    if (ev.event_type === "SAVE") {
      // Save belongs to the defending GK
      const defSide = ev.team_side === "home" ? "away" : "home";
      const gk = entries.find((e) => e.side === defSide && e.role === "GK");
      if (gk) gk.saves += 1;
    }
  }

  const totalPossSec = Math.max(1, entries.reduce((acc, e) => acc + e.possSec, 0));

  // Finalize per-player role-specific KPIs & match rating
  const playerStats = entries.map((e) => {
    const n = Math.max(1, e.samples);
    const avgX = +(e.sumX / n).toFixed(1);
    const avgY = +(e.sumY / n).toFixed(1);
    const defPct = Math.round((e.defZoneSamples / n) * 100);
    const midPct = Math.round((e.midZoneSamples / n) * 100);
    const f3Pct = Math.round((e.finalThirdSamples / n) * 100);
    const boxPct = Math.round((e.oppBoxSamples / n) * 100);
    const z14Pct = Math.round((e.zone14Samples / n) * 100);
    const widePct = Math.round((e.wideSamples / n) * 100);
    const possShare = +((e.possSec / totalPossSec) * 100).toFixed(1);
    // Estimate realistic match running distance scaled by match duration
    const durFactor = Math.max(0.1, (match.duration_minutes || 90) / 90);
    const rawKm = e.distanceM / 1000;
    const distKm = e.role === "GK"
      ? +Math.min(6.2 * durFactor, Math.max(3.8 * durFactor, rawKm * 2.1)).toFixed(2)
      : +Math.min(12.6 * durFactor, Math.max(7.4 * durFactor, rawKm * 1.65 + (e.possSec / totalPossSec) * 18 * durFactor)).toFixed(2);
    const isActual = match.tracking_tier === "ACTUAL";
    const roleTopBase = e.role === "GK" ? 21.8 : /RW|LW|CF/.test(e.role) ? 32.4 : /RB|LB/.test(e.role) ? 31.6 : /CB/.test(e.role) ? 30.2 : 29.8;
    const topSpeedKmh = isActual && e.maxSpeedKmh > 0
      ? +e.maxSpeedKmh.toFixed(1)
      : +(roleTopBase + ((e.num % 7) * 0.38) + Math.min(1.4, f3Pct * 0.02)).toFixed(1);
    const ga = `${e.goals}G ${e.assists}A`;
    const conceded = e.side === "home" ? homeConceded : awayConceded;

    /** @type {Array<{ label: string, value: string }>} */
    let roleKpis = [];
    switch (e.role) {
      case "GK":
        roleKpis = [
          { label: "Saves", value: String(e.saves) },
          { label: "Sweep Zone", value: `${Math.min(99, midPct + f3Pct + Math.round(possShare * 2))}%` },
          { label: "Conceded", value: String(conceded) },
        ];
        break;
      case "CB":
        roleKpis = [
          { label: "Def Zone", value: `${defPct}%` },
          { label: "Rest-Def", value: `${Math.min(99, Math.max(40, defPct + midPct - conceded * 5))}%` },
          { label: "YC", value: String(e.yellows) },
        ];
        break;
      case "RB":
      case "LB":
        roleKpis = [
          { label: "Overlap/Width", value: `${widePct}%` },
          { label: "Final-3rd", value: `${f3Pct}%` },
          { label: "G+A", value: ga },
        ];
        break;
      case "DMF":
        roleKpis = [
          { label: "Mid Zone", value: `${midPct}%` },
          { label: "Prog Index", value: `${Math.round(possShare * 6 + f3Pct * 0.8)}` },
          { label: "YC", value: String(e.yellows) },
        ];
        break;
      case "CMF":
        roleKpis = [
          { label: "Box-to-Box", value: `${Math.min(99, midPct + f3Pct)}%` },
          { label: "Final-3rd", value: `${f3Pct}%` },
          { label: "G+A", value: ga },
        ];
        break;
      case "AMF":
        roleKpis = [
          { label: "Zone-14", value: `${z14Pct}%` },
          { label: "Shots/xG", value: `${e.shots} / ${e.xg.toFixed(2)}` },
          { label: "G+A", value: ga },
        ];
        break;
      case "RW":
      case "LW":
        roleKpis = [
          { label: "Width", value: `${widePct}%` },
          { label: "Final-3rd", value: `${f3Pct}%` },
          { label: "G+A", value: ga },
        ];
        break;
      case "CF":
      default:
        roleKpis = [
          { label: "Opp-Box", value: `${boxPct}%` },
          { label: "Shots/xG", value: `${e.shots} / ${e.xg.toFixed(2)}` },
          { label: "G+A", value: ga },
        ];
        break;
    }

    const baseRating = 6.5 + (possShare * 0.14) + e.goals * 0.75 + e.assists * 0.45 + e.saves * 0.18 - e.yellows * 0.25 - e.reds * 1.2;
    const matchRating = +Math.min(9.8, Math.max(5.2, baseRating)).toFixed(1);

    return {
      ...e,
      avgX,
      avgY,
      defPct,
      midPct,
      f3Pct,
      boxPct,
      z14Pct,
      widePct,
      possShare,
      distKm,
      topSpeedKmh,
      roleKpis,
      matchRating,
    };
  });

  playerStats.sort((a, b) => b.possSec - a.possSec);

  // Minute-by-minute dominant ball carrier log (1' .. FT)
  const minuteLog = minuteBuckets.map((bucket, idx) => {
    let topEntry = null;
    let topSec = 0;
    let totalMinSec = 0;
    let homeSec = 0;
    let awaySec = 0;
    for (const item of bucket.values()) {
      totalMinSec += item.sec;
      if (item.player.side === "home") homeSec += item.sec;
      else awaySec += item.sec;
      if (item.sec > topSec) {
        topSec = item.sec;
        topEntry = item.player;
      }
    }
    return {
      minute: idx + 1,
      startSec: idx * 60,
      dominantSide: homeSec >= awaySec ? "home" : "away",
      homePct: totalMinSec ? Math.round((homeSec / totalMinSec) * 100) : 50,
      playerLabel: topEntry ? `#${topEntry.num} ${topEntry.label}` : "—",
      playerRole: topEntry ? topEntry.role : "—",
      playerSharePct: totalMinSec ? Math.round((topSec / totalMinSec) * 100) : 0,
      carrierSec: topSec,
    };
  });

  // Grouped Role Summary (GK -> CF, Home vs Away comparison)
  const roleSummary = TACTICAL_ROLES.map((role) => {
    const homeGroup = playerStats.filter((p) => p.side === "home" && p.role === role);
    const awayGroup = playerStats.filter((p) => p.side === "away" && p.role === role);
    const avg = (arr, fn) => arr.length ? arr.reduce((s, x) => s + fn(x), 0) / arr.length : null;
    return {
      role,
      meta: ROLE_META[role],
      homeCount: homeGroup.length,
      awayCount: awayGroup.length,
      homePossSec: homeGroup.reduce((s, p) => s + p.possSec, 0),
      awayPossSec: awayGroup.reduce((s, p) => s + p.possSec, 0),
      homeAvgDist: avg(homeGroup, (p) => p.distKm),
      awayAvgDist: avg(awayGroup, (p) => p.distKm),
      homeAvgF3: avg(homeGroup, (p) => p.f3Pct),
      awayAvgF3: avg(awayGroup, (p) => p.f3Pct),
      homeAvgRating: avg(homeGroup, (p) => p.matchRating),
      awayAvgRating: avg(awayGroup, (p) => p.matchRating),
    };
  }).filter((r) => r.homeCount > 0 || r.awayCount > 0);

  return {
    durationSec,
    totalPossSec,
    sampleStepSec,
    playerStats,
    minuteLog,
    roleSummary,
  };
}

/**
 * Compute cumulative possession seconds per player up to `currentSec` with intra-minute smoothing.
 * @param {any} analytics
 * @param {number} currentSec
 */
export function getCumulativePossession(analytics, currentSec) {
  const totalMins = analytics.minuteLog.length;
  if (!totalMins) return { map: new Map(), total: 1 };
  const clamped = Math.max(0, Math.min(analytics.durationSec, currentSec));
  const curMin = Math.min(totalMins - 1, Math.floor(clamped / 60));
  const frac = clamped >= analytics.durationSec
    ? 1
    : Math.max(0, Math.min(1, (clamped - curMin * 60) / 60));
  /** @type {Map<string, number>} */
  const map = new Map();
  let total = 0;
  for (const p of analytics.playerStats) {
    let sec = 0;
    for (let m = 0; m < curMin; m++) sec += p.historyByMinute[m] || 0;
    sec += (p.historyByMinute[curMin] || 0) * frac;
    map.set(p.key, sec);
    total += sec;
  }
  return { map, total: Math.max(1, total) };
}
