"""Real-time (< 5 ms) local deterministic music-theory analyzer and AI companion loop composer."""

from __future__ import annotations

import json
import os
import random
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple
import urllib.error
import urllib.request

from loop_store import (
    ALLOWED_BEAT_PATTERNS,
    BAR_CHOICES,
    BPM_MAX,
    BPM_MIN,
    DRUM_INSTRUMENTS,
    INSTRUMENTS,
    PC_NAMES,
    QUANTIZE_TO_STEP_DIV,
    SCALE_CATALOG,
    STEPS_PER_BAR,
    normalize_loop_slot,
    normalize_song_section,
    normalize_time_sig,
    steps_per_bar_for_time_sig,
    utc_now_iso,
)

VALID_AI_ROLES: Tuple[str, ...] = (
    "bass",
    "chords",
    "counter_melody",
    "arpeggio",
    "full_arrange",
)

_SCALE_BY_ID: Dict[str, Tuple[int, ...]] = {
    sc["id"]: tuple(sc["intervals"]) for sc in SCALE_CATALOG
}
SCALE_INTERVALS: Dict[str, Tuple[int, ...]] = {
    "major": _SCALE_BY_ID["c_major"],
    "minor": _SCALE_BY_ID["minor"],
    "pentatonic": _SCALE_BY_ID["pentatonic"],
    "dorian": _SCALE_BY_ID["dorian"],
}

# Weighted pitch-class templates relative to root (0..11)
_SCALE_PROFILES: Dict[str, Dict[int, float]] = {
    "major": {0: 2.35, 2: 0.95, 4: 1.50, 5: 1.08, 7: 1.60, 9: 0.88, 11: 0.92},
    "minor": {0: 2.35, 2: 0.90, 3: 1.55, 5: 1.05, 7: 1.58, 8: 0.96, 10: 0.96, 11: 0.68},
    "pentatonic": {0: 2.30, 2: 1.12, 4: 1.48, 7: 1.58, 9: 1.12},
    "dorian": {0: 2.28, 2: 0.92, 3: 1.48, 5: 1.00, 7: 1.52, 9: 1.32, 10: 1.02},
}

CHORD_QUALITIES: Dict[str, Tuple[int, ...]] = {
    "maj": (0, 4, 7),
    "min": (0, 3, 7),
    "maj7": (0, 4, 7, 11),
    "min7": (0, 3, 7, 10),
    "dom7": (0, 4, 7, 10),
    "dim": (0, 3, 6),
}

CHORD_SYMBOL_SUFFIX: Dict[str, str] = {
    "maj": "",
    "min": "m",
    "maj7": "maj7",
    "min7": "m7",
    "dom7": "7",
    "dim": "dim",
}

# Beat-pattern kick positions within a 16-step bar
KICK_STEPS_BY_BEAT: Dict[str, Tuple[int, ...]] = {
    "lofi": (0, 7, 10),
    "house": (0, 4, 8, 12),
    "trap": (0, 3, 8, 11, 14),
    "bossa": (0, 3, 6, 8, 11, 14),
    "breakbeat": (0, 6, 10, 14),
    "click": (0, 4, 8, 12),
    "off": (0, 8),
    "groove": (0, 6, 8, 14),
    "carol_jingle": (0, 8),
    "carol_waltz": (0, 8),
}

COMP_STEPS_BY_BEAT: Dict[str, Tuple[int, ...]] = {
    "lofi": (0, 6, 12),
    "house": (0, 4, 8, 12),
    "trap": (0, 8, 14),
    "bossa": (0, 3, 6, 10, 12),
    "breakbeat": (0, 6, 10),
    "click": (0, 8),
    "off": (0, 8),
    "groove": (0, 6, 12),
    "carol_jingle": (0, 4, 8, 12),
    "carol_waltz": (0, 4, 8),
}

DEFAULT_INSTRUMENT_BY_ROLE: Dict[str, str] = {
    "bass": "marimba",
    "chords": "pad",
    "counter_melody": "harp",
    "arpeggio": "laserharp",
}

ExternalAdapterFn = Callable[[Dict[str, Any], Dict[str, Any]], Optional[Dict[str, Any]]]
_EXTERNAL_ADAPTER: Optional[ExternalAdapterFn] = None


def register_external_llm_adapter(adapter: Optional[ExternalAdapterFn]) -> None:
    """Register or clear an optional custom external LLM composer hook (for testing/extensions)."""
    global _EXTERNAL_ADAPTER
    _EXTERNAL_ADAPTER = adapter


def _clamp_midi_in_range(midi: int, lo: int, hi: int) -> int:
    """Shift a MIDI pitch by octaves so it lands cleanly inside [lo, hi]."""
    m = int(midi)
    while m < lo:
        m += 12
    while m > hi:
        m -= 12
    return max(lo, min(hi, m))


def _extract_reference_slots(
    raw_slots: Any,
    excluded_indices: Sequence[int],
) -> List[Dict[str, Any]]:
    if not isinstance(raw_slots, list):
        return []
    candidates: List[Dict[str, Any]] = []
    all_audible: List[Dict[str, Any]] = []
    for raw in raw_slots:
        if not isinstance(raw, dict) or bool(raw.get("muted", False)):
            continue
        evs = raw.get("events")
        if not isinstance(evs, list) or not evs:
            continue
        all_audible.append(raw)
        s_idx = raw.get("slotIndex", -1)
        try:
            s_idx_int = int(s_idx)
        except (TypeError, ValueError):
            s_idx_int = -1
        if s_idx_int not in excluded_indices:
            candidates.append(raw)
    return candidates if candidates else all_audible


def _default_progression(
    key_root: int,
    scale_type: str,
    beat_pattern: str,
    bars: int,
) -> List[Dict[str, Any]]:
    """Return a style-aware diatonic chord progression when input bars have no notes."""
    if scale_type == "minor":
        if beat_pattern in ("trap", "breakbeat"):
            template: Sequence[Tuple[int, str]] = ((0, "min7"), (8, "maj7"), (10, "maj"), (7, "dom7"))
        else:
            template = ((0, "min7"), (5, "min7"), (8, "maj7"), (7, "dom7"))
    elif scale_type == "dorian":
        template = ((0, "min7"), (5, "dom7"), (2, "min7"), (10, "maj7"))
    else:
        if beat_pattern in ("lofi", "bossa"):
            template = ((0, "maj7"), (9, "min7"), (2, "min7"), (7, "dom7"))
        elif beat_pattern in ("house", "breakbeat"):
            template = ((0, "maj"), (7, "maj"), (9, "min7"), (5, "maj7"))
        else:
            template = ((0, "maj"), (5, "maj"), (9, "min"), (7, "dom7"))

    out: List[Dict[str, Any]] = []
    for b in range(bars):
        semi, qual = template[b % len(template)]
        root_pc = (key_root + semi) % 12
        pcs = [(root_pc + iv) % 12 for iv in CHORD_QUALITIES[qual]]
        out.append(
            {
                "bar": b,
                "rootPc": root_pc,
                "quality": qual,
                "symbol": f"{PC_NAMES[root_pc]}{CHORD_SYMBOL_SUFFIX[qual]}",
                "chordPcs": pcs,
            }
        )
    return out


def _infer_bar_chord(
    bar_idx: int,
    bar_hist: List[float],
    bar_bass_hist: List[float],
    key_root: int,
    scale_type: str,
    fallback_chord: Dict[str, Any],
) -> Dict[str, Any]:
    total_w = sum(bar_hist)
    if total_w <= 1e-6:
        res = dict(fallback_chord)
        res["bar"] = bar_idx
        return res

    scale_pcs = {(key_root + iv) % 12 for iv in SCALE_INTERVALS[scale_type]}
    bass_total = sum(bar_bass_hist) or 1.0

    best_score = -1e9
    best_root = fallback_chord["rootPc"]
    best_qual = fallback_chord["quality"]

    # Prefer rich 7ths only when >= 3 distinct pitch classes appear in the bar
    active_pcs_cnt = sum(1 for w in bar_hist if w > 1e-6)
    qual_candidates: Sequence[str] = (
        ("maj", "min", "maj7", "min7", "dom7", "dim")
        if active_pcs_cnt >= 4
        else ("maj", "min", "dom7", "dim")
    )

    for root_pc in range(12):
        for qual in qual_candidates:
            ivs = CHORD_QUALITIES[qual]
            chord_pcs = [(root_pc + iv) % 12 for iv in ivs]
            score = 0.0
            for idx_iv, pc in enumerate(chord_pcs):
                tone_mult = 1.35 if idx_iv == 0 else (1.18 if idx_iv == 1 else 1.0)
                score += (bar_hist[pc] / total_w) * tone_mult
            # Penalize notes in bar that clash outside the chord
            in_chord_w = sum(bar_hist[pc] for pc in chord_pcs)
            out_chord_w = max(0.0, total_w - in_chord_w)
            score -= 0.35 * (out_chord_w / total_w)
            # Bass root bonus
            score += 0.32 * (bar_bass_hist[root_pc] / bass_total)
            # Diatonic membership prior
            diatonic_hits = sum(1 for pc in chord_pcs if pc in scale_pcs)
            score += 0.10 * (diatonic_hits / len(chord_pcs))
            if root_pc == key_root and (
                (scale_type in ("major", "pentatonic") and qual.startswith("maj"))
                or (scale_type in ("minor", "dorian") and qual.startswith("min"))
            ):
                score += 0.08
            # Slight parsimony preference for triads unless 7th actually appears
            if len(ivs) == 4 and bar_hist[chord_pcs[3]] <= 1e-6:
                score -= 0.12

            if score > best_score:
                best_score = score
                best_root = root_pc
                best_qual = qual

    chord_pcs = [(best_root + iv) % 12 for iv in CHORD_QUALITIES[best_qual]]
    return {
        "bar": bar_idx,
        "rootPc": best_root,
        "quality": best_qual,
        "symbol": f"{PC_NAMES[best_root]}{CHORD_SYMBOL_SUFFIX[best_qual]}",
        "chordPcs": chord_pcs,
    }


def analyze_musical_context(
    slots: Sequence[Dict[str, Any]],
    bars: int = 2,
    beat_pattern: str = "lofi",
    steps_per_bar: int = STEPS_PER_BAR,
) -> Tuple[Dict[str, Any], List[bool]]:
    """Compute pitch-class key/scale, per-bar chords, density, and occupied step mask."""
    spb = 12 if steps_per_bar == 12 else 16
    total_steps = max(1, bars) * spb
    occupied = [False] * total_steps

    pc_hist = [0.0] * 12
    downbeat_hist = [0.0] * 12
    bass_hist = [0.0] * 12
    bar_hists: List[List[float]] = [[0.0] * 12 for _ in range(bars)]
    bar_bass_hists: List[List[float]] = [[0.0] * 12 for _ in range(bars)]

    first_event_step: Optional[int] = None
    first_bass_pc: Optional[int] = None

    for slot in slots:
        slot_inst = str(slot.get("instrument") or "").strip().lower()
        is_drum_slot = slot_inst in DRUM_INSTRUMENTS
        slot_bars = max(1, int(slot.get("bars", 2) or 2))
        slot_steps = slot_bars * spb
        raw_events = slot.get("events", [])
        if not isinstance(raw_events, list):
            continue

        for ev in raw_events:
            if not isinstance(ev, dict):
                continue
            raw_midis = ev.get("midis", [])
            if not isinstance(raw_midis, list) or not raw_midis:
                continue
            midis: List[int] = []
            for m in raw_midis:
                try:
                    mi = int(round(float(m)))
                except (TypeError, ValueError):
                    continue
                if 0 <= mi <= 127:
                    midis.append(mi)
            if not midis:
                continue
            midis.sort()

            try:
                ev_step = int(ev.get("step", 0)) % slot_steps
            except (TypeError, ValueError):
                ev_step = 0
            try:
                vel = max(0.05, min(1.0, float(ev.get("vel", 0.8))))
            except (TypeError, ValueError):
                vel = 0.8
            try:
                gate = max(1, min(16, int(ev.get("gateSteps", 2))))
            except (TypeError, ValueError):
                gate = 2

            # Project wrapped slot cycles across the target `bars` window
            cycle_base = 0
            while cycle_base < total_steps:
                g_step = cycle_base + ev_step
                if g_step >= total_steps:
                    break
                bar_idx = g_step // spb
                for g_off in range(gate):
                    if g_step + g_off < total_steps:
                        occupied[g_step + g_off] = True

                if not is_drum_slot:
                    metric_mult = 1.38 if (g_step % spb == 0) else (1.15 if (g_step % 4 == 0) else 1.0)
                    base_w = vel * (0.65 + 0.35 * min(gate, 8)) * metric_mult

                    lowest_pc = midis[0] % 12
                    bass_hist[lowest_pc] += base_w
                    bar_bass_hists[bar_idx][lowest_pc] += base_w

                    if first_event_step is None or g_step < first_event_step:
                        first_event_step = g_step
                        first_bass_pc = lowest_pc

                    for idx_m, m_val in enumerate(midis):
                        pc = m_val % 12
                        note_w = base_w * (1.15 if idx_m == 0 else 1.0)
                        pc_hist[pc] += note_w
                        bar_hists[bar_idx][pc] += note_w
                        if g_step % spb == 0:
                            downbeat_hist[pc] += note_w

                cycle_base += slot_steps

    occupied_cnt = sum(1 for flag in occupied if flag)
    density = round(occupied_cnt / float(total_steps), 4)
    open_ratio = round(1.0 - density, 4)

    total_pc_weight = sum(pc_hist)
    if total_pc_weight <= 1e-6:
        key_root = 0
        scale_type = "major"
        confidence = 0.5
        chords_by_bar = _default_progression(key_root, scale_type, beat_pattern, bars)
    else:
        norm_pc = [w / total_pc_weight for w in pc_hist]
        down_tot = sum(downbeat_hist) or 1.0
        bass_tot = sum(bass_hist) or 1.0
        distinct_pcs = sum(1 for w in norm_pc if w >= 0.03)

        candidates: List[Tuple[float, int, str]] = []
        for root_pc in range(12):
            anchor_bonus = (
                0.58 * (downbeat_hist[root_pc] / down_tot)
                + 0.44 * (bass_hist[root_pc] / bass_tot)
                + (0.22 if first_bass_pc == root_pc else 0.0)
            )
            for sc_name, profile in _SCALE_PROFILES.items():
                score = anchor_bonus
                for offset in range(12):
                    pc = (root_pc + offset) % 12
                    if offset in profile:
                        score += norm_pc[pc] * profile[offset]
                    else:
                        penalty = 1.15 if sc_name == "pentatonic" else 0.95
                        score -= norm_pc[pc] * penalty

                # Disambiguate pentatonic vs full 7-note major, and dorian vs natural minor
                if sc_name == "pentatonic":
                    fourth_seventh = norm_pc[(root_pc + 5) % 12] + norm_pc[(root_pc + 11) % 12]
                    if distinct_pcs <= 5 and fourth_seventh < 0.04:
                        score += 0.16
                    else:
                        score -= 0.18
                elif sc_name == "dorian":
                    nat6 = norm_pc[(root_pc + 9) % 12]
                    flat6 = norm_pc[(root_pc + 8) % 12]
                    if nat6 > 0.05 and nat6 > flat6:
                        score += 0.14
                    else:
                        score -= 0.12

                candidates.append((score, root_pc, sc_name))

        candidates.sort(key=lambda item: item[0], reverse=True)
        best_score, key_root, scale_type = candidates[0]
        runner_up = candidates[1][0] if len(candidates) > 1 else 0.0
        margin = max(0.0, best_score - runner_up)
        confidence = round(max(0.35, min(0.99, 0.55 + margin * 0.45)), 3)

        fallback_prog = _default_progression(key_root, scale_type, beat_pattern, bars)
        chords_by_bar = [
            _infer_bar_chord(
                b,
                bar_hists[b],
                bar_bass_hists[b],
                key_root,
                scale_type,
                fallback_prog[b],
            )
            for b in range(bars)
        ]

    key_name = PC_NAMES[key_root]
    label = f"{key_name} {scale_type.capitalize()}"
    analysis = {
        "keyRootPc": key_root,
        "keyName": key_name,
        "scaleType": scale_type,
        "label": label,
        "confidence": confidence,
        "density": density,
        "openStepRatio": open_ratio,
        "chordsByBar": chords_by_bar,
    }
    return analysis, occupied


def _snap_steps_to_grid(raw_steps: Sequence[int], step_div: int, steps_per_bar: int = STEPS_PER_BAR) -> List[int]:
    spb = 12 if steps_per_bar == 12 else 16
    eff_div = max(1, min(int(step_div), spb))
    snapped: List[int] = []
    for s in raw_steps:
        if int(s) >= spb:
            continue
        q = ((int(s) + (eff_div // 2)) // eff_div) * eff_div
        q = max(0, min(spb - eff_div, q))
        if q not in snapped:
            snapped.append(q)
    if 0 not in snapped:
        snapped.insert(0, 0)
    snapped.sort()
    return snapped


def _generate_bass_events(
    analysis: Dict[str, Any],
    bars: int,
    step_div: int,
    beat_pattern: str,
    rng: random.Random,
    steps_per_bar: int = STEPS_PER_BAR,
) -> List[Dict[str, Any]]:
    """Generate kick-locked root/fifth/octave + passing-tone bassline (MIDI 36..55)."""
    spb = 12 if steps_per_bar == 12 else 16
    eff_div = max(1, min(int(step_div), spb))
    chords = analysis["chordsByBar"]
    scale_pcs = [(analysis["keyRootPc"] + iv) % 12 for iv in SCALE_INTERVALS[analysis["scaleType"]]]
    base_kicks = KICK_STEPS_BY_BEAT.get(beat_pattern, KICK_STEPS_BY_BEAT["lofi"])
    bar_steps = _snap_steps_to_grid(base_kicks, eff_div, steps_per_bar=spb)

    # Add an end-of-bar passing note pickup if grid allows
    pickup_step = spb - eff_div
    if pickup_step >= spb - 4 and pickup_step not in bar_steps:
        bar_steps.append(pickup_step)
        bar_steps.sort()

    events: List[Dict[str, Any]] = []
    for b in range(bars):
        chord = chords[b % len(chords)]
        next_chord = chords[(b + 1) % len(chords)]
        root_midi = _clamp_midi_in_range(36 + chord["rootPc"], 36, 47)
        fifth_midi = _clamp_midi_in_range(root_midi + 7, 36, 55)
        oct_midi = _clamp_midi_in_range(root_midi + 12, 36, 55)
        next_root_midi = _clamp_midi_in_range(36 + next_chord["rootPc"], 36, 47)

        for idx_s, local_s in enumerate(bar_steps):
            g_step = b * spb + local_s
            next_local = bar_steps[idx_s + 1] if idx_s + 1 < len(bar_steps) else spb
            gate = max(1, min(step_div * 2, next_local - local_s))

            if local_s == 0:
                pitch = root_midi
                vel = 0.92
            elif idx_s == len(bar_steps) - 1 and local_s >= spb - 4:
                # Diatonic passing tone approaching next bar's root
                candidates = [
                    p
                    for p in range(36, 56)
                    if (p % 12) in scale_pcs and 1 <= abs(p - next_root_midi) <= 3
                ]
                pitch = rng.choice(candidates) if candidates else fifth_midi
                vel = 0.72
            elif idx_s % 2 == 1:
                pitch = fifth_midi if rng.random() < 0.7 else oct_midi
                vel = 0.80
            else:
                pitch = root_midi if rng.random() < 0.65 else oct_midi
                vel = 0.85

            events.append(
                {
                    "step": g_step,
                    "midis": [max(36, min(55, int(pitch)))],
                    "vel": round(vel, 3),
                    "gateSteps": gate,
                    "layer": 1,
                }
            )
    return events


def _voice_lead_chord(
    chord: Dict[str, Any],
    prev_voicing: Optional[List[int]],
) -> List[int]:
    """Build a 3-to-4 note 7th/9th chord voicing in MIDI 48..72 minimizing voice motion."""
    root_pc = chord["rootPc"]
    qual = chord["quality"]
    if qual in ("maj", "maj7"):
        rel_tones = (0, 4, 7, 11, 14)
    elif qual in ("min", "min7"):
        rel_tones = (0, 3, 7, 10, 14)
    elif qual == "dom7":
        rel_tones = (0, 4, 7, 10, 14)
    else:
        rel_tones = (0, 3, 6, 10)

    # Generate candidate 4-note voicings inside [48, 72]
    chosen_pcs = [(root_pc + iv) % 12 for iv in rel_tones[:4]]
    candidates: List[List[int]] = []
    for base_oct in (48, 60):
        for inv in range(len(chosen_pcs)):
            voicing: List[int] = []
            rot = chosen_pcs[inv:] + chosen_pcs[:inv]
            cur = base_oct + rot[0]
            cur = _clamp_midi_in_range(cur, 48, 64)
            voicing.append(cur)
            for pc in rot[1:]:
                nxt = cur + ((pc - (cur % 12)) % 12)
                if nxt == cur:
                    nxt += 12
                if nxt > 72:
                    nxt -= 12
                nxt = max(48, min(72, nxt))
                if nxt not in voicing:
                    voicing.append(nxt)
                cur = max(voicing)
            voicing.sort()
            if len(voicing) >= 3 and all(48 <= m <= 72 for m in voicing):
                candidates.append(voicing)

    if not candidates:
        fallback = sorted({_clamp_midi_in_range(60 + pc, 48, 72) for pc in chosen_pcs})
        return fallback[:4]

    if not prev_voicing:
        # Pick voicing centered near MIDI 60
        return min(candidates, key=lambda v: abs((sum(v) / len(v)) - 60.0))

    def _dist(v: List[int]) -> float:
        k = min(len(v), len(prev_voicing))
        motion = sum(abs(v[i] - prev_voicing[i]) for i in range(k))
        center_pen = 0.25 * abs((sum(v) / len(v)) - 60.0)
        return motion + center_pen

    return min(candidates, key=_dist)


def _generate_chords_events(
    analysis: Dict[str, Any],
    bars: int,
    step_div: int,
    beat_pattern: str,
    rng: random.Random,
    steps_per_bar: int = STEPS_PER_BAR,
) -> List[Dict[str, Any]]:
    """Generate voice-led 7th/9th chord comping (MIDI 48..72)."""
    spb = 12 if steps_per_bar == 12 else 16
    chords = analysis["chordsByBar"]
    comp_template = COMP_STEPS_BY_BEAT.get(beat_pattern, COMP_STEPS_BY_BEAT["lofi"])
    bar_steps = _snap_steps_to_grid(comp_template, step_div, steps_per_bar=spb)

    events: List[Dict[str, Any]] = []
    prev_voicing: Optional[List[int]] = None

    for b in range(bars):
        chord = chords[b % len(chords)]
        voicing = _voice_lead_chord(chord, prev_voicing)
        prev_voicing = voicing

        # Optional 9th color swap on top voice for warm lofi/bossa comping
        ninth_pc = (chord["rootPc"] + 2) % 12
        ninth_midi = _clamp_midi_in_range(60 + ninth_pc, 60, 72)

        for idx_s, local_s in enumerate(bar_steps):
            g_step = b * spb + local_s
            next_local = bar_steps[idx_s + 1] if idx_s + 1 < len(bar_steps) else spb
            gate = max(step_div, min(8, next_local - local_s))
            notes = list(voicing)
            if idx_s > 0 and beat_pattern in ("lofi", "bossa") and ninth_midi not in notes and rng.random() < 0.55:
                notes[-1] = ninth_midi
                notes = sorted(set(notes))
            vel = 0.78 if local_s == 0 else 0.66
            events.append(
                {
                    "step": g_step,
                    "midis": [max(48, min(72, m)) for m in notes[:4]],
                    "vel": round(vel, 3),
                    "gateSteps": gate,
                    "layer": 1,
                }
            )
    return events


def _generate_counter_melody_events(
    analysis: Dict[str, Any],
    occupied: Sequence[bool],
    bars: int,
    step_div: int,
    rng: random.Random,
    steps_per_bar: int = STEPS_PER_BAR,
) -> List[Dict[str, Any]]:
    """Generate call-and-response counter-melody prioritizing open steps (MIDI 60..84)."""
    spb = 12 if steps_per_bar == 12 else 16
    eff_div = max(1, min(int(step_div), spb))
    total_steps = bars * spb
    scale_ivs = SCALE_INTERVALS[analysis["scaleType"]]
    key_root = analysis["keyRootPc"]
    scale_pitches = [
        m for m in range(60, 85) if ((m - key_root) % 12) in scale_ivs
    ]
    if not scale_pitches:
        scale_pitches = [60, 62, 64, 67, 69, 72, 74, 76]

    grid_steps = list(range(0, total_steps, eff_div))
    open_grid = [s for s in grid_steps if not occupied[s]]

    if len(open_grid) >= max(3, bars * 2):
        # Strictly place response phrases in open pockets where player loops rest
        chosen_steps: List[int] = []
        for idx_s, s in enumerate(open_grid):
            # Phrase breathing: ~75% of open grid steps selected deterministically
            if idx_s % 4 != 3 or rng.random() < 0.35:
                chosen_steps.append(s)
        if not chosen_steps:
            chosen_steps = open_grid[:]
    else:
        # Nearly 100% occupied input: pick every open step plus sparse off-beat accents
        chosen_steps = list(open_grid)
        for s in grid_steps:
            if s not in chosen_steps and (s % (step_div * 2) == step_div):
                chosen_steps.append(s)
        chosen_steps.sort()
        chosen_steps = chosen_steps[: max(4, bars * 4)]

    chords = analysis["chordsByBar"]
    cur_idx = len(scale_pitches) // 2
    direction = 1
    events: List[Dict[str, Any]] = []

    for idx_ev, step in enumerate(chosen_steps):
        bar_idx = step // spb
        chord = chords[bar_idx % len(chords)]
        chord_pcs = set(chord["chordPcs"])

        # Arch melodic contour with smooth stepwise motion
        delta = rng.choice((1, 1, 2, -1)) * direction
        cur_idx = max(0, min(len(scale_pitches) - 1, cur_idx + delta))
        if cur_idx >= len(scale_pitches) - 2:
            direction = -1
        elif cur_idx <= 1:
            direction = 1

        pitch = scale_pitches[cur_idx]
        # Resolve phrase endings and downbeats onto chord tones
        is_phrase_end = (
            idx_ev == len(chosen_steps) - 1
            or (idx_ev + 1 < len(chosen_steps) and chosen_steps[idx_ev + 1] - step > step_div * 2)
        )
        if is_phrase_end or (step % 8 == 0):
            chord_tones = [p for p in scale_pitches if (p % 12) in chord_pcs]
            if chord_tones:
                pitch = min(chord_tones, key=lambda p: abs(p - pitch))
                cur_idx = scale_pitches.index(pitch)

        next_step = chosen_steps[idx_ev + 1] if idx_ev + 1 < len(chosen_steps) else total_steps
        max_open_gate = step_div
        if not occupied[step]:
            g_probe = 1
            while g_probe < step_div * 2 and (step + g_probe) < min(total_steps, next_step):
                if occupied[step + g_probe]:
                    break
                g_probe += 1
            max_open_gate = max(1, g_probe)

        vel = 0.78 if is_phrase_end else (0.74 if (step % 4 == 0) else 0.66)
        events.append(
            {
                "step": step,
                "midis": [max(60, min(84, pitch))],
                "vel": round(vel, 3),
                "gateSteps": min(4, max_open_gate),
                "layer": 1,
            }
        )
    return events


def _generate_arpeggio_events(
    analysis: Dict[str, Any],
    bars: int,
    arp_div: int,
    seed: int,
    steps_per_bar: int = STEPS_PER_BAR,
) -> List[Dict[str, Any]]:
    """Generate quantized 1/8 or 1/16 harmonic arpeggio (MIDI 55..84)."""
    spb = 12 if steps_per_bar == 12 else 16
    chords = analysis["chordsByBar"]
    pattern_mode = abs(int(seed)) % 3  # 0: up, 1: up-down, 2: broken harp
    events: List[Dict[str, Any]] = []

    for b in range(bars):
        chord = chords[b % len(chords)]
        root_pc = chord["rootPc"]
        pcs = list(chord["chordPcs"])
        # Add 9th color tone for rich 5-note ladder
        ninth_pc = (root_pc + 2) % 12
        if ninth_pc not in pcs:
            pcs.append(ninth_pc)

        ladder: List[int] = []
        base = _clamp_midi_in_range(55 + root_pc, 55, 66)
        cur = base
        ladder.append(cur)
        for pc in pcs[1:] + [root_pc, pcs[1 % len(pcs)]]:
            nxt = cur + ((pc - (cur % 12)) % 12)
            if nxt <= cur:
                nxt += 12
            if 55 <= nxt <= 84:
                ladder.append(nxt)
                cur = nxt
            else:
                break
        if len(ladder) < 3:
            ladder = [base, min(84, base + 4), min(84, base + 7), min(84, base + 12)]

        if pattern_mode == 1 and len(ladder) > 2:
            cycle = ladder + list(reversed(ladder[1:-1]))
        elif pattern_mode == 2 and len(ladder) >= 4:
            cycle = [ladder[0], ladder[2], ladder[1], ladder[3]] + ladder[2:]
        else:
            cycle = ladder

        idx_c = 0
        for local_s in range(0, spb, arp_div):
            g_step = b * spb + local_s
            pitch = cycle[idx_c % len(cycle)]
            idx_c += 1
            vel = 0.80 if (local_s % 4 == 0) else 0.65
            events.append(
                {
                    "step": g_step,
                    "midis": [max(55, min(84, pitch))],
                    "vel": round(vel, 3),
                    "gateSteps": arp_div,
                    "layer": 1,
                }
            )
    return events


def _build_full_arrangement_sections(
    raw_slots: Any,
    bars: int,
    beat_pattern: str,
) -> List[Dict[str, Any]]:
    """Construct a 5-section song timeline (Intro, Verse, Chorus, Bridge, Outro)."""
    player_has_notes = [False, False, False, False]
    if isinstance(raw_slots, list):
        for idx, s in enumerate(raw_slots[:4]):
            if isinstance(s, dict):
                s_idx = int(s.get("slotIndex", idx))
                if 0 <= s_idx < 4 and not s.get("muted", False) and bool(s.get("events")):
                    player_has_notes[s_idx] = True

    if not any(player_has_notes):
        player_has_notes[0] = True

    primary_idx = next(i for i, flag in enumerate(player_has_notes) if flag)
    p0, p1, p2, p3 = player_has_notes
    intro_beat = "lofi" if beat_pattern == "off" else beat_pattern
    sec_bars = max(2, min(4, bars))

    raw_defs = [
        {
            "id": "sec_1",
            "name": "Intro",
            "bars": 2,
            "beatPattern": intro_beat,
            "activeSlots": [i == primary_idx for i in range(4)] + [False, True],
        },
        {
            "id": "sec_2",
            "name": "Verse",
            "bars": sec_bars,
            "beatPattern": beat_pattern,
            "activeSlots": [p0, p1, False, False, True, False],
        },
        {
            "id": "sec_3",
            "name": "Chorus",
            "bars": max(2, bars),
            "beatPattern": beat_pattern,
            "activeSlots": [p0, p1, p2, p3, True, True],
        },
        {
            "id": "sec_4",
            "name": "Bridge",
            "bars": 2,
            "beatPattern": intro_beat,
            "activeSlots": [
                p0 if not (p2 or p3) else False,
                p1,
                p2,
                p3,
                False,
                True,
            ],
        },
        {
            "id": "sec_5",
            "name": "Outro",
            "bars": 2,
            "beatPattern": intro_beat,
            "activeSlots": [i == primary_idx for i in range(4)] + [True, False],
        },
    ]
    return [normalize_song_section(sec, idx=i, default_beat=beat_pattern) for i, sec in enumerate(raw_defs)]


def _try_external_llm_compose(
    req: Dict[str, Any],
    analysis: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    """Optional external LLM adapter hook; runs ONLY when useExternalLlm=True and PRISM_AI_API_KEY is set."""
    if not bool(req.get("useExternalLlm", False)):
        return None
    api_key = os.environ.get("PRISM_AI_API_KEY", "").strip()
    if not api_key:
        return None

    if _EXTERNAL_ADAPTER is not None:
        try:
            return _EXTERNAL_ADAPTER(req, analysis)
        except Exception:
            return None

    api_url = os.environ.get("PRISM_AI_API_URL", "").strip()
    if not api_url:
        return None

    payload_bytes = json.dumps(
        {
            "role": req.get("role"),
            "bars": req.get("bars"),
            "quantize": req.get("quantize"),
            "bpm": req.get("bpm"),
            "beatPattern": req.get("beatPattern"),
            "analysis": analysis,
        }
    ).encode("utf-8")
    http_req = urllib.request.Request(
        api_url,
        data=payload_bytes,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(http_req, timeout=2.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data if isinstance(data, dict) else None
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None


def _build_ai_slot(
    *,
    slot_index: int,
    ai_role: str,
    instrument: str,
    bars: int,
    quantize: str,
    bpm: int,
    events: List[Dict[str, Any]],
    key_label: str,
    now_iso: str,
    time_sig: str = "4/4",
) -> Dict[str, Any]:
    role_title = {
        "bass": "AI BASS",
        "chords": "AI CHORDS",
        "counter_melody": "AI COUNTER",
        "arpeggio": "AI ARP",
    }.get(ai_role, "AI LOOP")
    raw_slot = {
        "id": f"ai_slot_{slot_index + 1}_{ai_role}",
        "slotIndex": slot_index,
        "name": f"SLOT {slot_index + 1} · {role_title}",
        "role": "ai",
        "aiRole": ai_role,
        "instrument": instrument,
        "bars": bars,
        "timeSig": time_sig,
        "quantize": quantize,
        "volume": 0.82 if ai_role != "chords" else 0.74,
        "muted": False,
        "solo": False,
        "bpm": bpm,
        "tags": ["ai", ai_role, key_label],
        "events": events,
        "createdAt": now_iso,
        "updatedAt": now_iso,
    }
    return normalize_loop_slot(raw_slot, require_id=True, now_iso=now_iso)


def compose_ai_accompaniment(req: Dict[str, Any]) -> Dict[str, Any]:
    """Analyze active player loops and synthesize complementary beat-quantized AI loop(s) in < 5 ms."""
    if not isinstance(req, dict):
        raise ValueError("AI compose request must be a JSON object")

    t0 = time.perf_counter()
    role = str(req.get("role") or "bass").strip().lower()
    if role not in VALID_AI_ROLES:
        raise ValueError(f"Invalid AI role {role!r}; must be one of {VALID_AI_ROLES}")

    try:
        target_slot = max(0, min(5, int(req.get("targetSlot", 4))))
    except (TypeError, ValueError):
        target_slot = 4

    try:
        raw_bars = int(req.get("bars", 2))
    except (TypeError, ValueError):
        raw_bars = 2
    bars = raw_bars if raw_bars in BAR_CHOICES else min(BAR_CHOICES, key=lambda c: abs(c - raw_bars))

    quantize = str(req.get("quantize") or "1/8").strip()
    if quantize not in QUANTIZE_TO_STEP_DIV:
        quantize = "1/8"
    step_div = QUANTIZE_TO_STEP_DIV[quantize]

    try:
        bpm = max(BPM_MIN, min(BPM_MAX, int(round(float(req.get("bpm", 96))))))
    except (TypeError, ValueError):
        bpm = 96

    beat_pattern = str(req.get("beatPattern") or "lofi").strip().lower()
    if beat_pattern not in ALLOWED_BEAT_PATTERNS:
        beat_pattern = "lofi"

    time_sig = normalize_time_sig(req.get("timeSig", "4/4"))
    spb = steps_per_bar_for_time_sig(time_sig)

    try:
        seed = int(req.get("seed", 0))
    except (TypeError, ValueError):
        seed = 0

    req_instrument = str(req.get("instrument") or "").strip().lower()
    excluded = (4, 5) if role == "full_arrange" else (target_slot,)
    ref_slots = _extract_reference_slots(req.get("slots", []), excluded_indices=excluded)

    analysis, occupied = analyze_musical_context(ref_slots, bars=bars, beat_pattern=beat_pattern, steps_per_bar=spb)
    analysis["timeSig"] = time_sig
    analysis["stepsPerBar"] = spb

    now_iso = utc_now_iso()
    rng_seed = (
        (seed * 1_000_003)
        ^ (analysis["keyRootPc"] * 97)
        ^ (bars * 31)
        ^ sum(ord(c) for c in f"{role}:{beat_pattern}:{analysis['scaleType']}")
    )
    rng = random.Random(rng_seed)

    # Check optional external LLM hook when explicitly enabled & configured
    ext_result = _try_external_llm_compose(req, analysis)
    engine_name = "local_theory_v1"
    ai_loops: List[Dict[str, Any]] = []
    sections: List[Dict[str, Any]] = []

    if ext_result is not None and isinstance(ext_result.get("loop"), dict):
        norm_ext = normalize_loop_slot(ext_result["loop"], require_id=True, now_iso=now_iso)
        ai_loops = [norm_ext]
        if isinstance(ext_result.get("aiLoops"), list) and ext_result["aiLoops"]:
            ai_loops = [
                normalize_loop_slot(item, require_id=True, now_iso=now_iso)
                for item in ext_result["aiLoops"]
                if isinstance(item, dict)
            ] or [norm_ext]
        if isinstance(ext_result.get("sections"), list):
            sections = [
                normalize_song_section(sec, idx=i, default_beat=beat_pattern)
                for i, sec in enumerate(ext_result["sections"])
                if isinstance(sec, dict)
            ]
        engine_name = str(ext_result.get("engine") or "external_llm_v1")
    elif role == "full_arrange":
        bass_inst = req_instrument if req_instrument in INSTRUMENTS else DEFAULT_INSTRUMENT_BY_ROLE["bass"]
        bass_events = _generate_bass_events(
            analysis, bars=bars, step_div=step_div, beat_pattern=beat_pattern, rng=rng, steps_per_bar=spb
        )
        bass_slot = _build_ai_slot(
            slot_index=4,
            ai_role="bass",
            instrument=bass_inst,
            bars=bars,
            quantize=quantize,
            bpm=bpm,
            events=bass_events,
            key_label=analysis["label"],
            now_iso=now_iso,
            time_sig=time_sig,
        )

        lead_role = "counter_melody" if analysis["density"] > 0.15 else "arpeggio"
        lead_inst = DEFAULT_INSTRUMENT_BY_ROLE[lead_role]
        if lead_role == "counter_melody":
            lead_events = _generate_counter_melody_events(
                analysis, occupied=occupied, bars=bars, step_div=step_div, rng=rng, steps_per_bar=spb
            )
            lead_quantize = quantize
        else:
            arp_div = 1 if quantize == "1/16" else 2
            lead_quantize = "1/16" if arp_div == 1 else "1/8"
            lead_events = _generate_arpeggio_events(analysis, bars=bars, arp_div=arp_div, seed=seed, steps_per_bar=spb)

        lead_slot = _build_ai_slot(
            slot_index=5,
            ai_role=lead_role,
            instrument=lead_inst,
            bars=bars,
            quantize=lead_quantize,
            bpm=bpm,
            events=lead_events,
            key_label=analysis["label"],
            now_iso=now_iso,
            time_sig=time_sig,
        )
        ai_loops = [bass_slot, lead_slot]
        sections = _build_full_arrangement_sections(req.get("slots", []), bars=bars, beat_pattern=beat_pattern)
    else:
        inst = req_instrument if req_instrument in INSTRUMENTS else DEFAULT_INSTRUMENT_BY_ROLE[role]
        eff_quantize = quantize
        if role == "bass":
            events = _generate_bass_events(
                analysis, bars=bars, step_div=step_div, beat_pattern=beat_pattern, rng=rng, steps_per_bar=spb
            )
        elif role == "chords":
            events = _generate_chords_events(
                analysis, bars=bars, step_div=step_div, beat_pattern=beat_pattern, rng=rng, steps_per_bar=spb
            )
        elif role == "counter_melody":
            events = _generate_counter_melody_events(
                analysis, occupied=occupied, bars=bars, step_div=step_div, rng=rng, steps_per_bar=spb
            )
        else:  # arpeggio
            arp_div = 1 if quantize == "1/16" else 2
            eff_quantize = "1/16" if arp_div == 1 else "1/8"
            events = _generate_arpeggio_events(analysis, bars=bars, arp_div=arp_div, seed=seed, steps_per_bar=spb)

        slot_obj = _build_ai_slot(
            slot_index=target_slot,
            ai_role=role,
            instrument=inst,
            bars=bars,
            quantize=eff_quantize,
            bpm=bpm,
            events=events,
            key_label=analysis["label"],
            now_iso=now_iso,
            time_sig=time_sig,
        )
        ai_loops = [slot_obj]

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    analysis["elapsedMs"] = elapsed_ms

    return {
        "ok": True,
        "analysis": analysis,
        "loop": ai_loops[0],
        "aiLoops": ai_loops,
        "sections": sections,
        "engine": engine_name,
    }
