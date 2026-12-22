"""Pydantic v2 data contracts (Single Source of Truth) for PitchIQ 25/26."""

from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, Field

DataQuality = Literal["VERIFIED", "PARTIAL", "ESTIMATED"]
TrackingTier = Literal["ACTUAL", "EVENT_DRIVEN", "TACTICAL_SIM"]
PositionGroup = Literal["GK", "DF", "MF", "FW"]
CompetitionStatus = Literal["CHAMPION", "RUNNER_UP", "ELIMINATED", "FINISHED", "ACTIVE"]
LossCause = Literal[
    "TRANSITION",
    "SET_PIECE",
    "FINISHING_WASTE",
    "FATIGUE",
    "GAME_STATE",
    "TACTICAL_MATCHUP",
    "PENALTY_DISCIPLINE",
]


class Competition(BaseModel):
    competition_id: str
    name: str
    short_name: str
    season: str = "2025/26"
    format: str
    teams_count: int
    arsenal_included: bool = False
    arsenal_status: Optional[CompetitionStatus] = None
    arsenal_finish_label: Optional[str] = None
    data_quality: DataQuality = "VERIFIED"


class StandingRow(BaseModel):
    rank: int = Field(ge=1)
    team_id: str
    team_name: str
    country: str = "ENG"
    played: int = Field(ge=0)
    won: int = Field(ge=0)
    drawn: int = Field(ge=0)
    lost: int = Field(ge=0)
    gf: int = Field(ge=0)
    ga: int = Field(ge=0)
    gd: int
    points: int = Field(ge=0)
    xg: Optional[float] = None
    xga: Optional[float] = None
    xpts: Optional[float] = None
    ppda: Optional[float] = None
    field_tilt: Optional[float] = None
    zone: str = "MID"
    is_english: bool = False
    is_arsenal: bool = False
    data_quality: DataQuality = "VERIFIED"


class KnockoutTie(BaseModel):
    tie_id: str
    round_name: str
    home_team: str
    away_team: str
    leg1_score: Optional[str] = None
    leg2_score: Optional[str] = None
    aggregate_score: str
    winner: str
    notes: Optional[str] = None
    is_arsenal: bool = False


class MatchEvent(BaseModel):
    event_id: str
    period: int = Field(ge=1, le=5)
    match_second: float = Field(ge=0)
    minute_label: str
    event_type: Literal[
        "KICKOFF",
        "PASS",
        "CHANCE",
        "SHOT",
        "SHOT_OFF",
        "BLOCKED_SHOT",
        "GOAL",
        "BIG_CHANCE_MISS",
        "SAVE",
        "CARD",
        "YELLOW_CARD",
        "RED_CARD",
        "SUB",
        "SET_PIECE",
        "CORNER",
        "FOUL",
        "OFFSIDE",
        "THROW_IN",
        "GOAL_KICK",
        "OUT",
        "INJURY",
        "VAR",
        "PENALTY",
        "WHISTLE",
        "TURNOVER",
    ]
    team_side: Literal["home", "away", "neutral"]
    team_name: str
    player_name: Optional[str] = None
    player_in: Optional[str] = None
    player_out: Optional[str] = None
    assist_name: Optional[str] = None
    assist_x: Optional[float] = Field(default=None, ge=0, le=105)
    assist_y: Optional[float] = Field(default=None, ge=0, le=68)
    shot_type: Optional[str] = None
    card_type: Optional[Literal["YELLOW", "SECOND_YELLOW", "RED"]] = None
    x: float = Field(ge=0, le=105)
    y: float = Field(ge=0, le=68)
    end_x: Optional[float] = Field(default=None, ge=0, le=105)
    end_y: Optional[float] = Field(default=None, ge=0, le=68)
    xg: Optional[float] = Field(default=None, ge=0, le=1.0)
    psxg: Optional[float] = Field(default=None, ge=0, le=1.0)
    phase: str = "OPEN_PLAY"
    description: str


class PlayerSnapshot(BaseModel):
    id: str
    side: Literal["home", "away"]
    num: int
    name: str
    role: str
    x: float = Field(ge=0, le=105)
    y: float = Field(ge=0, le=68)
    speed_kmh: Optional[float] = Field(default=None, ge=0, le=45)


class TrackingKeyframe(BaseModel):
    t: float = Field(ge=0)
    period: int = Field(ge=1, le=5)
    ball_x: float = Field(ge=0, le=105)
    ball_y: float = Field(ge=0, le=68)
    ball_z: float = Field(default=0.0, ge=0)
    ball_speed_kmh: Optional[float] = Field(default=None, ge=0, le=160)
    possession: Literal["home", "away", "dead"] = "home"
    home_xg: float = Field(default=0.0, ge=0)
    away_xg: float = Field(default=0.0, ge=0)
    momentum: float = Field(default=50.0, ge=0, le=100)
    players: list[PlayerSnapshot] = Field(default_factory=list)


class LossAutopsy(BaseModel):
    autopsy_id: str
    match_id: str
    primary_cause: LossCause
    secondary_causes: list[LossCause] = Field(default_factory=list)
    severity_score: float = Field(ge=0, le=100)
    days_rest_prior: Optional[int] = None
    arsenal_xg: Optional[float] = None
    opponent_xg: Optional[float] = None
    big_chances_missed: int = 0
    headline: str
    tactical_summary: str
    lesson_learned: str
    turning_point_second: float = 0.0
    data_quality: DataQuality = "ESTIMATED"


class MatchDetail(BaseModel):
    match_id: str
    competition_id: str
    competition_name: str
    stage: str
    date: str
    venue: str
    home_team: str
    away_team: str
    home_short: str
    away_short: str
    home_color: str = "#EF0107"
    away_color: str = "#38BDF8"
    home_score: int
    away_score: int
    home_pen: Optional[int] = None
    away_pen: Optional[int] = None
    home_xg: Optional[float] = None
    away_xg: Optional[float] = None
    home_possession: Optional[float] = None
    home_shots: Optional[int] = None
    away_shots: Optional[int] = None
    home_big_chances: Optional[int] = None
    away_big_chances: Optional[int] = None
    home_formation: str = "4-3-3"
    away_formation: str = "4-3-3"
    duration_minutes: int = 90
    arsenal_result: Optional[Literal["W", "D", "L"]] = None
    tracking_tier: TrackingTier = "TACTICAL_SIM"
    provenance_note: str
    data_quality: DataQuality = "VERIFIED"
    scorers: list[str] = Field(default_factory=list)
    autopsy: Optional[LossAutopsy] = None
    events: list[MatchEvent] = Field(default_factory=list)
    keyframes: list[TrackingKeyframe] = Field(default_factory=list)


class PlayerRecord(BaseModel):
    canonical_player_id: str
    display_name: str
    team_id: str
    team_name: str
    competition_id: str
    competition_name: str
    country: str = "ENG"
    age: int = Field(ge=15, le=45)
    primary_position: PositionGroup
    sub_position: str
    shirt_number: Optional[int] = None
    is_arsenal: bool = False
    is_new_signing_2526: bool = False
    appearances: int = Field(ge=0)
    starts: int = Field(ge=0)
    minutes: int = Field(ge=0)
    yellow_cards: int = Field(default=0, ge=0)
    red_cards: int = Field(default=0, ge=0)
    rating_index: float = Field(default=6.8, ge=0, le=10)
    form_last5: list[float] = Field(default_factory=list)
    kpis: dict[str, Any] = Field(default_factory=dict)
    percentiles: dict[str, int] = Field(default_factory=dict)
    data_quality: DataQuality = "ESTIMATED"


class HighlightItem(BaseModel):
    highlight_id: str
    title: str
    competition_id: str
    match_id: Optional[str] = None
    match_date: str
    category: str
    source_name: str
    embed_url: Optional[str] = None
    external_url: str
    duration_label: str
    provenance: str = "OFFICIAL_LINK"


class RepoReference(BaseModel):
    name: str
    url: str
    category: str
    stack: str
    role_in_pitchiq: str
    license_note: str


class AttachTrackingPayload(BaseModel):
    match_id: str
    season: str = "2026-27"
    source_label: str = "Browser Realtime CV (BYOV)"
    match_meta: Optional[dict[str, Any]] = None
    keyframes: list[TrackingKeyframe] = Field(min_length=2, max_length=5000)


class FetchVideoUrlPayload(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    start_sec: Optional[float] = Field(default=None, ge=0)
    end_sec: Optional[float] = Field(default=None, ge=0)
    max_height: int = Field(default=720, ge=240, le=1080)
