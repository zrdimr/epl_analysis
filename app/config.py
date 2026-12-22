"""Central configuration for PitchIQ 25/26 (EPL, UCL & Arsenal All-Comps)."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR: Path = Path(__file__).resolve().parent.parent
WEB_DIR: Path = BASE_DIR / "web"
DATA_DIR: Path = BASE_DIR / "data"
JSON_DATA_DIR: Path = WEB_DIR / "data" / "v1"
DB_PATH: Path = Path(os.getenv("PITCHIQ_DB_PATH", str(DATA_DIR / "pitchiq_2526.db")))

APP_NAME: str = "PitchIQ"
APP_VERSION: str = "1.1.0"
DATASET_VERSION: str = "2025-26+2026-27.v1"
DEFAULT_SEASON: str = "2025-26"
AVAILABLE_SEASONS: tuple[str, ...] = ("2025-26", "2026-27")

HOST: str = os.getenv("PITCHIQ_HOST", "0.0.0.0")
PORT: int = int(os.getenv("PITCHIQ_PORT", "8000"))
DEBUG: bool = os.getenv("PITCHIQ_DEBUG", "0") == "1"

ALLOWED_ORIGINS: list[str] = [
    origin.strip()
    for origin in os.getenv(
        "PITCHIQ_CORS_ORIGINS",
        "http://127.0.0.1:8000,http://localhost:8000",
    ).split(",")
    if origin.strip()
]

ALLOWED_EMBED_HOSTS: frozenset[str] = frozenset(
    {
        "www.youtube.com",
        "www.youtube-nocookie.com",
        "www.scorebat.com",
        "player.vimeo.com",
    }
)
