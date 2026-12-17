"""PRISM Studio FastAPI server, REST/WebSocket gateway, and safe static asset router.

Run:
    python pc_studio/server.py --host 127.0.0.1 --port 8765 [--no-serial]
"""

from __future__ import annotations

import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import mimetypes
from pathlib import Path
import re
import sys
from typing import Any, Dict, Optional

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/javascript", ".js")

from fastapi import Body, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import uvicorn

# Support both `python pc_studio/server.py` and `import pc_studio.server`
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from ai_composer import compose_ai_accompaniment  # noqa: E402
from loop_store import (  # noqa: E402
    LoopStore,
    build_smf_type1_midi,
    get_catalog_payload,
    safe_midi_filename,
)
from serial_bridge import SerialBridgeManager  # noqa: E402
from telemetry_state import (  # noqa: E402
    ASSETS_DIR,
    EXPECTED_ASSETS,
    MUTE_REASSERT_THROTTLE_SEC,
    NODE_IDS,
    STALE_TIMEOUT_SEC,
    WEB_DIR,
    NodeTelemetry,
    PlayTelemetry,
    StudioState,
    build_pin_scorecard,
    decode_dot_hex48,
    parse_kv_payload,
    scan_available_assets,
)

__all__ = [
    "ASSETS_DIR",
    "AudioModeRequest",
    "ButtonRequest",
    "CommandRequest",
    "DEFAULT_DATA_DIR",
    "EXPECTED_ASSETS",
    "MUTE_REASSERT_THROTTLE_SEC",
    "NODE_IDS",
    "NodeTelemetry",
    "PlayTelemetry",
    "STALE_TIMEOUT_SEC",
    "SerialBridgeManager",
    "StudioState",
    "WEB_DIR",
    "build_pin_scorecard",
    "create_app",
    "decode_dot_hex48",
    "main",
    "parse_kv_payload",
    "scan_available_assets",
]

def get_data_base_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent / "data"
    return Path(__file__).resolve().parent / "data"


DEFAULT_DATA_DIR = get_data_base_dir()
_SAFE_STATIC_STEM_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def _resolve_web_static_file(filename: str, expected_ext: str) -> Path:
    """Resolve a single-segment root file inside `WEB_DIR` with strict path-traversal protection."""
    if (
        not _SAFE_STATIC_STEM_RE.match(filename)
        or ".." in filename
        or "/" in filename
        or "\\" in filename
        or "\x00" in filename
    ):
        raise HTTPException(status_code=400, detail="Invalid static asset filename")
    web_root = WEB_DIR.resolve()
    target = (web_root / f"{filename}{expected_ext}").resolve()
    if target.parent != web_root or not target.is_file():
        raise HTTPException(status_code=404, detail=f"Static asset not found: {filename}{expected_ext}")
    return target


# ---- Request Schemas ----
class AudioModeRequest(BaseModel):
    mode: str = Field(..., pattern="^(pc|hw)$")


class ButtonRequest(BaseModel):
    node: str = Field(..., pattern="^(stm1|stm2_i|stm2_o)$")
    idx: int = Field(..., ge=0, le=3)
    press: str = Field(..., pattern="^(short|long|S|L|s|l)$")


class CommandRequest(BaseModel):
    """Manual `!` command payload. Note: STM32 `hal_cmd_feed_byte` supports up to 31 bytes after `!`."""

    node: str = Field(..., pattern="^(stm1|stm2_i|stm2_o)$")
    cmd: str = Field(..., min_length=1, max_length=128)


def create_app(
    no_serial: bool = False,
    state: Optional[StudioState] = None,
    bridge: Optional[SerialBridgeManager] = None,
    data_dir: Optional[Path] = None,
) -> FastAPI:
    """Create configured FastAPI application instance."""
    if not ASSETS_DIR.exists():
        ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    resolved_data_dir = Path(data_dir) if data_dir is not None else DEFAULT_DATA_DIR
    loop_store = LoopStore(resolved_data_dir)

    studio_state = state if state is not None else StudioState()
    serial_bridge = (
        bridge
        if bridge is not None
        else SerialBridgeManager(studio_state, enabled=not no_serial)
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        serial_bridge.start()
        try:
            yield
        finally:
            serial_bridge.stop()

    app = FastAPI(title="PRISM Studio Bridge", version="1.0.0", lifespan=lifespan)
    app.state.studio = studio_state
    app.state.bridge = serial_bridge
    app.state.loop_store = loop_store

    # Mount /assets strictly read-only without modifying existing PNGs
    app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR), check_dir=False), name="assets")

    chimera_dir = WEB_DIR / "chimera"
    if not chimera_dir.exists():
        chimera_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/chimera", StaticFiles(directory=str(chimera_dir)), name="chimera")

    @app.get("/")
    async def serve_index():
        return FileResponse(WEB_DIR / "index.html")

    @app.get("/favicon.svg")
    async def serve_favicon_svg():
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28">'
            '<polygon points="14,2 26,23 2,23" fill="#0b0e14" stroke="#f0b429" stroke-width="2"/>'
            '<circle cx="14" cy="15" r="2.2" fill="#f0b429"/></svg>'
        )
        return Response(content=svg, media_type="image/svg+xml")

    @app.get("/favicon.ico")
    async def serve_favicon_ico():
        ico_path = ASSETS_DIR / "prism-icon.ico"
        if ico_path.is_file():
            return FileResponse(ico_path, media_type="image/x-icon")
        return Response(status_code=204)

    # ---- Telemetry, Hardware Bridge & SSOT Catalog REST Endpoints ----
    @app.get("/api/catalog")
    async def api_catalog():
        return get_catalog_payload()

    @app.get("/api/state")
    async def api_state():
        return studio_state.snapshot()

    @app.post("/api/audio-mode")
    async def api_audio_mode(req: AudioModeRequest):
        res = studio_state.set_audio_mode(req.mode)
        return {"ok": True, **res, "state": studio_state.snapshot()}

    @app.post("/api/button")
    async def api_button(req: ButtonRequest):
        try:
            sent = studio_state.send_button(req.node, req.idx, req.press)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, "node": req.node, "idx": req.idx, "press": req.press, "sent": sent}

    @app.post("/api/command")
    async def api_command(req: CommandRequest):
        try:
            sent = studio_state.send_command(req.node, req.cmd)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, "node": req.node, "cmd": req.cmd.strip(), "sent": sent}

    @app.post("/api/ports/rescan")
    async def api_rescan():
        ports = serial_bridge.rescan()
        return {"ok": True, "ports": ports, "state": studio_state.snapshot()}

    @app.get("/api/logs/export")
    async def api_logs_export():
        text = studio_state.export_logs_text()
        headers = {"Content-Disposition": 'attachment; filename="prism_studio_3node.log"'}
        return PlainTextResponse(content=text, headers=headers)

    # ---- Loop Pad Library, Full Song Projects, Real-Time AI Composer & MIDI Export ----
    @app.get("/api/loops")
    async def api_list_loops():
        return {"ok": True, "loops": loop_store.list_loops()}

    @app.post("/api/loops")
    async def api_save_loop(payload: Dict[str, Any] = Body(...)):
        try:
            saved = loop_store.save_loop(payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, "loop": saved}

    @app.get("/api/loops/{loop_id:path}")
    async def api_get_loop(loop_id: str):
        try:
            found = loop_store.get_loop(loop_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if found is None:
            raise HTTPException(status_code=404, detail=f"Loop not found: {loop_id}")
        return {"ok": True, "loop": found}

    @app.delete("/api/loops/{loop_id:path}")
    async def api_delete_loop(loop_id: str):
        try:
            deleted = loop_store.delete_loop(loop_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Loop not found: {loop_id}")
        return {"ok": True, "deleted": loop_id}

    @app.get("/api/projects")
    async def api_list_projects():
        return {"ok": True, "projects": loop_store.list_projects()}

    @app.post("/api/projects")
    async def api_save_project(payload: Dict[str, Any] = Body(...)):
        try:
            saved = loop_store.save_project(payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, "project": saved}

    @app.get("/api/projects/{project_id:path}")
    async def api_get_project(project_id: str):
        try:
            found = loop_store.get_project(project_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if found is None:
            raise HTTPException(status_code=404, detail=f"Project not found: {project_id}")
        return {"ok": True, "project": found}

    @app.delete("/api/projects/{project_id:path}")
    async def api_delete_project(project_id: str):
        try:
            deleted = loop_store.delete_project(project_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Project not found: {project_id}")
        return {"ok": True, "deleted": project_id}

    @app.post("/api/ai/compose")
    async def api_ai_compose(payload: Dict[str, Any] = Body(...)):
        try:
            return compose_ai_accompaniment(payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/export/midi")
    async def api_export_midi(payload: Dict[str, Any] = Body(...)):
        try:
            midi_bytes = build_smf_type1_midi(payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        filename = safe_midi_filename(str(payload.get("name") or "prism_session"))
        headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
        return Response(content=midi_bytes, media_type="audio/midi", headers=headers)

    # ---- Safe Dynamic Root Static Serving for WEB_DIR (.css / .js) (AUD-08) ----
    @app.get("/{filename}.css")
    async def serve_web_css(filename: str):
        target = _resolve_web_static_file(filename, ".css")
        return FileResponse(target, media_type="text/css")

    @app.get("/{filename}.js")
    async def serve_web_js(filename: str):
        target = _resolve_web_static_file(filename, ".js")
        return FileResponse(target, media_type="application/javascript")

    # ---- 50 Hz Real-Time State & Log Stream WebSocket ----
    @app.websocket("/ws")
    async def ws_endpoint(websocket: WebSocket):
        await websocket.accept()
        last_seq = 0

        async def _sender():
            nonlocal last_seq
            while True:
                snap = studio_state.snapshot()
                last_seq, new_logs = studio_state.get_logs_since(last_seq)
                await websocket.send_json(
                    {
                        "type": "state",
                        "state": snap,
                        "logs": new_logs,
                    }
                )
                await asyncio.sleep(1.0 / 50.0)

        async def _receiver():
            while True:
                raw = await websocket.receive_text()
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if not isinstance(msg, dict):
                    continue
                action = msg.get("action")
                if action == "audio_mode" and msg.get("mode") in ("pc", "hw"):
                    studio_state.set_audio_mode(msg["mode"])
                elif action == "button":
                    try:
                        studio_state.send_button(
                            str(msg.get("node", "")),
                            int(msg.get("idx", -1)),
                            str(msg.get("press", "short")),
                        )
                    except (ValueError, TypeError):
                        pass
                elif action == "command":
                    try:
                        studio_state.send_command(
                            str(msg.get("node", "")),
                            str(msg.get("cmd", "")),
                        )
                    except ValueError:
                        pass
                elif action == "rescan":
                    serial_bridge.rescan()

        send_task = asyncio.create_task(_sender())
        recv_task = asyncio.create_task(_receiver())
        try:
            done, pending = await asyncio.wait(
                {send_task, recv_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in done:
                exc = task.exception()
                if exc and not isinstance(exc, (WebSocketDisconnect, asyncio.CancelledError)):
                    raise exc
        except WebSocketDisconnect:
            pass
        finally:
            for task in (send_task, recv_task):
                if not task.done():
                    task.cancel()

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="PRISM Studio 3-Node Bridge & Dashboard Server")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    parser.add_argument("--no-serial", action="store_true", help="Disable COM serial auto-connect")
    args = parser.parse_args()

    app = create_app(no_serial=args.no_serial)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
