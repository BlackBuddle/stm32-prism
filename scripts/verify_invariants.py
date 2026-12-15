#!/usr/bin/env python3
"""Mechanically verify /ethos-forge architectural invariants for the 3-node STM32 codebase."""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _scan_files(dirs: list[str], exts: tuple[str, ...] = (".c", ".h")) -> list[Path]:
    out: list[Path] = []
    for rel in dirs:
        base = ROOT / rel
        if not base.exists():
            continue
        for p in sorted(base.rglob("*")):
            if p.is_file() and p.suffix in exts:
                out.append(p)
    return out


def _find_matches(files: list[Path], pattern: str) -> list[str]:
    rx = re.compile(pattern)
    hits: list[str] = []
    for path in files:
        for idx, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            code_part = line.split("//", 1)[0]
            if rx.search(code_part):
                hits.append(f"{path.relative_to(ROOT)}:{idx}: {line.strip()}")
    return hits


def main() -> int:
    ok = True

    # 1. Functional Core: zero STM32 HAL references in common_core/
    core_files = _scan_files(["common_core"])
    core_hal_hits = _find_matches(core_files, r"\b(stm32f4xx|HAL_[A-Za-z0-9_]+)\b")
    print(f"[INV-1] common_core HAL references: {len(core_hal_hits)} (limit: 0)")
    for h in core_hal_hits:
        print(f"  FAIL: {h}")
    if core_hal_hits:
        ok = False

    # 2. Hard RT vs UI Boundary: zero HAL_Delay / blocking HAL_UART_Receive/Transmit / LCD_Clear
    rt_files = _scan_files(["common_ui", "common_hal", "node_stm1", "node_stm2_i", "node_stm2_o"])
    rt_block_hits = _find_matches(
        rt_files,
        r"\b(HAL_Delay|HAL_UART_Receive|HAL_UART_Transmit|LCD_Clear)\s*\(",
    )
    print(f"[INV-2] runtime blocking calls (HAL_Delay/UART_RxTx/LCD_Clear): {len(rt_block_hits)} (limit: 0)")
    for h in rt_block_hits:
        print(f"  FAIL: {h}")
    if rt_block_hits:
        ok = False

    # 3. Electrical Safety: PA0 (3.3V-only TC pin) strictly forbidden across all user headers & nodes
    all_user_files = _scan_files(["include", "common_hal", "node_stm1", "node_stm2_i", "node_stm2_o"])
    pa0_hits = _find_matches(all_user_files, r"GPIOA.*GPIO_PIN_0|GPIO_PIN_0.*GPIOA|\bPA0_PIN\b")
    print(f"[INV-3] PA0 (TC 3.3V-only) pin assignments: {len(pa0_hits)} (limit: 0)")
    for h in pa0_hits:
        print(f"  FAIL: {h}")
    if pa0_hits:
        ok = False

    print(f"[verify_invariants] OVERALL: {'PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
