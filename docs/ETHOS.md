# Architectural Invariant Contract (`ETHOS.md`)

This document records the non-negotiable architectural boundaries for the PRISM (`stm32-prism`) 3-MCU `STM32F411RE` firmware. All invariants are mechanically verified by `scripts/verify_invariants.py`, `scripts/verify_wiring_netlist.py`, `make test_host`, and `make firmware`.

## 4-Column Invariant Contract

| Principle / Boundary | Structural & Code Invariant (1-line) | Explicit Non-Goals | Mechanical Verification Oracle (`E2`) |
|---|---|---|---|
| **Functional Core, Imperative Shell** | `common_core/*` must contain `0` occurrences of `stm32f4xx` or `HAL_*` symbols and compile cleanly under host C99 (`-Wall -Wextra -Werror`). | Never call `HAL_GPIO_*`, `HAL_UART_*`, or `HAL_GetTick()` inside `common_core/` for convenience. | `python scripts/verify_invariants.py` (`common_core` HAL count = `0`) & `make test_host` exit `0`. |
| **Hard RT vs UI Timing Boundary** | Runtime firmware (`common_ui/`, `common_hal/`, `node_stm1/`, `node_stm2_i/`, `node_stm2_o/`) must contain `0` calls to `HAL_Delay(`, blocking `HAL_UART_Receive(`, blocking `HAL_UART_Transmit(`, or `LCD_Clear(`; LCD flushes at `<= 10 Hz` with `<= 4` dirty chars/pass and auto-skips if I2C backpack is absent. | Give up blocking LCD boot/scroll animations and synchronous UART printfs in runtime loops. | `python scripts/verify_invariants.py` (runtime blocking calls = `0`) & `tests/test_ui` exit `0`. |
| **Fail-Closed Actuator & Audio Gate** | Any `CRC16-CCITT` mismatch is discarded (`0%` corrupted pass-through); `300 ms` Heartbeat loss or `UNBOUND`/`SAFE_HOLD` immediately sets buzzer `CCR1 = 0` (LOW = `0 mA` coil draw) and slews all 6 servos to `1500 us` (`90 deg`) clamped within `[600, 2400] us` at `<= 35 us / 20 ms`. | Never hold the last pitch or servo angle on communication loss (no best-effort hold). | `tests/test_core` (bit-flip, watchdog, NaN/fuzz tests) exit `0`. |
| **Lead-Cluster & 2-Hand Stability (C3 Guard)** | Primary lead pitch locks to the maximum proximity-weight cluster (`argmax W_k`) until a secondary cluster (`W_second >= 25 mm`) persists for `>= 3` consecutive frames; `PA0` (`TC` 3.3V-only pin) is never referenced anywhere. | Never allow a 1-2 frame far crosstalk/ceiling echo on an outer channel to hijack lead melody pitch. | `experiments/c99_verification/c99_15seed_report.md` (`note_chatter_flips_per_s == 0.0`) & `verify_invariants.py` (`PA0` count = `0`). |

## Verification Suite Commands
```bash
python3 scripts/verify_invariants.py
python3 scripts/verify_wiring_netlist.py
make test_host
make firmware
```
