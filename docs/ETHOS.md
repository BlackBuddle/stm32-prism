# Architectural Invariant Contract (`ETHOS.md`)

This document locks the architectural forces, decomposition axis, and mechanically verifiable invariants for PRISM (`stm32-prism`, 3x `STM32F411RE`) under the 1-TX Non-Adjacent TDM & 1-Hand 2D Continuous Theremin architecture.

## 1. Dominant Forces Snapshot
- **F1 — Real-Time & Fail-Closed Safety**: `100 MHz` 3-node link must maintain zero runtime blocking calls (`INV-2=0`), 100% 5V-tolerant `FT` echo pins (`PA0` strictly forbidden, `INV-3=0`), `300 ms` watchdog mute (`CCR=0`), servo clamping `[600, 2400] us`, and slew `<= 35 us / 20 ms`.
- **F2 — Narrow Sensor Spacing & 2D Musical Feel**: `45 mm` HC-SR04 spacing with `±15 deg` beam overlap and an `85 mm` hand illuminates 2–3 adjacent channels simultaneously; dual-TX pairing causes multipath crosstalk, while Z-only quantization and repeated `median3` + `2-frame onset` cause ~150 ms lag, stuck pitch, and saturated inverted wave height.
- **F3 — Deterministic `STM2-I -> common_core` Pipeline**: `STM2-I` executes non-adjacent 1-TX 6-slot TDM (`0->3->1->4->2->5`, `12 ms/slot`, `10 ms` echo timeout) and streams raw 6-channel distances to `STM1`'s pure C99 `common_core/` without HAL coupling.

## 2. Selected Decomposition Axis
- **Selected — Option A (1-Hand 2D Continuous Theremin + 1-TX Non-Adjacent TDM + Pure C99 Functional Core)**:
  - Horizontal `X` (peak-local `±1` quadratic centroid + 1-Euro adaptive filter) drives continuous 2-octave exponential theremin pitch (`GLIDE` default; `PENTA`/`MAJOR` scale modes via `BTN_MODE`).
  - Vertical `Z` drives direct hand-height wave excitation (`hand UP -> wave UP`, calm when absent, full `5..45 cm` dynamic range across 24x8 dot matrix and 6x SG90 servos).
  - Full 6-channel horizontal span dedicated to 1-hand primary tracking eliminates cross-hand boundary interference.
- **Rejected — Option B (6-Zone Discrete Keyboard)**: Throws away sub-channel beam overlap super-resolution, introduces coarse 6-note horizontal jumps, and cannot deliver continuous theremin glide.

## 3. Locked 4-Column Ethos Contract

| Principle / Boundary | Structural & Code Invariant (1-line) | Explicit Non-Goals | Mechanical Verification Oracle (`E2`) |
|---|---|---|---|
| **Functional Core + Pipeline** | `common_core/` contains `0` HAL/clock/RNG references (`stm32f4xx`, `HAL_*`) and executes pure deterministic C99 (`-std=c99 -Wall -Wextra -Werror`) state transitions fed by `STM2-I` 1-TX TDM; runtime firmware has `0` blocking `HAL_Delay`/`HAL_UART_Receive`/`LCD_Clear` calls and `0` `PA0` pins. | No ad-hoc hardcoded pitch/wave hotfixes in `stm1_app.c` and no HAL calls inside `common_core/`. | `python scripts/verify_invariants.py` (`INV-1=0, INV-2=0, INV-3=0`) & `make test_host` exit `0`. |
| **Fail-Closed Safety** | `NaN`/`Inf`, echo timeout, `CRC16` mismatch, or `300 ms` link loss immediately forces buzzer `CCR=0` and slews all 6 servos to `1500 us` within `[600, 2400] us` at `<= 35 us / 20 ms`; spike gate rejects isolated 1-sample acoustic glitches without holding stale audio through noise. | No optimistic audio hold through noise/disconnect and no weakening of servo bounds or slew limits. | `tests/test_core` fault-injection/fuzz tests & `verify_invariants.py` (`INV-2=0, INV-3=0`). |
| **Environment Oracle > Plausibility + Wide Eyes, Narrow Hands** | Prove latency, crosstalk rejection, 2D tracking monotonicity, and float32 precision on a 15-seed digital twin via `probe_gate.py` and `check_invariants.py` before firmware porting, then prove host C99 + ARM cross-build parity. | No blind parameter flashing or unverified gain tweaks without simulation & C99 oracle proof. | `probe_gate.py` (Wilcoxon `p<0.05`, 95% CI `>0`) + `check_invariants.py` (`PASS`) + `cross_build_remote.py` (`PASS`). |

## 4. Verification Suite Commands
```bash
python scripts/verify_invariants.py
wsl -e bash -lc "cd /mnt/d/Project_Dir/STM && make test_host"
python scripts/cross_build_remote.py
```
