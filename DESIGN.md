# DESIGN.md — STM32 3-Node Breadboard Wiring Workbench
> Based on Astryx design-structure principles (MIT, Copyright (c) 2026 Meta Platforms, Inc.) and owner `design-taste.md` (`D-01`/`D-02`).

## 1. Visual Direction & Token Skeleton (`:root`)
- **Tone**: Engineering / tool-grade dark high-contrast workbench (Linear/Grafana information density). Zero AI slop: no purple/magenta gradients, no neon glows, no emoji labels, no looping pulse animations.
- **Surfaces & Borders**: `--bg-0: #0b0e14`, `--bg-1: #111620`, `--bg-2: #171e2b`, `--border-hairline: #263042`, `--border-strong: #3a475e`.
- **Text**: `--fg-1: #e6edf3`, `--fg-2: #9aa7b8`, `--fg-muted: #6e7b8e` (`WCAG AA >= 4.5:1`).
- **Semantic Wire & Status Palette**:
  - `5V / U5V`: `#e05252` | `3.3V`: `#e3943b` | `GND`: `#4a90d9` | `UART`: `#2bb6a8`
  - `TRIG`: `#d6a336` | `ECHO (+1kOhm)`: `#52b788` | `SERVO PWM`: `#e07a3d`
  - `BUZZER`: `#d96b94` | `SPI2 / 74HC595`: `#5b9bd5` | `I2C LCD`: `#8cb369` | `BTN`: `#a492d1`
  - `Status`: `ok #3fb950`, `warn #d29922`, `err #f85149`.
- **Terminal Gender Glyphs**: `Male (수핀)` = solid gold square (`#e5b84b`), `Female (암소켓)` = hollow dark circle/square with crisp border (`#0b0e14` fill + `#cbd5e1` stroke).
- **Typography**: `--font-sans: 'Pretendard', 'Malgun Gothic', system-ui, sans-serif`, `--font-mono: 'JetBrains Mono', 'Consolas', monospace`; `font-variant-numeric: tabular-nums`; `word-break: keep-all`.
- **Spacing & Radius**: `4 / 8 / 12 / 16 / 24 px`; controls `6 px`, cards `8 px`, panels `10 px`; motion `<= 120 ms` (`prefers-reduced-motion: reduce` disables transitions).

## 2. Layout & Physical Defect Budget
- **Shell**: `100vh` 3-pane CSS Grid (`272px` Left Signal/Net Navigator | `1fr` Zoom/Pan SVG Stage | `336px` Right Focus Inspector) with `overflow: hidden` on outer shell and explicit local `overflow-y: auto` on side panes (`min-height: 0; min-width: 0`).
- **Target Viewports**: `1440x900` and `1280x800` (`scrollWidth <= clientWidth`, `0` clipped controls, `0` overlapping labels, verified via `ui_probe.py`).
- **Focus Interaction**: Hover previews full electrical net + series-resistor companion + connected breadboard 5-pin strip / 25-hole half-rail; click locks focus (`Esc` unlocks); unrelated wires dim to `opacity: 0.10`.

---

## 3. PRISM Studio (PC Control & Virtual Instrument Console)
- **Visual Direction**: Matches the dark engineering workbench palette with warm brass gold instrument accents (`#f0b429`) and crisp semantic states — strictly zero purple/magenta gradients, zero neon CSS glow blur, zero emoji labels (crisp inline SVG iconography only), and zero external CDN dependencies (100% offline).
- **Studio Token Palette**:
  - Surfaces & borders: `--bg-0: #0b0e14`, `--bg-1: #111620`, `--bg-2: #171e2c`, `--border-hairline: #263042`
  - Primary instrument accent: `--accent-gold: #f0b429`, `--accent-gold-dim: #b4821a`
  - Semantic states: `--ok: #10b981`, `--warn: #f59e0b`, `--fault: #ef4444`, `--telemetry: #38bdf8`, `--muted: #64748b`
  - Text hierarchy: `--text-0: #f1f5f9`, `--text-1: #cbd5e1`, `--text-2: #94a3b8`
- **Typography**: `Pretendard, "SUIT", "Malgun Gothic", Inter, system-ui, sans-serif` with monospace `"JetBrains Mono", Consolas, monospace`, `word-break: keep-all`, and `font-variant-numeric: tabular-nums` on every live numeric readout.
- **Asset & Fallback Strategy**: Offline Nano Banana PNG stage & instrument artwork under `/assets/` (`orchestra-stage.png`, `inst-theremin.png`, `inst-violin.png`, `inst-piano.png`, `inst-trumpet.png`) loaded conditionally with graceful dark CSS architectural gradient + inline SVG fallbacks so zero broken images or 404 errors occur before assets arrive.
- **Layout Architecture (`1440x900` & `1280x800`, `0` horizontal overflow)**:
  - Persistent Top Command Bar: PRISM SVG mark, 3-node VCP status pills (`STM1`, `STM2-I`, `STM2-O`), Audio Routing switch (`PC 사운드 (부저 자동음소거)` vs `STM1 부저 전용`) + STM1-confirmed hardware buzzer badge, Input Source toggle (`LIVE 3-STM32` vs `SIM / MOUSE`), and 1-click `MASTER BIND`.
  - 4 Focused Workspace Tabs: `STAGE & SYNTH` (2D orchestra trajectory stage, Play-Along conductor guide, recorder/replay, oscilloscope, 4 instrument cards, bottom 24x8 dot-matrix & 6-servo wave twin strip), `HW CONTROL & LCD` (3x 16x2 HD44780 LCD mirrors + 3x4 Short/1.5s Long virtual button decks), `PIN DIAGNOSTICS` (full 3-board pin health scorecard with `5V-FT` and `PA0 PROTECTED` safety markers), and `LIVE LOGS` (3-node filterable serial console + raw command TX bar).
