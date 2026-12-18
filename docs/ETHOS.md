# Architectural Invariant Contract (`ETHOS.md`)

This document locks the architectural forces, decomposition axis, and mechanically verifiable invariants for PRISM (`stm32-prism`, 3x `STM32F411RE`) under the 2026-12-18 Option A Coprime `P=5` EERUF TDM & 1-Hand 2D Continuous Theremin architecture.

## 1. Dominant Forces Snapshot
- **F1 — Measured Sensor Array Geometry & Acoustic Multipath**: Physical HC-SR04 spacing is `{76, 86, 86, 76, 81} mm` (`405 mm` total span, `26 mm` internal T–R offset); fixed-PRI TDM aliases stationary room reverberations (shelf, ceiling, wall, 2nd/3rd bounces) into coherent ghosts, while `CH1` exhibits `75..85 ms` module holdoff.
- **F2 — Coprime `P=5` EERUF TDM at `30.3 Hz`**: `STM2-I` executes 2-TX Far-Pair TDM (`{0,3}, {1,4}, {2,5}` across `243..248 mm` separation) with coprime `P=5` staggered slot delays `[7, 11, 15, 9, 13] ms` (`gcd(5,3)=1`, `165 ms` super-period, `30.3 Hz` full-array scan rate, `>= 1 ms` margin above `6 ms` echo timeout) paired with 3-state `2-of-3` coincidence + `median3` (`C2_eeruf_p5_30hz_2of3`).
- **F3 — Pure C99 Functional Core + Thin HAL Shells**: Pure integer `common_core/us_eeruf.{h,c}` (zero HAL, zero float, `<= 256 B` static RAM) and `common_core/theremin_core.{h,c}` (zero HAL, 2D Huber-MAP Gauss-Newton localization + 1-Euro filter + wave solver) isolate all algorithmic state from thin HAL shells (`node_stm1/`, `node_stm2_i/`, `node_stm2_o/`).
- **F4 — Real-Time & Fail-Closed Safety**: `100 MHz` 3-node system enforces zero runtime blocking calls (`INV-2=0`), 100% 5V-tolerant `FT` echo pins (`PC6..9`, `PB6..7`; `PA0` strictly forbidden, `INV-3=0`), verified-only `no_rise` hold with `<= 120 ms` disconnect Fail-Closed to `600 mm`, `300 ms` link watchdog mute (`CCR=0`), servo clamp `[600, 2400] us`, and slew `<= 35 us / 20 ms`.

## 2. Selected Decomposition Axis (2026-12-18 Option A Locked)
- **Selected — Option A (`C2_eeruf_p5_30hz_2of3` + Pure C99 Functional Core + Thin HAL Shells)**:
  - `STM2-I` IC ISR records only raw rising/falling `TIM3`/`TIM4` timestamps lock-free; main loop atomically consumes each capture/timeout once per fired slot and feeds `us_eeruf_step_channel()` (`0` ISR/main-loop filter race).
  - Verified-only `no_rise` hold bridges `CH1` `75..85 ms` holdoff without ever holding unverified 1-ping ghosts, while genuine open-air timeouts (`had_rise=1`) drop immediately to `600 mm`.
  - `STM1` runs `common_core/theremin_core.{h,c}` for continuous 2D horizontal pitch (`GLIDE`/`PENTA`/`MAJOR`) and vertical wave excitation across 24x8 dot matrix and 6x SG90 servos.
- **Rejected Alternatives**: Fixed-PRI raw/2-ping (`B0/B1/B2`: `33.7..51.6%` empty ghosts or `<30 Hz`), `P=3` stagger (`44.0%` `CH1` phase-lock ghosts), and `C1`/`C3` (`2-of-2` masking dropout or even-delay resonance).

## 3. Locked 4-Column Ethos Contract

| Principle / Boundary | Structural & Code Invariant (1-line) | Explicit Non-Goals | Mechanical Verification Oracle (`E2`) |
|---|---|---|---|
| **Functional Core + Thin HAL Split** | `common_core/` (`us_eeruf.{h,c}`, `theremin_core.{h,c}`, `pkt_codec.{h,c}`, `crc16.{h,c}`) has `0` HAL/CMSIS references (`stm32f4xx`, `HAL_*`); `us_eeruf` uses `0` floats and `<= 256 B` RAM; runtime shells have `0` blocking `HAL_Delay`/`HAL_UART_Receive`/`HAL_UART_Transmit`/`LCD_Clear` calls and `0` `PA0` pins. | No filter logic inside `TIM3`/`TIM4` ISR, no HAL calls inside `common_core/`, no ad-hoc hotfixes in node shells. | `python scripts/verify_invariants.py` (`INV-1=0, INV-2=0, INV-3=0`) & `make test_host` (`-std=c99 -O2 -Wall -Wextra -Werror`). |
| **Fail-Closed Safety** | Wire disconnect (`EV_NO_RISE` streak `> 2` or elapsed `>= 110 ms`) forces `600 mm` in `<= 120 ms`; unverified ghosts are never held; open-air (`had_rise=1`) drops immediately to `600 mm`; invalid `ch >= 6`/`ev > 2` falls back to `600 mm`; `300 ms` link loss forces buzzer `CCR=0` and slews servos to `1500 us` in `[600, 2400] us` at `<= 35 us / 20 ms`. | No optimistic ghost hold, no weakening of `FT` pin constraints or servo slew/range clamps. | `tests/test_core` unit + fault-injection tests, `check_invariants.py` (`7/7 PASS`), and `verify_invariants.py`. |
| **Environment Oracle > Plausibility** | Every algorithmic change must clear paired multi-seed digital-twin gates (`probe_gate.py`, `check_invariants.py`), bit-exact `276/276` C99 equivalence (`check_equivalence.py`, `max_abs_err = 0.0`), host tests (`make test_host`), and 3-node ARM cross-build (`cross_build_remote.py`) before board flashing. | No blind firmware tuning or flashing without simulation, equivalence, and cross-build proof. | `probe_gate.py` (`PASS`), `check_invariants.py` (`PASS`), `check_equivalence.py` (`276/276`, `0.0` err), `make test_host`, `cross_build_remote.py`. |

## 4. Verification Suite Commands
```bash
python scripts/verify_invariants.py
wsl -e bash -lc "cd /mnt/d/Project_Dir/STM && make test_host"
python scripts/cross_build_remote.py
```
