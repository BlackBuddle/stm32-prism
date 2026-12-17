"""Pure telemetry state, frozen wire protocol parser, pin health scorecard, and Auto-Mute supervisor.

Zero FastAPI or Win32 dependencies. Preserves the non-overlapping lock invariant:
`StudioState._lock` is always released before invoking `_tx_callback`.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
import re
import sys
import threading
import time
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple


def get_resource_base_dir() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent


_THIS_DIR = get_resource_base_dir()
WEB_DIR = _THIS_DIR / "web"
ASSETS_DIR = WEB_DIR / "assets"

EXPECTED_ASSETS: Tuple[str, ...] = (
    "orchestra-stage.png",
    "inst-handpan.png",
    "inst-pad.png",
    "inst-laserharp.png",
    "inst-marimba.png",
    "inst-harp.png",
    "inst-vocal.png",
    "inst-piano.png",
    "inst-theremin.png",
    "inst-trumpet.png",
    "inst-violin.png",
)

NODE_IDS: Tuple[str, ...] = ("stm1", "stm2_i", "stm2_o")
STALE_TIMEOUT_SEC = 1.0
MUTE_REASSERT_THROTTLE_SEC = 0.5

# Regex matching frozen $STAT1 / $STATI / $STATO key=value delimiters cleanly
# even when values contain commas (d=..., s=...) or spaces (r0=..., r1=...).
_KV_DELIM_RE = re.compile(
    r"(?:^|,)(ms|st|pi|po|sc|wp|oct|diag|mute|lcd|us|eI|eO|btn|pin|cal|hz|ceil|err|d|s|soft|r0|r1)="
)


def parse_kv_payload(payload: str) -> Dict[str, str]:
    """Parse frozen key=value telemetry payload preserving spaces and comma-lists."""
    matches = list(_KV_DELIM_RE.finditer(payload))
    result: Dict[str, str] = {}
    for idx, match in enumerate(matches):
        key = match.group(1)
        val_start = match.end()
        val_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(payload)
        result[key] = payload[val_start:val_end]
    return result


def _safe_int(val: Any, default: int = 0, base: int = 10) -> int:
    try:
        s = str(val).strip()
        if not s:
            return default
        if base == 16 and s.lower().startswith("0x"):
            return int(s, 16)
        return int(s, base)
    except (ValueError, TypeError):
        return default


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        return float(str(val).strip())
    except (ValueError, TypeError):
        return default


def _pad_lcd(text: str) -> str:
    clean = text.replace("\r", "").replace("\n", "")
    return clean[:16].ljust(16)


def decode_dot_hex48(hex_str: str) -> List[int]:
    """Decode 48 hex chars into 24 column bytes (0..255)."""
    s = hex_str.strip()
    if len(s) < 48:
        s = s.ljust(48, "0")
    out: List[int] = []
    for i in range(0, 48, 2):
        out.append(_safe_int(s[i : i + 2], 0, base=16) & 0xFF)
    return out


@dataclass
class NodeTelemetry:
    node: str
    port: Optional[str] = None
    connected: bool = False
    last_rx_ts: float = 0.0
    last_stat_ts: float = 0.0
    ms: int = 0
    state: str = "OFFLINE"
    lcd_ok: int = 0
    lcd_r0: str = "                "
    lcd_r1: str = "                "
    diag: int = 0
    btn_mask: int = 0
    pin_hex: str = "0000"
    pin_mask: int = 0
    # STM1 specific
    pi: str = "OFF"
    po: str = "OFF"
    scale: str = "CHROMATIC"
    wave_preset: str = "0"
    oct: int = 0
    mute: int = 0
    exec_us: int = 0
    crc_err_i: int = 0
    crc_err_o: int = 0
    # STM2-I specific
    cal: int = 0
    scan_hz: int = 0
    ceiling_mm: int = 0
    crc_err: int = 0
    distances_mm: List[int] = field(default_factory=lambda: [0] * 6)
    # STM2-O specific
    soft_hex: str = "00"
    soft_mask: int = 0
    servos_us: List[int] = field(default_factory=lambda: [1500] * 6)

    def link_status(self, now_ts: float) -> str:
        if not self.connected and self.last_stat_ts == 0.0 and self.last_rx_ts == 0.0:
            return "DISCONNECTED"
        ref_ts = max(self.last_stat_ts, self.last_rx_ts)
        if ref_ts == 0.0:
            return "CONNECTED" if self.connected else "DISCONNECTED"
        if (now_ts - ref_ts) > STALE_TIMEOUT_SEC:
            return "STALE"
        return "ONLINE"

    def to_dict(self, now_ts: float) -> Dict[str, Any]:
        age_ms = (
            int((now_ts - self.last_stat_ts) * 1000)
            if self.last_stat_ts > 0.0
            else None
        )
        return {
            "node": self.node,
            "port": self.port,
            "connected": self.connected,
            "link_status": self.link_status(now_ts),
            "age_ms": age_ms,
            "ms": self.ms,
            "state": self.state,
            "lcd_ok": bool(self.lcd_ok),
            "lcd_r0": self.lcd_r0,
            "lcd_r1": self.lcd_r1,
            "diag": self.diag,
            "btn_mask": self.btn_mask,
            "pin_hex": self.pin_hex,
            "pi": self.pi,
            "po": self.po,
            "scale": self.scale,
            "wave_preset": self.wave_preset,
            "oct": self.oct,
            "mute": bool(self.mute),
            "exec_us": self.exec_us,
            "crc_err_i": self.crc_err_i,
            "crc_err_o": self.crc_err_o,
            "cal": self.cal,
            "scan_hz": self.scan_hz,
            "ceiling_mm": self.ceiling_mm,
            "crc_err": self.crc_err,
            "distances_mm": list(self.distances_mm),
            "soft_hex": self.soft_hex,
            "soft_mask": self.soft_mask,
            "servos_us": list(self.servos_us),
        }


@dataclass
class PlayTelemetry:
    ms: int = 0
    hands: int = 0
    x100: int = 50
    x: float = 0.5
    z_mm: int = 0
    hz0: float = 0.0
    d0_pm: int = 0
    d1_pm: int = 0
    d2_pm: int = 0
    note: str = "---"
    ranges_mm: List[int] = field(default_factory=lambda: [0] * 6)
    dot_bytes: List[int] = field(default_factory=lambda: [0] * 24)
    last_rx_ts: float = 0.0

    def to_dict(self, now_ts: float) -> Dict[str, Any]:
        return {
            "ms": self.ms,
            "hands": self.hands,
            "x100": self.x100,
            "x": round(self.x, 4),
            "z_mm": self.z_mm,
            "hz0": round(self.hz0, 2),
            "d0_pm": self.d0_pm,
            "d1_pm": self.d1_pm,
            "d2_pm": self.d2_pm,
            "note": self.note,
            "ranges_mm": list(self.ranges_mm),
            "dot_bytes": list(self.dot_bytes),
            "fresh": self.last_rx_ts > 0.0 and (now_ts - self.last_rx_ts) <= STALE_TIMEOUT_SEC,
        }


def _link_is_active(state_str: str) -> bool:
    """Return True when link state represents an active link (1..3 or RUN), False for BOOT(0) / SAFE_HOLD(4)."""
    s = state_str.strip().upper()
    return s not in (
        "",
        "0",
        "4",
        "BOOT",
        "SAFE_HOLD",
        "SAFEHOLD",
        "OFF",
        "OFFLINE",
        "DOWN",
        "LOST",
        "FAULT",
        "NONE",
        "DISCONNECTED",
        "IDLE",
    )


def build_pin_scorecard(
    nodes: Dict[str, NodeTelemetry],
    play: PlayTelemetry,
    now_ts: float,
) -> Dict[str, Any]:
    """Compute complete 3-board pin health catalog & KPI scorecard."""
    rows: List[Dict[str, Any]] = []

    def _base_status(node: NodeTelemetry) -> Optional[str]:
        if not node.connected and node.last_stat_ts == 0.0:
            return "DISCONNECTED"
        if node.last_stat_ts == 0.0:
            return "STALE"
        if (now_ts - node.last_stat_ts) > STALE_TIMEOUT_SEC:
            return "STALE"
        return None

    def _add(
        board: str,
        pin: str,
        header: str,
        function: str,
        spec: str,
        value: str,
        status: str,
    ) -> None:
        rows.append(
            {
                "board": board,
                "pin": pin,
                "header": header,
                "function": function,
                "spec": spec,
                "value": value,
                "status": status,
            }
        )

    # ---- STM1 (19 pins: VCP, LD2, I2C1 LCD, 4x BTN, USART1 Link-I, USART6 Link-O, 3x BUZ, SPI2 Dot) ----
    n1 = nodes["stm1"]
    b1 = _base_status(n1)
    _add("STM1", "PA2", "ST-LINK VCP", "USART2_TX (PC Log)", "3.3V UART 115.2k", n1.port or "OFFLINE", b1 or "OK")
    _add("STM1", "PA3", "ST-LINK VCP", "USART2_RX (PC Cmd)", "3.3V UART 115.2k", n1.port or "OFFLINE", b1 or "OK")
    _add("STM1", "PA5", "CN10-11 / D13", "LD2 Status LED", "GPIO_OUT 3.3V", f"st={n1.state}", b1 or "OK")
    lcd1_st = b1 or ("OK" if n1.lcd_ok else "FAULT")
    lcd1_val = "I2C1 ACK (0x27/3F)" if n1.lcd_ok else "I2C1 NACK"
    _add("STM1", "PB8", "CN5-10 / D15", "I2C1_SCL (LCD)", "5V-FT Open-Drain", lcd1_val if not b1 else b1, lcd1_st)
    _add("STM1", "PB9", "CN5-9 / D14", "I2C1_SDA (LCD)", "5V-FT Open-Drain", lcd1_val if not b1 else b1, lcd1_st)
    for idx, (pin, hdr, fn) in enumerate(
        (
            ("PC10", "CN7-1", "BTN_MODE"),
            ("PC11", "CN7-2", "BTN_UP"),
            ("PC12", "CN7-3", "BTN_DOWN"),
            ("PC13", "CN7-23 / B1", "BTN_READY"),
        )
    ):
        pressed = bool(n1.btn_mask & (1 << idx))
        _add("STM1", pin, hdr, fn, "GPIO_IN Pull-Up", ("PRESSED" if pressed else "IDLE (HIGH)") if not b1 else b1, b1 or "OK")

    li_st = b1 or ("WARN" if (n1.crc_err_i > 0 or not _link_is_active(n1.pi)) else "OK")
    li_val = f"pi={n1.pi} err={n1.crc_err_i}" if not b1 else b1
    _add("STM1", "PA9", "CN5-1 / D8", "USART1_TX (Link-I)", "460.8k DMA TX", li_val, li_st)
    _add("STM1", "PA10", "CN9-3 / D2", "USART1_RX (Link-I)", "460.8k DMA RX", li_val, li_st)

    lo_st = b1 or ("WARN" if (n1.crc_err_o > 0 or not _link_is_active(n1.po)) else "OK")
    lo_val = f"po={n1.po} err={n1.crc_err_o}" if not b1 else b1
    _add("STM1", "PC6", "CN10-4", "USART6_TX (Link-O)", "460.8k DMA TX", lo_val, lo_st)
    _add("STM1", "PC7", "CN5-2 / D9", "USART6_RX (Link-O)", "460.8k DMA RX", lo_val, lo_st)

    buz_duties = (play.d0_pm, play.d1_pm, play.d2_pm)
    for idx, (pin, hdr, fn) in enumerate(
        (
            ("PA8", "CN9-8 / D7", "TIM1_CH1 (BUZ1)"),
            ("PB4", "CN9-6 / D5", "TIM3_CH1 (BUZ2)"),
            ("PB6", "CN5-3 / D10", "TIM4_CH1 (BUZ3)"),
        )
    ):
        if b1:
            bval = b1
        elif n1.mute:
            bval = "MUTED (PC AUDIO)"
        else:
            bval = f"{play.hz0:.0f} Hz / {buz_duties[idx] / 10.0:.1f}%"
        _add("STM1", pin, hdr, fn, "PWM 1MHz Buzzer", bval, b1 or "OK")

    lit_leds = sum(bin(b).count("1") for b in play.dot_bytes)
    dot_val = f"{lit_leds}/192 LEDs lit" if not b1 else b1
    _add("STM1", "PB12", "CN10-16", "SPI2_STCP (Dot Latch)", "GPIO_OUT 74HC595", dot_val, b1 or "OK")
    _add("STM1", "PB13", "CN10-30", "SPI2_SCK (Dot SHCP)", "CMSIS SPI2", dot_val, b1 or "OK")
    _add("STM1", "PB15", "CN10-26", "SPI2_MOSI (Dot DS)", "CMSIS SPI2", dot_val, b1 or "OK")

    # ---- STM2-I (23 active pins + 1 explicit PA0 FORBIDDEN safety row) ----
    ni = nodes["stm2_i"]
    bi = _base_status(ni)
    trig_specs = (
        ("PC0", "CN8-6 / A5", "TRIG1 (CH1)"),
        ("PC1", "CN8-5 / A4", "TRIG2 (CH2)"),
        ("PC2", "CN7-35", "TRIG3 (CH3)"),
        ("PC3", "CN7-37", "TRIG4 (CH4)"),
        ("PC4", "CN10-34", "TRIG5 (CH5)"),
        ("PC5", "CN10-6", "TRIG6 (CH6)"),
    )
    for pin, hdr, fn in trig_specs:
        _add("STM2-I", pin, hdr, fn, "GPIO_OUT 10us TDM", (f"TDM {ni.scan_hz} Hz" if not bi else bi), bi or "OK")

    echo_specs = (
        ("PC6", "CN10-4", "TIM3_CH1 (ECHO1)"),
        ("PC7", "CN5-2 / D9", "TIM3_CH2 (ECHO2)"),
        ("PC8", "CN10-2", "TIM3_CH3 (ECHO3)"),
        ("PC9", "CN10-1", "TIM3_CH4 (ECHO4)"),
        ("PB6", "CN5-3 / D10", "TIM4_CH1 (ECHO5)"),
        ("PB7", "CN7-21", "TIM4_CH2 (ECHO6)"),
    )
    for ch, (pin, hdr, fn) in enumerate(echo_specs):
        d_mm = ni.distances_mm[ch] if ch < len(ni.distances_mm) else 0
        echo_bit = bool(ni.pin_mask & (1 << ch))
        if bi:
            est = bi
            eval_str = bi
        elif 0 < d_mm < 600:
            est = "OK"
            eval_str = f"{d_mm} mm"
        elif echo_bit:
            est = "OK"
            eval_str = f"{d_mm} mm (EDGE OK)" if d_mm > 0 else "EDGE OK"
        else:
            est = "NO_ECHO"
            eval_str = f"NO EDGE ({d_mm} mm)" if d_mm > 0 else "NO ECHO / EMPTY"
        _add("STM2-I", pin, hdr, fn, "5V-FT Input Capture", eval_str, est)

    hub_i_st = bi or ("WARN" if ni.crc_err > 0 else "OK")
    hub_i_val = f"st={ni.state} err={ni.crc_err}" if not bi else bi
    _add("STM2-I", "PA9", "CN5-1 / D8", "USART1_TX (Hub Link)", "460.8k DMA TX", hub_i_val, hub_i_st)
    _add("STM2-I", "PA10", "CN9-3 / D2", "USART1_RX (Hub Link)", "460.8k DMA RX", hub_i_val, hub_i_st)

    lcdi_st = bi or ("OK" if ni.lcd_ok else "FAULT")
    lcdi_val = "I2C1 ACK (0x27/3F)" if ni.lcd_ok else "I2C1 NACK"
    _add("STM2-I", "PB8", "CN5-10 / D15", "I2C1_SCL (LCD)", "5V-FT Open-Drain", lcdi_val if not bi else bi, lcdi_st)
    _add("STM2-I", "PB9", "CN5-9 / D14", "I2C1_SDA (LCD)", "5V-FT Open-Drain", lcdi_val if not bi else bi, lcdi_st)

    _add("STM2-I", "PA2", "ST-LINK VCP", "USART2_TX (PC Log)", "3.3V UART 115.2k", ni.port or "OFFLINE", bi or "OK")
    _add("STM2-I", "PA3", "ST-LINK VCP", "USART2_RX (PC Cmd)", "3.3V UART 115.2k", ni.port or "OFFLINE", bi or "OK")

    for idx, (pin, hdr, fn) in enumerate(
        (
            ("PC10", "CN7-1", "BTN_MODE"),
            ("PC11", "CN7-2", "BTN_UP"),
            ("PC12", "CN7-3", "BTN_DOWN"),
            ("PC13", "CN7-23 / B1", "BTN_READY"),
        )
    ):
        pressed = bool(ni.btn_mask & (1 << idx))
        _add("STM2-I", pin, hdr, fn, "GPIO_IN Pull-Up", ("PRESSED" if pressed else "IDLE (HIGH)") if not bi else bi, bi or "OK")

    _add("STM2-I", "PA5", "CN10-11 / D13", "LD2 Status LED", "GPIO_OUT 3.3V", f"cal={ni.cal} ceil={ni.ceiling_mm}mm" if not bi else bi, bi or "OK")
    # Explicit hardware safety guard row: PA0 is 3.3V-only TC pin and strictly forbidden
    _add("STM2-I", "PA0", "CN8-1 / A0", "FORBIDDEN / 3.3V-ONLY NC", "TC 3.3V-ONLY (NO 5V)", "NC (Safety Rule #1)", "PROTECTED")

    # ---- STM2-O (17 pins: 6x SG90 PWM, USART1 Hub Link, I2C1 LCD, VCP, 4x BTN, LD2) ----
    no = nodes["stm2_o"]
    bo = _base_status(no)
    srv_specs = (
        ("PC6", "CN10-4", "TIM3_CH1 (SRV1)"),
        ("PC7", "CN5-2 / D9", "TIM3_CH2 (SRV2)"),
        ("PC8", "CN10-2", "TIM3_CH3 (SRV3)"),
        ("PC9", "CN10-1", "TIM3_CH4 (SRV4)"),
        ("PB6", "CN5-3 / D10", "TIM4_CH1 (SRV5)"),
        ("PB7", "CN7-21", "TIM4_CH2 (SRV6)"),
    )
    for ch, (pin, hdr, fn) in enumerate(srv_specs):
        s_us = no.servos_us[ch] if ch < len(no.servos_us) else 1500
        deg = (s_us - 1500) / 10.0
        soft_en = bool(no.soft_mask & (1 << ch))
        if bo:
            sst = bo
            sval = bo
        elif s_us == 0:
            sst = "WARN"
            sval = "0 us (PWM OFF)"
        elif 600 <= s_us <= 2400:
            sst = "OK"
            sval = f"{s_us} us ({deg:+.1f} deg){' [SS]' if soft_en else ''}"
        else:
            sst = "FAULT"
            sval = f"CLAMP ERR {s_us} us"
        _add("STM2-O", pin, hdr, fn, "50Hz PWM [600..2400us]", sval, sst)

    hub_o_st = bo or ("WARN" if no.crc_err > 0 else "OK")
    hub_o_val = f"st={no.state} err={no.crc_err}" if not bo else bo
    _add("STM2-O", "PA9", "CN5-1 / D8", "USART1_TX (Hub Link)", "460.8k DMA TX", hub_o_val, hub_o_st)
    _add("STM2-O", "PA10", "CN9-3 / D2", "USART1_RX (Hub Link)", "460.8k DMA RX", hub_o_val, hub_o_st)

    lcdo_st = bo or ("OK" if no.lcd_ok else "FAULT")
    lcdo_val = "I2C1 ACK (0x27/3F)" if no.lcd_ok else "I2C1 NACK"
    _add("STM2-O", "PB8", "CN5-10 / D15", "I2C1_SCL (LCD)", "5V-FT Open-Drain", lcdo_val if not bo else bo, lcdo_st)
    _add("STM2-O", "PB9", "CN5-9 / D14", "I2C1_SDA (LCD)", "5V-FT Open-Drain", lcdo_val if not bo else bo, lcdo_st)

    _add("STM2-O", "PA2", "ST-LINK VCP", "USART2_TX (PC Log)", "3.3V UART 115.2k", no.port or "OFFLINE", bo or "OK")
    _add("STM2-O", "PA3", "ST-LINK VCP", "USART2_RX (PC Cmd)", "3.3V UART 115.2k", no.port or "OFFLINE", bo or "OK")

    for idx, (pin, hdr, fn) in enumerate(
        (
            ("PC10", "CN7-1", "BTN_MODE"),
            ("PC11", "CN7-2", "BTN_UP"),
            ("PC12", "CN7-3", "BTN_DOWN"),
            ("PC13", "CN7-23 / B1", "BTN_READY"),
        )
    ):
        pressed = bool(no.btn_mask & (1 << idx))
        _add("STM2-O", pin, hdr, fn, "GPIO_IN Pull-Up", ("PRESSED" if pressed else "IDLE (HIGH)") if not bo else bo, bo or "OK")

    _add("STM2-O", "PA5", "CN10-11 / D13", "LD2 Status LED", "GPIO_OUT 3.3V", f"wp={no.wave_preset} soft=0x{no.soft_hex}" if not bo else bo, bo or "OK")

    pass_cnt = sum(1 for r in rows if r["status"] in ("OK", "PROTECTED"))
    warn_cnt = sum(1 for r in rows if r["status"] in ("WARN", "NO_ECHO", "STALE"))
    fault_cnt = sum(1 for r in rows if r["status"] == "FAULT")
    disc_cnt = sum(1 for r in rows if r["status"] == "DISCONNECTED")

    return {
        "summary": {
            "pass": pass_cnt,
            "warn": warn_cnt,
            "fault": fault_cnt,
            "disconnected": disc_cnt,
            "total": len(rows),
        },
        "rows": rows,
    }


def scan_available_assets(assets_dir: Path = ASSETS_DIR) -> Dict[str, bool]:
    """Return existence map for all 11 expected PNG assets plus any extra PNGs without touching files."""
    result: Dict[str, bool] = {name: (assets_dir / name).is_file() for name in EXPECTED_ASSETS}
    if assets_dir.is_dir():
        for entry in sorted(assets_dir.glob("*.png")):
            if entry.is_file():
                result.setdefault(entry.name, True)
    return result


class StudioState:
    """Thread-safe shared state, frozen wire protocol parser, and Auto-Mute supervisor."""

    def __init__(
        self,
        tx_callback: Optional[Callable[[str, str], bool]] = None,
        clock: Callable[[], float] = time.monotonic,
        assets_dir: Path = ASSETS_DIR,
    ) -> None:
        self._lock = threading.Lock()
        self._tx_callback = tx_callback
        self._clock = clock
        self._assets_dir = assets_dir

        self.nodes: Dict[str, NodeTelemetry] = {
            nid: NodeTelemetry(node=nid) for nid in NODE_IDS
        }
        self.play = PlayTelemetry()
        self.audio_mode: str = "pc"  # default: PC Sound with STM1 hardware auto-mute
        self.hw_mute_confirmed: bool = False
        self._last_mute_tx_ts: float = -10.0

        self._log_seq: int = 0
        self._logs: Deque[Dict[str, Any]] = deque(maxlen=1500)

    def set_tx_callback(self, cb: Optional[Callable[[str, str], bool]]) -> None:
        with self._lock:
            self._tx_callback = cb

    def get_node_last_rx_ts(self, node: str) -> float:
        with self._lock:
            nd = self.nodes.get(node)
            return nd.last_rx_ts if nd is not None else 0.0

    def _append_log_locked(self, node: str, direction: str, line: str) -> Dict[str, Any]:
        self._log_seq += 1
        entry = {
            "seq": self._log_seq,
            "ts": time.strftime("%H:%M:%S"),
            "node": node,
            "dir": direction,
            "line": line,
        }
        self._logs.append(entry)
        return entry

    def append_log(self, node: str, direction: str, line: str) -> Dict[str, Any]:
        """Thread-safe log ring append for external supervisors (e.g. SerialBridgeManager)."""
        with self._lock:
            return self._append_log_locked(node, direction, line)

    def send_command(self, node: str, cmd: str) -> bool:
        """Send a line command (`!...\\n`) to a target node and record TX log."""
        if node not in NODE_IDS:
            raise ValueError(f"Unknown node: {node}")
        clean = cmd.strip()
        if not clean:
            return False
        payload = clean + "\n"
        cb: Optional[Callable[[str, str], bool]]
        with self._lock:
            cb = self._tx_callback
            self._append_log_locked(node, "TX", clean)
        if cb is not None:
            return bool(cb(node, payload))
        return False

    def send_button(self, node: str, idx: int, press: str) -> bool:
        """Format and transmit `!BTN,<idx>,<S|L>\\n`."""
        if node not in NODE_IDS:
            raise ValueError(f"Unknown node: {node}")
        if idx not in (0, 1, 2, 3):
            raise ValueError(f"Button idx must be 0..3, got {idx}")
        p = press.strip().lower()
        if p in ("s", "short"):
            code = "S"
        elif p in ("l", "long"):
            code = "L"
        else:
            raise ValueError(f"Button press must be short|long, got {press}")
        return self.send_command(node, f"!BTN,{idx},{code}")

    def set_audio_mode(self, mode: str) -> Dict[str, Any]:
        """Switch between 'pc' (auto-mute STM1) and 'hw' (unmute STM1)."""
        m = mode.strip().lower()
        if m not in ("pc", "hw"):
            raise ValueError("audio_mode must be 'pc' or 'hw'")
        now = self._clock()
        with self._lock:
            self.audio_mode = m
            if m == "pc":
                self._last_mute_tx_ts = now
            else:
                self.hw_mute_confirmed = False
        cmd = "!MUTE,1" if m == "pc" else "!MUTE,0"
        sent = self.send_command("stm1", cmd)
        with self._lock:
            self._append_log_locked("sys", "INFO", f"Audio mode -> {m.upper()} ({cmd} sent={sent})")
        return {"audio_mode": m, "command": cmd, "sent": sent}

    def on_port_opened(self, node: str, port_name: str) -> None:
        """Mark node port open and immediately enforce !MUTE,1 on STM1 in PC mode."""
        need_mute = False
        now = self._clock()
        with self._lock:
            nd = self.nodes[node]
            nd.port = port_name
            nd.connected = True
            self._append_log_locked(node, "INFO", f"Connected on {port_name} (115200 8N1)")
            if node == "stm1" and self.audio_mode == "pc":
                need_mute = True
                self._last_mute_tx_ts = now
        if need_mute:
            self.send_command("stm1", "!MUTE,1")

    def on_port_closed(self, node: str, reason: str = "closed") -> None:
        with self._lock:
            nd = self.nodes[node]
            nd.connected = False
            if node == "stm1":
                self.hw_mute_confirmed = False
            self._append_log_locked(node, "INFO", f"Disconnected ({reason})")

    def on_shutdown(self) -> None:
        """Restore STM1 hardware buzzer output before closing ports on server exit."""
        with self._lock:
            stm1_connected = self.nodes["stm1"].connected
            has_tx = self._tx_callback is not None
        if stm1_connected or has_tx:
            try:
                self.send_command("stm1", "!MUTE,0")
            except Exception:
                pass

    def ingest_line(self, node: str, raw_line: str, now_ts: Optional[float] = None) -> None:
        """Parse one incoming VCP telemetry line and run the Auto-Mute supervisor."""
        if node not in NODE_IDS:
            return
        line = raw_line.strip()
        if not line:
            return

        now = self._clock() if now_ts is None else now_ts
        reassert_mute = False

        with self._lock:
            nd = self.nodes[node]
            nd.last_rx_ts = now
            self._append_log_locked(node, "RX", line)

            if line.startswith("$PLAY,"):
                self._parse_play_locked(line[6:], now)
            elif line.startswith("$STAT1,"):
                reassert_mute = self._parse_stat1_locked(line[7:], now)
            elif line.startswith("$STATI,"):
                self._parse_stati_locked(line[7:], now)
            elif line.startswith("$STATO,"):
                self._parse_stato_locked(line[7:], now)
            elif line.startswith("$MUTE"):
                parts = line.split(",")
                if len(parts) >= 2:
                    flag = parts[1].strip().upper().split("=")[-1]
                    muted = flag in ("1", "ON", "TRUE")
                    self.nodes["stm1"].mute = 1 if muted else 0
                    self.hw_mute_confirmed = muted
            # Legacy $EXP, $BOOT, $DIAG*, $ACK, $CAL, $SONG, $RAW, $PONG are logged cleanly above.

        if reassert_mute:
            self.send_command("stm1", "!MUTE,1")
            with self._lock:
                self._append_log_locked(
                    "sys",
                    "INFO",
                    "Auto-Mute Supervisor re-asserted !MUTE,1 (STM1 reported mute=0 in PC mode)",
                )

    def _parse_play_locked(self, payload: str, now: float) -> None:
        parts = payload.split(",")
        if len(parts) < 16:
            return
        p = self.play
        p.ms = _safe_int(parts[0], p.ms)
        p.hands = _safe_int(parts[1], p.hands)
        p.x100 = _safe_int(parts[2], p.x100)
        p.x = max(0.0, min(1.0, p.x100 / 500.0)) if p.x100 >= 0 else 0.0
        p.z_mm = _safe_int(parts[3], p.z_mm)
        p.hz0 = _safe_float(parts[4], p.hz0)
        p.d0_pm = _safe_int(parts[5], p.d0_pm)
        p.d1_pm = _safe_int(parts[6], p.d1_pm)
        p.d2_pm = _safe_int(parts[7], p.d2_pm)
        p.note = parts[8].strip() or "---"
        p.ranges_mm = [_safe_int(parts[9 + i], 0) for i in range(6)]
        p.dot_bytes = decode_dot_hex48(parts[15])
        p.last_rx_ts = now

    def _parse_stat1_locked(self, payload: str, now: float) -> bool:
        kv = parse_kv_payload(payload)
        nd = self.nodes["stm1"]
        nd.last_stat_ts = now
        if "ms" in kv:
            nd.ms = _safe_int(kv["ms"], nd.ms)
        if "st" in kv:
            nd.state = kv["st"].strip() or nd.state
        if "pi" in kv:
            nd.pi = kv["pi"].strip()
        if "po" in kv:
            nd.po = kv["po"].strip()
        if "sc" in kv:
            nd.scale = kv["sc"].strip()
        if "wp" in kv:
            nd.wave_preset = kv["wp"].strip()
        if "oct" in kv:
            nd.oct = _safe_int(kv["oct"], nd.oct)
        if "diag" in kv:
            nd.diag = _safe_int(kv["diag"], nd.diag)
        if "mute" in kv:
            nd.mute = _safe_int(kv["mute"], nd.mute)
        if "lcd" in kv:
            nd.lcd_ok = _safe_int(kv["lcd"], nd.lcd_ok)
        if "us" in kv:
            nd.exec_us = _safe_int(kv["us"], nd.exec_us)
        if "eI" in kv:
            nd.crc_err_i = _safe_int(kv["eI"], nd.crc_err_i)
        if "eO" in kv:
            nd.crc_err_o = _safe_int(kv["eO"], nd.crc_err_o)
        if "btn" in kv:
            nd.btn_mask = _safe_int(
                kv["btn"],
                nd.btn_mask,
                base=16 if any(c in "abcdefABCDEF" for c in kv["btn"]) else 10,
            )
        if "pin" in kv:
            nd.pin_hex = kv["pin"].strip().upper() or "0000"
            nd.pin_mask = _safe_int(nd.pin_hex, 0, base=16)
        if "r0" in kv:
            nd.lcd_r0 = _pad_lcd(kv["r0"])
        if "r1" in kv:
            nd.lcd_r1 = _pad_lcd(kv["r1"])

        self.hw_mute_confirmed = bool(nd.mute)
        if self.audio_mode == "pc" and nd.mute == 0:
            if (now - self._last_mute_tx_ts) >= MUTE_REASSERT_THROTTLE_SEC:
                self._last_mute_tx_ts = now
                return True
        return False

    def _parse_stati_locked(self, payload: str, now: float) -> None:
        kv = parse_kv_payload(payload)
        nd = self.nodes["stm2_i"]
        nd.last_stat_ts = now
        if "ms" in kv:
            nd.ms = _safe_int(kv["ms"], nd.ms)
        if "st" in kv:
            nd.state = kv["st"].strip() or nd.state
        if "cal" in kv:
            nd.cal = _safe_int(kv["cal"], nd.cal)
        if "diag" in kv:
            nd.diag = _safe_int(kv["diag"], nd.diag)
        if "hz" in kv:
            nd.scan_hz = _safe_int(kv["hz"], nd.scan_hz)
        if "ceil" in kv:
            nd.ceiling_mm = _safe_int(kv["ceil"], nd.ceiling_mm)
        if "lcd" in kv:
            nd.lcd_ok = _safe_int(kv["lcd"], nd.lcd_ok)
        if "err" in kv:
            nd.crc_err = _safe_int(kv["err"], nd.crc_err)
        if "btn" in kv:
            nd.btn_mask = _safe_int(
                kv["btn"],
                nd.btn_mask,
                base=16 if any(c in "abcdefABCDEF" for c in kv["btn"]) else 10,
            )
        if "pin" in kv:
            nd.pin_hex = kv["pin"].strip().upper() or "0000"
            nd.pin_mask = _safe_int(nd.pin_hex, 0, base=16)
        if "d" in kv:
            vals = kv["d"].split(",")
            if len(vals) >= 6:
                nd.distances_mm = [_safe_int(vals[i], 0) for i in range(6)]
        if "r0" in kv:
            nd.lcd_r0 = _pad_lcd(kv["r0"])
        if "r1" in kv:
            nd.lcd_r1 = _pad_lcd(kv["r1"])

    def _parse_stato_locked(self, payload: str, now: float) -> None:
        kv = parse_kv_payload(payload)
        nd = self.nodes["stm2_o"]
        nd.last_stat_ts = now
        if "ms" in kv:
            nd.ms = _safe_int(kv["ms"], nd.ms)
        if "st" in kv:
            nd.state = kv["st"].strip() or nd.state
        if "wp" in kv:
            nd.wave_preset = kv["wp"].strip()
        if "diag" in kv:
            nd.diag = _safe_int(kv["diag"], nd.diag)
        if "soft" in kv:
            nd.soft_hex = kv["soft"].strip().upper() or "00"
            nd.soft_mask = _safe_int(nd.soft_hex, 0, base=16)
        if "lcd" in kv:
            nd.lcd_ok = _safe_int(kv["lcd"], nd.lcd_ok)
        if "err" in kv:
            nd.crc_err = _safe_int(kv["err"], nd.crc_err)
        if "btn" in kv:
            nd.btn_mask = _safe_int(
                kv["btn"],
                nd.btn_mask,
                base=16 if any(c in "abcdefABCDEF" for c in kv["btn"]) else 10,
            )
        if "pin" in kv:
            nd.pin_hex = kv["pin"].strip().upper() or "0000"
            nd.pin_mask = _safe_int(nd.pin_hex, 0, base=16)
        if "s" in kv:
            vals = kv["s"].split(",")
            if len(vals) >= 6:
                nd.servos_us = [_safe_int(vals[i], 1500) for i in range(6)]
        if "r0" in kv:
            nd.lcd_r0 = _pad_lcd(kv["r0"])
        if "r1" in kv:
            nd.lcd_r1 = _pad_lcd(kv["r1"])

    def get_logs_since(self, last_seq: int) -> Tuple[int, List[Dict[str, Any]]]:
        with self._lock:
            if last_seq >= self._log_seq:
                return self._log_seq, []
            items = [e for e in self._logs if e["seq"] > last_seq]
            return self._log_seq, items

    def export_logs_text(self) -> str:
        with self._lock:
            lines = [
                f"[{e['ts']}] [{e['node'].upper():6s}] [{e['dir']:4s}] {e['line']}"
                for e in self._logs
            ]
        return "\n".join(lines) + ("\n" if lines else "")

    def snapshot(self, now_ts: Optional[float] = None) -> Dict[str, Any]:
        now = self._clock() if now_ts is None else now_ts
        with self._lock:
            nodes_dict = {nid: self.nodes[nid].to_dict(now) for nid in NODE_IDS}
            play_dict = self.play.to_dict(now)
            scorecard = build_pin_scorecard(self.nodes, self.play, now)
            ports = {nid: self.nodes[nid].port for nid in NODE_IDS}
            lcds = {
                nid: {
                    "ok": bool(self.nodes[nid].lcd_ok),
                    "r0": self.nodes[nid].lcd_r0,
                    "r1": self.nodes[nid].lcd_r1,
                }
                for nid in NODE_IDS
            }
            return {
                "audio_mode": self.audio_mode,
                "hw_mute_confirmed": self.hw_mute_confirmed,
                "ports": ports,
                "nodes": nodes_dict,
                "play": play_dict,
                "dot_bytes": list(self.play.dot_bytes),
                "lcds": lcds,
                "pin_scorecard": scorecard,
                "available_assets": scan_available_assets(self._assets_dir),
                "log_seq": self._log_seq,
            }
