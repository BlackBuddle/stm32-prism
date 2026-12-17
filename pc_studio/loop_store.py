"""Persistent JSON Loop/Project store and pure-Python SMF Type 1 MIDI exporter for PRISM Studio."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import struct
import threading
from typing import Any, Dict, List, Optional, Tuple
import uuid

QUANTIZE_TO_STEP_DIV: Dict[str, int] = {
    "1/1": 16,
    "3/4": 12,
    "1/2": 8,
    "3/8": 6,
    "1/4": 4,
    "3/16": 3,
    "1/8": 2,
    "1/16": 1,
}
STEP_DIV_TO_QUANTIZE: Dict[int, str] = {v: k for k, v in QUANTIZE_TO_STEP_DIV.items()}

BAR_CHOICES: Tuple[int, ...] = (1, 2, 4, 8)
INSTRUMENTS: Tuple[str, ...] = (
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
DRUM_INSTRUMENTS: Tuple[str, ...] = (
    "drum_club",
    "drum_808",
    "perc_latin",
)
TIME_SIGS: Tuple[str, ...] = ("4/4", "3/4", "6/8")
BEAT_PATTERNS: Tuple[str, ...] = (
    "off",
    "click",
    "lofi",
    "house",
    "trap",
    "bossa",
    "breakbeat",
    "carol_jingle",
    "carol_waltz",
)
ALLOWED_BEAT_PATTERNS: Tuple[str, ...] = BEAT_PATTERNS + ("groove",)
BPM_MIN = 60
BPM_MAX = 160
BPM_PRESETS: Tuple[int, ...] = (72, 84, 88, 96, 108, 110, 120, 124, 132, 140)
CUSTOM_STEPS_RANGE: Tuple[int, int] = (4, 128)
GATE_STEPS_RANGE: Tuple[int, int] = (1, 16)

NOTE_NAMES: Tuple[str, ...] = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
PC_NAMES: Tuple[str, ...] = NOTE_NAMES

STAB_PLUCK_INSTRUMENTS: Tuple[str, ...] = (
    "acid303",
    "house_stab",
    "pluck_edm",
    "rave_horn",
    "fm_slap",
    "epiano",
    "sleigh_bells",
    "celesta",
    "music_box",
)

# Standard General MIDI (0-indexed) Program Change numbers for PRISM's 30 instruments
GM_PROGRAM_BY_INSTRUMENT: Dict[str, int] = {
    "handpan": 114,      # Steel Drums
    "pad": 89,           # Pad 2 (warm)
    "laserharp": 81,     # Lead 2 (sawtooth)
    "marimba": 12,       # Marimba
    "harp": 46,          # Orchestral Harp
    "piano": 0,          # Acoustic Grand Piano
    "violin": 40,        # Violin
    "trumpet": 56,       # Trumpet
    "vocal": 52,         # Choir Aahs
    "drum_club": 25,     # TR-909 / Electronic Kit (GM ch 9)
    "drum_808": 25,      # TR-808 / Electronic Kit (GM ch 9)
    "perc_latin": 0,     # Standard / Latin Percussion Kit (GM ch 9)
    "supersaw": 81,      # Lead 2 (sawtooth)
    "acid303": 38,       # Synth Bass 1
    "house_stab": 17,    # Percussive Organ
    "pluck_edm": 80,     # Lead 1 (square/pluck)
    "rave_horn": 62,     # Synth Brass 1
    "sub808": 39,        # Synth Bass 2
    "reese_bass": 38,    # Synth Bass 1
    "wobble_bass": 39,   # Synth Bass 2
    "fm_slap": 36,       # Slap Bass 1
    "epiano": 4,         # Electric Piano 1 (Rhodes)
    "chiptune": 80,      # Lead 1 (square)
    "dist_guitar": 30,   # Distortion Guitar
    "sleigh_bells": 112, # Tinkle Bell / Sleigh Bells
    "celesta": 8,        # Celesta
    "music_box": 10,     # Music Box
    "church_organ": 19,  # Church Organ
    "tubular_bells": 14, # Tubular Bells
    "warm_strings": 48,  # String Ensemble 1
}

# ---- Single Source of Truth (SSOT) Studio Catalog (served via GET /api/catalog) ----
INSTRUMENT_CATEGORIES: Tuple[Dict[str, str], ...] = (
    {"id": "drum", "label": "DRUM", "groupLabel": "DRUMS & PERC"},
    {"id": "club", "label": "CLUB", "groupLabel": "CLUB & EDM"},
    {"id": "bass", "label": "BASS", "groupLabel": "BASS & GROOVE"},
    {"id": "melodic", "label": "MELODIC", "groupLabel": "MELODIC & RETRO"},
    {"id": "carol", "label": "CAROL", "groupLabel": "CAROL & HOLIDAY"},
)

_INSTRUMENT_SPEC_ROWS: Tuple[Tuple[str, str, str], ...] = (
    # DRUM (3)
    ("drum_club", "909 CLUB DRUM", "drum"),
    ("drum_808", "808 TRAP KIT", "drum"),
    ("perc_latin", "CONGA PERC", "drum"),
    # CLUB (6)
    ("supersaw", "SUPERSAW", "club"),
    ("acid303", "ACID 303", "club"),
    ("house_stab", "HOUSE STAB", "club"),
    ("pluck_edm", "FUTURE PLUCK", "club"),
    ("rave_horn", "CLUB BRASS", "club"),
    ("laserharp", "LASER HARP", "club"),
    # BASS (4)
    ("sub808", "808 SUB", "bass"),
    ("reese_bass", "REESE BASS", "bass"),
    ("wobble_bass", "DUB WOBBLE", "bass"),
    ("fm_slap", "FM SLAP", "bass"),
    # MELODIC (11)
    ("handpan", "HANDPAN", "melodic"),
    ("pad", "AMBIENT PAD", "melodic"),
    ("marimba", "MARIMBA", "melodic"),
    ("harp", "CONCERT HARP", "melodic"),
    ("piano", "GRAND PIANO", "melodic"),
    ("epiano", "RHODES EP", "melodic"),
    ("chiptune", "8-BIT CHIP", "melodic"),
    ("dist_guitar", "ROCK GUITAR", "melodic"),
    ("violin", "VIOLIN", "melodic"),
    ("trumpet", "TRUMPET", "melodic"),
    ("vocal", "VOCAL", "melodic"),
    # CAROL (6)
    ("sleigh_bells", "SLEIGH BELLS", "carol"),
    ("celesta", "CELESTA", "carol"),
    ("music_box", "MUSIC BOX", "carol"),
    ("church_organ", "PIPE ORGAN", "carol"),
    ("tubular_bells", "CHURCH BELLS", "carol"),
    ("warm_strings", "CAROL STRINGS", "carol"),
)

INSTRUMENT_CATALOG: Tuple[Dict[str, Any], ...] = tuple(
    {
        "id": inst_id,
        "label": label,
        "category": category,
        "gmProgram": GM_PROGRAM_BY_INSTRUMENT[inst_id],
        "midiChannel": 9 if inst_id in DRUM_INSTRUMENTS else 0,
        "isDrum": inst_id in DRUM_INSTRUMENTS,
        "isStabPluck": inst_id in STAB_PLUCK_INSTRUMENTS,
    }
    for inst_id, label, category in _INSTRUMENT_SPEC_ROWS
)

BEAT_CATALOG: Tuple[Dict[str, str], ...] = (
    {"id": "off", "label": "OFF", "defaultTimeSig": "4/4"},
    {"id": "click", "label": "CLICK", "defaultTimeSig": "4/4"},
    {"id": "lofi", "label": "LO-FI", "defaultTimeSig": "4/4"},
    {"id": "house", "label": "HOUSE", "defaultTimeSig": "4/4"},
    {"id": "trap", "label": "TRAP", "defaultTimeSig": "4/4"},
    {"id": "bossa", "label": "BOSSA", "defaultTimeSig": "4/4"},
    {"id": "breakbeat", "label": "BREAKBEAT", "defaultTimeSig": "4/4"},
    {"id": "carol_jingle", "label": "CAROL JINGLE (4/4)", "defaultTimeSig": "4/4"},
    {"id": "carol_waltz", "label": "CAROL WALTZ (3/4)", "defaultTimeSig": "3/4"},
)

QUANTIZE_CATALOG: Tuple[Dict[str, Any], ...] = (
    {"id": "1/1", "label": "1/1 (온음표)", "stepDiv": 16},
    {"id": "3/4", "label": "3/4 (점2분)", "stepDiv": 12},
    {"id": "1/2", "label": "1/2", "stepDiv": 8},
    {"id": "3/8", "label": "3/8 (점4분)", "stepDiv": 6},
    {"id": "1/4", "label": "1/4", "stepDiv": 4},
    {"id": "3/16", "label": "3/16 (점8분)", "stepDiv": 3},
    {"id": "1/8", "label": "1/8", "stepDiv": 2},
    {"id": "1/16", "label": "1/16", "stepDiv": 1},
)

TIME_SIG_CATALOG: Tuple[Dict[str, Any], ...] = (
    {"id": "4/4", "label": "4/4", "stepsPerBar": 16},
    {"id": "3/4", "label": "3/4", "stepsPerBar": 12},
    {"id": "6/8", "label": "6/8", "stepsPerBar": 12},
)

SCALE_CATALOG: Tuple[Dict[str, Any], ...] = (
    {
        "id": "c_major",
        "label": "C장조",
        "rootPc": 0,
        "intervals": (0, 2, 4, 5, 7, 9, 11),
        "pitchClasses": (0, 2, 4, 5, 7, 9, 11),
    },
    {
        "id": "pentatonic",
        "label": "펜타토닉",
        "rootPc": 0,
        "intervals": (0, 2, 4, 7, 9),
        "pitchClasses": (0, 2, 4, 7, 9),
    },
    {
        "id": "minor",
        "label": "C단조",
        "rootPc": 0,
        "intervals": (0, 2, 3, 5, 7, 8, 10),
        "pitchClasses": (0, 2, 3, 5, 7, 8, 10),
    },
    {
        "id": "a_minor",
        "label": "A단조",
        "rootPc": 9,
        "intervals": (0, 2, 3, 5, 7, 8, 10),
        "pitchClasses": (9, 11, 0, 2, 4, 5, 7),
    },
    {
        "id": "dorian",
        "label": "도리안",
        "rootPc": 0,
        "intervals": (0, 2, 3, 5, 7, 9, 10),
        "pitchClasses": (0, 2, 3, 5, 7, 9, 10),
    },
    {
        "id": "chromatic",
        "label": "반음계",
        "rootPc": 0,
        "intervals": (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11),
        "pitchClasses": (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11),
    },
)


def get_catalog_payload() -> Dict[str, Any]:
    """Return the frozen Single Source of Truth catalog JSON payload for GET /api/catalog."""
    return {
        "ok": True,
        "categories": [dict(c) for c in INSTRUMENT_CATEGORIES],
        "instruments": [dict(inst) for inst in INSTRUMENT_CATALOG],
        "instrumentIds": [inst["id"] for inst in INSTRUMENT_CATALOG],
        "drumInstruments": list(DRUM_INSTRUMENTS),
        "beats": [dict(b) for b in BEAT_CATALOG],
        "beatIds": [b["id"] for b in BEAT_CATALOG],
        "quantize": [dict(q) for q in QUANTIZE_CATALOG],
        "quantizeToStepDiv": dict(QUANTIZE_TO_STEP_DIV),
        "timeSigs": [dict(ts) for ts in TIME_SIG_CATALOG],
        "scales": [
            {
                "id": sc["id"],
                "label": sc["label"],
                "rootPc": sc["rootPc"],
                "intervals": list(sc["intervals"]),
                "pitchClasses": list(sc["pitchClasses"]),
            }
            for sc in SCALE_CATALOG
        ],
        "barChoices": list(BAR_CHOICES),
        "bpmRange": [BPM_MIN, BPM_MAX],
        "bpmPresets": list(BPM_PRESETS),
        "customStepsRange": list(CUSTOM_STEPS_RANGE),
        "gateStepsRange": list(GATE_STEPS_RANGE),
    }

TPQN = 480
STEPS_PER_BAR = 16
TICKS_PER_STEP = TPQN // 4  # 120 ticks per 16th-note step


def normalize_time_sig(val: Any) -> str:
    """Normalize time signature to '4/4', '3/4', or '6/8' (default '4/4')."""
    s = str(val or "4/4").strip()
    return s if s in TIME_SIGS else "4/4"


def steps_per_bar_for_time_sig(time_sig: Any) -> int:
    """Return 12 steps/bar for 3/4 waltz and 6/8 compound meter, else 16 steps/bar for 4/4."""
    return 12 if normalize_time_sig(time_sig) in ("3/4", "6/8") else 16

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_SLUG_CLEAN_RE = re.compile(r"[^a-z0-9]+")


def utc_now_iso() -> str:
    """Return current UTC timestamp formatted as YYYY-MM-DDTHH:MM:SSZ."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def validate_safe_id(raw_id: Any) -> str:
    """Validate an identifier strictly to prevent path traversal or invalid filenames."""
    if not isinstance(raw_id, str):
        raise ValueError("Identifier must be a string")
    candidate = raw_id.strip()
    if not candidate:
        raise ValueError("Identifier must not be empty")
    if (
        ".." in candidate
        or "/" in candidate
        or "\\" in candidate
        or ":" in candidate
        or "\x00" in candidate
        or not _SAFE_ID_RE.match(candidate)
    ):
        raise ValueError(f"Unsafe or invalid identifier: {raw_id!r}")
    return candidate


def generate_safe_id(name: str = "", prefix: str = "item") -> str:
    """Generate a URL- and filesystem-safe slug + short random hex suffix."""
    pfx = _SLUG_CLEAN_RE.sub("", prefix.lower())[:12] or "item"
    slug = _SLUG_CLEAN_RE.sub("_", (name or "").lower()).strip("_")[:28]
    short_hex = uuid.uuid4().hex[:8]
    if slug:
        candidate = f"{pfx}_{slug}_{short_hex}"
    else:
        candidate = f"{pfx}_{short_hex}"
    return validate_safe_id(candidate[:64])


def safe_midi_filename(name: str = "") -> str:
    """Build a safe ASCII `.mid` attachment filename."""
    slug = _SLUG_CLEAN_RE.sub("_", (name or "").lower()).strip("_")[:48]
    if not slug:
        slug = "prism_session"
    return f"{slug}.mid"


def _clamp_int(val: Any, lo: int, hi: int, default: int) -> int:
    try:
        n = int(round(float(val)))
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def _clamp_float(val: Any, lo: float, hi: float, default: float) -> float:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    if f != f:  # NaN guard
        return default
    return max(lo, min(hi, f))


def _normalize_bars_choice(val: Any, default: int = 2) -> int:
    try:
        b = int(val)
    except (TypeError, ValueError):
        return default
    if b in BAR_CHOICES:
        return b
    return min(BAR_CHOICES, key=lambda c: abs(c - b))


def normalize_step_event(
    raw: Dict[str, Any],
    total_steps: int,
    default_gate: int = 2,
) -> Optional[Dict[str, Any]]:
    """Validate and normalize a single discrete beat-quantized StepEvent."""
    if not isinstance(raw, dict):
        return None
    step = _clamp_int(raw.get("step", 0), 0, max(0, total_steps - 1), 0)
    raw_midis = raw.get("midis", [])
    if isinstance(raw_midis, (int, float)):
        raw_midis = [raw_midis]
    if not isinstance(raw_midis, list):
        return None

    clean_midis: List[int] = []
    for m in raw_midis:
        try:
            mi = int(round(float(m)))
        except (TypeError, ValueError):
            continue
        if 24 <= mi <= 108 and mi not in clean_midis:
            clean_midis.append(mi)
    if not clean_midis:
        return None
    clean_midis = sorted(clean_midis)[:6]

    vel = round(_clamp_float(raw.get("vel", 0.8), 0.05, 1.0, 0.8), 4)
    gate_steps = _clamp_int(raw.get("gateSteps", default_gate), 1, 16, default_gate)
    layer = _clamp_int(raw.get("layer", 1), 1, 999, 1)
    return {
        "step": step,
        "midis": clean_midis,
        "vel": vel,
        "gateSteps": gate_steps,
        "layer": layer,
    }


def normalize_loop_slot(
    raw: Dict[str, Any],
    *,
    require_id: bool = True,
    now_iso: Optional[str] = None,
) -> Dict[str, Any]:
    """Validate and normalize a LoopSlot dictionary against the frozen schema."""
    if not isinstance(raw, dict):
        raise ValueError("LoopSlot payload must be a JSON object")

    ts = now_iso or utc_now_iso()
    slot_index = _clamp_int(raw.get("slotIndex", 0), 0, 5, 0)
    name = str(raw.get("name") or f"SLOT {slot_index + 1}").strip()[:80] or f"SLOT {slot_index + 1}"

    raw_id = raw.get("id")
    if raw_id is not None and str(raw_id).strip() != "":
        loop_id = validate_safe_id(str(raw_id))
    elif require_id:
        loop_id = generate_safe_id(name, prefix="loop")
    else:
        loop_id = f"slot_{slot_index + 1:02d}"

    role = str(raw.get("role") or "player").strip().lower()
    if role not in ("player", "ai"):
        role = "player"

    ai_role = str(raw.get("aiRole") or "bass").strip().lower()
    if ai_role not in ("bass", "chords", "counter_melody", "arpeggio", "full_arrange", "none", ""):
        ai_role = "bass"

    instrument = str(raw.get("instrument") or "handpan").strip().lower()
    if instrument not in INSTRUMENTS:
        instrument = "handpan"

    bars = _normalize_bars_choice(raw.get("bars", 2), default=2)
    time_sig = normalize_time_sig(raw.get("timeSig", "4/4"))
    spb = steps_per_bar_for_time_sig(time_sig)
    raw_custom = raw.get("customSteps")
    custom_steps: Optional[int] = None
    if raw_custom is not None and raw_custom != "":
        try:
            cs_val = int(round(float(raw_custom)))
            if cs_val > 0:
                custom_steps = max(4, min(128, cs_val))
        except (TypeError, ValueError):
            custom_steps = None
    total_steps = max(bars * spb, custom_steps) if custom_steps is not None else (bars * spb)

    quantize = str(raw.get("quantize") or "").strip()
    if quantize in QUANTIZE_TO_STEP_DIV:
        step_div = QUANTIZE_TO_STEP_DIV[quantize]
    else:
        raw_div = _clamp_int(raw.get("stepDiv", 2), 1, 16, 2)
        quantize = STEP_DIV_TO_QUANTIZE.get(raw_div, "1/8")
        step_div = QUANTIZE_TO_STEP_DIV[quantize]

    volume = round(_clamp_float(raw.get("volume", 0.85), 0.0, 1.0, 0.85), 4)
    muted = bool(raw.get("muted", False))
    solo = bool(raw.get("solo", False))
    bpm = _clamp_int(raw.get("bpm", 96), BPM_MIN, BPM_MAX, 96)

    raw_tags = raw.get("tags", [role])
    tags: List[str] = []
    if isinstance(raw_tags, list):
        for t in raw_tags[:16]:
            ts_item = str(t).strip()[:32]
            if ts_item and ts_item not in tags:
                tags.append(ts_item)
    if not tags:
        tags = [role]

    raw_events = raw.get("events", [])
    events: List[Dict[str, Any]] = []
    if isinstance(raw_events, list):
        for ev in raw_events:
            norm_ev = normalize_step_event(ev, total_steps=total_steps, default_gate=step_div)
            if norm_ev is not None:
                events.append(norm_ev)
    events.sort(key=lambda e: (e["step"], e["layer"]))

    created_at = str(raw.get("createdAt") or ts).strip() or ts
    updated_at = str(raw.get("updatedAt") or ts).strip() or ts

    return {
        "id": loop_id,
        "slotIndex": slot_index,
        "name": name,
        "role": role,
        "aiRole": ai_role,
        "instrument": instrument,
        "bars": bars,
        "customSteps": custom_steps,
        "timeSig": time_sig,
        "quantize": quantize,
        "stepDiv": step_div,
        "volume": volume,
        "muted": muted,
        "solo": solo,
        "bpm": bpm,
        "tags": tags,
        "events": events,
        "createdAt": created_at,
        "updatedAt": updated_at,
    }


def normalize_song_section(
    raw: Dict[str, Any],
    idx: int = 0,
    default_beat: str = "lofi",
) -> Dict[str, Any]:
    """Validate and normalize a SongSection dictionary."""
    if not isinstance(raw, dict):
        raise ValueError("SongSection must be a JSON object")

    raw_id = raw.get("id")
    if raw_id is not None and str(raw_id).strip() != "":
        sec_id = validate_safe_id(str(raw_id))
    else:
        sec_id = f"sec_{idx + 1}"

    name = str(raw.get("name") or f"Section {idx + 1}").strip()[:64] or f"Section {idx + 1}"
    bars = _clamp_int(raw.get("bars", 2), 1, 16, 2)

    beat = str(raw.get("beatPattern") or default_beat).strip().lower()
    if beat not in ALLOWED_BEAT_PATTERNS:
        beat = default_beat if default_beat in ALLOWED_BEAT_PATTERNS else "lofi"

    raw_active = raw.get("activeSlots")
    if isinstance(raw_active, list):
        active_slots = [bool(raw_active[i]) if i < len(raw_active) else False for i in range(6)]
    else:
        active_slots = [True, True, True, True, True, True]

    return {
        "id": sec_id,
        "name": name,
        "bars": bars,
        "beatPattern": beat,
        "activeSlots": active_slots,
    }


def normalize_song_project(
    raw: Dict[str, Any],
    *,
    now_iso: Optional[str] = None,
) -> Dict[str, Any]:
    """Validate and normalize a full SongProject dictionary."""
    if not isinstance(raw, dict):
        raise ValueError("SongProject payload must be a JSON object")

    ts = now_iso or utc_now_iso()
    name = str(raw.get("name") or "PRISM Session 01").strip()[:100] or "PRISM Session 01"

    raw_id = raw.get("id")
    if raw_id is not None and str(raw_id).strip() != "":
        proj_id = validate_safe_id(str(raw_id))
    else:
        proj_id = generate_safe_id(name, prefix="proj")

    bpm = _clamp_int(raw.get("bpm", 96), BPM_MIN, BPM_MAX, 96)
    time_sig = normalize_time_sig(raw.get("timeSig", "4/4"))
    beat_pattern = str(raw.get("beatPattern") or "lofi").strip().lower()
    if beat_pattern not in ALLOWED_BEAT_PATTERNS:
        beat_pattern = "lofi"

    scale = str(raw.get("scale") or "c_major").strip()[:32] or "c_major"
    auto_evolve = bool(raw.get("autoEvolve", False))

    raw_slots = raw.get("slots", [])
    if not isinstance(raw_slots, list):
        raise ValueError("Project 'slots' must be a list")
    slots: List[Dict[str, Any]] = []
    for idx, s in enumerate(raw_slots[:6]):
        if not isinstance(s, dict):
            raise ValueError("Each slot in 'slots' must be an object")
        s_copy = dict(s)
        s_copy.setdefault("slotIndex", idx)
        s_copy.setdefault("bpm", bpm)
        s_copy.setdefault("timeSig", time_sig)
        slots.append(normalize_loop_slot(s_copy, require_id=False, now_iso=ts))

    raw_sections = raw.get("sections", [])
    if not isinstance(raw_sections, list):
        raise ValueError("Project 'sections' must be a list")
    sections: List[Dict[str, Any]] = []
    for idx, sec in enumerate(raw_sections[:64]):
        sections.append(normalize_song_section(sec, idx=idx, default_beat=beat_pattern))

    created_at = str(raw.get("createdAt") or ts).strip() or ts
    updated_at = str(raw.get("updatedAt") or ts).strip() or ts

    return {
        "id": proj_id,
        "name": name,
        "bpm": bpm,
        "timeSig": time_sig,
        "beatPattern": beat_pattern,
        "scale": scale,
        "autoEvolve": auto_evolve,
        "slots": slots,
        "sections": sections,
        "createdAt": created_at,
        "updatedAt": updated_at,
    }


class LoopStore:
    """Thread-safe JSON file CRUD store for per-loop library and full song projects."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = Path(data_dir).resolve()
        self.loops_dir = (self.data_dir / "loops").resolve()
        self.projects_dir = (self.data_dir / "projects").resolve()
        self.loops_dir.mkdir(parents=True, exist_ok=True)
        self.projects_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    def _resolve_json_path(self, base_dir: Path, item_id: str) -> Path:
        safe_id = validate_safe_id(item_id)
        target = (base_dir / f"{safe_id}.json").resolve()
        if target.parent != base_dir:
            raise ValueError(f"Path traversal blocked for id: {item_id!r}")
        return target

    def _write_json_atomic(self, target: Path, data: Dict[str, Any]) -> None:
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = target.with_name(f"{target.name}.{uuid.uuid4().hex[:8]}.tmp")
        payload = json.dumps(data, ensure_ascii=False, indent=2)
        try:
            tmp_path.write_text(payload, encoding="utf-8")
            os.replace(str(tmp_path), str(target))
        finally:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass

    def _read_json_file(self, path: Path) -> Optional[Dict[str, Any]]:
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        return data if isinstance(data, dict) else None

    # ---- Per-Loop CRUD ----
    def list_loops(self) -> List[Dict[str, Any]]:
        with self._lock:
            summaries: List[Dict[str, Any]] = []
            for p in sorted(self.loops_dir.glob("*.json")):
                raw = self._read_json_file(p)
                if raw is None:
                    continue
                try:
                    loop = normalize_loop_slot(raw, require_id=True)
                except ValueError:
                    continue
                summaries.append(
                    {
                        "id": loop["id"],
                        "name": loop["name"],
                        "instrument": loop["instrument"],
                        "bars": loop["bars"],
                        "quantize": loop["quantize"],
                        "stepDiv": loop["stepDiv"],
                        "bpm": loop["bpm"],
                        "tags": loop["tags"],
                        "eventCount": len(loop["events"]),
                        "updatedAt": loop["updatedAt"],
                    }
                )
            summaries.sort(key=lambda item: (item["updatedAt"], item["id"]), reverse=True)
            return summaries

    def get_loop(self, loop_id: str) -> Optional[Dict[str, Any]]:
        target = self._resolve_json_path(self.loops_dir, loop_id)
        with self._lock:
            raw = self._read_json_file(target)
            if raw is None:
                return None
            raw["id"] = validate_safe_id(loop_id)
            return normalize_loop_slot(raw, require_id=True)

    def save_loop(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("Loop payload must be a JSON object")
        now_iso = utc_now_iso()
        norm = normalize_loop_slot(payload, require_id=True, now_iso=now_iso)
        target = self._resolve_json_path(self.loops_dir, norm["id"])
        with self._lock:
            existing = self._read_json_file(target)
            if existing and isinstance(existing.get("createdAt"), str) and existing["createdAt"].strip():
                norm["createdAt"] = existing["createdAt"].strip()
            norm["updatedAt"] = now_iso
            self._write_json_atomic(target, norm)
        return norm

    def delete_loop(self, loop_id: str) -> bool:
        target = self._resolve_json_path(self.loops_dir, loop_id)
        with self._lock:
            if not target.is_file():
                return False
            target.unlink()
            return True

    # ---- Full Song Project CRUD ----
    def list_projects(self) -> List[Dict[str, Any]]:
        with self._lock:
            summaries: List[Dict[str, Any]] = []
            for p in sorted(self.projects_dir.glob("*.json")):
                raw = self._read_json_file(p)
                if raw is None:
                    continue
                try:
                    proj = normalize_song_project(raw)
                except ValueError:
                    continue
                sections = proj["sections"]
                if sections:
                    total_bars = sum(int(sec.get("bars", 0)) for sec in sections)
                else:
                    non_empty = [s for s in proj["slots"] if s.get("events")]
                    pool = non_empty if non_empty else proj["slots"]
                    total_bars = max((int(s.get("bars", 0)) for s in pool), default=0)
                summaries.append(
                    {
                        "id": proj["id"],
                        "name": proj["name"],
                        "bpm": proj["bpm"],
                        "beatPattern": proj["beatPattern"],
                        "sectionCount": len(sections),
                        "totalBars": total_bars,
                        "updatedAt": proj["updatedAt"],
                    }
                )
            summaries.sort(key=lambda item: (item["updatedAt"], item["id"]), reverse=True)
            return summaries

    def get_project(self, project_id: str) -> Optional[Dict[str, Any]]:
        target = self._resolve_json_path(self.projects_dir, project_id)
        with self._lock:
            raw = self._read_json_file(target)
            if raw is None:
                return None
            raw["id"] = validate_safe_id(project_id)
            return normalize_song_project(raw)

    def save_project(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("Project payload must be a JSON object")
        now_iso = utc_now_iso()
        norm = normalize_song_project(payload, now_iso=now_iso)
        target = self._resolve_json_path(self.projects_dir, norm["id"])
        with self._lock:
            existing = self._read_json_file(target)
            if existing and isinstance(existing.get("createdAt"), str) and existing["createdAt"].strip():
                norm["createdAt"] = existing["createdAt"].strip()
            norm["updatedAt"] = now_iso
            self._write_json_atomic(target, norm)
        return norm

    def delete_project(self, project_id: str) -> bool:
        target = self._resolve_json_path(self.projects_dir, project_id)
        with self._lock:
            if not target.is_file():
                return False
            target.unlink()
            return True


# ---- Pure-Python Standard Multi-Track MIDI (SMF Type 1) Builder ----
def encode_vlq(value: int) -> bytes:
    """Encode a non-negative integer as a standard MIDI Variable-Length Quantity."""
    if value < 0:
        raise ValueError(f"VLQ value must be non-negative, got {value}")
    out = [value & 0x7F]
    value >>= 7
    while value > 0:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    out.reverse()
    return bytes(out)


def _pack_mtrk(events_with_abs_tick: List[Tuple[int, int, bytes]]) -> bytes:
    """Pack `(abs_tick, sort_priority, event_bytes)` list into a complete `MTrk` chunk."""
    ordered = sorted(events_with_abs_tick, key=lambda item: (item[0], item[1]))
    body = bytearray()
    last_tick = 0
    for tick, _prio, raw_ev in ordered:
        delta = max(0, tick - last_tick)
        body.extend(encode_vlq(delta))
        body.extend(raw_ev)
        last_tick = tick
    # End of Track meta event (FF 2F 00)
    body.extend(b"\x00\xFF\x2F\x00")
    return b"MTrk" + struct.pack(">I", len(body)) + bytes(body)


def _meta_text_event(meta_type: int, text: str) -> bytes:
    raw = text.encode("utf-8", errors="replace")[:127]
    return bytes([0xFF, meta_type & 0x7F]) + encode_vlq(len(raw)) + raw


def _slot_midi_channel(slot_idx: int, instrument: str = "") -> int:
    """Map drum kits to GM percussion channel 9; melodic slots to 0..15 skipping channel 9."""
    if instrument in DRUM_INSTRUMENTS:
        return 9
    ch = slot_idx % 15
    return ch if ch < 9 else ch + 1


def _build_non_overlapping_note_events(
    intervals: List[Tuple[int, int, int, int]],
    channel: int,
) -> List[Tuple[int, int, bytes]]:
    """Convert `(start_tick, end_tick, midi_pitch, midi_vel)` into balanced NoteOn/NoteOff events."""
    by_pitch: Dict[int, List[Tuple[int, int, int]]] = {}
    for start_t, end_t, pitch, vel in intervals:
        if end_t <= start_t:
            end_t = start_t + (TICKS_PER_STEP // 2)
        by_pitch.setdefault(pitch, []).append((start_t, end_t, vel))

    track_events: List[Tuple[int, int, bytes]] = []
    note_on_status = 0x90 | (channel & 0x0F)
    note_off_status = 0x80 | (channel & 0x0F)

    for pitch, p_list in sorted(by_pitch.items()):
        p_list.sort(key=lambda item: (item[0], item[1]))
        active_start: Optional[int] = None
        active_end: int = 0
        active_vel: int = 100

        for start_t, end_t, vel in p_list:
            if active_start is None:
                active_start, active_end, active_vel = start_t, end_t, vel
                continue
            if start_t < active_end:
                # Close previous overlapping note cleanly at re-trigger point
                if start_t > active_start:
                    track_events.append((active_start, 2, bytes([note_on_status, pitch, active_vel])))
                    track_events.append((start_t, 1, bytes([note_off_status, pitch, 0])))
                active_start, active_end, active_vel = start_t, end_t, vel
            else:
                track_events.append((active_start, 2, bytes([note_on_status, pitch, active_vel])))
                track_events.append((active_end, 1, bytes([note_off_status, pitch, 0])))
                active_start, active_end, active_vel = start_t, end_t, vel

        if active_start is not None:
            track_events.append((active_start, 2, bytes([note_on_status, pitch, active_vel])))
            track_events.append((active_end, 1, bytes([note_off_status, pitch, 0])))

    return track_events


def build_smf_type1_midi(project_dict: Dict[str, Any]) -> bytes:
    """Serialize a SongProject (or `{name, bpm, slots, sections, useArrangement}`) to SMF Type 1 bytes."""
    if not isinstance(project_dict, dict):
        raise ValueError("MIDI export payload must be a JSON object")

    use_arrangement = bool(project_dict.get("useArrangement", True))
    norm_proj = normalize_song_project(project_dict)
    bpm = norm_proj["bpm"]
    time_sig = norm_proj["timeSig"]
    spb = steps_per_bar_for_time_sig(time_sig)
    if time_sig == "6/8":
        ts_numerator, ts_denom_pow = 6, 3  # 6/8 (2^3 = 8)
    elif time_sig == "3/4":
        ts_numerator, ts_denom_pow = 3, 2  # 3/4 (2^2 = 4)
    else:
        ts_numerator, ts_denom_pow = 4, 2  # 4/4 (2^2 = 4)
    slots = norm_proj["slots"]
    sections = norm_proj["sections"] if use_arrangement else []

    any_solo = any(bool(s.get("solo", False)) for s in slots)

    def _slot_audible(slot: Dict[str, Any]) -> bool:
        if slot.get("muted", False):
            return False
        if any_solo and not slot.get("solo", False):
            return False
        return float(slot.get("volume", 0.85)) > 0.0 and bool(slot.get("events"))

    # ---- Track 0: Conductor (Track Name, Set Tempo, Time Signature, Section Markers) ----
    mpqn = max(1, min(0xFFFFFF, int(round(60_000_000.0 / float(bpm)))))
    tempo_bytes = bytes(
        [
            0xFF,
            0x51,
            0x03,
            (mpqn >> 16) & 0xFF,
            (mpqn >> 8) & 0xFF,
            mpqn & 0xFF,
        ]
    )
    time_sig_bytes = bytes([0xFF, 0x58, 0x04, ts_numerator, ts_denom_pow, 0x18, 0x08])

    conductor_events: List[Tuple[int, int, bytes]] = [
        (0, 0, _meta_text_event(0x03, norm_proj["name"])),
        (0, 1, tempo_bytes),
        (0, 2, time_sig_bytes),
    ]

    if sections:
        bar_cursor = 0
        for sec in sections:
            sec_tick = bar_cursor * spb * TICKS_PER_STEP
            conductor_events.append((sec_tick, 3, _meta_text_event(0x06, sec["name"])))
            bar_cursor += int(sec["bars"])

    mtrk_chunks: List[bytes] = [_pack_mtrk(conductor_events)]

    # ---- Tracks 1..N: One track per audible non-empty slot ----
    audible_slots = [s for s in slots if _slot_audible(s)]

    if not sections:
        max_bars = max((int(s["bars"]) for s in audible_slots), default=1)
        total_loop_steps = max_bars * spb
    else:
        total_loop_steps = 0

    for slot in audible_slots:
        slot_idx = int(slot.get("slotIndex", 0))
        ch = _slot_midi_channel(slot_idx, slot["instrument"])
        program = GM_PROGRAM_BY_INSTRUMENT.get(slot["instrument"], 0) & 0x7F
        slot_vol = float(slot.get("volume", 0.85))
        slot_steps = max(1, int(slot["customSteps"])) if slot.get("customSteps") else max(1, int(slot["bars"]) * spb)

        intervals: List[Tuple[int, int, int, int]] = []

        if sections:
            bar_cursor = 0
            for sec in sections:
                sec_bars = int(sec["bars"])
                sec_steps = sec_bars * spb
                active_mask = sec.get("activeSlots", [])
                is_active = active_mask[slot_idx] if slot_idx < len(active_mask) else True
                if is_active:
                    sec_base_step = bar_cursor * spb
                    cycle_offset = 0
                    while cycle_offset < sec_steps:
                        for ev in slot["events"]:
                            rel_step = cycle_offset + int(ev["step"])
                            if rel_step >= sec_steps:
                                continue
                            dur_steps = max(1, min(int(ev["gateSteps"]), sec_steps - rel_step))
                            start_tick = (sec_base_step + rel_step) * TICKS_PER_STEP
                            end_tick = start_tick + dur_steps * TICKS_PER_STEP
                            midi_vel = max(1, min(127, int(round(float(ev["vel"]) * slot_vol * 127.0))))
                            for pitch in ev["midis"]:
                                intervals.append((start_tick, end_tick, int(pitch), midi_vel))
                        cycle_offset += slot_steps
                bar_cursor += sec_bars
        else:
            cycle_offset = 0
            while cycle_offset < total_loop_steps:
                for ev in slot["events"]:
                    rel_step = cycle_offset + int(ev["step"])
                    if rel_step >= total_loop_steps:
                        continue
                    dur_steps = max(1, min(int(ev["gateSteps"]), total_loop_steps - rel_step))
                    start_tick = rel_step * TICKS_PER_STEP
                    end_tick = start_tick + dur_steps * TICKS_PER_STEP
                    midi_vel = max(1, min(127, int(round(float(ev["vel"]) * slot_vol * 127.0))))
                    for pitch in ev["midis"]:
                        intervals.append((start_tick, end_tick, int(pitch), midi_vel))
                cycle_offset += slot_steps

        if not intervals:
            continue

        track_events: List[Tuple[int, int, bytes]] = [
            (0, 0, _meta_text_event(0x03, f"{slot['name']} ({slot['instrument']})")),
            (0, 0, bytes([0xC0 | (ch & 0x0F), program])),  # GM Program Change
        ]
        track_events.extend(_build_non_overlapping_note_events(intervals, channel=ch))
        mtrk_chunks.append(_pack_mtrk(track_events))

    header = b"MThd" + struct.pack(">IHHH", 6, 1, len(mtrk_chunks), TPQN)
    return header + b"".join(mtrk_chunks)
