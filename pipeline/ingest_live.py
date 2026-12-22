"""Live/open-source ETL ingestion blueprint for PitchIQ 25/26.

Usage (locally with internet access & optional packages installed):
    pip install pandas soccerdata kloppy httpx
    python -m pipeline.ingest_live --source openfootball

Sources wired in this starter module:
- openfootball/england (2025-26 EPL fixtures & results, public domain)
- openfootball/champions-league (2025-26 UCL fixtures & results, public domain)
- olbauday/FPL-Core-Insights (player stats + CBIT + UCL/cup bridge)
- probberechts/soccerdata (FBref / Understat / FotMob / ClubElo with local cache)
- PySport/kloppy (tracking/event standardization for SkillCorner / Metrica / StatsBomb)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import unicodedata
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen

from app.config import DATA_DIR

CACHE_DIR = DATA_DIR / "raw_cache"

OPENFOOTBALL_URLS = {
    "2025-26_epl": "https://raw.githubusercontent.com/openfootball/england/master/2025-26/1-premierleague.txt",
    "2025-26_ucl": "https://raw.githubusercontent.com/openfootball/champions-league/master/2025-26/cl.txt",
    "2026-27_epl": "https://raw.githubusercontent.com/openfootball/england/master/2026-27/1-premierleague.txt",
    "2026-27_ucl": "https://raw.githubusercontent.com/openfootball/champions-league/master/2026-27/cl.txt",
}


def canonical_slug(name: str) -> str:
    """Normalize accented names (e.g., 'Martin Ødegaard' -> 'martin-odegaard')."""
    decomposed = unicodedata.normalize("NFKD", name.replace("ø", "o").replace("Ø", "O"))
    ascii_only = decomposed.encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_only.lower()).strip("-")
    return slug


def canonical_player_id(name: str, birth_year: int | None = None) -> str:
    """Deterministic cross-competition ID to merge EPL, UCL, FA Cup, and EFL Cup rows."""
    base = f"{canonical_slug(name)}-{birth_year or 'x'}"
    digest = hashlib.sha1(base.encode("utf-8")).hexdigest()[:6]
    return f"pl_{canonical_slug(name)[:18]}_{digest}"


def fetch_cached_text(key: str, url: str, timeout: int = 20) -> str:
    """Download public raw text dataset with local caching under data/raw_cache."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_file = CACHE_DIR / f"{key}.txt"
    if cache_file.exists():
        return cache_file.read_text(encoding="utf-8")
    req = Request(url, headers={"User-Agent": "PitchIQ-2526-ETL/1.0"})
    with urlopen(req, timeout=timeout) as resp:
        text = resp.read().decode("utf-8")
    cache_file.write_text(text, encoding="utf-8")
    return text


def ingest_openfootball() -> dict[str, Any]:
    """Download and cache OpenFootball 2025-26 EPL & UCL match text files."""
    report: dict[str, Any] = {}
    for key, url in OPENFOOTBALL_URLS.items():
        try:
            text = fetch_cached_text(key, url)
            lines = [ln for ln in text.splitlines() if ln.strip()]
            report[key] = {"status": "ok", "lines": len(lines), "url": url}
        except Exception as exc:
            report[key] = {"status": "error", "error": str(exc), "url": url}
    return report


def ingest_soccerdata_example() -> None:
    """Optional FBref/Understat ingestion example (requires `pip install soccerdata`)."""
    import soccerdata as sd  # type: ignore[import-not-found]

    fbref = sd.FBref(leagues="ENG-Premier League", seasons="2526")
    schedule = fbref.read_schedule()
    standard = fbref.read_player_season_stats(stat_type="standard")
    shooting = fbref.read_player_season_stats(stat_type="shooting")
    out_dir = CACHE_DIR / "fbref"
    out_dir.mkdir(parents=True, exist_ok=True)
    schedule.to_csv(out_dir / "schedule.csv")
    standard.to_csv(out_dir / "player_standard.csv")
    shooting.to_csv(out_dir / "player_shooting.csv")


def ingest_kloppy_tracking_example(tracking_path: str, events_path: str) -> None:
    """Convert real 25Hz tracking data (SkillCorner/Metrica/StatsBomb) to PitchIQ format."""
    from kloppy import metrica  # type: ignore[import-not-found]

    dataset = metrica.load_tracking_csv(
        home_data=tracking_path,
        away_data=events_path,
        coordinates="metrica",
    )
    print(f"Loaded {len(dataset.frames)} real tracking frames (25Hz) -> export via pipeline.")


CLUB_SHORT_MAP = {
    "arsenal": "ARS", "manchester city": "MCI", "manchester united": "MUN",
    "liverpool": "LIV", "chelsea": "CHE", "tottenham": "TOT",
    "aston villa": "AVL", "newcastle": "NEW", "brighton": "BHA",
    "bournemouth": "BOU", "brentford": "BRE", "fulham": "FUL",
    "everton": "EVE", "crystal palace": "CRY", "nottingham forest": "NFO",
    "west ham": "WHU", "leeds": "LEE", "sunderland": "SUN",
    "burnley": "BUR", "wolverhampton": "WOL", "hull": "HUL",
    "coventry": "COV", "ipswich": "IPS", "paris saint-germain": "PSG",
    "real madrid": "RMA", "barcelona": "BAR", "bayern": "BAY",
    "inter": "INT", "sporting": "SCP", "atletico": "ATM", "atlético": "ATM",
    "juventus": "JUV", "dortmund": "BVB", "leverkusen": "B04",
    "atalanta": "ATA", "napoli": "NAP", "lille": "LIL", "como": "COM",
    "real betis": "BET", "benfica": "BEN", "monaco": "ASM",
}


def _smart_short(name: str) -> str:
    low = name.lower()
    for key, code in CLUB_SHORT_MAP.items():
        if key in low:
            return code
    cleaned = re.sub(r"[^A-Za-z]", "", name).upper()
    return cleaned[:3] or "CLB"


def _clean_club_name(raw: str) -> str:
    s = re.sub(r"\(\d+-\d+\)", "", raw)
    s = re.sub(r"\s+FC$", "", s.strip(), flags=re.I)
    return re.sub(r"\s{2,}", " ", s).strip()


def _canonical_team_key(name: str) -> str:
    """Resolve club aliases (e.g. 'AFC Bournemouth' == 'Bournemouth') to prevent duplicate matches."""
    code = _smart_short(_clean_club_name(name))
    return code if code != "CLB" else canonical_slug(_clean_club_name(name))


def parse_openfootball_matches(text: str, comp_id: str, season: str) -> list[dict[str, Any]]:
    """Parse OpenFootball football.TXT lines cleanly (strips HT scores, parses Matchday & dates)."""
    comp_name = "English Premier League" if comp_id == "epl" else "UEFA Champions League"
    # e.g. "Liverpool FC  4-2 (1-0)  Bournemouth" or "Arsenal  3-2  Manchester United"
    score_re = re.compile(
        r"^\s*(?:\d{1,2}\.\d{2}|\d{1,2}:\d{2})?\s*([A-Za-z0-9À-ÿ .&'’\-/]+?)\s+(\d+)-(\d+)\s*(?:\(\d+-\d+(?:,\s*\d+-\d+)?\))?\s+([A-Za-z0-9À-ÿ .&'’\-/]+?)(?:\s+(?:a\.e\.t\.|pen\.|\[.*))?\s*$"
    )
    round_re = re.compile(r"^[»=\s]*(?:Matchday|Round|League Phase.*?)\s*(\d+|[A-Za-z0-9\- ]+)", re.I)
    date_re = re.compile(r"\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[ /]+(\d{1,2})(?:[ ,]+(\d{4}))?", re.I)
    month_map = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12}

    matches: list[dict[str, Any]] = []
    stage = "MD1" if comp_id == "epl" else "LP MD1"
    current_date = f"{season[:4]}-08-16"

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or line.startswith("["):
            continue
        rm = round_re.match(line)
        if rm and "-" not in line[:18]:
            raw_stage = rm.group(1).strip()
            stage = f"MD{raw_stage}" if comp_id == "epl" and raw_stage.isdigit() else f"LP {raw_stage}"
            continue
        dm = date_re.search(line)
        if dm and not score_re.match(line):
            mnum = month_map[dm.group(1)[:3].lower()]
            day = int(dm.group(2))
            yr = int(dm.group(3)) if dm.group(3) else (int(season[:4]) if mnum >= 7 else int(season[:4]) + 1)
            current_date = f"{yr:04d}-{mnum:02d}-{day:02d}"
            continue
        # Strip leading weekday/date/time prefix if inline on match line
        cleaned_line = re.sub(r"^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+[A-Za-z]+/\d+\s*", "", line, flags=re.I)
        cleaned_line = re.sub(r"^\d{1,2}[.:]\d{2}\s*", "", cleaned_line)
        sm = score_re.match(cleaned_line)
        if not sm:
            continue
        home = _clean_club_name(sm.group(1))
        hs, as_ = int(sm.group(2)), int(sm.group(3))
        away = _clean_club_name(sm.group(4))
        if len(home) < 3 or len(away) < 3 or re.match(r"^\d+-\d+$", away):
            continue
        if re.search(r"\s+v\s+", home, re.I) or re.search(r"\s+v\s+", away, re.I):
            continue
        mid = f"of-{season}-{comp_id}-{canonical_slug(stage)}-{canonical_slug(home)[:8]}-{canonical_slug(away)[:8]}"
        h_ars = "arsenal" in home.lower()
        a_ars = "arsenal" in away.lower()
        ars_res = (
            ("W" if hs > as_ else "L" if hs < as_ else "D") if h_ars
            else ("W" if as_ > hs else "L" if as_ < hs else "D") if a_ars
            else None
        )
        matches.append(
            {
                "match_id": mid,
                "competition_id": comp_id,
                "competition_name": comp_name,
                "stage": stage,
                "date": current_date,
                "venue": f"{home} Stadium",
                "home_team": home,
                "away_team": away,
                "home_short": _smart_short(home),
                "away_short": _smart_short(away),
                "home_color": "#EF0107" if h_ars else "#38BDF8",
                "away_color": "#EF0107" if a_ars else "#94A3B8",
                "home_score": hs,
                "away_score": as_,
                "home_xg": None,
                "away_xg": None,
                "home_possession": 50.0,
                "duration_minutes": 90,
                "arsenal_result": ars_res,
                "tracking_tier": "TACTICAL_SIM",
                "data_quality": "VERIFIED",
                "provenance_note": "Skor aktual diimpor dari OpenFootball (public domain). Insiden detail (gol, shot, save, out, kartu, sub) disimulasikan berbasis skor akhir.",
                "events": [],
                "keyframes": [],
            }
        )
    return matches


def export_openfootball_into_matches(season: str = "2025-26") -> dict[str, Any]:
    """Replace old OpenFootball entries and merge clean EPL+UCL fixtures into matches.json."""
    from app.config import JSON_DATA_DIR

    target_dir = JSON_DATA_DIR if season == "2025-26" else JSON_DATA_DIR / season
    target_file = target_dir / "matches.json"
    existing = json.loads(target_file.read_text(encoding="utf-8"))
    # Keep curated & real-tracking entries, drop old `of-*` entries so re-runs stay clean!
    curated = [m for m in existing.get("matches", []) if not str(m.get("match_id", "")).startswith("of-")]
    seen_pairs = {
        (m["competition_id"], _canonical_team_key(m["home_team"]), _canonical_team_key(m["away_team"]))
        for m in curated
    }

    added = 0
    for comp_id in ("epl", "ucl"):
        cache_file = CACHE_DIR / f"{season}_{comp_id}.txt"
        if not cache_file.exists():
            continue
        parsed = parse_openfootball_matches(cache_file.read_text(encoding="utf-8"), comp_id, season)
        for pm in parsed:
            pair = (pm["competition_id"], _canonical_team_key(pm["home_team"]), _canonical_team_key(pm["away_team"]))
            if pair in seen_pairs:
                continue
            curated.append(pm)
            seen_pairs.add(pair)
            added += 1

    target_file.write_text(json.dumps({"matches": curated}, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"season": season, "added": added, "total": len(curated)}


def main() -> None:
    parser = argparse.ArgumentParser(description="PitchIQ 25/26 & 26/27 Open-Data Ingestion")
    parser.add_argument(
        "--source",
        choices=["openfootball", "soccerdata"],
        default="openfootball",
    )
    parser.add_argument("--export-matches", action="store_true")
    parser.add_argument("--season", choices=["2025-26", "2026-27"], default="2025-26")
    args = parser.parse_args()
    if args.source == "openfootball":
        print(json.dumps(ingest_openfootball(), indent=2))
        if args.export_matches:
            print(json.dumps(export_openfootball_into_matches(args.season), indent=2))
    elif args.source == "soccerdata":
        ingest_soccerdata_example()
        print("Saved FBref snapshots to data/raw_cache/fbref/")


if __name__ == "__main__":
    main()
