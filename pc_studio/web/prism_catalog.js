/* PRISM Studio Single-Source-of-Truth Frontend Catalog
 * Mirrors backend GET /api/catalog (loop_store.get_catalog_payload) with 100% offline fallback.
 * Zero external CDN dependencies. Compatible with browser (window) and Node (globalThis).
 */
(function (global) {
  "use strict";

  const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

  // Measured physical HC-SR04 module center X coordinates (mm) matching STM2-I firmware
  const SENSOR_X_MM = [0, 76, 162, 248, 324, 405];
  const ARRAY_SPAN_MM = 405;
  const Z_MIN_MM = 50;
  const Z_MAX_MM = 400;

  const INSTRUMENT_CATEGORIES = [
    { id: "drum", label: "DRUM", groupLabel: "DRUMS & PERC" },
    { id: "club", label: "CLUB", groupLabel: "CLUB & EDM" },
    { id: "bass", label: "BASS", groupLabel: "BASS & GROOVE" },
    { id: "melodic", label: "MELODIC", groupLabel: "MELODIC & RETRO" },
    { id: "carol", label: "CAROL", groupLabel: "CAROL & HOLIDAY" },
  ];

  const LEGACY_INSTRUMENT_IDS = new Set([
    "handpan",
    "pad",
    "laserharp",
    "marimba",
    "harp",
    "piano",
    "violin",
    "trumpet",
    "vocal",
  ]);

  const INSTRUMENTS = [
    // DRUM (3) - GM Channel 9 Percussion
    { id: "drum_club", label: "909 CLUB DRUM", category: "drum", gmProgram: 25, midiChannel: 9, isDrum: true, isStabPluck: false },
    { id: "drum_808", label: "808 TRAP KIT", category: "drum", gmProgram: 25, midiChannel: 9, isDrum: true, isStabPluck: false },
    { id: "perc_latin", label: "CONGA PERC", category: "drum", gmProgram: 0, midiChannel: 9, isDrum: true, isStabPluck: false },
    // CLUB (6)
    { id: "supersaw", label: "SUPERSAW", category: "club", gmProgram: 81, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "acid303", label: "ACID 303", category: "club", gmProgram: 38, midiChannel: 0, isDrum: false, isStabPluck: true },
    { id: "house_stab", label: "HOUSE STAB", category: "club", gmProgram: 17, midiChannel: 0, isDrum: false, isStabPluck: true },
    { id: "pluck_edm", label: "FUTURE PLUCK", category: "club", gmProgram: 80, midiChannel: 0, isDrum: false, isStabPluck: true },
    { id: "rave_horn", label: "CLUB BRASS", category: "club", gmProgram: 62, midiChannel: 0, isDrum: false, isStabPluck: true },
    { id: "laserharp", label: "LASER HARP", category: "club", gmProgram: 81, midiChannel: 0, isDrum: false, isStabPluck: false },
    // BASS (4)
    { id: "sub808", label: "808 SUB", category: "bass", gmProgram: 39, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "reese_bass", label: "REESE BASS", category: "bass", gmProgram: 38, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "wobble_bass", label: "DUB WOBBLE", category: "bass", gmProgram: 39, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "fm_slap", label: "FM SLAP", category: "bass", gmProgram: 36, midiChannel: 0, isDrum: false, isStabPluck: true },
    // MELODIC (11)
    { id: "handpan", label: "HANDPAN", category: "melodic", gmProgram: 114, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "pad", label: "AMBIENT PAD", category: "melodic", gmProgram: 89, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "marimba", label: "MARIMBA", category: "melodic", gmProgram: 12, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "harp", label: "CONCERT HARP", category: "melodic", gmProgram: 46, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "piano", label: "GRAND PIANO", category: "melodic", gmProgram: 0, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "epiano", label: "RHODES EP", category: "melodic", gmProgram: 4, midiChannel: 0, isDrum: false, isStabPluck: true },
    { id: "chiptune", label: "8-BIT CHIP", category: "melodic", gmProgram: 80, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "dist_guitar", label: "ROCK GUITAR", category: "melodic", gmProgram: 30, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "violin", label: "VIOLIN", category: "melodic", gmProgram: 40, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "trumpet", label: "TRUMPET", category: "melodic", gmProgram: 56, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "vocal", label: "VOCAL", category: "melodic", gmProgram: 52, midiChannel: 0, isDrum: false, isStabPluck: false },
    // CAROL (6)
    { id: "sleigh_bells", label: "SLEIGH BELLS", category: "carol", gmProgram: 112, midiChannel: 0, isDrum: false, isStabPluck: true },
    { id: "celesta", label: "CELESTA", category: "carol", gmProgram: 8, midiChannel: 0, isDrum: false, isStabPluck: true },
    { id: "music_box", label: "MUSIC BOX", category: "carol", gmProgram: 10, midiChannel: 0, isDrum: false, isStabPluck: true },
    { id: "church_organ", label: "PIPE ORGAN", category: "carol", gmProgram: 19, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "tubular_bells", label: "CHURCH BELLS", category: "carol", gmProgram: 14, midiChannel: 0, isDrum: false, isStabPluck: false },
    { id: "warm_strings", label: "CAROL STRINGS", category: "carol", gmProgram: 48, midiChannel: 0, isDrum: false, isStabPluck: false },
  ];

  const INSTRUMENT_IDS = [];
  const INSTRUMENT_BY_ID = {};
  const DRUM_KIT_INSTRUMENTS = new Set();
  const STAB_PLUCK_INSTRUMENTS = new Set();
  const NEW_SYNTH_INSTRUMENTS = new Set();

  function _rebuildInstrumentIndexes() {
    INSTRUMENT_IDS.length = 0;
    Object.keys(INSTRUMENT_BY_ID).forEach((k) => {
      delete INSTRUMENT_BY_ID[k];
    });
    DRUM_KIT_INSTRUMENTS.clear();
    STAB_PLUCK_INSTRUMENTS.clear();
    NEW_SYNTH_INSTRUMENTS.clear();

    for (let i = 0; i < INSTRUMENTS.length; i++) {
      const inst = INSTRUMENTS[i];
      if (!inst || typeof inst.id !== "string") continue;
      INSTRUMENT_IDS.push(inst.id);
      INSTRUMENT_BY_ID[inst.id] = inst;
      if (inst.isDrum || inst.category === "drum") {
        DRUM_KIT_INSTRUMENTS.add(inst.id);
      }
      if (inst.isStabPluck) {
        STAB_PLUCK_INSTRUMENTS.add(inst.id);
      }
      if (!LEGACY_INSTRUMENT_IDS.has(inst.id)) {
        NEW_SYNTH_INSTRUMENTS.add(inst.id);
      }
    }
  }
  _rebuildInstrumentIndexes();

  const BEAT_PATTERNS = [
    { id: "off", label: "OFF", defaultTimeSig: "4/4" },
    { id: "click", label: "CLICK", defaultTimeSig: "4/4" },
    { id: "lofi", label: "LO-FI", defaultTimeSig: "4/4" },
    { id: "house", label: "HOUSE", defaultTimeSig: "4/4" },
    { id: "trap", label: "TRAP", defaultTimeSig: "4/4" },
    { id: "bossa", label: "BOSSA", defaultTimeSig: "4/4" },
    { id: "breakbeat", label: "BREAKBEAT", defaultTimeSig: "4/4" },
    { id: "carol_jingle", label: "CAROL JINGLE (4/4)", defaultTimeSig: "4/4" },
    { id: "carol_waltz", label: "CAROL WALTZ (3/4)", defaultTimeSig: "3/4" },
  ];

  const BEAT_PATTERN_IDS = [];
  const BEAT_BY_ID = {};
  function _rebuildBeatIndexes() {
    BEAT_PATTERN_IDS.length = 0;
    Object.keys(BEAT_BY_ID).forEach((k) => {
      delete BEAT_BY_ID[k];
    });
    for (let i = 0; i < BEAT_PATTERNS.length; i++) {
      const b = BEAT_PATTERNS[i];
      if (!b || typeof b.id !== "string") continue;
      BEAT_PATTERN_IDS.push(b.id);
      BEAT_BY_ID[b.id] = b;
    }
  }
  _rebuildBeatIndexes();

  const QUANTIZE_CHOICES = ["1/1", "3/4", "1/2", "3/8", "1/4", "3/16", "1/8", "1/16"];
  const QUANTIZE_LABELS = {
    "1/1": "1/1 (온음표)",
    "3/4": "3/4 (점2분)",
    "1/2": "1/2",
    "3/8": "3/8 (점4분)",
    "1/4": "1/4",
    "3/16": "3/16 (점8분)",
    "1/8": "1/8",
    "1/16": "1/16",
  };
  const QUANTIZE_TO_STEP_DIV = {
    "1/1": 16,
    "3/4": 12,
    "1/2": 8,
    "3/8": 6,
    "1/4": 4,
    "3/16": 3,
    "1/8": 2,
    "1/16": 1,
  };
  const STEP_DIV_TO_QUANTIZE = {
    16: "1/1",
    12: "3/4",
    8: "1/2",
    6: "3/8",
    4: "1/4",
    3: "3/16",
    2: "1/8",
    1: "1/16",
  };

  const TIME_SIGS = ["4/4", "3/4", "6/8"];
  const TIME_SIG_STEPS = {
    "4/4": 16,
    "3/4": 12,
    "6/8": 12,
  };

  const BAR_CHOICES = [1, 2, 4, 8];
  const SECTION_BAR_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8];
  const BPM_RANGE = [60, 160];
  const BPM_PRESETS = [72, 84, 88, 96, 108, 110, 120, 124, 132, 140];
  const CUSTOM_STEPS_RANGE = [4, 128];
  const GATE_STEPS_RANGE = [1, 16];

  const SECTION_PRESETS = {
    Intro: { bars: 2, activeSlots: [true, false, false, false, true, false] },
    Verse: { bars: 4, activeSlots: [true, true, false, false, true, false] },
    Chorus: { bars: 4, activeSlots: [true, true, true, false, true, true] },
    Bridge: { bars: 2, activeSlots: [false, true, false, true, false, true] },
    Outro: { bars: 2, activeSlots: [true, false, false, false, true, false] },
  };
  const SECTION_PRESET_NAMES = ["Intro", "Verse", "Chorus", "Bridge", "Outro"];

  // AUD-15 fix: a_minor uses rootPc=9 with natural minor intervals [0,2,3,5,7,8,10] -> pitchClasses [9,11,0,2,4,5,7]
  const SCALES = {
    c_major: {
      id: "c_major",
      label: "C장조",
      rootPc: 0,
      intervals: [0, 2, 4, 5, 7, 9, 11],
      pitchClasses: [0, 2, 4, 5, 7, 9, 11],
    },
    pentatonic: {
      id: "pentatonic",
      label: "펜타토닉",
      rootPc: 0,
      intervals: [0, 2, 4, 7, 9],
      pitchClasses: [0, 2, 4, 7, 9],
    },
    minor: {
      id: "minor",
      label: "C단조",
      rootPc: 0,
      intervals: [0, 2, 3, 5, 7, 8, 10],
      pitchClasses: [0, 2, 3, 5, 7, 8, 10],
    },
    a_minor: {
      id: "a_minor",
      label: "A단조",
      rootPc: 9,
      intervals: [0, 2, 3, 5, 7, 8, 10],
      pitchClasses: [9, 11, 0, 2, 4, 5, 7],
    },
    dorian: {
      id: "dorian",
      label: "도리안",
      rootPc: 0,
      intervals: [0, 2, 3, 5, 7, 9, 10],
      pitchClasses: [0, 2, 3, 5, 7, 9, 10],
    },
    chromatic: {
      id: "chromatic",
      label: "반음계",
      rootPc: 0,
      intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      pitchClasses: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    },
  };

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function getInstrumentCategory(instId) {
    const found = INSTRUMENT_BY_ID[instId];
    return found ? found.category : "melodic";
  }

  function isDrumInstrument(instId) {
    return DRUM_KIT_INSTRUMENTS.has(instId);
  }

  function stepsPerBar(ts) {
    return TIME_SIG_STEPS[ts] || 16;
  }

  function midiToHz(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function hzToMidi(hz) {
    if (!hz || hz <= 0) return 60;
    return Math.round(69 + 12 * Math.log2(hz / 440));
  }

  function midiToName(midi) {
    const m = clamp(Math.round(Number(midi) || 0), 0, 127);
    const oct = Math.floor(m / 12) - 1;
    return NOTE_NAMES[((m % 12) + 12) % 12] + oct;
  }

  function zToNormY(zMm) {
    const frac = clamp((zMm - Z_MIN_MM) / (Z_MAX_MM - Z_MIN_MM), 0, 1);
    return 0.84 - frac * 0.70;
  }

  function normYToZ(ny) {
    const frac = clamp((0.84 - ny) / 0.70, 0, 1);
    return Math.round(Z_MIN_MM + frac * (Z_MAX_MM - Z_MIN_MM));
  }

  function hydrateFromServer(payload) {
    if (!payload || typeof payload !== "object") return false;

    if (Array.isArray(payload.categories) && payload.categories.length > 0) {
      const nextCats = payload.categories
        .filter((c) => c && typeof c.id === "string")
        .map((c) => ({
          id: c.id,
          label: String(c.label || c.id.toUpperCase()),
          groupLabel: String(c.groupLabel || c.label || c.id.toUpperCase()),
        }));
      if (nextCats.length > 0) {
        INSTRUMENT_CATEGORIES.length = 0;
        for (let i = 0; i < nextCats.length; i++) INSTRUMENT_CATEGORIES.push(nextCats[i]);
      }
    }

    if (Array.isArray(payload.instruments) && payload.instruments.length > 0) {
      const nextInsts = payload.instruments
        .filter((x) => x && typeof x.id === "string")
        .map((x) => {
          const prev = INSTRUMENT_BY_ID[x.id] || {};
          const isDrum = typeof x.isDrum === "boolean" ? x.isDrum : Boolean(prev.isDrum || x.category === "drum");
          return {
            id: x.id,
            label: String(x.label || prev.label || x.id.toUpperCase()),
            category: String(x.category || prev.category || "melodic"),
            gmProgram: typeof x.gmProgram === "number" ? x.gmProgram : (typeof prev.gmProgram === "number" ? prev.gmProgram : 0),
            midiChannel: typeof x.midiChannel === "number" ? x.midiChannel : (isDrum ? 9 : 0),
            isDrum,
            isStabPluck: typeof x.isStabPluck === "boolean" ? x.isStabPluck : Boolean(prev.isStabPluck),
          };
        });
      if (nextInsts.length > 0) {
        INSTRUMENTS.length = 0;
        for (let i = 0; i < nextInsts.length; i++) INSTRUMENTS.push(nextInsts[i]);
        _rebuildInstrumentIndexes();
      }
    }

    if (Array.isArray(payload.beats) && payload.beats.length > 0) {
      const nextBeats = payload.beats
        .filter((b) => b && typeof b.id === "string")
        .map((b) => {
          const prev = BEAT_BY_ID[b.id] || {};
          return {
            id: b.id,
            label: String(b.label || prev.label || b.id.toUpperCase()),
            defaultTimeSig: String(b.defaultTimeSig || prev.defaultTimeSig || "4/4"),
          };
        });
      if (nextBeats.length > 0) {
        BEAT_PATTERNS.length = 0;
        for (let i = 0; i < nextBeats.length; i++) BEAT_PATTERNS.push(nextBeats[i]);
        _rebuildBeatIndexes();
      }
    }

    if (Array.isArray(payload.quantize) && payload.quantize.length > 0) {
      const nextChoices = [];
      const nextLabels = {};
      const nextQ2S = {};
      const nextS2Q = {};
      for (let i = 0; i < payload.quantize.length; i++) {
        const q = payload.quantize[i];
        if (!q || typeof q.id !== "string" || !Number.isFinite(Number(q.stepDiv))) continue;
        const div = Math.round(Number(q.stepDiv));
        nextChoices.push(q.id);
        nextLabels[q.id] = String(q.label || QUANTIZE_LABELS[q.id] || q.id);
        nextQ2S[q.id] = div;
        nextS2Q[div] = q.id;
      }
      if (nextChoices.length > 0) {
        QUANTIZE_CHOICES.length = 0;
        for (let i = 0; i < nextChoices.length; i++) QUANTIZE_CHOICES.push(nextChoices[i]);
        Object.keys(QUANTIZE_LABELS).forEach((k) => delete QUANTIZE_LABELS[k]);
        Object.assign(QUANTIZE_LABELS, nextLabels);
        Object.keys(QUANTIZE_TO_STEP_DIV).forEach((k) => delete QUANTIZE_TO_STEP_DIV[k]);
        Object.assign(QUANTIZE_TO_STEP_DIV, nextQ2S);
        Object.keys(STEP_DIV_TO_QUANTIZE).forEach((k) => delete STEP_DIV_TO_QUANTIZE[k]);
        Object.assign(STEP_DIV_TO_QUANTIZE, nextS2Q);
      }
    }

    if (Array.isArray(payload.timeSigs) && payload.timeSigs.length > 0) {
      const nextTs = [];
      const nextSteps = {};
      for (let i = 0; i < payload.timeSigs.length; i++) {
        const item = payload.timeSigs[i];
        if (typeof item === "string") {
          nextTs.push(item);
          nextSteps[item] = item === "3/4" || item === "6/8" ? 12 : 16;
        } else if (item && typeof item.id === "string") {
          nextTs.push(item.id);
          nextSteps[item.id] = Number.isFinite(Number(item.stepsPerBar))
            ? Math.round(Number(item.stepsPerBar))
            : (item.id === "3/4" || item.id === "6/8" ? 12 : 16);
        }
      }
      if (nextTs.length > 0) {
        TIME_SIGS.length = 0;
        for (let i = 0; i < nextTs.length; i++) TIME_SIGS.push(nextTs[i]);
        Object.keys(TIME_SIG_STEPS).forEach((k) => delete TIME_SIG_STEPS[k]);
        Object.assign(TIME_SIG_STEPS, nextSteps);
      }
    }

    if (payload.scales && typeof payload.scales === "object") {
      const entries = Array.isArray(payload.scales)
        ? payload.scales.filter((s) => s && typeof s.id === "string").map((s) => [s.id, s])
        : Object.entries(payload.scales);
      for (let i = 0; i < entries.length; i++) {
        const [sid, sc] = entries[i];
        if (!sc || !Array.isArray(sc.intervals) || sc.intervals.length === 0) continue;
        const rootPc = Number.isFinite(Number(sc.rootPc)) ? ((Math.round(Number(sc.rootPc)) % 12) + 12) % 12 : 0;
        const intervals = sc.intervals.map((n) => ((Math.round(Number(n)) % 12) + 12) % 12);
        const pitchClasses = Array.isArray(sc.pitchClasses) && sc.pitchClasses.length > 0
          ? sc.pitchClasses.map((n) => ((Math.round(Number(n)) % 12) + 12) % 12)
          : intervals.map((iv) => (rootPc + iv) % 12);
        SCALES[sid] = {
          id: sid,
          label: String(sc.label || (SCALES[sid] && SCALES[sid].label) || sid),
          rootPc,
          intervals,
          pitchClasses,
        };
      }
    }

    if (Array.isArray(payload.barChoices) && payload.barChoices.length > 0) {
      const nums = payload.barChoices.map(Number).filter((n) => Number.isFinite(n) && n >= 1);
      if (nums.length > 0) {
        BAR_CHOICES.length = 0;
        for (let i = 0; i < nums.length; i++) BAR_CHOICES.push(Math.round(nums[i]));
      }
    }

    if (Array.isArray(payload.bpmRange) && payload.bpmRange.length >= 2) {
      const lo = Number(payload.bpmRange[0]);
      const hi = Number(payload.bpmRange[1]);
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
        BPM_RANGE[0] = Math.round(lo);
        BPM_RANGE[1] = Math.round(hi);
      }
    }

    if (Array.isArray(payload.bpmPresets) && payload.bpmPresets.length > 0) {
      const bpms = payload.bpmPresets.map(Number).filter((n) => Number.isFinite(n) && n > 0);
      if (bpms.length > 0) {
        BPM_PRESETS.length = 0;
        for (let i = 0; i < bpms.length; i++) BPM_PRESETS.push(Math.round(bpms[i]));
      }
    }

    if (Array.isArray(payload.customStepsRange) && payload.customStepsRange.length >= 2) {
      const lo = Number(payload.customStepsRange[0]);
      const hi = Number(payload.customStepsRange[1]);
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo) {
        CUSTOM_STEPS_RANGE[0] = Math.round(lo);
        CUSTOM_STEPS_RANGE[1] = Math.round(hi);
      }
    }

    if (Array.isArray(payload.gateStepsRange) && payload.gateStepsRange.length >= 2) {
      const lo = Number(payload.gateStepsRange[0]);
      const hi = Number(payload.gateStepsRange[1]);
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo) {
        GATE_STEPS_RANGE[0] = Math.round(lo);
        GATE_STEPS_RANGE[1] = Math.round(hi);
      }
    }

    return true;
  }

  const PrismCatalog = {
    INSTRUMENT_CATEGORIES,
    INSTRUMENTS,
    INSTRUMENT_IDS,
    INSTRUMENT_BY_ID,
    DRUM_KIT_INSTRUMENTS,
    STAB_PLUCK_INSTRUMENTS,
    NEW_SYNTH_INSTRUMENTS,
    BEAT_PATTERNS,
    BEAT_PATTERN_IDS,
    BEAT_BY_ID,
    QUANTIZE_CHOICES,
    QUANTIZE_LABELS,
    QUANTIZE_TO_STEP_DIV,
    STEP_DIV_TO_QUANTIZE,
    TIME_SIGS,
    TIME_SIG_STEPS,
    BAR_CHOICES,
    SECTION_BAR_CHOICES,
    BPM_RANGE,
    BPM_PRESETS,
    SECTION_PRESETS,
    SECTION_PRESET_NAMES,
    CUSTOM_STEPS_RANGE,
    GATE_STEPS_RANGE,
    SCALES,
    NOTE_NAMES,
    SENSOR_X_MM,
    ARRAY_SPAN_MM,
    Z_MIN_MM,
    Z_MAX_MM,
    clamp,
    getInstrumentCategory,
    isDrumInstrument,
    stepsPerBar,
    midiToHz,
    hzToMidi,
    midiToName,
    zToNormY,
    normYToZ,
    hydrateFromServer,
  };

  global.PrismCatalog = PrismCatalog;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismCatalog;
  }
})(typeof window !== "undefined" ? window : globalThis);
