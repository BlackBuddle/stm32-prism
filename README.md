<div align="center">

<img src="docs/assets/prism-icon.png" alt="PRISM Icon" width="136" />

# PRISM (`stm32-prism`)

**P**acket-**R**outed **I**nter-**S**TM32 **M**ulti-IO

*A 3-Node `STM32F411RE` Distributed Firmware Architecture for Real-Time Multi-Sensor & Multi-Actuator Control*
*(Reference Application: 6-Channel Ultrasonic Theremin & Coupled Servo Wave Sculpture)*

[![MCU](https://img.shields.io/badge/MCU-STM32F411RE%20(100MHz)-03234B?logo=stmicroelectronics&logoColor=white)](include/pinmap_3node.h)
[![Language](https://img.shields.io/badge/Core-Pure%20C99%20%2F%20GNU11-A8B9CC?logo=c&logoColor=black)](common_core/)
[![Protocol](https://img.shields.io/badge/Protocol-14B%20Dual--QoS%20%40%20460.8kbps-007ACC)](include/pkt_protocol.h)
[![Tests](https://img.shields.io/badge/Host%20Tests-C99%20Unit%20%2B%2015--Seed%20Verified-2EA44F)](experiments/c99_verification/c99_15seed_report.md)
[![Wiring](https://img.shields.io/badge/Breadboard%20Netlist-241%20Wires%20PASS-2EA44F)](scripts/verify_wiring_netlist.py)
[![License](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)

</div>

---

## Overview

**PRISM** (**P**acket-**R**outed **I**nter-**S**TM32 **M**ulti-IO) demonstrates how three `NUCLEO-F411RE` boards collaborate over deterministic, zero-blocking UART DMA links to coordinate **6 ultrasonic sensors**, **6 micro-servos**, **3 harmonic audio buzzers**, **24×8 LED dot-matrix displays**, and **3 local I2C LCD UI panels**.

Instead of coupling HAL drivers directly to application logic, PRISM enforces a strict **Functional Core / Imperative Shell** architecture:

- **`common_core/` (Pure C99, 0 HAL dependencies)**: CRC-16/CCITT-FALSE, 14-byte streaming packet codec, 2-stage binding FSM, 4-layer anti-crosstalk & C3-guarded 2-hand tracker, Schmitt-trigger 3-voice chord allocator, 1D damped coupled wave solver, and 24×8 dot-matrix renderer.
- **`common_ui/` & `common_hal/`**: Non-blocking 10 Hz incremental dirty-cell HD44780 LCD driver (`<= 4` chars/pass), circular DMA UART with `FE/NE/ORE` cable-pull recovery, `DWT->CYCCNT` 10 ns timer, and button gesture decoder.
- **`node_stm1/`, `node_stm2_i/`, `node_stm2_o/`**: Thin per-board hardware shells compiling into independent ARM Cortex-M4F firmware images.

---

## System Architecture

```mermaid
flowchart LR
    subgraph STM2I["STM2-I (Input Node)"]
        US["6x HC-SR04 Ultrasonic<br/>100% 5V-FT Input Capture<br/>18 ms 3-Slot TDM"]
        UI2I["16x2 I2C LCD + 4 Buttons"]
    end

    subgraph STM1["STM1 (Central Hub & Router)"]
        CORE["Pure C99 Functional Core<br/>2-Hand C3 Tracker · 3-Voice Chord<br/>1D Coupled Wave Solver"]
        AUD["3x Passive Buzzers<br/>TIM1 / TIM3 / TIM4"]
        DOT["3x 8x8 Dot Matrix (24x8)<br/>SPI2 + 74HC595 x4 @ 1 kHz"]
        UI1["16x2 I2C LCD + 4 Buttons"]
    end

    subgraph STM2O["STM2-O (Output Node)"]
        SRV["6x SG90 Servos (50 Hz PWM)<br/>Clamp [600, 2400] us<br/>Slew <= 35 us/20 ms + Soft-Start"]
        UI2O["16x2 I2C LCD + 4 Buttons"]
    end

    PC["PC Telemetry / CSV Logger<br/>USART2 ST-LINK VCP @ 115.2 kbps"]

    US -->|"USART1 Circular DMA<br/>14B Dual-QoS @ 460.8 kbps<br/>PKT_TYPE_SENSOR_6CH"| CORE
    CORE -->|"USART6 <-> USART1 DMA<br/>14B Dual-QoS @ 460.8 kbps<br/>PKT_TYPE_SERVO_6CH"| SRV
    CORE --> AUD
    CORE --> DOT
    STM1 -.->|"CSV Stream"| PC
```

### Node Responsibilities

| Node | Role | Peripherals & Timing | Firmware Target |
| :--- | :--- | :--- | :--- |
| **`STM1`** | Central Hub & Dual-UART Router | `USART1` (`STM2-I`) + `USART6` (`STM2-O`) @ `460.8 kbps`, 3× independent timer buzzers (`PA8`/`PB4`/`PB6`), `SPI2` `74HC595`×4 → `24×8` dot matrix (`1 kHz` scan) | `build/node_stm1.{elf,bin}` |
| **`STM2-I`** | 6-Channel Ultrasonic Sensor Node | 6× `HC-SR04` on 100% 5V-tolerant `FT` pins (`PC6..9`, `PB6..7`), `1 µs` hardware Input Capture, `18 ms` 3-slot TDM (`{1,4}→{2,5}→{3,6}`) + `Echo-Busy` interlock | `build/node_stm2_i.{elf,bin}` |
| **`STM2-O`** | 6-Channel Servo Wave Actuator Node | 6× `SG90` 50 Hz PWM (`PC6..9`, `PB6..7`), `[600, 2400] µs` hard clamp, `<= 35 µs / 20 ms` slew limiter, `30 ms` staggered soft-start | `build/node_stm2_o.{elf,bin}` |

---

## 14-Byte Dual-QoS Binary Packet Protocol

Defined in [`include/pkt_protocol.h`](include/pkt_protocol.h), all inter-MCU traffic uses a fixed 14-byte little-endian frame over `460,800 bps` 8N1 UART DMA (`0.304 ms` 1-hop / `0.608 ms` 2-hop serialization latency):

| Byte Offset | `0` | `1` | `2` | `3` | `4` | `5 .. 11` | `12 .. 13` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Field** | `SOF0` | `SOF1` | `type_qos` | `seq` | `session_id` | `payload[7]` | `crc16_le` |
| **Spec** | `0xAA` | `0x55` | `(qos<<7) \| type` | `0..255` | `0` (unbound) / `1..254` | 56 bits (`6×9-bit` ch + 2 flags) | `CRC-16/CCITT-FALSE` (`0x1021`) |

- **Dual-QoS Planes**:
  - `PKT_QOS_STREAM (0)`: Best-effort real-time latest-wins (`PKT_TYPE_SENSOR_6CH`, `PKT_TYPE_SERVO_6CH`) — zero head-of-line blocking.
  - `PKT_QOS_CONTROL (1)`: Reliable control plane (`PKT_TYPE_READY_IND`, `PKT_TYPE_BIND_GRANT`, `PKT_TYPE_MODE_SYNC`, `PKT_TYPE_ACK`) with sequence tracking and `15 ms × 3` retries.
- **2-Stage Binding & Fail-Closed Watchdog**:
  - State machine: `BOOT → LINKED → READY_WAIT → BOUND_RUN → SAFE_HOLD`.
  - Any `CRC-16` mismatch is dropped immediately (`0%` corrupted pass-through).
  - If heartbeats (`100 ms` period) are lost for **`300 ms`**, outputs fail closed: buzzers cut to `CCR = 0` (`0 mA` coil draw) and all 6 servos slew safely to `1500 µs` (`90°`).

---

## Engineering Guarantees & Quantitative Verification

Architectural contracts are documented in [`docs/ETHOS.md`](docs/ETHOS.md) and mechanically enforced by automated checks:

### 1. C99 Core 15-Seed Verification ([Full Report](experiments/c99_verification/c99_15seed_report.md))

| Claim / Metric | Baseline (Mean) | PRISM C99 + C3 Guard | Improvement / Verdict |
| :--- | ---: | ---: | :---: |
| **C1**: Composite Tracking Error | `295.744` | **`58.392`** | **`-80.26%` · PASS** |
| **C2**: False Ghost Triggers (`/min`) | `1840.0` | **`433.3`** | **`-76.5%` · PASS** |
| **C3**: Pitch Chatter (`flips/s`) | `0.317` | **`0.000`** | **Zero Chatter · PASS** |
| **C4**: USB 2-Servo Port Peak Current (`mA`) | `1180.0` | **`336.0`** | **`< 500 mA` Safe · PASS** |

### 2. Static & Electrical Safety Gates

| Verification Gate | Command | Verified Result |
| :--- | :--- | :--- |
| **Pure Core / Zero Blocking / No `PA0`** | `python scripts/verify_invariants.py` | `common_core` HAL refs = `0`, runtime blocking calls = `0`, `PA0` (`3.3V` TC pin) refs = `0` |
| **Host C99 Unit & Fuzz Tests** | `make test_host` | `-std=c99 -O2 -Wall -Wextra -Werror` — bit-flip CRC, watchdog, NaN/fuzz & UI dirty-cell PASS |
| **Interactive Wiring Netlist Audit** | `python scripts/verify_wiring_netlist.py` | `241` wires verified (`ext_5v` & `u5v_split` modes): `0` shorts, `0` hole collisions, single `330 Ω` BOM |
| **ARM Cortex-M4F Cross-Build** | `make firmware` | 3 independent `.elf` / `.bin` / `.map` targets (`node_stm1`, `node_stm2_i`, `node_stm2_o`) with `0` warnings |

---

## Hardware Wiring & Interactive Breadboard Viewer

This repository includes a self-contained **interactive breadboard wiring viewer** and field checklist designed for classroom/lab assembly with a simplified **single-value resistor BOM (`330 Ω × 33`)** (no external NPN transistors, diodes, or electrolytic capacitors required):

- **Interactive Wiring Guide**: Open [`docs/wiring_breadboard_interactive.html`](docs/wiring_breadboard_interactive.html) directly in any browser (step-by-step wiring order, board/bus filters, power mode toggle between External 5V & Split U5V, orthogonal wire routing).
- **Hardware Checklist & Flashing Guide (KR)**: [`docs/wiring_check.md`](docs/wiring_check.md)

### Dot-Matrix Polarity Note (`1088BS` vs `1088AS`)

The default firmware is configured for **`1088BS`** (Common-Anode rows / Active-Low columns). If your physical 16-pin 8×8 LED matrices are marked **`1088AS`** on the side, flip the polarity switches in [`include/pinmap_3node.h`](include/pinmap_3node.h#L68-L69) to `0U` and rebuild `STM1`:

```c
#define DOT_ROW_ACTIVE_HIGH         1U  /* Set to 0U for 1088AS */
#define DOT_COL_ACTIVE_LOW          1U  /* Set to 0U for 1088AS */
```

> **Electrical Safety Rule**: Never short `+5V` / `U5V` rails across the three Nucleo boards (tie **Star Common `GND`** only), and never wire a 5V `HC-SR04` `ECHO` line to `PA0` (`3.3V`-only `TC` pin).

---

## Quick Start

### 1. Run Host C99 Unit Tests & Static Checks (Linux / macOS / WSL)

```bash
# Compile & run C99 functional core + non-blocking UI tests
make test_host

# Verify architectural invariants (0 HAL in core, 0 blocking calls, 0 PA0 refs)
python3 scripts/verify_invariants.py

# Verify breadboard wiring netlist (241 wires, 0 shorts/collisions)
python3 scripts/verify_wiring_netlist.py
```

### 2. Cross-Compile All 3 STM32F411RE Firmware Images

Requires `arm-none-eabi-gcc` in `PATH` (or override `ARM_PREFIX=/path/to/arm-none-eabi-`):

```bash
make firmware
```

Outputs:
- `build/node_stm1.{elf,bin,map}`
- `build/node_stm2_i.{elf,bin,map}`
- `build/node_stm2_o.{elf,bin,map}`

### 3. Flash & Run Built-In `HW_DIAG` Self-Test

```bash
STM32_Programmer_CLI -c port=SWD -w build/node_stm1.elf   -v -rst
STM32_Programmer_CLI -c port=SWD -w build/node_stm2_i.elf -v -rst
STM32_Programmer_CLI -c port=SWD -w build/node_stm2_o.elf -v -rst
```

- **Standalone `HW_DIAG` Mode**: Hold `PC10` (`BTN_MODE`) while resetting any board to verify sensors, servos, buzzers, dot-matrix, and LCD independently without inter-MCU links.
- **PC Telemetry Capture**: `python3 scripts/capture_exp_serial.py --port COM3 --duration 30` (requires `pyserial`).

---

## Directory Layout

```text
stm32-prism/
├── include/            # Frozen 3-node pinmap (pinmap_3node.h) & 14B Dual-QoS protocol (pkt_protocol.h)
├── common_core/        # Pure C99 functional core (CRC16, codec, 2-hand C3 tracker, chord, wave, dot-matrix)
├── common_ui/          # Non-blocking 16x2 HD44780 dirty-cell view & button gesture decoder
├── common_hal/         # Shared 100 MHz clock, DWT 10 ns timer, circular DMA UART, boot-probed LCD adapter
├── node_stm1/          # Central Hub shell (Dual-UART router, SPI2 74HC595x4, 3-timer buzzers)
├── node_stm2_i/        # Input Node shell (6ch FT Input Capture ultrasonic TDM)
├── node_stm2_o/        # Output Node shell (6ch 50 Hz SG90 servo wave + slew/soft-start)
├── tests/              # Host C99 unit, UI, and numerical equivalence test suites
├── scripts/            # Invariant checker, wiring netlist verifier, ST-LINK VCP telemetry logger
├── docs/               # Interactive breadboard HTML, ETHOS contract, hardware checklist & photos
├── experiments/        # C99 15-seed verification report (c99_verification/)
├── vendor/             # Minimal read-only STM32CubeF4 HAL/CMSIS & BSP snapshot for turnkey builds
├── Makefile            # Unified host test & ARM Cortex-M4F 3-target build system
└── DESIGN.md           # Interactive wiring viewer visual & UI token specification
```

---

## License

User firmware, core algorithms, verification scripts, and documentation are released under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE) (see [NOTICE](NOTICE) for third-party attribution).
Third-party drivers under `vendor/Drivers/` retain their original licenses (`BSD-3-Clause` for STM32CubeF4 HAL, `Apache-2.0` for ARM CMSIS), both compatible with AGPL-3.0.
