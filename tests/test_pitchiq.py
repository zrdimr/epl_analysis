"""Automated integrity, repository, and FastAPI endpoint tests for PitchIQ 25/26."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.config import JSON_DATA_DIR
from app.repository import PitchIQRepository
from pipeline.build_db import REQUIRED_SLICES, build_sqlite_db, validate_slices


def _load_all(season: str = "2025-26") -> dict:
    base = JSON_DATA_DIR if season == "2025-26" else JSON_DATA_DIR / season
    return {
        key: json.loads((base / f"{key}.json").read_text(encoding="utf-8"))
        for key in REQUIRED_SLICES
    }


def test_required_json_slices_validate_cleanly() -> None:
    slices = _load_all()
    stats = validate_slices(slices)
    assert stats["epl_teams"] == 20
    assert stats["ucl_teams"] == 36
    assert stats["matches"] >= 10
    assert stats["players"] >= 35


def test_arsenal_four_competition_totals_match() -> None:
    slices = _load_all()
    ars = slices["arsenal"]
    comp = slices["competitions"]
    epl_ars = next(r for r in comp["epl_standings"] if r["team_id"] == "arsenal")
    assert epl_ars["points"] == 85
    assert epl_ars["rank"] == 1

    # 38 EPL + 15 UCL + 6 EFL + 4 FA = 63 matches
    assert ars["all_competitions_summary"]["played"] == 63
    assert sum(m["matches"] for m in ars["monthly_load_arc"]) == 63
    # 71 EPL + 30 UCL + 9 EFL + 11 FA = 121 goals
    assert ars["all_competitions_summary"]["goals_for"] == 121
    # 27 + 7 + 5 + 4 = 43 conceded
    assert ars["all_competitions_summary"]["goals_against"] == 43


def test_forensics_goal_anatomy_totals_sum_to_121() -> None:
    forensics = _load_all()["forensics"]
    ga = forensics["goal_anatomy"]
    assert sum(p["scored"] for p in ga["arsenal_goals_by_phase"]) == 121
    assert sum(z["goals"] for z in ga["goals_by_assist_zone"]) == 121
    assert sum(b["scored"] for b in ga["time_band_profile"]) == 121
    assert sum(b["conceded"] for b in ga["time_band_profile"]) == 43


def test_all_eight_arsenal_losses_have_autopsy_and_valid_bounds() -> None:
    matches = _load_all()["matches"]["matches"]
    curated_losses = [
        m for m in matches
        if m.get("arsenal_result") == "L" and not str(m.get("match_id", "")).startswith("of-")
    ]
    assert len(curated_losses) == 8
    for m in curated_losses:
        assert m["autopsy"] is not None
        assert 0 <= m["autopsy"]["turning_point_second"] <= m["duration_minutes"] * 60


def test_season_2627_slices_and_totals() -> None:
    slices = _load_all("2026-27")
    stats = validate_slices(slices, season="2026-27")
    assert stats["epl_teams"] == 20
    assert stats["ucl_teams"] >= 18
    assert stats["matches"] >= 4

    ars = slices["arsenal"]
    comp = slices["competitions"]
    epl_ars = next(r for r in comp["epl_standings"] if r["team_id"] == "arsenal")
    assert epl_ars["rank"] == 1
    assert epl_ars["points"] == 37
    assert epl_ars["gf"] == 28 and epl_ars["ga"] == 14

    ucl_ars = next(r for r in comp["ucl_standings"] if r["team_id"] == "arsenal")
    assert ucl_ars["rank"] == 9
    assert ucl_ars["points"] == 11

    # 1 CS + 16 EPL + 6 UCL + 2 EFL = 25 matches, 47 GF, 25 GA
    assert ars["all_competitions_summary"]["played"] == 25
    assert sum(m["matches"] for m in ars["monthly_load_arc"]) == 25
    assert ars["all_competitions_summary"]["goals_for"] == 47
    assert ars["all_competitions_summary"]["goals_against"] == 25

    ga = slices["forensics"]["goal_anatomy"]
    assert sum(p["scored"] for p in ga["arsenal_goals_by_phase"]) == 47
    assert sum(p["conceded"] for p in ga["arsenal_goals_by_phase"]) == 25
    assert sum(z["goals"] for z in ga["goals_by_assist_zone"]) == 47
    assert sum(b["scored"] for b in ga["time_band_profile"]) == 47
    assert sum(b["conceded"] for b in ga["time_band_profile"]) == 25


def test_sqlite_build_and_repository_queries(tmp_path: Path) -> None:
    db_file = tmp_path / "test_pitchiq.db"
    stats = build_sqlite_db(JSON_DATA_DIR, db_file)
    assert db_file.exists()
    assert stats["epl_teams"] == 20
    assert "2026-27" in stats["seasons"]

    repo = PitchIQRepository(db_path=db_file, json_dir=JSON_DATA_DIR)
    assert repo.storage_mode == "sqlite"

    fw = repo.query_players(position="FW", sort_by="goals", sort_dir="desc")
    assert fw["total"] > 0
    assert fw["players"][0]["display_name"] in {"Erling Haaland", "Igor Thiago", "Viktor Gyökeres"}

    ars_losses = [
        m for m in repo.get_matches(loss_only=True)
        if not str(m.get("match_id", "")).startswith("of-")
    ]
    assert len(ars_losses) == 8

    ars_losses_2627 = [
        m for m in repo.get_matches(loss_only=True, season="2026-27")
        if not str(m.get("match_id", "")).startswith("of-")
    ]
    assert len(ars_losses_2627) == 3

    cmp = repo.compare_players(["pl_viktor-gyokeres", "pl_erling-haaland"])
    assert len(cmp) == 2

    detail = repo.get_match_detail("epl26-md16-ars-mun", season="2026-27")
    assert detail is not None
    assert detail["home_score"] == 3 and detail["away_score"] == 2


def test_pydantic_schemas_validate_all_seasons() -> None:
    pytest.importorskip("pydantic")
    from app.schemas import (
        Competition,
        HighlightItem,
        MatchDetail,
        PlayerRecord,
        RepoReference,
        StandingRow,
    )

    for season in ("2025-26", "2026-27"):
        slices = _load_all(season)
        for comp in slices["competitions"]["competitions"]:
            Competition.model_validate(comp)
        for row in slices["competitions"]["epl_standings"] + slices["competitions"]["ucl_standings"]:
            StandingRow.model_validate(row)
        for pl in slices["players"]["players"]:
            PlayerRecord.model_validate(pl)
        for hl in slices["highlights_repos"]["highlights"]:
            HighlightItem.model_validate(hl)
        for rp in slices["highlights_repos"]["repos"]:
            RepoReference.model_validate(rp)
        for m in slices["matches"]["matches"]:
            if not str(m.get("match_id", "")).startswith("of-"):
                MatchDetail.model_validate(m)


def test_curated_match_events_and_hincapie_goal_precision() -> None:
    matches_2627 = {
        m["match_id"]: m
        for m in _load_all("2026-27")["matches"]["matches"]
    }
    for mid, expected_goals in (
        ("epl26-md16-ars-mun", (3, 2)),
        ("ucl26-md6-ars-rma", (2, 4)),
        ("epl26-bha-ars", (3, 0)),
        ("cs26-ars-mci", (3, 0)),
    ):
        m = matches_2627[mid]
        evs = m["events"]
        assert [e["match_second"] for e in evs] == sorted(e["match_second"] for e in evs)
        assert len({e["event_id"] for e in evs}) == len(evs)
        hg = sum(1 for e in evs if e["event_type"] == "GOAL" and e["team_side"] == "home")
        ag = sum(1 for e in evs if e["event_type"] == "GOAL" and e["team_side"] == "away")
        assert (hg, ag) == expected_goals

    # Verify Piero Hincapié's 32' diving header from Ben White's right-flank cross near penalty spot
    ars_mun = matches_2627["epl26-md16-ars-mun"]
    hincapie = next(e for e in ars_mun["events"] if e["event_id"] == "am3")
    assert hincapie["phase"] == "OPEN_PLAY"
    assert hincapie["shot_type"] == "HEADER"
    assert hincapie["assist_name"] == "White"
    assert hincapie["assist_y"] >= 50.0  # Right flank delivery
    assert 91.0 <= hincapie["x"] <= 96.0 and 29.0 <= hincapie["y"] <= 39.0


def test_fastapi_endpoints() -> None:
    import importlib.util

    pytest.importorskip("fastapi")
    if importlib.util.find_spec("httpx2") is None and importlib.util.find_spec("httpx") is None:
        pytest.skip("Requires httpx2 (or legacy httpx) for FastAPI TestClient")
    from fastapi.testclient import TestClient
    from app.main import app

    client = TestClient(app)
    r_health = client.get("/api/v1/health")
    assert r_health.status_code == 200
    assert r_health.json()["status"] == "ok"
    assert "2026-27" in r_health.json()["available_seasons"]
    assert "Content-Security-Policy" in r_health.headers
    assert r_health.headers["X-Content-Type-Options"] == "nosniff"

    r_fav = client.get("/favicon.ico")
    assert r_fav.status_code == 200
    assert "svg" in r_fav.headers["content-type"]

    r_epl = client.get("/api/v1/competitions/epl/standings?season=2025-26")
    assert r_epl.status_code == 200
    assert len(r_epl.json()["standings"]) == 20

    r_epl26 = client.get("/api/v1/competitions/epl/standings?season=2026-27")
    assert r_epl26.status_code == 200
    assert r_epl26.json()["standings"][0]["points"] == 37

    r_ucl = client.get("/api/v1/competitions/ucl/standings?season=2025-26")
    assert r_ucl.status_code == 200
    assert len(r_ucl.json()["standings"]) == 36

    for endpoint in (
        "/api/v1/overview?season=2026-27",
        "/api/v1/arsenal/war-room?season=2026-27",
        "/api/v1/forensics?season=2026-27",
        "/api/v1/matches?season=2026-27",
        "/api/v1/matches/epl26-md16-ars-mun?season=2026-27",
        "/api/v1/players?season=2026-27&position=FW",
        "/api/v1/players/compare?ids=pl_kai-havertz,pl_erling-haaland&season=2026-27",
        "/api/v1/highlights?season=2026-27",
        "/api/v1/repos?season=2026-27",
        "/api/v1/methodology?season=2026-27",
    ):
        resp = client.get(endpoint, headers={"Accept-Encoding": "gzip"})
        assert resp.status_code == 200, f"Failed {endpoint}: {resp.status_code}"

    r_bad = client.get("/api/v1/overview?season=1999-00")
    assert r_bad.status_code == 400

    r_missing = client.get("/api/v1/matches/non-existent-id")
    assert r_missing.status_code == 404

    r_caps = client.get("/api/v1/video-tracker/capabilities")
    assert r_caps.status_code == 200
    caps = r_caps.json()
    assert caps["case_study_default"]["match_id"] == "epl26-md16-ars-mun"
    assert "auto" in caps["presets"] and "right_box" in caps["presets"]
    assert "yt_dlp" in caps

    r_cache = client.get("/api/v1/video-tracker/cache")
    assert r_cache.status_code == 200
    assert "videos" in r_cache.json()

    # Path traversal & SSRF protection checks
    assert client.get("/api/v1/video-tracker/media/invalid_name.mp4").status_code == 400
    assert client.post(
        "/api/v1/video-tracker/fetch-url",
        json={"url": "http://127.0.0.1:8000/secret.mp4"},
    ).status_code == 400
    assert client.post(
        "/api/v1/video-tracker/fetch-url",
        json={"url": "file:///etc/passwd"},
    ).status_code == 400

    # Reject invalid attach payload (< 2 keyframes -> 422 validation error)
    r_bad_attach = client.post(
        "/api/v1/video-tracker/attach",
        json={"match_id": "epl26-md16-ars-mun", "season": "2026-27", "keyframes": []},
    )
    assert r_bad_attach.status_code == 422
    assert "youtube-nocookie.com" in r_health.headers["Content-Security-Policy"]
