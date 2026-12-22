# Companion Video Toolkit (BYOV — Bring Your Own Video)

Folder ini berisi starter kit opsional untuk **rekaman lokal yang sah** (misalnya video latihan, pertandingan amatir/komunitas, atau dataset riset terbuka seperti SoccerNet).

> **Penting:** Dilarang menggunakan tool ini untuk merekam, mengunduh, atau membobol DRM siaran resmi berhak cipta (Premier League / UEFA).

## Perintah Cepat
```bash
# 1. Potong klip highlight cepat (tanpa re-encoding) dari timestamp event PitchIQ
python companion-video/clip_highlight.py clip --input match_local.mp4 --second 3900 --pre 12 --post 10 --out outputs/event_65m.mp4

# 2. Simpan replay buffer OBS Studio lokal via obs-websocket v5
pip install obsws-python
python companion-video/clip_highlight.py obs-save --host 127.0.0.1 --port 4455
```

## Ekosistem GitHub Lanjutan yang Direkomendasikan
- **Action Spotting:** `SoccerNet/sn-spotting`
- **Auto-Highlight Multi-Modal:** `chadvik88/GoalHighlighter.AI`
- **Homography & Radar 2D:** `roboflow/sports`
- **MOT Player Tracking:** `Darkmyter/Football-Players-Tracking` (`YOLOv8` + `ByteTrack`)
- **OBS Replay Desk UI:** `cimnine/obs-replay` & `JoshuaPotter/replay-buffer-pro`
