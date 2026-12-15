#!/usr/bin/env python3
"""Friday E3 USART2 ST-LINK VCP telemetry collector for EXP-1..EXP-4 portfolio evidence."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "experiments" / "hw_e3_capture"


def parse_kv_line(line: str) -> dict[str, object] | None:
    if not line.startswith("$"):
        return None
    parts = line.strip().split(",")
    tag = parts[0][1:]
    rec: dict[str, object] = {"tag": tag, "host_ts": dt.datetime.now(dt.timezone.utc).isoformat()}
    for idx, item in enumerate(parts[1:]):
        if "=" in item:
            k, v = item.split("=", 1)
            try:
                rec[k] = int(v)
            except ValueError:
                try:
                    rec[k] = float(v)
                except ValueError:
                    rec[k] = v
        else:
            rec[f"f{idx}"] = item
    return rec


def main() -> int:
    ap = argparse.ArgumentParser(description="Capture STM1 USART2 CSV telemetry into JSONL/CSV.")
    ap.add_argument("--port", required=True, help="Serial port (e.g., COM3 or /dev/ttyACM0)")
    ap.add_argument("--baud", type=int, default=115200, help="Baud rate (default: 115200)")
    ap.add_argument("--duration", type=float, default=30.0, help="Capture duration in seconds")
    ap.add_argument("--exp", default="exp_live", help="Experiment label prefix")
    ap.add_argument("--out-dir", type=Path, default=DEFAULT_OUT, help="Output directory")
    args = ap.parse_args()

    try:
        import serial  # type: ignore
    except ImportError:
        print("ERROR: pyserial is required (`pip install pyserial`).", file=sys.stderr)
        return 1

    args.out_dir.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    jsonl_path = args.out_dir / f"{args.exp}_{stamp}.jsonl"
    raw_path = args.out_dir / f"{args.exp}_{stamp}.csv"

    count = 0
    t_end = time.monotonic() + args.duration
    print(f"[capture] Opening {args.port} @ {args.baud} bps for {args.duration:.1f}s -> {jsonl_path}")

    with serial.Serial(args.port, args.baud, timeout=0.2) as ser, \
         jsonl_path.open("w", encoding="utf-8") as jfh, \
         raw_path.open("w", encoding="utf-8") as rfh:
        while time.monotonic() < t_end:
            raw = ser.readline()
            if not raw:
                continue
            line = raw.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            rfh.write(line + "\n")
            parsed = parse_kv_line(line)
            if parsed is not None:
                jfh.write(json.dumps(parsed) + "\n")
                count += 1
                if count % 20 == 0:
                    print(f"[capture] {count} records captured: {line}")

    print(f"[capture] DONE: {count} records saved to {jsonl_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
