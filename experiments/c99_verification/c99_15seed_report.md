# C99 Production Core Parity & C3-Guard 15-Seed Verification

- **Legacy Golden Parity (`golden.jsonl`)**: `PASS` (`max_servo_diff_us = 0.000146`, `bins_exact = True`)
- **C3-Guarded Production C99 (`15 seeds`)**: `PASS`

| Claim / Metric | Baseline (Mean) | C99 Proposed + C3 Guard | Verdict |
|---|---:|---:|---|
| **C1**: Composite Error | `295.744` | `58.392` (`-80.26%`) | `PASS` |
| **C2**: False Ghost Triggers (`/min`) | `1840.0` | `433.3` | `PASS` |
| **C3**: Pitch Chatter (`flips/s`) | `0.317` | **`0.000`** | `PASS` |
| **C4**: USB 2-Servo Port Peak (`mA`, max) | `1180.0` | **`336.0`** (`< 500 mA`) | `PASS` |
