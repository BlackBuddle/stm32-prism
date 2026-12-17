"""Reproducible Windows --onedir EXE builder for PRISM Studio.

Usage:
    python scripts/build_exe.py
"""

from __future__ import annotations

from pathlib import Path
import subprocess
import sys


def _dir_size_mb(root: Path) -> float:
    total = sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
    return total / (1024.0 * 1024.0)


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    spec_path = repo_root / "pc_studio" / "PRISM_Studio.spec"
    dist_root = repo_root / "dist"
    work_root = repo_root / "build" / "pyinstaller"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--distpath",
        str(dist_root),
        "--workpath",
        str(work_root),
        str(spec_path),
    ]
    print("[build_exe] Running:", " ".join(cmd), flush=True)
    res = subprocess.run(cmd, cwd=str(repo_root))
    if res.returncode != 0:
        print(f"[build_exe] PyInstaller failed with exit code {res.returncode}", file=sys.stderr)
        return res.returncode

    bundle_dir = dist_root / "PRISM_Studio"
    exe_path = bundle_dir / "PRISM_Studio.exe"
    index_html = bundle_dir / "_internal" / "web" / "index.html"
    chimera_wasm = bundle_dir / "_internal" / "web" / "chimera" / "chimera.wasm"

    missing = [p for p in (exe_path, index_html, chimera_wasm) if not p.is_file()]
    if missing:
        print(f"[build_exe] Missing expected bundle artifacts: {missing}", file=sys.stderr)
        return 1

    size_mb = _dir_size_mb(bundle_dir)
    if sys.platform == "win32":
        try:
            import ctypes

            ctypes.windll.shell32.SHChangeNotify(0x08000000, 0x0000, None, None)
            subprocess.run(["ie4uinit.exe", "-show"], capture_output=True, timeout=5)
        except Exception:
            pass
    print(f"[build_exe] SUCCESS: {exe_path}")
    print(f"[build_exe] Bundle dir size: {size_mb:.2f} MB")
    print(f"[build_exe] Verified bundled assets: {index_html.name}, {chimera_wasm.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
