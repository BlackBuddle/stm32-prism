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
