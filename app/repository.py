"""Read-optimized data access layer supporting SQLite with automatic JSON fallback."""

from __future__ import annotations

import json
import sqlite3
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

from app.config import AVAILABLE_SEASONS, DB_PATH, DEFAULT_SEASON, JSON_DATA_DIR


def normalize_season(season: Optional[str]) -> str:
    raw = (season or DEFAULT_SEASON).strip().replace("/", "-")
    if raw in ("25-26", "2025-26"):
        return "2025-26"
    if raw in ("26-27", "2026-27"):
        return "2026-27"
    if raw in AVAILABLE_SEASONS:
        return raw
    raise ValueError(f"Musim '{season}' tidak tersedia. Pilihan: {', '.join(AVAILABLE_SEASONS)}")


def season_dir(json_dir: Path, season: str) -> Path:
    norm = normalize_season(season)
    return json_dir if norm == "2025-26" else json_dir / norm


def _read_json(filename: str) -> Any:
    path: Path = JSON_DATA_DIR / filename
    if not path.exists():
        raise FileNotFoundError(f"Dataset file not found: {path}")
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _table_exists(conn: sqlite3.Connection, table_name: str) -> bool:
    cur = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table_name,)
    )
    return cur.fetchone() is not None


class PitchIQRepository:
    """Serves validated datasets from SQLite (if built) or versioned JSON slices."""

    def __init__(self, db_path: Path = DB_PATH, json_dir: Path = JSON_DATA_DIR) -> None:
        self.db_path = db_path
        self.json_dir = json_dir

    @property
    def storage_mode(self) -> str:
        if self.db_path.exists():
            try:
                with sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True) as conn:
                    if _table_exists(conn, "players") and _table_exists(conn, "standings"):
                        return "sqlite"
            except sqlite3.Error:
                pass
        return "json"

    def _get_json_slice(self, key: str, season: str = DEFAULT_SEASON) -> Any:
        target = season_dir(self.json_dir, season) / f"{key}.json"
        if not target.exists():
            raise FileNotFoundError(f"Dataset file not found: {target}")
        mtime_ns = target.stat().st_mtime_ns
        return _read_json_cached(str(target), mtime_ns)

    def _is_sqlite_fresh(self, key: str, season: str) -> bool:
        """Use SQLite only when it exists and is at least as fresh as the source JSON file."""
        if not self.db_path.exists():
            return False
        target = season_dir(self.json_dir, season) / f"{key}.json"
        if not target.exists():
            return True
        try:
            return self.db_path.stat().st_mtime_ns >= target.stat().st_mtime_ns
        except OSError:
            return False

    def _read_blob_from_sqlite(self, key: str, season: str = DEFAULT_SEASON) -> Optional[Any]:
        norm = normalize_season(season)
        if not self._is_sqlite_fresh(key, norm):
            return None
        composite = key if norm == "2025-26" else f"{norm}:{key}"
        try:
            with sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True) as conn:
                if not _table_exists(conn, "json_slices"):
                    return None
                row = conn.execute(
                    "SELECT payload_json FROM json_slices WHERE slice_key = ?", (composite,)
                ).fetchone()
                if row:
                    return json.loads(row[0])
                # Backward compat for older DB without season-prefixed keys
                if norm == "2025-26":
                    row2 = conn.execute(
                        "SELECT payload_json FROM json_slices WHERE slice_key = ?", (f"2025-26:{key}",)
                    ).fetchone()
                    return json.loads(row2[0]) if row2 else None
                return None
        except sqlite3.Error:
            return None

    def get_slice(self, key: str, season: str = DEFAULT_SEASON) -> Any:
        norm = normalize_season(season)
        cached = self._read_blob_from_sqlite(key, norm)
        if cached is not None:
            return cached
        return self._get_json_slice(key, norm)

    def get_overview(self, season: str = DEFAULT_SEASON) -> dict[str, Any]:
        return self.get_slice("overview", season)

    def get_competitions(self, season: str = DEFAULT_SEASON) -> list[dict[str, Any]]:
        data = self.get_slice("competitions", season)
        return data.get("competitions", [])

    def get_standings(self, comp_id: str, season: str = DEFAULT_SEASON) -> dict[str, Any]:
        data = self.get_slice("competitions", season)
        cid = comp_id.lower()
        if cid in ("epl", "pl", "premier-league"):
            return {
                "competition": next(
                    (c for c in data["competitions"] if c["competition_id"] == "epl"),
                    None,
                ),
                "standings": data.get("epl_standings", []),
            }
        if cid in ("ucl", "cl", "champions-league"):
            return {
                "competition": next(
                    (c for c in data["competitions"] if c["competition_id"] == "ucl"),
                    None,
                ),
                "standings": data.get("ucl_standings", []),
                "knockout": data.get("ucl_knockout", []),
            }
        return {"competition": None, "standings": []}

    def get_ucl_knockout(self, season: str = DEFAULT_SEASON) -> list[dict[str, Any]]:
        return self.get_slice("competitions", season).get("ucl_knockout", [])

    def get_arsenal_war_room(self, season: str = DEFAULT_SEASON) -> dict[str, Any]:
        return self.get_slice("arsenal", season)

    def get_forensics(self, season: str = DEFAULT_SEASON) -> dict[str, Any]:
        return self.get_slice("forensics", season)

    def get_matches(
        self,
        competition: Optional[str] = None,
        team: Optional[str] = None,
        result: Optional[str] = None,
        loss_only: bool = False,
        season: str = DEFAULT_SEASON,
    ) -> list[dict[str, Any]]:
        norm = normalize_season(season)
        # Fast SQLite indexed summary path (avoids loading 1.75MB events/keyframes JSON)
        if self._is_sqlite_fresh("matches", norm):
            try:
                with sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True) as conn:
                    if _table_exists(conn, "matches"):
                        clauses = ["season = ?"]
                        params: list[Any] = [norm]
                        if competition and competition != "all":
                            clauses.append("competition_id = ?")
                            params.append(competition)
                        if result and result != "all":
                            clauses.append("arsenal_result = ?")
                            params.append(result.upper())
                        if loss_only:
                            clauses.append("arsenal_result = 'L'")
                        if team:
                            like = f"%{team.lower()}%"
                            clauses.append("(LOWER(home_team) LIKE ? OR LOWER(away_team) LIKE ?)")
                            params.extend([like, like])
                        sql = (
                            f"SELECT summary_json FROM matches WHERE {' AND '.join(clauses)} "
                            "ORDER BY sort_order ASC"
                        )
                        rows = conn.execute(sql, params).fetchall()
                        return [json.loads(r[0]) for r in rows]
            except sqlite3.Error:
                pass

        matches: list[dict[str, Any]] = self.get_slice("matches", norm).get("matches", [])
        summaries: list[dict[str, Any]] = []
        for m in matches:
            if competition and competition != "all" and m["competition_id"] != competition:
                continue
            if team:
                q = team.lower()
                if q not in m["home_team"].lower() and q not in m["away_team"].lower():
                    continue
            if result and result != "all" and m.get("arsenal_result") != result.upper():
                continue
            if loss_only and m.get("arsenal_result") != "L":
                continue
            item = {k: v for k, v in m.items() if k not in ("keyframes", "events")}
            item["event_count"] = len(m.get("events", []))
            item["keyframe_count"] = len(m.get("keyframes", []))
            summaries.append(item)
        return summaries

    def get_match_detail(self, match_id: str, season: str = DEFAULT_SEASON) -> Optional[dict[str, Any]]:
        norm = normalize_season(season)
        if self._is_sqlite_fresh("matches", norm):
            try:
                with sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True) as conn:
                    if _table_exists(conn, "matches"):
                        row = conn.execute(
                            "SELECT detail_json FROM matches WHERE season = ? AND match_id = ?",
                            (norm, match_id),
                        ).fetchone()
                        return json.loads(row[0]) if row else None
            except sqlite3.Error:
                pass

        matches: list[dict[str, Any]] = self.get_slice("matches", norm).get("matches", [])
        for m in matches:
            if m["match_id"] == match_id:
                return m
        return None

    def query_players(
        self,
        competition: Optional[str] = None,
        team: Optional[str] = None,
        position: Optional[str] = None,
        min_minutes: int = 0,
        search: Optional[str] = None,
        sort_by: str = "rating_index",
        sort_dir: str = "desc",
        arsenal_first: bool = False,
        limit: int = 2000,
        season: str = DEFAULT_SEASON,
    ) -> dict[str, Any]:
        payload = self.get_slice("players", season)
        players: list[dict[str, Any]] = payload.get("players", [])
        filtered: list[dict[str, Any]] = []

        comp_norm = (competition or "all").lower()
        pos_norm = (position or "all").upper()
        team_norm = (team or "").strip().lower()
        q = (search or "").strip().lower()

        for p in players:
            if comp_norm != "all" and p["competition_id"].lower() != comp_norm:
                continue
            if pos_norm != "ALL" and p["primary_position"].upper() != pos_norm:
                continue
            if team_norm and team_norm != "all" and p["team_id"].lower() != team_norm and team_norm not in p["team_name"].lower():
                continue
            if p["minutes"] < min_minutes:
                continue
            if q:
                hay = f"{p['display_name']} {p['team_name']} {p['sub_position']} {p['country']}".lower()
                if q not in hay:
                    continue
            filtered.append(p)

        def extract_sort_value(row: dict[str, Any]) -> Any:
            if sort_by in row:
                return row[sort_by]
            kpis = row.get("kpis", {})
            if sort_by in kpis:
                return kpis[sort_by]
            return None

        reverse = sort_dir.lower() != "asc"
        non_null = [r for r in filtered if extract_sort_value(r) is not None]
        nulls = [r for r in filtered if extract_sort_value(r) is None]

        try:
            non_null.sort(key=lambda r: extract_sort_value(r), reverse=reverse)
        except TypeError:
            non_null.sort(key=lambda r: str(extract_sort_value(r)), reverse=reverse)

        ordered = non_null + nulls
        if arsenal_first:
            ordered = [r for r in ordered if r.get("is_arsenal")] + [
                r for r in ordered if not r.get("is_arsenal")
            ]

        return {
            "total": len(ordered),
            "kpi_definitions": payload.get("kpi_definitions", {}),
            "provenance_note": payload.get("provenance_note", ""),
            "players": ordered[:limit],
        }

    def get_player_by_id(self, player_id: str, season: str = DEFAULT_SEASON) -> Optional[dict[str, Any]]:
        payload = self.get_slice("players", season)
        players = payload.get("players", [])
        matches = [p for p in players if p["canonical_player_id"] == player_id]
        if not matches:
            return None
        primary = next((p for p in matches if p["competition_id"] == "all"), matches[0])
        return {
            "profile": primary,
            "splits": matches,
            "kpi_definitions": payload.get("kpi_definitions", {}),
        }

    def compare_players(self, ids: list[str], season: str = DEFAULT_SEASON) -> list[dict[str, Any]]:
        players = self.get_slice("players", season).get("players", [])
        results: list[dict[str, Any]] = []
        for pid in ids[:4]:
            matches = [p for p in players if p["canonical_player_id"] == pid]
            if matches:
                chosen = next((p for p in matches if p["competition_id"] == "all"), matches[0])
                results.append(chosen)
        return results

    def get_highlights_and_repos(self, season: str = DEFAULT_SEASON) -> dict[str, Any]:
        return self.get_slice("highlights_repos", season)


@lru_cache(maxsize=32)
def _read_json_cached(path_str: str, _mtime_ns: int) -> Any:
    with Path(path_str).open("r", encoding="utf-8") as fh:
        return json.load(fh)


def clear_cache() -> None:
    _read_json_cached.cache_clear()
