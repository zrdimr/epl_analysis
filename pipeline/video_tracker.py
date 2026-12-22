"""Real-Time Broadcast Video -> 2D Pitch Extraction Pipeline (BYOV — Bring Your Own Video).

Extracts real 2D player & ball coordinates (105m x 68m) from local match video files
(e.g., Arsenal 3-2 Manchester United, 20 Dec 2026) using:
  - Engine A (AI, Recommended): YOLOv8 (`ultralytics`) + ByteTrack + OpenCV Homography
  - Engine B (Fallback): OpenCV (`opencv-python`) adaptive turf-exclusion + jersey color classifier

Supports:
  1. Real-time streaming generator (used by FastAPI WebSocket `/ws/video-tracker`)
  2. CLI batch extraction with `--attach` to write Tier-A `ACTUAL` keyframes straight into
     `epl26-md16-ars-mun` (or any match) and rebuild SQLite.

Example (Arsenal 3-2 Man Utd 20 Dec 2026 clip):
    python -m pipeline.video_tracker \
      --video "D:\\Matches\\arsenal_vs_mu_20dec2026.mp4" \
      --match-id epl26-md16-ars-mun --season 2026-27 \
      --preset right_box --start-sec 0 --end-sec 20 --fps 5 --attach
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import ipaddress
import json
import math
import re
import shutil
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from app.config import DATA_DIR, DEFAULT_SEASON, JSON_DATA_DIR

PITCH_L = 105.0
PITCH_W = 68.0
ALLOWED_VIDEO_EXTS = frozenset({".mp4", ".mkv", ".mov", ".webm", ".avi", ".m4v"})
VIDEO_CACHE_DIR = DATA_DIR / "video_cache"
SAFE_MEDIA_NAME_RE = re.compile(r"^[a-f0-9]{12,40}\.(mp4|webm|mkv|mov)$")
MAX_DIRECT_DOWNLOAD_BYTES = 1536 * 1024 * 1024  # 1.5 GB safety cap (supports full 90' matches)

CALIBRATION_PRESETS: dict[str, dict[str, Any]] = {
    "right_box": {
        "label": "Kotak Penalti Kanan (Corner 105,0 · Gol Hincapié 32' / Tzolis 7' / Fernandes 53')",
        "dst_points": [[88.5, 13.84], [105.0, 0.0], [105.0, 34.0], [88.5, 54.16]],
        "default_src_norm": [[0.42, 0.39], [0.65, 0.27], [0.93, 0.45], [0.76, 0.78]],
    },
    "left_box": {
        "label": "Kotak Penalti Kiri (Corner 0,0 · Gol Havertz 49' / Penalti 45+4')",
        "dst_points": [[0.0, 0.0], [16.5, 13.84], [16.5, 54.16], [0.0, 34.0]],
        "default_src_norm": [[0.43, 0.26], [0.62, 0.37], [0.25, 0.72], [0.20, 0.39]],
    },
    "midfield_wide": {
        "label": "Kamera Tengah Broadcast",
        "dst_points": [[30.0, 6.0], [75.0, 6.0], [75.0, 62.0], [30.0, 62.0]],
        "default_src_norm": [[0.18, 0.26], [0.82, 0.26], [0.94, 0.86], [0.06, 0.86]],
    },
    "full_pitch": {
        "label": "Tactical Wide / 4 Sudut Lapangan",
        "dst_points": [[0.0, 0.0], [105.0, 0.0], [105.0, 68.0], [0.0, 68.0]],
        "default_src_norm": [[0.14, 0.22], [0.86, 0.22], [0.96, 0.88], [0.04, 0.88]],
    },
}


def get_cv_capabilities() -> dict[str, Any]:
    """Check which Python CV & video download libraries are installed locally."""
    has_cv2 = importlib.util.find_spec("cv2") is not None
    has_np = importlib.util.find_spec("numpy") is not None
    has_yolo = importlib.util.find_spec("ultralytics") is not None
    has_ytdlp = importlib.util.find_spec("yt_dlp") is not None
    has_ffmpeg = shutil.which("ffmpeg") is not None
    engine = (
        "yolov8-bytetrack"
        if (has_cv2 and has_np and has_yolo)
        else "opencv-fallback"
        if (has_cv2 and has_np)
        else "browser-only"
    )
    return {
        "opencv": has_cv2,
        "numpy": has_np,
        "ultralytics": has_yolo,
        "yt_dlp": has_ytdlp,
        "ffmpeg": has_ffmpeg,
        "recommended_engine": engine,
        "server_video_ready": has_cv2 and has_np,
        "case_study_default": {
            "match_id": "epl26-md16-ars-mun",
            "season": "2026-27",
            "label": "Arsenal 3–2 Manchester United (20 Des 2026)",
            "home_color": "#EF0107",
            "away_color": "#2563EB",
            "preset": "right_box",
        },
        "presets": ["auto", *list(CALIBRATION_PRESETS.keys())],
        "install_hint": "pip install yt-dlp opencv-python-headless numpy ultralytics",
    }


def _validate_public_http_url(raw_url: str) -> str:
    """Validate URL scheme and block loopback/private/link-local SSRF targets."""
    url = raw_url.strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError("URL harus memakai protokol http:// atau https:// yang valid.")
    host = parsed.hostname.lower().strip("[]")
    if host in ("localhost", "localhost.localdomain") or host.endswith(".local"):
        raise ValueError("URL ke alamat lokal/private tidak diizinkan.")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError("URL ke IP private/loopback tidak diizinkan.")
    except ValueError as exc:
        if "tidak diizinkan" in str(exc):
            raise
    return url


def list_cached_videos() -> list[dict[str, Any]]:
    """Return metadata for videos previously downloaded into data/video_cache."""
    if not VIDEO_CACHE_DIR.exists():
        return []
    items: list[dict[str, Any]] = []
    for meta_file in sorted(VIDEO_CACHE_DIR.glob("*.meta.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            fname = str(meta.get("filename", ""))
            if SAFE_MEDIA_NAME_RE.match(fname) and (VIDEO_CACHE_DIR / fname).exists():
                items.append(meta)
        except Exception:
            continue
    return items[:20]


def download_video_from_url(
    url: str,
    start_sec: float | None = None,
    end_sec: float | None = None,
    max_height: int = 720,
) -> dict[str, Any]:
    """Download a user-submitted public YouTube/Vimeo or direct MP4 URL into local video_cache.

    Respects DRM boundaries (never uses auth/cookie bypass; rejects DRM-protected streams).
    """
    clean_url = _validate_public_http_url(url)
    if start_sec is not None and end_sec is not None and end_sec <= start_sec:
        raise ValueError("Waktu akhir (end_sec) harus lebih besar dari waktu mulai (start_sec).")

    VIDEO_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    clip_sig = f"{clean_url}|{start_sec if start_sec is not None else ''}|{end_sec if end_sec is not None else ''}|{max_height}"
    file_hash = hashlib.sha1(clip_sig.encode("utf-8")).hexdigest()[:16]
    meta_path = VIDEO_CACHE_DIR / f"{file_hash}.meta.json"

    # Reuse cached download if present
    if meta_path.exists():
        try:
            cached_meta = json.loads(meta_path.read_text(encoding="utf-8"))
            fname = str(cached_meta.get("filename", ""))
            if SAFE_MEDIA_NAME_RE.match(fname) and (VIDEO_CACHE_DIR / fname).exists():
                return {**cached_meta, "cached": True}
        except Exception:
            pass

    parsed_path = urlparse(clean_url).path.lower()
    is_direct_video = any(parsed_path.endswith(ext) for ext in (".mp4", ".webm", ".mov", ".m4v"))

    if is_direct_video and start_sec is None and end_sec is None:
        ext = Path(parsed_path).suffix.lstrip(".")
        if ext == "m4v":
            ext = "mp4"
        filename = f"{file_hash}.{ext}"
        target_path = VIDEO_CACHE_DIR / filename
        req = Request(clean_url, headers={"User-Agent": "PitchIQ-VideoTracker/1.1"})
        total = 0
        with urlopen(req, timeout=45) as resp, target_path.open("wb") as out_fh:
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_DIRECT_DOWNLOAD_BYTES:
                    out_fh.close()
                    target_path.unlink(missing_ok=True)
                    raise ValueError("Ukuran file melebihi batas aman 450 MB.")
                out_fh.write(chunk)
        meta = {
            "file_id": file_hash,
            "filename": filename,
            "media_url": f"/api/v1/video-tracker/media/{filename}",
            "local_path": str(target_path),
            "source_url": clean_url,
            "title": Path(parsed_path).name or filename,
            "duration_sec": None,
            "size_mb": round(target_path.stat().st_size / (1024 * 1024), 2),
            "downloader": "direct-http",
            "cached": False,
        }
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        return meta

    # Use yt-dlp for YouTube / Vimeo / public sports video pages (non-DRM only)
    try:
        import yt_dlp  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "Paket 'yt-dlp' belum terpasang di Python server. Install sekali saja dengan: pip install yt-dlp"
        ) from exc

    has_ffmpeg = shutil.which("ffmpeg") is not None
    # Broad resilient format chains: our 2D CV player is muted, so video-only MP4/WebM works great too!
    if has_ffmpeg:
        primary_fmt = (
            f"bestvideo[ext=mp4][height<={max_height}]+bestaudio[ext=m4a]/"
            f"best[ext=mp4][height<={max_height}]/"
            f"bestvideo[ext=mp4][height<={max_height}]/"
            f"bestvideo[height<={max_height}]+bestaudio/"
            f"bestvideo[height<={max_height}]/"
            "best/bestvideo"
        )
    else:
        primary_fmt = (
            f"best[ext=mp4][height<={max_height}]/"
            f"best[height<={max_height}]/"
            f"bestvideo[ext=mp4][height<={max_height}]/"
            f"bestvideo[height<={max_height}]/"
            "best[ext=mp4]/best/bestvideo"
        )

    out_tmpl = str(VIDEO_CACHE_DIR / f"{file_hash}.%(ext)s")
    base_opts: dict[str, Any] = {
        "outtmpl": out_tmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "no_color": True,
        "cachedir": False,
        "overwrites": True,
        "retries": 3,
        "fragment_retries": 3,
        "max_filesize": MAX_DIRECT_DOWNLOAD_BYTES,
    }
    if has_ffmpeg:
        base_opts["merge_output_format"] = "mp4"

    if (start_sec is not None or end_sec is not None) and has_ffmpeg:
        try:
            from yt_dlp.utils import download_range_func  # type: ignore[import-not-found]

            s0 = float(start_sec or 0.0)
            s1 = float(end_sec) if end_sec is not None else s0 + 45.0
            base_opts["download_ranges"] = download_range_func(None, [(s0, s1)])
            base_opts["force_keyframes_at_cuts"] = True
        except Exception:
            pass

    # Try standard public formats first; verify file actually landed on disk before stopping!
    attempt_configs: list[dict[str, Any]] = [
        {**base_opts, "format": primary_fmt, "check_formats": "selected"},
        {
            **base_opts,
            "format": f"b[ext=mp4][height<={max_height}]/bv*[ext=mp4][height<={max_height}]/b[height<={max_height}]/bv*[height<={max_height}]/b/bv*",
            "check_formats": "selected",
            "extractor_args": {"youtube": {"player_client": ["web_safari", "tv", "web_embedded", "web"]}},
        },
        {
            **base_opts,
            "format": "best[ext=mp4][height<=480]/bestvideo[ext=mp4][height<=480]/best[height<=480]/best[ext=mp4]/best/bestvideo",
            "extractor_args": {"youtube": {"player_client": ["tv", "web_safari", "android"]}},
        },
        {
            **base_opts,
            "format": "best/bestvideo",
        },
    ]

    class _YdlLogCapture:
        def __init__(self) -> None:
            self.messages: list[str] = []

        def debug(self, msg: str) -> None:
            if "aborting" in msg.lower() or "max-filesize" in msg.lower() or "skipping" in msg.lower():
                self.messages.append(msg)

        def warning(self, msg: str) -> None:
            self.messages.append(msg)

        def error(self, msg: str) -> None:
            self.messages.append(msg)

    def _locate_downloaded(meta_info: Any, ydl_inst: Any) -> Path | None:
        # 1. Official yt-dlp requested_downloads filepath
        if isinstance(meta_info, dict):
            for rd in meta_info.get("requested_downloads") or []:
                for key in ("filepath", "_filename"):
                    fp = rd.get(key)
                    if fp:
                        p = Path(fp)
                        if p.exists() and p.is_file() and p.stat().st_size > 0:
                            return p
            # Handle playlist / multi-entry wrapper
            for entry in meta_info.get("entries") or []:
                found = _locate_downloaded(entry, ydl_inst)
                if found is not None:
                    return found
        # 2. Exact expected filename
        for ext in ("mp4", "webm", "mkv", "mov", "m4v"):
            cand = VIDEO_CACHE_DIR / f"{file_hash}.{ext}"
            if cand.exists() and cand.stat().st_size > 0:
                return cand
        # 3. Any produced media file matching file_hash prefix (e.g. <hash>.f136.mp4)
        skip_suffixes = {".json", ".part", ".ytdl", ".vtt", ".srt", ".jpg", ".jpeg", ".png", ".webp", ".txt"}
        cands = [
            p for p in VIDEO_CACHE_DIR.glob(f"{file_hash}*")
            if p.is_file() and p.suffix.lower() not in skip_suffixes and not p.name.endswith(".meta.json") and p.stat().st_size > 0
        ]
        if cands:
            cands.sort(key=lambda p: p.stat().st_size, reverse=True)
            return cands[0]
        # 4. Fallback to yt-dlp prepare_filename
        if ydl_inst is not None and isinstance(meta_info, dict):
            try:
                prep = Path(ydl_inst.prepare_filename(meta_info))
                if prep.exists() and prep.stat().st_size > 0:
                    return prep
            except Exception:
                pass
        return None

    info = None
    downloaded_path: Path | None = None
    last_exc: Exception | None = None
    captured_logs: list[str] = []

    for opts in attempt_configs:
        # Remove any stale partial downloads from a previous failed attempt
        for part_file in VIDEO_CACHE_DIR.glob(f"{file_hash}.*.part"):
            try:
                part_file.unlink(missing_ok=True)
            except OSError:
                pass
        log_cap = _YdlLogCapture()
        try:
            with yt_dlp.YoutubeDL({**opts, "logger": log_cap}) as ydl:
                cand_info = ydl.extract_info(clean_url, download=True)
                captured_logs.extend(log_cap.messages[-4:])
                if isinstance(cand_info, dict) and cand_info.get("is_live"):
                    raise ValueError("Video sedang live streaming. Tunggu sampai selesai atau pakai video VOD/highlight.")
                found = _locate_downloaded(cand_info, ydl)
                if cand_info and found is not None:
                    info = cand_info
                    downloaded_path = found
                    break
        except ValueError:
            raise
        except Exception as exc:
            last_exc = exc
            captured_logs.extend(log_cap.messages[-4:])
            msg_low = str(exc).lower()
            retryable = (
                "requested format is not available",
                "format",
                "n challenge",
                "403",
                "forbidden",
                "unable to download video data",
            )
            if any(tok in msg_low for tok in retryable):
                continue
            raise

    if not info or downloaded_path is None or not downloaded_path.exists():
        raw_detail = str(last_exc or (captured_logs[-1] if captured_logs else "yt-dlp selesai tanpa menulis file video (kemungkinan melebihi batas ukuran atau format diblokir)."))
        err_clean = re.sub(r"\x1b\[[0-9;]*m", "", raw_detail).strip()
        raise RuntimeError(
            f"{err_clean}. Tip: update yt-dlp terbaru (`pip install -U yt-dlp`), potong durasi klip (Mulai/Akhir detik), "
            "atau unggah file MP4 lokal."
        )

    filename = downloaded_path.name
    if not SAFE_MEDIA_NAME_RE.match(filename):
        ext_safe = downloaded_path.suffix.lower() if downloaded_path.suffix.lower() in (".mp4", ".webm", ".mkv", ".mov") else ".mp4"
        safe_target = VIDEO_CACHE_DIR / f"{file_hash}{ext_safe}"
        downloaded_path.replace(safe_target)
        downloaded_path = safe_target
        filename = safe_target.name

    meta = {
        "file_id": file_hash,
        "filename": filename,
        "media_url": f"/api/v1/video-tracker/media/{filename}",
        "local_path": str(downloaded_path),
        "source_url": clean_url,
        "title": str(info.get("title") or filename),
        "uploader": str(info.get("uploader") or ""),
        "duration_sec": info.get("duration"),
        "width": info.get("width"),
        "height": info.get("height"),
        "size_mb": round(downloaded_path.stat().st_size / (1024 * 1024), 2),
        "downloader": "yt-dlp",
        "clipped": bool((start_sec is not None or end_sec is not None) and has_ffmpeg),
        "cached": False,
    }
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return meta


def _hex_to_bgr(hex_color: str) -> tuple[int, int, int]:
    c = hex_color.lstrip("#")
    if len(c) == 3:
        c = "".join(ch * 2 for ch in c)
    r, g, b = int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)
    return (b, g, r)


def _color_dist_rgb(c1: tuple[float, float, float], c2: tuple[float, float, float]) -> float:
    r_mean = (c1[0] + c2[0]) * 0.5
    dr = c1[0] - c2[0]
    dg = c1[1] - c2[1]
    db = c1[2] - c2[2]
    return math.sqrt(((512 + r_mean) * dr * dr) / 256 + 4 * dg * dg + ((767 - r_mean) * db * db) / 256)


def attach_keyframes_to_match(
    match_id: str,
    keyframes: list[dict[str, Any]],
    season: str = DEFAULT_SEASON,
    source_label: str = "Video Broadcast Extraction (BYOV)",
    match_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Attach extracted ACTUAL tracking keyframes into matches.json and rebuild SQLite."""
    if len(keyframes) < 2:
        raise ValueError("Minimal 2 keyframe dibutuhkan untuk menyimpan tracking AKTUAL.")

    # Auto-locate match across seasons if season parameter didn't match
    candidate_seasons = [season] + [s for s in ("2026-27", "2025-26") if s != season]
    found_season = season
    matches_path: Path | None = None
    matches: list[dict[str, Any]] = []
    target: dict[str, Any] | None = None

    for cand in candidate_seasons:
        cdir = JSON_DATA_DIR if cand == "2025-26" else JSON_DATA_DIR / cand
        cpath = cdir / "matches.json"
        if not cpath.exists():
            continue
        raw = json.loads(cpath.read_text(encoding="utf-8"))
        mlist = raw.get("matches", [])
        hit = next((m for m in mlist if m.get("match_id") == match_id), None)
        if hit is not None:
            found_season = cand
            matches_path = cpath
            matches = mlist
            target = hit
            break

    if target is None:
        # If attaching to a generated/custom fixture, upsert cleanly into requested season
        tdir = JSON_DATA_DIR if season == "2025-26" else JSON_DATA_DIR / season
        matches_path = tdir / "matches.json"
        if not matches_path.exists():
            raise FileNotFoundError(f"Dataset pertandingan tidak ditemukan: {matches_path}")
        raw = json.loads(matches_path.read_text(encoding="utf-8"))
        matches = raw.get("matches", [])
        meta = match_meta or {}
        target = {
            "match_id": match_id,
            "competition_id": meta.get("competition_id", "epl"),
            "competition_name": meta.get("competition_name", "English Premier League"),
            "stage": meta.get("stage", "VIDEO"),
            "date": meta.get("date", "2026-12-20"),
            "venue": meta.get("venue", "Emirates Stadium"),
            "home_team": meta.get("home_team", "Arsenal"),
            "away_team": meta.get("away_team", "Manchester United"),
            "home_short": meta.get("home_short", "ARS"),
            "away_short": meta.get("away_short", "MUN"),
            "home_color": meta.get("home_color", "#EF0107"),
            "away_color": meta.get("away_color", "#2563EB"),
            "home_score": int(meta.get("home_score", 0)),
            "away_score": int(meta.get("away_score", 0)),
            "home_possession": float(meta.get("home_possession", 50.0)),
            "home_formation": meta.get("home_formation", "4-2-3-1"),
            "away_formation": meta.get("away_formation", "4-2-3-1"),
            "duration_minutes": max(1, int(math.ceil(float(keyframes[-1].get("t", 60)) / 60))),
            "tracking_tier": "ACTUAL",
            "data_quality": "VERIFIED",
            "provenance_note": "",
            "events": [],
            "keyframes": [],
        }
        matches.append(target)

    sorted_kfs = sorted(keyframes, key=lambda k: float(k.get("t", 0.0)))
    target["keyframes"] = sorted_kfs
    target["tracking_tier"] = "ACTUAL"
    target["provenance_note"] = (
        f"TRACKING VIDEO AKTUAL ({len(sorted_kfs)} keyframes, {source_label}). "
        "Koordinat 2D + kecepatan lari & bola diekstraksi langsung dari rekaman video pertandingan (BYOV) via homografi lapangan."
    )
    assert matches_path is not None
    matches_path.write_text(json.dumps({"matches": matches}, ensure_ascii=False, indent=2), encoding="utf-8")

    from app.repository import clear_cache
    from pipeline.build_db import build_sqlite_db

    clear_cache()
    build_sqlite_db()
    return {
        "match_id": match_id,
        "season": found_season,
        "keyframes_saved": len(sorted_kfs),
        "tracking_tier": "ACTUAL",
        "duration_span_sec": round(float(sorted_kfs[-1]["t"]) - float(sorted_kfs[0]["t"]), 2),
    }


def auto_detect_pitch_homography(frame: Any) -> dict[str, Any]:
    """Automatically detect grass field bounds, 2-segment corner-flag vertex (105,0)/(0,0),
    goalposts, camera pan/tilt angle, pitch area, and 4 homography corners — while rejecting
    close-ups, reverse behind-goal replay angles, overhead cams, low cams, and motion blur.
    """
    import cv2  # type: ignore[import-not-found]
    import numpy as np  # type: ignore[import-not-found]

    vh, vw = frame.shape[:2]
    aw = 320
    ah = max(120, int(round((vh / max(1, vw)) * aw)))
    small = cv2.resize(frame, (aw, ah), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)

    # Adaptive grass mask with strict H >= 33 (OpenCV 0..180 scale -> 66 deg) so Hi-Vis yellow ball (H 21..33) is NEVER swallowed!
    grass_raw = cv2.inRange(hsv, np.array([33, 38, 30]), np.array([84, 255, 228]))
    yellow_hivis = cv2.inRange(hsv, np.array([21, 105, 140]), np.array([33, 255, 255]))
    grass = cv2.bitwise_and(grass_raw, cv2.bitwise_not(yellow_hivis))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    grass = cv2.morphologyEx(grass, cv2.MORPH_CLOSE, kernel)

    grass_pct = float(np.count_nonzero(grass)) / float(aw * ah) * 100.0
    top_strip_h = max(4, int(ah * 0.075))
    top_strip_pct = float(np.count_nonzero(grass[:top_strip_h, :])) / float(aw * top_strip_h) * 100.0

    def _reject(preset_tag: str, label: str) -> dict[str, Any]:
        return {
            "is_pitch": False,
            "preset": preset_tag,
            "area_label": label,
            "pan_deg": 0,
            "tilt_deg": 0.0,
            "grass_pct": round(grass_pct, 1),
            "H": None,
        }

    if grass_pct < 24.0:
        return _reject("non_pitch", "Non-Pitch / Grafik / Crowd")
    if top_strip_pct > 42.0:
        return _reject("overhead_or_zoom", "Kamera Overhead / Zoom Rumput (Dilewati)")

    # Per-column top grass boundary (first vertical run of >= 5 grass pixels)
    top_xs: list[float] = []
    top_ys: list[float] = []
    col_top = np.full(aw, -1, dtype=np.int32)
    for x in range(4, aw - 4, 2):
        col = grass[:, x]
        run = 0
        for y in range(2, ah - 2):
            if col[y] > 0:
                run += 1
                if run == 5:
                    col_top[x] = y - 4
                    top_xs.append(float(x))
                    top_ys.append(float(y - 4))
                    break
            else:
                run = 0

    if len(top_xs) < 24:
        return _reject("non_pitch", "Batas Lapangan Tidak Utuh")

    median_top_v = float(np.median(top_ys)) / ah
    if median_top_v > 0.47:
        return _reject("low_angle", "Kamera Rendah / Pitch-Level (Dilewati)")

    # Close-up foreground blob scale check inside grass hull (catches close-up celebrations & penalty-taker shots!)
    # Exclude pure white chalk pixels so contours NEVER merge along thin 18-yard white pitch lines!
    white = cv2.inRange(hsv, np.array([0, 0, 150]), np.array([180, 72, 255]))
    pitch_interior = np.zeros((ah, aw), dtype=np.uint8)
    for x in range(4, aw - 4, 2):
        ct = int(col_top[x])
        if ct >= 0:
            pitch_interior[min(ah - 1, ct + 2):, x : min(aw, x + 2)] = 255
    # Mask top scoreboard & club crest corners
    pitch_interior[: int(ah * 0.18), : int(aw * 0.28)] = 0
    pitch_interior[: int(ah * 0.18), int(aw * 0.86) :] = 0

    non_grass_non_chalk = cv2.bitwise_and(cv2.bitwise_not(grass), cv2.bitwise_not(white))
    fg_in_pitch = cv2.bitwise_and(non_grass_non_chalk, pitch_interior)
    fg_in_pitch = cv2.morphologyEx(fg_in_pitch, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    contours, _ = cv2.findContours(fg_in_pitch, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    max_fg_h_ratio = 0.0
    max_fg_area_ratio = 0.0
    for cnt in contours:
        bx, by, bw, bh = cv2.boundingRect(cnt)
        area = cv2.contourArea(cnt)
        fill = area / max(1.0, float(bw * bh))
        if fill < 0.24 and (bw > aw * 0.22 or bh > ah * 0.22):
            continue  # thin white pitch lines
        if by > ah * 0.72 and bw > aw * 0.45:
            continue  # full-time lower-third scoreboard bar
        max_fg_h_ratio = max(max_fg_h_ratio, bh / float(ah))
        max_fg_area_ratio = max(max_fg_area_ratio, area / float(aw * ah))

    if max_fg_h_ratio > 0.27 or max_fg_area_ratio > 0.055:
        return _reject("closeup", "Close-Up / Selebrasi / Penalti (Dilewati)")

    # Motion-blur sharpness check (Laplacian variance on grass band)
    gray_small = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    lap_var = float(cv2.Laplacian(gray_small[int(ah * 0.25) : int(ah * 0.90), :], cv2.CV_64F).var())

    # Fit 1-line straight horizon AND continuous 2-segment piecewise Corner-Flag model on top_xs/top_ys
    tx = np.array(top_xs, dtype=np.float64)
    ty = np.array(top_ys, dtype=np.float64)
    m1, b1 = np.polyfit(tx, ty, 1)
    errs1 = np.sort(np.abs(ty - (m1 * tx + b1)))
    err1 = float(np.mean(errs1[: max(4, int(len(errs1) * 0.85))]))

    best_corner: dict[str, float] | None = None
    for k in range(8, len(tx) - 8, 2):
        xc = float(tx[k])
        if xc < aw * 0.16 or xc > aw * 0.84:
            continue
        dx = tx - xc
        dL = np.minimum(0.0, dx)
        dR = np.maximum(0.0, dx)
        A = np.column_stack([np.ones_like(tx), dL, dR])
        try:
            sol, _, _, _ = np.linalg.lstsq(A, ty, rcond=None)
        except Exception:
            continue
        yc, mL, mR = float(sol[0]), float(sol[1]), float(sol[2])
        if yc < ah * 0.05 or yc > ah * 0.50:
            continue
        pred = yc + np.where(dx < 0.0, mL * dx, mR * dx)
        errs2 = np.sort(np.abs(ty - pred))
        err2 = float(np.mean(errs2[: max(4, int(len(errs2) * 0.85))]))
        if best_corner is None or err2 < best_corner["err2"]:
            best_corner = {"xc": xc, "yc": yc, "mL": mL, "mR": mR, "err2": err2}

    corner_side: str | None = None
    if best_corner and best_corner["err2"] < err1 * 0.68 and (err1 - best_corner["err2"]) > 1.2:
        bend = best_corner["mR"] - best_corner["mL"]
        if bend > 0.17:
            if best_corner["mR"] > 0.16 and abs(best_corner["mR"]) > abs(best_corner["mL"]) * 1.15:
                corner_side = "right"
            elif best_corner["mL"] < -0.16 and abs(best_corner["mL"]) > abs(best_corner["mR"]) * 1.15:
                corner_side = "left"

    # HoughLinesP on white chalk inside grass (split left vs right half to catch symmetric Reverse Behind-Goal Replay!)
    dilated_grass = cv2.dilate(grass, kernel, iterations=2)
    chalk = cv2.bitwise_and(cv2.bitwise_and(white, dilated_grass), pitch_interior)
    lines = cv2.HoughLinesP(chalk, 1, math.pi / 180, threshold=22, minLineLength=16, maxLineGap=8)

    if lap_var < 22.0 and (lines is None or np.asarray(lines).size < 8):
        return _reject("motion_blur", "Motion Blur / Whip-Pan (Dilewati)")

    left_slopes: list[float] = []
    right_slopes: list[float] = []
    all_slopes: list[float] = []
    if lines is not None and np.asarray(lines).size >= 4:
        for ln in np.asarray(lines, dtype=np.float64).reshape(-1, 4):
            x1, y1, x2, y2 = float(ln[0]), float(ln[1]), float(ln[2]), float(ln[3])
            dx, dy = x2 - x1, y2 - y1
            if abs(dy) > 10:
                slope = dx / dy
                if abs(slope) <= 1.5:
                    all_slopes.append(slope)
                    if (x1 + x2) * 0.5 < aw * 0.5:
                        left_slopes.append(slope)
                    else:
                        right_slopes.append(slope)

    med_left = float(np.median(left_slopes)) if len(left_slopes) >= 2 else 0.0
    med_right = float(np.median(right_slopes)) if len(right_slopes) >= 2 else 0.0
    pan_slope = float(np.median(all_slopes)) if all_slopes else 0.0

    # Symmetric opposite-sign box sidelines -> Reverse Behind-Goal Replay Cam!
    if corner_side is None and len(left_slopes) >= 2 and len(right_slopes) >= 2 and med_left <= -0.20 and med_right >= 0.20:
        return _reject("reverse_goal_cam", "Kamera Replay Belakang Gawang (Dilewati)")

    def _clamp(val: float, lo: float, hi: float) -> float:
        return max(lo, min(hi, val))

    aspect_wh = float(aw) / float(ah)

    def _find_goal_u(u_c: float, v_c: float, m_goal: float, dir_sign: int) -> float | None:
        u_lo = u_c + 0.14 if dir_sign > 0 else max(0.03, u_c - 0.38)
        u_hi = min(0.97, u_c + 0.38) if dir_sign > 0 else u_c - 0.14
        if u_hi <= u_lo + 0.04:
            return None
        best_sc = 0
        best_u = None
        u_cur = u_lo
        while u_cur <= u_hi:
            v_ray = v_c + m_goal * (u_cur - u_c)
            if 0.18 <= v_ray <= 0.72:
                px = int(round(u_cur * aw))
                py = int(round(v_ray * ah))
                x0, x1 = max(0, px - int(aw * 0.04)), min(aw, px + int(aw * 0.04))
                y0, y1 = max(0, py - int(ah * 0.11)), max(1, py - 1)
                sc = int(np.count_nonzero(white[y0:y1, x0:x1]))
                if sc > best_sc:
                    best_sc = sc
                    best_u = u_cur
            u_cur += 0.015
        return best_u if best_sc >= 28 else None

    tilt_deg = round(math.degrees(math.atan(m1)), 1)
    if corner_side == "right" and best_corner is not None:
        preset = "right_box"
        u_c = _clamp(best_corner["xc"] / aw, 0.22, 0.82)
        v_c = _clamp(best_corner["yc"] / ah, 0.12, 0.44)
        m_far = best_corner["mL"] * aspect_wh
        m_goal = max(0.26, best_corner["mR"] * aspect_wh)
        tilt_deg = round(math.degrees(math.atan(best_corner["mL"])), 1)
        pan_deg = int(_clamp(round(best_corner["mR"] * 82), 16, 44))
        pitch_h = max(0.45, 0.94 - v_c)
        det_u = _find_goal_u(u_c, v_c, m_goal, +1)
        u34 = _clamp(det_u, u_c + 0.14, 0.97) if det_u is not None else _clamp(u_c + _clamp((pitch_h * 0.25) / m_goal, 0.18, 0.34), u_c + 0.14, 0.96)
        v34 = _clamp(v_c + m_goal * (u34 - u_c), v_c + 0.08, 0.72)
        du34, dv34 = max(0.14, u34 - u_c), max(0.08, v34 - v_c)
        du16 = _clamp(du34 * 0.94, 0.16, 0.32)
        u1 = _clamp(u_c - du16 * 0.80, 0.10, u_c - 0.12)
        v1 = _clamp(v_c - m_far * (u_c - u1) + dv34 * 0.40, v_c + 0.04, 0.56)
        dv_box = _clamp(dv34 * 2.25, 0.22, 0.90 - v1)
        du_dv = _clamp(1.0 / max(0.35, m_goal * 1.68), 0.48, 1.18)
        u4 = _clamp(u1 + dv_box * du_dv, u1 + 0.14, 0.95)
        v4 = _clamp(v1 + dv_box, 0.60, 0.92)
        norm_src = np.array([[u1, v1], [u_c, v_c], [u34, v34], [u4, v4]], dtype=np.float32)
        area_label = "Kotak Penalti Kanan · Lock Corner (105,0)"
    elif corner_side == "left" and best_corner is not None:
        preset = "left_box"
        u_c = _clamp(best_corner["xc"] / aw, 0.18, 0.78)
        v_c = _clamp(best_corner["yc"] / ah, 0.12, 0.44)
        m_far = best_corner["mR"] * aspect_wh
        m_goal = min(-0.26, best_corner["mL"] * aspect_wh)
        abs_g = abs(m_goal)
        tilt_deg = round(math.degrees(math.atan(best_corner["mR"])), 1)
        pan_deg = -int(_clamp(round(-best_corner["mL"] * 82), 16, 44))
        pitch_h = max(0.45, 0.94 - v_c)
        det_u = _find_goal_u(u_c, v_c, m_goal, -1)
        u34 = _clamp(det_u, 0.03, u_c - 0.14) if det_u is not None else _clamp(u_c - _clamp((pitch_h * 0.25) / abs_g, 0.18, 0.34), 0.04, u_c - 0.14)
        v34 = _clamp(v_c + m_goal * (u34 - u_c), v_c + 0.08, 0.72)
        du34, dv34 = max(0.14, u_c - u34), max(0.08, v34 - v_c)
        du16 = _clamp(du34 * 0.94, 0.16, 0.32)
        u2 = _clamp(u_c + du16 * 0.82, u_c + 0.12, 0.90)
        v2 = _clamp(v_c + m_far * (u2 - u_c) + dv34 * 0.40, v_c + 0.04, 0.56)
        dv_box = _clamp(dv34 * 2.30, 0.22, 0.90 - v2)
        du_dv = _clamp(1.0 / max(0.35, abs_g * 1.68), 0.48, 1.18)
        u3 = _clamp(u2 - dv_box * du_dv, 0.05, u2 - 0.14)
        v3 = _clamp(v2 + dv_box, 0.60, 0.92)
        norm_src = np.array([[u_c, v_c], [u2, v2], [u3, v3], [u34, v34]], dtype=np.float32)
        area_label = "Kotak Penalti Kiri · Lock Corner (0,0)"
    else:
        preset = "midfield_wide"
        area_label = "Kamera Tengah Broadcast (Midfield)"
        pan_deg = int(round(pan_slope * 28))
        v_tl = _clamp((m1 * (0.18 * aw) + b1) / ah + 0.05, 0.14, 0.46)
        v_tr = _clamp((m1 * (0.82 * aw) + b1) / ah + 0.05, 0.14, 0.46)
        norm_src = np.array([[0.18, v_tl], [0.82, v_tr], [0.93, 0.88], [0.07, 0.88]], dtype=np.float32)

    cfg = CALIBRATION_PRESETS[preset]
    pts_src = np.column_stack([norm_src[:, 0] * vw, norm_src[:, 1] * vh]).astype(np.float32)
    pts_dst = np.array(cfg["dst_points"], dtype=np.float32)
    H, _ = cv2.findHomography(pts_src, pts_dst, cv2.RANSAC, 4.0)
    return {
        "is_pitch": True,
        "preset": preset,
        "area_label": area_label,
        "pan_deg": pan_deg,
        "tilt_deg": tilt_deg,
        "grass_pct": round(grass_pct, 1),
        "H": H,
    }


def extract_video_tracking_generator(
    video_path: str | Path,
    preset: str = "auto",
    src_points: list[list[float]] | None = None,
    dst_points: list[list[float]] | None = None,
    home_color: str = "#EF0107",
    away_color: str = "#2563EB",
    start_sec: float = 0.0,
    end_sec: float | None = None,
    target_fps: float = 5.0,
    model_path: str = "yolov8n.pt",
    stabilize: bool = True,
    max_frames: int = 1200,
    home_lineup: list[dict[str, Any]] | None = None,
    away_lineup: list[dict[str, Any]] | None = None,
) -> Iterator[dict[str, Any]]:
    """Yield live extracted PitchIQ TrackingKeyframes frame-by-frame from a local video file."""
    path = Path(video_path)
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"File video tidak ditemukan: {path}")
    if path.suffix.lower() not in ALLOWED_VIDEO_EXTS:
        raise ValueError(f"Format video tidak didukung ({path.suffix}). Gunakan: {', '.join(sorted(ALLOWED_VIDEO_EXTS))}")

    try:
        import cv2  # type: ignore[import-not-found]
        import numpy as np  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "OpenCV & NumPy belum terpasang. Install dengan: pip install opencv-python-headless numpy ultralytics"
        ) from exc

    yolo_model = None
    engine_name = "opencv-fallback"
    try:
        from ultralytics import YOLO  # type: ignore[import-not-found]

        yolo_model = YOLO(model_path)
        engine_name = "yolov8-bytetrack"
    except Exception:
        yolo_model = None

    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise RuntimeError(f"Gagal membuka video: {path}")

    try:
        vid_fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        vid_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1280)
        vid_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 720)
        duration_sec = total_frames / vid_fps if total_frames > 0 else 0.0

        auto_mode = (preset == "auto") and not (src_points and len(src_points) >= 4)
        cfg = CALIBRATION_PRESETS.get(preset if preset in CALIBRATION_PRESETS else "right_box", CALIBRATION_PRESETS["right_box"])
        if src_points and len(src_points) >= 4:
            pts_src = np.array(src_points, dtype=np.float32)
            # Support normalized [0..1] or pixel coordinates
            if float(np.max(pts_src)) <= 1.05:
                pts_src[:, 0] *= vid_w
                pts_src[:, 1] *= vid_h
        else:
            norm = np.array(cfg["default_src_norm"], dtype=np.float32)
            pts_src = np.column_stack([norm[:, 0] * vid_w, norm[:, 1] * vid_h]).astype(np.float32)

        pts_dst = np.array(dst_points if (dst_points and len(dst_points) >= 4) else cfg["dst_points"], dtype=np.float32)
        H, _ = cv2.findHomography(pts_src, pts_dst, cv2.RANSAC, 4.0)
        if H is None:
            raise ValueError("Gagal menghitung matriks homografi dari 4 titik kalibrasi.")
        detected_meta = {"area_label": cfg["label"], "pan_deg": 0, "tilt_deg": 0.0, "grass_pct": 60.0}

        home_bgr = _hex_to_bgr(home_color)
        away_bgr = _hex_to_bgr(away_color)
        home_rgb = (float(home_bgr[2]), float(home_bgr[1]), float(home_bgr[0]))
        away_rgb = (float(away_bgr[2]), float(away_bgr[1]), float(away_bgr[0]))
        home_hsv_px = cv2.cvtColor(np.uint8([[list(home_bgr)]]), cv2.COLOR_BGR2HSV)[0][0]
        away_hsv_px = cv2.cvtColor(np.uint8([[list(away_bgr)]]), cv2.COLOR_BGR2HSV)[0][0]
        team_wears_yellow = (
            (21 <= int(home_hsv_px[0]) <= 33 and int(home_hsv_px[1]) >= 100)
            or (21 <= int(away_hsv_px[0]) <= 33 and int(away_hsv_px[1]) >= 100)
        )

        start_frame = max(0, int(start_sec * vid_fps))
        end_frame = int(end_sec * vid_fps) if end_sec is not None else total_frames
        if end_frame <= start_frame:
            end_frame = min(total_frames, start_frame + int(30 * vid_fps))
        step = max(1, int(round(vid_fps / max(0.5, target_fps))))

        if start_frame > 0:
            cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

        orb = cv2.ORB_create(nfeatures=500) if stabilize else None
        bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True) if stabilize else None
        prev_gray = None
        prev_kp = None
        prev_des = None
        current_H = H.copy()

        tracks: dict[str, dict[str, Any]] = {}
        last_ball = [52.5, 34.0]
        last_ball_t = start_sec
        ball_speed_kmh = 0.0
        next_num = {"home": 1, "away": 1}
        emitted = 0
        frame_idx = start_frame

        while frame_idx <= end_frame and emitted < max_frames:
            ok, frame = cap.read()
            if not ok:
                break
            if (frame_idx - start_frame) % step != 0:
                frame_idx += 1
                continue

            t_sec = round(frame_idx / vid_fps, 2)

            # Automatic pitch field, angle, area detection & close-up cut filter
            if auto_mode and (emitted == 0 or emitted % max(3, int(round(target_fps * 1.0))) == 0):
                auto_res = auto_detect_pitch_homography(frame)
                if not auto_res["is_pitch"]:
                    frame_idx += 1
                    continue
                if auto_res["H"] is not None:
                    current_H = auto_res["H"]
                    detected_meta = auto_res
                    prev_des = None  # reset ORB anchor cleanly on auto re-lock

            # Optional ORB pan/tilt/zoom stabilization on the pitch area
            if stabilize and orb is not None and bf is not None:
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                kp, des = orb.detectAndCompute(gray, None)
                if prev_des is not None and des is not None and len(kp) >= 18 and len(prev_kp) >= 18:
                    matches = sorted(bf.match(prev_des, des), key=lambda m: m.distance)[:80]
                    if len(matches) >= 14:
                        p_prev = np.float32([prev_kp[m.queryIdx].pt for m in matches]).reshape(-1, 1, 2)
                        p_curr = np.float32([kp[m.trainIdx].pt for m in matches]).reshape(-1, 1, 2)
                        dH, inliers = cv2.findHomography(p_curr, p_prev, cv2.RANSAC, 3.5)
                        if dH is not None and inliers is not None and int(inliers.sum()) >= 12:
                            # Guard against wild projective explosion on cuts/replays
                            if abs(float(dH[2, 0])) < 5e-4 and abs(float(dH[2, 1])) < 5e-4:
                                current_H = current_H @ dH
                prev_gray, prev_kp, prev_des = gray, kp, des

            hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
            yellow_ball_mask = cv2.inRange(hsv, np.array([21, 105, 140]), np.array([33, 255, 255]))
            grass_mask = cv2.bitwise_and(
                cv2.inRange(hsv, np.array([33, 38, 35]), np.array([84, 255, 228])),
                cv2.bitwise_not(yellow_ball_mask),
            )
            # Mask out broadcast scoreboard & crest corners
            grass_mask[: int(vid_h * 0.18), : int(vid_w * 0.28)] = 255
            grass_mask[: int(vid_h * 0.18), int(vid_w * 0.86) :] = 255

            raw_players: list[dict[str, Any]] = []
            ball_candidates: list[tuple[float, float, float]] = []

            def project_foot(u: float, v: float) -> tuple[float, float] | None:
                if current_H is None:
                    return None
                vec = np.array([[[u, v]]], dtype=np.float32)
                out = cv2.perspectiveTransform(vec, current_H)[0][0]
                px, py = float(out[0]), float(out[1])
                if math.isfinite(px) and math.isfinite(py) and 0.0 <= px <= PITCH_L and 0.0 <= py <= PITCH_W:
                    return (px, py)
                return None

            def classify_kit(x1: int, y1: int, x2: int, y2: int) -> str | None:
                bh = max(1, y2 - y1)
                bw = max(1, x2 - x1)
                # Tighter chest crop (24%..50% H, 28%..72% W) avoids Arsenal's white sleeves/shorts
                ty1 = max(0, y1 + int(bh * 0.24))
                ty2 = min(vid_h, y1 + int(bh * 0.50))
                tx1 = max(0, x1 + int(bw * 0.28))
                tx2 = min(vid_w, x2 - int(bw * 0.28))
                crop = frame[ty1:ty2, tx1:tx2]
                g_crop = grass_mask[ty1:ty2, tx1:tx2]
                y_crop = yellow_ball_mask[ty1:ty2, tx1:tx2]
                if crop.size == 0:
                    return None
                # Filter bright yellow referee shirt if neither team wears yellow
                if not team_wears_yellow and float(np.count_nonzero(y_crop)) / max(1.0, float(y_crop.size)) > 0.35:
                    return None
                non_grass = crop[g_crop == 0]
                pixels = non_grass if len(non_grass) >= 8 else crop.reshape(-1, 3)
                mean_bgr = np.mean(pixels, axis=0)
                rgb = (float(mean_bgr[2]), float(mean_bgr[1]), float(mean_bgr[0]))
                dh = _color_dist_rgb(rgb, home_rgb)
                da = _color_dist_rgb(rgb, away_rgb)
                if min(dh, da) > 300.0:
                    return None
                return "home" if dh <= da else "away"

            # Direct Hi-Vis Yellow Winter Ball detector (boosts ball accuracy even alongside YOLOv8!)
            yb_contours, _ = cv2.findContours(yellow_ball_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for cnt in yb_contours:
                area = cv2.contourArea(cnt)
                x, y, bw, bh = cv2.boundingRect(cnt)
                if 10 <= area <= 260 and bw > 0 and bh > 0 and 0.55 <= (bh / bw) <= 1.65:
                    pt = project_foot(x + bw * 0.5, float(y + bh * 0.8))
                    if pt is not None:
                        ball_candidates.append((1.25, pt[0], pt[1]))

            if yolo_model is not None:
                try:
                    res = yolo_model.track(frame, persist=True, classes=[0, 32], conf=0.25, verbose=False)[0]
                except Exception:
                    res = yolo_model.predict(frame, classes=[0, 32], conf=0.25, verbose=False)[0]
                if res.boxes is not None and len(res.boxes) > 0:
                    boxes_xyxy = res.boxes.xyxy.cpu().numpy()
                    classes = res.boxes.cls.cpu().numpy()
                    confs = res.boxes.conf.cpu().numpy()
                    ids = res.boxes.id.cpu().numpy() if res.boxes.id is not None else [None] * len(boxes_xyxy)
                    for box, cls_id, conf, tid in zip(boxes_xyxy, classes, confs, ids):
                        x1, y1, x2, y2 = [int(v) for v in box]
                        pt = project_foot((x1 + x2) * 0.5, float(y2))
                        if pt is None:
                            continue
                        if int(cls_id) == 32:
                            ball_candidates.append((float(conf), pt[0], pt[1]))
                        elif int(cls_id) == 0:
                            side = classify_kit(x1, y1, x2, y2)
                            if side is None:
                                continue
                            raw_players.append(
                                {
                                    "tid": f"{side}_{int(tid)}" if tid is not None else None,
                                    "side": side,
                                    "x": pt[0],
                                    "y": pt[1],
                                }
                            )
            else:
                # OpenCV fallback: non-grass contours inside pitch
                fg = cv2.bitwise_not(grass_mask)
                kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
                fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, kernel)
                contours, _ = cv2.findContours(fg, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                for cnt in contours:
                    area = cv2.contourArea(cnt)
                    x, y, bw, bh = cv2.boundingRect(cnt)
                    if bw == 0 or bh == 0:
                        continue
                    aspect = bh / bw
                    pt = project_foot(x + bw * 0.5, float(y + bh))
                    if pt is None:
                        continue
                    if 12 <= area <= 220 and 0.6 <= aspect <= 1.6:
                        ball_candidates.append((area / 220.0, pt[0], pt[1]))
                    elif 140 <= area <= (vid_w * vid_h * 0.025) and 0.8 <= aspect <= 4.5:
                        side = classify_kit(x, y, x + bw, y + bh)
                        if side:
                            raw_players.append({"tid": None, "side": side, "x": pt[0], "y": pt[1]})

            # Track assignment + EMA smoothing
            seen_tids: set[str] = set()
            for det in raw_players[:26]:
                tid = det["tid"]
                if tid is None:
                    best_k = None
                    best_d = 6.0
                    for k, tr in tracks.items():
                        if tr["side"] != det["side"] or k in seen_tids:
                            continue
                        d = math.hypot(tr["x"] - det["x"], tr["y"] - det["y"])
                        if d < best_d:
                            best_d = d
                            best_k = k
                    tid = best_k
                if tid and tid in tracks:
                    tr = tracks[tid]
                    dt = max(0.04, t_sec - float(tr.get("last_t", t_sec - 0.2)))
                    nx = tr["x"] + (det["x"] - tr["x"]) * 0.5
                    ny = tr["y"] + (det["y"] - tr["y"]) * 0.5
                    dist_m = math.hypot(nx - tr["x"], ny - tr["y"])
                    tr["speed_kmh"] = round(min(37.0, (dist_m / dt) * 3.6), 1)
                    tr["x"] = nx
                    tr["y"] = ny
                    tr["last_t"] = t_sec
                    tr["missed"] = 0
                    seen_tids.add(tid)
                else:
                    side = det["side"]
                    pool = (home_lineup if side == "home" else away_lineup) or []
                    slot = next_num[side] - 1
                    meta = pool[slot % len(pool)] if pool else None
                    num = int(meta["num"]) if meta else next_num[side]
                    name = str(meta["name"]) if meta else f"{'H' if side == 'home' else 'A'}{num}"
                    role = str(meta["role"]) if meta else ("ARS" if side == "home" else "MUN")
                    next_num[side] += 1
                    new_id = tid or f"{side}_{num}_{emitted}"
                    tracks[new_id] = {
                        "id": new_id,
                        "side": side,
                        "num": num,
                        "name": name,
                        "role": role,
                        "x": det["x"],
                        "y": det["y"],
                        "speed_kmh": 0.0,
                        "last_t": t_sec,
                        "missed": 0,
                    }
                    seen_tids.add(new_id)

            for k in list(tracks.keys()):
                if k not in seen_tids:
                    tracks[k]["missed"] += 1
                    if tracks[k]["missed"] > 6:
                        del tracks[k]

            if ball_candidates:
                ball_candidates.sort(key=lambda item: item[0], reverse=True)
                _, bx, by = ball_candidates[0]
                b_dt = max(0.04, t_sec - last_ball_t)
                nbx = last_ball[0] + (bx - last_ball[0]) * 0.6
                nby = last_ball[1] + (by - last_ball[1]) * 0.6
                b_dist = math.hypot(nbx - last_ball[0], nby - last_ball[1])
                ball_speed_kmh = round(min(135.0, (b_dist / b_dt) * 3.6), 1)
                last_ball[0], last_ball[1] = nbx, nby
                last_ball_t = t_sec
            else:
                ball_speed_kmh = round(ball_speed_kmh * 0.75, 1)

            players_out = [
                {
                    "id": tr["id"],
                    "side": tr["side"],
                    "num": tr["num"],
                    "name": tr["name"],
                    "role": tr["role"],
                    "x": round(max(0.0, min(PITCH_L, tr["x"])), 2),
                    "y": round(max(0.0, min(PITCH_W, tr["y"])), 2),
                    "speed_kmh": float(tr.get("speed_kmh", 0.0)),
                }
                for tr in tracks.values()
            ]
            poss = "home"
            if players_out:
                nearest = min(players_out, key=lambda p: math.hypot(p["x"] - last_ball[0], p["y"] - last_ball[1]))
                poss = nearest["side"]

            keyframe = {
                "t": t_sec,
                "period": 1 if t_sec <= 2700 else 2,
                "ball_x": round(max(0.0, min(PITCH_L, last_ball[0])), 2),
                "ball_y": round(max(0.0, min(PITCH_W, last_ball[1])), 2),
                "ball_z": 0.0,
                "ball_speed_kmh": ball_speed_kmh,
                "possession": poss,
                "players": players_out,
            }
            pct = round(((frame_idx - start_frame) / max(1, end_frame - start_frame)) * 100.0, 1)
            emitted += 1
            yield {
                "type": "frame",
                "engine": engine_name,
                "frame_index": frame_idx,
                "progress_pct": min(100.0, pct),
                "duration_sec": round(duration_sec, 1),
                "area_label": detected_meta.get("area_label", ""),
                "pan_deg": detected_meta.get("pan_deg", 0),
                "tilt_deg": detected_meta.get("tilt_deg", 0.0),
                "grass_pct": detected_meta.get("grass_pct", 0.0),
                "keyframe": keyframe,
            }
            frame_idx += 1
    finally:
        cap.release()


def main() -> None:
    parser = argparse.ArgumentParser(description="PitchIQ Real-Time Broadcast Video -> 2D Pitch Extractor (BYOV)")
    parser.add_argument("--video", required=True, help="Path lokal file video (.mp4/.mkv/.mov) ATAU URL YouTube/video")
    parser.add_argument("--match-id", default="epl26-md16-ars-mun", help="ID match target (default: Arsenal 3-2 Man Utd 20 Des 2026)")
    parser.add_argument("--season", choices=["2025-26", "2026-27"], default="2026-27")
    parser.add_argument("--preset", choices=["auto", *CALIBRATION_PRESETS.keys()], default="auto")
    parser.add_argument("--home-color", default="#EF0107")
    parser.add_argument("--away-color", default="#2563EB")
    parser.add_argument("--start-sec", type=float, default=0.0)
    parser.add_argument("--end-sec", type=float, default=None)
    parser.add_argument("--fps", type=float, default=5.0)
    parser.add_argument("--model", default="yolov8n.pt")
    parser.add_argument("--no-stabilize", action="store_true")
    parser.add_argument("--attach", action="store_true", help="Langsung pasang keyframes AKTUAL ke Match Replay 2D & rebuild SQLite")
    parser.add_argument("--out", type=Path, default=Path("data/extracted_tracking.json"))
    args = parser.parse_args()

    video_arg = str(args.video).strip()
    if video_arg.startswith(("http://", "https://")):
        dl = download_video_from_url(video_arg, start_sec=args.start_sec or None, end_sec=args.end_sec)
        local_video = Path(dl["local_path"])
        run_start = 0.0 if dl.get("clipped") else args.start_sec
        run_end = None if dl.get("clipped") else args.end_sec
    else:
        local_video = Path(video_arg)
        run_start = args.start_sec
        run_end = args.end_sec

    home_lineup = None
    away_lineup = None
    try:
        from app.repository import get_repository

        detail = get_repository().get_match_detail(args.match_id, season=args.season)
        if detail and isinstance(detail.get("lineups"), dict):
            home_lineup = detail["lineups"].get("home")
            away_lineup = detail["lineups"].get("away")
    except Exception:
        pass

    keyframes: list[dict[str, Any]] = []
    engine = "unknown"
    for msg in extract_video_tracking_generator(
        video_path=local_video,
        preset=args.preset,
        home_color=args.home_color,
        away_color=args.away_color,
        start_sec=run_start,
        end_sec=run_end,
        target_fps=args.fps,
        model_path=args.model,
        stabilize=not args.no_stabilize,
        home_lineup=home_lineup,
        away_lineup=away_lineup,
    ):
        engine = msg["engine"]
        keyframes.append(msg["keyframe"])
        if len(keyframes) == 1 or len(keyframes) % 15 == 0:
            print(
                f"[{engine}] {msg.get('area_label', '')} · {len(keyframes)} keyframes "
                f"({msg['progress_pct']}%) t={msg['keyframe']['t']}s · ball={msg['keyframe'].get('ball_speed_kmh', 0)} km/h"
            )

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps({"match_id": args.match_id, "engine": engine, "keyframes": keyframes}, indent=2), encoding="utf-8")

    summary: dict[str, Any] = {"engine": engine, "frames_extracted": len(keyframes), "out": str(args.out)}
    if args.attach and len(keyframes) >= 2:
        summary["attached"] = attach_keyframes_to_match(
            args.match_id, keyframes, season=args.season, source_label=f"{engine} ({local_video.name})"
        )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
