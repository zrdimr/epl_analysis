// @ts-check
/**
 * Real-Time Broadcast Video -> 2D Pitch Coordinate Extraction Engine (Pure Vanilla JS).
 *
 * Implements:
 * 1. Exact Projective 2D Homography (DLT + Gaussian elimination with partial pivoting)
 *    mapping video pixel coordinates (u, v) <-> metric pitch coordinates [0..105] x [0..68].
 * 2. Adaptive Broadcast Turf HSV Segmentation + Connected-Component Player/Ball Detector
 *    (projects player FOOT anchor `(cx, bottom)` onto pitch plane z = 0).
 * 3. Torso Jersey Perceptual Color Classifier (Home vs Away vs Referee/Ignore).
 * 4. Persistent Multi-Object Centroid Tracker with EMA smoothing & speed (km/h).
 * 5. Built-in Synthetic Broadcast Camera Test Renderer (Arsenal 3-2 Man Utd — Hincapié 32' Diving Header)
 *    so users can test the full CV extraction pipeline immediately before loading their own MP4.
 */

export const PITCH_L = 105;
export const PITCH_W = 68;

/** Curated official video & open broadcast tracking sources (Arsenal 3-2 Man Utd 20 Des 2026 + Open Datasets). */
export const VIDEO_SOURCES_CATALOG = [
  {
    id: "yt-ars-mun-official",
    title: "YouTube — Highlights Arsenal 3–2 Man Utd (20 Des 2026)",
    source: "YouTube / Official Broadcast",
    kind: "YOUTUBE_SEARCH",
    url: "https://www.youtube.com/results?search_query=Arsenal+3-2+Manchester+United+20+December+2026+extended+highlights",
    note: "Buka hasil pencarian, salin link video YouTube-nya, lalu tempel di kolom URL di atas & klik '⬇ Unduh & Muat Video'!",
  },
  {
    id: "arsenal-official",
    title: "Arsenal.com — Match Replay & Full Highlights",
    source: "Arsenal Official",
    kind: "OFFICIAL_SITE",
    url: "https://www.arsenal.com/video",
    note: "Tersedia extended highlights & sudut kamera Emirates Stadium (termasuk gol Hincapié 32').",
  },
  {
    id: "pl-sky-nbc",
    title: "Sky Sports / Premier League YouTube — EPL MD16",
    source: "Premier League / Sky Sports",
    kind: "YOUTUBE_SEARCH",
    url: "https://www.youtube.com/results?search_query=Sky+Sports+Premier+League+Arsenal+Manchester+United+3-2",
    note: "Sudut kamera taktis utama (main wide cam) paling ideal untuk diunduh & dikalibrasi 4 titik.",
  },
  {
    id: "manutd-official",
    title: "ManUtd.com — Match Highlights & Matchday Review",
    source: "Manchester United Official",
    kind: "OFFICIAL_SITE",
    url: "https://www.manutd.com/en/videos",
    note: "Alternatif highlight resmi dari sudut pandang tim tamu (away kit Royal Blue 26/27).",
  },
  {
    id: "metrica-open",
    title: "Metrica Sports Open Data — Sample 25Hz Tracking & Video",
    source: "Open Research Data",
    kind: "OPEN_DATA",
    url: "https://github.com/metrica-sports/sample-data",
    note: "Dataset koordinat 25Hz gratis berlisensi terbuka (impor via `pipeline/import_real_tracking.py`).",
  },
  {
    id: "skillcorner-open",
    title: "SkillCorner Open Data — 10Hz Broadcast Tracking",
    source: "Open Research Data",
    kind: "OPEN_DATA",
    url: "https://github.com/SkillCorner/opendata",
    note: "Standar industri ekstraksi broadcast video ke tracking 10Hz + kecepatan fisik.",
  },
];

/**
 * Extract 11-char YouTube video ID from watch, youtu.be, shorts, or embed URLs.
 * @param {string} rawUrl
 * @returns {string | null}
 */
export function parseYoutubeId(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") {
      const id = u.pathname.replace(/^\//, "").split("/")[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
      const v = u.searchParams.get("v");
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const m = u.pathname.match(/\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[1];
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Describe human-readable tactical zone on the 105x68m pitch.
 * @param {number} x
 * @param {number} y
 * @param {string} homeShort
 * @param {string} awayShort
 */
export function describePitchZone(x, y, homeShort = "ARS", awayShort = "MUN") {
  if (x >= 88.5 && y >= 13.84 && y <= 54.16) return `Kotak Penalti ${awayShort}`;
  if (x <= 16.5 && y >= 13.84 && y <= 54.16) return `Kotak Penalti ${homeShort}`;
  if (x >= 72 && x <= 88.5 && y >= 24.84 && y <= 43.16) return `Zone 14 (${homeShort} Atk)`;
  if (x >= 16.5 && x <= 33 && y >= 24.84 && y <= 43.16) return `Zone 14 (${awayShort} Atk)`;
  if (x >= 70) return y < 22 ? `Sayap Kiri ${homeShort}` : y > 46 ? `Sayap Kanan ${homeShort}` : `Final-3rd ${homeShort}`;
  if (x <= 35) return y < 22 ? `Sayap Kanan ${awayShort}` : y > 46 ? `Sayap Kiri ${awayShort}` : `Build-up ${homeShort}`;
  return y < 18 || y > 50 ? "Koridor Samping Tengah" : "Midfield Central";
}

/**
 * Compute real-time team shape telemetry (defensive line height, compactness length, width).
 * @param {Array<{ side: string, x: number, y: number }>} players
 */
export function computeTeamShapeMetrics(players) {
  const bySide = (side) => players.filter((p) => p.side === side);
  const calc = (arr, isHome) => {
    if (arr.length < 2) return { defLine: 0, compact: 0, width: 0 };
    const xs = arr.map((p) => p.x).sort((a, b) => a - b);
    const ys = arr.map((p) => p.y).sort((a, b) => a - b);
    // Exclude deepest player if likely GK when >= 4 detected
    const outfieldXs = xs.length >= 4 ? (isHome ? xs.slice(1) : xs.slice(0, -1)) : xs;
    const defLine = isHome ? outfieldXs[0] : PITCH_L - outfieldXs[outfieldXs.length - 1];
    const compact = outfieldXs[outfieldXs.length - 1] - outfieldXs[0];
    const width = ys[ys.length - 1] - ys[0];
    return {
      defLine: +defLine.toFixed(1),
      compact: +compact.toFixed(1),
      width: +width.toFixed(1),
    };
  };
  return {
    home: calc(bySide("home"), true),
    away: calc(bySide("away"), false),
  };
}

/** Curated 4-point calibration presets (true broadcast gantry perspective: all 4 landmarks stay on-screen!). */
export const CALIBRATION_PRESETS = {
  right_box: {
    id: "right_box",
    label: "Kotak Penalti Kanan (Corner 105,0 · Gol Hincapié 32' / Tzolis 7' / Fernandes 53')",
    note: "Mode Auto mengunci Bendera Sudut Kanan (105,0) & Garis Gawang otomatis! Manual: (1) sudut kiri-atas kotak 18m, (2) bendera sudut kanan-atas (105,0), (3) tengah garis gawang kanan (105,34), (4) sudut kiri-bawah kotak 18m.",
    pitchPts: [
      { label: "1. Box 18m Kiri-Atas (88.5, 13.84)", x: 88.5, y: 13.84 },
      { label: "2. Bendera Sudut Kanan (105, 0)", x: 105.0, y: 0.0 },
      { label: "3. Tengah Garis Gawang (105, 34)", x: 105.0, y: 34.0 },
      { label: "4. Box 18m Kiri-Bawah (88.5, 54.16)", x: 88.5, y: 54.16 },
    ],
    // True broadcast gantry perspective (Emirates main stand at x=52.5 looking diagonally right -> lines of const x lean '\')
    defaultVideoNorm: [
      { u: 0.42, v: 0.39 },
      { u: 0.65, v: 0.27 },
      { u: 0.93, v: 0.45 },
      { u: 0.76, v: 0.78 },
    ],
  },
  left_box: {
    id: "left_box",
    label: "Kotak Penalti Kiri (Corner 0,0 · Gol Havertz 49' / Penalti 45+4')",
    note: "Mode Auto mengunci Bendera Sudut Kiri (0,0) & Garis Gawang otomatis! Manual: (1) bendera sudut kiri-atas (0,0), (2) sudut kanan-atas kotak 18m, (3) sudut kanan-bawah kotak 18m, (4) tengah garis gawang kiri (0,34).",
    pitchPts: [
      { label: "1. Bendera Sudut Kiri (0, 0)", x: 0.0, y: 0.0 },
      { label: "2. Box 18m Kanan-Atas (16.5, 13.84)", x: 16.5, y: 13.84 },
      { label: "3. Box 18m Kanan-Bawah (16.5, 54.16)", x: 16.5, y: 54.16 },
      { label: "4. Tengah Garis Gawang (0, 34)", x: 0.0, y: 34.0 },
    ],
    // True broadcast gantry perspective (main stand at x=52.5 looking diagonally left -> lines of const x lean '/')
    defaultVideoNorm: [
      { u: 0.43, v: 0.26 },
      { u: 0.62, v: 0.37 },
      { u: 0.25, v: 0.72 },
      { u: 0.20, v: 0.39 },
    ],
  },
  midfield_wide: {
    id: "midfield_wide",
    label: "Kamera Tengah Broadcast (Build-Up & Transisi)",
    note: "Klik 4 titik referensi area tengah: (1) garis tengah atas, (2) puncak atas lingkaran tengah, (3) dasar bawah lingkaran tengah, (4) garis tengah bawah — atau titik persimpangan garis lapangan yang terlihat.",
    pitchPts: [
      { label: "1. Kiri-Atas Tengah (30, 6)", x: 30.0, y: 6.0 },
      { label: "2. Kanan-Atas Tengah (75, 6)", x: 75.0, y: 6.0 },
      { label: "3. Kanan-Bawah Tengah (75, 62)", x: 75.0, y: 62.0 },
      { label: "4. Kiri-Bawah Tengah (30, 62)", x: 30.0, y: 62.0 },
    ],
    defaultVideoNorm: [
      { u: 0.18, v: 0.26 },
      { u: 0.82, v: 0.26 },
      { u: 0.94, v: 0.86 },
      { u: 0.06, v: 0.86 },
    ],
  },
  full_pitch: {
    id: "full_pitch",
    label: "Tactical Wide / High Cam (Seluruh 4 Sudut Lapangan)",
    note: "Cocok untuk kamera taktis lebar / rekaman stadion penuh. Klik 4 bendera sudut searah jarum jam mulai kiri-atas.",
    pitchPts: [
      { label: "1. Corner Kiri-Atas (0, 0)", x: 0.0, y: 0.0 },
      { label: "2. Corner Kanan-Atas (105, 0)", x: 105.0, y: 0.0 },
      { label: "3. Corner Kanan-Bawah (105, 68)", x: 105.0, y: 68.0 },
      { label: "4. Corner Kiri-Bawah (0, 68)", x: 0.0, y: 68.0 },
    ],
    defaultVideoNorm: [
      { u: 0.14, v: 0.22 },
      { u: 0.86, v: 0.22 },
      { u: 0.96, v: 0.88 },
      { u: 0.04, v: 0.88 },
    ],
  },
};

/**
 * Solve linear system A * x = b (n x n) via Gaussian elimination with partial pivoting.
 * @param {number[][]} A
 * @param {number[]} b
 * @returns {number[] | null}
 */
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const pivot = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

/**
 * Compute exact 3x3 projective homography matrix H mapping src (u, v) -> dst (x, y).
 * Supports 4 points (exact DLT) or >4 points (least-squares normal equations).
 * @param {Array<{ x: number, y: number }>} srcPts
 * @param {Array<{ x: number, y: number }>} dstPts
 * @returns {number[] | null} Row-major 9-element matrix [h0..h7, 1]
 */
export function computeHomography(srcPts, dstPts) {
  if (!srcPts || !dstPts || srcPts.length < 4 || srcPts.length !== dstPts.length) return null;
  const rows = [];
  const rhs = [];

  for (let i = 0; i < srcPts.length; i++) {
    const u = srcPts[i].x;
    const v = srcPts[i].y;
    const x = dstPts[i].x;
    const y = dstPts[i].y;
    rows.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    rhs.push(x);
    rows.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    rhs.push(y);
  }

  let h = null;
  if (rows.length === 8) {
    h = solveLinearSystem(rows, rhs);
  } else {
    // Least squares: (A^T A) h = A^T b
    const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const Atb = new Array(8).fill(0);
    for (let r = 0; r < rows.length; r++) {
      for (let i = 0; i < 8; i++) {
        Atb[i] += rows[r][i] * rhs[r];
        for (let j = 0; j < 8; j++) AtA[i][j] += rows[r][i] * rows[r][j];
      }
    }
    h = solveLinearSystem(AtA, Atb);
  }
  if (!h || h.some((v) => !Number.isFinite(v))) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1.0];
}

/**
 * Compute exact analytic inverse of a 3x3 matrix.
 * @param {number[] | null} m
 * @returns {number[] | null}
 */
export function invert3x3(m) {
  if (!m || m.length !== 9) return null;
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const invDet = 1 / det;
  return [A * invDet, D * invDet, G * invDet, B * invDet, E * invDet, H * invDet, C * invDet, F * invDet, I * invDet];
}

/**
 * Project a 2D point through 3x3 homography matrix H.
 * @param {number[]} H
 * @param {number} x
 * @param {number} y
 * @returns {{ x: number, y: number } | null}
 */
export function projectPoint(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  if (Math.abs(w) < 1e-8) return null;
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w,
  };
}

/** Convert hex color (#RRGGBB) to [r, g, b]. */
export function hexToRgb(hex) {
  const clean = String(hex || "#EF0107").replace("#", "");
  const n = parseInt(clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Convert RGB [0..255] to HSV (h: 0..360, s: 0..1, v: 0..1). */
function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/** Perceptual weighted RGB distance (redmean approximation — fast & accurate for kits). */
function colorDist(r1, g1, b1, r2, g2, b2) {
  const rMean = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(((512 + rMean) * dr * dr) / 256 + 4 * dg * dg + ((767 - rMean) * db * db) / 256);
}

/**
 * Draw projected 2D pitch grid lines onto the broadcast video overlay canvas using H_inv
 * so the user can visually confirm homography alignment against the real white grass lines.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number[]} Hinv Pitch (meters) -> Video (px)
 * @param {number} width
 * @param {number} height
 */
export function drawProjectedPitchOverlay(ctx, Hinv, width, height) {
  if (!Hinv) return;
  const segments = [
    // Outer pitch boundary
    [0, 0, 105, 0], [105, 0, 105, 68], [105, 68, 0, 68], [0, 68, 0, 0],
    // Halfway line
    [52.5, 0, 52.5, 68],
    // Left penalty & 6-yard box
    [0, 13.84, 16.5, 13.84], [16.5, 13.84, 16.5, 54.16], [16.5, 54.16, 0, 54.16],
    [0, 24.84, 5.5, 24.84], [5.5, 24.84, 5.5, 43.16], [5.5, 43.16, 0, 43.16],
    // Right penalty & 6-yard box
    [105, 13.84, 88.5, 13.84], [88.5, 13.84, 88.5, 54.16], [88.5, 54.16, 105, 54.16],
    [105, 24.84, 99.5, 24.84], [99.5, 24.84, 99.5, 43.16], [99.5, 43.16, 105, 43.16],
  ];

  ctx.save();
  ctx.strokeStyle = "rgba(56, 189, 248, 0.72)";
  ctx.lineWidth = 1.6;
  ctx.setLineDash([6, 4]);

  for (const [x1, y1, x2, y2] of segments) {
    const p1 = projectPoint(Hinv, x1, y1);
    const p2 = projectPoint(Hinv, x2, y2);
    if (!p1 || !p2) continue;
    if (
      Math.max(Math.abs(p1.x), Math.abs(p2.x)) > width * 4
      || Math.max(Math.abs(p1.y), Math.abs(p2.y)) > height * 4
    ) continue;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }

  // Centre circle & penalty spots
  ctx.setLineDash([]);
  ctx.beginPath();
  let started = false;
  for (let i = 0; i <= 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    const pt = projectPoint(Hinv, 52.5 + Math.cos(a) * 9.15, 34 + Math.sin(a) * 9.15);
    if (!pt) continue;
    if (!started) { ctx.moveTo(pt.x, pt.y); started = true; }
    else ctx.lineTo(pt.x, pt.y);
  }
  ctx.stroke();

  for (const [sx, sy] of [[11, 34], [52.5, 34], [94, 34]]) {
    const pt = projectPoint(Hinv, sx, sy);
    if (pt && pt.x >= -20 && pt.x <= width + 20 && pt.y >= -20 && pt.y <= height + 20) {
      ctx.fillStyle = "#38BDF8";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/** Check whether a normalized pixel (u, v) falls inside standard broadcast scoreboard / crest overlays. */
function isBroadcastOverlayCorner(u, v) {
  return (u < 0.28 && v < 0.18) || (u > 0.86 && v < 0.18);
}

/** Check whether an HSV pixel is Hi-Vis neon yellow (winter ball / referee shirt) so grass masks never swallow it. */
function isHiVisYellow(hsv) {
  return hsv.h >= 42 && hsv.h <= 66 && hsv.s >= 0.42 && hsv.v >= 0.56;
}

/**
 * Automatically detect pitch grass hull, piecewise 2-segment corner-flag vertex (105,0) / (0,0),
 * goalposts along the goal line, camera angle (pan/tilt), visible pitch area
 * (`right_box` | `left_box` | `midfield_wide` | `full_pitch`), and cleanly reject
 * close-ups, reverse behind-goal replay angles, overhead cams, low pitch-level cams, & motion blur.
 *
 * @param {HTMLVideoElement | HTMLCanvasElement} source
 * @param {HTMLCanvasElement} [workCanvas]
 */
export function autoDetectFieldAndArea(source, workCanvas) {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  if (!srcW || !srcH) return null;

  const aw = 240;
  const ah = Math.max(90, Math.round((srcH / srcW) * aw));
  const canvas = workCanvas || document.createElement("canvas");
  if (canvas.width !== aw || canvas.height !== ah) {
    canvas.width = aw;
    canvas.height = ah;
  }
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, aw, ah);
  const data = ctx.getImageData(0, 0, aw, ah).data;

  // 1. Estimate broadcast grass hue from central-lower band (floor H >= 66 so olive turf never swallows yellow ball!)
  let hSum = 0;
  let hCnt = 0;
  const y0 = Math.floor(ah * 0.26);
  const y1 = Math.floor(ah * 0.92);
  for (let y = y0; y < y1; y += 2) {
    for (let x = 0; x < aw; x += 2) {
      const p4 = (y * aw + x) * 4;
      const hsv = rgbToHsv(data[p4], data[p4 + 1], data[p4 + 2]);
      if (hsv.h >= 66 && hsv.h <= 162 && hsv.s >= 0.16 && hsv.v >= 0.14 && hsv.v <= 0.86 && !isHiVisYellow(hsv)) {
        hSum += hsv.h;
        hCnt++;
      }
    }
  }
  const meanGrassHue = hCnt > 30 ? hSum / hCnt : 96;
  const hueLow = Math.max(66, meanGrassHue - 24);
  const hueHigh = Math.min(165, meanGrassHue + 28);

  // 2. Build grass mask, luminance buffer, & top-strip coverage
  const grass = new Uint8Array(aw * ah);
  const luma = new Uint8ClampedArray(aw * ah);
  const colTop = new Int16Array(aw).fill(-1);
  const colBot = new Int16Array(aw).fill(-1);
  let totalGrass = 0;
  let leftGrass = 0;
  let rightGrass = 0;
  let topStripGrass = 0;
  const topStripRows = Math.max(4, Math.floor(ah * 0.075));

  for (let y = 0; y < ah; y++) {
    for (let x = 0; x < aw; x++) {
      const idx = y * aw + x;
      const p4 = idx * 4;
      const r = data[p4], g = data[p4 + 1], b = data[p4 + 2];
      luma[idx] = (r * 77 + g * 150 + b * 29) >> 8;
      const hsv = rgbToHsv(r, g, b);
      const isG = hsv.h >= hueLow && hsv.h <= hueHigh && hsv.s >= 0.15 && hsv.v >= 0.12 && hsv.v <= 0.88 && !isHiVisYellow(hsv);
      if (isG) {
        grass[idx] = 1;
        totalGrass++;
        if (x < aw * 0.25) leftGrass++;
        if (x > aw * 0.75) rightGrass++;
        if (y < topStripRows) topStripGrass++;
      }
    }
  }

  const grassPct = +((totalGrass / (aw * ah)) * 100).toFixed(1);
  const topStripGrassPct = +((topStripGrass / (aw * topStripRows)) * 100).toFixed(1);

  const rejectShot = (shotType, areaLabel, angleLabel) => ({
    isPitchShot: false,
    shotType,
    presetId: null,
    areaLabel,
    angleLabel,
    panDeg: 0,
    tiltDeg: 0,
    grassPct,
    confidence: 0,
    cornerFlagNorm: null,
    goalCenterNorm: null,
    videoNormPts: null,
    pitchPts: null,
  });

  if (grassPct < 24) {
    return rejectShot("non_pitch", "Non-Pitch / Grafik / Crowd", "Bukan Tampilan Lapangan");
  }
  if (topStripGrassPct > 42) {
    return rejectShot("overhead_or_zoom", "Kamera Overhead / Zoom Rumput", "Tanpa Garis Tribun Atas (Dilewati)");
  }

  // 3. Extract per-column top & bottom grass boundary (require >= 5 contiguous grass px to ignore LED boards)
  const topPts = [];
  const botPts = [];
  for (let x = 4; x < aw - 4; x += 2) {
    let run = 0;
    for (let y = 2; y < ah - 2; y++) {
      if (grass[y * aw + x]) {
        run++;
        if (run === 5) {
          colTop[x] = y - 4;
          topPts.push({ x, y: y - 4 });
          break;
        }
      } else run = 0;
    }
    run = 0;
    for (let y = ah - 3; y >= 2; y--) {
      if (grass[y * aw + x]) {
        run++;
        if (run === 5) {
          colBot[x] = y + 4;
          botPts.push({ x, y: y + 4 });
          break;
        }
      } else run = 0;
    }
  }

  if (topPts.length < 24) {
    return rejectShot("non_pitch", "Transisi / Potongan Kamera", "Batas Lapangan Tidak Utuh");
  }

  const sortedTopYs = topPts.map((p) => p.y).sort((a, b) => a - b);
  const medianTopV = sortedTopYs[sortedTopYs.length >> 1] / ah;
  if (medianTopV > 0.47) {
    return rejectShot("low_angle", "Kamera Rendah / Pitch-Level", `Horizon Terlalu Rendah (${Math.round(medianTopV * 100)}%)`);
  }

  // 4. Close-up Foreground Blob Scale Gate (rejects hero close-ups & behind-taker penalty cams where grassPct is still 40-70%!)
  // Exclude pure white chalk pixels (v > 0.58 && s < 0.26) so BFS can NEVER leak along white 18-yard pitch lines!
  const isChalkPx = (p4) => {
    const hsv = rgbToHsv(data[p4], data[p4 + 1], data[p4 + 2]);
    return hsv.v > 0.58 && hsv.s < 0.26;
  };
  const fgVisited = new Uint8Array(aw * ah);
  const fgQueue = new Int32Array(aw * ah);
  let maxFgH = 0;
  let maxFgArea = 0;
  for (let y = Math.max(4, Math.floor(ah * 0.12)); y < ah - 4; y += 2) {
    for (let x = 4; x < aw - 4; x += 2) {
      const idx = y * aw + x;
      if (grass[idx] || fgVisited[idx] || isChalkPx(idx * 4)) continue;
      // Only test blobs INSIDE the grass field (below colTop[x] + 2)
      const ct = colTop[x & ~1] >= 0 ? colTop[x & ~1] : colTop[Math.max(4, (x & ~1) - 2)];
      if (ct < 0 || y < ct + 2) continue;
      // Exclude top overlay corners
      if (isBroadcastOverlayCorner(x / aw, y / ah)) continue;

      let qh = 0, qt = 0;
      fgQueue[qt++] = idx;
      fgVisited[idx] = 1;
      let minX = x, maxX = x, minY = y, maxY = y, cnt = 0;
      while (qh < qt && cnt < 2200) {
        const cur = fgQueue[qh++];
        const cy = (cur / aw) | 0;
        const cx = cur - cy * aw;
        cnt++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        const nbs = [
          cx + 2 < aw - 2 ? cur + 2 : -1,
          cx - 2 >= 2 ? cur - 2 : -1,
          cy + 2 < ah - 2 ? cur + aw * 2 : -1,
          cy - 2 >= 2 ? cur - aw * 2 : -1,
        ];
        for (const nb of nbs) {
          if (nb >= 0 && !grass[nb] && !fgVisited[nb] && !isChalkPx(nb * 4)) {
            const ny = (nb / aw) | 0;
            const nx = nb - ny * aw;
            const nct = colTop[nx & ~1];
            if (nct >= 0 && ny >= nct + 2) {
              fgVisited[nb] = 1;
              fgQueue[qt++] = nb;
            }
          }
        }
      }
      const bw = maxX - minX + 2;
      const bh = maxY - minY + 2;
      const fill = (cnt * 4) / Math.max(1, bw * bh);
      // Ignore thin white chalk lines (very low fill ratio or super wide thin strips)
      if (fill < 0.24 && (bw > aw * 0.22 || bh > ah * 0.22)) continue;
      // Ignore full-time bottom scoreboard banners
      if (minY > ah * 0.72 && bw > aw * 0.45) continue;
      if (bh > maxFgH) maxFgH = bh;
      if (cnt * 4 > maxFgArea) maxFgArea = cnt * 4;
    }
  }
  const maxFgHeightRatio = maxFgH / ah;
  const maxFgAreaRatio = maxFgArea / (aw * ah);
  if (maxFgHeightRatio > 0.27 || maxFgAreaRatio > 0.055) {
    return rejectShot(
      "closeup",
      "Close-Up / Selebrasi / Penalti",
      `Objek Besar (${Math.round(maxFgHeightRatio * 100)}% tinggi frame · Dilewati)`
    );
  }

  // 5. Extract white chalk pitch lines inside grass hull + measure frame sharpness (catches whip-pan motion blur!)
  const chalkPts = [];
  let gradSum = 0;
  let gradCnt = 0;
  for (let y = 4; y < ah - 4; y++) {
    for (let x = 4; x < aw - 4; x++) {
      const idx = y * aw + x;
      if (grass[idx]) {
        if ((x & 3) === 0 && (y & 3) === 0) {
          gradSum += Math.abs(luma[idx + 2] - luma[idx - 2]) + Math.abs(luma[idx + aw * 2] - luma[idx - aw * 2]);
          gradCnt++;
        }
        continue;
      }
      if (isBroadcastOverlayCorner(x / aw, y / ah)) continue;
      // Must sit inside grass neighborhood
      if (!(grass[idx - 3] || grass[idx + 3] || grass[idx - aw * 3] || grass[idx + aw * 3])) continue;
      const p4 = idx * 4;
      const hsv = rgbToHsv(data[p4], data[p4 + 1], data[p4 + 2]);
      if (hsv.v > 0.58 && hsv.s < 0.30) {
        chalkPts.push({ x, y });
      }
    }
  }
  const sharpness = gradCnt > 0 ? gradSum / gradCnt : 12;
  if (sharpness < 7.2 && chalkPts.length < 36) {
    return rejectShot("motion_blur", "Motion Blur / Whip-Pan", "Kamera Bergerak Cepat (Dilewati)");
  }

  // 6. Fit BOTH 1-Line Straight Horizon AND Continuous 2-Segment Piecewise Corner-Flag Model on `topPts`!
  const fitLineY = (pts, defaultY) => {
    if (pts.length < 6) return { m: 0, b: defaultY };
    const slopes = [];
    const step = Math.max(1, Math.floor(pts.length / 22));
    for (let i = 0; i < pts.length; i += step) {
      for (let j = i + step * 3; j < pts.length; j += step * 2) {
        const dx = pts[j].x - pts[i].x;
        if (Math.abs(dx) > 10) slopes.push((pts[j].y - pts[i].y) / dx);
      }
    }
    slopes.sort((a, b) => a - b);
    const m = slopes.length ? slopes[slopes.length >> 1] : 0;
    const bs = pts.map((p) => p.y - m * p.x).sort((a, b) => a - b);
    return { m, b: bs[bs.length >> 1] };
  };

  const trimmedMad = (errs) => {
    if (!errs.length) return 999;
    errs.sort((a, b) => a - b);
    const keep = Math.max(4, Math.floor(errs.length * 0.85));
    let s = 0;
    for (let i = 0; i < keep; i++) s += errs[i];
    return s / keep;
  };

  const singleTop = fitLineY(topPts, ah * 0.26);
  const botLine = fitLineY(botPts, ah * 0.94);
  const err1 = trimmedMad(topPts.map((p) => Math.abs(p.y - (singleTop.m * p.x + singleTop.b))));

  // Sweep continuous 2-segment piecewise linear model: y(x) = yc + mL*min(0, x-xc) + mR*max(0, x-xc)
  let bestCorner = null;
  for (let k = 8; k < topPts.length - 8; k += 2) {
    const xc = topPts[k].x;
    if (xc < aw * 0.16 || xc > aw * 0.84) continue;
    // Build 3x3 normal equations for [yc, mL, mR]
    let s00 = 0, s01 = 0, s02 = 0, s11 = 0, s12 = 0, s22 = 0;
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < topPts.length; i++) {
      const dx = topPts[i].x - xc;
      const dL = dx < 0 ? dx : 0;
      const dR = dx > 0 ? dx : 0;
      const yi = topPts[i].y;
      s00 += 1; s01 += dL; s02 += dR;
      s11 += dL * dL; s12 += dL * dR; s22 += dR * dR;
      b0 += yi; b1 += dL * yi; b2 += dR * yi;
    }
    const sol = solveLinearSystem(
      [[s00, s01, s02], [s01, s11, s12], [s02, s12, s22]],
      [b0, b1, b2]
    );
    if (!sol) continue;
    const [yc, mL, mR] = sol;
    if (yc < ah * 0.05 || yc > ah * 0.50) continue;
    const errs = topPts.map((p) => {
      const dx = p.x - xc;
      const pred = yc + (dx < 0 ? mL * dx : mR * dx);
      return Math.abs(p.y - pred);
    });
    const err2 = trimmedMad(errs);
    if (!bestCorner || err2 < bestCorner.err2) {
      bestCorner = { xc, yc, mL, mR, err2 };
    }
  }

  let cornerSide = null; // "right" -> Corner (105,0), "left" -> Corner (0,0)
  if (bestCorner && bestCorner.err2 < err1 * 0.68 && (err1 - bestCorner.err2) > 1.1) {
    const bend = bestCorner.mR - bestCorner.mL;
    if (bend > 0.17) {
      if (bestCorner.mR > 0.16 && Math.abs(bestCorner.mR) > Math.abs(bestCorner.mL) * 1.15) {
        cornerSide = "right";
      } else if (bestCorner.mL < -0.16 && Math.abs(bestCorner.mL) > Math.abs(bestCorner.mR) * 1.15) {
        cornerSide = "left";
      }
    }
  }

  // 7. Split white chalk line-pair Hough votes into LEFT half vs RIGHT half (detects symmetric Reverse Behind-Goal Replay!)
  const voteHalfSlopes = (pts) => {
    const bins = new Int32Array(31); // -1.5 .. +1.5 step 0.1
    const maxS = Math.min(pts.length, 220);
    const stride = Math.max(1, Math.floor(pts.length / Math.max(1, maxS)));
    for (let i = 0; i < pts.length; i += stride) {
      const p1 = pts[i];
      for (let j = i + stride; j < pts.length; j += stride * 3) {
        const p2 = pts[j];
        const dy = p2.y - p1.y;
        if (Math.abs(dy) < 10) continue;
        const slope = (p2.x - p1.x) / dy;
        if (Math.abs(slope) <= 1.5) {
          const bi = Math.max(0, Math.min(30, Math.round(slope * 10) + 15));
          bins[bi]++;
        }
      }
    }
    let bestB = 15, bestV = 0;
    for (let i = 0; i < 31; i++) {
      if (bins[i] > bestV) { bestV = bins[i]; bestB = i; }
    }
    return { slope: bestV >= 8 ? (bestB - 15) * 0.1 : 0, votes: bestV };
  };

  const leftHalfChalk = chalkPts.filter((p) => p.x < aw * 0.5);
  const rightHalfChalk = chalkPts.filter((p) => p.x >= aw * 0.5);
  const leftVote = voteHalfSlopes(leftHalfChalk);
  const rightVote = voteHalfSlopes(rightHalfChalk);
  const allVote = voteHalfSlopes(chalkPts);

  // Detect white horizontal goal-net band sitting directly on top of straight topLine (reverse behind-goal angle signature)
  let topGoalWhiteCols = 0;
  let maxWhiteRun = 0;
  let curWhiteRun = 0;
  for (let x = Math.floor(aw * 0.15); x < Math.floor(aw * 0.85); x += 2) {
    const ty = Math.max(12, Math.min(ah - 6, Math.round(singleTop.m * x + singleTop.b)));
    let whitePx = 0;
    for (let y = Math.max(2, ty - 14); y < ty; y++) {
      const p4 = (y * aw + x) * 4;
      const hsv = rgbToHsv(data[p4], data[p4 + 1], data[p4 + 2]);
      if (hsv.v > 0.62 && hsv.s < 0.25) whitePx++;
    }
    if (whitePx >= 5) {
      topGoalWhiteCols++;
      curWhiteRun++;
      if (curWhiteRun > maxWhiteRun) maxWhiteRun = curWhiteRun;
    } else {
      curWhiteRun = 0;
    }
  }
  const hasCenteredGoalFrameOnTop = maxWhiteRun >= 11 && topGoalWhiteCols <= 48;
  const hasSymmetricBoxLines =
    leftVote.votes >= 10 && rightVote.votes >= 10 && leftVote.slope <= -0.18 && rightVote.slope >= 0.18;
  const hasMildSymmetricWithGoal =
    hasCenteredGoalFrameOnTop
    && leftVote.votes >= 8 && rightVote.votes >= 8
    && leftVote.slope <= -0.10 && rightVote.slope >= 0.10;

  if (!cornerSide && (hasSymmetricBoxLines || hasMildSymmetricWithGoal)) {
    return rejectShot(
      "reverse_goal_cam",
      "Kamera Replay Belakang Gawang",
      "Reverse Endline / Simetris (Dilewati agar tidak duplikat)"
    );
  }

  // 8. Classify Main Broadcast Gantry Pitch Area & Synthesize Exact 4 Homography Points!
  const clampN = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const aspectWH = aw / ah;

  // Helper: scan white goalpost/net density directly above a goal-line ray to pinpoint exact Goal Center (105,34) or (0,34)
  const findGoalCenterOnRay = (uCorner, vCorner, mGoalNorm, dirSign) => {
    const uMin = dirSign > 0 ? uCorner + 0.14 : Math.max(0.03, uCorner - 0.38);
    const uMax = dirSign > 0 ? Math.min(0.97, uCorner + 0.38) : uCorner - 0.14;
    if (uMax <= uMin + 0.04) return null;
    let bestScore = 0;
    let bestU = null;
    for (let u = uMin; u <= uMax; u += 0.015) {
      const vRay = vCorner + mGoalNorm * (u - uCorner);
      if (vRay < 0.18 || vRay > 0.72) continue;
      let score = 0;
      for (let du = -0.04; du <= 0.04; du += 0.01) {
        const px = Math.round((u + du) * aw);
        if (px < 2 || px >= aw - 2) continue;
        const pyBase = Math.round((vCorner + mGoalNorm * (u + du - uCorner)) * ah);
        const pyTop = Math.max(2, pyBase - Math.round(ah * 0.11));
        for (let py = pyTop; py < pyBase - 1; py++) {
          const p4 = (py * aw + px) * 4;
          const hsv = rgbToHsv(data[p4], data[p4 + 1], data[p4 + 2]);
          if (hsv.v > 0.60 && hsv.s < 0.28) score++;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestU = u;
      }
    }
    return bestScore >= 18 && bestU !== null ? bestU : null;
  };

  let presetId = "midfield_wide";
  let areaLabel = "Kamera Tengah Broadcast (Midfield)";
  let panDeg = Math.round(allVote.slope * 32);
  let tiltDeg = +((Math.atan(singleTop.m) * 180) / Math.PI).toFixed(1);
  let confidence = 76;
  let cornerFlagNorm = null;
  let goalCenterNorm = null;
  let videoNormPts;

  if (cornerSide === "right" && bestCorner) {
    presetId = "right_box";
    const uC = clampN(bestCorner.xc / aw, 0.22, 0.82);
    const vC = clampN(bestCorner.yc / ah, 0.12, 0.44);
    const mFarNorm = bestCorner.mL * aspectWH;
    const mGoalNorm = Math.max(0.26, bestCorner.mR * aspectWH);
    tiltDeg = +((Math.atan(bestCorner.mL) * 180) / Math.PI).toFixed(1);
    panDeg = Math.max(16, Math.min(44, Math.round(bestCorner.mR * 82)));
    confidence = 91;
    cornerFlagNorm = { u: uC, v: vC, label: "Corner (105, 0)" };

    const pitchH = Math.max(0.45, 0.94 - vC);
    const detectedGoalU = findGoalCenterOnRay(uC, vC, mGoalNorm, +1);
    const estDu34 = clampN((pitchH * 0.25) / mGoalNorm, 0.18, 0.34);
    const u34 = detectedGoalU !== null
      ? clampN(detectedGoalU, uC + 0.14, 0.97)
      : clampN(uC + estDu34, uC + 0.14, 0.96);
    const v34 = clampN(vC + mGoalNorm * (u34 - uC), vC + 0.08, 0.72);
    const du34 = Math.max(0.14, u34 - uC);
    const dv34 = Math.max(0.08, v34 - vC);
    goalCenterNorm = { u: u34, v: v34 };

    // True broadcast perspective synthesis matching verified Emirates frames (00:24, 01:42, 01:45):
    // 1. (88.5, 13.84)  2. (105, 0)  3. (105, 34)  4. (88.5, 54.16)
    const du16 = clampN(du34 * 0.94, 0.16, 0.32);
    const u1 = clampN(uC - du16 * 0.80, 0.10, uC - 0.12);
    const v1 = clampN(vC - mFarNorm * (uC - u1) + dv34 * 0.40, vC + 0.04, 0.56);
    const dvBox = clampN(dv34 * 2.25, 0.22, 0.90 - v1);
    const duDvBox = clampN(1 / Math.max(0.35, mGoalNorm * 1.68), 0.48, 1.18);
    const u4 = clampN(u1 + dvBox * duDvBox, u1 + 0.14, 0.95);
    const v4 = clampN(v1 + dvBox, 0.60, 0.92);

    videoNormPts = [
      { u: u1, v: v1 },
      { u: uC, v: vC },
      { u: u34, v: v34 },
      { u: u4, v: v4 },
    ];
    areaLabel = `Kotak Penalti Kanan · Lock Corner (105,0)${detectedGoalU ? " + Gawang" : ""}`;
  } else if (cornerSide === "left" && bestCorner) {
    presetId = "left_box";
    const uC = clampN(bestCorner.xc / aw, 0.18, 0.78);
    const vC = clampN(bestCorner.yc / ah, 0.12, 0.44);
    const mFarNorm = bestCorner.mR * aspectWH;
    const mGoalNorm = Math.min(-0.26, bestCorner.mL * aspectWH);
    const absGoal = Math.abs(mGoalNorm);
    tiltDeg = +((Math.atan(bestCorner.mR) * 180) / Math.PI).toFixed(1);
    panDeg = -Math.max(16, Math.min(44, Math.round(-bestCorner.mL * 82)));
    confidence = 91;
    cornerFlagNorm = { u: uC, v: vC, label: "Corner (0, 0)" };

    const pitchH = Math.max(0.45, 0.94 - vC);
    const detectedGoalU = findGoalCenterOnRay(uC, vC, mGoalNorm, -1);
    const estDu34 = clampN((pitchH * 0.25) / absGoal, 0.18, 0.34);
    const u34 = detectedGoalU !== null
      ? clampN(detectedGoalU, 0.03, uC - 0.14)
      : clampN(uC - estDu34, 0.04, uC - 0.14);
    const v34 = clampN(vC + mGoalNorm * (u34 - uC), vC + 0.08, 0.72);
    const du34 = Math.max(0.14, uC - u34);
    const dv34 = Math.max(0.08, v34 - vC);
    goalCenterNorm = { u: u34, v: v34 };

    // Exact mirror perspective matching verified Emirates frames (00:52, 01:17, 01:20):
    // 1. (0, 0)  2. (16.5, 13.84)  3. (16.5, 54.16)  4. (0, 34)
    const du16 = clampN(du34 * 0.94, 0.16, 0.32);
    const u2 = clampN(uC + du16 * 0.82, uC + 0.12, 0.90);
    const v2 = clampN(vC + mFarNorm * (u2 - uC) + dv34 * 0.40, vC + 0.04, 0.56);
    const dvBox = clampN(dv34 * 2.30, 0.22, 0.90 - v2);
    const duDvBox = clampN(1 / Math.max(0.35, absGoal * 1.68), 0.48, 1.18);
    const u3 = clampN(u2 - dvBox * duDvBox, 0.05, u2 - 0.14);
    const v3 = clampN(v2 + dvBox, 0.60, 0.92);

    videoNormPts = [
      { u: uC, v: vC },
      { u: u2, v: v2 },
      { u: u3, v: v3 },
      { u: u34, v: v34 },
    ];
    areaLabel = `Kotak Penalti Kiri · Lock Corner (0,0)${detectedGoalU ? " + Gawang" : ""}`;
  } else if (allVote.votes >= 12 && allVote.slope >= 0.35 && rightGrass < leftGrass * 0.92) {
    // Fallback right_box when corner flag is just off-screen at the top-right edge
    presetId = "right_box";
    panDeg = Math.max(14, Math.min(38, Math.round(allVote.slope * 45)));
    confidence = 75;
    areaLabel = "Kotak Penalti Kanan (Transisi Box)";
    const vOff = clampN(medianTopV - 0.27, -0.08, 0.12);
    videoNormPts = CALIBRATION_PRESETS.right_box.defaultVideoNorm.map((p) => ({
      u: p.u,
      v: clampN(p.v + vOff, 0.10, 0.92),
    }));
  } else if (allVote.votes >= 12 && allVote.slope <= -0.35 && leftGrass < rightGrass * 0.92) {
    presetId = "left_box";
    panDeg = -Math.max(14, Math.min(38, Math.round(-allVote.slope * 45)));
    confidence = 75;
    areaLabel = "Kotak Penalti Kiri (Transisi Box)";
    const vOff = clampN(medianTopV - 0.26, -0.08, 0.12);
    videoNormPts = CALIBRATION_PRESETS.left_box.defaultVideoNorm.map((p) => ({
      u: p.u,
      v: clampN(p.v + vOff, 0.10, 0.92),
    }));
  } else {
    // Midfield wide broadcast camera (00:00-00:04, 01:40)
    presetId = "midfield_wide";
    areaLabel = "Kamera Tengah Broadcast (Midfield)";
    panDeg = Math.round(allVote.slope * 28);
    confidence = 80;
    const yTopAt = (u) => clampN((singleTop.m * (u * aw) + singleTop.b) / ah, 0.08, 0.45);
    const yBotAt = (u) => clampN((botLine.m * (u * aw) + botLine.b) / ah, 0.68, 0.97);
    const vTL = yTopAt(0.18);
    const vTR = yTopAt(0.82);
    const vBR = yBotAt(0.92);
    const vBL = yBotAt(0.08);
    videoNormPts = [
      { u: 0.18, v: clampN(vTL + (vBL - vTL) * 0.08, 0.14, 0.46) },
      { u: 0.82, v: clampN(vTR + (vBR - vTR) * 0.08, 0.14, 0.46) },
      { u: 0.93, v: clampN(vBR - (vBR - vTR) * 0.06, 0.68, 0.94) },
      { u: 0.07, v: clampN(vBL - (vBL - vTL) * 0.06, 0.68, 0.94) },
    ];
  }

  const panText = panDeg > 8 ? `Pan +${panDeg}° Kanan` : panDeg < -8 ? `Pan ${panDeg}° Kiri` : "Tengah 0°";
  const angleLabel = `Main Gantry · ${panText} · Tilt ${tiltDeg > 0 ? "+" : ""}${tiltDeg}°`;

  return {
    isPitchShot: true,
    shotType: presetId,
    presetId,
    areaLabel,
    angleLabel,
    panDeg,
    tiltDeg,
    grassPct,
    confidence,
    cornerFlagNorm,
    goalCenterNorm,
    videoNormPts,
    pitchPts: CALIBRATION_PRESETS[presetId].pitchPts,
  };
}

/**
 * Real-Time In-Browser Computer Vision Extractor (Turf-Exclusion + Connected Components + Kit Classifier + Tracker).
 */
export class BrowserRealtimeCvExtractor {
  /**
   * @param {{
   *   homeHex: string,
   *   awayHex: string,
   *   analysisWidth?: number,
   *   sensitivity?: number,
   *   homeNames?: Array<{ num: number, name: string, role: string }>,
   *   awayNames?: Array<{ num: number, name: string, role: string }>,
   * }} opts
   */
  constructor(opts) {
    this.homeRgb = hexToRgb(opts.homeHex || "#EF0107");
    this.awayRgb = hexToRgb(opts.awayHex || "#2563EB");
    this.analysisWidth = opts.analysisWidth || 440;
    this.sensitivity = opts.sensitivity ?? 0.55;
    this.homeNames = opts.homeNames || [];
    this.awayNames = opts.awayNames || [];

    this.workCanvas = document.createElement("canvas");
    this.workCtx = this.workCanvas.getContext("2d", { willReadFrequently: true });
    /** @type {Map<string, { id: string, side: string, num: number, name: string, role: string, x: number, y: number, vx: number, vy: number, speedKmh: number, maxSpeedKmh: number, distanceM: number, hsrM: number, sprintM: number, sprintCount: number, inSprint: boolean, accelMs2: number, peakAccelMs2: number, missed: number, lastT: number }>} */
    this.tracks = new Map();
    this.nextHomeNum = 1;
    this.nextAwayNum = 1;
    this.lastBall = { x: 52.5, y: 34.0, t: 0, vx: 0, vy: 0 };
    this.ballSpeedKmh = 0;
    this.peakBallSpeedKmh = 0;
    this.ballDistanceM = 0;
    /** @type {Uint8ClampedArray | null} */
    this.prevLuma = null;
    this.keyframes = [];
  }

  setKitColors(homeHex, awayHex) {
    this.homeRgb = hexToRgb(homeHex);
    this.awayRgb = hexToRgb(awayHex);
  }

  reset() {
    this.tracks.clear();
    this.nextHomeNum = 1;
    this.nextAwayNum = 1;
    this.lastBall = { x: 52.5, y: 34.0, t: 0, vx: 0, vy: 0 };
    this.ballSpeedKmh = 0;
    this.peakBallSpeedKmh = 0;
    this.ballDistanceM = 0;
    this.prevLuma = null;
    this.keyframes = [];
  }

  /**
   * Extract players + ball from current video/canvas frame, project to 105x68m via H, and update tracks.
   * @param {HTMLVideoElement | HTMLCanvasElement} source
   * @param {number[]} H Video (native source px) -> Pitch (meters)
   * @param {number} timestampSec
   */
  processFrame(source, H, timestampSec) {
    const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
    const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
    if (!srcW || !srcH || !H || !this.workCtx) return null;

    const aw = Math.min(this.analysisWidth, srcW);
    const ah = Math.max(120, Math.round((srcH / srcW) * aw));
    if (this.workCanvas.width !== aw || this.workCanvas.height !== ah) {
      this.workCanvas.width = aw;
      this.workCanvas.height = ah;
      this.prevLuma = null;
    }

    this.workCtx.drawImage(source, 0, 0, aw, ah);
    const img = this.workCtx.getImageData(0, 0, aw, ah);
    const data = img.data;
    const scaleX = srcW / aw;
    const scaleY = srcH / ah;

    // 1. Auto-calibrate green turf hue/sat band from pixels inside the calibrated pitch
    let grassHueSum = 0;
    let grassCount = 0;
    const pitchMask = new Uint8Array(aw * ah);
    const fgMask = new Uint8Array(aw * ah);
    const luma = new Uint8ClampedArray(aw * ah);

    // Coarse pitch-polygon test on 2px grid, interpolate mask (exclude scoreboard/crest overlays!)
    for (let y = 0; y < ah; y += 2) {
      for (let x = 0; x < aw; x += 2) {
        if (isBroadcastOverlayCorner(x / aw, y / ah)) continue;
        const pt = projectPoint(H, x * scaleX, y * scaleY);
        if (pt && pt.x >= -1.5 && pt.x <= PITCH_L + 1.5 && pt.y >= -1.5 && pt.y <= PITCH_W + 1.5) {
          pitchMask[y * aw + x] = 1;
          if (x + 1 < aw) pitchMask[y * aw + x + 1] = 1;
          if (y + 1 < ah) {
            pitchMask[(y + 1) * aw + x] = 1;
            if (x + 1 < aw) pitchMask[(y + 1) * aw + x + 1] = 1;
          }
          const idx = (y * aw + x) * 4;
          const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
          if (hsv.h >= 66 && hsv.h <= 162 && hsv.s >= 0.16 && hsv.v >= 0.14 && !isHiVisYellow(hsv)) {
            grassHueSum += hsv.h;
            grassCount++;
          }
        }
      }
    }

    const meanGrassHue = grassCount > 40 ? grassHueSum / grassCount : 96;
    const hueTol = 28 - this.sensitivity * 8;
    const hueLow = Math.max(66, meanGrassHue - hueTol);
    const hueHigh = Math.min(165, meanGrassHue + hueTol + 4);
    const homeHsv = rgbToHsv(this.homeRgb[0], this.homeRgb[1], this.homeRgb[2]);
    const awayHsv = rgbToHsv(this.awayRgb[0], this.awayRgb[1], this.awayRgb[2]);
    const teamWearsYellow = isHiVisYellow(homeHsv) || isHiVisYellow(awayHsv);

    // 2. Build foreground mask (pixels inside pitch that are NOT grass; never swallow Hi-Vis yellow ball!)
    for (let i = 0; i < aw * ah; i++) {
      const p4 = i * 4;
      const r = data[p4];
      const g = data[p4 + 1];
      const b = data[p4 + 2];
      luma[i] = (r * 77 + g * 150 + b * 29) >> 8;
      if (!pitchMask[i]) continue;

      const hsv = rgbToHsv(r, g, b);
      const isGrass = hsv.h >= hueLow && hsv.h <= hueHigh && hsv.s >= 0.15 && hsv.v >= 0.12 && hsv.v <= 0.88 && !isHiVisYellow(hsv);
      if (!isGrass) fgMask[i] = 1;
    }

    // 3. Connected-component labeling (BFS on 2px stride for high speed)
    const visited = new Uint8Array(aw * ah);
    const detections = [];
    const ballCandidates = [];
    const queue = new Int32Array(aw * ah);

    for (let y = 2; y < ah - 2; y += 2) {
      for (let x = 2; x < aw - 2; x += 2) {
        const start = y * aw + x;
        if (!fgMask[start] || visited[start]) continue;

        let qHead = 0;
        let qTail = 0;
        queue[qTail++] = start;
        visited[start] = 1;

        let minX = x, maxX = x, minY = y, maxY = y;
        let count = 0;
        let sumR = 0, sumG = 0, sumB = 0;
        let motionSum = 0;

        while (qHead < qTail && count < 1800) {
          const cur = queue[qHead++];
          const cy = (cur / aw) | 0;
          const cx = cur - cy * aw;
          count++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          const p4 = cur * 4;
          sumR += data[p4];
          sumG += data[p4 + 1];
          sumB += data[p4 + 2];
          if (this.prevLuma) motionSum += Math.abs(luma[cur] - this.prevLuma[cur]);

          // 4-neighbor expansion with 2px step
          const nbs = [
            cx + 2 < aw ? cur + 2 : -1,
            cx - 2 >= 0 ? cur - 2 : -1,
            cy + 2 < ah ? cur + aw * 2 : -1,
            cy - 2 >= 0 ? cur - aw * 2 : -1,
          ];
          for (const nb of nbs) {
            if (nb >= 0 && fgMask[nb] && !visited[nb]) {
              visited[nb] = 1;
              queue[qTail++] = nb;
            }
          }
        }

        const bw = maxX - minX + 2;
        const bh = maxY - minY + 2;
        const aspect = bh / Math.max(1, bw);
        const avgMotion = motionSum / Math.max(1, count);
        const avgR = sumR / count;
        const avgG = sumG / count;
        const avgB = sumB / count;

        // Filter out long thin white pitch lines (very wide/flat or very low fill ratio)
        const fillRatio = (count * 4) / Math.max(1, bw * bh);
        const isChalkLine = (bw > aw * 0.16 && fillRatio < 0.25) || (aspect < 0.35 && bw > 26);
        if (isChalkLine) continue;

        // Project foot center `(cx, bottom)` into pitch meters
        const footU = ((minX + maxX) * 0.5) * scaleX;
        const footV = maxY * scaleY;
        const pitchPt = projectPoint(H, footU, footV);
        if (!pitchPt || pitchPt.x < 0 || pitchPt.x > PITCH_L || pitchPt.y < 0 || pitchPt.y > PITCH_W) continue;

        // Compact bright/Hi-Vis yellow moving object -> ball candidate
        if (count >= 2 && count <= 26 && bw <= 18 && bh <= 18 && aspect >= 0.5 && aspect <= 1.75) {
          const brightness = (avgR + avgG + avgB) / 3;
          const blobHsv = rgbToHsv(avgR, avgG, avgB);
          const isYellowBall = blobHsv.h >= 40 && blobHsv.h <= 68 && blobHsv.s >= 0.38 && blobHsv.v >= 0.54;
          const isWhiteBall = blobHsv.v >= 0.72 && blobHsv.s <= 0.28;
          const distPrev = Math.hypot(pitchPt.x - this.lastBall.x, pitchPt.y - this.lastBall.y);
          if (isYellowBall || isWhiteBall || brightness > 158 || avgMotion > 18) {
            const score =
              (isYellowBall ? 3.2 : isWhiteBall ? 1.8 : (brightness / 255) * 1.6)
              + (avgMotion / 35) * 2.4
              - Math.min(25, distPrev) * 0.08;
            ballCandidates.push({
              x: pitchPt.x,
              y: pitchPt.y,
              bbox: { x: minX * scaleX, y: minY * scaleY, w: bw * scaleX, h: bh * scaleY },
              score,
            });
          }
          continue;
        }

        // Player-sized blob filter
        if (count < 10 || bh < 9 || bw < 4 || bh > ah * 0.34 || bw > aw * 0.12 || aspect < 0.65 || aspect > 4.6) {
          continue;
        }

        // Sample central chest/torso jersey color (24%..50% H, 28%..72% W -> avoids Arsenal's white sleeves & shorts!)
        const ty0 = Math.max(0, Math.floor(minY + bh * 0.24));
        const ty1 = Math.min(ah - 1, Math.ceil(minY + bh * 0.50));
        const tx0 = Math.max(0, Math.floor(minX + bw * 0.28));
        const tx1 = Math.min(aw - 1, Math.ceil(maxX - bw * 0.28));
        let jr = 0, jg = 0, jb = 0, jc = 0;
        for (let ty = ty0; ty <= ty1; ty++) {
          for (let tx = tx0; tx <= tx1; tx++) {
            const ti = ty * aw + tx;
            if (!fgMask[ti]) continue;
            const p4 = ti * 4;
            jr += data[p4];
            jg += data[p4 + 1];
            jb += data[p4 + 2];
            jc++;
          }
        }
        const kr = jc > 0 ? jr / jc : avgR;
        const kg = jc > 0 ? jg / jc : avgG;
        const kb = jc > 0 ? jb / jc : avgB;

        // Explicitly skip bright yellow referee shirt when neither club wears yellow
        if (!teamWearsYellow && isHiVisYellow(rgbToHsv(kr, kg, kb))) continue;

        const dHome = colorDist(kr, kg, kb, this.homeRgb[0], this.homeRgb[1], this.homeRgb[2]);
        const dAway = colorDist(kr, kg, kb, this.awayRgb[0], this.awayRgb[1], this.awayRgb[2]);
        const minDist = Math.min(dHome, dAway);
        // Reject referee/steward/ad artifacts far from both kits
        if (minDist > 300) continue;

        const side = dHome <= dAway ? "home" : "away";
        detections.push({
          side,
          x: pitchPt.x,
          y: pitchPt.y,
          bbox: { x: minX * scaleX, y: minY * scaleY, w: bw * scaleX, h: bh * scaleY },
          kitRgb: [Math.round(kr), Math.round(kg), Math.round(kb)],
        });
      }
    }

    this.prevLuma = luma;

    // Cap to max 11 per side by strongest cluster spacing
    const pruned = [];
    for (const side of ["home", "away"]) {
      const sideDets = detections.filter((d) => d.side === side);
      const kept = [];
      for (const d of sideDets) {
        if (kept.some((k) => Math.hypot(k.x - d.x, k.y - d.y) < 1.2)) continue;
        kept.push(d);
        if (kept.length >= 11) break;
      }
      pruned.push(...kept);
    }

    // 4. Update Multi-Object Tracks with EMA smoothing + speed (km/h)
    const matchedTrackIds = new Set();
    const unmatchedDets = [];

    for (const det of pruned) {
      let bestId = null;
      let bestDist = 6.5; // max jump meters between processed frames
      for (const [tid, tr] of this.tracks.entries()) {
        if (tr.side !== det.side || matchedTrackIds.has(tid)) continue;
        const d = Math.hypot(tr.x - det.x, tr.y - det.y);
        if (d < bestDist) {
          bestDist = d;
          bestId = tid;
        }
      }
      if (bestId) {
        const tr = this.tracks.get(bestId);
        const dt = Math.max(0.05, Math.min(1.5, timestampSec - tr.lastT));
        const alpha = 0.48;
        const nx = tr.x + (det.x - tr.x) * alpha;
        const ny = tr.y + (det.y - tr.y) * alpha;
        const distM = Math.hypot(nx - tr.x, ny - tr.y);
        const prevSpeedMs = tr.speedKmh / 3.6;
        const rawSpeedMs = Math.min(10.2, distM / dt); // cap ~36.7 km/h
        const smoothSpeedMs = prevSpeedMs * 0.4 + rawSpeedMs * 0.6;
        const speedKmh = +(smoothSpeedMs * 3.6).toFixed(1);
        const accelMs2 = +Math.max(-9.5, Math.min(9.5, (smoothSpeedMs - prevSpeedMs) / dt)).toFixed(2);

        tr.vx = (nx - tr.x) / dt;
        tr.vy = (ny - tr.y) / dt;
        tr.speedKmh = speedKmh;
        if (speedKmh > tr.maxSpeedKmh) tr.maxSpeedKmh = speedKmh;
        if (distM < 8) {
          tr.distanceM += distM;
          if (speedKmh >= 25.2) {
            tr.sprintM += distM;
            if (!tr.inSprint) {
              tr.sprintCount += 1;
              tr.inSprint = true;
            }
          } else {
            if (speedKmh >= 20.0) tr.hsrM += distM;
            if (speedKmh < 22.0) tr.inSprint = false;
          }
        }
        tr.accelMs2 = accelMs2;
        if (Math.abs(accelMs2) > tr.peakAccelMs2) tr.peakAccelMs2 = +Math.abs(accelMs2).toFixed(2);
        tr.x = nx;
        tr.y = ny;
        tr.missed = 0;
        tr.lastT = timestampSec;
        det.track = tr;
        matchedTrackIds.add(bestId);
      } else {
        unmatchedDets.push(det);
      }
    }

    // Create new tracks for unmatched detections (binding verified Arsenal/Man Utd squad names when available)
    for (const det of unmatchedDets) {
      const isHome = det.side === "home";
      const pool = isHome ? this.homeNames : this.awayNames;
      const slotIdx = isHome ? this.nextHomeNum - 1 : this.nextAwayNum - 1;
      const squadMeta = pool[slotIdx % Math.max(1, pool.length)];
      const num = squadMeta ? squadMeta.num : (isHome ? this.nextHomeNum : this.nextAwayNum);
      const name = squadMeta ? squadMeta.name : `${isHome ? "H" : "A"}${num}`;
      const role = squadMeta ? squadMeta.role : (isHome ? "ARS" : "MUN");
      if (isHome) this.nextHomeNum++;
      else this.nextAwayNum++;

      const id = `${det.side}_${num}_${Math.random().toString(36).slice(2, 5)}`;
      const tr = {
        id,
        side: det.side,
        num,
        name,
        role,
        x: det.x,
        y: det.y,
        vx: 0,
        vy: 0,
        speedKmh: 0,
        maxSpeedKmh: 0,
        distanceM: 0,
        hsrM: 0,
        sprintM: 0,
        sprintCount: 0,
        inSprint: false,
        accelMs2: 0,
        peakAccelMs2: 0,
        missed: 0,
        lastT: timestampSec,
      };
      this.tracks.set(id, tr);
      det.track = tr;
      matchedTrackIds.add(id);
    }

    // Age & expire lost tracks smoothly
    for (const [tid, tr] of this.tracks.entries()) {
      if (!matchedTrackIds.has(tid)) {
        tr.missed++;
        if (tr.missed > 8) this.tracks.delete(tid);
      }
    }

    // 5. Pick best ball detection + compute ball speed (km/h), peak speed, & ball distance
    ballCandidates.sort((a, b) => b.score - a.score);
    let ballBbox = null;
    if (ballCandidates.length > 0) {
      const best = ballCandidates[0];
      const bDt = Math.max(0.05, Math.min(1.5, timestampSec - this.lastBall.t));
      const alpha = 0.55;
      const nbx = this.lastBall.x + (best.x - this.lastBall.x) * alpha;
      const nby = this.lastBall.y + (best.y - this.lastBall.y) * alpha;
      const bDist = Math.hypot(nbx - this.lastBall.x, nby - this.lastBall.y);
      const instBallKmh = bDist < 38 ? Math.min(135, (bDist / bDt) * 3.6) : 0;
      this.ballSpeedKmh = +(this.ballSpeedKmh * 0.35 + instBallKmh * 0.65).toFixed(1);
      if (this.ballSpeedKmh > this.peakBallSpeedKmh) this.peakBallSpeedKmh = this.ballSpeedKmh;
      if (bDist < 38) this.ballDistanceM += bDist;
      this.lastBall = {
        x: nbx,
        y: nby,
        t: timestampSec,
        vx: (nbx - this.lastBall.x) / bDt,
        vy: (nby - this.lastBall.y) / bDt,
      };
      ballBbox = best.bbox;
    } else {
      this.ballSpeedKmh = +(this.ballSpeedKmh * 0.78).toFixed(1);
    }

    const activePlayers = Array.from(this.tracks.values()).map((tr) => ({
      id: tr.id,
      side: tr.side,
      num: tr.num,
      name: tr.name,
      role: tr.role,
      x: +Math.max(0, Math.min(PITCH_L, tr.x)).toFixed(2),
      y: +Math.max(0, Math.min(PITCH_W, tr.y)).toFixed(2),
      vx: +tr.vx.toFixed(2),
      vy: +tr.vy.toFixed(2),
      speed_kmh: tr.speedKmh,
      max_speed_kmh: tr.maxSpeedKmh,
      distance_m: +tr.distanceM.toFixed(1),
      hsr_m: +tr.hsrM.toFixed(1),
      sprint_m: +tr.sprintM.toFixed(1),
      sprints: tr.sprintCount,
      accel_ms2: tr.accelMs2,
      peak_accel_ms2: tr.peakAccelMs2,
    }));

    // Nearest player determines live possession
    let poss = "home";
    let nearestDist = Infinity;
    for (const p of activePlayers) {
      const d = Math.hypot(p.x - this.lastBall.x, p.y - this.lastBall.y);
      if (d < nearestDist) {
        nearestDist = d;
        poss = p.side;
      }
    }

    const keyframe = {
      t: +timestampSec.toFixed(2),
      period: timestampSec <= 2700 ? 1 : 2,
      ball_x: +Math.max(0, Math.min(PITCH_L, this.lastBall.x)).toFixed(2),
      ball_y: +Math.max(0, Math.min(PITCH_W, this.lastBall.y)).toFixed(2),
      ball_z: 0.0,
      ball_speed_kmh: this.ballSpeedKmh,
      possession: poss,
      players: activePlayers.map((p) => ({
        id: p.id,
        side: p.side,
        num: p.num,
        name: p.name,
        role: p.role,
        x: p.x,
        y: p.y,
        speed_kmh: p.speed_kmh,
      })),
    };

    return {
      keyframe,
      detections: pruned,
      ballBbox,
      activePlayers,
      ballTelemetry: {
        speedKmh: this.ballSpeedKmh,
        peakSpeedKmh: this.peakBallSpeedKmh,
        distanceM: +this.ballDistanceM.toFixed(1),
        vx: +this.lastBall.vx.toFixed(2),
        vy: +this.lastBall.vy.toFixed(2),
      },
      teamShape: computeTeamShapeMetrics(activePlayers),
    };
  }
}

/**
 * Render a perspective-warped Broadcast Camera synthetic frame of Arsenal 3-2 Man Utd
 * (32' Ben White right-flank cross -> Piero Hincapié diving header near the penalty spot)
 * so users can verify Homography + Realtime CV extraction live without needing an MP4 first!
 *
 * @param {HTMLCanvasElement} canvas
 * @param {number} clipSec 0..14s
 * @param {number[]} Hinv Pitch -> Broadcast Canvas px
 */
export function renderDemoBroadcastFrame(canvas, clipSec, Hinv) {
  const ctx = canvas.getContext("2d");
  if (!ctx || !Hinv) return;
  const w = canvas.width;
  const h = canvas.height;

  // Stadium backdrop
  ctx.fillStyle = "#0e1522";
  ctx.fillRect(0, 0, w, h);

  // Project full pitch polygon (or visible right half)
  const poly = [
    projectPoint(Hinv, 52, 0),
    projectPoint(Hinv, 105, 0),
    projectPoint(Hinv, 105, 68),
    projectPoint(Hinv, 52, 68),
  ].filter(Boolean);
  if (poly.length === 4) {
    ctx.beginPath();
    ctx.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(poly[i].x, poly[i].y);
    ctx.closePath();
    ctx.fillStyle = "#1b5e36";
    ctx.fill();

    // Alternating broadcast grass bands
    for (let sx = 55; sx < 105; sx += 10) {
      const sp = [
        projectPoint(Hinv, sx, 0),
        projectPoint(Hinv, sx + 5, 0),
        projectPoint(Hinv, sx + 5, 68),
        projectPoint(Hinv, sx, 68),
      ].filter(Boolean);
      if (sp.length === 4) {
        ctx.beginPath();
        ctx.moveTo(sp[0].x, sp[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(sp[i].x, sp[i].y);
        ctx.closePath();
        ctx.fillStyle = "#206b3f";
        ctx.fill();
      }
    }
  }

  // White broadcast pitch lines (right penalty box, 6-yard box, goal line)
  const lines = [
    [105, 0, 105, 68], [52, 0, 105, 0], [52, 68, 105, 68],
    [88.5, 13.84, 105, 13.84], [88.5, 13.84, 88.5, 54.16], [88.5, 54.16, 105, 54.16],
    [99.5, 24.84, 105, 24.84], [99.5, 24.84, 99.5, 43.16], [99.5, 43.16, 105, 43.16],
  ];
  ctx.strokeStyle = "rgba(244, 248, 250, 0.88)";
  ctx.lineWidth = 2.2;
  for (const [x1, y1, x2, y2] of lines) {
    const a = projectPoint(Hinv, x1, y1);
    const b = projectPoint(Hinv, x2, y2);
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // Broadcast 3D goal frame at right goalposts (105, 30.34) .. (105, 37.66) so auto-detector locks goal center cleanly
  const gpFar = projectPoint(Hinv, 105, 30.34);
  const gpNear = projectPoint(Hinv, 105, 37.66);
  if (gpFar && gpNear) {
    const postH = 26;
    ctx.save();
    ctx.fillStyle = "rgba(248, 250, 252, 0.34)";
    ctx.beginPath();
    ctx.moveTo(gpFar.x, gpFar.y);
    ctx.lineTo(gpFar.x, gpFar.y - postH);
    ctx.lineTo(gpNear.x, gpNear.y - postH);
    ctx.lineTo(gpNear.x, gpNear.y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(gpFar.x, gpFar.y);
    ctx.lineTo(gpFar.x, gpFar.y - postH);
    ctx.lineTo(gpNear.x, gpNear.y - postH);
    ctx.lineTo(gpNear.x, gpNear.y);
    ctx.stroke();
    ctx.restore();
  }

  // Animated 32' Arsenal 3-2 Man Utd sequence: White right-flank cross -> Hincapié diving header!
  const p = Math.max(0, Math.min(1, clipSec / 14));
  const crossPhase = Math.max(0, Math.min(1, (clipSec - 3.5) / 4.5));
  const shotPhase = Math.max(0, Math.min(1, (clipSec - 8.0) / 3.2));

  const actors = [
    // Arsenal (Home Red #EF0107)
    { side: "home", x: 85 + Math.min(7.5, clipSec * 2.0), y: 59.5 }, // Ben White overlapping RB
    { side: "home", x: 84 + Math.min(9.8, clipSec * 1.25), y: 21 + Math.min(12.2, clipSec * 1.55) }, // Piero Hincapié surging to penalty spot!
    { side: "home", x: 93 + Math.min(5.2, clipSec * 0.7), y: 36 + Math.min(4.5, clipSec * 0.6) }, // Kai Havertz decoy run
    { side: "home", x: 82 + p * 6, y: 18 }, // Tzolis LW
    { side: "home", x: 83 + p * 5, y: 46 }, // Madueke RW
    { side: "home", x: 77 + p * 5, y: 34 }, // Ødegaard AM
    // Man Utd (Away Royal Blue #2563EB)
    { side: "away", x: 102.6, y: 34.0 + Math.sin(p * 2) * 1.2 }, // Lammens GK
    { side: "away", x: 96.2, y: 38.5 + p * 1.4 }, // Maguire LCB pulled by Havertz
    { side: "away", x: 95.4, y: 29.5 + p * 1.5 }, // Mazraoui RCB
    { side: "away", x: 91.5, y: 54.0 + p * 2.0 }, // Shaw LB closing White
    { side: "away", x: 91.8, y: 18.5 + p * 2.5 }, // Dalot RB
    { side: "away", x: 86.2, y: 35.0 + p * 2.0 }, // Mainoo CM
  ];

  // Sort back-to-front by screen Y for authentic broadcast depth
  const projectedActors = actors
    .map((a) => ({ ...a, pt: projectPoint(Hinv, a.x, a.y) }))
    .filter((a) => a.pt)
    .sort((a, b) => a.pt.y - b.pt.y);

  for (const a of projectedActors) {
    const px = a.pt.x;
    const py = a.pt.y;
    const depthScale = 0.72 + (py / h) * 0.65;
    const ph = 30 * depthScale;
    const pw = 12 * depthScale;
    // Ground shadow
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.ellipse(px, py, pw * 0.65, 3.2 * depthScale, 0, 0, Math.PI * 2);
    ctx.fill();
    // Shorts
    ctx.fillStyle = a.side === "home" ? "#f8fafc" : "#0f172a";
    ctx.fillRect(px - pw * 0.42, py - ph * 0.42, pw * 0.84, ph * 0.25);
    // Jersey torso (exact home red vs away royal blue so CV classifier picks it up!)
    ctx.fillStyle = a.side === "home" ? "#EF0107" : "#2563EB";
    ctx.fillRect(px - pw * 0.5, py - ph * 0.85, pw, ph * 0.46);
    // Head
    ctx.fillStyle = "#e2b99b";
    ctx.beginPath();
    ctx.arc(px, py - ph * 0.94, pw * 0.28, 0, Math.PI * 2);
    ctx.fill();
  }

  // Animated ball: White (92.5, 59.5) -> Hincapié (93.8, 33.2) -> Goal (104.5, 31.8)
  let bx = 85 + Math.min(7.5, clipSec * 2.0);
  let by = 59.5;
  let loft = 0;
  if (clipSec >= 3.5 && clipSec < 8.0) {
    bx = 92.5 + (93.8 - 92.5) * crossPhase;
    by = 59.5 + (33.2 - 59.5) * crossPhase;
    loft = Math.sin(crossPhase * Math.PI) * 26;
  } else if (clipSec >= 8.0) {
    bx = 93.8 + (104.5 - 93.8) * shotPhase;
    by = 33.2 + (31.8 - 33.2) * shotPhase;
    loft = Math.sin(shotPhase * Math.PI) * 14;
  }
  const bpt = projectPoint(Hinv, bx, by);
  if (bpt) {
    ctx.fillStyle = "rgba(0,0,0,0.4)";
    ctx.beginPath();
    ctx.ellipse(bpt.x, bpt.y, 4.5, 2.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#FACC15";
    ctx.beginPath();
    ctx.arc(bpt.x, bpt.y - loft - 3, 4.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
}
