"""Comprehensive unittest suite for PRISM Studio (protocol parser, auto-mute supervisor,
3-board pin health scorecard, and FastAPI REST/WebSocket endpoints).
"""

from __future__ import annotations

from pathlib import Path
import sys
import unittest
from typing import List, Tuple

from fastapi.testclient import TestClient

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from server import (  # noqa: E402
    EXPECTED_ASSETS,
    SerialBridgeManager,
    StudioState,
    create_app,
    decode_dot_hex48,
)
from telemetry_state import _link_is_active  # noqa: E402
from win_serial import STLINK_SERIAL_MAP  # noqa: E402


class FakeClock:
    def __init__(self, start: float = 100.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, dt: float) -> None:
        self.now += dt


class TestPrismStudioCore(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = FakeClock(100.0)
        self.tx_log: List[Tuple[str, str]] = []

        def fake_tx(node: str, payload: str) -> bool:
            self.tx_log.append((node, payload))
            return True

        self.state = StudioState(tx_callback=fake_tx, clock=self.clock)

    def test_stlink_serial_map_frozen(self) -> None:
        self.assertEqual(STLINK_SERIAL_MAP["066AFF545178665067243948"], "stm1")
        self.assertEqual(STLINK_SERIAL_MAP["0670FF555278665067093724"], "stm2_i")
        self.assertEqual(STLINK_SERIAL_MAP["0667FF504955657867161730"], "stm2_o")

    def test_parse_play_and_dot_hex48(self) -> None:
        dot_hex = "0102040810204080FF00AA550F0F33CC1122334455667788"
        line = (
            "$PLAY,12500,1,320,185,523.25,500,320,110,C5,"
            "180,195,210,380,410,420," + dot_hex
        )
        self.state.ingest_line("stm1", line)
        self.state.ingest_line("stm1", "$MUTE,hw=1")
        snap = self.state.snapshot()
        play = snap["play"]

        self.assertTrue(snap["hw_mute_confirmed"])
        self.assertEqual(play["ms"], 12500)
        self.assertEqual(play["hands"], 1)
        self.assertEqual(play["x100"], 320)
        self.assertAlmostEqual(play["x"], 0.64, places=3)
        self.assertEqual(play["z_mm"], 185)
        self.assertAlmostEqual(play["hz0"], 523.25, places=2)
        self.assertEqual(play["d0_pm"], 500)
        self.assertEqual(play["d1_pm"], 320)
        self.assertEqual(play["d2_pm"], 110)
        self.assertEqual(play["note"], "C5")
        self.assertEqual(play["ranges_mm"], [180, 195, 210, 380, 410, 420])
        self.assertEqual(len(play["dot_bytes"]), 24)
        self.assertEqual(play["dot_bytes"][0], 0x01)
        self.assertEqual(play["dot_bytes"][8], 0xFF)
        self.assertEqual(play["dot_bytes"][23], 0x88)
        self.assertEqual(decode_dot_hex48(dot_hex), play["dot_bytes"])

    def test_parse_stat1_stati_stato_and_lcd_spaces(self) -> None:
        self.state.on_port_opened("stm1", "COM5")
        self.state.on_port_opened("stm2_i", "COM6")
        self.state.on_port_opened("stm2_o", "COM7")

        stat1 = (
            "$STAT1,ms=2100,st=RUN,pi=RUN,po=RUN,sc=PENT,wp=2,oct=1,"
            "diag=0,mute=1,lcd=1,us=340,eI=0,eO=0,btn=2,pin=FFFF,"
            "r0=STM1 HUB PENT   ,r1=C5 523Hz MUTE:1 "
        )
        stati = (
            "$STATI,ms=2105,st=RUN,cal=1,diag=0,hz=83,ceil=720,lcd=1,err=0,"
            "btn=0,pin=003F,d=120,145,170,220,310,0,"
            "r0=STM2-I 83Hz CAL ,r1=12 14 17 22 31 --"
        )
        stato = (
            "$STATO,ms=2110,st=RUN,wp=WAVE2,diag=0,soft=3F,lcd=1,err=0,"
            "btn=1,pin=003F,s=900,1200,1500,1800,2100,2350,"
            "r0=STM2-O WAVE2    ,r1=S1:900 S6:2350  "
        )

        self.state.ingest_line("stm1", stat1)
        self.state.ingest_line("stm2_i", stati)
        self.state.ingest_line("stm2_o", stato)
        # Legacy log lines must be accepted cleanly without errors
        for legacy in ("$BOOT,STM1", "$PONG,123", "$EXP,1,2", "$DIAG,OK", "$ACK,BTN", "$CAL,DONE", "$SONG,1", "$RAW,0"):
            self.state.ingest_line("stm1", legacy)

        snap = self.state.snapshot()
        n1 = snap["nodes"]["stm1"]
        ni = snap["nodes"]["stm2_i"]
        no = snap["nodes"]["stm2_o"]

        self.assertEqual(n1["state"], "RUN")
        self.assertEqual(n1["scale"], "PENT")
        self.assertEqual(n1["exec_us"], 340)
        self.assertTrue(n1["mute"])
        self.assertTrue(snap["hw_mute_confirmed"])
        self.assertEqual(n1["lcd_r0"], "STM1 HUB PENT   ")
        self.assertEqual(n1["lcd_r1"], "C5 523Hz MUTE:1 ")

        self.assertEqual(ni["scan_hz"], 83)
        self.assertEqual(ni["ceiling_mm"], 720)
        self.assertEqual(ni["distances_mm"], [120, 145, 170, 220, 310, 0])
        self.assertEqual(ni["lcd_r0"], "STM2-I 83Hz CAL ")

        self.assertEqual(no["wave_preset"], "WAVE2")
        self.assertEqual(no["servos_us"], [900, 1200, 1500, 1800, 2100, 2350])
        self.assertEqual(no["soft_mask"], 0x3F)

    def test_ironclad_auto_mute_supervisor(self) -> None:
        # 1. Default mode is "pc"; opening stm1 must immediately send !MUTE,1
        self.assertEqual(self.state.audio_mode, "pc")
        self.state.on_port_opened("stm1", "COM5")
        self.assertEqual(self.tx_log, [("stm1", "!MUTE,1\n")])

        # 2. If STM1 reports mute=0 within 500ms throttle window, wait; after >=500ms re-assert !MUTE,1
        self.clock.advance(0.2)
        self.state.ingest_line("stm1", "$STAT1,ms=100,st=RUN,mute=0,lcd=1")
        self.assertEqual(len(self.tx_log), 1)

        self.clock.advance(0.4)  # total 0.6s >= 0.5s throttle
        self.state.ingest_line("stm1", "$STAT1,ms=600,st=RUN,mute=0,lcd=1")
        self.assertEqual(self.tx_log[-1], ("stm1", "!MUTE,1\n"))
        self.assertEqual(len(self.tx_log), 2)

        # 3. Once STM1 confirms mute=1, no extra mute TX is emitted
        self.clock.advance(1.0)
        self.state.ingest_line("stm1", "$STAT1,ms=1600,st=RUN,mute=1,lcd=1")
        self.assertTrue(self.state.hw_mute_confirmed)
        self.assertEqual(len(self.tx_log), 2)

        # 4. Switching to "hw" sends !MUTE,0
        self.state.set_audio_mode("hw")
        self.assertEqual(self.tx_log[-1], ("stm1", "!MUTE,0\n"))
        self.assertEqual(self.state.audio_mode, "hw")

        # 5. Switching back to "pc" sends !MUTE,1 immediately
        self.state.set_audio_mode("pc")
        self.assertEqual(self.tx_log[-1], ("stm1", "!MUTE,1\n"))

        # 6. Shutdown always unmutes STM1 so standalone hardware works normally
        self.state.on_shutdown()
        self.assertEqual(self.tx_log[-1], ("stm1", "!MUTE,0\n"))

    def test_remote_button_formatting(self) -> None:
        self.state.send_button("stm1", 0, "short")
        self.state.send_button("stm2_i", 3, "long")
        self.state.send_button("stm2_o", 2, "S")
        self.assertEqual(
            self.tx_log,
            [
                ("stm1", "!BTN,0,S\n"),
                ("stm2_i", "!BTN,3,L\n"),
                ("stm2_o", "!BTN,2,S\n"),
            ],
        )
        with self.assertRaises(ValueError):
            self.state.send_button("stm1", 4, "short")
        with self.assertRaises(ValueError):
            self.state.send_button("stm1", 1, "double")

    def test_pin_scorecard_catalog_safety_and_stale(self) -> None:
        # Initially disconnected: PA0 must STILL be PROTECTED
        snap0 = self.state.snapshot()
        rows0 = snap0["pin_scorecard"]["rows"]
        pa0_rows = [r for r in rows0 if r["board"] == "STM2-I" and r["pin"] == "PA0"]
        self.assertEqual(len(pa0_rows), 1)
        self.assertEqual(pa0_rows[0]["status"], "PROTECTED")
        self.assertIn("3.3V-ONLY", pa0_rows[0]["spec"])

        # Check all 3 boards represented and 6x 5V-FT echo pins exist
        boards = {r["board"] for r in rows0}
        self.assertEqual(boards, {"STM1", "STM2-I", "STM2-O"})
        ft_echo = [r for r in rows0 if r["board"] == "STM2-I" and "ECHO" in r["function"]]
        self.assertEqual(len(ft_echo), 6)
        self.assertTrue(all("5V-FT" in r["spec"] for r in ft_echo))

        # Feed fresh telemetry across all 3 boards (note CH6 d=0 & pin=001F -> CH6 NO_ECHO; SRV6=2500 -> FAULT clamp)
        self.state.on_port_opened("stm1", "COM5")
        self.state.on_port_opened("stm2_i", "COM6")
        self.state.on_port_opened("stm2_o", "COM7")
        self.state.ingest_line("stm1", "$STAT1,ms=100,st=RUN,pi=RUN,po=RUN,mute=1,lcd=1,eI=0,eO=0")
        self.state.ingest_line("stm2_i", "$STATI,ms=100,st=RUN,cal=1,hz=83,ceil=800,lcd=1,err=0,pin=001F,d=120,150,180,200,250,0")
        self.state.ingest_line("stm2_o", "$STATO,ms=100,st=RUN,wp=1,soft=3F,lcd=1,err=0,s=1000,1200,1500,1800,2000,2500")

        snap1 = self.state.snapshot()
        rows1 = snap1["pin_scorecard"]["rows"]
        ch6 = next(r for r in rows1 if r["board"] == "STM2-I" and r["pin"] == "PB7")
        srv6 = next(r for r in rows1 if r["board"] == "STM2-O" and r["pin"] == "PB7")
        self.assertEqual(ch6["status"], "NO_ECHO")
        self.assertEqual(srv6["status"], "FAULT")
        self.assertGreater(snap1["pin_scorecard"]["summary"]["pass"], 40)

        # BUG-3 regression: d=600 (EMPTY_MM) with echo_bit=0 (pin=07CF) must NOT be OK
        self.state.ingest_line("stm2_i", "$STATI,ms=200,st=3,cal=0,hz=48,ceil=550,lcd=1,err=0,pin=07CF,d=600,600,600,600,600,600")
        snap_b3 = self.state.snapshot()
        rows_b3 = snap_b3["pin_scorecard"]["rows"]
        ch1_b3 = next(r for r in rows_b3 if r["board"] == "STM2-I" and r["pin"] == "PC6")
        ch5_b3 = next(r for r in rows_b3 if r["board"] == "STM2-I" and r["pin"] == "PB6")
        ch6_b3 = next(r for r in rows_b3 if r["board"] == "STM2-I" and r["pin"] == "PB7")
        self.assertEqual(ch1_b3["status"], "OK")
        self.assertEqual(ch5_b3["status"], "NO_ECHO")
        self.assertEqual(ch6_b3["status"], "NO_ECHO")

        # Advance > 1000 ms -> all active pins transition to STALE, PA0 stays PROTECTED
        self.clock.advance(1.25)
        snap2 = self.state.snapshot()
        rows2 = snap2["pin_scorecard"]["rows"]
        pa0_after = next(r for r in rows2 if r["board"] == "STM2-I" and r["pin"] == "PA0")
        ch1_after = next(r for r in rows2 if r["board"] == "STM2-I" and r["pin"] == "PC6")
        self.assertEqual(pa0_after["status"], "PROTECTED")
        self.assertEqual(ch1_after["status"], "STALE")

    def test_aud18_safe_hold_link_state_warning_and_compat(self) -> None:
        # Firmware LINK_STATE_SAFE_HOLD (4) and BOOT (0) must be inactive -> WARN
        self.assertFalse(_link_is_active("0"))
        self.assertFalse(_link_is_active("4"))
        self.assertFalse(_link_is_active("SAFE_HOLD"))
        # Active states (1, 2, 3) and legacy RUN remain active -> OK
        for active in ("1", "2", "3", "RUN"):
            self.assertTrue(_link_is_active(active), f"Expected {active!r} active")

        self.state.on_port_opened("stm1", "COM5")
        self.state.ingest_line("stm1", "$STAT1,ms=200,st=4,pi=4,po=SAFE_HOLD,mute=1,lcd=1,eI=0,eO=0")
        rows = self.state.snapshot()["pin_scorecard"]["rows"]
        pa9 = next(r for r in rows if r["board"] == "STM1" and r["pin"] == "PA9")
        pc6 = next(r for r in rows if r["board"] == "STM1" and r["pin"] == "PC6")
        self.assertEqual(pa9["status"], "WARN")
        self.assertEqual(pc6["status"], "WARN")

        self.state.ingest_line("stm1", "$STAT1,ms=250,st=3,pi=3,po=2,mute=1,lcd=1,eI=0,eO=0")
        rows2 = self.state.snapshot()["pin_scorecard"]["rows"]
        pa9_ok = next(r for r in rows2 if r["board"] == "STM1" and r["pin"] == "PA9")
        pc6_ok = next(r for r in rows2 if r["board"] == "STM1" and r["pin"] == "PC6")
        self.assertEqual(pa9_ok["status"], "OK")
        self.assertEqual(pc6_ok["status"], "OK")

    def test_aud09_all_11_expected_assets_scanned(self) -> None:
        self.assertEqual(len(EXPECTED_ASSETS), 11)
        assets = self.state.snapshot()["available_assets"]
        for name in (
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
        ):
            self.assertIn(name, assets)
            self.assertTrue(assets[name], f"Expected asset missing: {name}")

    def test_aud20_over_31_byte_bang_command_logs_warning(self) -> None:
        bridge = SerialBridgeManager(self.state, enabled=False)
        self.assertIsNotNone(bridge)
        long_cmd = "!" + "X" * 35  # 35 bytes after '!' > 31-byte STM32 buffer limit
        self.state.send_command("stm1", long_cmd)
        logs_text = self.state.export_logs_text()
        self.assertIn("WARN", logs_text)
        self.assertIn("31-byte", logs_text)


class TestFastApiEndpoints(unittest.TestCase):
    def test_rest_and_ws_endpoints_and_offline_html(self) -> None:
        tx_log: List[Tuple[str, str]] = []
        state = StudioState(tx_callback=lambda n, p: (tx_log.append((n, p)) or True))
        app = create_app(no_serial=True, state=state)
        # Re-bind test tx callback after SerialBridgeManager init
        state.set_tx_callback(lambda n, p: (tx_log.append((n, p)) or True))

        with TestClient(app) as client:
            # 1. GET / serves offline HTML with zero external CDN links
            r_idx = client.get("/")
            self.assertEqual(r_idx.status_code, 200)
            self.assertIn("PRISM STUDIO", r_idx.text)
            self.assertNotIn("https://", r_idx.text)
            self.assertNotIn("http://", r_idx.text)

            # 2. GET /api/state
            r_state = client.get("/api/state")
            self.assertEqual(r_state.status_code, 200)
            data = r_state.json()
            self.assertEqual(data["audio_mode"], "pc")
            self.assertIn("pin_scorecard", data)
            self.assertIn("available_assets", data)

            # 3. POST /api/audio-mode -> hw then pc
            r_hw = client.post("/api/audio-mode", json={"mode": "hw"})
            self.assertEqual(r_hw.status_code, 200)
            self.assertEqual(r_hw.json()["audio_mode"], "hw")
            self.assertEqual(tx_log[-1], ("stm1", "!MUTE,0\n"))

            r_pc = client.post("/api/audio-mode", json={"mode": "pc"})
            self.assertEqual(r_pc.status_code, 200)
            self.assertEqual(tx_log[-1], ("stm1", "!MUTE,1\n"))

            # 4. POST /api/button
            r_btn = client.post("/api/button", json={"node": "stm2_i", "idx": 0, "press": "long"})
            self.assertEqual(r_btn.status_code, 200)
            self.assertEqual(tx_log[-1], ("stm2_i", "!BTN,0,L\n"))

            # 5. POST /api/command
            r_cmd = client.post("/api/command", json={"node": "stm1", "cmd": "!BIND"})
            self.assertEqual(r_cmd.status_code, 200)
            self.assertEqual(tx_log[-1], ("stm1", "!BIND\n"))

            # 6. GET /api/logs/export
            r_logs = client.get("/api/logs/export")
            self.assertEqual(r_logs.status_code, 200)
            self.assertIn("!BTN,0,L", r_logs.text)
            self.assertIn("!BIND", r_logs.text)

            # 7. Dynamic safe WEB_DIR static serving (AUD-08) & path-traversal defense
            r_css = client.get("/styles.css")
            self.assertEqual(r_css.status_code, 200)
            self.assertIn("text/css", r_css.headers["content-type"])

            r_js = client.get("/app.js")
            self.assertEqual(r_js.status_code, 200)
            self.assertIn("javascript", r_js.headers["content-type"])

            r_404 = client.get("/does_not_exist_module.js")
            self.assertEqual(r_404.status_code, 404)

            for bad_static in ("/%2e%2e%2fserver.js", "/..%5cserver.js", "/../server.js"):
                r_bad = client.get(bad_static)
                self.assertIn(r_bad.status_code, (400, 404))

            # 8. WS /ws receives state snapshot and processes incoming command
            with client.websocket_connect("/ws") as ws:
                msg = ws.receive_json()
                self.assertEqual(msg["type"], "state")
                self.assertIn("nodes", msg["state"])
                ws.send_json({"action": "button", "node": "stm2_o", "idx": 3, "press": "short"})
                # Pull next snapshot to confirm command was processed
                msg2 = ws.receive_json()
                self.assertEqual(msg2["type"], "state")

        # Exiting TestClient triggers FastAPI lifespan shutdown -> sends !MUTE,0
        self.assertEqual(tx_log[-1], ("stm1", "!MUTE,0\n"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
