// @ts-check
/**
 * Real-Time Broadcast Video -> 2D Pitch Coordinate & Kinematics Extraction Studio (BYOV).
 *
 * Case Study Preset: Arsenal 3-2 Manchester United (20 Des 2026 · epl26-md16-ars-mun).
 * Sources:
 *  1. Local MP4 / WebM / MOV file (zero upload, 100% local in browser)
 *  2. Live Browser Tab / Screen Capture (`getDisplayMedia`) for YouTube / Arsenal.com / Sky Sports / VLC
 *  3. Direct Video URL (.mp4/.webm) or YouTube Embed reference player
 *  4. Built-in Synthetic Broadcast Camera Demo (32' Hincapié Diving Header)
 *  5. Python AI Server Engine (`YOLOv8 + ByteTrack + OpenCV ORB Stabilization` via WebSocket)
 *
 * Telemetry:
 *  - Player running speed (km/h), Max Speed, Distance (m), High-Speed Running (20-25.2 km/h),
 *    Sprints (>= 25.2 km/h), Peak Acceleration (m/s^2), Team Defensive Line & Compactness (m),
 *    Ball Speed (km/h) live & peak, Ball Distance (m), & Pitch Zone.
 */

import { clearApiCache, getMatchDetail, saveLocalTrackingOverride } from "../api.js";
import { clearEl, el, fmtClock, safeUrl } from "../format.js";
import {
  BrowserRealtimeCvExtractor,
  CALIBRATION_PRESETS,
  PITCH_L,
  PITCH_W,
  VIDEO_SOURCES_CATALOG,
  autoDetectFieldAndArea,
  computeHomography,
  computeTeamShapeMetrics,
  describePitchZone,
  drawProjectedPitchOverlay,
  invert3x3,
  renderDemoBroadcastFrame,
} from "../lib/videoCvEngine.js";
import { navigate } from "../router.js";
import { appStore, setActiveSeason } from "../store.js";

/** Return speed zone color (Walk -> Jog -> Run -> HSR -> Sprint). */
function speedZoneColor(kmh) {
  if (kmh >= 25.2) return "#EF4444"; // Sprint (Zone 6)
  if (kmh >= 20.0) return "#F59E0B"; // High-Speed Running (Zone 5)
  if (kmh >= 14.0) return "#10B981"; // Running
  if (kmh >= 7.0) return "#38BDF8";  // Jogging
  return "#64748B";                  // Walking
}

/** Draw crisp 2D pitch + live extracted players + velocity vectors + sprint glow + ball speed. */
function drawLive2DPitch(canvas, state) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(300, Math.round(rect.width));
  const ch = Math.max(195, Math.round(rect.height));
  if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const pad = 16;
  const pw = cw - pad * 2;
  const ph = ch - pad * 2;
  const sx = (x) => pad + (x / PITCH_L) * pw;
  const sy = (y) => pad + (y / PITCH_W) * ph;
  const m2x = pw / PITCH_L;

  // Turf
  ctx.fillStyle = "#08241b";
  ctx.fillRect(0, 0, cw, ch);
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = i % 2 === 0 ? "#0f3f2f" : "#134c39";
    ctx.fillRect(pad + (i * pw) / 14, pad, pw / 14, ph);
  }

  // Lines
  ctx.strokeStyle = "rgba(241, 245, 249, 0.72)";
  ctx.lineWidth = 1.4;
  ctx.strokeRect(sx(0), sy(0), pw, ph);
  ctx.beginPath();
  ctx.moveTo(sx(52.5), sy(0));
  ctx.lineTo(sx(52.5), sy(PITCH_W));
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(sx(52.5), sy(34), 9.15 * m2x, 0, Math.PI * 2);
  ctx.stroke();

  // Boxes + penalty spots + D-arcs
  ctx.strokeRect(sx(0), sy(13.84), sx(16.5) - sx(0), sy(54.16) - sy(13.84));
  ctx.strokeRect(sx(88.5), sy(13.84), sx(105) - sx(88.5), sy(54.16) - sy(13.84));
  ctx.strokeRect(sx(0), sy(24.84), sx(5.5) - sx(0), sy(43.16) - sy(24.84));
  ctx.strokeRect(sx(99.5), sy(24.84), sx(105) - sx(99.5), sy(43.16) - sy(24.84));

  ctx.fillStyle = "rgba(241, 245, 249, 0.85)";
  for (const [px, py] of [[11, 34], [52.5, 34], [94, 34]]) {
    ctx.beginPath();
    ctx.arc(sx(px), sy(py), 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Calibration preset zone outline
  if (state.presetPts && state.presetPts.length === 4) {
    ctx.save();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
    ctx.fillStyle = "rgba(56, 189, 248, 0.08)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    state.presetPts.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(sx(pt.x), sy(pt.y));
      else ctx.lineTo(sx(pt.x), sy(pt.y));
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    state.presetPts.forEach((pt, idx) => {
      ctx.fillStyle = "#38BDF8";
      ctx.beginPath();
      ctx.arc(sx(pt.x), sy(pt.y), 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#06090f";
      ctx.font = "700 8px JetBrains Mono, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(idx + 1), sx(pt.x), sy(pt.y) + 0.5);
    });
    ctx.restore();
  }

  // Ball trail
  if (state.ballTrail.length > 2) {
    ctx.beginPath();
    state.ballTrail.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(sx(pt.x), sy(pt.y));
      else ctx.lineTo(sx(pt.x), sy(pt.y));
    });
    ctx.strokeStyle = "rgba(250, 204, 21, 0.68)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Live extracted players (prefer enriched activePlayers for velocity vectors & speed)
  const players = state.latestActivePlayers.length
    ? state.latestActivePlayers
    : (state.latestKeyframe?.players || []);

  let carrierId = null;
  let minBallDist = Infinity;
  if (state.latestKeyframe) {
    for (const p of players) {
      const d = Math.hypot(p.x - state.latestKeyframe.ball_x, p.y - state.latestKeyframe.ball_y);
      if (d < minBallDist) { minBallDist = d; carrierId = p.id; }
    }
  }

  const r = Math.max(7.5, Math.min(11, cw * 0.017));
  for (const p of players) {
    const px = sx(p.x);
    const py = sy(p.y);
    const spd = Number(p.speed_kmh || 0);
    const isCarrier = p.id === carrierId && minBallDist < 12;
    const isSprint = spd >= 25.2;

    // Velocity vector arrow when moving (> 4 km/h)
    if (state.showVectors && spd > 4 && (p.vx || p.vy)) {
      const vxPx = (p.vx || 0) * m2x * 0.45;
      const vyPx = (p.vy || 0) * (ph / PITCH_W) * 0.45;
      const ex = px + Math.max(-28, Math.min(28, vxPx));
      const ey = py + Math.max(-28, Math.min(28, vyPx));
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(ex, ey);
      ctx.strokeStyle = speedZoneColor(spd);
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    if (isSprint) {
      ctx.beginPath();
      ctx.arc(px, py, r + 6.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(239, 68, 68, 0.85)";
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (isCarrier) {
      ctx.beginPath();
      ctx.arc(px, py, r + 4.5, 0, Math.PI * 2);
      ctx.strokeStyle = "#FACC15";
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = p.side === "home" ? state.homeColor : state.awayColor;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "#FFFFFF";
    ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.font = `700 ${Math.max(8, Math.round(r * 0.85))}px JetBrains Mono, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(p.num ?? ""), px, py + 0.5);

    const lbl = p.name || p.role || "";
    const speedTag = spd >= 14 ? ` ${spd.toFixed(0)}k` : "";
    const fullLbl = `${lbl}${speedTag}`.trim();
    if (fullLbl) {
      ctx.font = "600 8.5px Inter, sans-serif";
      const tw = ctx.measureText(fullLbl).width + 6;
      ctx.fillStyle = "rgba(8, 11, 17, 0.76)";
      ctx.fillRect(px - tw / 2, py + r + 3, tw, 10);
      ctx.fillStyle = isSprint ? "#fca5a5" : isCarrier ? "#FEF08A" : "#f1f5f9";
      ctx.fillText(fullLbl, px, py + r + 8.5);
    }
  }

  // Ball + Live Ball Speed Badge
  if (state.latestKeyframe) {
    const bx = sx(state.latestKeyframe.ball_x);
    const by = sy(state.latestKeyframe.ball_y);
    ctx.beginPath();
    ctx.arc(bx, by, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#FACC15";
    ctx.fill();
    ctx.strokeStyle = "#0F172A";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    const bSpd = state.ballSpeedKmh || state.latestKeyframe.ball_speed_kmh || 0;
    if (bSpd >= 5) {
      const bTxt = `⚽ ${bSpd.toFixed(0)} km/h`;
      ctx.font = "700 9px JetBrains Mono, monospace";
      const bw = ctx.measureText(bTxt).width + 8;
      const lx = Math.max(pad + 2, Math.min(cw - pad - bw - 2, bx - bw / 2));
      const ly = Math.max(pad + 2, by - 20);
      ctx.fillStyle = "rgba(6, 9, 15, 0.86)";
      ctx.fillRect(lx, ly, bw, 13);
      ctx.fillStyle = "#FACC15";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(bTxt, lx + bw / 2, ly + 6.5);
    }
  }
}

/**
 * Render the Real-Time Video -> 2D Pitch Extraction Studio view.
 * @param {HTMLElement} container
 * @param {URLSearchParams} params
 */
export async function renderVideoTrackerView(container, params) {
  const requestedMatch = params.get("match") || "epl26-md16-ars-mun";
  const requestedSeason = params.get("season") || (
    requestedMatch.startsWith("epl26") || requestedMatch.startsWith("ucl26") || requestedMatch.startsWith("cs26")
      ? "2026-27"
      : appStore.getState().season || "2026-27"
  );
  if (appStore.getState().season !== requestedSeason) {
    setActiveSeason(/** @type {"2025-26"|"2026-27"} */ (requestedSeason));
  }

  const [matchDetail, cvCaps, cachedList] = await Promise.all([
    getMatchDetail(requestedMatch).catch(() => null),
    fetch("/api/v1/video-tracker/capabilities").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch("/api/v1/video-tracker/cache").then((r) => (r.ok ? r.json() : { videos: [] })).catch(() => ({ videos: [] })),
  ]);

  const homeTeam = matchDetail?.home_team || "Arsenal";
  const awayTeam = matchDetail?.away_team || "Manchester United";
  const homeShort = matchDetail?.home_short || "ARS";
  const awayShort = matchDetail?.away_short || "MUN";

  const state = {
    matchId: requestedMatch,
    season: requestedSeason,
    presetId: "right_box",
    presetPts: CALIBRATION_PRESETS.right_box.pitchPts,
    videoNormPts: CALIBRATION_PRESETS.right_box.defaultVideoNorm.map((p) => ({ ...p })),
    homeColor: matchDetail?.home_color || "#EF0107",
    awayColor: matchDetail?.away_color || "#2563EB",
    showGrid: true,
    showVectors: true,
    autoDetectField: true,
    lastAutoDetectMs: 0,
    lastAutoResult: null,
    recordKeyframes: true,
    targetFps: 8,
    sourceMode: /** @type {"demo" | "file" | "url"} */ ("demo"),
    isRunning: false,
    demoTimeSec: 0,
    pickMode: /** @type {"none" | "calibrate" | "pick_home" | "pick_away"} */ ("none"),
    pickNextIdx: 0,
    dragIdx: -1,
    latestKeyframe: null,
    latestActivePlayers: [],
    latestDetections: [],
    latestBallBbox: null,
    ballTrail: /** @type {Array<{ x: number, y: number }>} */ ([]),
    homePossFrames: 0,
    awayPossFrames: 0,
    topSpeedKmh: 0,
    topSpeedPlayer: "—",
    ballSpeedKmh: 0,
    peakBallSpeedKmh: 0,
    ballDistanceM: 0,
    teamShape: { home: { defLine: 0, compact: 0, width: 0 }, away: { defLine: 0, compact: 0, width: 0 } },
    /** @type {any[]} */
    recordedKeyframes: [],
    /** @type {WebSocket | null} */
    activeWs: null,
    objectUrl: /** @type {string | null} */ (null),
  };

  const extractor = new BrowserRealtimeCvExtractor({
    homeHex: state.homeColor,
    awayHex: state.awayColor,
    homeNames: matchDetail?.lineups?.home || [],
    awayNames: matchDetail?.lineups?.away || [],
  });

  clearEl(container);

  const engineBadgeText = cvCaps?.ultralytics
    ? "AI Server Ready: YOLOv8 + ByteTrack + Browser CV"
    : cvCaps?.opencv
      ? "Server OpenCV + Browser Realtime CV Ready"
      : "Browser Realtime CV Ready (Zero-Install)";

  container.appendChild(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "6px" } }, [
          el("span", { class: "badge badge-arsenal" }, [`STUDI KASUS: ${homeTeam} vs ${awayTeam} (${matchDetail?.date || "2026-12-20"})`]),
          el("span", { class: "badge badge-verified" }, [engineBadgeText]),
        ]),
        el("h1", { class: "page-title" }, ["Video → 2D Pitch & Telemetri Kecepatan Realtime"]),
        el("p", { class: "page-subtitle" }, [
          "Tempel link YouTube / URL video (diunduh otomatis ke cache lokal via yt-dlp) atau pilih file MP4 lokal, lalu ekstrak posisi 2D, kecepatan lari (km/h), kecepatan bola (km/h), HSR, sprint & akselerasi secara realtime.",
        ]),
      ]),
      el("a", {
        href: `#/replay?match=${encodeURIComponent(state.matchId)}`,
        class: "btn btn-primary btn-sm",
      }, ["▶ Buka Match Replay 2D →"]),
    ])
  );

  // Source Selector & Direct YouTube / Video URL Downloader Bar
  const fileInput = /** @type {HTMLInputElement} */ (el("input", {
    type: "file",
    accept: "video/mp4,video/webm,video/quicktime,video/x-matroska,video/*",
    style: { display: "none" },
  }));
  const btnLoadFile = el("button", { type: "button", class: "btn btn-sm", onclick: () => fileInput.click() }, [
    "📂 File MP4 Lokal",
  ]);
  const btnLoadDemo = el("button", { type: "button", class: "btn btn-sm active" }, [
    "🎬 Demo Gol Hincapié 32'",
  ]);

  const urlInput = /** @type {HTMLInputElement} */ (el("input", {
    class: "input",
    type: "url",
    placeholder: "Tempel link YouTube (https://youtu.be/... atau youtube.com/watch?v=...) atau URL .mp4…",
    style: { flex: "1", minWidth: "260px" },
  }));
  const clipStartInput = /** @type {HTMLInputElement} */ (el("input", {
    class: "input mono",
    type: "number",
    min: "0",
    placeholder: "Mulai (s)",
    title: "Opsional: potong mulai detik ke-N (butuh ffmpeg)",
    style: { width: "92px" },
  }));
  const clipEndInput = /** @type {HTMLInputElement} */ (el("input", {
    class: "input mono",
    type: "number",
    min: "1",
    placeholder: "Akhir (s)",
    title: "Opsional: potong akhir detik ke-N (butuh ffmpeg)",
    style: { width: "92px" },
  }));
  const btnDownloadUrl = el("button", { type: "button", class: "btn btn-primary btn-sm" }, ["⬇ Unduh & Muat Video"]);
  const urlStatusEl = el("div", { class: "muted", style: { fontSize: "12px", width: "100%" } }, [
    cvCaps?.yt_dlp
      ? "✓ yt-dlp siap di server — tempel link YouTube/video lalu klik '⬇ Unduh & Muat Video' untuk diproses langsung tanpa CORS."
      : "Tip: install `pip install yt-dlp` lalu restart `python run.py` agar link YouTube otomatis terunduh ke cache lokal.",
  ]);
  const cachedVideosRow = el("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", width: "100%" } });

  container.appendChild(
    el("div", { class: "filter-bar" }, [
      fileInput,
      urlInput,
      clipStartInput,
      clipEndInput,
      btnDownloadUrl,
      btnLoadFile,
      btnLoadDemo,
      urlStatusEl,
      cachedVideosRow,
    ])
  );

  // Calibration & Kit Controls (Auto Field/Angle/Area enabled by default!)
  const btnAutoField = el("button", {
    type: "button",
    class: "btn btn-accent btn-sm active",
    title: "Otomatis mendeteksi rumput, sudut kamera (pan/tilt), area lapangan & melewati close-up",
  }, ["🤖 Auto Lapangan & Sudut: ON"]);
  const btnDetectNow = el("button", { type: "button", class: "btn btn-sm" }, ["⚡ Deteksi Frame Ini"]);
  const presetSelect = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "Preset kalibrasi lapangan" },
    Object.values(CALIBRATION_PRESETS).map((p) =>
      el("option", { value: p.id, selected: p.id === state.presetId }, [p.label])
    )
  ));
  const btnCalibrate = el("button", { type: "button", class: "btn btn-sm" }, ["🎯 Manual 4 Titik"]);
  const btnResetPts = el("button", { type: "button", class: "btn btn-sm" }, ["↺ Reset"]);
  const btnGridToggle = el("button", { type: "button", class: "btn btn-sm active" }, ["Grid"]);
  const btnVecToggle = el("button", { type: "button", class: "btn btn-sm active" }, ["Vektor"]);

  const homeColorInput = /** @type {HTMLInputElement} */ (el("input", { type: "color", value: state.homeColor, "aria-label": "Warna jersey home", style: { width: "26px", height: "26px", border: "none", background: "none", cursor: "pointer" } }));
  const awayColorInput = /** @type {HTMLInputElement} */ (el("input", { type: "color", value: state.awayColor, "aria-label": "Warna jersey away", style: { width: "26px", height: "26px", border: "none", background: "none", cursor: "pointer" } }));
  const btnPickHome = el("button", { type: "button", class: "btn btn-sm", title: "Klik jersey Home langsung di video" }, [`💉 ${homeShort}`]);
  const btnPickAway = el("button", { type: "button", class: "btn btn-sm", title: "Klik jersey Away langsung di video" }, [`💉 ${awayShort}`]);

  // Live Auto-Detected Field, Camera Angle & Pitch Area Telemetry Strip
  const elAutoArea = el("span", { class: "badge badge-verified mono" }, ["Area: Mendeteksi…"]);
  const elAutoAngle = el("span", { class: "badge badge-epl mono" }, ["Sudut: —"]);
  const elAutoTurf = el("span", { class: "badge mono" }, ["Rumput: —"]);
  const calibHint = el("div", { class: "muted", style: { fontSize: "12px", width: "100%" } }, [
    "🤖 Mode Auto aktif: lapangan, sudut pan/tilt kamera, area kotak penalti/tengah, dan close-up cut terdeteksi otomatis. Geser titik 1–4 kapan saja jika ingin penyesuaian manual.",
  ]);

  container.appendChild(
    el("div", { class: "filter-bar" }, [
      btnAutoField,
      btnDetectNow,
      presetSelect,
      btnCalibrate,
      btnResetPts,
      btnGridToggle,
      btnVecToggle,
      el("div", { class: "filter-field" }, [homeColorInput, btnPickHome]),
      el("div", { class: "filter-field" }, [awayColorInput, btnPickAway]),
      el("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap", width: "100%", alignItems: "center" } }, [
        elAutoArea,
        elAutoAngle,
        elAutoTurf,
      ]),
      calibHint,
    ])
  );

  // Side-by-Side Realtime Stage
  const videoEl = /** @type {HTMLVideoElement} */ (el("video", {
    class: "tracker-video-el",
    playsinline: true,
    muted: true,
    crossorigin: "anonymous",
    preload: "metadata",
    style: { display: "none" },
  }));
  const demoCanvas = /** @type {HTMLCanvasElement} */ (el("canvas", {
    class: "tracker-video-el",
    width: 640,
    height: 360,
  }));
  const overlayCanvas = /** @type {HTMLCanvasElement} */ (el("canvas", {
    class: "tracker-overlay-canvas",
    "aria-label": "Overlay kalibrasi homografi & deteksi pemain",
  }));
  const videoStage = el("div", { class: "tracker-video-stage" }, [videoEl, demoCanvas, overlayCanvas]);

  const btnStartExtract = el("button", { type: "button", class: "btn btn-primary btn-sm" }, ["▶ Ekstrak Realtime"]);
  const btnStepFrame = el("button", { type: "button", class: "btn btn-sm" }, ["⏭ +1 Frame"]);
  const btnRecordToggle = el("button", { type: "button", class: "btn btn-sm active" }, ["● Rekam Keyframes"]);
  const btnClearBuffer = el("button", { type: "button", class: "btn btn-sm" }, ["🗑 Reset Buffer"]);
  const fpsSelect = /** @type {HTMLSelectElement} */ (el("select", { class: "select", "aria-label": "FPS ekstraksi" }, [
    el("option", { value: 5 }, ["5 Hz"]),
    el("option", { value: 8, selected: true }, ["8 Hz"]),
    el("option", { value: 12 }, ["12 Hz"]),
    el("option", { value: 20 }, ["20 Hz"]),
  ]));
  const videoScrubber = /** @type {HTMLInputElement} */ (el("input", {
    type: "range",
    min: 0,
    max: 14,
    step: 0.1,
    value: 0,
    style: { flex: "1", minWidth: "120px" },
  }));
  const videoClockEl = el("span", { class: "mono muted", style: { fontSize: "12px", minWidth: "82px", textAlign: "right" } }, ["00:00 / 00:14"]);

  const pitchCanvas = /** @type {HTMLCanvasElement} */ (el("canvas", {
    "aria-label": "Hasil koordinat lapangan 2D realtime",
  }));

  // 6-Tile Live Kinematics HUD Strip
  const elBallSpeed = el("span", { class: "stat-pill-val", style: { color: "#facc15" } }, ["0.0 km/h"]);
  const elBallPeakSub = el("span", { class: "dim mono", style: { fontSize: "10px" } }, ["Peak: 0.0 km/h"]);
  const elTopSpeed = el("span", { class: "stat-pill-val text-waste" }, ["0.0 km/h"]);
  const elTopSpeedSub = el("span", { class: "dim mono", style: { fontSize: "10px" } }, ["—"]);
  const elSprintTotal = el("span", { class: "stat-pill-val" }, ["0 sprint"]);
  const elBallZone = el("span", { class: "stat-pill-val", style: { fontSize: "11.5px" } }, ["Midfield"]);
  const elShapeVal = el("span", { class: "stat-pill-val", style: { fontSize: "11.5px" } }, ["H: — · A: —"]);
  const elKfPoss = el("span", { class: "stat-pill-val", style: { fontSize: "11.5px" } }, ["0 fr · 50–50%"]);

  const attachStatusEl = el("div", { class: "muted", style: { fontSize: "12px", minHeight: "20px" } }, [""]);
  const btnAttachActual = el("button", { type: "button", class: "btn btn-primary btn-sm" }, [
    `💾 Pasang ke Match Replay 2D (${homeShort} vs ${awayShort} · ACTUAL)`,
  ]);
  const btnDownloadJson = el("button", { type: "button", class: "btn btn-sm" }, ["↓ Unduh Keyframes JSON"]);

  container.appendChild(
    el("section", { class: "grid-2" }, [
      el("div", { class: "card", style: { display: "flex", flexDirection: "column", gap: "12px" } }, [
        el("div", { class: "card-header", style: { marginBottom: "0" } }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["1. Video Broadcast & Kalibrasi Homografi"]),
            el("div", { class: "card-sub" }, ["Geser titik 1–4 tepat ke garis lapangan agar kecepatan & posisi akurat"]),
          ]),
          el("span", { class: "badge badge-epl mono" }, ["LIVE CV"]),
        ]),
        videoStage,
        el("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, [videoScrubber, videoClockEl]),
        el("div", { class: "control-group" }, [
          btnStartExtract,
          btnStepFrame,
          btnRecordToggle,
          fpsSelect,
          btnClearBuffer,
        ]),
      ]),
      el("div", { class: "card", style: { display: "flex", flexDirection: "column", gap: "12px" } }, [
        el("div", { class: "card-header", style: { marginBottom: "0" } }, [
          el("div", {}, [
            el("div", { class: "card-title" }, ["2. Lapangan 2D & Telemetri Kecepatan Realtime"]),
            el("div", { class: "card-sub" }, [`${homeTeam} vs ${awayTeam} · Lingkaran merah putus = Sprint ≥25.2 km/h`]),
          ]),
          el("span", { class: "badge badge-verified mono" }, ["TIER A · ACTUAL"]),
        ]),
        el("div", { class: "pitch-stage" }, [pitchCanvas]),
        el("div", { class: "match-stats-strip", style: { gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" } }, [
          el("div", { class: "stat-pill" }, [el("span", { class: "stat-pill-label" }, ["Kecepatan Bola"]), elBallSpeed, elBallPeakSub]),
          el("div", { class: "stat-pill" }, [el("span", { class: "stat-pill-label" }, ["Top Speed Pemain"]), elTopSpeed, elTopSpeedSub]),
          el("div", { class: "stat-pill" }, [el("span", { class: "stat-pill-label" }, ["Sprint ≥25.2"]), elSprintTotal]),
          el("div", { class: "stat-pill" }, [el("span", { class: "stat-pill-label" }, ["Zona Bola"]), elBallZone]),
          el("div", { class: "stat-pill" }, [el("span", { class: "stat-pill-label" }, ["Garis Bek (m)"]), elShapeVal]),
          el("div", { class: "stat-pill" }, [el("span", { class: "stat-pill-label" }, ["Frames & Poss"]), elKfPoss]),
        ]),
        el("div", { class: "control-group" }, [btnAttachActual, btnDownloadJson]),
        attachStatusEl,
      ]),
    ])
  );

  // Live Physical & Speed Telemetry Table (Per Player)
  const speedTbody = el("tbody", {});
  const speedCountBadge = el("span", { class: "mono badge" }, ["0 pemain terdeteksi"]);
  container.appendChild(
    el("section", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", {}, [
          el("div", { class: "card-title" }, ["Telemetri Fisik & Kecepatan Lari Pemain Realtime"]),
          el("div", { class: "card-sub" }, [
            "Diurutkan otomatis berdasarkan kecepatan lari saat ini (km/h) · Zona fisik standar Premier League: HSR (20–25.2 km/h) & Sprint (≥25.2 km/h)",
          ]),
        ]),
        speedCountBadge,
      ]),
      el("div", { class: "table-wrap", style: { maxHeight: "310px", overflowY: "auto" } }, [
        el("table", { class: "data-table" }, [
          el("thead", {}, [
            el("tr", {}, [
              el("th", {}, ["Pemain"]),
              el("th", {}, ["Tim"]),
              el("th", {}, ["Speed Live ↓"]),
              el("th", {}, ["Max Speed"]),
              el("th", {}, ["Jarak (m)"]),
              el("th", {}, ["HSR 20–25 (m)"]),
              el("th", {}, ["Sprint ≥25.2"]),
              el("th", {}, ["Aksel Max"]),
              el("th", {}, ["Koordinat (x, y)"]),
            ]),
          ]),
          speedTbody,
        ]),
      ]),
    ])
  );

  // Curated Multi-Source Video Hub (YouTube, Arsenal.com, Sky Sports, ManUtd, Open Data)
  container.appendChild(
    el("section", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", {}, [
          el("div", { class: "card-title" }, ["Sumber Video Pertandingan (YouTube, Resmi Klub & Open Tracking)"]),
          el("div", { class: "card-sub" }, [
            "Cari highlight di YouTube / sumber resmi, salin URL videonya, lalu tempel di kolom '⬇ Unduh & Muat Video' di atas untuk langsung diekstrak ke lapangan 2D & kecepatan!",
          ]),
        ]),
        el("span", { class: "badge badge-epl" }, [`${VIDEO_SOURCES_CATALOG.length} Sumber`]),
      ]),
      el("div", { class: "grid-3" },
        VIDEO_SOURCES_CATALOG.map((src) =>
          el("article", {
            style: {
              padding: "12px 14px",
              borderRadius: "10px",
              background: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            },
          }, [
            el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" } }, [
              el("span", { class: src.kind === "OPEN_DATA" ? "badge badge-verified" : "badge badge-arsenal", style: { fontSize: "9.5px" } }, [src.source]),
            ]),
            el("a", {
              href: safeUrl(src.url),
              target: "_blank",
              rel: "noopener noreferrer",
              style: { fontWeight: "700", fontSize: "13px" },
            }, [`${src.title} ↗`]),
            el("p", { class: "muted", style: { fontSize: "11.5px" } }, [src.note]),
          ])
        )
      ),
    ])
  );

  // Mode Pro: Python AI Server (YOLOv8 + ByteTrack + OpenCV Stabilization)
  const pyVideoPath = /** @type {HTMLInputElement} */ (el("input", {
    class: "input",
    type: "text",
    placeholder: "Contoh: C:\\Videos\\Arsenal_vs_ManUtd_20Dec2026.mp4",
    style: { flex: "1", minWidth: "260px" },
  }));
  const pyStartSec = /** @type {HTMLInputElement} */ (el("input", { class: "input mono", type: "number", value: "0", min: "0", step: "1", style: { width: "84px" } }));
  const pyEndSec = /** @type {HTMLInputElement} */ (el("input", { class: "input mono", type: "number", value: "25", min: "1", step: "1", style: { width: "84px" } }));
  const pyAutoAttach = /** @type {HTMLInputElement} */ (el("input", { type: "checkbox", checked: true }));
  const pyStabilize = /** @type {HTMLInputElement} */ (el("input", { type: "checkbox", checked: true }));
  const btnRunPyWs = el("button", { type: "button", class: "btn btn-accent btn-sm" }, ["⚡ Stream AI Server (YOLOv8 / OpenCV)"]);
  const btnStopPyWs = el("button", { type: "button", class: "btn btn-sm", style: { display: "none" } }, ["■ Stop Stream"]);
  const pyStatusEl = el("div", { class: "muted mono", style: { fontSize: "12px" } }, [
    cvCaps?.server_video_ready
      ? `Siap dijalankan (${cvCaps.recommended_engine}). Masukkan path file video lokal di PC Anda lalu klik Stream.`
      : `Engine Python CV belum terpasang di server. Jalankan sekali: ${cvCaps?.install_hint || "pip install opencv-python-headless numpy ultralytics"}`,
  ]);
  const cliPreviewEl = el("pre", {
    class: "mono",
    style: {
      margin: "0",
      padding: "10px 12px",
      borderRadius: "8px",
      background: "var(--bg-input)",
      border: "1px solid var(--border-subtle)",
      fontSize: "11.5px",
      overflowX: "auto",
      color: "var(--text-secondary)",
    },
  });

  const updateCliPreview = () => {
    const vp = pyVideoPath.value.trim() || "D:\\Matches\\Arsenal_vs_ManUtd_20Dec2026.mp4";
    const presetArg = state.autoDetectField ? "auto" : state.presetId;
    cliPreviewEl.textContent =
      `python -m pipeline.video_tracker --video "${vp}" --match-id ${state.matchId} --season ${state.season} --preset ${presetArg} --home-color "${state.homeColor}" --away-color "${state.awayColor}" --start-sec ${pyStartSec.value || 0} --end-sec ${pyEndSec.value || 25} --fps 5 --attach`;
  };
  updateCliPreview();
  pyVideoPath.addEventListener("input", updateCliPreview);
  pyStartSec.addEventListener("input", updateCliPreview);
  pyEndSec.addEventListener("input", updateCliPreview);

  container.appendChild(
    el("section", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", {}, [
          el("div", { class: "card-title" }, ["Mode Pro — Ekstraksi AI Server (YOLOv8 + ByteTrack + OpenCV Camera Stabilization)"]),
          el("div", { class: "card-sub" }, [
            "Akurasi tertinggi untuk rekaman TV broadcast asli dengan kamera panning/zooming & pemain saling tumpang tindih.",
          ]),
        ]),
        el("span", { class: cvCaps?.server_video_ready ? "badge badge-verified" : "badge badge-warning" }, [
          cvCaps?.recommended_engine || "browser-only",
        ]),
      ]),
      el("div", { class: "filter-bar", style: { marginBottom: "10px" } }, [
        pyVideoPath,
        el("label", { class: "filter-field" }, ["Mulai (s):", pyStartSec]),
        el("label", { class: "filter-field" }, ["Akhir (s):", pyEndSec]),
        el("label", { class: "filter-field", style: { cursor: "pointer" } }, [pyStabilize, "Stabilisasi Pan/Tilt"]),
        el("label", { class: "filter-field", style: { cursor: "pointer" } }, [pyAutoAttach, "Auto-Attach ACTUAL"]),
        btnRunPyWs,
        btnStopPyWs,
      ]),
      pyStatusEl,
      el("div", { style: { marginTop: "10px" } }, [
        el("div", { class: "dim", style: { fontSize: "11px", marginBottom: "4px" } }, ["Atau jalankan ekstraksi batch via CLI PowerShell:"]),
        cliPreviewEl,
      ]),
    ])
  );

  const detectWorkCanvas = document.createElement("canvas");

  const setAutoMode = (enabled) => {
    state.autoDetectField = enabled;
    btnAutoField.classList.toggle("active", enabled);
    btnAutoField.textContent = enabled ? "🤖 Auto Lapangan & Sudut: ON" : "🤖 Auto Lapangan & Sudut: OFF";
    updateCliPreview();
  };

  /**
   * Run automatic field, camera pan/tilt angle, and pitch area detection on the current video/demo frame.
   * Returns `false` if frame is a non-pitch close-up / cut scene so extraction pauses cleanly.
   */
  const runAutoFieldDetection = (forceSnap = false) => {
    const src = state.sourceMode === "demo" ? demoCanvas : videoEl;
    if (state.sourceMode !== "demo" && videoEl.readyState < 2) return true;
    try {
      const det = autoDetectFieldAndArea(src, detectWorkCanvas);
      if (!det) return true;
      state.lastAutoResult = det;
      if (!det.isPitchShot) {
        state.latestDetections = [];
        state.latestBallBbox = null;
        elAutoArea.className = "badge badge-warning mono";
        elAutoArea.textContent = `⏸ ${det.areaLabel}`;
        elAutoAngle.textContent = `Sudut: ${det.angleLabel}`;
        elAutoTurf.textContent = `Rumput: ${det.grassPct}% (Cut dilewati)`;
        return false;
      }

      const areaChanged = det.presetId !== state.presetId;
      state.presetId = det.presetId;
      presetSelect.value = det.presetId;
      state.presetPts = det.pitchPts;

      if (forceSnap || areaChanged || !state.videoNormPts || state.videoNormPts.length !== 4) {
        state.videoNormPts = det.videoNormPts.map((p) => ({ ...p }));
      } else {
        // Smooth blend when camera pans subtly inside the same pitch area (zero jitter)
        const alpha = 0.45;
        state.videoNormPts = state.videoNormPts.map((cur, i) => ({
          u: cur.u + (det.videoNormPts[i].u - cur.u) * alpha,
          v: cur.v + (det.videoNormPts[i].v - cur.v) * alpha,
        }));
      }

      elAutoArea.className = "badge badge-verified mono";
      elAutoArea.textContent = `✓ ${det.areaLabel}`;
      elAutoAngle.textContent = det.angleLabel;
      elAutoTurf.textContent = `Rumput ${det.grassPct}% · Conf ${det.confidence}%`;
      updateCliPreview();
      return true;
    } catch {
      return true;
    }
  };

  // Helper: load a server-cached or downloaded same-origin video straight into the tracker stage
  const loadServerMediaIntoPlayer = (meta) => {
    state.sourceMode = "url";
    state.isRunning = false;
    btnStartExtract.textContent = "▶ Ekstrak Realtime";
    btnLoadDemo.classList.remove("active");
    btnLoadFile.classList.remove("active");
    demoCanvas.style.display = "none";
    videoEl.style.display = "block";
    videoEl.src = meta.media_url;
    if (meta.local_path) {
      pyVideoPath.value = meta.local_path;
      updateCliPreview();
    }
    videoEl.onloadedmetadata = () => {
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        videoStage.style.aspectRatio = `${videoEl.videoWidth} / ${videoEl.videoHeight}`;
      }
      videoScrubber.disabled = false;
      videoScrubber.max = String(Math.max(1, videoEl.duration || meta.duration_sec || 60));
      videoScrubber.value = "0";
      videoClockEl.textContent = `00:00 / ${fmtClock(videoEl.duration || meta.duration_sec || 0)}`;
      resetTelemetryCounters();
      // Seek slightly past black intro frame if possible, then auto-detect pitch/angle/area immediately!
      videoEl.onloadeddata = () => {
        if (state.autoDetectField) runAutoFieldDetection(true);
        drawVideoOverlay();
        drawLive2DPitch(pitchCanvas, state);
        calibHint.textContent = `✓ Video siap (${meta.title}) & lapangan terdeteksi otomatis! Klik ▶ Ekstrak Realtime.`;
      };
    };
  };

  const renderCachedVideos = (videos) => {
    clearEl(cachedVideosRow);
    if (!videos || !videos.length) return;
    cachedVideosRow.appendChild(el("span", { class: "dim", style: { fontSize: "11px", alignSelf: "center" } }, ["Video tersimpan:"]));
    for (const v of videos.slice(0, 8)) {
      cachedVideosRow.appendChild(
        el("button", {
          type: "button",
          class: "btn btn-sm",
          title: `${v.title} (${v.size_mb ?? "?"} MB)`,
          onclick: () => loadServerMediaIntoPlayer(v),
        }, [`▶ ${(v.title || v.filename).slice(0, 34)}${(v.title || "").length > 34 ? "…" : ""}`])
      );
    }
  };
  renderCachedVideos(cachedList?.videos || []);

  const getSourceDims = () => {
    if (state.sourceMode !== "demo" && videoEl.videoWidth > 0) {
      return { w: videoEl.videoWidth, h: videoEl.videoHeight };
    }
    return { w: demoCanvas.width, h: demoCanvas.height };
  };

  const getHomographies = (targetW, targetH) => {
    const srcPts = state.videoNormPts.map((p) => ({ x: p.u * targetW, y: p.v * targetH }));
    const dstPts = state.presetPts.map((p) => ({ x: p.x, y: p.y }));
    const H = computeHomography(srcPts, dstPts);
    const Hinv = invert3x3(H);
    return { H, Hinv };
  };

  const drawVideoOverlay = () => {
    const rect = overlayCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(300, Math.round(rect.width));
    const ch = Math.max(170, Math.round(rect.height));
    if (overlayCanvas.width !== Math.round(cw * dpr) || overlayCanvas.height !== Math.round(ch * dpr)) {
      overlayCanvas.width = Math.round(cw * dpr);
      overlayCanvas.height = Math.round(ch * dpr);
    }
    const ctx = overlayCanvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const isPausedCut = Boolean(state.autoDetectField && state.lastAutoResult && !state.lastAutoResult.isPitchShot);
    if (isPausedCut) {
      ctx.save();
      ctx.fillStyle = "rgba(6, 9, 15, 0.35)";
      ctx.fillRect(0, 0, cw, ch);
      const pill = `⏸ ${state.lastAutoResult.areaLabel} — Ekstraksi Dijeda Otomatis`;
      ctx.font = "700 11.5px Inter, sans-serif";
      const pw = Math.min(cw - 24, ctx.measureText(pill).width + 22);
      const px = (cw - pw) * 0.5;
      const py = ch - 38;
      ctx.fillStyle = "rgba(15, 23, 42, 0.90)";
      ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.fillRect(px, py, pw, 26);
      ctx.strokeRect(px, py, pw, 26);
      ctx.fillStyle = "#FDE68A";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(pill, cw * 0.5, py + 13);
      ctx.restore();
      return;
    }

    const { Hinv } = getHomographies(cw, ch);
    if (state.showGrid && Hinv) {
      drawProjectedPitchOverlay(ctx, Hinv, cw, ch);
    }

    const srcDims = getSourceDims();
    const rx = cw / Math.max(1, srcDims.w);
    const ry = ch / Math.max(1, srcDims.h);
    for (const det of state.latestDetections) {
      const b = det.bbox;
      const col = det.side === "home" ? state.homeColor : state.awayColor;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.strokeRect(b.x * rx, b.y * ry, b.w * rx, b.h * ry);
      ctx.fillStyle = "#FACC15";
      ctx.beginPath();
      ctx.arc((b.x + b.w * 0.5) * rx, (b.y + b.h) * ry, 3, 0, Math.PI * 2);
      ctx.fill();
      if (det.track) {
        const spdTxt = det.track.speedKmh > 1 ? ` ${det.track.speedKmh.toFixed(0)}k` : "";
        const tag = `${det.side === "home" ? homeShort : awayShort} #${det.track.num}${spdTxt}`;
        ctx.font = "700 9px JetBrains Mono, monospace";
        const tw = ctx.measureText(tag).width + 6;
        ctx.fillStyle = col;
        ctx.fillRect(b.x * rx, Math.max(0, b.y * ry - 12), tw, 12);
        ctx.fillStyle = "#fff";
        ctx.fillText(tag, b.x * rx + 3, Math.max(9, b.y * ry - 3));
      }
    }
    if (state.latestBallBbox) {
      const bb = state.latestBallBbox;
      ctx.strokeStyle = "#FACC15";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc((bb.x + bb.w * 0.5) * rx, (bb.y + bb.h * 0.5) * ry, Math.max(7, bb.w * rx * 0.8), 0, Math.PI * 2);
      ctx.stroke();
    }

    if (state.lastAutoResult?.cornerFlagNorm && state.autoDetectField) {
      const cf = state.lastAutoResult.cornerFlagNorm;
      const cx = cf.u * cw;
      const cy = cf.v * ch;
      ctx.save();
      ctx.strokeStyle = "#10B981";
      ctx.fillStyle = "rgba(16, 185, 129, 0.28)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy - 11);
      ctx.lineTo(cx + 11, cy);
      ctx.lineTo(cx, cy + 11);
      ctx.lineTo(cx - 11, cy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.font = "700 9px JetBrains Mono, monospace";
      const lbl = cf.label || "Corner Lock";
      const lw = ctx.measureText(lbl).width + 8;
      ctx.fillStyle = "rgba(6, 9, 15, 0.85)";
      ctx.fillRect(cx - lw / 2, Math.max(2, cy - 26), lw, 13);
      ctx.fillStyle = "#34D399";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(lbl, cx, Math.max(8, cy - 19.5));
      ctx.restore();
    }

    state.videoNormPts.forEach((pt, idx) => {
      const px = pt.u * cw;
      const py = pt.v * ch;
      ctx.beginPath();
      ctx.arc(px, py, 9, 0, Math.PI * 2);
      ctx.fillStyle = state.pickMode === "calibrate" && state.pickNextIdx === idx ? "#FACC15" : "#38BDF8";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#06090f";
      ctx.stroke();
      ctx.fillStyle = "#06090f";
      ctx.font = "700 10px JetBrains Mono, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(idx + 1), px, py + 0.5);
    });
  };

  let lastTableSyncMs = 0;
  const renderSpeedTable = () => {
    const list = [...state.latestActivePlayers].sort(
      (a, b) => (b.speed_kmh || 0) - (a.speed_kmh || 0) || (b.distance_m || 0) - (a.distance_m || 0)
    );
    speedCountBadge.textContent = `${list.length} pemain aktif`;
    clearEl(speedTbody);
    if (!list.length) {
      speedTbody.appendChild(el("tr", {}, [el("td", { colspan: 9, class: "dim", style: { textAlign: "center", padding: "14px" } }, ["Tekan ▶ Ekstrak Realtime untuk melihat kecepatan lari & telemetri fisik tiap pemain."])]));
      return;
    }
    for (const p of list) {
      const spd = Number(p.speed_kmh || 0);
      const maxSpd = Number(p.max_speed_kmh || spd);
      const barCol = speedZoneColor(spd);
      speedTbody.appendChild(
        el("tr", { class: p.side === "home" ? "row-arsenal" : "" }, [
          el("td", { style: { fontWeight: "600" } }, [`#${p.num} ${p.name}`]),
          el("td", { class: "mono muted" }, [p.side === "home" ? homeShort : awayShort]),
          el("td", { class: "mono" }, [
            el("div", { style: { display: "flex", alignItems: "center", gap: "6px" } }, [
              el("span", { class: "poss-bar-inline", style: { width: "54px" } }, [
                el("i", { class: "poss-bar-fill", style: { width: `${Math.min(100, (spd / 35) * 100)}%`, background: barCol, display: "block" } }),
              ]),
              el("strong", { style: { color: spd >= 25.2 ? "var(--waste)" : "var(--text-primary)" } }, [`${spd.toFixed(1)} km/h`]),
            ]),
          ]),
          el("td", { class: "mono", style: { fontWeight: "700", color: maxSpd >= 25.2 ? "var(--warning)" : "var(--text-primary)" } }, [`${maxSpd.toFixed(1)} km/h`]),
          el("td", { class: "mono muted" }, [`${Number(p.distance_m || 0).toFixed(1)} m`]),
          el("td", { class: "mono muted" }, [`${Number(p.hsr_m || 0).toFixed(1)} m`]),
          el("td", { class: "mono" }, [p.sprints ? `${p.sprints} (${Number(p.sprint_m || 0).toFixed(0)}m)` : "0"]),
          el("td", { class: "mono muted" }, [`${Number(p.peak_accel_ms2 || 0).toFixed(1)} m/s²`]),
          el("td", { class: "mono dim" }, [`(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`]),
        ])
      );
    }
  };

  const applyExtractedResult = (res, recordNow = true) => {
    if (!res || !res.keyframe) return;
    state.latestKeyframe = res.keyframe;
    state.latestDetections = res.detections || [];
    state.latestBallBbox = res.ballBbox || null;
    state.latestActivePlayers = res.activePlayers?.length
      ? res.activePlayers
      : (res.keyframe.players || []).map((p) => ({
          ...p,
          speed_kmh: p.speed_kmh || 0,
          max_speed_kmh: p.speed_kmh || 0,
          distance_m: 0,
          hsr_m: 0,
          sprint_m: 0,
          sprints: 0,
          peak_accel_ms2: 0,
        }));

    state.ballTrail.push({ x: res.keyframe.ball_x, y: res.keyframe.ball_y });
    if (state.ballTrail.length > 34) state.ballTrail.shift();

    if (res.keyframe.possession === "home") state.homePossFrames++;
    else state.awayPossFrames++;

    const bt = res.ballTelemetry;
    state.ballSpeedKmh = bt ? bt.speedKmh : Number(res.keyframe.ball_speed_kmh || 0);
    if (state.ballSpeedKmh > state.peakBallSpeedKmh) state.peakBallSpeedKmh = state.ballSpeedKmh;
    if (bt) state.ballDistanceM = bt.distanceM;

    for (const p of state.latestActivePlayers) {
      const mSpd = Number(p.max_speed_kmh || p.speed_kmh || 0);
      if (mSpd > state.topSpeedKmh) {
        state.topSpeedKmh = mSpd;
        state.topSpeedPlayer = `#${p.num} ${p.name}`;
      }
    }

    const totalSprints = state.latestActivePlayers.reduce((s, p) => s + Number(p.sprints || 0), 0);
    const shape = res.teamShape || computeTeamShapeMetrics(state.latestActivePlayers);
    state.teamShape = shape;

    elBallSpeed.textContent = `${state.ballSpeedKmh.toFixed(1)} km/h`;
    elBallPeakSub.textContent = `Peak: ${state.peakBallSpeedKmh.toFixed(1)} km/h · ${state.ballDistanceM.toFixed(0)}m`;
    elTopSpeed.textContent = `${state.topSpeedKmh.toFixed(1)} km/h`;
    elTopSpeedSub.textContent = state.topSpeedPlayer;
    elSprintTotal.textContent = `${totalSprints} sprint`;
    elBallZone.textContent = describePitchZone(res.keyframe.ball_x, res.keyframe.ball_y, homeShort, awayShort);
    elShapeVal.textContent = `${homeShort}: ${shape.home.defLine}m · ${awayShort}: ${shape.away.defLine}m`;

    const totalP = Math.max(1, state.homePossFrames + state.awayPossFrames);
    const hp = Math.round((state.homePossFrames / totalP) * 100);

    if (recordNow && state.recordKeyframes) {
      const last = state.recordedKeyframes[state.recordedKeyframes.length - 1];
      if (!last || res.keyframe.t > last.t + 0.02) {
        state.recordedKeyframes.push(res.keyframe);
      }
    }
    elKfPoss.textContent = `${state.recordedKeyframes.length} fr · ${hp}–${100 - hp}%`;

    drawVideoOverlay();
    drawLive2DPitch(pitchCanvas, state);
    const nowMs = performance.now();
    if (nowMs - lastTableSyncMs > 220) {
      lastTableSyncMs = nowMs;
      renderSpeedTable();
    }
  };

  const runSingleExtraction = (timestampSec) => {
    const dims = getSourceDims();
    if (state.sourceMode === "demo") {
      // Render demo using right_box reference view first, then let auto-detector discover field/angle/area!
      const refSrc = CALIBRATION_PRESETS.right_box.defaultVideoNorm.map((p) => ({ x: p.u * dims.w, y: p.v * dims.h }));
      const refDst = CALIBRATION_PRESETS.right_box.pitchPts.map((p) => ({ x: p.x, y: p.y }));
      const refHinv = invert3x3(computeHomography(refSrc, refDst));
      if (refHinv) renderDemoBroadcastFrame(demoCanvas, timestampSec, refHinv);
    }

    const nowMs = performance.now();
    if (state.autoDetectField && (nowMs - state.lastAutoDetectMs >= 350 || !state.lastAutoResult)) {
      state.lastAutoDetectMs = nowMs;
      const isPitch = runAutoFieldDetection(!state.lastAutoResult);
      if (!isPitch) {
        drawVideoOverlay();
        return; // Cleanly skip close-up / reverse-replay / non-pitch cut frames!
      }
    }

    const { H } = getHomographies(dims.w, dims.h);
    if (!H) return;
    if (state.sourceMode === "demo") {
      const res = extractor.processFrame(demoCanvas, H, timestampSec);
      applyExtractedResult(res, true);
    } else if (videoEl.readyState >= 2) {
      try {
        const res = extractor.processFrame(videoEl, H, timestampSec);
        applyExtractedResult(res, true);
      } catch {
        calibHint.textContent = "⚠ Frame video tidak bisa dibaca browser. Gunakan '⬇ Unduh & Muat Video' atau '📂 File MP4 Lokal' agar bebas CORS.";
        state.isRunning = false;
        btnStartExtract.textContent = "▶ Ekstrak Realtime";
      }
    }
  };

  // Interactive calibration & eyedropper mouse handlers
  const getNormCoords = (evt) => {
    const rect = overlayCanvas.getBoundingClientRect();
    return {
      u: Math.max(0, Math.min(1, (evt.clientX - rect.left) / Math.max(1, rect.width))),
      v: Math.max(0, Math.min(1, (evt.clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  const sampleVideoColorAt = (u, v) => {
    const src = state.sourceMode !== "demo" ? videoEl : demoCanvas;
    const dims = getSourceDims();
    const tmp = document.createElement("canvas");
    tmp.width = 160;
    tmp.height = 90;
    const tctx = tmp.getContext("2d", { willReadFrequently: true });
    if (!tctx || !dims.w) return null;
    try {
      tctx.drawImage(src, 0, 0, tmp.width, tmp.height);
      const px = Math.min(tmp.width - 1, Math.max(0, Math.round(u * tmp.width)));
      const py = Math.min(tmp.height - 1, Math.max(0, Math.round(v * tmp.height)));
      const d = tctx.getImageData(px, py, 1, 1).data;
      return `#${[d[0], d[1], d[2]].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
    } catch {
      return null;
    }
  };

  overlayCanvas.addEventListener("pointerdown", (evt) => {
    const { u, v } = getNormCoords(evt);
    if (state.pickMode === "pick_home" || state.pickMode === "pick_away") {
      const sampled = sampleVideoColorAt(u, v);
      if (sampled) {
        if (state.pickMode === "pick_home") {
          state.homeColor = sampled;
          homeColorInput.value = sampled;
        } else {
          state.awayColor = sampled;
          awayColorInput.value = sampled;
        }
        extractor.setKitColors(state.homeColor, state.awayColor);
        updateCliPreview();
      }
      state.pickMode = "none";
      btnPickHome.classList.remove("active");
      btnPickAway.classList.remove("active");
      overlayCanvas.style.cursor = "grab";
      return;
    }

    if (state.pickMode === "calibrate") {
      state.videoNormPts[state.pickNextIdx] = { u, v };
      state.pickNextIdx++;
      if (state.pickNextIdx >= 4) {
        state.pickMode = "none";
        state.pickNextIdx = 0;
        btnCalibrate.classList.remove("active");
        overlayCanvas.style.cursor = "grab";
        calibHint.textContent = "✓ Kalibrasi 4 titik terkunci! Geser titik 1–4 kapan saja jika perlu penyesuaian.";
      } else {
        calibHint.textContent = `Klik titik ke-${state.pickNextIdx + 1}: ${state.presetPts[state.pickNextIdx].label}`;
      }
      drawVideoOverlay();
      return;
    }

    const rect = overlayCanvas.getBoundingClientRect();
    let hit = -1;
    state.videoNormPts.forEach((pt, idx) => {
      const distPx = Math.hypot((pt.u - u) * rect.width, (pt.v - v) * rect.height);
      if (distPx <= 16) hit = idx;
    });
    if (hit >= 0) {
      setAutoMode(false);
      state.dragIdx = hit;
      overlayCanvas.setPointerCapture(evt.pointerId);
      overlayCanvas.style.cursor = "grabbing";
    }
  });

  overlayCanvas.addEventListener("pointermove", (evt) => {
    if (state.dragIdx < 0) return;
    const { u, v } = getNormCoords(evt);
    state.videoNormPts[state.dragIdx] = { u, v };
    drawVideoOverlay();
  });

  overlayCanvas.addEventListener("pointerup", () => {
    state.dragIdx = -1;
    if (state.pickMode === "none") overlayCanvas.style.cursor = "grab";
  });

  const resetTelemetryCounters = () => {
    extractor.reset();
    state.recordedKeyframes = [];
    state.ballTrail = [];
    state.homePossFrames = 0;
    state.awayPossFrames = 0;
    state.topSpeedKmh = 0;
    state.topSpeedPlayer = "—";
    state.ballSpeedKmh = 0;
    state.peakBallSpeedKmh = 0;
    state.ballDistanceM = 0;
    state.latestActivePlayers = [];
    elBallSpeed.textContent = "0.0 km/h";
    elBallPeakSub.textContent = "Peak: 0.0 km/h";
    elTopSpeed.textContent = "0.0 km/h";
    elTopSpeedSub.textContent = "—";
    elSprintTotal.textContent = "0 sprint";
    elKfPoss.textContent = "0 fr · 50–50%";
    renderSpeedTable();
  };

  // Source 1: Local MP4 file
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);
    state.sourceMode = "file";
    state.isRunning = false;
    btnStartExtract.textContent = "▶ Ekstrak Realtime";
    btnLoadDemo.classList.remove("active");
    btnLoadFile.classList.add("active");
    demoCanvas.style.display = "none";
    videoEl.style.display = "block";
    videoEl.src = state.objectUrl;
    videoEl.onloadedmetadata = () => {
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        videoStage.style.aspectRatio = `${videoEl.videoWidth} / ${videoEl.videoHeight}`;
      }
      videoScrubber.disabled = false;
      videoScrubber.max = String(Math.max(1, videoEl.duration));
      videoScrubber.value = "0";
      videoClockEl.textContent = `00:00 / ${fmtClock(videoEl.duration)}`;
      resetTelemetryCounters();
      videoEl.onloadeddata = () => {
        if (state.autoDetectField) runAutoFieldDetection(true);
        drawVideoOverlay();
        drawLive2DPitch(pitchCanvas, state);
        calibHint.textContent = `✓ Video lokal termuat (${file.name}) & lapangan terdeteksi otomatis! Klik ▶ Ekstrak Realtime.`;
      };
    };
  });

  // Source 2: Direct Download from YouTube / Vimeo / Video URL via FastAPI (`yt-dlp` / HTTP)
  btnDownloadUrl.addEventListener("click", async () => {
    const raw = urlInput.value.trim();
    if (!raw) {
      urlStatusEl.textContent = "⚠ Tempel link YouTube atau URL video terlebih dahulu.";
      return;
    }
    const sVal = clipStartInput.value.trim();
    const eVal = clipEndInput.value.trim();
    btnDownloadUrl.disabled = true;
    btnDownloadUrl.textContent = "⏳ Mengunduh…";
    urlStatusEl.textContent = "Mengunduh video ke cache lokal server (720p MP4)… mohon tunggu beberapa detik.";
    try {
      const resp = await fetch("/api/v1/video-tracker/fetch-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: raw,
          start_sec: sVal !== "" ? Number(sVal) : null,
          end_sec: eVal !== "" ? Number(eVal) : null,
          max_height: 720,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.detail || `HTTP ${resp.status} — pastikan 'python run.py' sudah di-restart & yt-dlp terpasang.`);
      }
      urlStatusEl.textContent = `✓ ${data.cached ? "Dimuat dari cache" : "Berhasil diunduh"}: ${data.title} (${data.size_mb ?? "?"} MB · ${data.downloader}). Langsung siap diekstrak!`;
      loadServerMediaIntoPlayer(data);
      // Refresh cached video chips
      fetch("/api/v1/video-tracker/cache")
        .then((r) => (r.ok ? r.json() : null))
        .then((c) => { if (c?.videos) renderCachedVideos(c.videos); })
        .catch(() => {});
    } catch (err) {
      urlStatusEl.textContent = `✕ ${err?.message || err}`;
    } finally {
      btnDownloadUrl.disabled = false;
      btnDownloadUrl.textContent = "⬇ Unduh & Muat Video";
    }
  });

  // Source 3: Demo Camera
  btnLoadDemo.addEventListener("click", () => {
    state.sourceMode = "demo";
    state.isRunning = false;
    state.demoTimeSec = 0;
    videoStage.style.aspectRatio = "16 / 9";
    videoEl.pause();
    videoEl.style.display = "none";
    demoCanvas.style.display = "block";
    btnLoadDemo.classList.add("active");
    btnLoadFile.classList.remove("active");
    btnStartExtract.textContent = "▶ Ekstrak Realtime";
    state.presetId = "right_box";
    presetSelect.value = "right_box";
    state.presetPts = CALIBRATION_PRESETS.right_box.pitchPts;
    state.videoNormPts = CALIBRATION_PRESETS.right_box.defaultVideoNorm.map((p) => ({ ...p }));
    videoScrubber.disabled = false;
    videoScrubber.max = "14";
    videoScrubber.value = "0";
    videoClockEl.textContent = "00:00 / 00:14";
    resetTelemetryCounters();
    runSingleExtraction(0);
  });

  btnAutoField.addEventListener("click", () => {
    setAutoMode(!state.autoDetectField);
    if (state.autoDetectField) {
      runAutoFieldDetection(true);
      drawVideoOverlay();
      drawLive2DPitch(pitchCanvas, state);
    }
  });

  btnDetectNow.addEventListener("click", () => {
    runAutoFieldDetection(true);
    drawVideoOverlay();
    drawLive2DPitch(pitchCanvas, state);
  });

  presetSelect.addEventListener("change", () => {
    setAutoMode(false);
    const cfg = CALIBRATION_PRESETS[presetSelect.value] || CALIBRATION_PRESETS.right_box;
    state.presetId = cfg.id;
    state.presetPts = cfg.pitchPts;
    state.videoNormPts = cfg.defaultVideoNorm.map((p) => ({ ...p }));
    calibHint.textContent = cfg.note;
    updateCliPreview();
    drawVideoOverlay();
    drawLive2DPitch(pitchCanvas, state);
  });

  btnCalibrate.addEventListener("click", () => {
    setAutoMode(false);
    state.pickMode = state.pickMode === "calibrate" ? "none" : "calibrate";
    state.pickNextIdx = 0;
    btnCalibrate.classList.toggle("active", state.pickMode === "calibrate");
    overlayCanvas.style.cursor = state.pickMode === "calibrate" ? "crosshair" : "grab";
    calibHint.textContent = state.pickMode === "calibrate"
      ? `Klik titik ke-1 di video: ${state.presetPts[0].label}`
      : CALIBRATION_PRESETS[state.presetId].note;
    drawVideoOverlay();
  });

  btnResetPts.addEventListener("click", () => {
    state.videoNormPts = CALIBRATION_PRESETS[state.presetId].defaultVideoNorm.map((p) => ({ ...p }));
    drawVideoOverlay();
  });

  btnGridToggle.addEventListener("click", () => {
    state.showGrid = !state.showGrid;
    btnGridToggle.classList.toggle("active", state.showGrid);
    drawVideoOverlay();
  });

  btnVecToggle.addEventListener("click", () => {
    state.showVectors = !state.showVectors;
    btnVecToggle.classList.toggle("active", state.showVectors);
    drawLive2DPitch(pitchCanvas, state);
  });

  homeColorInput.addEventListener("input", () => {
    state.homeColor = homeColorInput.value;
    extractor.setKitColors(state.homeColor, state.awayColor);
    updateCliPreview();
  });
  awayColorInput.addEventListener("input", () => {
    state.awayColor = awayColorInput.value;
    extractor.setKitColors(state.homeColor, state.awayColor);
    updateCliPreview();
  });
  btnPickHome.addEventListener("click", () => {
    state.pickMode = state.pickMode === "pick_home" ? "none" : "pick_home";
    btnPickHome.classList.toggle("active", state.pickMode === "pick_home");
    btnPickAway.classList.remove("active");
    overlayCanvas.style.cursor = state.pickMode === "pick_home" ? "crosshair" : "grab";
    calibHint.textContent = state.pickMode === "pick_home" ? `Klik langsung di baju pemain ${homeTeam} pada video.` : CALIBRATION_PRESETS[state.presetId].note;
  });
  btnPickAway.addEventListener("click", () => {
    state.pickMode = state.pickMode === "pick_away" ? "none" : "pick_away";
    btnPickAway.classList.toggle("active", state.pickMode === "pick_away");
    btnPickHome.classList.remove("active");
    overlayCanvas.style.cursor = state.pickMode === "pick_away" ? "crosshair" : "grab";
    calibHint.textContent = state.pickMode === "pick_away" ? `Klik langsung di baju pemain ${awayTeam} pada video.` : CALIBRATION_PRESETS[state.presetId].note;
  });

  btnRecordToggle.addEventListener("click", () => {
    state.recordKeyframes = !state.recordKeyframes;
    btnRecordToggle.classList.toggle("active", state.recordKeyframes);
  });

  fpsSelect.addEventListener("change", () => {
    state.targetFps = Number(fpsSelect.value) || 8;
  });

  btnClearBuffer.addEventListener("click", () => {
    resetTelemetryCounters();
    attachStatusEl.textContent = "Buffer keyframes & telemetri dibersihkan.";
    drawLive2DPitch(pitchCanvas, state);
  });

  btnStartExtract.addEventListener("click", () => {
    state.isRunning = !state.isRunning;
    btnStartExtract.textContent = state.isRunning ? "❚❚ Pause Ekstraksi" : "▶ Ekstrak Realtime";
    if (state.sourceMode === "file" || state.sourceMode === "url") {
      if (state.isRunning) videoEl.play().catch(() => {});
      else videoEl.pause();
    }
  });

  btnStepFrame.addEventListener("click", () => {
    state.isRunning = false;
    btnStartExtract.textContent = "▶ Ekstrak Realtime";
    if (state.sourceMode === "demo") {
      state.demoTimeSec = (state.demoTimeSec + 0.25) % 14;
      videoScrubber.value = String(state.demoTimeSec.toFixed(1));
      videoClockEl.textContent = `${fmtClock(state.demoTimeSec)} / 00:14`;
      runSingleExtraction(state.demoTimeSec);
    } else if (videoEl.readyState >= 2) {
      videoEl.pause();
      videoEl.currentTime = Math.min(videoEl.duration || 0, videoEl.currentTime + 0.2);
      setTimeout(() => runSingleExtraction(videoEl.currentTime), 80);
    }
  });

  videoScrubber.addEventListener("input", () => {
    const val = Number(videoScrubber.value);
    state.lastAutoDetectMs = 0; // force immediate auto field/angle re-detection on scrub
    if (state.sourceMode === "demo") {
      state.demoTimeSec = val;
      videoClockEl.textContent = `${fmtClock(val)} / 00:14`;
      runSingleExtraction(val);
    } else if ((state.sourceMode === "file" || state.sourceMode === "url") && videoEl.readyState >= 1) {
      videoEl.currentTime = val;
      videoClockEl.textContent = `${fmtClock(val)} / ${fmtClock(videoEl.duration || 0)}`;
      setTimeout(() => runSingleExtraction(videoEl.currentTime), 80);
    }
  });

  // Rock-Solid Attach to Match Replay 2D (Server SQLite + Seamless Browser Cache Fallback!)
  btnAttachActual.addEventListener("click", async () => {
    if (state.recordedKeyframes.length < 2) {
      attachStatusEl.textContent = "⚠ Jalankan '▶ Ekstrak Realtime' minimal 1–2 detik agar minimal 2 keyframes terekam.";
      return;
    }
    const sourceLabel =
      state.sourceMode === "demo" ? "Demo Kamera Broadcast (Gol Hincapié 32')"
      : state.sourceMode === "url" ? "Downloaded YouTube/URL Video CV"
      : "Local Video File Realtime CV (BYOV)";

    // Always save locally immediately so Match Replay 2D plays ACTUAL data right away with zero friction!
    saveLocalTrackingOverride(state.matchId, state.season, state.recordedKeyframes, sourceLabel);
    attachStatusEl.textContent = `Menyimpan ${state.recordedKeyframes.length} keyframes AKTUAL ke ${state.matchId}…`;

    let persistedOnServer = false;
    try {
      const resp = await fetch("/api/v1/video-tracker/attach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          match_id: state.matchId,
          season: state.season,
          source_label: sourceLabel,
          match_meta: matchDetail ? {
            competition_id: matchDetail.competition_id,
            competition_name: matchDetail.competition_name,
            stage: matchDetail.stage,
            date: matchDetail.date,
            venue: matchDetail.venue,
            home_team: matchDetail.home_team,
            away_team: matchDetail.away_team,
            home_short: matchDetail.home_short,
            away_short: matchDetail.away_short,
            home_color: state.homeColor,
            away_color: state.awayColor,
            home_score: matchDetail.home_score,
            away_score: matchDetail.away_score,
          } : null,
          keyframes: state.recordedKeyframes,
        }),
      });
      if (resp.ok) {
        persistedOnServer = true;
        clearApiCache();
      }
    } catch {
      persistedOnServer = false;
    }

    clearEl(attachStatusEl);
    attachStatusEl.append(
      el("span", { class: "text-elite", style: { fontWeight: "600", marginRight: "10px" } }, [
        persistedOnServer
          ? `✓ ${state.recordedKeyframes.length} keyframes AKTUAL tersimpan permanen ke server (SQLite) & siap diputar!`
          : `✓ ${state.recordedKeyframes.length} keyframes AKTUAL aktif di Match Replay 2D (cache browser)! (Restart 'python run.py' jika ingin simpan permanen ke SQLite.)`,
      ]),
      el("button", {
        type: "button",
        class: "btn btn-sm btn-primary",
        onclick: () => navigate("replay", { match: state.matchId }),
      }, ["▶ Putar Sekarang di Match Replay 2D →"])
    );
  });

  btnDownloadJson.addEventListener("click", () => {
    if (!state.recordedKeyframes.length) {
      attachStatusEl.textContent = "⚠ Belum ada keyframes terekam untuk diunduh.";
      return;
    }
    const blob = new Blob([JSON.stringify({
      match_id: state.matchId,
      season: state.season,
      tracking_tier: "ACTUAL",
      peak_ball_speed_kmh: state.peakBallSpeedKmh,
      top_player_speed_kmh: state.topSpeedKmh,
      keyframes: state.recordedKeyframes,
    }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${state.matchId}_actual_keyframes.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });

  // Mode Pro WebSocket Streaming
  btnRunPyWs.addEventListener("click", () => {
    const vp = pyVideoPath.value.trim();
    if (!vp) {
      pyStatusEl.textContent = "⚠ Masukkan path file video lokal Anda di PC terlebih dahulu.";
      return;
    }
    if (state.activeWs) { try { state.activeWs.close(); } catch {} }
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${window.location.host}/ws/video-tracker`);
    state.activeWs = ws;
    resetTelemetryCounters();
    btnRunPyWs.style.display = "none";
    btnStopPyWs.style.display = "inline-flex";
    pyStatusEl.textContent = "Menghubungkan ke Python CV Engine (WebSocket)…";

    ws.onopen = () => {
      ws.send(JSON.stringify({
        video_path: vp,
        match_id: state.matchId,
        season: state.season,
        preset: state.autoDetectField ? "auto" : state.presetId,
        src_points: state.autoDetectField ? null : state.videoNormPts.map((p) => [p.u, p.v]),
        dst_points: state.autoDetectField ? null : state.presetPts.map((p) => [p.x, p.y]),
        home_color: state.homeColor,
        away_color: state.awayColor,
        start_sec: Number(pyStartSec.value) || 0,
        end_sec: pyEndSec.value ? Number(pyEndSec.value) : null,
        target_fps: state.targetFps,
        stabilize: pyStabilize.checked,
        attach: pyAutoAttach.checked,
      }));
    };

    ws.onmessage = (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.type === "frame") {
        if (msg.area_label) {
          elAutoArea.className = "badge badge-verified mono";
          elAutoArea.textContent = `✓ ${msg.area_label}`;
          elAutoAngle.textContent = `Pan ${msg.pan_deg > 0 ? "+" : ""}${msg.pan_deg}° · Tilt ${msg.tilt_deg}°`;
          elAutoTurf.textContent = `Rumput ${msg.grass_pct}%`;
        }
        pyStatusEl.textContent = `[${msg.engine}] ${msg.area_label || ""} · ${msg.progress_pct}% · Frame #${msg.frame_index} · Bola ${msg.keyframe.ball_speed_kmh || 0} km/h`;
        applyExtractedResult({ keyframe: msg.keyframe, detections: [], ballBbox: null }, true);
      } else if (msg.type === "done") {
        if (msg.attached) clearApiCache();
        pyStatusEl.textContent = `✓ Selesai (${msg.engine}): ${msg.frames_extracted} keyframes diekstrak${msg.attached ? " & otomatis dipasang ke Match Replay 2D!" : "."}`;
        btnRunPyWs.style.display = "inline-flex";
        btnStopPyWs.style.display = "none";
      } else if (msg.type === "error") {
        pyStatusEl.textContent = `✕ Error: ${msg.detail}`;
        btnRunPyWs.style.display = "inline-flex";
        btnStopPyWs.style.display = "none";
      }
    };

    ws.onerror = () => {
      pyStatusEl.textContent = "✕ Gagal konek WebSocket (pastikan `python run.py` sudah di-restart).";
      btnRunPyWs.style.display = "inline-flex";
      btnStopPyWs.style.display = "none";
    };
  });

  btnStopPyWs.addEventListener("click", () => {
    if (state.activeWs) { try { state.activeWs.close(); } catch {} state.activeWs = null; }
    btnRunPyWs.style.display = "inline-flex";
    btnStopPyWs.style.display = "none";
    pyStatusEl.textContent = "Stream AI server dihentikan.";
  });

  // Realtime Extraction Loop
  let rafId = 0;
  let lastExtractMs = 0;

  const loop = (now) => {
    if (state.isRunning) {
      const minInterval = 1000 / Math.max(2, state.targetFps);
      if (now - lastExtractMs >= minInterval) {
        lastExtractMs = now;
        if (state.sourceMode === "demo") {
          state.demoTimeSec += minInterval / 1000;
          if (state.demoTimeSec >= 14) state.demoTimeSec = 0;
          videoScrubber.value = String(state.demoTimeSec.toFixed(1));
          videoClockEl.textContent = `${fmtClock(state.demoTimeSec)} / 00:14`;
          runSingleExtraction(state.demoTimeSec);
        } else if (!videoEl.paused && !videoEl.ended && videoEl.readyState >= 2) {
          videoScrubber.value = String(videoEl.currentTime.toFixed(1));
          videoClockEl.textContent = `${fmtClock(videoEl.currentTime)} / ${fmtClock(videoEl.duration || 0)}`;
          runSingleExtraction(videoEl.currentTime);
        } else if (videoEl.ended) {
          state.isRunning = false;
          btnStartExtract.textContent = "▶ Ekstrak Realtime";
        }
      }
    }
    rafId = requestAnimationFrame(loop);
  };

  requestAnimationFrame(() => {
    runSingleExtraction(0);
    renderSpeedTable();
    rafId = requestAnimationFrame(loop);
  });

  const onResize = () => {
    drawVideoOverlay();
    drawLive2DPitch(pitchCanvas, state);
  };
  window.addEventListener("resize", onResize);

  return () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener("resize", onResize);
    if (state.activeWs) { try { state.activeWs.close(); } catch {} }
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    videoEl.pause();
  };
}
