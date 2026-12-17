"""Unit and FastAPI integration test suite for PRISM Studio Loop Pad backend:
- Per-loop & full-song project JSON CRUD + path-traversal defense
- Real-time (< 5 ms) local music-theory analyzer (Key/Scale/Chords/Density) & 5 AI roles
- Optional external LLM adapter hook gating
- Pure-Python SMF Type 1 multi-track `.mid` binary parser verification
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import time
from typing import Any, Dict, List, Tuple
import unittest
import uuid

from fastapi.testclient import TestClient

_THIS_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _THIS_DIR.parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from ai_composer import (  # noqa: E402
    compose_ai_accompaniment,
    register_external_llm_adapter,
)
from loop_store import (  # noqa: E402
    ALLOWED_BEAT_PATTERNS,
    BAR_CHOICES,
    BEAT_CATALOG,
    BEAT_PATTERNS,
    BPM_MAX,
    BPM_MIN,
    BPM_PRESETS,
    CUSTOM_STEPS_RANGE,
    DRUM_INSTRUMENTS,
    GATE_STEPS_RANGE,
    GM_PROGRAM_BY_INSTRUMENT,
    INSTRUMENT_CATALOG,
    INSTRUMENT_CATEGORIES,
    INSTRUMENTS,
    LoopStore,
    QUANTIZE_CATALOG,
    QUANTIZE_TO_STEP_DIV,
    SCALE_CATALOG,
    TICKS_PER_STEP,
    TIME_SIG_CATALOG,
    TIME_SIGS,
    TPQN,
    build_smf_type1_midi,
    encode_vlq,
    get_catalog_payload,
    normalize_loop_slot,
    validate_safe_id,
)
from server import StudioState, WEB_DIR, create_app  # noqa: E402

# Rule 4 & OpenSpec invariant: strictly use d:\Project_Dir\STM\.tmp\test_loop_studio (never %TEMP% or /tmp)
_TMP_BASE = _PROJECT_ROOT / ".tmp" / "test_loop_studio"


def _read_vlq(buf: bytes, offset: int) -> Tuple[int, int]:
    """Decode standard MIDI Variable-Length Quantity returning `(value, next_offset)`."""
    val = 0
    while True:
        b = buf[offset]
        offset += 1
        val = (val << 7) | (b & 0x7F)
        if (b & 0x80) == 0:
            return val, offset


def _parse_smf_midi(raw: bytes) -> Dict[str, Any]:
    """Parse SMF Type 1 binary bytes into header fields and decoded per-track events."""
    if len(raw) < 14 or raw[:4] != b"MThd":
        raise AssertionError("Missing MThd magic header")
    hdr_len, fmt, ntrks, division = struct.unpack(">IHHH", raw[4:14])
    if hdr_len != 6:
        raise AssertionError(f"Unexpected MThd length {hdr_len}")

    pos = 14
    tracks: List[List[Dict[str, Any]]] = []
    for _ in range(ntrks):
        if raw[pos : pos + 4] != b"MTrk":
            raise AssertionError(f"Expected MTrk at offset {pos}")
        trk_len = struct.unpack(">I", raw[pos + 4 : pos + 8])[0]
        trk_end = pos + 8 + trk_len
        tpos = pos + 8
        abs_tick = 0
        events: List[Dict[str, Any]] = []

        while tpos < trk_end:
            delta, tpos = _read_vlq(raw, tpos)
            abs_tick += delta
            status = raw[tpos]
            tpos += 1
            if status == 0xFF:
                meta_type = raw[tpos]
                tpos += 1
                m_len, tpos = _read_vlq(raw, tpos)
                m_data = raw[tpos : tpos + m_len]
                tpos += m_len
                events.append(
                    {
                        "tick": abs_tick,
                        "kind": "meta",
                        "meta_type": meta_type,
                        "data": m_data,
                    }
                )
            elif (status & 0xF0) == 0xC0:
                prog = raw[tpos]
                tpos += 1
                events.append(
                    {
                        "tick": abs_tick,
                        "kind": "program_change",
                        "channel": status & 0x0F,
                        "program": prog,
                    }
                )
            elif (status & 0xF0) in (0x80, 0x90):
                note = raw[tpos]
                vel = raw[tpos + 1]
                tpos += 2
                is_on = ((status & 0xF0) == 0x90) and vel > 0
                events.append(
                    {
                        "tick": abs_tick,
                        "kind": "note_on" if is_on else "note_off",
                        "channel": status & 0x0F,
                        "midi": note,
                        "vel": vel,
                    }
                )
            else:
                raise AssertionError(f"Unexpected MIDI status 0x{status:02X} at {tpos}")

        if tpos != trk_end:
            raise AssertionError("Track boundary mismatch")
        tracks.append(events)
        pos = trk_end

    if pos != len(raw):
        raise AssertionError("Trailing bytes after last MTrk")

    return {
        "format": fmt,
        "num_tracks": ntrks,
        "division": division,
        "tracks": tracks,
    }


class TestLoopStoreAndSecurity(unittest.TestCase):
    def setUp(self) -> None:
        self.work_dir = _TMP_BASE / f"run_{uuid.uuid4().hex[:8]}"
        self.work_dir.mkdir(parents=True, exist_ok=True)
        self.store = LoopStore(self.work_dir)

    def tearDown(self) -> None:
        register_external_llm_adapter(None)
        if self.work_dir.exists():
            shutil.rmtree(self.work_dir, ignore_errors=True)
        if _TMP_BASE.exists() and not any(_TMP_BASE.iterdir()):
            shutil.rmtree(_TMP_BASE, ignore_errors=True)

    def test_loop_crud_and_project_crud(self) -> None:
        # 1. Auto-ID loop creation & normalization
        saved = self.store.save_loop(
            {
                "name": "Lofi Lead Phrase",
                "slotIndex": 0,
                "instrument": "handpan",
                "bars": 2,
                "quantize": "1/8",
                "bpm": 92,
                "tags": ["player", "lead"],
                "events": [
                    {"step": 0, "midis": [67, 60, 64, 60], "vel": 0.85, "gateSteps": 2, "layer": 1},
                    {"step": 8, "midis": [69, 65], "vel": 0.75, "gateSteps": 4, "layer": 2},
                ],
            }
        )
        self.assertTrue(saved["id"].startswith("loop_"))
        self.assertEqual(saved["stepDiv"], 2)
        self.assertEqual(saved["events"][0]["midis"], [60, 64, 67])

        listed = self.store.list_loops()
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["eventCount"], 2)
        self.assertEqual(listed[0]["instrument"], "handpan")

        fetched = self.store.get_loop(saved["id"])
        self.assertIsNotNone(fetched)
        assert fetched is not None
        self.assertEqual(fetched["name"], "Lofi Lead Phrase")

        # Update preserves createdAt
        created_ts = fetched["createdAt"]
        updated = self.store.save_loop({**fetched, "name": "Lofi Lead v2"})
        self.assertEqual(updated["createdAt"], created_ts)
        self.assertEqual(updated["name"], "Lofi Lead v2")

        self.assertTrue(self.store.delete_loop(saved["id"]))
        self.assertFalse(self.store.delete_loop(saved["id"]))
        self.assertIsNone(self.store.get_loop(saved["id"]))

        # 2. Full Song Project CRUD
        proj = self.store.save_project(
            {
                "id": "proj_demo_01",
                "name": "PRISM Live Set",
                "bpm": 108,
                "beatPattern": "house",
                "scale": "a_minor",
                "autoEvolve": True,
                "slots": [saved],
                "sections": [
                    {"id": "sec_1", "name": "Intro", "bars": 2, "beatPattern": "house", "activeSlots": [True, False, False, False, False, False]},
                    {"id": "sec_2", "name": "Main", "bars": 4, "beatPattern": "house", "activeSlots": [True, True, False, False, True, True]},
                ],
            }
        )
        self.assertEqual(proj["id"], "proj_demo_01")
        proj_list = self.store.list_projects()
        self.assertEqual(len(proj_list), 1)
        self.assertEqual(proj_list[0]["sectionCount"], 2)
        self.assertEqual(proj_list[0]["totalBars"], 6)

        got_proj = self.store.get_project("proj_demo_01")
        self.assertIsNotNone(got_proj)
        self.assertTrue(self.store.delete_project("proj_demo_01"))
        self.assertIsNone(self.store.get_project("proj_demo_01"))

    def test_path_traversal_defense(self) -> None:
        malicious_ids = [
            "../evil",
            "..\\evil",
            "../../etc/passwd",
            "loops/../secret",
            "C:\\Windows\\win.ini",
            ".hidden",
            "-leading_dash",
            "bad\x00null",
            "sub/path",
            "",
            "   ",
        ]
        for bad_id in malicious_ids:
            with self.assertRaises(ValueError, msg=f"Did not reject {bad_id!r}"):
                validate_safe_id(bad_id)
            if bad_id.strip():
                with self.assertRaises(ValueError):
                    self.store.save_loop({"id": bad_id, "name": "Attack"})
                with self.assertRaises(ValueError):
                    self.store.get_loop(bad_id)
                with self.assertRaises(ValueError):
                    self.store.delete_loop(bad_id)
                with self.assertRaises(ValueError):
                    self.store.save_project({"id": bad_id, "name": "Attack"})


class TestAiComposerTheoryAndLatency(unittest.TestCase):
    def tearDown(self) -> None:
        register_external_llm_adapter(None)

    def test_c_major_and_a_minor_key_and_chord_detection(self) -> None:
        # 1. C Major 2-bar progression: Bar 0 = C major triad (C4-E4-G4), Bar 1 = F major -> G7
        c_maj_slot = {
            "slotIndex": 0,
            "bars": 2,
            "muted": False,
            "events": [
                {"step": 0, "midis": [60, 64, 67], "vel": 0.9, "gateSteps": 4},
                {"step": 4, "midis": [62, 67], "vel": 0.75, "gateSteps": 4},
                {"step": 8, "midis": [60, 64, 72], "vel": 0.85, "gateSteps": 4},
                {"step": 16, "midis": [53, 57, 60], "vel": 0.88, "gateSteps": 8},
                {"step": 24, "midis": [55, 59, 62, 65], "vel": 0.88, "gateSteps": 8},
            ],
        }
        res_c = compose_ai_accompaniment(
            {"role": "bass", "targetSlot": 4, "bars": 2, "quantize": "1/8", "bpm": 96, "beatPattern": "lofi", "slots": [c_maj_slot]}
        )
        self.assertTrue(res_c["ok"])
        self.assertEqual(res_c["engine"], "local_theory_v1")
        self.assertEqual(res_c["analysis"]["keyRootPc"], 0)
        self.assertEqual(res_c["analysis"]["keyName"], "C")
        self.assertEqual(res_c["analysis"]["scaleType"], "major")
        self.assertEqual(res_c["analysis"]["label"], "C Major")
        self.assertEqual(res_c["analysis"]["chordsByBar"][0]["rootPc"], 0)

        # 2. A Minor 2-bar progression: Bar 0 = Am (A3-C4-E4), Bar 1 = Dm -> E7 (G#4)
        a_min_slot = {
            "slotIndex": 0,
            "bars": 2,
            "muted": False,
            "events": [
                {"step": 0, "midis": [57, 60, 64], "vel": 0.95, "gateSteps": 8},
                {"step": 8, "midis": [57, 64, 69], "vel": 0.85, "gateSteps": 8},
                {"step": 16, "midis": [62, 65, 69], "vel": 0.85, "gateSteps": 8},
                {"step": 24, "midis": [52, 56, 59, 64], "vel": 0.90, "gateSteps": 8},
            ],
        }
        res_am = compose_ai_accompaniment(
            {"role": "chords", "targetSlot": 4, "bars": 2, "quantize": "1/8", "bpm": 90, "beatPattern": "lofi", "slots": [a_min_slot]}
        )
        self.assertEqual(res_am["analysis"]["keyRootPc"], 9)
        self.assertEqual(res_am["analysis"]["keyName"], "A")
        self.assertEqual(res_am["analysis"]["scaleType"], "minor")
        self.assertEqual(res_am["analysis"]["label"], "A Minor")
        self.assertEqual(res_am["analysis"]["chordsByBar"][0]["rootPc"], 9)
        self.assertTrue(res_am["analysis"]["chordsByBar"][0]["quality"].startswith("min"))

        # 3. Pentatonic (5-note C major pentatonic without F/B) & Dorian (D dorian with B-natural)
        c_pent_slot = {
            "slotIndex": 0,
            "bars": 1,
            "muted": False,
            "events": [
                {"step": 0, "midis": [60, 67], "vel": 0.95, "gateSteps": 4},
                {"step": 4, "midis": [62], "vel": 0.80, "gateSteps": 2},
                {"step": 6, "midis": [64], "vel": 0.85, "gateSteps": 2},
                {"step": 8, "midis": [67], "vel": 0.90, "gateSteps": 4},
                {"step": 12, "midis": [69, 72], "vel": 0.85, "gateSteps": 4},
            ],
        }
        res_pent = compose_ai_accompaniment({"role": "arpeggio", "bars": 1, "slots": [c_pent_slot]})
        self.assertEqual(res_pent["analysis"]["keyRootPc"], 0)
        self.assertEqual(res_pent["analysis"]["scaleType"], "pentatonic")

        d_dorian_slot = {
            "slotIndex": 0,
            "bars": 1,
            "muted": False,
            "events": [
                {"step": 0, "midis": [50, 62, 65, 69], "vel": 0.95, "gateSteps": 4},
                {"step": 4, "midis": [64, 67], "vel": 0.80, "gateSteps": 4},
                {"step": 8, "midis": [50, 69, 71], "vel": 0.92, "gateSteps": 4},  # B-natural (71) over D
                {"step": 12, "midis": [60, 65, 71], "vel": 0.85, "gateSteps": 4},
            ],
        }
        res_dor = compose_ai_accompaniment({"role": "bass", "bars": 1, "slots": [d_dorian_slot]})
        self.assertEqual(res_dor["analysis"]["keyRootPc"], 2)
        self.assertEqual(res_dor["analysis"]["scaleType"], "dorian")

        # 4. Empty slots fallback -> C Major across all beat patterns
        for beat in ("off", "click", "lofi", "house", "trap", "bossa", "breakbeat"):
            res_empty = compose_ai_accompaniment({"role": "bass", "slots": [], "bars": 2, "beatPattern": beat})
            self.assertEqual(res_empty["analysis"]["label"], "C Major")
            self.assertEqual(res_empty["analysis"]["density"], 0.0)
            self.assertEqual(res_empty["analysis"]["openStepRatio"], 1.0)
            self.assertGreater(len(res_empty["loop"]["events"]), 0)

    def test_all_five_roles_ranges_open_steps_and_sub_5ms_latency(self) -> None:
        # Player plays only on first half of each bar (steps 0..7 and 16..23), leaving 8..15 and 24..31 open
        player_slot = {
            "slotIndex": 0,
            "bars": 2,
            "muted": False,
            "events": [
                {"step": 0, "midis": [60, 64, 67], "vel": 0.9, "gateSteps": 4},
                {"step": 4, "midis": [64, 67], "vel": 0.8, "gateSteps": 4},
                {"step": 16, "midis": [65, 69, 72], "vel": 0.9, "gateSteps": 4},
                {"step": 20, "midis": [67, 71], "vel": 0.8, "gateSteps": 4},
            ],
        }
        occupied_steps = set(range(0, 8)) | set(range(16, 24))

        role_ranges = {
            "bass": (36, 55),
            "chords": (48, 72),
            "counter_melody": (60, 84),
            "arpeggio": (55, 84),
        }

        # Warm-up call
        compose_ai_accompaniment({"role": "bass", "slots": [player_slot]})

        for role, (lo, hi) in role_ranges.items():
            t0 = time.perf_counter()
            res = compose_ai_accompaniment(
                {
                    "role": role,
                    "targetSlot": 4,
                    "instrument": "piano",
                    "bars": 2,
                    "quantize": "1/8",
                    "bpm": 100,
                    "beatPattern": "lofi",
                    "slots": [player_slot],
                    "seed": 7,
                }
            )
            dt_ms = (time.perf_counter() - t0) * 1000.0
            self.assertLess(dt_ms, 5.0, f"Role {role} took {dt_ms:.3f} ms (>= 5 ms)")
            self.assertLess(res["analysis"]["elapsedMs"], 5.0)
            loop = res["loop"]
            self.assertEqual(loop["instrument"], "piano")
            self.assertGreater(len(loop["events"]), 0)
            for ev in loop["events"]:
                for m in ev["midis"]:
                    self.assertTrue(lo <= m <= hi, f"{role} pitch {m} outside [{lo}, {hi}]")
            if role == "counter_melody":
                # Every counter-melody note must land on open steps where player rests
                open_hits = sum(1 for ev in loop["events"] if ev["step"] not in occupied_steps)
                self.assertEqual(open_hits, len(loop["events"]))

        # Full arrange role: 2 AI loops (Slot 4 bass + Slot 5 counter/arp) + 5 song sections < 5 ms
        t0 = time.perf_counter()
        full_res = compose_ai_accompaniment(
            {
                "role": "full_arrange",
                "bars": 2,
                "quantize": "1/8",
                "bpm": 96,
                "beatPattern": "bossa",
                "slots": [player_slot],
                "seed": 3,
            }
        )
        full_dt_ms = (time.perf_counter() - t0) * 1000.0
        self.assertLess(full_dt_ms, 5.0, f"full_arrange took {full_dt_ms:.3f} ms (>= 5 ms)")
        self.assertEqual(len(full_res["aiLoops"]), 2)
        self.assertEqual(full_res["aiLoops"][0]["slotIndex"], 4)
        self.assertEqual(full_res["aiLoops"][0]["aiRole"], "bass")
        self.assertEqual(full_res["aiLoops"][1]["slotIndex"], 5)
        self.assertIn(full_res["aiLoops"][1]["aiRole"], ("counter_melody", "arpeggio"))
        sec_names = [s["name"] for s in full_res["sections"]]
        self.assertEqual(sec_names, ["Intro", "Verse", "Chorus", "Bridge", "Outro"])

    def test_optional_external_llm_hook_gating(self) -> None:
        called = {"count": 0}

        def fake_adapter(req: Dict[str, Any], analysis: Dict[str, Any]) -> Dict[str, Any]:
            called["count"] += 1
            return {
                "engine": "mock_external_llm",
                "loop": {
                    "id": "ext_loop_1",
                    "slotIndex": 4,
                    "name": "EXT BASS",
                    "role": "ai",
                    "aiRole": "bass",
                    "instrument": "piano",
                    "bars": 1,
                    "quantize": "1/4",
                    "events": [{"step": 0, "midis": [36], "vel": 0.9, "gateSteps": 4}],
                },
            }

        register_external_llm_adapter(fake_adapter)
        old_key = os.environ.pop("PRISM_AI_API_KEY", None)
        try:
            # Without env key, must stay 100% offline local_theory_v1 even if useExternalLlm=True
            r1 = compose_ai_accompaniment({"role": "bass", "useExternalLlm": True, "slots": []})
            self.assertEqual(r1["engine"], "local_theory_v1")
            self.assertEqual(called["count"], 0)

            # With env key + useExternalLlm=False, still local_theory_v1
            os.environ["PRISM_AI_API_KEY"] = "test-ephemeral-flag"
            r2 = compose_ai_accompaniment({"role": "bass", "useExternalLlm": False, "slots": []})
            self.assertEqual(r2["engine"], "local_theory_v1")
            self.assertEqual(called["count"], 0)

            # With BOTH env key + useExternalLlm=True, hook activates cleanly
            r3 = compose_ai_accompaniment({"role": "bass", "useExternalLlm": True, "slots": []})
            self.assertEqual(r3["engine"], "mock_external_llm")
            self.assertEqual(called["count"], 1)
            self.assertEqual(r3["loop"]["id"], "ext_loop_1")
        finally:
            if old_key is None:
                os.environ.pop("PRISM_AI_API_KEY", None)
            else:
                os.environ["PRISM_AI_API_KEY"] = old_key


class TestSmfMidiExportAndFastApiRoutes(unittest.TestCase):
    def setUp(self) -> None:
        self.work_dir = _TMP_BASE / f"api_{uuid.uuid4().hex[:8]}"
        self.work_dir.mkdir(parents=True, exist_ok=True)

    def tearDown(self) -> None:
        if self.work_dir.exists():
            shutil.rmtree(self.work_dir, ignore_errors=True)
        if _TMP_BASE.exists() and not any(_TMP_BASE.iterdir()):
            shutil.rmtree(_TMP_BASE, ignore_errors=True)

    def test_smf_type1_midi_binary_structure_tempo_and_arrangement(self) -> None:
        self.assertEqual(encode_vlq(0), b"\x00")
        self.assertEqual(encode_vlq(120), b"\x78")
        self.assertEqual(encode_vlq(480), b"\x83\x60")

        project = {
            "name": "PRISM MIDI Verification",
            "bpm": 120,
            "beatPattern": "house",
            "useArrangement": True,
            "slots": [
                {
                    "id": "s1",
                    "slotIndex": 0,
                    "name": "Lead Handpan",
                    "instrument": "handpan",
                    "bars": 1,
                    "quantize": "1/4",
                    "volume": 0.9,
                    "muted": False,
                    "events": [
                        {"step": 0, "midis": [60, 64], "vel": 0.9, "gateSteps": 4},
                        {"step": 8, "midis": [67], "vel": 0.8, "gateSteps": 4},
                    ],
                },
                {
                    "id": "s5",
                    "slotIndex": 4,
                    "name": "AI Bass",
                    "instrument": "marimba",
                    "bars": 1,
                    "quantize": "1/4",
                    "volume": 0.85,
                    "muted": False,
                    "events": [
                        {"step": 0, "midis": [36], "vel": 0.95, "gateSteps": 4},
                    ],
                },
            ],
            "sections": [
                # Section 1 (1 bar): only Slot 0 active -> 3 NoteOns on Track 1, 0 on Track 2
                {"id": "sec_1", "name": "Intro", "bars": 1, "beatPattern": "house", "activeSlots": [True, False, False, False, False, False]},
                # Section 2 (2 bars): both Slot 0 and Slot 4 active -> Slot 0 plays 2x3=6 NoteOns, Slot 4 plays 2x1=2 NoteOns
                {"id": "sec_2", "name": "Drop", "bars": 2, "beatPattern": "house", "activeSlots": [True, False, False, False, True, False]},
            ],
        }

        midi_bytes = build_smf_type1_midi(project)
        parsed = _parse_smf_midi(midi_bytes)
        self.assertEqual(parsed["format"], 1)
        self.assertEqual(parsed["division"], TPQN)  # 480
        self.assertEqual(parsed["num_tracks"], 3)  # Conductor + 2 audible tracks

        # Track 0: tempo 120 BPM = 500,000 us/quarter, 4/4 time signature, EOT
        t0_events = parsed["tracks"][0]
        tempo_ev = next(e for e in t0_events if e["kind"] == "meta" and e["meta_type"] == 0x51)
        mpqn = (tempo_ev["data"][0] << 16) | (tempo_ev["data"][1] << 8) | tempo_ev["data"][2]
        self.assertEqual(mpqn, 500_000)
        ts_ev = next(e for e in t0_events if e["kind"] == "meta" and e["meta_type"] == 0x58)
        self.assertEqual(ts_ev["data"], b"\x04\x02\x18\x08")
        self.assertEqual(t0_events[-1]["meta_type"], 0x2F)

        # Track 1 (Lead Handpan): GM Program 114, 3 + 6 = 9 NoteOn and 9 balanced NoteOff
        t1_events = parsed["tracks"][1]
        pc1 = next(e for e in t1_events if e["kind"] == "program_change")
        self.assertEqual(pc1["program"], 114)
        t1_ons = [e for e in t1_events if e["kind"] == "note_on"]
        t1_offs = [e for e in t1_events if e["kind"] == "note_off"]
        self.assertEqual(len(t1_ons), 9)
        self.assertEqual(len(t1_offs), 9)

        # Track 2 (AI Bass): inactive in bar 0 (0..1920), starts exactly at bar 1 tick = 16 * 120 = 1920!
        t2_events = parsed["tracks"][2]
        t2_ons = [e for e in t2_events if e["kind"] == "note_on"]
        t2_offs = [e for e in t2_events if e["kind"] == "note_off"]
        self.assertEqual(len(t2_ons), 2)
        self.assertEqual(len(t2_offs), 2)
        self.assertEqual(t2_ons[0]["tick"], 16 * TICKS_PER_STEP)
        self.assertEqual(t2_ons[1]["tick"], 32 * TICKS_PER_STEP)

        # Fallback loop-mode export when useArrangement=False (expands across max slot bars)
        raw_loop_midi = build_smf_type1_midi({**project, "useArrangement": False})
        parsed_loop = _parse_smf_midi(raw_loop_midi)
        self.assertEqual(parsed_loop["num_tracks"], 3)
        loop_t2_ons = [e for e in parsed_loop["tracks"][2] if e["kind"] == "note_on"]
        self.assertEqual(len(loop_t2_ons), 1)
        self.assertEqual(loop_t2_ons[0]["tick"], 0)

    def test_fastapi_loop_projects_ai_and_midi_endpoints(self) -> None:
        state = StudioState(tx_callback=lambda _n, _p: True)
        app = create_app(no_serial=True, state=state, data_dir=self.work_dir)
        route_paths = {getattr(r, "path", "") for r in app.routes}
        self.assertIn("/{filename}.js", route_paths)
        self.assertIn("/{filename}.css", route_paths)
        self.assertIn("/api/catalog", route_paths)

        with TestClient(app) as client:
            # 0. Dynamic safe root JS/CSS serving works without 404 (AUD-08)
            for js_path in ("/loop_engine.js", "/loop_pad_ui.js", "/app.js", "/styles.css"):
                r_static = client.get(js_path)
                self.assertEqual(r_static.status_code, 200, f"Failed static serve for {js_path}")

            # 1. Loop REST CRUD + traversal block
            r_bad = client.post("/api/loops", json={"id": "../escape", "name": "Bad"})
            self.assertEqual(r_bad.status_code, 400)
            r_bad_get = client.get("/api/loops/sub/escape")
            self.assertEqual(r_bad_get.status_code, 400)

            r_create = client.post(
                "/api/loops",
                json={
                    "id": "loop_c_arp",
                    "name": "C Arp",
                    "instrument": "harp",
                    "bars": 2,
                    "quantize": "1/8",
                    "bpm": 96,
                    "events": [{"step": 0, "midis": [60, 64, 67], "vel": 0.85, "gateSteps": 2}],
                },
            )
            self.assertEqual(r_create.status_code, 200)
            self.assertTrue(r_create.json()["ok"])

            r_list = client.get("/api/loops")
            self.assertEqual(r_list.status_code, 200)
            self.assertEqual(len(r_list.json()["loops"]), 1)

            r_get = client.get("/api/loops/loop_c_arp")
            self.assertEqual(r_get.status_code, 200)
            self.assertEqual(r_get.json()["loop"]["instrument"], "harp")

            # 2. AI Compose endpoint
            r_ai = client.post(
                "/api/ai/compose",
                json={
                    "role": "full_arrange",
                    "bars": 2,
                    "quantize": "1/8",
                    "bpm": 96,
                    "beatPattern": "lofi",
                    "slots": [r_get.json()["loop"]],
                },
            )
            self.assertEqual(r_ai.status_code, 200)
            ai_json = r_ai.json()
            self.assertTrue(ai_json["ok"])
            self.assertEqual(len(ai_json["aiLoops"]), 2)
            self.assertEqual(len(ai_json["sections"]), 5)

            # 3. Project REST CRUD
            proj_payload = {
                "id": "proj_e2e",
                "name": "E2E Session",
                "bpm": 96,
                "beatPattern": "lofi",
                "slots": [r_get.json()["loop"]] + ai_json["aiLoops"],
                "sections": ai_json["sections"],
            }
            r_pcreate = client.post("/api/projects", json=proj_payload)
            self.assertEqual(r_pcreate.status_code, 200)
            self.assertEqual(client.get("/api/projects").json()["projects"][0]["id"], "proj_e2e")
            self.assertEqual(client.get("/api/projects/proj_e2e").status_code, 200)

            # 4. MIDI Export endpoint
            r_midi = client.post("/api/export/midi", json=proj_payload)
            self.assertEqual(r_midi.status_code, 200)
            self.assertIn("audio/midi", r_midi.headers["content-type"])
            self.assertIn('filename="e2e_session.mid"', r_midi.headers["content-disposition"])
            parsed_midi = _parse_smf_midi(r_midi.content)
            self.assertEqual(parsed_midi["format"], 1)
            self.assertEqual(parsed_midi["num_tracks"], 4)  # Track 0 + 3 tracks

            # 5. Cleanup delete & 404 verify
            self.assertEqual(client.delete("/api/loops/loop_c_arp").status_code, 200)
            self.assertEqual(client.get("/api/loops/loop_c_arp").status_code, 404)
            self.assertEqual(client.delete("/api/projects/proj_e2e").status_code, 200)
            self.assertEqual(client.get("/api/projects/proj_e2e").status_code, 404)

    def test_all_30_instruments_normalize_roundtrip_and_midi_export(self) -> None:
        expected_30 = (
            "handpan",
            "pad",
            "laserharp",
            "marimba",
            "harp",
            "piano",
            "violin",
            "trumpet",
            "vocal",
            "drum_club",
            "drum_808",
            "perc_latin",
            "supersaw",
            "acid303",
            "house_stab",
            "pluck_edm",
            "rave_horn",
            "sub808",
            "reese_bass",
            "wobble_bass",
            "fm_slap",
            "epiano",
            "chiptune",
            "dist_guitar",
            "sleigh_bells",
            "celesta",
            "music_box",
            "church_organ",
            "tubular_bells",
            "warm_strings",
        )
        self.assertEqual(len(INSTRUMENTS), 30)
        self.assertEqual(set(INSTRUMENTS), set(expected_30))
        self.assertIn("carol_jingle", ALLOWED_BEAT_PATTERNS)
        self.assertIn("carol_waltz", ALLOWED_BEAT_PATTERNS)

        # Verify exact GM programs for the 6 Carol instruments
        self.assertEqual(GM_PROGRAM_BY_INSTRUMENT["sleigh_bells"], 112)
        self.assertEqual(GM_PROGRAM_BY_INSTRUMENT["celesta"], 8)
        self.assertEqual(GM_PROGRAM_BY_INSTRUMENT["music_box"], 10)
        self.assertEqual(GM_PROGRAM_BY_INSTRUMENT["church_organ"], 19)
        self.assertEqual(GM_PROGRAM_BY_INSTRUMENT["tubular_bells"], 14)
        self.assertEqual(GM_PROGRAM_BY_INSTRUMENT["warm_strings"], 48)

        store = LoopStore(self.work_dir)
        for idx, inst in enumerate(expected_30):
            slot_payload = {
                "id": f"inst_test_{idx:02d}_{inst}",
                "slotIndex": idx % 6,
                "name": f"Test {inst}",
                "instrument": inst,
                "bars": 1,
                "quantize": "1/8",
                "bpm": 124,
                "events": [
                    {"step": 0, "midis": [60], "vel": 0.9, "gateSteps": 2},
                    {"step": 4, "midis": [64], "vel": 0.85, "gateSteps": 2},
                ],
            }
            norm = normalize_loop_slot(slot_payload, require_id=True)
            self.assertEqual(norm["instrument"], inst)

            saved = store.save_loop(slot_payload)
            loaded = store.get_loop(saved["id"])
            self.assertIsNotNone(loaded)
            assert loaded is not None
            self.assertEqual(loaded["instrument"], inst)

            midi_bytes = build_smf_type1_midi(
                {
                    "name": f"MIDI {inst}",
                    "bpm": 124,
                    "useArrangement": False,
                    "slots": [loaded],
                    "sections": [],
                }
            )
            parsed = _parse_smf_midi(midi_bytes)
            self.assertEqual(parsed["format"], 1)
            self.assertEqual(parsed["num_tracks"], 2)

            trk_events = parsed["tracks"][1]
            pc_ev = next(e for e in trk_events if e["kind"] == "program_change")
            note_ons = [e for e in trk_events if e["kind"] == "note_on"]
            note_offs = [e for e in trk_events if e["kind"] == "note_off"]
            self.assertEqual(len(note_ons), 2)
            self.assertEqual(len(note_offs), 2)
            self.assertEqual(pc_ev["program"], GM_PROGRAM_BY_INSTRUMENT[inst])
            if inst in DRUM_INSTRUMENTS:
                self.assertEqual(pc_ev["channel"], 9, f"{inst} must export on GM drum channel 9")
                self.assertTrue(all(e["channel"] == 9 for e in note_ons))
            else:
                self.assertNotEqual(pc_ev["channel"], 9, f"{inst} must not use GM drum channel 9")

        # Verify AI composer accepts new synth/bass/carol instruments cleanly
        for role, inst in (
            ("bass", "sub808"),
            ("chords", "supersaw"),
            ("arpeggio", "pluck_edm"),
            ("chords", "church_organ"),
            ("arpeggio", "celesta"),
        ):
            ai_res = compose_ai_accompaniment(
                {"role": role, "instrument": inst, "bars": 2, "beatPattern": "carol_jingle", "slots": []}
            )
            self.assertTrue(ai_res["ok"])
            self.assertEqual(ai_res["loop"]["instrument"], inst)
            self.assertGreater(len(ai_res["loop"]["events"]), 0)

    def test_waltz_3_4_time_signature_save_load_ai_and_midi(self) -> None:
        store = LoopStore(self.work_dir)
        # 1. Loop save/load with 3/4 timeSig (2 bars = 24 steps: 0..23)
        waltz_slot = store.save_loop(
            {
                "id": "carol_silent_night",
                "slotIndex": 0,
                "name": "Silent Night Celesta",
                "instrument": "celesta",
                "bars": 2,
                "timeSig": "3/4",
                "quantize": "1/8",
                "bpm": 108,
                "events": [
                    {"step": 0, "midis": [67], "vel": 0.9, "gateSteps": 4},
                    {"step": 4, "midis": [69], "vel": 0.85, "gateSteps": 2},
                    {"step": 8, "midis": [67], "vel": 0.85, "gateSteps": 4},
                    {"step": 12, "midis": [64], "vel": 0.9, "gateSteps": 6},
                ],
            }
        )
        self.assertEqual(waltz_slot["timeSig"], "3/4")
        loaded_slot = store.get_loop("carol_silent_night")
        self.assertIsNotNone(loaded_slot)
        assert loaded_slot is not None
        self.assertEqual(loaded_slot["timeSig"], "3/4")

        # 2. AI Composer in 3/4 waltz mode (12 steps/bar -> 2 bars = 24 steps)
        for role in ("bass", "chords", "counter_melody", "arpeggio", "full_arrange"):
            ai_res = compose_ai_accompaniment(
                {
                    "role": role,
                    "bars": 2,
                    "timeSig": "3/4",
                    "quantize": "1/8",
                    "bpm": 108,
                    "beatPattern": "carol_waltz",
                    "slots": [loaded_slot],
                }
            )
            self.assertTrue(ai_res["ok"])
            self.assertEqual(ai_res["analysis"]["timeSig"], "3/4")
            self.assertEqual(ai_res["analysis"]["stepsPerBar"], 12)
            for lp in ai_res["aiLoops"]:
                self.assertEqual(lp["timeSig"], "3/4")
                self.assertGreater(len(lp["events"]), 0)
                for ev in lp["events"]:
                    self.assertTrue(0 <= ev["step"] < 24, f"3/4 step out of range: {ev['step']}")

        # 3. Project save/load + SMF Type 1 MIDI export in 3/4 time signature
        proj_saved = store.save_project(
            {
                "id": "proj_waltz_01",
                "name": "Christmas Waltz",
                "bpm": 108,
                "timeSig": "3/4",
                "beatPattern": "carol_waltz",
                "slots": [
                    loaded_slot,
                    {
                        "id": "waltz_organ",
                        "slotIndex": 4,
                        "name": "Cathedral Organ",
                        "instrument": "church_organ",
                        "bars": 1,
                        "timeSig": "3/4",
                        "quantize": "1/4",
                        "volume": 0.85,
                        "events": [{"step": 0, "midis": [48, 55], "vel": 0.9, "gateSteps": 4}],
                    },
                ],
                "sections": [
                    {"id": "sec_1", "name": "Intro", "bars": 1, "beatPattern": "carol_waltz", "activeSlots": [True, False, False, False, False, False]},
                    {"id": "sec_2", "name": "Chorus", "bars": 2, "beatPattern": "carol_waltz", "activeSlots": [True, False, False, False, True, False]},
                ],
            }
        )
        self.assertEqual(proj_saved["timeSig"], "3/4")
        loaded_proj = store.get_project("proj_waltz_01")
        self.assertIsNotNone(loaded_proj)
        assert loaded_proj is not None
        self.assertEqual(loaded_proj["timeSig"], "3/4")

        midi_bytes = build_smf_type1_midi({**loaded_proj, "useArrangement": True})
        parsed = _parse_smf_midi(midi_bytes)
        self.assertEqual(parsed["format"], 1)
        self.assertEqual(parsed["num_tracks"], 3)

        # Verify 3/4 SMF Time Signature meta event (FF 58 04 03 02 18 08)
        ts_ev = next(e for e in parsed["tracks"][0] if e["kind"] == "meta" and e["meta_type"] == 0x58)
        self.assertEqual(ts_ev["data"], b"\x03\x02\x18\x08")

        # Section 2 (Organ) starts at bar 1 = 12 * 120 = 1440 ticks (3/4 bar, not 1920!)
        t2_ons = [e for e in parsed["tracks"][2] if e["kind"] == "note_on"]
        self.assertEqual(t2_ons[0]["tick"], 12 * TICKS_PER_STEP)

    def test_eight_quantize_divisions_and_6_8_carol_time_signature(self) -> None:
        expected_divs = {
            "1/1": 16,
            "3/4": 12,
            "1/2": 8,
            "3/8": 6,
            "1/4": 4,
            "3/16": 3,
            "1/8": 2,
            "1/16": 1,
        }
        self.assertEqual(QUANTIZE_TO_STEP_DIV, expected_divs)

        store = LoopStore(self.work_dir)
        # 1. Verify all 8 quantize divisions normalize, round-trip, and work with AI composer
        for idx, (q_label, expected_div) in enumerate(expected_divs.items()):
            saved = store.save_loop(
                {
                    "id": f"qtest_{idx}_{expected_div}",
                    "slotIndex": 0,
                    "name": f"Quantize {q_label}",
                    "instrument": "music_box",
                    "bars": 1,
                    "timeSig": "6/8",
                    "quantize": q_label,
                    "bpm": 100,
                    "events": [{"step": 0, "midis": [67], "vel": 0.9, "gateSteps": expected_div}],
                }
            )
            self.assertEqual(saved["quantize"], q_label)
            self.assertEqual(saved["stepDiv"], expected_div)
            self.assertEqual(saved["timeSig"], "6/8")
            loaded = store.get_loop(saved["id"])
            self.assertIsNotNone(loaded)
            assert loaded is not None
            self.assertEqual(loaded["quantize"], q_label)
            self.assertEqual(loaded["stepDiv"], expected_div)

            ai_res = compose_ai_accompaniment(
                {
                    "role": "bass",
                    "bars": 2,
                    "timeSig": "6/8",
                    "quantize": q_label,
                    "beatPattern": "carol_waltz",
                    "slots": [loaded],
                }
            )
            self.assertTrue(ai_res["ok"])
            self.assertEqual(ai_res["analysis"]["timeSig"], "6/8")
            self.assertEqual(ai_res["analysis"]["stepsPerBar"], 12)
            self.assertEqual(ai_res["loop"]["quantize"], q_label)
            for ev in ai_res["loop"]["events"]:
                self.assertTrue(0 <= ev["step"] < 24)

        # 2. Verify 6/8 project save/load + SMF Type 1 MIDI header FF 58 04 06 03 18 08
        proj = store.save_project(
            {
                "id": "proj_carol_6_8",
                "name": "Silent Night 6/8",
                "bpm": 96,
                "timeSig": "6/8",
                "beatPattern": "carol_waltz",
                "slots": [
                    {
                        "id": "s_6_8",
                        "slotIndex": 0,
                        "name": "Music Box 6/8",
                        "instrument": "music_box",
                        "bars": 1,
                        "timeSig": "6/8",
                        "quantize": "3/8",
                        "events": [
                            {"step": 0, "midis": [67], "vel": 0.9, "gateSteps": 6},
                            {"step": 6, "midis": [69], "vel": 0.85, "gateSteps": 6},
                        ],
                    }
                ],
                "sections": [
                    {"id": "sec_1", "name": "Verse", "bars": 2, "beatPattern": "carol_waltz", "activeSlots": [True, False, False, False, False, False]},
                ],
            }
        )
        self.assertEqual(proj["timeSig"], "6/8")
        got = store.get_project("proj_carol_6_8")
        self.assertIsNotNone(got)
        assert got is not None
        self.assertEqual(got["timeSig"], "6/8")

        midi_bytes = build_smf_type1_midi({**got, "useArrangement": True})
        parsed = _parse_smf_midi(midi_bytes)
        ts_ev = next(e for e in parsed["tracks"][0] if e["kind"] == "meta" and e["meta_type"] == 0x58)
        self.assertEqual(ts_ev["data"], b"\x06\x03\x18\x08")
        t1_ons = [e for e in parsed["tracks"][1] if e["kind"] == "note_on"]
        self.assertEqual([e["tick"] for e in t1_ons], [0, 6 * TICKS_PER_STEP, 12 * TICKS_PER_STEP, 18 * TICKS_PER_STEP])

    def test_custom_steps_grid_length_roundtrip(self) -> None:
        store = LoopStore(self.work_dir)
        # Omitted / None / 0 -> None
        for raw_val in (None, 0, ""):
            norm_none = normalize_loop_slot(
                {"id": "cs_none", "name": "No Custom", "bars": 2, "customSteps": raw_val},
                require_id=True,
            )
            self.assertIsNone(norm_none["customSteps"])

        # Explicit customSteps (8, 12, 24, 32) round-trip cleanly + allow step up to max(bars*spb, customSteps)-1
        for cs in (8, 12, 24, 32):
            last_step = cs - 1
            payload = {
                "id": f"cs_loop_{cs}",
                "slotIndex": 1,
                "name": f"Custom {cs} Steps",
                "instrument": "celesta",
                "bars": 1,
                "timeSig": "4/4",
                "quantize": "1/8",
                "customSteps": cs,
                "events": [
                    {"step": 0, "midis": [60], "vel": 0.9, "gateSteps": 2},
                    {"step": last_step, "midis": [67], "vel": 0.85, "gateSteps": 3},
                ],
            }
            norm = normalize_loop_slot(payload, require_id=True)
            self.assertEqual(norm["customSteps"], cs)
            self.assertEqual(norm["events"][-1]["step"], last_step)
            self.assertEqual(norm["events"][-1]["gateSteps"], 3)

            saved = store.save_loop(payload)
            loaded = store.get_loop(saved["id"])
            self.assertIsNotNone(loaded)
            assert loaded is not None
            self.assertEqual(loaded["customSteps"], cs)
            self.assertEqual(loaded["events"][-1]["step"], last_step)
            self.assertEqual(loaded["events"][-1]["gateSteps"], 3)


class TestCatalogAndRouteParity(unittest.TestCase):
    """Automated SSOT parity checks across loop_store.py, GET /api/catalog, prism_catalog.js, and web/*.js."""

    def test_api_catalog_schema_and_counts(self) -> None:
        state = StudioState(tx_callback=lambda _n, _p: True)
        app = create_app(no_serial=True, state=state)

        with TestClient(app) as client:
            resp = client.get("/api/catalog")
            self.assertEqual(resp.status_code, 200)
            cat = resp.json()

        expected_keys = {
            "ok",
            "categories",
            "instruments",
            "instrumentIds",
            "drumInstruments",
            "beats",
            "beatIds",
            "quantize",
            "quantizeToStepDiv",
            "timeSigs",
            "scales",
            "barChoices",
            "bpmRange",
            "bpmPresets",
            "customStepsRange",
            "gateStepsRange",
        }
        self.assertTrue(expected_keys.issubset(set(cat.keys())))
        self.assertTrue(cat["ok"])

        # 5 fixed categories
        self.assertEqual([c["id"] for c in cat["categories"]], ["drum", "club", "bass", "melodic", "carol"])
        self.assertEqual(len(cat["categories"]), len(INSTRUMENT_CATEGORIES))

        # 30 instruments + 3 GM Ch 9 drum kits
        self.assertEqual(len(cat["instruments"]), 30)
        self.assertEqual(len(cat["instrumentIds"]), 30)
        self.assertEqual(set(cat["instrumentIds"]), set(INSTRUMENTS))
        self.assertEqual(cat["drumInstruments"], list(DRUM_INSTRUMENTS))
        for inst in cat["instruments"]:
            self.assertEqual(inst["gmProgram"], GM_PROGRAM_BY_INSTRUMENT[inst["id"]])
            if inst["id"] in DRUM_INSTRUMENTS:
                self.assertTrue(inst["isDrum"])
                self.assertEqual(inst["midiChannel"], 9)
            else:
                self.assertFalse(inst["isDrum"])

        # 9 canonical beats
        self.assertEqual(len(cat["beats"]), 9)
        self.assertEqual(cat["beatIds"], list(BEAT_PATTERNS))
        beat_by_id = {b["id"]: b for b in cat["beats"]}
        self.assertEqual(beat_by_id["carol_jingle"]["defaultTimeSig"], "4/4")
        self.assertEqual(beat_by_id["carol_waltz"]["defaultTimeSig"], "3/4")

        # 8 quantize divisions & 3 time signatures
        self.assertEqual(len(cat["quantize"]), 8)
        self.assertEqual(cat["quantizeToStepDiv"], QUANTIZE_TO_STEP_DIV)
        self.assertEqual([t["id"] for t in cat["timeSigs"]], list(TIME_SIGS))
        self.assertEqual({t["id"]: t["stepsPerBar"] for t in cat["timeSigs"]}, {"4/4": 16, "3/4": 12, "6/8": 12})

        # 6 scales including AUD-15 a_minor fix
        self.assertEqual(len(cat["scales"]), len(SCALE_CATALOG))
        scales_by_id = {s["id"]: s for s in cat["scales"]}
        self.assertEqual(scales_by_id["a_minor"]["rootPc"], 9)
        self.assertEqual(scales_by_id["a_minor"]["intervals"], [0, 2, 3, 5, 7, 8, 10])
        self.assertEqual(scales_by_id["a_minor"]["pitchClasses"], [9, 11, 0, 2, 4, 5, 7])

        # Ranges & presets
        self.assertEqual(cat["barChoices"], list(BAR_CHOICES))
        self.assertEqual(cat["bpmRange"], [BPM_MIN, BPM_MAX])
        self.assertEqual(cat["bpmPresets"], list(BPM_PRESETS))
        self.assertEqual(cat["customStepsRange"], list(CUSTOM_STEPS_RANGE))
        self.assertEqual(cat["gateStepsRange"], list(GATE_STEPS_RANGE))

    def test_prism_catalog_js_1to1_parity_with_loop_store(self) -> None:
        catalog_js = WEB_DIR / "prism_catalog.js"
        self.assertTrue(catalog_js.is_file(), f"Missing frontend SSOT catalog: {catalog_js}")

        backend = get_catalog_payload()
        node_script = (
            "const cat = require(process.argv[1]);"
            "const backend = JSON.parse(process.argv[2]);"
            "const before = {"
            "  categories: cat.INSTRUMENT_CATEGORIES,"
            "  instruments: cat.INSTRUMENTS,"
            "  instrumentIds: cat.INSTRUMENT_IDS,"
            "  drumInstruments: Array.from(cat.DRUM_KIT_INSTRUMENTS),"
            "  beats: cat.BEAT_PATTERNS,"
            "  beatIds: cat.BEAT_PATTERN_IDS,"
            "  quantizeChoices: cat.QUANTIZE_CHOICES,"
            "  quantizeToStepDiv: cat.QUANTIZE_TO_STEP_DIV,"
            "  timeSigs: cat.TIME_SIGS,"
            "  timeSigSteps: cat.TIME_SIG_STEPS,"
            "  scales: cat.SCALES,"
            "  barChoices: cat.BAR_CHOICES,"
            "  bpmRange: cat.BPM_RANGE,"
            "  bpmPresets: cat.BPM_PRESETS,"
            "  customStepsRange: cat.CUSTOM_STEPS_RANGE,"
            "  gateStepsRange: cat.GATE_STEPS_RANGE,"
            "};"
            "const hydrated = cat.hydrateFromServer(backend);"
            "console.log(JSON.stringify({ before, hydrated, afterInstCount: cat.INSTRUMENT_IDS.length }));"
        )
        proc = subprocess.run(
            ["node", "-e", node_script, str(catalog_js), json.dumps(backend)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"Node failed loading prism_catalog.js: {proc.stderr}")
        parsed = json.loads(proc.stdout)
        js_cat = parsed["before"]

        self.assertTrue(parsed["hydrated"])
        self.assertEqual(parsed["afterInstCount"], 30)

        # 1:1 Categories (5)
        self.assertEqual(js_cat["categories"], backend["categories"])

        # 1:1 Instruments (30 IDs, order, category, gmProgram, midiChannel, isDrum, isStabPluck)
        self.assertEqual(len(js_cat["instrumentIds"]), 30)
        self.assertEqual(js_cat["instrumentIds"], backend["instrumentIds"])
        self.assertEqual(set(js_cat["instrumentIds"]), set(INSTRUMENTS))
        self.assertEqual(js_cat["instruments"], backend["instruments"])
        self.assertEqual(set(js_cat["drumInstruments"]), set(DRUM_INSTRUMENTS))

        # 1:1 Beats (9)
        self.assertEqual(js_cat["beatIds"], backend["beatIds"])
        self.assertEqual(js_cat["beats"], [dict(b) for b in BEAT_CATALOG])

        # 1:1 Quantize (8)
        self.assertEqual(js_cat["quantizeChoices"], [q["id"] for q in QUANTIZE_CATALOG])
        self.assertEqual(js_cat["quantizeToStepDiv"], QUANTIZE_TO_STEP_DIV)

        # 1:1 Time Signatures (3)
        self.assertEqual(js_cat["timeSigs"], [t["id"] for t in TIME_SIG_CATALOG])
        self.assertEqual(js_cat["timeSigSteps"], {t["id"]: t["stepsPerBar"] for t in TIME_SIG_CATALOG})

        # 1:1 Scales (6)
        for sc in backend["scales"]:
            sid = sc["id"]
            self.assertIn(sid, js_cat["scales"])
            self.assertEqual(js_cat["scales"][sid]["rootPc"], sc["rootPc"])
            self.assertEqual(js_cat["scales"][sid]["intervals"], sc["intervals"])
            self.assertEqual(js_cat["scales"][sid]["pitchClasses"], sc["pitchClasses"])

        # Ranges & Presets
        self.assertEqual(js_cat["barChoices"], backend["barChoices"])
        self.assertEqual(js_cat["bpmRange"], backend["bpmRange"])
        self.assertEqual(js_cat["bpmPresets"], backend["bpmPresets"])
        self.assertEqual(js_cat["customStepsRange"], backend["customStepsRange"])
        self.assertEqual(js_cat["gateStepsRange"], backend["gateStepsRange"])

    def test_web_js_fetch_api_paths_registered_in_fastapi(self) -> None:
        state = StudioState(tx_callback=lambda _n, _p: True)
        app = create_app(no_serial=True, state=state)
        api_routes = [
            r for r in app.routes
            if getattr(r, "path", "").startswith("/api/") and hasattr(r, "path_regex")
        ]

        # Match fetch("/api/..."), fetch('/api/...'), fetch(`/api/...`), and postJson("/api/...")
        call_re = re.compile(r"""\b(?:fetch|postJson)\s*\(\s*(['"`])(/api/[^'"`]+)\1""")
        discovered: List[Tuple[str, str]] = []

        for js_file in sorted(WEB_DIR.glob("*.js")):
            text = js_file.read_text(encoding="utf-8")
            for match in call_re.finditer(text):
                raw_url = match.group(2)
                # Strip query string and substitute JS template expressions `${...}` with a sample path segment
                normalized = raw_url.split("?", 1)[0]
                normalized = re.sub(r"\$\{[^}]+\}", "sample_id", normalized)
                discovered.append((js_file.name, normalized))

        unique_paths = sorted({path for _, path in discovered})
        self.assertGreaterEqual(
            len(unique_paths),
            8,
            f"Expected >= 8 /api/* calls in web/*.js, found: {unique_paths}",
        )

        unmatched: List[Tuple[str, str]] = []
        for fname, api_path in discovered:
            if not any(route.path_regex.match(api_path) for route in api_routes):
                unmatched.append((fname, api_path))

        self.assertEqual(
            unmatched,
            [],
            f"Frontend JS references unregistered FastAPI /api/* routes: {unmatched}",
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
