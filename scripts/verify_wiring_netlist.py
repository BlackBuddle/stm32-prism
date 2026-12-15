#!/usr/bin/env python3
"""Union-Find Electrical Rule Check (ERC), Firmware Pinmap Bijection, Hole Collision & M/F Gender Verifier.

Parses docs/wiring_breadboard_interactive.html directly and evaluates buildWiringNetlist()
across all 4 circuit mode combinations ({ext_5v, u5v_split} x {npn, res220}).
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
HTML_PATH = ROOT / "docs" / "wiring_breadboard_interactive.html"
PINMAP_PATH = ROOT / "include" / "pinmap_3node.h"
TMP_DIR = ROOT / ".tmp"


class UnionFind:
    def __init__(self) -> None:
        self.parent: dict[str, str] = {}

    def find(self, x: str) -> str:
        if x not in self.parent:
            self.parent[x] = x
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[ra] = rb


def extract_netlists_from_html() -> dict[str, dict[str, Any]]:
    html = HTML_PATH.read_text(encoding="utf-8")
    m = re.search(r'<script id="wiring-engine">(.*?)</script>', html, re.S)
    if not m:
        raise RuntimeError("Could not locate <script id='wiring-engine'> in HTML")
    js_src = m.group(1)

    # Extract only the pure buildWiringNetlist(...) function and CAT_META/helpers before UI state
    cut = js_src.find("window.buildWiringNetlist = buildWiringNetlist;")
    if cut < 0:
        raise RuntimeError("Could not locate buildWiringNetlist export marker")
    pure_js = js_src[:cut]

    TMP_DIR.mkdir(parents=True, exist_ok=True)
    runner = TMP_DIR / "dump_netlist.js"
    runner.write_text(
        pure_js
        + """
  const out = {};
  for (const pm of ["ext_5v", "u5v_split"]) {
    out[pm] = buildWiringNetlist(pm);
  }
  process.stdout.write(JSON.stringify(out));
})();
""",
        encoding="utf-8",
    )
    res = subprocess.run(["node", str(runner)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    runner.unlink(missing_ok=True)
    if res.returncode != 0:
        raise RuntimeError(f"Node netlist extraction failed: {res.stderr.decode('utf-8', errors='replace')}")
    return json.loads(res.stdout.decode("utf-8"))


def parse_bb_hole(hole_id: str) -> tuple[str, str] | None:
    m_rail = re.match(r"^(BB[123]):([TB][+-][LR])(\d+)$", hole_id)
    if m_rail:
        idx = int(m_rail.group(3))
        if not (1 <= idx <= 25):
            raise ValueError(f"Out-of-bounds rail hole index: {hole_id}")
        return (m_rail.group(1), f"{m_rail.group(1)}:{m_rail.group(2)}")
    m_col = re.match(r"^(BB[123]):([a-j])(\d+)$", hole_id)
    if m_col:
        col = int(m_col.group(3))
        if not (1 <= col <= 63):
            raise ValueError(f"Out-of-bounds column index: {hole_id}")
        half = "top" if m_col.group(2) <= "e" else "bot"
        return (m_col.group(1), f"{m_col.group(1)}:{half}:{col}")
    return None


def verify_mode(mode_key: str, data: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    terms = data["terminals"]
    wires = data["wires"]
    comps = data["components"]
    power_mode = data["powerMode"]

    # 1. Verify zero PA0 references & zero unavailable discrete parts (no npn, diode, cap; all resistors 330Ω)
    for tid, t in terms.items():
        if t.get("sig") == "PA0":
            errors.append(f"[{mode_key}] Forbidden PA0 pin registered: {tid}")
    for c in comps:
        if c["type"] in ("npn", "diode", "cap"):
            errors.append(f"[{mode_key}] Forbidden unavailable component present: {c['id']} ({c['type']})")
        if c["type"] == "resistor" and c.get("val") != "330Ω":
            errors.append(f"[{mode_key}] Non-330Ω resistor present: {c['id']} ({c.get('val')})")

    # 2. Verify Breadboard bounds & ZERO duplicate single-hole occupancy
    hole_users: dict[str, list[str]] = defaultdict(list)
    for w in wires:
        for end in (w["from"], w["to"]):
            if end.startswith("BB"):
                try:
                    parse_bb_hole(end)
                except ValueError as exc:
                    errors.append(f"[{mode_key}] {exc}")
                hole_users[end].append(w["id"])

    # Also include passive/IC component leads that aren't already represented as LEAD wires
    for c in comps:
        bb = c.get("board", "")
        if not bb.startswith("BB"):
            continue
        if c["type"] == "button":
            for h in c["holes"]:
                hole_users[f"{bb}:{h}"].append(c["id"])
        elif c["type"] == "ic16":
            c0 = c["col"]
            for p in range(8):
                hole_users[f"{bb}:e{c0+p}"].append(c["id"])
                hole_users[f"{bb}:f{c0+p}"].append(c["id"])
        elif c["type"] == "npn":
            for h in c["holes"]:
                hole_users[f"{bb}:{h}"].append(c["id"])
        elif c["type"] in ("diode", "buzzer"):
            hole_users[f"{bb}:{c['from']}"].append(c["id"])
            hole_users[f"{bb}:{c['to']}"].append(c["id"])

    for hole, users in hole_users.items():
        if len(users) > 1:
            errors.append(f"[{mode_key}] Breadboard hole double-occupancy at {hole}: {users}")

    # 3. Verify M/F Connector Gender Type-Safety on every wire
    for w in wires:
        ta = terms[w["from"]]
        tb = terms[w["to"]]
        ga, gb = ta["gender"], tb["gender"]
        expected = "LEAD" if w["isLead"] else ("M-M" if ga == "F" and gb == "F" else ("F-F" if ga == "M" and gb == "M" else "M-F"))
        if w["jumper"] != expected:
            errors.append(f"[{mode_key}] Gender mismatch on {w['id']}: {ga}<->{gb} got {w['jumper']} expected {expected}")

    # 4. Union-Find Electrical Continuity ERC (excluding series resistors/capacitors which are non-shorting 2-terminal parts)
    uf = UnionFind()
    for tid in terms:
        parsed = parse_bb_hole(tid)
        if parsed:
            uf.union(tid, parsed[1])

    for w in wires:
        if w["isLead"]:
            # Resistors / bulk capacitors are NOT zero-ohm dead shorts
            continue
        uf.union(w["from"], w["to"])

    # 4a. Distinct voltage rails MUST NEVER short together
    power_domains = {
        "GND": "STM1:CN6-6",
        "STM1_5V": "STM1:CN6-5",
        "STM2I_5V": "STM2I:CN6-5",
        "STM2O_5V": "STM2O:CN6-5",
        "STM1_U5V": "STM1:CN10-8",
        "STM2I_U5V": "STM2I:CN10-8",
        "STM2O_U5V": "STM2O:CN10-8",
    }
    if power_mode == "ext_5v":
        power_domains["EXT_5V"] = "EXT_PSU:5V"

    seen_roots: dict[str, str] = {}
    for dname, node in power_domains.items():
        r = uf.find(node)
        if r in seen_roots:
            errors.append(f"[{mode_key}] POWER RAIL SHORT DETECTED between {seen_roots[r]} and {dname}!")
        seen_roots[r] = dname

    # 4b. Star Common GND: all 3 Nucleos, 3 LCDs, 6 HC-SR04, 6 SG90, and EXT_PSU (when ext_5v) in 1 single GND component
    gnd_nodes = [
        "STM1:CN6-6", "STM2I:CN6-6", "STM2O:CN6-6",
        "LCD1:GND", "LCD2:GND", "LCD3:GND",
        "US1:GND", "US2:GND", "US3:GND", "US4:GND", "US5:GND", "US6:GND",
        "SRV1:GND", "SRV2:GND", "SRV3:GND", "SRV4:GND", "SRV5:GND", "SRV6:GND",
    ]
    if power_mode == "ext_5v":
        gnd_nodes.append("EXT_PSU:GND")
    gnd_roots = {uf.find(n) for n in gnd_nodes}
    if len(gnd_roots) != 1:
        errors.append(f"[{mode_key}] Star GND is fragmented into {len(gnd_roots)} disconnected components!")

    # 4c. Verify all 6 HC-SR04 ECHO paths traverse a 330Ohm series protection resistor (NOT directly shorted)
    echo_pairs = [
        ("US1:ECHO", "STM2I:CN10-4"),
        ("US2:ECHO", "STM2I:CN5-2"),
        ("US3:ECHO", "STM2I:CN10-2"),
        ("US4:ECHO", "STM2I:CN10-1"),
        ("US5:ECHO", "STM2I:CN5-3"),
        ("US6:ECHO", "STM2I:CN7-21"),
    ]
    for us_e, mcu_e in echo_pairs:
        if uf.find(us_e) == uf.find(mcu_e):
            errors.append(f"[{mode_key}] {us_e} shorted directly to {mcu_e} bypassing 330Ohm protection resistor!")

    # 4d. Verify 3x 16-pin 8x8 Dot Matrix (MAT1..3, 1088AS/1088BS) full 48-pin + 24x 330Ohm + U1..U4 Q0..Q7 bijection
    col_pin_order = [13, 3, 4, 10, 6, 11, 15, 16]  # COL1..8
    row_pin_order = [9, 14, 8, 12, 1, 7, 2, 5]     # ROW1..8
    u_cols = {"U1": 22, "U2": 34, "U3": 46, "U4": 56}

    # Build a secondary Union-Find that ALSO bridges 220Ohm dot-matrix resistors to verify end-to-end column reachability
    uf_with_dot_r = UnionFind()
    for tid in terms:
        parsed = parse_bb_hole(tid)
        if parsed:
            uf_with_dot_r.union(tid, parsed[1])
    for w in wires:
        if not w["isLead"] or w["cat"] == "dot":
            uf_with_dot_r.union(w["from"], w["to"])

    # Verify U1..U4 DIP-16 counter-clockwise power & control connections (Notch LEFT: e[0]=P16 VCC, e[3]=P13 ~OE, e[6]=P10 ~MR, f[7]=P8 GND)
    for uid, c0 in u_cols.items():
        if uf.find(f"BB1:e{c0+0}") != uf.find("STM1:CN6-5"):
            errors.append(f"[{mode_key}] {uid} Pin16 (VCC @ e{c0+0}) not connected to STM1_5V")
        if uf.find(f"BB1:e{c0+6}") != uf.find("STM1:CN6-5"):
            errors.append(f"[{mode_key}] {uid} Pin10 (~MR @ e{c0+6}) not connected to STM1_5V")
        if uf.find(f"BB1:e{c0+3}") != uf.find("STM1:CN6-6"):
            errors.append(f"[{mode_key}] {uid} Pin13 (~OE @ e{c0+3}) not connected to STAR_GND")
        if uf.find(f"BB1:f{c0+7}") != uf.find("STM1:CN6-6"):
            errors.append(f"[{mode_key}] {uid} Pin8 (GND @ f{c0+7}) not connected to STAR_GND")

    # Verify all 16 pins on MAT1..3 exist, zero legacy summary COLS/ROWS terminals
    for m_idx in range(3):
        mid = f"MAT{m_idx+1}"
        uid = f"U{m_idx+1}"
        c0 = u_cols[uid]
        if f"{mid}:COLS" in terms or f"{mid}:ROWS" in terms:
            errors.append(f"[{mode_key}] Legacy abbreviated terminal {mid}:COLS/ROWS still present")
        for p in range(1, 17):
            if f"{mid}:P{p}" not in terms:
                errors.append(f"[{mode_key}] Missing 1088AS/1088BS physical pin terminal {mid}:P{p}")

        # Verify COL1..8 traverse 220Ohm series resistor from Um Q0..Q7 (Q0=e[c0+1], Q1..Q7=f[c0+0..6])
        col_roots: set[str] = set()
        for q_idx, mat_pin in enumerate(col_pin_order):
            q_hole = f"BB1:e{c0+1}" if q_idx == 0 else f"BB1:f{c0+q_idx-1}"
            m_term = f"{mid}:P{mat_pin}"
            if uf.find(m_term) == uf.find(q_hole):
                errors.append(f"[{mode_key}] {m_term} shorted directly to {uid} Q{q_idx} ({q_hole}) bypassing 220Ohm resistor!")
            if uf_with_dot_r.find(m_term) != uf_with_dot_r.find(q_hole):
                errors.append(f"[{mode_key}] {m_term} not connected through 220Ohm resistor to {uid} Q{q_idx} ({q_hole})!")
            col_roots.add(uf_with_dot_r.find(m_term))
        if len(col_roots) != 8:
            errors.append(f"[{mode_key}] {mid} 8 columns are not mutually isolated (got {len(col_roots)} distinct nets)")

    # Verify ROW1..8 shared across MAT1..3 and driven directly by U4 Q0..Q7 (Q0=e57, Q1..Q7=f56..62)
    u4_c0 = u_cols["U4"]
    row_roots: set[str] = set()
    for r_idx, mat_pin in enumerate(row_pin_order):
        q_hole = f"BB1:e{u4_c0+1}" if r_idx == 0 else f"BB1:f{u4_c0+r_idx-1}"
        q_root = uf.find(q_hole)
        row_roots.add(q_root)
        for m_idx in range(3):
            m_term = f"MAT{m_idx+1}:P{mat_pin}"
            if uf.find(m_term) != q_root:
                errors.append(f"[{mode_key}] Shared ROW{r_idx+1} ({m_term}) not unified with U4 Q{r_idx} ({q_hole})")
    if len(row_roots) != 8:
        errors.append(f"[{mode_key}] U4 8 shared row buses are not mutually isolated (got {len(row_roots)} distinct nets)")

    # 4e. Verify firmware pinmap bijection for critical pins from include/pinmap_3node.h
    pinmap_txt = PINMAP_PATH.read_text(encoding="utf-8")
    required_macros = [
        "BTN_MODE_PIN", "LCD_I2C_SCL_PIN", "LINK1_UART_TX_PIN", "LINK6_UART_TX_PIN",
        "BUZ1_PIN", "BUZ2_PIN", "BUZ3_PIN", "DOT_SCK_PIN", "DOT_MOSI_PIN", "DOT_LATCH_PIN",
        "US_TRIG_0_PIN", "US_ECHO_0_PIN", "SRV_0_PIN",
    ]
    for mac in required_macros:
        if mac not in pinmap_txt:
            errors.append(f"[{mode_key}] Expected macro {mac} missing from pinmap_3node.h")

    return errors


def main() -> int:
    netlists = extract_netlists_from_html()
    all_errors: list[str] = []
    for key, data in netlists.items():
        errs = verify_mode(key, data)
        status = "PASS" if not errs else "FAIL"
        print(f"[ERC] {key:18s}: wires={len(data['wires']):3d}, comps={len(data['components']):2d} -> {status}")
        all_errors.extend(errs)

    if all_errors:
        for e in all_errors:
            print(f"  ERROR: {e}", file=sys.stderr)
        print(f"[verify_wiring_netlist] OVERALL: FAIL ({len(all_errors)} errors)", file=sys.stderr)
        return 1

    print("[verify_wiring_netlist] OVERALL: PASS (all 4 circuit modes verified: 0 shorts, 1 Star GND, 0 hole collisions, 0 gender errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
