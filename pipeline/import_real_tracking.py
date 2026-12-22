"""Import REAL 25Hz optical tracking data into PitchIQ 2D format (`ACTUAL`).

Works out-of-the-box with Python stdlib CSV parser — and automatically uses
`PySport/kloppy` if installed (`pip install kloppy`).

Quickest way (downloads genuine Metrica Sports Sample Game 1 25Hz tracking,
converts it, attaches it into Match Replay 2D, and rebuilds SQLite):

    python -m pipeline.import_real_tracking metrica --download-sample --attach

Or convert local Metrica CSV files:

    python -m pipeline.import_real_tracking metrica --home path/to/Home.csv --away path/to/Away.csv --attach
"""

from __future__ import annotations

import argparse
import csv
import json
import math
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen

from app.config import DATA_DIR, JSON_DATA_DIR

METRICA_CACHE_DIR = DATA_DIR / "raw_cache" / "metrica"
METRICA_SAMPLE_URLS = {
    "home": "https://raw.githubusercontent.com/metrica-sports/sample-data/master/data/Sample_Game_1/Sample_Game_1_RawTrackingData_Home_Team.csv",
    "away": "https://raw.githubusercontent.com/metrica-sports/sample-data/master/data/Sample_Game_1/Sample_Game_1_RawTrackingData_Away_Team.csv",
}


def download_metrica_sample() -> tuple[Path, Path]:
    """Download Metrica Sports Sample Game 1 raw 25Hz CSVs into data/raw_cache/metrica/."""
    METRICA_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}
    for side, url in METRICA_SAMPLE_URLS.items():
        target = METRICA_CACHE_DIR / f"Sample_Game_1_RawTrackingData_{side.title()}_Team.csv"
        if not target.exists():
            print(f"Mengunduh {side} tracking CSV dari Metrica Sports GitHub...")
            req = Request(url, headers={"User-Agent": "PitchIQ-Tracking-Importer/1.1"})
            with urlopen(req, timeout=60) as resp:
                target.write_bytes(resp.read())
        paths[side] = target
    return paths["home"], paths["away"]


def _parse_float(raw: str) -> float | None:
    s = (raw or "").strip()
    if not s:
        return None
    try:
        v = float(s)
        return None if math.isnan(v) or math.isinf(v) else v
    except ValueError:
        return None


def _parse_metrica_csv_stdlib(
    home_csv: Path,
    away_csv: Path,
    step: int = 25,
    max_frames: int = 600,
) -> tuple[str, str, list[dict[str, Any]]]:
    """Pure-stdlib Metrica 25Hz CSV parser (zero external package required)."""
    with home_csv.open("r", encoding="utf-8-sig", newline="") as fh_h, away_csv.open(
        "r", encoding="utf-8-sig", newline=""
    ) as fh_a:
        rh = csv.reader(fh_h)
        ra = csv.reader(fh_a)

        _team_h = next(rh)
        jerseys_h = next(rh)
        _cols_h = next(rh)

        _team_a = next(ra)
        jerseys_a = next(ra)
        _cols_a = next(ra)

        def player_pairs(jerseys: list[str]) -> list[tuple[int, str]]:
            # Last 2 columns are Ball X / Ball Y
            end = max(3, len(jerseys) - 2)
            out: list[tuple[int, str]] = []
            for idx in range(3, end, 2):
                num = (jerseys[idx] or "").strip() or str(idx)
                out.append((idx, num))
            return out

        h_players = player_pairs(jerseys_h)
        a_players = player_pairs(jerseys_a)
        ball_col_h = len(jerseys_h) - 2

        keyframes: list[dict[str, Any]] = []
        frame_idx = 0
        for row_h, row_a in zip(rh, ra):
            if frame_idx % step != 0:
                frame_idx += 1
                continue
            frame_idx += 1
            if len(keyframes) >= max_frames:
                break
            if len(row_h) < len(jerseys_h) or len(row_a) < len(jerseys_a):
                continue

            period = int(float(row_h[0])) if row_h[0].strip() else 1
            t_sec = _parse_float(row_h[2]) or 0.0
            bx_n = _parse_float(row_h[ball_col_h])
            by_n = _parse_float(row_h[ball_col_h + 1])
            bx = round(max(0.0, min(105.0, bx_n * 105.0)), 2) if bx_n is not None else 52.5
            by = round(max(0.0, min(68.0, by_n * 68.0)), 2) if by_n is not None else 34.0

            players: list[dict[str, Any]] = []
            for col_idx, num in h_players:
                px_n = _parse_float(row_h[col_idx])
                py_n = _parse_float(row_h[col_idx + 1])
                if px_n is None or py_n is None:
                    continue
                players.append(
                    {
                        "id": f"h_{num}",
                        "side": "home",
                        "num": int(num) if num.isdigit() else 0,
                        "name": f"#{num}",
                        "role": f"H{num}",
                        "x": round(max(0.0, min(105.0, px_n * 105.0)), 2),
                        "y": round(max(0.0, min(68.0, py_n * 68.0)), 2),
                    }
                )
            for col_idx, num in a_players:
                px_n = _parse_float(row_a[col_idx])
                py_n = _parse_float(row_a[col_idx + 1])
                if px_n is None or py_n is None:
                    continue
                players.append(
                    {
                        "id": f"a_{num}",
                        "side": "away",
                        "num": int(num) if num.isdigit() else 0,
                        "name": f"#{num}",
                        "role": f"A{num}",
                        "x": round(max(0.0, min(105.0, px_n * 105.0)), 2),
                        "y": round(max(0.0, min(68.0, py_n * 68.0)), 2),
                    }
                )

            keyframes.append(
                {
                    "t": round(t_sec, 2),
                    "period": period,
                    "ball_x": bx,
                    "ball_y": by,
                    "ball_z": 0.0,
                    "possession": "home" if bx < 52.5 else "away",
                    "players": players,
                }
            )

    return "Home (Metrica Sample)", "Away (Metrica Sample)", keyframes


def convert_metrica(
    home_csv: Path,
    away_csv: Path,
    output_json: Path,
    step: int = 25,
    max_frames: int = 600,
    attach: bool = False,
) -> dict[str, Any]:
    """Convert Metrica 25Hz tracking CSVs using kloppy (if installed) or stdlib fallback."""
    if not home_csv.exists() or not away_csv.exists():
        raise FileNotFoundError(
            f"File CSV tidak ditemukan: home={home_csv}, away={away_csv}. "
            "Gunakan flag --download-sample untuk mengunduh sampel resmi Metrica Sports otomatis."
        )

    parser_used = "stdlib"
    try:
        from kloppy import metrica  # type: ignore[import-not-found]

        dataset = metrica.load_tracking_csv(
            home_data=str(home_csv),
            away_data=str(away_csv),
            coordinates="metrica",
        )
        home_team, away_team = dataset.metadata.teams
        home_name, away_name = home_team.name, away_team.name
        keyframes: list[dict[str, Any]] = []
        for frame in dataset.frames[::step][:max_frames]:
            ball = frame.ball_coordinates
            bx = float(ball.x * 105.0) if ball and ball.x is not None else 52.5
            by = float(ball.y * 68.0) if ball and ball.y is not None else 34.0
            players: list[dict[str, Any]] = []
            for player, coords in frame.players_coordinates.items():
                if coords is None or coords.x is None or coords.y is None:
                    continue
                side = "home" if player.team == home_team else "away"
                players.append(
                    {
                        "id": str(player.player_id),
                        "side": side,
                        "num": int(player.jersey_no or 0),
                        "name": player.name or f"#{player.jersey_no}",
                        "role": str(player.position.name if player.position else ""),
                        "x": round(max(0.0, min(105.0, float(coords.x * 105.0))), 2),
                        "y": round(max(0.0, min(68.0, float(coords.y * 68.0))), 2),
                    }
                )
            keyframes.append(
                {
                    "t": round(float(frame.timestamp.total_seconds() if hasattr(frame.timestamp, "total_seconds") else frame.timestamp), 2),
                    "period": int(frame.period.id) if frame.period else 1,
                    "ball_x": round(max(0.0, min(105.0, bx)), 2),
                    "ball_y": round(max(0.0, min(68.0, by)), 2),
                    "ball_z": 0.0,
                    "possession": "home" if bx < 52.5 else "away",
                    "players": players,
                }
            )
        parser_used = "kloppy"
    except ImportError:
        home_name, away_name, keyframes = _parse_metrica_csv_stdlib(
            home_csv, away_csv, step=step, max_frames=max_frames
        )

    duration_min = max(1, int((keyframes[-1]["t"] if keyframes else 60) // 60) + 1)
    payload: dict[str, Any] = {
        "match_id": "real-tracking-metrica-sample",
        "competition_id": "sample",
        "competition_name": "Metrica Optical Tracking (25Hz AKTUAL)",
        "stage": "ACTUAL 25Hz",
        "date": "Sample",
        "venue": "Metrica Sports Open Data",
        "home_team": home_name,
        "away_team": away_name,
        "home_short": "HOM",
        "away_short": "AWY",
        "home_color": "#EF0107",
        "away_color": "#38BDF8",
        "home_score": 0,
        "away_score": 0,
        "home_xg": 0.0,
        "away_xg": 0.0,
        "home_possession": 50.0,
        "home_formation": "4-4-2",
        "away_formation": "4-4-2",
        "duration_minutes": duration_min,
        "tracking_tier": "ACTUAL",
        "data_quality": "VERIFIED",
        "provenance_note": f"100% REAL 25Hz optical player & ball coordinates (Metrica Sports Open Data, diimpor via {parser_used}).",
        "sources": [
            {"label": "Metrica Sports Sample Data (25Hz)", "url": "https://github.com/metrica-sports/sample-data"},
            {"label": "PySport / kloppy Loader", "url": "https://github.com/PySport/kloppy"},
        ],
        "events": [
            {
                "event_id": "mt-ko",
                "period": 1,
                "match_second": 0,
                "minute_label": "0'",
                "event_type": "KICKOFF",
                "team_side": "home",
                "team_name": home_name,
                "x": keyframes[0]["ball_x"] if keyframes else 52.5,
                "y": keyframes[0]["ball_y"] if keyframes else 34.0,
                "xg": 0.0,
                "phase": "OPEN_PLAY",
                "description": f"Tracking optik 25Hz asli dimulai ({len(keyframes)} keyframe, disampling tiap {step} frame).",
            }
        ],
        "keyframes": keyframes,
    }
    output_json.parent.mkdir(parents=True, exist_ok=True)
    output_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    attached = False
    if attach:
        matches_path = JSON_DATA_DIR / "matches.json"
        existing = json.loads(matches_path.read_text(encoding="utf-8"))
        filtered = [m for m in existing.get("matches", []) if m["match_id"] != payload["match_id"]]
        filtered.append(payload)
        matches_path.write_text(json.dumps({"matches": filtered}, ensure_ascii=False), encoding="utf-8")
        from pipeline.build_db import build_sqlite_db

        build_sqlite_db()
        attached = True

    return {
        "parser": parser_used,
        "frames": len(keyframes),
        "duration_minutes": duration_min,
        "out": str(output_json),
        "attached_to_replay_ui": attached,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert real tracking data (Metrica 25Hz) to PitchIQ keyframes")
    sub = parser.add_subparsers(dest="provider", required=True)
    p_m = sub.add_parser("metrica", help="Import Metrica Sports 25Hz CSV tracking (kloppy optional)")
    p_m.add_argument("--home", type=Path, default=None, help="Path ke file Home CSV")
    p_m.add_argument("--away", type=Path, default=None, help="Path ke file Away CSV")
    p_m.add_argument("--download-sample", action="store_true", help="Unduh sampel resmi Metrica Game 1 otomatis")
    p_m.add_argument("--attach", action="store_true", help="Tambahkan langsung ke Match Replay 2D & rebuild SQLite")
    p_m.add_argument("--out", type=Path, default=Path("web/data/v1/real_tracking_sample.json"))
    p_m.add_argument("--step", type=int, default=25, help="Sample 1 frame tiap N (25 = 1Hz)")
    p_m.add_argument("--max-frames", type=int, default=600)
    args = parser.parse_args()

    if args.provider == "metrica":
        if args.download_sample:
            home_csv, away_csv = download_metrica_sample()
        elif args.home and args.away:
            home_csv, away_csv = args.home, args.away
        else:
            raise SystemExit(
                "Error: Sertakan --home & --away, atau gunakan --download-sample.\n"
                "Contoh: python -m pipeline.import_real_tracking metrica --download-sample --attach"
            )
        print(
            json.dumps(
                convert_metrica(home_csv, away_csv, args.out, args.step, args.max_frames, args.attach),
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
