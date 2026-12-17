"""PRISM Studio Windows Standalone Desktop App & Headless Bridge Entrypoint.

Default mode: launches the FastAPI/uvicorn server in a background thread and
opens a native Windows WebView2 standalone window (pywebview) with the PRISM
icon and zero Edge browser chrome. Closing the window cleanly shuts down the
server and releases all STM32 COM ports (!MUTE,0).

Headless / CLI mode (--no-browser or --no-window): runs uvicorn directly
without opening a GUI window (for automated E2/E3 testing or daemon usage).
"""

from __future__ import annotations

import argparse
import ctypes
import os
from pathlib import Path
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser

import uvicorn

if not getattr(sys, "frozen", False):
    _THIS_DIR = Path(__file__).resolve().parent
    if str(_THIS_DIR) not in sys.path:
        sys.path.insert(0, str(_THIS_DIR))

from server import ASSETS_DIR, DEFAULT_DATA_DIR, create_app  # noqa: E402


def _ensure_stdio() -> None:
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


def _set_windows_app_id(app_id: str) -> None:
    if sys.platform != "win32":
        return
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(app_id)
    except Exception:
        pass


def _is_port_listening(host: str, port: int, timeout: float = 0.4) -> bool:
    probe_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    try:
        with socket.create_connection((probe_host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _wait_server_ready(ready_url: str, timeout_sec: float = 15.0) -> bool:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(ready_url, timeout=0.8) as resp:
                if resp.status == 200:
                    return True
        except (urllib.error.URLError, TimeoutError, OSError):
            pass
        time.sleep(0.15)
    return False


def _open_browser_when_ready(url: str, ready_url: str, timeout_sec: float = 15.0) -> None:
    if _wait_server_ready(ready_url, timeout_sec=timeout_sec):
        webbrowser.open(url)


def main() -> int:
    _ensure_stdio()
    _set_windows_app_id("BlackBuddle.PRISM.Studio")

    parser = argparse.ArgumentParser(description="PRISM Studio 3-Node Bridge & Standalone App")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    parser.add_argument("--no-serial", action="store_true", help="Disable COM serial auto-connect")
    parser.add_argument("--no-browser", action="store_true", help="Headless server mode (no GUI window)")
    parser.add_argument("--no-window", action="store_true", help="Alias for --no-browser (headless mode)")
    parser.add_argument("--browser", action="store_true", help="Open in default web browser instead of native window")
    parser.add_argument("--data-dir", default=None, help="Override persistent loop/project data directory")
    args = parser.parse_args()

    headless = bool(args.no_browser or args.no_window)
    browser_host = "127.0.0.1" if args.host in ("0.0.0.0", "::", "") else args.host
    url = f"http://{browser_host}:{args.port}"
    ready_url = f"{url}/api/state"
    resolved_data_dir = Path(args.data_dir).resolve() if args.data_dir else DEFAULT_DATA_DIR

    already_running = _is_port_listening(args.host, args.port)
    if already_running and headless:
        print(f"[PRISM Studio] Error: {url} is already in use.", file=sys.stderr)
        return 1

    if already_running and args.browser:
        print(f"[PRISM Studio] Already running at {url}. Opening browser...")
        webbrowser.open(url)
        return 0

    if headless or args.browser:
        print("============================================================")
        print(f" PRISM Studio - {url}")
        print(f" Data directory : {resolved_data_dir}")
        print(f" Serial bridge  : {'DISABLED (--no-serial)' if args.no_serial else 'AUTO-CONNECT (COM)'}")
        print(" Press Ctrl+C to stop the server.")
        print("============================================================", flush=True)
        if args.browser:
            threading.Thread(
                target=_open_browser_when_ready,
                args=(url, ready_url),
                name="prism-browser-opener",
                daemon=True,
            ).start()
        app = create_app(no_serial=args.no_serial, data_dir=resolved_data_dir)
        try:
            uvicorn.run(app, host=args.host, port=args.port, log_config=None, access_log=False)
        except KeyboardInterrupt:
            pass
        return 0

    # Default: Standalone Native Desktop Window via pywebview (Edge WebView2)
    os.environ.setdefault(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--autoplay-policy=no-user-gesture-required",
    )

    uv_server: uvicorn.Server | None = None
    uv_thread: threading.Thread | None = None
    if not already_running:
        app = create_app(no_serial=args.no_serial, data_dir=resolved_data_dir)
        config = uvicorn.Config(app, host=args.host, port=args.port, log_config=None, access_log=False)
        uv_server = uvicorn.Server(config)
        uv_thread = threading.Thread(
            target=uv_server.run,
            name="prism-uvicorn-server",
            daemon=True,
        )
        uv_thread.start()
        _wait_server_ready(ready_url, timeout_sec=15.0)

    try:
        import traceback
        import webview

        webview.settings["ALLOW_DOWNLOADS"] = True
        icon_ico = ASSETS_DIR / "prism-icon.ico"
        icon_arg = str(icon_ico) if icon_ico.is_file() else None

        webview.create_window(
            "PRISM Studio - 3-Node STM32 Orchestra Console",
            url,
            width=1480,
            height=920,
            min_size=(1180, 720),
            background_color="#0b0e14",
        )
        webview.start(gui="edgechromium", icon=icon_arg)
    except Exception:
        try:
            resolved_data_dir.mkdir(parents=True, exist_ok=True)
            (resolved_data_dir / "prism_studio_error.log").write_text(
                traceback.format_exc(), encoding="utf-8"
            )
        except Exception:
            pass
        raise
    finally:
        if uv_server is not None:
            uv_server.should_exit = True
        if uv_thread is not None and uv_thread.is_alive():
            uv_thread.join(timeout=3.0)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
