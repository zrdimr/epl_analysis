"""FastAPI entrypoint for PitchIQ 25/26 Football Analytics Studio."""

from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from app.config import (
    ALLOWED_ORIGINS,
    APP_NAME,
    APP_VERSION,
    AVAILABLE_SEASONS,
    DATASET_VERSION,
    DEFAULT_SEASON,
    WEB_DIR,
)
from app.repository import PitchIQRepository, normalize_season
from app.schemas import AttachTrackingPayload, FetchVideoUrlPayload
from pipeline.video_tracker import (
    SAFE_MEDIA_NAME_RE,
    VIDEO_CACHE_DIR,
    attach_keyframes_to_match,
    download_video_from_url,
    extract_video_tracking_generator,
    get_cv_capabilities,
    list_cached_videos,
)

repo = PitchIQRepository()

app = FastAPI(
    title=f"{APP_NAME} API",
    version=APP_VERSION,
    description=(
        "REST API analisis sepak bola modern multi-musim (2025/26 Final & 2026/27 LIVE): "
        "EPL, UEFA Champions League, dan bedah menyeluruh Arsenal FC semua kompetisi."
    ),
)

app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

FAVICON_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
    '<stop offset="0%" stop-color="#ef0107"/><stop offset="100%" stop-color="#8b0004"/>'
    '</linearGradient></defs>'
    '<rect width="64" height="64" rx="16" fill="url(#g)"/>'
    '<text x="32" y="41" text-anchor="middle" fill="#ffffff" '
    'font-family="system-ui,sans-serif" font-weight="800" font-size="26">PQ</text>'
    "</svg>"
)

APP_CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com data:; "
    "img-src 'self' data: blob:; "
    "media-src 'self' data: blob: https: http:; "
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com; "
    "connect-src 'self' ws: wss:; "
    "frame-ancestors 'self'"
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    path = request.url.path
    if not path.startswith(("/docs", "/redoc", "/openapi.json")):
        response.headers["Content-Security-Policy"] = APP_CSP
    if path.startswith("/api/"):
        response.headers["Cache-Control"] = "public, max-age=60"
    elif path == "/":
        response.headers["Cache-Control"] = "no-cache"
    return response


@app.get("/favicon.ico", include_in_schema=False)
def favicon() -> Response:
    return Response(
        content=FAVICON_SVG,
        media_type="image/svg+xml",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/api/v1/health")
def health() -> dict[str, object]:
    return {
        "status": "ok",
        "app": APP_NAME,
        "version": APP_VERSION,
        "dataset_version": DATASET_VERSION,
        "default_season": DEFAULT_SEASON,
        "available_seasons": list(AVAILABLE_SEASONS),
        "storage_mode": repo.storage_mode,
    }


@app.get("/api/v1/overview")
def overview(season: str = Query(default=DEFAULT_SEASON)) -> dict[str, object]:
    return repo.get_overview(season=season)


@app.get("/api/v1/competitions")
def list_competitions(season: str = Query(default=DEFAULT_SEASON)) -> dict[str, object]:
    return {"season": season, "competitions": repo.get_competitions(season=season)}


@app.get("/api/v1/competitions/ucl/knockout")
def ucl_knockout(season: str = Query(default=DEFAULT_SEASON)) -> dict[str, object]:
    return {"season": season, "knockout": repo.get_ucl_knockout(season=season)}


@app.get("/api/v1/competitions/{comp_id}/standings")
def competition_standings(
    comp_id: str,
    season: str = Query(default=DEFAULT_SEASON),
) -> dict[str, object]:
    data = repo.get_standings(comp_id, season=season)
    if data.get("competition") is None:
        raise HTTPException(status_code=404, detail=f"Kompetisi '{comp_id}' tidak ditemukan pada musim {season}.")
    return data


@app.get("/api/v1/arsenal/war-room")
def arsenal_war_room(season: str = Query(default=DEFAULT_SEASON)) -> dict[str, object]:
    return repo.get_arsenal_war_room(season=season)


@app.get("/api/v1/forensics")
def forensics(season: str = Query(default=DEFAULT_SEASON)) -> dict[str, object]:
    return repo.get_forensics(season=season)


@app.get("/api/v1/matches")
def list_matches(
    competition: Optional[str] = Query(default="all"),
    team: Optional[str] = Query(default=None),
    result: Optional[str] = Query(default="all"),
    loss_only: bool = Query(default=False),
    season: str = Query(default=DEFAULT_SEASON),
) -> dict[str, object]:
    return {
        "season": season,
        "matches": repo.get_matches(
            competition=competition,
            team=team,
            result=result,
            loss_only=loss_only,
            season=season,
        ),
    }


@app.get("/api/v1/matches/{match_id}")
def get_match(
    match_id: str,
    season: str = Query(default=DEFAULT_SEASON),
) -> dict[str, object]:
    match = repo.get_match_detail(match_id, season=season)
    if match is None:
        raise HTTPException(status_code=404, detail=f"Pertandingan '{match_id}' tidak ditemukan.")
    return match


@app.get("/api/v1/players/compare")
def compare_players(
    ids: str = Query(default=""),
    season: str = Query(default=DEFAULT_SEASON),
) -> dict[str, object]:
    id_list = [i.strip() for i in ids.split(",") if i.strip()]
    if not id_list:
        return {"players": []}
    return {"players": repo.compare_players(id_list, season=season)}


@app.get("/api/v1/players")
def list_players(
    competition: Optional[str] = Query(default="all"),
    team: Optional[str] = Query(default=None),
    position: Optional[str] = Query(default="ALL"),
    min_minutes: int = Query(default=0, ge=0, le=6000),
    q: Optional[str] = Query(default=None),
    sort_by: str = Query(default="rating_index"),
    sort_dir: str = Query(default="desc"),
    arsenal_first: bool = Query(default=False),
    limit: int = Query(default=2000, ge=1, le=5000),
    season: str = Query(default=DEFAULT_SEASON),
) -> dict[str, object]:
    return repo.query_players(
        competition=competition,
        team=team,
        position=position,
        min_minutes=min_minutes,
        search=q,
        sort_by=sort_by,
        sort_dir=sort_dir,
        arsenal_first=arsenal_first,
        limit=limit,
        season=season,
    )


@app.get("/api/v1/players/{player_id}")
def get_player(
    player_id: str,
    season: str = Query(default=DEFAULT_SEASON),
) -> dict[str, object]:
    player = repo.get_player_by_id(player_id, season=season)
    if player is None:
        raise HTTPException(status_code=404, detail=f"Pemain '{player_id}' tidak ditemukan.")
    return player


@app.get("/api/v1/highlights")
def list_highlights(season: str = Query(default=DEFAULT_SEASON)) -> dict[str, object]:
    data = repo.get_highlights_and_repos(season=season)
    return {"season": season, "highlights": data.get("highlights", [])}


@app.get("/api/v1/repos")
def list_repos(season: str = Query(default=DEFAULT_SEASON)) -> dict[str, object]:
    data = repo.get_highlights_and_repos(season=season)
    return {"repos": data.get("repos", [])}


@app.get("/api/v1/methodology")
def methodology(season: str = Query(default=DEFAULT_SEASON)) -> dict[str, object]:
    data = repo.get_highlights_and_repos(season=season)
    return {
        "season": season,
        "dataset_version": DATASET_VERSION,
        "provenance_tiers": data.get("provenance_tiers", []),
        "kpi_glossary": data.get("kpi_glossary", []),
        "limitations": data.get("limitations", []),
    }


@app.get("/api/v1/video-tracker/capabilities")
def video_tracker_capabilities() -> dict[str, object]:
    return get_cv_capabilities()


@app.get("/api/v1/video-tracker/cache")
def video_tracker_cache() -> dict[str, object]:
    return {"videos": list_cached_videos()}


@app.post("/api/v1/video-tracker/fetch-url")
def video_tracker_fetch_url(payload: FetchVideoUrlPayload) -> dict[str, object]:
    import re

    try:
        return download_video_from_url(
            url=payload.url,
            start_sec=payload.start_sec,
            end_sec=payload.end_sec,
            max_height=payload.max_height,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        clean = re.sub(r"\x1b\[[0-9;]*m", "", str(exc)).strip()
        raise HTTPException(status_code=503, detail=clean) from exc
    except Exception as exc:
        clean = re.sub(r"\x1b\[[0-9;]*m", "", str(exc)).strip()
        raise HTTPException(status_code=502, detail=f"Gagal mengunduh video dari URL: {clean}") from exc


@app.get("/api/v1/video-tracker/media/{filename}", include_in_schema=False)
def video_tracker_media(filename: str) -> FileResponse:
    if not SAFE_MEDIA_NAME_RE.match(filename):
        raise HTTPException(status_code=400, detail="Nama file media tidak valid.")
    target = (VIDEO_CACHE_DIR / filename).resolve()
    if not target.exists() or target.parent != VIDEO_CACHE_DIR.resolve():
        raise HTTPException(status_code=404, detail="File video cache tidak ditemukan.")
    ext = target.suffix.lower()
    mime = "video/webm" if ext == ".webm" else "video/quicktime" if ext == ".mov" else "video/mp4"
    return FileResponse(target, media_type=mime)


@app.post("/api/v1/video-tracker/attach")
def video_tracker_attach(payload: AttachTrackingPayload) -> dict[str, object]:
    norm_season = normalize_season(payload.season)
    try:
        return attach_keyframes_to_match(
            match_id=payload.match_id,
            keyframes=[kf.model_dump() for kf in payload.keyframes],
            season=norm_season,
            source_label=payload.source_label,
            match_meta=payload.match_meta,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.websocket("/ws/video-tracker")
async def ws_video_tracker(websocket: WebSocket) -> None:
    """Stream real-time YOLOv8/OpenCV extracted 2D pitch frames from a local video file."""
    await websocket.accept()
    try:
        cfg = await websocket.receive_json()
        video_path = str(cfg.get("video_path", "")).strip()
        match_id = str(cfg.get("match_id", "epl26-md16-ars-mun"))
        season = normalize_season(cfg.get("season", "2026-27"))
        attach = bool(cfg.get("attach", False))

        detail = repo.get_match_detail(match_id, season=season) or {}
        lineups = detail.get("lineups") or {}
        keyframes: list[dict[str, object]] = []
        engine_used = "opencv"

        gen = extract_video_tracking_generator(
            video_path=video_path,
            preset=str(cfg.get("preset", "auto")),
            src_points=cfg.get("src_points"),
            dst_points=cfg.get("dst_points"),
            home_color=str(cfg.get("home_color", detail.get("home_color", "#EF0107"))),
            away_color=str(cfg.get("away_color", detail.get("away_color", "#2563EB"))),
            start_sec=float(cfg.get("start_sec", 0.0)),
            end_sec=float(cfg["end_sec"]) if cfg.get("end_sec") not in (None, "") else None,
            target_fps=float(cfg.get("target_fps", 5.0)),
            stabilize=bool(cfg.get("stabilize", True)),
            home_lineup=lineups.get("home"),
            away_lineup=lineups.get("away"),
        )

        for msg in gen:
            engine_used = str(msg["engine"])
            keyframes.append(msg["keyframe"])
            await websocket.send_json(msg)
            await asyncio.sleep(0.001)

        attached_info = None
        if attach and len(keyframes) >= 2:
            attached_info = attach_keyframes_to_match(
                match_id=match_id,
                keyframes=keyframes,  # type: ignore[arg-type]
                season=season,
                source_label=f"{engine_used} ({video_path.split('/')[-1].split(chr(92))[-1]})",
            )
        await websocket.send_json(
            {
                "type": "done",
                "engine": engine_used,
                "frames_extracted": len(keyframes),
                "attached": attached_info,
            }
        )
    except WebSocketDisconnect:
        return
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "detail": str(exc)})
        except Exception:
            pass
    finally:
        try:
            await websocket.close()
        except Exception:
            pass


@app.exception_handler(ValueError)
async def value_error_handler(_request: Request, exc: ValueError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"detail": str(exc)})


@app.exception_handler(FileNotFoundError)
async def file_not_found_handler(_request: Request, exc: FileNotFoundError) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(exc)})


# Mount Vanilla JS static frontend at root (after /api routes so API takes precedence)
if WEB_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")
    app.mount("/css", StaticFiles(directory=str(WEB_DIR / "css")), name="css")
    app.mount("/js", StaticFiles(directory=str(WEB_DIR / "js")), name="js")
    app.mount("/data", StaticFiles(directory=str(WEB_DIR / "data")), name="data")

    @app.get("/", include_in_schema=False)
    def serve_index() -> FileResponse:
        return FileResponse(WEB_DIR / "index.html")
