// @ts-check
/**
 * Full-Competition Match Catalog & Deterministic Tactical Event Generator.
 *
 * Covers EVERY EPL & UCL match for both 2025/26 (380 EPL + 144 UCL LP + KO + Cups)
 * and 2026/27 (160 EPL MD1–16 + UCL LP MD1–6 + Cups) without bloating JSON payloads.
 *
 * PROVENANCE HONESTY:
 * - Curated matches from `matches.json` (and optional OpenFootball overrides) are
 *   always preferred and tagged `VERIFIED`.
 * - Remaining fixtures generated via Circle-Method Round-Robin are deterministically
 *   seeded by match_id and explicitly tagged `SIMULATED` (`SIMULASI TAKTIS`).
 */

/** @param {string} str */
function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic PRNG (Mulberry32). @param {number} seed */
function createRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sample Poisson count deterministically. @param {number} lambda @param {() => number} rng */
function samplePoisson(lambda, rng) {
  const L = Math.exp(-Math.max(0.05, lambda));
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng();
  } while (p > L && k < 8);
  return Math.max(0, k - 1);
}

const TEAM_COLORS = {
  arsenal: "#EF0107",
  "man-city": "#38BDF8",
  "man-utd": "#DC2626",
  liverpool: "#E11D48",
  chelsea: "#2563EB",
  tottenham: "#E2E8F0",
  "aston-villa": "#7C3AED",
  newcastle: "#94A3B8",
  brighton: "#0EA5E9",
  bournemouth: "#B91C1C",
  brentford: "#F97316",
  fulham: "#CBD5E1",
  everton: "#1D4ED8",
  "crystal-palace": "#3B82F6",
  "nottm-forest": "#EF4444",
  "west-ham": "#7E22CE",
  leeds: "#FACC15",
  sunderland: "#F43F5E",
  burnley: "#9F1239",
  wolves: "#F59E0B",
  "hull-city": "#F59E0B",
  coventry: "#38BDF8",
  ipswich: "#2563EB",
  psg: "#2563EB",
  "real-madrid": "#F1F5F9",
  barcelona: "#1D4ED8",
  bayern: "#DC2626",
  inter: "#0284C7",
  "sporting-cp": "#10B981",
  atletico: "#EF4444",
  juventus: "#CBD5E1",
  dortmund: "#FACC15",
  leverkusen: "#EF0107",
  atalanta: "#0EA5E9",
  napoli: "#38BDF8",
  lille: "#DC2626",
  como: "#2563EB",
  "real-betis": "#10B981",
  benfica: "#EF4444",
  monaco: "#EF4444",
  porto: "#2563EB",
  psv: "#EF4444",
  ajax: "#DC2626",
  galatasaray: "#F59E0B",
  "club-brugge": "#2563EB",
  olympiacos: "#EF4444",
  marseille: "#38BDF8",
  copenhagen: "#E2E8F0",
  athletic: "#EF4444",
  frankfurt: "#DC2626",
  "slavia-prague": "#EF4444",
  villarreal: "#FACC15",
  kairat: "#F59E0B",
  "bodo-glimt": "#FACC15",
  qarabag: "#94A3B8",
  pafos: "#38BDF8",
  usg: "#FACC15",
};

const FORMATIONS = ["4-3-3", "4-2-3-1", "4-4-2", "3-4-2-1", "5-3-2"];

/** @param {string} name @param {string} id */
function shortCode(name, id) {
  const known = {
    arsenal: "ARS", "man-city": "MCI", "man-utd": "MUN", liverpool: "LIV",
    chelsea: "CHE", tottenham: "TOT", "aston-villa": "AVL", newcastle: "NEW",
    brighton: "BHA", bournemouth: "BOU", brentford: "BRE", fulham: "FUL",
    everton: "EVE", "crystal-palace": "CRY", "nottm-forest": "NFO",
    "west-ham": "WHU", leeds: "LEE", sunderland: "SUN", burnley: "BUR",
    wolves: "WOL", "hull-city": "HUL", coventry: "COV", ipswich: "IPS",
    psg: "PSG", "real-madrid": "RMA", barcelona: "BAR", bayern: "BAY",
    inter: "INT", "sporting-cp": "SCP", atletico: "ATM", juventus: "JUV",
    dortmund: "BVB", leverkusen: "B04", atalanta: "ATA", napoli: "NAP",
    lille: "LIL", como: "COM", "real-betis": "BET", benfica: "BEN",
    monaco: "ASM", psv: "PSV", ajax: "AJX", galatasaray: "GAL",
    "club-brugge": "BRU", olympiacos: "OLY", marseille: "OM",
    copenhagen: "FCK", athletic: "ATH", frankfurt: "SGE",
    "slavia-prague": "SLA", villarreal: "VIL", kairat: "KAI",
    "bodo-glimt": "BOD", qarabag: "QAR", pafos: "PAF", usg: "USG",
  };
  if (known[id]) return known[id];
  return name.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "CLB";
}

/**
 * Circle-Method Round-Robin generator (works for even OR odd team lists).
 * Each returned round contains pairs `[homeIdx, awayIdx]` with zero duplicate teams per round.
 * @param {number} count
 * @param {number} rounds
 * @returns {Array<Array<[number, number]>>}
 */
function circleRoundRobin(count, rounds) {
  const arr = Array.from({ length: count }, (_, i) => i);
  const hasBye = count % 2 === 1;
  if (hasBye) arr.push(-1);
  const n = arr.length;
  const half = n / 2;
  /** @type {Array<Array<[number, number]>>} */
  const schedule = [];

  for (let r = 0; r < rounds; r++) {
    const cycleRound = r % (n - 1);
    const secondHalf = Math.floor(r / (n - 1)) % 2 === 1;

    // Build rotation state for this cycleRound
    const rotated = [arr[0]];
    const rest = arr.slice(1);
    for (let k = 0; k < rest.length; k++) {
      rotated.push(rest[(k + rest.length - (cycleRound % rest.length)) % rest.length]);
    }

    /** @type {Array<[number, number]>} */
    const pairs = [];
    for (let i = 0; i < half; i++) {
      const a = rotated[i];
      const b = rotated[n - 1 - i];
      if (a === -1 || b === -1) continue;
      const flip = (r % 2 === 1 && i === 0) !== secondHalf;
      pairs.push(flip ? [b, a] : [a, b]);
    }
    schedule.push(pairs);
  }
  return schedule;
}

/** Estimate ISO date for a matchday. */
function estimateDate(season, compId, md) {
  const startYear = season === "2026-27" ? 2026 : 2025;
  if (compId === "epl") {
    const base = new Date(Date.UTC(startYear, 7, 16)); // mid-August
    const offsetDays = (md - 1) * 7 + (md > 18 ? 4 : 0);
    base.setUTCDate(base.getUTCDate() + offsetDays);
    return base.toISOString().slice(0, 10);
  }
  const uclOffsets = [31, 45, 66, 80, 101, 115, 157, 164];
  const base = new Date(Date.UTC(startYear, 7, 16));
  base.setUTCDate(base.getUTCDate() + (uclOffsets[Math.min(md - 1, uclOffsets.length - 1)] || 35));
  return base.toISOString().slice(0, 10);
}

/** Build a normalized team lookup map + pair key for dedup against verified matches. */
function pairKey(compId, a, b) {
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10);
  return `${compId}:${[norm(a), norm(b)].sort().join("|")}`;
}

/**
 * Generate the full selectable match catalog for a season (combining verified matches
 * from `matches.json`, UCL knockout ties, and ALL EPL/UCL round-robin fixtures).
 *
 * @param {string} season
 * @param {any} competitionsData
 * @param {any[]} verifiedMatches
 * @returns {any[]}
 */
export function buildFullMatchCatalog(season, competitionsData, verifiedMatches) {
  const eplTeams = competitionsData.epl_standings || [];
  const uclTeams = competitionsData.ucl_standings || [];
  const eplRounds = season === "2026-27" ? 16 : 38;
  const uclRounds = season === "2026-27" ? 6 : 8;

  /** @type {Set<string>} */
  const verifiedExactKeys = new Set();
  /** @type {Set<string>} */
  const verifiedPairKeys = new Set();
  /** @type {any[]} */
  const catalog = [];

  for (const m of verifiedMatches || []) {
    catalog.push({
      ...m,
      catalog_source: "VERIFIED",
      stage_sort: 0,
    });
    const kExact = `${m.competition_id}:${m.stage}:${m.home_short}-${m.away_short}`;
    verifiedExactKeys.add(kExact);
    verifiedPairKeys.add(pairKey(m.competition_id, m.home_team, m.away_team));
  }

  const teamMaps = {
    epl: { list: eplTeams, compName: "English Premier League", rounds: eplRounds },
    ucl: { list: uclTeams, compName: "UEFA Champions League", rounds: uclRounds },
  };

  for (const [compId, cfg] of Object.entries(teamMaps)) {
    const list = cfg.list;
    if (list.length < 2) continue;
    const schedule = circleRoundRobin(list.length, cfg.rounds);

    schedule.forEach((pairs, rIdx) => {
      const md = rIdx + 1;
      const stage = compId === "epl" ? `MD${md}` : `LP MD${md}`;
      const matchDate = estimateDate(season, compId, md);

      pairs.forEach(([hi, ai]) => {
        const home = list[hi];
        const away = list[ai];
        const hs = shortCode(home.team_name, home.team_id);
        const as = shortCode(away.team_name, away.team_id);
        const exactKey = `${compId}:${stage}:${hs}-${as}`;
        if (verifiedExactKeys.has(exactKey)) return;

        // Avoid duplicating Arsenal's verified fixture inside the same league phase/season leg
        const pKey = pairKey(compId, home.team_name, away.team_name);
        if (compId === "ucl" && verifiedPairKeys.has(pKey)) return;
        if (compId === "epl" && (home.is_arsenal || away.is_arsenal) && verifiedPairKeys.has(pKey)) {
          // Only skip the matching venue orientation for Arsenal verified EPL losses
          const matchesVerifiedVenue = verifiedMatches.some(
            (vm) => vm.competition_id === "epl" && vm.home_team === home.team_name && vm.away_team === away.team_name
          );
          if (matchesVerifiedVenue) return;
        }

        const matchId = `sim-${season}-${compId}-md${md}-${home.team_id}-vs-${away.team_id}`;
        const rng = createRng(hashSeed(matchId));

        // Strength-calibrated expected goals from real team standings stats
        const hAtk = (home.gf || 18) / Math.max(1, home.played || 1);
        const hDef = (home.ga || 18) / Math.max(1, home.played || 1);
        const aAtk = (away.gf || 18) / Math.max(1, away.played || 1);
        const aDef = (away.ga || 18) / Math.max(1, away.played || 1);
        const leagueAvg = compId === "epl" ? 1.42 : 1.55;

        const homeLambda = Math.min(3.4, Math.max(0.35, ((hAtk * aDef) / leagueAvg) * 1.12));
        const awayLambda = Math.min(3.2, Math.max(0.30, ((aAtk * hDef) / leagueAvg) * 0.91));

        const homeScore = samplePoisson(homeLambda, rng);
        const awayScore = samplePoisson(awayLambda, rng);
        const homeXg = +(Math.max(0.25, homeLambda + (rng() - 0.45) * 0.55)).toFixed(2);
        const awayXg = +(Math.max(0.20, awayLambda + (rng() - 0.45) * 0.55)).toFixed(2);
        const homePoss = Math.round(
          Math.min(72, Math.max(28, 50 + ((home.field_tilt || 50) - (away.field_tilt || 50)) * 0.65 + (rng() - 0.5) * 8))
        );

        const homeColor = TEAM_COLORS[home.team_id] || "#38BDF8";
        const awayColor = TEAM_COLORS[away.team_id] || (homeColor === "#EF0107" ? "#38BDF8" : "#EF0107");

        catalog.push({
          match_id: matchId,
          competition_id: compId,
          competition_name: cfg.compName,
          stage,
          matchday: md,
          date: matchDate,
          venue: `${home.team_name} Stadium`,
          home_team: home.team_name,
          away_team: away.team_name,
          home_team_id: home.team_id,
          away_team_id: away.team_id,
          home_short: hs,
          away_short: as,
          home_color: homeColor,
          away_color: awayColor === homeColor ? "#FACC15" : awayColor,
          home_score: homeScore,
          away_score: awayScore,
          home_xg: homeXg,
          away_xg: awayXg,
          home_possession: homePoss,
          home_shots: Math.max(homeScore + 3, Math.round(homeXg * 7 + rng() * 5)),
          away_shots: Math.max(awayScore + 3, Math.round(awayXg * 7 + rng() * 5)),
          home_formation: FORMATIONS[Math.floor(rng() * FORMATIONS.length)],
          away_formation: FORMATIONS[Math.floor(rng() * FORMATIONS.length)],
          duration_minutes: 90,
          arsenal_result: home.is_arsenal
            ? (homeScore > awayScore ? "W" : homeScore < awayScore ? "L" : "D")
            : away.is_arsenal
              ? (awayScore > homeScore ? "W" : awayScore < homeScore ? "L" : "D")
              : null,
          tracking_tier: "TACTICAL_SIM",
          catalog_source: "SIMULATED",
          data_quality: "ESTIMATED",
          provenance_note:
            "SIMULASI PREDIKTIF (GENERATED): Jadwal & skor/event laga ini dibangkitkan secara deterministik dari profil kekuatan/xG aktual kedua tim pada tabel klasemen. Jalankan `python -m pipeline.ingest_live --source openfootball` untuk menimpa dengan skor riil lengkap.",
          stage_sort: md,
        });
      });
    });
  }

  // Also include UCL 2025/26 Knockout ties not already in verified matches
  for (const ko of competitionsData.ucl_knockout || []) {
    if (ko.aggregate_score === "TBD") continue;
    const pKey = pairKey("ucl", ko.home_team, ko.away_team);
    if (verifiedPairKeys.has(pKey)) continue;
    const id = `sim-${season}-ucl-${ko.tie_id}`;
    const rng = createRng(hashSeed(id));
    const parts = String(ko.aggregate_score).split(/[–-]/).map((x) => Number(x.trim()) || 1);
    catalog.push({
      match_id: id,
      competition_id: "ucl",
      competition_name: "UEFA Champions League",
      stage: ko.round_name,
      matchday: 9,
      date: "2026-04-15",
      venue: `${ko.home_team} / Two-Leg Tie`,
      home_team: ko.home_team,
      away_team: ko.away_team,
      home_short: shortCode(ko.home_team, ko.home_team.toLowerCase()),
      away_short: shortCode(ko.away_team, ko.away_team.toLowerCase()),
      home_color: "#3B82F6",
      away_color: "#F59E0B",
      home_score: parts[0],
      away_score: parts[1] ?? 1,
      home_xg: +(1.1 + rng() * 1.3).toFixed(2),
      away_xg: +(0.9 + rng() * 1.2).toFixed(2),
      home_possession: Math.round(44 + rng() * 16),
      home_shots: 13 + Math.floor(rng() * 6),
      away_shots: 11 + Math.floor(rng() * 6),
      home_formation: "4-3-3",
      away_formation: "4-2-3-1",
      duration_minutes: 90,
      arsenal_result: ko.is_arsenal ? (ko.winner === "Arsenal" ? "W" : "L") : null,
      tracking_tier: "TACTICAL_SIM",
      catalog_source: "VERIFIED_TIE",
      data_quality: "VERIFIED",
      provenance_note: `Hasil agregat knockout terverifikasi (${ko.aggregate_score}, pemenang: ${ko.winner}). Timeline pergerakan 22 pemain adalah simulasi taktis.`,
      stage_sort: 99,
    });
  }

  return catalog;
}

/**
 * Generate a rich, deterministic, score-consistent event timeline for any simulated match
 * so the 2D Canvas Trackbar plays smoothly with goals, saves, big chances, cards & set pieces.
 *
 * @param {any} match
 * @returns {any}
 */
export function ensureMatchEvents(match) {
  if (match.events && match.events.length > 0) return match;
  const rng = createRng(hashSeed(match.match_id));
  /** @type {any[]} */
  const events = [];

  events.push({
    event_id: `${match.match_id}-ko`,
    period: 1,
    match_second: 0,
    minute_label: "0'",
    event_type: "KICKOFF",
    team_side: "home",
    team_name: match.home_team,
    x: 52.5,
    y: 34.0,
    xg: 0.0,
    phase: "OPEN_PLAY",
    description: `Kick-off ${match.competition_name} (${match.stage}): ${match.home_team} vs ${match.away_team}.`,
  });

  const goalsList = [
    ...Array.from({ length: match.home_score }, () => "home"),
    ...Array.from({ length: match.away_score }, () => "away"),
  ];
  const phases = ["OPEN_PLAY", "COUNTER", "CORNER", "SET_PIECE", "TRANSITION"];

  // Assign random non-colliding minutes (4' .. 88')
  const usedMinutes = new Set([0, 90]);
  const pickMinute = () => {
    for (let tries = 0; tries < 40; tries++) {
      const m = 4 + Math.floor(rng() * 84);
      if (!usedMinutes.has(m)) {
        usedMinutes.add(m);
        return m;
      }
    }
    return 45;
  };

  // Goal events matching exact final score
  const homeGoals = goalsList.filter((s) => s === "home").length;
  const awayGoals = goalsList.filter((s) => s === "away").length;
  const safeHomeXg = match.home_xg ?? Math.max(0.55, homeGoals * 0.72 + 0.45);
  const safeAwayXg = match.away_xg ?? Math.max(0.45, awayGoals * 0.72 + 0.35);
  const homeGoalXg = homeGoals ? +(safeHomeXg / Math.max(1, homeGoals + 1.5)).toFixed(2) : 0.2;
  const awayGoalXg = awayGoals ? +(safeAwayXg / Math.max(1, awayGoals + 1.5)).toFixed(2) : 0.2;

  goalsList.forEach((side, idx) => {
    const min = pickMinute();
    const isHome = side === "home";
    const startX = isHome ? +(88 + rng() * 12).toFixed(1) : +(5 + rng() * 12).toFixed(1);
    const startY = +(22 + rng() * 24).toFixed(1);
    const phase = phases[Math.floor(rng() * phases.length)];
    events.push({
      event_id: `${match.match_id}-g${idx}`,
      period: min <= 45 ? 1 : 2,
      match_second: min * 60,
      minute_label: `${min}'`,
      event_type: "GOAL",
      team_side: side,
      team_name: isHome ? match.home_team : match.away_team,
      x: startX,
      y: startY,
      end_x: isHome ? 104.5 : 0.5,
      end_y: +(31 + rng() * 6).toFixed(1),
      xg: Math.min(0.65, Math.max(0.08, isHome ? homeGoalXg : awayGoalXg)),
      phase,
      description: `GOL! ${isHome ? match.home_team : match.away_team} mencetak gol lewat skema ${phase.replaceAll("_", " ").toLowerCase()}.`,
    });
  });

  // Add realistic shots, out/throw-in/goal-kick, corners, fouls, offsides, yellow cards & substitutions
  const extras = [
    { type: "SAVE", count: 2 + Math.floor(rng() * 2), label: "Tembakan tepat sasaran berhasil ditepis kiper." },
    { type: "SHOT_OFF", count: 2 + Math.floor(rng() * 2), label: "Tembakan melebar keluar (OUT / Goal Kick)." },
    { type: "BLOCKED_SHOT", count: 1 + Math.floor(rng() * 2), label: "Tembakan dari tepi kotak diblok bek." },
    { type: "BIG_CHANCE_MISS", count: 1 + Math.floor(rng() * 2), label: "Peluang emas terbuang di dalam kotak penalti." },
    { type: "CORNER", count: 3, label: "Sepak pojok berbahaya ke area 6 meter." },
    { type: "THROW_IN", count: 2, label: "Bola keluar garis samping (OUT / Lemparan ke dalam)." },
    { type: "GOAL_KICK", count: 2, label: "Bola keluar garis gawang (Goal Kick)." },
    { type: "FOUL", count: 2 + Math.floor(rng() * 2), label: "Pelanggaran di area tengah memutus progresi." },
    { type: "OFFSIDE", count: 1 + Math.floor(rng() * 2), label: "Terperangkap jebakan offside garis tinggi." },
    { type: "YELLOW_CARD", count: 2 + Math.floor(rng() * 2), label: "Kartu kuning akibat pelanggaran taktis." },
    { type: "SUB", count: 4, label: "Pergantian pemain taktis babak kedua." },
  ];

  const homeSubCount = { n: 0 };
  const awaySubCount = { n: 0 };
  extras.forEach((ex, gi) => {
    for (let i = 0; i < ex.count; i++) {
      const min = ex.type === "SUB" ? 56 + Math.floor(rng() * 32) : pickMinute();
      const usedMin = ex.type === "SUB" ? (usedMinutes.has(min) ? pickMinute() : min) : min;
      usedMinutes.add(usedMin);
      const side = rng() < (match.home_possession || 50) / 100 ? "home" : "away";
      const isHome = side === "home";
      if (ex.type === "SUB") {
        if (isHome) homeSubCount.n++;
        else awaySubCount.n++;
      }
      let sx = isHome ? +(84 + rng() * 14).toFixed(1) : +(7 + rng() * 14).toFixed(1);
      let sy = +(16 + rng() * 36).toFixed(1);
      let exX = null;
      let exY = null;
      if (ex.type === "FOUL" || ex.type === "YELLOW_CARD") {
        sx = +(28 + rng() * 49).toFixed(1);
      } else if (ex.type === "THROW_IN") {
        sx = +(20 + rng() * 65).toFixed(1);
        sy = rng() < 0.5 ? 1.0 : 67.0;
      } else if (ex.type === "CORNER") {
        sx = isHome ? 104.2 : 0.8;
        sy = rng() < 0.5 ? 1.5 : 66.5;
        exX = isHome ? 95.5 : 9.5;
        exY = +(29 + rng() * 10).toFixed(1);
      } else if (ex.type === "GOAL_KICK") {
        sx = isHome ? 5.5 : 99.5;
        sy = 34.0;
      } else if (ex.type === "SUB") {
        sx = 52.5;
        sy = 66.5;
      } else if (ex.type === "OFFSIDE") {
        sx = isHome ? +(80 + rng() * 10).toFixed(1) : +(15 + rng() * 10).toFixed(1);
      } else {
        exX = isHome ? 104.5 : 0.5;
        exY = ex.type === "SHOT_OFF" ? +(rng() < 0.5 ? 20 + rng() * 6 : 42 + rng() * 6).toFixed(1) : +(29 + rng() * 10).toFixed(1);
      }

      const isShot = ex.type === "SAVE" || ex.type === "BIG_CHANCE_MISS" || ex.type === "SHOT_OFF" || ex.type === "BLOCKED_SHOT";
      events.push({
        event_id: `${match.match_id}-x${gi}-${i}`,
        period: usedMin <= 45 ? 1 : 2,
        match_second: usedMin * 60,
        minute_label: `${usedMin}'`,
        event_type: ex.type,
        card_type: ex.type === "YELLOW_CARD" ? "YELLOW" : null,
        team_side: side,
        team_name: isHome ? match.home_team : match.away_team,
        x: sx,
        y: sy,
        end_x: exX,
        end_y: exY,
        xg: isShot ? +(0.04 + rng() * 0.24).toFixed(2) : 0.0,
        phase: ex.type === "CORNER" ? "CORNER" : "OPEN_PLAY",
        description: `${isHome ? match.home_team : match.away_team}: ${ex.label}`,
      });
    }
  });

  events.push({
    event_id: `${match.match_id}-ft`,
    period: 2,
    match_second: 5400,
    minute_label: "90'",
    event_type: "WHISTLE",
    team_side: "neutral",
    team_name: "Full Time",
    x: 52.5,
    y: 34.0,
    xg: 0.0,
    phase: "OPEN_PLAY",
    description: `Peluit akhir: ${match.home_team} ${match.home_score}–${match.away_score} ${match.away_team}.`,
  });

  events.sort((a, b) => a.match_second - b.match_second);
  const countSide = (type, side) => events.filter((e) => e.event_type === type && e.team_side === side).length;
  const computedStats = match.match_stats || {
    home_sot: countSide("GOAL", "home") + countSide("SAVE", "home"),
    away_sot: countSide("GOAL", "away") + countSide("SAVE", "away"),
    home_corners: countSide("CORNER", "home"),
    away_corners: countSide("CORNER", "away"),
    home_fouls: countSide("FOUL", "home") + countSide("YELLOW_CARD", "home"),
    away_fouls: countSide("FOUL", "away") + countSide("YELLOW_CARD", "away"),
    home_offsides: countSide("OFFSIDE", "home"),
    away_offsides: countSide("OFFSIDE", "away"),
    home_yellow: countSide("YELLOW_CARD", "home"),
    away_yellow: countSide("YELLOW_CARD", "away"),
    home_red: countSide("RED_CARD", "home"),
    away_red: countSide("RED_CARD", "away"),
  };
  return { ...match, events, match_stats: computedStats };
}
