# PitchIQ 25/26 & 26/27 — Football Tactical Analytics Studio

Platform analisis sepak bola modern multi-musim (**2025/26 Final** + **2026/27 LIVE per 20 Des 2026**) berbasis **Python (`FastAPI` + `Pydantic` + `SQLite`)** dan **Vanilla JavaScript (Zero-Build Native ES Modules + HTML5 Canvas 2D)** — tanpa Node.js/`node_modules/` — dirancang khusus untuk:
- **English Premier League (EPL)** 2025/26 (final 38 laga) & 2026/27 (MD16 LIVE, Hull/Coventry/Ipswich promosi)
- **UEFA Champions League (UCL)** 2025/26 (36 klub + knockout) & 2026/27 (MD6 LIVE)
- **Arsenal FC All-Competitions War Room:**
  - *2025/26:* 4 kompetisi (Juara EPL 85 pts, Runner-up UCL & EFL Cup, QF FA Cup — 63 laga, 121 gol)
  - *2026/27:* 5 kompetisi (**Juara Community Shield 3–0 vs Man City**, #1 EPL 37 pts, #9 UCL MD6, Gugur EFL Cup R4 penalti Fleetwood Town, FA Cup aktif Jan 2027 — 25 laga, 47 gol)
- **Forensic Analytics:** Anatomi terjadinya gol, akar masalah 8 kekalahan/gugur Arsenal, dan potensi yang dibuang (`xG` / `xPts` delta)
- **Match Replay 2D Interaktif dengan Trackbar:** Simulasi 22 pemain + bola 60fps, xG momentum sparkline, event pins (gol, shot/out/blocked, save, kartu, pergantian, corner, offside, foul), Voronoi Pitch Control, Pass Net, Zone 14, serta **Live Ball-Carrier Halo, log dominasi bola per menit (`1'–FT`), kalkulasi durasi penguasaan per pemain (`Total FT` / `Live` tersinkron trackbar), dan KPI in-match 10 role (`GK`, `CB`, `RB`, `LB`, `DMF`, `CMF`, `AMF`, `RW`, `LW`, `CF`)**
- **Tabel KPI Spesifik Posisi (`FW`, `MF`, `DF`, `GK`):** Windowed virtualized table, toggle `Total` / `Per 90`, filter menit minimum, pin Arsenal, export CSV, Player 360° modal, & perbandingan hingga 4 pemain
- **Highlight Resmi & Katalog Repositori GitHub:** Rekam lokal OBS (`obs-websocket`), auto-clipping (`FFmpeg`/`GoalHighlighter.AI`), tracking (`roboflow/sports`), dan dataset terbuka (`openfootball`, `FPL-Core-Insights`, `soccerdata`, `kloppy`)

---

## Cara Menjalankan (2 Mode)

### Mode 1 — Full-Stack FastAPI + SQLite (Direkomendasikan)
Untuk menghindari lambat/lock sinkronisasi OneDrive, buat virtual environment Python di luar OneDrive:
```powershell
python -m venv "$env:LOCALAPPDATA\venvs\epl_analysis"
& "$env:LOCALAPPDATA\venvs\epl_analysis\Scripts\Activate.ps1"
pip install -r requirements.txt
python run.py
```
Buka browser di **`http://127.0.0.1:8000`** (dokumentasi OpenAPI otomatis: **`http://127.0.0.1:8000/docs`**).  
Secara default server *bind* ke **`0.0.0.0:8000`**, sehingga perangkat lain di jaringan Wi-Fi/LAN yang sama (HP, tablet, laptop) bisa mengakses URL LAN yang dicetak di terminal (`http://<IP-LAN>:8000`).  
*(Untuk membatasi hanya ke PC sendiri, set `$env:PITCHIQ_HOST="127.0.0.1"` sebelum menjalankan `python run.py`.)*

### Mode 2 — Zero-Install Static Preview (Tanpa `pip install`!)
Frontend Vanilla JS otomatis mendeteksi ketersediaan FastAPI dan fallback ke `./data/v1/*.json`:
```powershell
python -m http.server 8000 --bind 0.0.0.0 --directory web
```
Lalu buka **`http://127.0.0.1:8000`** (atau **`http://<IP-LAN>:8000`** dari perangkat lain di Wi-Fi yang sama).

### Akses Jaringan Lokal (Windows Defender Firewall — Private Network)
Jika HP/laptop lain *timeout* saat membuka `http://<IP-LAN>:8000`, jalankan **sekali** di PowerShell **Administrator** (hanya membuka port 8000 pada profil jaringan `Private`, bukan `Public`):
```powershell
New-NetFirewallRule -DisplayName "PitchIQ LAN (TCP 8000)" -Direction Inbound -Protocol TCP -LocalPort 8000 -Profile Private -Action Allow
```

---

## Validasi, Testing & ETL Live

```powershell
# Validasi integritas data & rebuild cache SQLite (stdlib only)
python -m pipeline.build_db

# Jalankan test suite pytest
pytest -v

# Opsional: tarik file mentah OpenFootball 2025/26 & 2026/27 ke data/raw_cache/
# dan ekspor skor aktual seluruh EPL & UCL ke web/data/v1[/2026-27]/matches.json
python -m pipeline.ingest_live --source openfootball --export-matches --season 2025-26
python -m pipeline.ingest_live --source openfootball --export-matches --season 2026-27

# Opsional: unduh & impor tracking optik 25Hz AKTUAL (Tier A) dari Metrica Sports
# (jalan tanpa install kloppy; otomatis masuk Match Replay 2D dengan --attach)
python -m pipeline.import_real_tracking metrica --download-sample --attach

# Opsional: ekstrak koordinat 2D REALTIME dari video rekaman lokal (BYOV) — Studi Kasus Arsenal 3-2 Man Utd (20 Des 2026)
# Install CV AI opsional: pip install opencv-python-headless numpy ultralytics
# Atau gunakan langsung menu "Video -> 2D Tracker" di web UI (berjalan di browser tanpa install!)
python -m pipeline.video_tracker --video "D:\Matches\Arsenal_vs_ManUtd_20Dec2026.mp4" --match-id epl26-md16-ars-mun --season 2026-27 --preset right_box --fps 5 --attach
```

---

## Catatan Kejujuran Data (Provenance-First)
- **VERIFIED (2025/26):** Klasemen akhir EPL (20 tim), peringkat & poin 36 tim UCL League Phase, jalur 4 kompetisi Arsenal, 8 laga kalah/gugur Arsenal, total 121 gol Arsenal, Golden Boot (Haaland 27 EPL), Top Assist (Bruno Fernandes 21 EPL), dan gol puncak pemain Arsenal.
- **VERIFIED (2026/27 — Snapshot 20 Des 2026):** Arsenal #1 EPL (37 poin, 11M–4S–1K, 28–14), top 7 poin EPL, Juara Community Shield (3–0 vs Man City: Calafiori, Havertz, Ødegaard), Gugur EFL Cup R4 (1–1 / 3–5 pen vs Fleetwood Town), Brighton 3–0 Arsenal, Arsenal 2–4 Real Madrid (MD6 UCL), #9 UCL (11 poin, 11–8), transfer musim panas 2026 (Bruno Guimarães, Konsa, Hincapié, Tzolis, Meslier), serta pemimpin assist EPL sementara (Declan Rice 6).
- **PARTIAL / ESTIMATED:** Rincian GF/GA tim UCL 25/26 #13–36, W/D/L tim EPL 26/27 #2–20 (di luar top 7 poin terverifikasi) & sebagian klub UCL 26/27, sub-KPI lanjutan pemain (`PSxG+/-`, `CBIT`, `xGChain`, `SCA`), distribusi zona gol, dan `xG` beberapa laga individual. Jalankan `pipeline/ingest_live.py` secara lokal untuk sinkronisasi penuh.
- **TACTICAL_SIM:** Animasi 22 pemain di Match Replay 2D adalah rekonstruksi taktis berbasis event resmi — bukan data tracking 25Hz Second Spectrum/Opta mentah.

## Struktur Proyek
- `app/` — FastAPI server (GZip, CSP, security headers), config, Pydantic v2 schemas, SQLite/JSON repository
- `pipeline/` — `build_db.py` (validator + builder SQLite dengan tabel ringkasan laga), `ingest_live.py` (ETL OpenFootball), `import_real_tracking.py` (importer tracking optik 25Hz)
- `web/` — Zero-build Vanilla JS SPA (`css/`, `js/components/`, `js/lib/`, `js/views/`, `data/v1/`)
- `companion-video/` — Starter kit BYOV lokal (`FFmpeg` + `obs-websocket`)
- `tests/` — Test suite `pytest` (integritas matematika, validasi Pydantic v2, kontrak API & keamanan)

---

## Rencana & Arsitektur Overhaul V2 (Broadcast Studio Upgrade)

Hasil audit menyeluruh mengidentifikasi celah kualitas pada mesin simulasi 2D, tampilan UI/UX, konsistensi multi-musim (`25/26` vs `26/27`), dan performa backend. Overhaul V2 dieksekusi dalam 5 pilar:

1. **Backend Performance, Security & Schema Truth (`app/`, `pipeline/`):**
   - Mengaktifkan `GZipMiddleware` (kompresi ~85–90% untuk payload JSON hingga 1.75 MB — krusial di LAN Wi-Fi).
   - Menambahkan header `Content-Security-Policy` (CSP), inline SVG favicon (menghilangkan 404 console), serta tabel `matches_summary` terindeks di SQLite dan cache JSON berbasis `mtime` agar tidak *stale*.
   - Menjadikan `app/schemas.py` (Pydantic v2) sebagai validator nyata pada test suite & pipeline.
2. **Engine Simulasi Match Replay 2D Realistis (`web/js/views/matchReplay.js`, `matchAnalytics.js`):**
   - Memisahkan *gameplay events* dari *admin events* (`SUB`, `CARD`, `VAR`, `INJURY`) sehingga bola tidak lagi tertarik ke garis pinggir bangku cadangan saat pergantian pemain.
   - Menambahkan **kickoff restart di titik tengah** setelah setiap gol dan saat awal babak kedua (`45'`), serta model **possession-chain** berbasis aktor *event* & dominasi tim (menggantikan aturan naif `bx > 52.5`).
   - Meningkatkan kualitas visual lapangan (*offscreen cached pitch buffer*, *penalty arcs*, *corner arcs*, *penalty spots*, jaring gawang, panah arah serang, badge fase taktis langsung di HUD, dan optimasi Voronoi/binary search).
3. **Design System "Broadcast Tactical Studio" & Grafik Theme-Aware (`web/css/`, `web/js/components/charts.js`, `web/index.html`):**
   - Mengganti simbol Unicode generik sidebar dengan ikon SVG presisi, menambah `:focus-visible`, custom scrollbar, custom slider, elevasi kartu, dan kontras WCAG AA+ di **Dark & Light Mode**.
   - Memperbaiki seluruh grafik SVG (`charts.js`) agar memakai CSS variables (tidak lagi buram/hilang di Light Mode), menambah tooltip interaktif pada Radar Chart, *area gradient* pada Line Chart, *penalty arc* pada Shot Map, dan *collision avoidance* label Scatter.
4. **Perbaikan Bug Multi-Musim & UX di Seluruh 8 View (`web/js/views/`):**
   - `arsenal.js`: memperbaiki status `ACTIVE` yang sebelumnya terwarnai merah (`tone-waste`), grid adaptif untuk 5 kompetisi 26/27, dan label dinamis per musim.
   - `competitions.js`: menambahkan **sortir kolom interaktif**, legenda warna zona, serta panel Knockout dinamis sesuai musim.
   - `forensics.js` & `methodology.js`: menghilangkan seluruh teks *hardcoded* `2025/26` / `8 laga`.
   - `players.js`: menampilkan badge kompetisi (`ALL`/`EPL`/`UCL`) per baris agar baris multi-kompetisi jelas, mendukung *lower-is-better sort* (`GA`, `BCM`, `Err→G`), serta nama file ekspor CSV dinamis per musim.
   - `compare.js`: memperbaiki bug tombol `Reset Pilihan`, menyaring ID lintas musim, dan menyorot pemenang metrik terbaik per baris.
   - `overview.js`: menyematkan akses cepat ke laga sorotan 26/27 (`Arsenal 3–2 Man Utd`).
5. **Penguatan Automated Test Suite (`tests/test_pitchiq.py`):**
   - Validasi skema Pydantic v2 seluruh entitas, keterurutan kronologis event, kecocokan jumlah event `GOAL` dengan skor laga terkurasi, verifikasi koordinat assist/gol Hincapié, dan uji *smoke* seluruh endpoint FastAPI + GZip + header keamanan.
