"""Validate multi-season JSON artifacts and build read-optimized SQLite DB (stdlib only)."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from app.config import AVAILABLE_SEASONS, DATA_DIR, DB_PATH, JSON_DATA_DIR

REQUIRED_SLICES = (
    "overview",
    "competitions",
    "arsenal",
    "forensics",
    "matches",
    "players",
    "highlights_repos",
)

SEASON_RULES: dict[str, dict[str, int]] = {
    "2025-26": {"epl_teams": 20, "epl_played": 38, "ucl_min_teams": 36, "ucl_played": 8, "min_matches": 8},
    "2026-27": {"epl_teams": 20, "epl_played": 16, "ucl_min_teams": 18, "ucl_played": 6, "min_matches": 4},
}


def _load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def validate_slices(slices: dict[str, Any], season: str = "2025-26") -> dict[str, int]:
    """Run mathematical and referential integrity checks for a season slice set."""
    rules = SEASON_RULES[season]
    comp = slices["competitions"]
    epl = comp["epl_standings"]
    ucl = comp["ucl_standings"]

    assert len(epl) == rules["epl_teams"], f"{season}: Expected {rules['epl_teams']} EPL teams, got {len(epl)}"
    assert len(ucl) >= rules["ucl_min_teams"], f"{season}: Expected >= {rules['ucl_min_teams']} UCL teams, got {len(ucl)}"

    for league_name, rows, expected_played in (
        ("EPL", epl, rules["epl_played"]),
        ("UCL", ucl, rules["ucl_played"]),
    ):
        for r in rows:
            assert r["played"] == expected_played, (
                f"{season} {league_name} {r['team_name']}: played={r['played']} != {expected_played}"
            )
            assert r["won"] + r["drawn"] + r["lost"] == r["played"], (
                f"{season} {league_name} {r['team_name']}: W+D+L != P"
            )
            assert r["gf"] - r["ga"] == r["gd"], (
                f"{season} {league_name} {r['team_name']}: GF-GA != GD"
            )
            assert r["won"] * 3 + r["drawn"] == r["points"], (
                f"{season} {league_name} {r['team_name']}: 3W+D != Pts"
            )

    players = slices["players"]["players"]
    assert len(players) > 0, f"{season}: Players dataset must not be empty"
    for p in players:
        assert p["primary_position"] in {"GK", "DF", "MF", "FW"}
        assert p["starts"] <= p["appearances"]
        assert p["minutes"] >= 0

    matches = slices["matches"]["matches"]
    assert len(matches) >= rules["min_matches"], f"{season}: Not enough match replays"
    for m in matches:
        seen_eids: set[str] = set()
        prev_sec = -1.0
        for ev in m.get("events", []):
            eid = ev["event_id"]
            assert eid not in seen_eids, f"{season}: Duplicate event_id {eid} in {m['match_id']}"
            seen_eids.add(eid)
            sec = float(ev["match_second"])
            assert sec >= prev_sec, f"{season}: Non-chronological event {eid} in {m['match_id']}"
            prev_sec = sec
            assert 0 <= ev["x"] <= 105 and 0 <= ev["y"] <= 68, (
                f"{season}: Out-of-bounds event {eid} in {m['match_id']}"
            )
            if ev.get("end_x") is not None:
                assert 0 <= ev["end_x"] <= 105, f"{season}: Out-of-bounds end_x on {eid}"
            if ev.get("end_y") is not None:
                assert 0 <= ev["end_y"] <= 68, f"{season}: Out-of-bounds end_y on {eid}"
            if ev.get("assist_x") is not None:
                assert 0 <= ev["assist_x"] <= 105, f"{season}: Out-of-bounds assist_x on {eid}"
            if ev.get("assist_y") is not None:
                assert 0 <= ev["assist_y"] <= 68, f"{season}: Out-of-bounds assist_y on {eid}"

    return {
        "epl_teams": len(epl),
        "ucl_teams": len(ucl),
        "matches": len(matches),
        "players": len(players),
    }


def _season_dir(json_dir: Path, season: str) -> Path:
    return json_dir if season == "2025-26" else json_dir / season


def build_sqlite_db(
    json_dir: Path = JSON_DATA_DIR,
    db_path: Path = DB_PATH,
) -> dict[str, Any]:
    """Validate all available seasons and atomically rebuild SQLite cache."""
    all_slices: dict[str, dict[str, Any]] = {}
    summary_by_season: dict[str, dict[str, int]] = {}

    for season in AVAILABLE_SEASONS:
        sdir = _season_dir(json_dir, season)
        if not sdir.exists():
            continue
        slices = {key: _load_json(sdir / f"{key}.json") for key in REQUIRED_SLICES}
        summary_by_season[season] = validate_slices(slices, season=season)
        all_slices[season] = slices

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp_path = db_path.with_suffix(".db.tmp")
    if tmp_path.exists():
        tmp_path.unlink()

    conn = sqlite3.connect(str(tmp_path))
    try:
        cur = conn.cursor()
        cur.execute(
            "CREATE TABLE json_slices (slice_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL)"
        )
        cur.execute(
            """
            CREATE TABLE standings (
                season TEXT NOT NULL,
                competition_id TEXT NOT NULL,
                rank INTEGER NOT NULL,
                team_id TEXT NOT NULL,
                team_name TEXT NOT NULL,
                points INTEGER NOT NULL,
                gd INTEGER NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY (season, competition_id, team_id)
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE players (
                season TEXT NOT NULL,
                canonical_player_id TEXT NOT NULL,
                competition_id TEXT NOT NULL,
                team_id TEXT NOT NULL,
                display_name TEXT NOT NULL,
                primary_position TEXT NOT NULL,
                minutes INTEGER NOT NULL,
                rating_index REAL NOT NULL,
                is_arsenal INTEGER NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY (season, canonical_player_id, competition_id, team_id)
            )
            """
        )
        cur.execute(
            "CREATE INDEX idx_players_filter ON players (season, competition_id, primary_position, minutes DESC)"
        )
        cur.execute(
            """
            CREATE TABLE matches (
                season TEXT NOT NULL,
                match_id TEXT NOT NULL,
                sort_order INTEGER NOT NULL,
                competition_id TEXT NOT NULL,
                home_team TEXT NOT NULL,
                away_team TEXT NOT NULL,
                arsenal_result TEXT,
                summary_json TEXT NOT NULL,
                detail_json TEXT NOT NULL,
                PRIMARY KEY (season, match_id)
            )
            """
        )
        cur.execute(
            "CREATE INDEX idx_matches_filter ON matches (season, competition_id, arsenal_result, sort_order)"
        )

        for season, slices in all_slices.items():
            for key, payload in slices.items():
                db_key = key if season == "2025-26" else f"{season}:{key}"
                cur.execute(
                    "INSERT INTO json_slices (slice_key, payload_json) VALUES (?, ?)",
                    (db_key, json.dumps(payload, ensure_ascii=False)),
                )
            for idx, m in enumerate(slices["matches"]["matches"]):
                summary = {k: v for k, v in m.items() if k not in ("keyframes", "events")}
                summary["event_count"] = len(m.get("events", []))
                summary["keyframe_count"] = len(m.get("keyframes", []))
                cur.execute(
                    "INSERT OR REPLACE INTO matches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        season,
                        m["match_id"],
                        idx,
                        m["competition_id"],
                        m["home_team"],
                        m["away_team"],
                        m.get("arsenal_result"),
                        json.dumps(summary, ensure_ascii=False),
                        json.dumps(m, ensure_ascii=False),
                    ),
                )
            for row in slices["competitions"]["epl_standings"]:
                cur.execute(
                    "INSERT INTO standings VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (season, "epl", row["rank"], row["team_id"], row["team_name"], row["points"], row["gd"], json.dumps(row, ensure_ascii=False)),
                )
            for row in slices["competitions"]["ucl_standings"]:
                cur.execute(
                    "INSERT INTO standings VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (season, "ucl", row["rank"], row["team_id"], row["team_name"], row["points"], row["gd"], json.dumps(row, ensure_ascii=False)),
                )
            for p in slices["players"]["players"]:
                cur.execute(
                    "INSERT INTO players VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        season,
                        p["canonical_player_id"],
                        p["competition_id"],
                        p["team_id"],
                        p["display_name"],
                        p["primary_position"],
                        p["minutes"],
                        p["rating_index"],
                        1 if p.get("is_arsenal") else 0,
                        json.dumps(p, ensure_ascii=False),
                    ),
                )
        conn.commit()
    finally:
        conn.close()

    if db_path.exists():
        db_path.unlink()
    tmp_path.replace(db_path)

    primary = summary_by_season.get("2025-26", {})
    return {**primary, "seasons": summary_by_season}


if __name__ == "__main__":
    print("SQLite DB built successfully:", build_sqlite_db())
