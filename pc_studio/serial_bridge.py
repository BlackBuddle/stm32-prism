"""3-COM serial lifecycle manager and background reader/auto-reconnect threads.

Real-time invariants preserved (AUD-07, AUD-20):
1. Non-overlapping lock discipline: `_ports_lock` (RLock) and `StudioState._lock`
   are NEVER acquired nested.
2. 2.0 s `_monitor_loop()` auto-reconnect and 4.0 s stale-port reopen.
3. `hw_mute` auto-mute supervisor handoff (`on_port_opened` -> `!MUTE,1`,
   `stop()` -> `on_shutdown()` `!MUTE,0` before closing ports).
4. Logs a warning if a `!` command exceeds STM32 `hal_cmd_feed_byte` 31-byte body limit.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Dict, Optional

from telemetry_state import NODE_IDS, StudioState
from win_serial import SerialPortError, WinSerialPort, discover_stlink_ports

_LOGGER = logging.getLogger("prism.serial_bridge")

# STM32 common_hal/hal_board.c: hal_cmd_feed_byte drops '!' commands with >31 bytes after '!'.
FW_CMD_MAX_BODY_BYTES = 31


class SerialBridgeManager:
    """Manages up to 3 concurrent WinSerialPort reader threads + auto-reconnect."""

    def __init__(self, state: StudioState, enabled: bool = True) -> None:
        self.state = state
        self.enabled = enabled
        self._stop_event = threading.Event()
        self._ports_lock = threading.RLock()
        self._ports: Dict[str, WinSerialPort] = {}
        self._port_opened_ts: Dict[str, float] = {}
        self._threads: Dict[str, threading.Thread] = {}
        self._monitor_thread: Optional[threading.Thread] = None
        self._discovered: Dict[str, str] = {}
        self.state.set_tx_callback(self.send_raw)

    def start(self) -> None:
        if not self.enabled:
            return
        self._stop_event.clear()
        self.rescan(force_stale=True)
        if self._monitor_thread is None or not self._monitor_thread.is_alive():
            self._monitor_thread = threading.Thread(
                target=self._monitor_loop,
                name="prism-serial-monitor",
                daemon=True,
            )
            self._monitor_thread.start()

    def _is_node_stale(self, nid: str, now: float, stale_sec: float = 4.0) -> bool:
        with self._ports_lock:
            opened_at = self._port_opened_ts.get(nid, 0.0)
        last_rx = self.state.get_node_last_rx_ts(nid)
        ref_ts = max(last_rx, opened_at)
        return ref_ts > 0.0 and (now - ref_ts) > stale_sec

    def _monitor_loop(self) -> None:
        while not self._stop_event.wait(2.0):
            now = time.monotonic()
            need_rescan = False
            for nid in NODE_IDS:
                with self._ports_lock:
                    sp = self._ports.get(nid)
                    is_open = sp is not None and sp.is_open
                if not is_open or self._is_node_stale(nid, now, stale_sec=4.0):
                    need_rescan = True
                    break
            if need_rescan:
                try:
                    self.rescan(force_stale=True)
                except Exception:
                    pass

    def rescan(self, force_stale: bool = True) -> Dict[str, Optional[str]]:
        if not self.enabled:
            return {nid: None for nid in NODE_IDS}
        discovered = discover_stlink_ports()
        now = time.monotonic()
        with self._ports_lock:
            self._discovered = dict(discovered)
        for nid in NODE_IDS:
            com_port = discovered.get(nid)
            if not com_port:
                continue
            with self._ports_lock:
                existing = self._ports.get(nid)
                open_match = (
                    existing is not None
                    and existing.is_open
                    and existing.port == com_port
                )
            if open_match and (not force_stale or not self._is_node_stale(nid, now, stale_sec=4.0)):
                continue
            self._open_node(nid, com_port)
        return {nid: discovered.get(nid) for nid in NODE_IDS}

    def _open_node(self, node: str, com_port: str) -> bool:
        with self._ports_lock:
            old = self._ports.pop(node, None)
            self._port_opened_ts.pop(node, None)
        if old is not None:
            try:
                old.close()
            except Exception:
                pass

        try:
            sp = WinSerialPort(com_port, baudrate=115200, read_timeout_ms=20)
        except SerialPortError as exc:
            self.state.on_port_closed(node, f"{com_port} open failed: {exc}")
            return False

        with self._ports_lock:
            self._ports[node] = sp
            self._port_opened_ts[node] = time.monotonic()

        self.state.on_port_opened(node, com_port)
        t = threading.Thread(
            target=self._reader_loop,
            args=(node, sp),
            name=f"prism-rx-{node}",
            daemon=True,
        )
        with self._ports_lock:
            self._threads[node] = t
        t.start()
        return True

    def _reader_loop(self, node: str, sp: WinSerialPort) -> None:
        buf = bytearray()
        while not self._stop_event.is_set() and sp.is_open:
            try:
                chunk = sp.read(1024)
            except SerialPortError as exc:
                self.state.on_port_closed(node, f"read error: {exc}")
                break
            if not chunk:
                continue
            buf.extend(chunk)
            while True:
                nl = buf.find(b"\n")
                if nl < 0:
                    if len(buf) > 4096:
                        buf.clear()
                    break
                raw = bytes(buf[:nl])
                del buf[: nl + 1]
                text = raw.decode("utf-8", errors="replace").strip()
                if text:
                    self.state.ingest_line(node, text)

        try:
            sp.close()
        except Exception:
            pass
        with self._ports_lock:
            if self._ports.get(node) is sp:
                del self._ports[node]

    def send_raw(self, node: str, text: str) -> bool:
        stripped = text.strip()
        if stripped.startswith("!"):
            body_bytes = stripped[1:].encode("utf-8", errors="ignore")
            if len(body_bytes) > FW_CMD_MAX_BODY_BYTES:
                warn_msg = (
                    f"TX command to {node} exceeds STM32 {FW_CMD_MAX_BODY_BYTES}-byte '!' buffer limit "
                    f"({len(body_bytes)}B > {FW_CMD_MAX_BODY_BYTES}B): {stripped[:40]}"
                )
                _LOGGER.warning(warn_msg)
                self.state.append_log("sys", "WARN", warn_msg)

        with self._ports_lock:
            sp = self._ports.get(node)
        if sp is None or not sp.is_open:
            return False
        try:
            sp.write(text.encode("utf-8", errors="ignore"))
            return True
        except SerialPortError as exc:
            self.state.on_port_closed(node, f"write error: {exc}")
            try:
                sp.close()
            except Exception:
                pass
            return False

    def stop(self) -> None:
        # Ensure STM1 hardware buzzers are unmuted before closing serial ports
        self.state.on_shutdown()
        self._stop_event.set()
        with self._ports_lock:
            ports_copy = list(self._ports.items())
            self._ports.clear()
        for node, sp in ports_copy:
            try:
                sp.close()
            except Exception:
                pass
            self.state.on_port_closed(node, "shutdown")
