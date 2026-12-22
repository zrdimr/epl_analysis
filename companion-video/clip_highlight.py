"""BYOV (Bring Your Own Video) local highlight clipper & OBS replay-buffer trigger.

LEGAL NOTICE: Use ONLY with match recordings you own or have explicit rights to process.
Never use this script to capture, download, or bypass DRM-protected broadcasts.

Examples:
    python companion-video/clip_highlight.py clip --input my_match.mp4 --second 3900 --pre 12 --post 10 --out goal_65m.mp4
    python companion-video/clip_highlight.py obs-save --host 127.0.0.1 --port 4455
"""

from __future__ import annotations

import argparse
import subprocess
from pathlib import Path


def clip_ffmpeg(input_video: Path, event_second: float, pre: float, post: float, output_file: Path) -> None:
    """Fast lossless stream-copy slice around a marked event timestamp."""
    if not input_video.exists():
        raise FileNotFoundError(f"Video lokal tidak ditemukan: {input_video}")
    start = max(0.0, event_second - pre)
    duration = max(1.0, pre + post)
    output_file.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{start:.2f}",
        "-i",
        str(input_video),
        "-t",
        f"{duration:.2f}",
        "-c",
        "copy",
        str(output_file),
    ]
    print("Menjalankan:", " ".join(cmd))
    subprocess.run(cmd, check=True)
    print(f"Klip tersimpan: {output_file}")


def trigger_obs_save_replay(host: str, port: int, password: str) -> None:
    """Trigger OBS Studio Replay Buffer save via obs-websocket v5."""
    try:
        import obsws_python as obs  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "Paket 'obsws-python' belum terpasang. Install: pip install obsws-python"
        ) from exc

    client = obs.ReqClient(host=host, port=port, password=password)
    client.save_replay_buffer()
    print(f"Trigger SaveReplayBuffer terkirim ke OBS ({host}:{port}).")


def main() -> None:
    parser = argparse.ArgumentParser(description="PitchIQ Local BYOV Highlight Companion")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_clip = sub.add_parser("clip", help="Potong klip highlight dari file video lokal via FFmpeg")
    p_clip.add_argument("--input", type=Path, required=True)
    p_clip.add_argument("--second", type=float, required=True)
    p_clip.add_argument("--pre", type=float, default=12.0)
    p_clip.add_argument("--post", type=float, default=8.0)
    p_clip.add_argument("--out", type=Path, default=Path("outputs/highlight.mp4"))

    p_obs = sub.add_parser("obs-save", help="Simpan buffer replay OBS lokal")
    p_obs.add_argument("--host", default="127.0.0.1")
    p_obs.add_argument("--port", type=int, default=4455)
    p_obs.add_argument("--password", default="")

    args = parser.parse_args()
    if args.cmd == "clip":
        clip_ffmpeg(args.input, args.second, args.pre, args.post, args.out)
    elif args.cmd == "obs-save":
        trigger_obs_save_replay(args.host, args.port, args.password)


if __name__ == "__main__":
    main()
