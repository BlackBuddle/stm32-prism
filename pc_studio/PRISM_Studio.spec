# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller --onedir spec for PRISM Studio Standalone Desktop App."""

from pathlib import Path
from PyInstaller.utils.hooks import (
    collect_data_files,
    collect_dynamic_libs,
    collect_submodules,
)

spec_dir = Path(SPECPATH).resolve()
web_root = spec_dir / "web"
icon_ico = web_root / "assets" / "prism-icon.ico"

datas = []
for src_file in sorted(web_root.rglob("*")):
    if not src_file.is_file():
        continue
    rel_parent = src_file.relative_to(web_root).parent
    dest_dir = Path("web") / rel_parent if str(rel_parent) != "." else Path("web")
    datas.append((str(src_file), str(dest_dir)))

for pkg in ("webview", "pythonnet", "clr_loader"):
    datas += collect_data_files(pkg)

binaries = []
for pkg in ("webview", "pythonnet", "clr_loader"):
    binaries += collect_dynamic_libs(pkg)

hiddenimports = sorted(
    set(
        collect_submodules("uvicorn")
        + collect_submodules("websockets")
        + collect_submodules("webview")
        + collect_submodules("pythonnet")
        + collect_submodules("clr_loader")
        + [
            "server",
            "telemetry_state",
            "serial_bridge",
            "loop_store",
            "ai_composer",
            "win_serial",
            "starlette.staticfiles",
            "starlette.routing",
            "anyio._backends._asyncio",
        ]
    )
)

a = Analysis(
    [str(spec_dir / "launcher_exe.py")],
    pathex=[str(spec_dir)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "pytest", "playwright"],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="PRISM_Studio",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    icon=str(icon_ico) if icon_ico.is_file() else None,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="PRISM_Studio",
)
