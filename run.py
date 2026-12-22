"""One-command launcher for PitchIQ 25/26 (FastAPI + Zero-Build Vanilla JS)."""

from __future__ import annotations

import socket
import threading
import time
import webbrowser

from app.config import APP_NAME, HOST, PORT
from pipeline.build_db import build_sqlite_db


def _detect_lan_ips() -> list[str]:
    """Detect local IPv4 address(es) without sending external traffic."""
    ips: list[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            primary = s.getsockname()[0]
            if primary and not primary.startswith("127."):
                ips.append(primary)
    except OSError:
        pass
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            addr = str(info[4][0])
            if addr and not addr.startswith("127.") and addr not in ips:
                ips.append(addr)
    except OSError:
        pass
    return ips


def _open_browser_later(url: str) -> None:
    time.sleep(1.2)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main() -> None:
    print(f"=== {APP_NAME} ===")
    print("[1/2] Memvalidasi dataset & membangun cache SQLite read-optimized...")
    stats = build_sqlite_db()
    print(
        f"      OK -> {stats['epl_teams']} tim EPL, {stats['ucl_teams']} tim UCL, "
        f"{stats['matches']} laga replay, {stats['players']} baris pemain."
    )

    is_wildcard = HOST in ("0.0.0.0", "::")
    local_host = "127.0.0.1" if is_wildcard else HOST
    local_url = f"http://{local_host}:{PORT}"
    print(f"[2/2] Menjalankan FastAPI (bind {HOST}:{PORT})")
    print(f"      Lokal : {local_url}  (Docs: {local_url}/docs)")
    if is_wildcard:
        lan_ips = _detect_lan_ips()
        if lan_ips:
            for ip in lan_ips:
                print(f"      LAN   : http://{ip}:{PORT}  (buka dari HP/laptop di Wi-Fi sama)")
        else:
            print(f"      LAN   : http://<IP-PC-ANDA>:{PORT}  (cek dengan perintah `ipconfig`)")
        print(
            "      Tip   : Jika HP/laptop lain tidak bisa akses, izinkan TCP port "
            f"{PORT} (Private) di Windows Firewall."
        )
    print("      Tekan Ctrl+C untuk berhenti.")

    try:
        import uvicorn
    except ImportError:
        print("\n[PERINGATAN] 'uvicorn' belum terpasang.")
        print("Install dependensi:  pip install -r requirements.txt")
        print("Atau jalankan mode statis LAN tanpa install:")
        print(f"  python -m http.server {PORT} --bind 0.0.0.0 --directory web")
        raise SystemExit(1)

    threading.Thread(target=_open_browser_later, args=(local_url,), daemon=True).start()
    uvicorn.run("app.main:app", host=HOST, port=PORT, reload=False)


if __name__ == "__main__":
    main()
