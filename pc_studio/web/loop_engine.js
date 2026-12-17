/* PRISM Studio Beat-Quantized 6-Slot Loop Engine & Song Arranger
 * Zero external CDN dependencies. 100% discrete 16-step/bar beat-quantized grid
 * (zero raw trajectory capture), bar-aligned count-in & phase-locked recording/overdub,
 * Beat-1 glitch-free AI hot-swap, multi-layer undo, song timeline arranger, and 16-bit WAV export.
 */
(function (global) {
  "use strict";

  const _cat = global.PrismCatalog || null;
  const BEAT_PATTERNS =
    _cat && Array.isArray(_cat.BEAT_PATTERN_IDS)
      ? _cat.BEAT_PATTERN_IDS
      : ["off", "click", "lofi", "house", "trap", "bossa", "breakbeat", "carol_jingle", "carol_waltz"];
  const TIME_SIGS =
    _cat && Array.isArray(_cat.TIME_SIGS)
      ? _cat.TIME_SIGS
      : ["4/4", "3/4", "6/8"];
  const INSTRUMENTS =
    _cat && Array.isArray(_cat.INSTRUMENT_IDS)
      ? _cat.INSTRUMENT_IDS
      : [
          "drum_club", "drum_808", "perc_latin",
          "supersaw", "acid303", "house_stab", "pluck_edm", "rave_horn", "laserharp",
          "sub808", "reese_bass", "wobble_bass", "fm_slap",
          "handpan", "pad", "marimba", "harp", "piano", "epiano", "chiptune", "dist_guitar", "violin", "trumpet", "vocal",
          "sleigh_bells", "celesta", "music_box", "church_organ", "tubular_bells", "warm_strings",
        ];
  const QUANTIZE_TO_STEP_DIV =
    _cat && _cat.QUANTIZE_TO_STEP_DIV
      ? _cat.QUANTIZE_TO_STEP_DIV
      : { "1/1": 16, "3/4": 12, "1/2": 8, "3/8": 6, "1/4": 4, "3/16": 3, "1/8": 2, "1/16": 1 };
  const STEP_DIV_TO_QUANTIZE =
    _cat && _cat.STEP_DIV_TO_QUANTIZE
      ? _cat.STEP_DIV_TO_QUANTIZE
      : { 16: "1/1", 12: "3/4", 8: "1/2", 6: "3/8", 4: "1/4", 3: "3/16", 2: "1/8", 1: "1/16" };
  const BAR_CHOICES = _cat && Array.isArray(_cat.BAR_CHOICES) ? _cat.BAR_CHOICES : [1, 2, 4, 8];
  const BPM_RANGE = _cat && Array.isArray(_cat.BPM_RANGE) ? _cat.BPM_RANGE : [60, 160];
  const BPM_PRESETS = _cat && Array.isArray(_cat.BPM_PRESETS) ? _cat.BPM_PRESETS : [72, 84, 88, 96, 108, 110, 120, 124, 132, 140];
  const SECTION_PRESETS =
    _cat && Array.isArray(_cat.SECTION_PRESET_NAMES)
      ? _cat.SECTION_PRESET_NAMES
      : _cat && _cat.SECTION_PRESETS && typeof _cat.SECTION_PRESETS === "object"
        ? Object.keys(_cat.SECTION_PRESETS)
        : ["Intro", "Verse", "Chorus", "Bridge", "Outro"];
  const CUSTOM_STEPS_RANGE = _cat && Array.isArray(_cat.CUSTOM_STEPS_RANGE) ? _cat.CUSTOM_STEPS_RANGE : [4, 128];
  const GATE_STEPS_RANGE = _cat && Array.isArray(_cat.GATE_STEPS_RANGE) ? _cat.GATE_STEPS_RANGE : [1, 16];
  const NUM_SLOTS = 6;
  const MAX_UNDO_DEPTH = 32;

  const DEFAULT_SLOT_CONFIGS = [
    { name: "SLOT 1 · LEAD", role: "player", aiRole: "counter_melody", instrument: "handpan", bars: 2, quantize: "1/8", volume: 0.85 },
    { name: "SLOT 2 · CHORDS", role: "player", aiRole: "chords", instrument: "pad", bars: 2, quantize: "1/4", volume: 0.80 },
    { name: "SLOT 3 · PLUCK", role: "player", aiRole: "arpeggio", instrument: "harp", bars: 2, quantize: "1/8", volume: 0.82 },
    { name: "SLOT 4 · PERC", role: "player", aiRole: "counter_melody", instrument: "marimba", bars: 2, quantize: "1/16", volume: 0.82 },
    { name: "SLOT 5 · AI BASS", role: "ai", aiRole: "bass", instrument: "piano", bars: 2, quantize: "1/8", volume: 0.86 },
    { name: "SLOT 6 · AI COMP", role: "ai", aiRole: "counter_melody", instrument: "violin", bars: 2, quantize: "1/8", volume: 0.78 },
  ];

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function nowIso() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function nowSec() {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now() / 1000;
    }
    return Date.now() / 1000;
  }

  function formatMmSs(totalSec) {
    const safe = Math.max(0, Math.round(totalSec || 0));
    const mm = Math.floor(safe / 60);
    const ss = safe % 60;
    return String(mm).padStart(2, "0") + ":" + String(ss).padStart(2, "0");
  }

  function cloneEvents(events) {
    if (!Array.isArray(events)) return [];
    return events.map((ev) => ({
      step: ev.step | 0,
      midis: Array.isArray(ev.midis) ? ev.midis.slice() : [],
      vel: typeof ev.vel === "number" ? ev.vel : 0.8,
      gateSteps: ev.gateSteps | 0,
      layer: ev.layer | 0,
    }));
  }

  function sanitizeMidis(rawMidis) {
    const arr = Array.isArray(rawMidis)
      ? rawMidis
      : typeof rawMidis === "number" && Number.isFinite(rawMidis)
        ? [rawMidis]
        : [];
    const set = new Set();
    for (let i = 0; i < arr.length; i++) {
      const m = Math.round(Number(arr[i]));
      if (Number.isFinite(m) && m >= 24 && m <= 108) {
        set.add(m);
      }
    }
    return Array.from(set)
      .sort((a, b) => a - b)
      .slice(0, 6);
  }

  function normalizeStepEvents(rawEvents, bars, defaultStepDiv, stepsPerBar = 16, customSteps = null) {
    if (!Array.isArray(rawEvents)) return [];
    const spb = stepsPerBar === 12 ? 12 : 16;
    const hasCustom =
      customSteps !== null &&
      customSteps !== undefined &&
      customSteps !== "" &&
      Number.isFinite(Number(customSteps)) &&
      Number(customSteps) > 0;
    const totalSteps = hasCustom
      ? clamp(Math.round(Number(customSteps)), CUSTOM_STEPS_RANGE[0], CUSTOM_STEPS_RANGE[1])
      : clamp(bars, 1, 8) * spb;
    const fallbackGate = clamp(defaultStepDiv || 2, GATE_STEPS_RANGE[0], GATE_STEPS_RANGE[1]);
    const normalized = [];

    for (let i = 0; i < rawEvents.length; i++) {
      const raw = rawEvents[i];
      if (!raw || typeof raw !== "object") continue;
      const step = Math.floor(Number(raw.step));
      if (!Number.isFinite(step) || step < 0 || step >= totalSteps) continue;
      const midis = sanitizeMidis(raw.midis !== undefined ? raw.midis : raw.midi);
      if (midis.length === 0) continue;
      const vel = Math.round(clamp(Number(raw.vel ?? raw.velocity ?? 0.8), 0.05, 1.0) * 1000) / 1000;
      const gateSteps = clamp(Math.round(Number(raw.gateSteps || fallbackGate)), GATE_STEPS_RANGE[0], GATE_STEPS_RANGE[1]);
      const layer = Math.max(1, Math.round(Number(raw.layer || 1)));
      normalized.push({ step, midis, vel, gateSteps, layer });
    }

    normalized.sort((a, b) => (a.step !== b.step ? a.step - b.step : a.layer - b.layer));
    return normalized;
  }

  class PrismLoopEngine {
    constructor(opts = {}) {
      this.audioEngine = opts.audioEngine || null;
      this.onStep = typeof opts.onStep === "function" ? opts.onStep : null;
      this.onStateChange = typeof opts.onStateChange === "function" ? opts.onStateChange : null;
      this.onCycleBoundary = typeof opts.onCycleBoundary === "function" ? opts.onCycleBoundary : null;
      this.sampleLiveInput = typeof opts.sampleLiveInput === "function" ? opts.sampleLiveInput : null;

      this.BEAT_PATTERNS = BEAT_PATTERNS.slice();
      this.TIME_SIGS = TIME_SIGS.slice();
      this.INSTRUMENTS = INSTRUMENTS.slice();
      this.QUANTIZE_TO_STEP_DIV = Object.assign({}, QUANTIZE_TO_STEP_DIV);
      this.BAR_CHOICES = BAR_CHOICES.slice();
      this.BPM_RANGE = BPM_RANGE.slice();
      this.BPM_PRESETS = BPM_PRESETS.slice();

      this.projectId = "proj_01";
      this.projectName = "PRISM Session 01";
      this.createdAt = nowIso();
      this.updatedAt = this.createdAt;

      this.bpm = 96;
      this.timeSig = "4/4"; // "4/4" (16 steps/bar) | "3/4" (12 steps/bar)
      this.beatPattern = "lofi";
      this.beatVolume = 0.85;
      this.scale = "c_major";
      this.autoEvolve = false;

      // Transport runtime state
      this.isPlaying = false;
      this.mode = "loop"; // "loop" | "song"
      this.isCountingIn = false;
      this.countInStep16 = 0;
      this.countInBeatsLeft = 0;
      this.globalStep16 = 0;
      this.currentSectionIndex = 0;
      this.sectionStep16 = 0;

      this._timerId = null;
      this._nextStepTimeSec = 0;
      this._schedulerUsingAudioCtx = false;
      this._scheduleAheadSec = 0.065;
      this._lookaheadIntervalMs = 20;
      this._tapTimes = [];
      this._padLatch = new Array(NUM_SLOTS).fill(null);
      this._liveMonitorLatch = null;
      this.selectedSlotIndex = 0;
      this.liveRhythmSync = true;

      if (this.audioEngine && typeof this.audioEngine.setBpm === "function") {
        this.audioEngine.setBpm(this.bpm);
      }

      this.slots = [];
      for (let i = 0; i < NUM_SLOTS; i++) {
        this.slots.push(this._createDefaultSlot(i));
      }

      this.sections = this._createDefaultSections();
    }

    _createDefaultSlot(slotIndex) {
      const cfg = DEFAULT_SLOT_CONFIGS[slotIndex] || DEFAULT_SLOT_CONFIGS[0];
      const ts = nowIso();
      const quantize = QUANTIZE_TO_STEP_DIV[cfg.quantize] ? cfg.quantize : "1/8";
      const stepDiv = QUANTIZE_TO_STEP_DIV[quantize];
      return {
        id: "loop_0" + (slotIndex + 1),
        slotIndex,
        name: cfg.name,
        role: cfg.role,
        aiRole: cfg.aiRole,
        instrument: cfg.instrument,
        bars: cfg.bars,
        customSteps: null,
        quantize,
        stepDiv,
        volume: cfg.volume,
        muted: false,
        solo: false,
        bpm: this.bpm,
        tags: [cfg.role],
        events: [],
        createdAt: ts,
        updatedAt: ts,
        // Runtime-only tracking fields
        recState: "IDLE", // "IDLE" | "ARMED" | "RECORDING" | "OVERDUBBING"
        _activeLayer: 1,
        _recordedSteps: 0,
        _layerAddedNotes: false,
        _pendingHotSwap: null,
        _undoStack: [],
      };
    }

    _createDefaultSections() {
      return [
        {
          id: "sec_1",
          name: "Intro",
          bars: 2,
          beatPattern: "lofi",
          activeSlots: [true, false, false, false, true, false],
        },
        {
          id: "sec_2",
          name: "Verse",
          bars: 4,
          beatPattern: "lofi",
          activeSlots: [true, true, false, false, true, true],
        },
        {
          id: "sec_3",
          name: "Chorus",
          bars: 4,
          beatPattern: "house",
          activeSlots: [true, true, true, true, true, true],
        },
        {
          id: "sec_4",
          name: "Outro",
          bars: 2,
          beatPattern: "lofi",
          activeSlots: [false, true, false, false, true, false],
        },
      ];
    }

    _getAudioClockSec() {
      if (
        this.audioEngine &&
        this.audioEngine.ctx &&
        typeof this.audioEngine.ctx.currentTime === "number" &&
        this.audioEngine.ctx.state === "running"
      ) {
        return { sec: this.audioEngine.ctx.currentTime, isAudioCtx: true };
      }
      return { sec: nowSec(), isAudioCtx: false };
    }

    _stepDurationSec() {
      return 60 / clamp(this.bpm, BPM_RANGE[0], BPM_RANGE[1]) / 4;
    }

    _maxLayerInSlot(slot) {
      let maxL = 0;
      for (let i = 0; i < slot.events.length; i++) {
        if (slot.events[i].layer > maxL) maxL = slot.events[i].layer;
      }
      return maxL;
    }

    _pushUndoSnapshot(slot) {
      slot._undoStack.push(cloneEvents(slot.events));
      if (slot._undoStack.length > MAX_UNDO_DEPTH) {
        slot._undoStack.shift();
      }
    }

    _emitStateChange() {
      this.updatedAt = nowIso();
      if (typeof this.onStateChange === "function") {
        this.onStateChange(this.getState());
      }
    }

    _emitCycleBoundary(payload) {
      if (typeof this.onCycleBoundary === "function") {
        this.onCycleBoundary(payload);
      }
    }

    _serializeSlot(slot, includeRuntime = false) {
      const base = {
        id: slot.id,
        slotIndex: slot.slotIndex,
        name: slot.name,
        role: slot.role,
        aiRole: slot.aiRole,
        instrument: slot.instrument,
        bars: slot.bars,
        customSteps: slot.customSteps ? clamp(Math.round(slot.customSteps), CUSTOM_STEPS_RANGE[0], CUSTOM_STEPS_RANGE[1]) : null,
        quantize: slot.quantize,
        stepDiv: slot.stepDiv,
        volume: slot.volume,
        muted: Boolean(slot.muted),
        solo: Boolean(slot.solo),
        bpm: this.bpm,
        tags: Array.isArray(slot.tags) ? slot.tags.slice() : [slot.role],
        events: cloneEvents(slot.events),
        createdAt: slot.createdAt,
        updatedAt: slot.updatedAt,
      };
      if (includeRuntime) {
        base.recState = slot.recState;
        base.hasPendingSwap = Boolean(slot._pendingHotSwap);
        base.canUndo = slot._undoStack.length > 0 || slot.events.length > 0;
      }
      return base;
    }

    getSlots() {
      return this.slots.map((s) => this._serializeSlot(s, true));
    }

    getSlot(slotIndex) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS) return null;
      return this._serializeSlot(this.slots[slotIndex], true);
    }

    exportSlotJson(slotIndex) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS) return null;
      return this._serializeSlot(this.slots[slotIndex], false);
    }

    getLoopCycleBars() {
      let maxBars = 1;
      let hasActiveNotes = false;
      for (let i = 0; i < NUM_SLOTS; i++) {
        const s = this.slots[i];
        if (!s.muted && (s.events.length > 0 || s.recState !== "IDLE")) {
          hasActiveNotes = true;
          if (s.bars > maxBars) maxBars = s.bars;
        }
      }
      if (!hasActiveNotes) {
        for (let i = 0; i < NUM_SLOTS; i++) {
          if (this.slots[i].bars > maxBars) maxBars = this.slots[i].bars;
        }
      }
      return maxBars;
    }

    getStepsPerBar() {
      if (_cat && typeof _cat.stepsPerBar === "function") {
        return _cat.stepsPerBar(this.timeSig);
      }
      return this.timeSig === "3/4" || this.timeSig === "6/8" ? 12 : 16;
    }

    getSlotTotalSteps(slot) {
      if (slot && slot.customSteps !== null && slot.customSteps !== undefined && Number(slot.customSteps) > 0) {
        return clamp(Math.round(Number(slot.customSteps)), CUSTOM_STEPS_RANGE[0], CUSTOM_STEPS_RANGE[1]);
      }
      const bars = slot && Number.isFinite(Number(slot.bars)) ? Number(slot.bars) : 2;
      return bars * this.getStepsPerBar();
    }

    setTimeSig(ts) {
      const clean = TIME_SIGS.includes(ts) ? ts : null;
      if (clean && clean !== this.timeSig) {
        this.timeSig = clean;
        this._emitStateChange();
      }
      return this.timeSig;
    }

    getSongStats() {
      let totalBars = 0;
      if (this.sections.length > 0) {
        for (let i = 0; i < this.sections.length; i++) {
          totalBars += clamp(Number(this.sections[i].bars) || 2, 1, 32);
        }
      } else {
        totalBars = this.getLoopCycleBars();
      }
      const spb = this.getStepsPerBar();
      const beatsPerBar = spb / 4;
      const totalDurationSec = totalBars * beatsPerBar * (60 / clamp(this.bpm, BPM_RANGE[0], BPM_RANGE[1]));
      return {
        totalBars,
        totalDurationSec,
        formattedTime: formatMmSs(totalDurationSec),
        sectionCount: this.sections.length,
        bpm: this.bpm,
        timeSig: this.timeSig,
        stepsPerBar: spb,
      };
    }

    getState() {
      const spb = this.getStepsPerBar();
      const stepInBar = ((this.globalStep16 % spb) + spb) % spb;
      const bar = Math.floor(this.globalStep16 / spb) + 1;
      const beat = Math.floor(stepInBar / 4) + 1;
      return {
        isPlaying: this.isPlaying,
        isCountingIn: this.isCountingIn,
        countInBeatsLeft: this.countInBeatsLeft,
        mode: this.mode,
        bpm: this.bpm,
        timeSig: this.timeSig,
        stepsPerBar: spb,
        beatPattern: this.beatPattern,
        beatVolume: this.beatVolume,
        scale: this.scale,
        autoEvolve: this.autoEvolve,
        selectedSlotIndex: this.selectedSlotIndex,
        liveRhythmSync: this.liveRhythmSync,
        projectId: this.projectId,
        projectName: this.projectName,
        globalStep16: this.globalStep16,
        bar,
        beat,
        stepInBar,
        step1Based: stepInBar + 1,
        loopCycleBars: this.getLoopCycleBars(),
        currentSectionIndex: this.mode === "song" ? this.currentSectionIndex : -1,
        currentSectionStep16: this.mode === "song" ? this.sectionStep16 : 0,
        songStats: this.getSongStats(),
        slots: this.getSlots(),
        sections: this.getSections(),
      };
    }

    // ---- Tempo, Beat & Project Settings ----

    setBpm(bpm) {
      const n = Number(bpm);
      if (!Number.isFinite(n)) return this.bpm;
      this.bpm = Math.round(clamp(n, BPM_RANGE[0], BPM_RANGE[1]));
      for (let i = 0; i < NUM_SLOTS; i++) {
        this.slots[i].bpm = this.bpm;
      }
      if (this.audioEngine && typeof this.audioEngine.setBpm === "function") {
        this.audioEngine.setBpm(this.bpm);
      }
      this._emitStateChange();
      return this.bpm;
    }

    tapTempo(nowMs) {
      const ts =
        typeof nowMs === "number" && Number.isFinite(nowMs)
          ? nowMs
          : nowSec() * 1000;
      if (this._tapTimes.length > 0) {
        const prev = this._tapTimes[this._tapTimes.length - 1];
        if (ts - prev > 2200 || ts < prev) {
          this._tapTimes = [];
        }
      }
      this._tapTimes.push(ts);
      if (this._tapTimes.length > 5) {
        this._tapTimes.shift();
      }
      if (this._tapTimes.length < 2) {
        return null;
      }
      let sumInterval = 0;
      for (let i = 1; i < this._tapTimes.length; i++) {
        sumInterval += this._tapTimes[i] - this._tapTimes[i - 1];
      }
      const avgMs = sumInterval / (this._tapTimes.length - 1);
      if (avgMs <= 0) return null;
      const computed = Math.round(clamp(60000 / avgMs, BPM_RANGE[0], BPM_RANGE[1]));
      return this.setBpm(computed);
    }

    setBeatPattern(pattern) {
      if (BEAT_PATTERNS.includes(pattern) || pattern === "groove") {
        this.beatPattern = pattern;
        this._emitStateChange();
      }
      return this.beatPattern;
    }

    setBeatVolume(vol) {
      const n = Number(vol);
      if (Number.isFinite(n)) {
        this.beatVolume = clamp(n, 0, 1);
        this._emitStateChange();
      }
      return this.beatVolume;
    }

    setScale(scaleName) {
      if (typeof scaleName === "string" && scaleName.trim()) {
        this.scale = scaleName.trim();
        this._emitStateChange();
      }
      return this.scale;
    }

    setAutoEvolve(enabled) {
      this.autoEvolve = Boolean(enabled);
      this._emitStateChange();
      return this.autoEvolve;
    }

    setSelectedSlot(slotIndex) {
      const idx = clamp(Math.floor(Number(slotIndex) || 0), 0, NUM_SLOTS - 1);
      if (idx !== this.selectedSlotIndex) {
        this.selectedSlotIndex = idx;
        this._liveMonitorLatch = null;
      }
      return this.selectedSlotIndex;
    }

    setLiveRhythmSync(enabled) {
      const next = Boolean(enabled);
      if (next !== this.liveRhythmSync) {
        this.liveRhythmSync = next;
        this._liveMonitorLatch = null;
        this._emitStateChange();
      }
      return this.liveRhythmSync;
    }

    _getActiveLiveSlotIndex() {
      for (let i = 0; i < NUM_SLOTS; i++) {
        if (this.slots[i].recState === "RECORDING" || this.slots[i].recState === "OVERDUBBING") {
          return i;
        }
      }
      for (let i = 0; i < NUM_SLOTS; i++) {
        if (this.slots[i].recState === "ARMED") {
          return i;
        }
      }
      return clamp(this.selectedSlotIndex | 0, 0, NUM_SLOTS - 1);
    }

    setProjectName(name) {
      if (typeof name === "string" && name.trim()) {
        this.projectName = name.trim().slice(0, 80);
        this._emitStateChange();
      }
      return this.projectName;
    }

    // ---- Transport Scheduler ----

    _clearTimer() {
      if (this._timerId !== null) {
        clearInterval(this._timerId);
        this._timerId = null;
      }
    }

    _startScheduler(runImmediateFirstStep = true) {
      this._clearTimer();
      const clock = this._getAudioClockSec();
      this._schedulerUsingAudioCtx = clock.isAudioCtx;
      this._nextStepTimeSec = clock.sec;

      if (runImmediateFirstStep) {
        const audioWhen = clock.isAudioCtx ? this._nextStepTimeSec : undefined;
        this._processSingleTick(audioWhen);
        this._nextStepTimeSec += this._stepDurationSec();
      }

      this._timerId = setInterval(() => {
        if (!this.isPlaying) {
          this._clearTimer();
          return;
        }
        const cur = this._getAudioClockSec();
        if (
          cur.isAudioCtx !== this._schedulerUsingAudioCtx ||
          Math.abs(this._nextStepTimeSec - cur.sec) > 1.5
        ) {
          this._schedulerUsingAudioCtx = cur.isAudioCtx;
          this._nextStepTimeSec = cur.sec;
        }
        const horizon = cur.sec + (cur.isAudioCtx ? this._scheduleAheadSec : 0.005);
        let guard = 0;
        while (this.isPlaying && this._nextStepTimeSec <= horizon && guard < 8) {
          const whenArg = cur.isAudioCtx ? this._nextStepTimeSec : undefined;
          this._processSingleTick(whenArg);
          this._nextStepTimeSec += this._stepDurationSec();
          guard++;
        }
      }, this._lookaheadIntervalMs);
    }

    /**
     * Deterministic single-step advance helper (used by scheduler and unit/smoke verification).
     */
    stepTick(whenSec) {
      if (!this.isPlaying) return false;
      this._processSingleTick(whenSec);
      this._nextStepTimeSec += this._stepDurationSec();
      return true;
    }

    playLoop() {
      if (this.audioEngine && typeof this.audioEngine.unlock === "function") {
        this.audioEngine.unlock();
      }
      this.isPlaying = true;
      this.mode = "loop";
      this.isCountingIn = false;
      this.countInStep16 = 0;
      this.countInBeatsLeft = 0;
      this.globalStep16 = 0;
      this._startScheduler(true);
      this._emitStateChange();
    }

    playSong() {
      if (this.sections.length === 0) {
        this.playLoop();
        return;
      }
      if (this.audioEngine && typeof this.audioEngine.unlock === "function") {
        this.audioEngine.unlock();
      }
      // Disarm recording states cleanly in Song Mode playback
      for (let i = 0; i < NUM_SLOTS; i++) {
        if (this.slots[i].recState !== "IDLE") {
          this.slots[i].recState = "IDLE";
        }
      }
      this.isPlaying = true;
      this.mode = "song";
      this.isCountingIn = false;
      this.countInStep16 = 0;
      this.countInBeatsLeft = 0;
      this.globalStep16 = 0;
      this.currentSectionIndex = 0;
      this.sectionStep16 = 0;
      this._startScheduler(true);
      this._emitStateChange();
    }

    stop() {
      this._clearTimer();
      const wasPlaying = this.isPlaying;
      this.isPlaying = false;
      this.isCountingIn = false;
      this.countInStep16 = 0;
      this.countInBeatsLeft = 0;
      this.globalStep16 = 0;
      this.currentSectionIndex = 0;
      this.sectionStep16 = 0;

      this._liveMonitorLatch = null;
      for (let i = 0; i < NUM_SLOTS; i++) {
        const slot = this.slots[i];
        this._padLatch[i] = null;
        if (slot._pendingHotSwap) {
          this._applySlotPayloadImmediate(slot, slot._pendingHotSwap, true);
          slot._pendingHotSwap = null;
        }
        if (slot.recState === "RECORDING" || slot.recState === "OVERDUBBING") {
          slot.recState = "IDLE";
          slot._recordedSteps = 0;
          slot.updatedAt = nowIso();
          this._emitCycleBoundary({
            reason: "record_done",
            slotIndex: i,
            slot: this._serializeSlot(slot, false),
          });
        } else if (slot.recState === "ARMED") {
          slot.recState = "IDLE";
          slot._recordedSteps = 0;
        }
      }

      if (wasPlaying || true) {
        this._emitStateChange();
      }
    }

    _promoteSlotToRecordingOnBeat1(slot) {
      this._pushUndoSnapshot(slot);
      const latch = this._padLatch[slot.slotIndex];
      const nowMs = typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();
      if (latch && nowMs - (latch.ts || 0) > 180) {
        this._padLatch[slot.slotIndex] = null;
      }
      slot._recordedSteps = 0;
      slot._layerAddedNotes = false;
      if (slot.events.length === 0) {
        slot.recState = "RECORDING";
        slot._activeLayer = 1;
      } else {
        slot.recState = "OVERDUBBING";
        slot._activeLayer = this._maxLayerInSlot(slot) + 1;
      }
      slot.updatedAt = nowIso();
    }

    _normalizeLiveSample(raw) {
      if (raw === null || raw === undefined || raw === false) return null;
      if (typeof raw === "number") {
        const midis = sanitizeMidis([raw]);
        return midis.length > 0 ? { midis, vel: 0.82 } : null;
      }
      if (Array.isArray(raw)) {
        const midis = sanitizeMidis(raw);
        return midis.length > 0 ? { midis, vel: 0.82 } : null;
      }
      if (typeof raw === "object") {
        if (raw.active === false) return null;
        const rawNotes =
          raw.midis !== undefined
            ? raw.midis
            : raw.midi !== undefined
              ? raw.midi
              : raw.notes;
        const midis = sanitizeMidis(rawNotes);
        if (midis.length === 0) return null;
        const v = Number(raw.vel ?? raw.velocity ?? raw.amp ?? 0.82);
        const vel = Math.round(clamp(Number.isFinite(v) ? v : 0.82, 0.05, 1.0) * 1000) / 1000;
        return { midis, vel };
      }
      return null;
    }

    auditionNote(instrument, midi, vel = 0.82, durationSec = 0.25) {
      if (!this.audioEngine || typeof this.audioEngine.triggerScheduledNote !== "function") {
        return false;
      }
      return this.audioEngine.triggerScheduledNote(instrument, midi, vel, durationSec);
    }

    /**
     * Live on-screen pad / keyboard trigger: auditions note(s) immediately and buffers
     * for the active/selected slot's next beat-quantized recording step.
     */
    triggerLivePad(midis, vel = 0.85, slotIndex = null, options = {}) {
      const cleanMidis = sanitizeMidis(midis);
      if (cleanMidis.length === 0) return false;
      const safeVel = Math.round(clamp(Number(vel) || 0.85, 0.05, 1.0) * 1000) / 1000;

      // Determine target slot: explicit slotIndex, or currently recording/armed slot, else slot 0
      let targetIdx =
        typeof slotIndex === "number" && slotIndex >= 0 && slotIndex < NUM_SLOTS ? slotIndex : -1;
      if (targetIdx < 0) {
        for (let i = 0; i < NUM_SLOTS; i++) {
          if (this.slots[i].recState === "RECORDING" || this.slots[i].recState === "OVERDUBBING") {
            targetIdx = i;
            break;
          }
        }
      }
      if (targetIdx < 0) {
        for (let i = 0; i < NUM_SLOTS; i++) {
          if (this.slots[i].recState === "ARMED") {
            targetIdx = i;
            break;
          }
        }
      }
      if (targetIdx < 0) targetIdx = 0;

      const slot = this.slots[targetIdx];
      const shouldAudition = options.audition !== false;
      if (shouldAudition && this.audioEngine && typeof this.audioEngine.triggerScheduledNote === "function") {
        const durSec = Math.max(0.08, slot.stepDiv * this._stepDurationSec() * 0.92);
        const polyScale = cleanMidis.length > 1 ? 1 / Math.pow(cleanMidis.length, 0.35) : 1;
        const effVel = clamp(safeVel * slot.volume * polyScale, 0.05, 1.0);
        for (let i = 0; i < cleanMidis.length; i++) {
          this.audioEngine.triggerScheduledNote(slot.instrument, cleanMidis[i], effVel, durSec);
        }
      }

      const replaceLatch = Boolean(options && options.replaceLatch);
      if (slot.recState === "RECORDING" || slot.recState === "OVERDUBBING" || slot.recState === "ARMED") {
        const prev = replaceLatch ? null : this._padLatch[targetIdx];
        const merged = prev ? sanitizeMidis(prev.midis.concat(cleanMidis)) : cleanMidis;
        const maxVel = prev ? Math.max(prev.vel, safeVel) : safeVel;
        this._padLatch[targetIdx] = {
          midis: merged,
          vel: maxVel,
          auditioned: shouldAudition,
          ts: typeof performance !== "undefined" && typeof performance.now === "function"
            ? performance.now()
            : Date.now(),
        };
      }
      if (!shouldAudition && this.isPlaying && this.liveRhythmSync && slot.recState !== "RECORDING" && slot.recState !== "OVERDUBBING") {
        const prevMon = replaceLatch ? null : this._liveMonitorLatch;
        const mergedMon = prevMon ? sanitizeMidis(prevMon.midis.concat(cleanMidis)) : cleanMidis;
        const maxMonVel = prevMon ? Math.max(prevMon.vel, safeVel) : safeVel;
        this._liveMonitorLatch = {
          midis: mergedMon,
          vel: maxMonVel,
          ts: typeof performance !== "undefined" && typeof performance.now === "function"
            ? performance.now()
            : Date.now(),
        };
      }
      return true;
    }

    toggleRecordSlot(slotIndex) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS) return null;
      const slot = this.slots[slotIndex];

      if (slot.recState === "RECORDING" || slot.recState === "OVERDUBBING") {
        slot.recState = "IDLE";
        slot._recordedSteps = 0;
        this._padLatch[slotIndex] = null;
        slot.updatedAt = nowIso();
        this._emitStateChange();
        this._emitCycleBoundary({
          reason: "record_done",
          slotIndex,
          slot: this._serializeSlot(slot, false),
        });
        return slot.recState;
      }

      if (slot.recState === "ARMED") {
        slot.recState = "IDLE";
        slot._recordedSteps = 0;
        this._padLatch[slotIndex] = null;
        const anyArmed = this.slots.some((s) => s.recState === "ARMED");
        if (this.isCountingIn && !anyArmed) {
          this.stop();
        } else {
          this._emitStateChange();
        }
        return slot.recState;
      }

      // Transition IDLE -> ARMED (cleanly close any other actively recording slot first)
      for (let i = 0; i < NUM_SLOTS; i++) {
        if (i === slotIndex) continue;
        const other = this.slots[i];
        if (other.recState === "RECORDING" || other.recState === "OVERDUBBING") {
          other.recState = "IDLE";
          other._recordedSteps = 0;
          other.updatedAt = nowIso();
          this._emitCycleBoundary({
            reason: "record_done",
            slotIndex: i,
            slot: this._serializeSlot(other, false),
          });
        } else if (other.recState === "ARMED") {
          other.recState = "IDLE";
        }
      }

      slot.recState = "ARMED";
      slot._recordedSteps = 0;
      this._padLatch[slotIndex] = null;

      if (!this.isPlaying) {
        // Start transport in loop mode with 4-beat count-in before Beat 1
        if (this.audioEngine && typeof this.audioEngine.unlock === "function") {
          this.audioEngine.unlock();
        }
        this.isPlaying = true;
        this.mode = "loop";
        this.isCountingIn = true;
        this.countInStep16 = 0;
        this.countInBeatsLeft = this.getStepsPerBar() / 4;
        this.globalStep16 = 0;
        this._startScheduler(true);
        this._emitStateChange();
      } else {
        if (this.mode === "song") {
          this.mode = "loop";
        }
        this._emitStateChange();
      }

      return slot.recState;
    }

    _processSingleTick(whenSec) {
      if (!this.isPlaying) return;
      const spb = this.getStepsPerBar();
      const beatsPerBar = spb / 4;

      // 1. Handle 1-bar count-in phase (16 ticks in 4/4, 12 ticks in 3/4)
      if (this.isCountingIn) {
        const ciStep = this.countInStep16;
        const beatsLeft = beatsPerBar - Math.floor(ciStep / 4);
        const beatChanged = this.countInBeatsLeft !== beatsLeft || ciStep === 0;
        this.countInBeatsLeft = beatsLeft;

        if (ciStep % 4 === 0 && this.audioEngine && typeof this.audioEngine.triggerBeatStep === "function") {
          this.audioEngine.triggerBeatStep(ciStep, "click", whenSec, null, null, null, 1.0);
        }

        // Beat-quantized live rehearsal monitoring during count-in (never writes to slot.events)
        const activeNotesCountIn = [[], [], [], [], [], []];
        if (this.liveRhythmSync) {
          const liveIdx = this._getActiveLiveSlotIndex();
          const liveSlot = this.slots[liveIdx];
          if (liveSlot) {
            const effDiv = Math.max(1, Math.min(liveSlot.stepDiv, spb));
            if ((ciStep % spb) % effDiv === 0) {
              let liveSample = null;
              if (typeof this.sampleLiveInput === "function") {
                liveSample = this._normalizeLiveSample(
                  this.sampleLiveInput({
                    slotIndex: liveIdx,
                    slot: this._serializeSlot(liveSlot, true),
                    step: ciStep,
                    globalStep16: 0,
                    isCountingIn: true,
                  })
                );
              }
              const monLatch = this._liveMonitorLatch;
              this._liveMonitorLatch = null;
              let midis = [];
              let vel = 0;
              if (liveSample) {
                midis = midis.concat(liveSample.midis);
                vel = Math.max(vel, liveSample.vel);
              }
              if (monLatch) {
                midis = midis.concat(monLatch.midis);
                vel = Math.max(vel, monLatch.vel);
              }
              const finalMidis = sanitizeMidis(midis);
              if (finalMidis.length > 0 && this.audioEngine && typeof this.audioEngine.triggerScheduledNote === "function") {
                const durSec = Math.max(0.06, effDiv * this._stepDurationSec() * 0.92);
                const polyScale = finalMidis.length > 1 ? 1 / Math.pow(finalMidis.length, 0.35) : 1;
                const accent = ciStep % spb === 0 ? 1.0 : 0.88;
                const effVel = clamp((vel || 0.82) * liveSlot.volume * polyScale * accent, 0.05, 1.0);
                for (let n = 0; n < finalMidis.length; n++) {
                  this.audioEngine.triggerScheduledNote(liveSlot.instrument, finalMidis[n], effVel, durSec, whenSec);
                }
                activeNotesCountIn[liveIdx] = finalMidis;
              }
            }
          }
        }

        if (typeof this.onStep === "function") {
          this.onStep({
            isPlaying: true,
            isCountingIn: true,
            countInBeatsLeft: beatsLeft,
            mode: this.mode,
            timeSig: this.timeSig,
            stepsPerBar: spb,
            globalStep16: 0,
            bar: 0,
            beat: Math.floor(ciStep / 4) + 1,
            stepInBar: ciStep,
            step1Based: ciStep + 1,
            currentSectionIndex: -1,
            sectionStep16: 0,
            slotSteps: [0, 0, 0, 0, 0, 0],
            activeNotesBySlot: activeNotesCountIn,
          });
        }

        this.countInStep16 += 1;
        if (this.countInStep16 >= spb) {
          // Count-in finished -> next tick is Beat 1 (globalStep16 = 0)
          this.isCountingIn = false;
          this.countInBeatsLeft = 0;
          this.globalStep16 = 0;
        }
        if (beatChanged) {
          this._emitStateChange();
        }
        return;
      }

      // 2. Active Song Section Resolution (if mode === "song")
      let activeSection = null;
      if (this.mode === "song" && this.sections.length > 0) {
        if (this.currentSectionIndex >= this.sections.length) {
          this._emitCycleBoundary({ reason: "song_complete" });
          this.stop();
          return;
        }
        activeSection = this.sections[this.currentSectionIndex];
      }

      const stepInBar = this.globalStep16 % spb;
      const isBeat1 = stepInBar === 0;
      let stateMutatedOnBeat1 = false;

      // 3. Beat-1 Phase-Locked Actions: Pending AI Hot-Swaps & ARMED -> RECORDING/OVERDUBBING
      if (isBeat1) {
        for (let i = 0; i < NUM_SLOTS; i++) {
          const slot = this.slots[i];
          if (slot._pendingHotSwap) {
            this._applySlotPayloadImmediate(slot, slot._pendingHotSwap, true);
            slot._pendingHotSwap = null;
            stateMutatedOnBeat1 = true;
          }
          if (slot.recState === "ARMED") {
            this._promoteSlotToRecordingOnBeat1(slot);
            stateMutatedOnBeat1 = true;
          }
        }
      }

      // 4. Trigger Beat Backing Track for this 16th step
      const activeBeatPattern =
        activeSection && activeSection.beatPattern ? activeSection.beatPattern : this.beatPattern;
      if (
        activeBeatPattern &&
        activeBeatPattern !== "off" &&
        this.audioEngine &&
        typeof this.audioEngine.triggerBeatStep === "function"
      ) {
        this.audioEngine.triggerBeatStep(
          stepInBar,
          activeBeatPattern,
          whenSec,
          null,
          null,
          null,
          this.beatVolume
        );
      }

      // 5. Quantized Live Capture + Per-Slot Playback + Beat-Locked Live Monitoring
      const anySolo = this.slots.some((s) => s.solo);
      const stepSec = this._stepDurationSec();
      const slotSteps = new Array(NUM_SLOTS);
      const activeNotesBySlot = new Array(NUM_SLOTS);
      const playedMidisBySlot = Array.from({ length: NUM_SLOTS }, () => new Set());
      const cycleCompletedEvents = [];
      let recordedThisTick = false;
      const activeLiveSlotIdx = this._getActiveLiveSlotIndex();

      for (let i = 0; i < NUM_SLOTS; i++) {
        const slot = this.slots[i];
        const slotTotalSteps = this.getSlotTotalSteps(slot);
        const timelineRefStep = activeSection ? this.sectionStep16 : this.globalStep16;
        const slotStep = timelineRefStep % slotTotalSteps;
        slotSteps[i] = slotStep;

        const alreadyAuditionedMidis = new Set();

        // 5a. Beat-Quantized Recording / Overdubbing Capture
        if (slot.recState === "RECORDING" || slot.recState === "OVERDUBBING") {
          const effDiv = Math.max(1, Math.min(slot.stepDiv, spb));
          if ((slotStep % spb) % effDiv === 0) {
            let liveSample = null;
            if (typeof this.sampleLiveInput === "function") {
              liveSample = this._normalizeLiveSample(
                this.sampleLiveInput({
                  slotIndex: i,
                  slot: this._serializeSlot(slot, true),
                  step: slotStep,
                  globalStep16: this.globalStep16,
                })
              );
            }
            const latched = this._padLatch[i];
            this._padLatch[i] = null;

            let combinedMidis = [];
            let combinedVel = 0;
            if (liveSample) {
              combinedMidis = combinedMidis.concat(liveSample.midis);
              combinedVel = Math.max(combinedVel, liveSample.vel);
            }
            if (latched) {
              combinedMidis = combinedMidis.concat(latched.midis);
              combinedVel = Math.max(combinedVel, latched.vel);
              if (latched.auditioned) {
                for (let m = 0; m < latched.midis.length; m++) {
                  alreadyAuditionedMidis.add(latched.midis[m]);
                }
              }
            }
            const finalMidis = sanitizeMidis(combinedMidis);
            if (finalMidis.length > 0) {
              const finalVel = Math.round(clamp(combinedVel || 0.82, 0.05, 1.0) * 1000) / 1000;
              this._upsertSlotEventOnLayer(slot, slotStep, finalMidis, finalVel, slot.stepDiv, slot._activeLayer);
              slot._layerAddedNotes = true;
              recordedThisTick = true;
              slot.updatedAt = nowIso();
            }
          }
        }

        // 5b. Audibility Check & Polyphonic Scheduled Note Playback
        const allowedBySection = !activeSection || activeSection.activeSlots[i] !== false;
        const isAudible = allowedBySection && !slot.muted && (!anySolo || slot.solo);
        const triggeredMidis = [];

        if (isAudible && slot.events.length > 0) {
          // Deduplicate MIDI pitches across stacked layers at slotStep (max vel & gateSteps)
          const pitchMap = new Map();
          for (let e = 0; e < slot.events.length; e++) {
            const ev = slot.events[e];
            if (ev.step !== slotStep) continue;
            for (let m = 0; m < ev.midis.length; m++) {
              const midi = ev.midis[m];
              const prev = pitchMap.get(midi);
              if (!prev) {
                pitchMap.set(midi, { vel: ev.vel, gateSteps: ev.gateSteps });
              } else {
                if (ev.vel > prev.vel) prev.vel = ev.vel;
                if (ev.gateSteps > prev.gateSteps) prev.gateSteps = ev.gateSteps;
              }
            }
          }

          if (pitchMap.size > 0) {
            const notes = Array.from(pitchMap.entries());
            const polyScale = notes.length > 1 ? 1 / Math.pow(notes.length, 0.35) : 1;
            for (let n = 0; n < notes.length; n++) {
              const midi = notes[n][0];
              const meta = notes[n][1];
              triggeredMidis.push(midi);
              playedMidisBySlot[i].add(midi);
              if (alreadyAuditionedMidis.has(midi)) continue;
              if (this.audioEngine && typeof this.audioEngine.triggerScheduledNote === "function") {
                const durSec = Math.max(0.06, (meta.gateSteps || slot.stepDiv) * stepSec * 0.92);
                const effVel = clamp(meta.vel * slot.volume * polyScale, 0.05, 1.0);
                this.audioEngine.triggerScheduledNote(slot.instrument, midi, effVel, durSec, whenSec);
              }
            }
          }
        }
        activeNotesBySlot[i] = triggeredMidis;

        // 5b-live. Beat-Quantized Live Monitoring while playing (IDLE / ARMED)
        if (
          i === activeLiveSlotIdx &&
          this.liveRhythmSync &&
          slot.recState !== "RECORDING" &&
          slot.recState !== "OVERDUBBING"
        ) {
          const effDiv = Math.max(1, Math.min(slot.stepDiv, spb));
          if ((slotStep % spb) % effDiv === 0) {
            let liveSample = null;
            if (typeof this.sampleLiveInput === "function") {
              liveSample = this._normalizeLiveSample(
                this.sampleLiveInput({
                  slotIndex: i,
                  slot: this._serializeSlot(slot, true),
                  step: slotStep,
                  globalStep16: this.globalStep16,
                  isLiveMonitor: true,
                })
              );
            }
            const monLatch = this._liveMonitorLatch;
            this._liveMonitorLatch = null;
            let monMidis = [];
            let monVel = 0;
            if (liveSample) {
              monMidis = monMidis.concat(liveSample.midis);
              monVel = Math.max(monVel, liveSample.vel);
            }
            if (monLatch) {
              monMidis = monMidis.concat(monLatch.midis);
              monVel = Math.max(monVel, monLatch.vel);
            }
            const finalMonMidis = sanitizeMidis(monMidis);
            if (finalMonMidis.length > 0) {
              const durSec = Math.max(0.06, effDiv * stepSec * 0.92);
              const polyScale = finalMonMidis.length > 1 ? 1 / Math.pow(finalMonMidis.length, 0.35) : 1;
              const accent = stepInBar === 0 ? 1.0 : 0.88;
              const effVel = clamp((monVel || 0.82) * slot.volume * polyScale * accent, 0.05, 1.0);
              for (let n = 0; n < finalMonMidis.length; n++) {
                const midi = finalMonMidis[n];
                if (!triggeredMidis.includes(midi)) triggeredMidis.push(midi);
                if (playedMidisBySlot[i].has(midi)) continue;
                if (this.audioEngine && typeof this.audioEngine.triggerScheduledNote === "function") {
                  this.audioEngine.triggerScheduledNote(slot.instrument, midi, effVel, durSec, whenSec);
                }
              }
            }
          }
        }

        // 5c. Recording / Overdubbing Cycle Boundary Advancement
        if (slot.recState === "RECORDING" || slot.recState === "OVERDUBBING") {
          slot._recordedSteps += 1;
          if (slot._recordedSteps >= slotTotalSteps) {
            if (slot.recState === "RECORDING") {
              slot.recState = "IDLE";
              slot._recordedSteps = 0;
              slot.updatedAt = nowIso();
              stateMutatedOnBeat1 = true;
              cycleCompletedEvents.push({
                reason: "record_cycle_complete",
                slotIndex: i,
                slot: this._serializeSlot(slot, false),
              });
            } else {
              // OVERDUBBING cycle boundary: advance layer if notes were recorded, emit boundary for Auto-Evolve
              slot._recordedSteps = 0;
              if (slot._layerAddedNotes) {
                this._pushUndoSnapshot(slot);
                slot._activeLayer = this._maxLayerInSlot(slot) + 1;
                slot._layerAddedNotes = false;
              }
              cycleCompletedEvents.push({
                reason: "overdub_cycle_complete",
                slotIndex: i,
                slot: this._serializeSlot(slot, false),
              });
            }
          }
        }
      }

      // 6. Emit Step Telemetry to UI
      const currentBar = Math.floor(this.globalStep16 / spb) + 1;
      const currentBeat = Math.floor(stepInBar / 4) + 1;
      if (typeof this.onStep === "function") {
        this.onStep({
          isPlaying: this.isPlaying,
          isCountingIn: false,
          countInBeatsLeft: 0,
          mode: this.mode,
          timeSig: this.timeSig,
          stepsPerBar: spb,
          globalStep16: this.globalStep16,
          bar: currentBar,
          beat: currentBeat,
          stepInBar,
          step1Based: stepInBar + 1,
          currentSectionIndex: activeSection ? this.currentSectionIndex : -1,
          sectionStep16: activeSection ? this.sectionStep16 : 0,
          slotSteps,
          activeNotesBySlot,
        });
      }

      // 7. Advance Master & Section Step Counters
      this.globalStep16 += 1;
      if (activeSection) {
        this.sectionStep16 += 1;
        const secTotalSteps = clamp(Number(activeSection.bars) || 2, 1, 32) * spb;
        if (this.sectionStep16 >= secTotalSteps) {
          this.currentSectionIndex += 1;
          this.sectionStep16 = 0;
          stateMutatedOnBeat1 = true;
          if (this.currentSectionIndex >= this.sections.length) {
            this._emitCycleBoundary({ reason: "song_complete" });
            this.stop();
            return;
          }
        }
      } else {
        const cycleSteps = this.getLoopCycleBars() * spb;
        if (this.globalStep16 > 0 && this.globalStep16 % cycleSteps === 0) {
          cycleCompletedEvents.push({
            reason: "loop_cycle_complete",
            slotIndex: -1,
          });
        }
      }

      if (stateMutatedOnBeat1 || recordedThisTick) {
        this._emitStateChange();
      }
      for (let c = 0; c < cycleCompletedEvents.length; c++) {
        this._emitCycleBoundary(cycleCompletedEvents[c]);
      }
    }

    _upsertSlotEventOnLayer(slot, step, midis, vel, gateSteps, layer) {
      for (let i = 0; i < slot.events.length; i++) {
        const ev = slot.events[i];
        if (ev.step === step && ev.layer === layer) {
          ev.midis = sanitizeMidis(ev.midis.concat(midis));
          ev.vel = Math.max(ev.vel, vel);
          ev.gateSteps = Math.max(ev.gateSteps, gateSteps);
          return;
        }
      }
      slot.events.push({
        step,
        midis,
        vel,
        gateSteps: clamp(gateSteps, GATE_STEPS_RANGE[0], GATE_STEPS_RANGE[1]),
        layer: Math.max(1, layer),
      });
      slot.events.sort((a, b) => (a.step !== b.step ? a.step - b.step : a.layer - b.layer));
    }

    // ---- Slot Editing, Undo, Clear & Hot-Swap ----

    updateSlotMeta(slotIndex, patch = {}) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS || !patch || typeof patch !== "object") {
        return null;
      }
      const slot = this.slots[slotIndex];

      if (typeof patch.name === "string" && patch.name.trim()) {
        slot.name = patch.name.trim().slice(0, 48);
      }
      if (patch.role === "player" || patch.role === "ai") {
        slot.role = patch.role;
      }
      if (
        typeof patch.aiRole === "string" &&
        ["bass", "chords", "counter_melody", "arpeggio", "full_arrange"].includes(patch.aiRole)
      ) {
        slot.aiRole = patch.aiRole;
      }
      if (typeof patch.instrument === "string" && INSTRUMENTS.includes(patch.instrument)) {
        slot.instrument = patch.instrument;
      }
      if (patch.quantize && QUANTIZE_TO_STEP_DIV[patch.quantize]) {
        slot.quantize = patch.quantize;
        slot.stepDiv = QUANTIZE_TO_STEP_DIV[patch.quantize];
      } else if (patch.stepDiv && STEP_DIV_TO_QUANTIZE[patch.stepDiv]) {
        slot.stepDiv = Number(patch.stepDiv);
        slot.quantize = STEP_DIV_TO_QUANTIZE[slot.stepDiv];
      }
      if (patch.bars !== undefined) {
        const b = Number(patch.bars);
        if (BAR_CHOICES.includes(b) && b !== slot.bars) {
          slot.bars = b;
          const maxSteps = this.getSlotTotalSteps(slot);
          if (slot.events.some((ev) => ev.step >= maxSteps)) {
            this._pushUndoSnapshot(slot);
            slot.events = slot.events.filter((ev) => ev.step < maxSteps);
          }
        }
      }
      if (patch.customSteps !== undefined) {
        const rawCs = patch.customSteps;
        const nextCs =
          rawCs === null || rawCs === "" || Number(rawCs) === 0
            ? null
            : Number.isFinite(Number(rawCs)) && Number(rawCs) > 0
              ? clamp(Math.round(Number(rawCs)), CUSTOM_STEPS_RANGE[0], CUSTOM_STEPS_RANGE[1])
              : slot.customSteps;
        if (nextCs !== slot.customSteps) {
          slot.customSteps = nextCs;
          const maxSteps = this.getSlotTotalSteps(slot);
          if (slot.events.some((ev) => ev.step >= maxSteps)) {
            this._pushUndoSnapshot(slot);
            slot.events = slot.events.filter((ev) => ev.step < maxSteps);
          }
        }
      }
      if (typeof patch.volume === "number" && Number.isFinite(patch.volume)) {
        slot.volume = clamp(patch.volume, 0, 1);
      }
      if (typeof patch.muted === "boolean") {
        slot.muted = patch.muted;
      }
      if (typeof patch.solo === "boolean") {
        slot.solo = patch.solo;
      }
      if (Array.isArray(patch.tags)) {
        slot.tags = patch.tags.map((t) => String(t)).slice(0, 8);
      }

      slot.updatedAt = nowIso();
      this._emitStateChange();
      return this._serializeSlot(slot, true);
    }

    toggleMuteSlot(slotIndex) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS) return null;
      return this.updateSlotMeta(slotIndex, { muted: !this.slots[slotIndex].muted });
    }

    toggleSoloSlot(slotIndex) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS) return null;
      return this.updateSlotMeta(slotIndex, { solo: !this.slots[slotIndex].solo });
    }

    toggleStepCell(slotIndex, step, midi, vel = 0.82, gateSteps = null) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS) return null;
      const slot = this.slots[slotIndex];
      const maxSteps = this.getSlotTotalSteps(slot);
      const s = Math.floor(Number(step));
      const m = Math.round(Number(midi));
      if (!Number.isFinite(s) || s < 0 || s >= maxSteps) return null;
      if (!Number.isFinite(m) || m < 24 || m > 108) return null;

      this._pushUndoSnapshot(slot);

      // Check if midi already exists at this step across any layer
      let foundIdx = -1;
      for (let i = slot.events.length - 1; i >= 0; i--) {
        if (slot.events[i].step === s && slot.events[i].midis.includes(m)) {
          foundIdx = i;
          break;
        }
      }

      if (foundIdx >= 0) {
        const ev = slot.events[foundIdx];
        ev.midis = ev.midis.filter((x) => x !== m);
        if (ev.midis.length === 0) {
          slot.events.splice(foundIdx, 1);
        }
        slot.updatedAt = nowIso();
        this._emitStateChange();
        return { added: false, step: s, midi: m };
      }

      const safeVel = Math.round(clamp(Number(vel) || 0.82, 0.05, 1.0) * 1000) / 1000;
      const effGate =
        gateSteps !== null &&
        gateSteps !== undefined &&
        Number.isFinite(Number(gateSteps)) &&
        Number(gateSteps) >= 1
          ? clamp(Math.round(Number(gateSteps)), GATE_STEPS_RANGE[0], GATE_STEPS_RANGE[1])
          : slot.stepDiv;
      const topLayer = Math.max(1, this._maxLayerInSlot(slot));
      this._upsertSlotEventOnLayer(slot, s, [m], safeVel, effGate, topLayer);

      // Immediate musical audition on step-cell toggle on
      if (this.audioEngine && typeof this.audioEngine.triggerScheduledNote === "function") {
        const durSec = Math.max(0.08, effGate * this._stepDurationSec() * 0.92);
        this.audioEngine.triggerScheduledNote(
          slot.instrument,
          m,
          clamp(safeVel * slot.volume, 0.05, 1.0),
          durSec
        );
      }

      slot.updatedAt = nowIso();
      this._emitStateChange();
      return { added: true, step: s, midi: m, gateSteps: effGate };
    }

    undoSlot(slotIndex) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS) return false;
      const slot = this.slots[slotIndex];

      if (slot._undoStack.length > 0) {
        slot.events = slot._undoStack.pop();
        slot._activeLayer = Math.max(1, this._maxLayerInSlot(slot) + (slot.recState === "OVERDUBBING" ? 1 : 0));
        slot.updatedAt = nowIso();
        this._emitStateChange();
        return true;
      }

      // Fallback when loaded from JSON without undo history: strip highest overdub layer
      if (slot.events.length > 0) {
        const maxLayer = this._maxLayerInSlot(slot);
        slot.events = slot.events.filter((ev) => ev.layer < maxLayer);
        slot._activeLayer = Math.max(1, this._maxLayerInSlot(slot));
        slot.updatedAt = nowIso();
        this._emitStateChange();
        return true;
      }

      return false;
    }

    clearSlot(slotIndex) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS) return false;
      const slot = this.slots[slotIndex];
      if (slot.events.length > 0) {
        this._pushUndoSnapshot(slot);
      }
      slot.events = [];
      slot._pendingHotSwap = null;
      slot._activeLayer = 1;
      slot._recordedSteps = 0;
      slot._layerAddedNotes = false;
      if (slot.recState !== "IDLE") {
        slot.recState = "IDLE";
      }
      slot.updatedAt = nowIso();
      this._emitStateChange();
      return true;
    }

    _applySlotPayloadImmediate(slot, loopData, pushUndo = true) {
      if (!loopData || typeof loopData !== "object") return;
      if (pushUndo && (slot.events.length > 0 || (Array.isArray(loopData.events) && loopData.events.length > 0))) {
        this._pushUndoSnapshot(slot);
      }
      if (typeof loopData.id === "string" && loopData.id.trim()) {
        slot.id = loopData.id.trim();
      }
      if (typeof loopData.name === "string" && loopData.name.trim()) {
        slot.name = loopData.name.trim().slice(0, 48);
      }
      if (loopData.role === "player" || loopData.role === "ai") {
        slot.role = loopData.role;
      }
      if (
        typeof loopData.aiRole === "string" &&
        ["bass", "chords", "counter_melody", "arpeggio", "full_arrange"].includes(loopData.aiRole)
      ) {
        slot.aiRole = loopData.aiRole;
      }
      if (typeof loopData.instrument === "string" && INSTRUMENTS.includes(loopData.instrument)) {
        slot.instrument = loopData.instrument;
      }
      const nextBars = BAR_CHOICES.includes(Number(loopData.bars)) ? Number(loopData.bars) : slot.bars;
      slot.bars = nextBars;

      if (loopData.customSteps !== undefined) {
        const rawCs = loopData.customSteps;
        slot.customSteps =
          rawCs === null || rawCs === "" || Number(rawCs) === 0
            ? null
            : Number.isFinite(Number(rawCs)) && Number(rawCs) > 0
              ? clamp(Math.round(Number(rawCs)), CUSTOM_STEPS_RANGE[0], CUSTOM_STEPS_RANGE[1])
              : slot.customSteps;
      }

      if (loopData.quantize && QUANTIZE_TO_STEP_DIV[loopData.quantize]) {
        slot.quantize = loopData.quantize;
        slot.stepDiv = QUANTIZE_TO_STEP_DIV[loopData.quantize];
      } else if (loopData.stepDiv && STEP_DIV_TO_QUANTIZE[loopData.stepDiv]) {
        slot.stepDiv = Number(loopData.stepDiv);
        slot.quantize = STEP_DIV_TO_QUANTIZE[slot.stepDiv];
      }

      if (typeof loopData.volume === "number" && Number.isFinite(loopData.volume)) {
        slot.volume = clamp(loopData.volume, 0, 1);
      }
      if (typeof loopData.muted === "boolean") {
        slot.muted = loopData.muted;
      }
      if (typeof loopData.solo === "boolean") {
        slot.solo = loopData.solo;
      }
      if (Array.isArray(loopData.tags)) {
        slot.tags = loopData.tags.map((t) => String(t)).slice(0, 8);
      }
      if (Array.isArray(loopData.events)) {
        slot.events = normalizeStepEvents(
          loopData.events,
          slot.bars,
          slot.stepDiv,
          this.getStepsPerBar(),
          slot.customSteps
        );
      }
      slot._activeLayer = Math.max(1, this._maxLayerInSlot(slot));
      slot.updatedAt = nowIso();
    }

    loadSlotData(slotIndex, loopData, options = {}) {
      if (slotIndex < 0 || slotIndex >= NUM_SLOTS || !loopData || typeof loopData !== "object") {
        return null;
      }
      const slot = this.slots[slotIndex];
      const quantizeToNextBar = Boolean(options && options.quantizeToNextBar);
      const spb = this.getStepsPerBar();

      if (quantizeToNextBar && this.isPlaying && !this.isCountingIn && this.globalStep16 % spb !== 0) {
        slot._pendingHotSwap = Object.assign({}, loopData, {
          events: Array.isArray(loopData.events) ? cloneEvents(loopData.events) : undefined,
        });
        this._emitStateChange();
        return this._serializeSlot(slot, true);
      }

      slot._pendingHotSwap = null;
      this._applySlotPayloadImmediate(slot, loopData, true);
      this._emitStateChange();
      return this._serializeSlot(slot, true);
    }

    // ---- Song Arranger Sections ----

    _normalizeSection(raw, indexFallback = 0) {
      const src = typeof raw === "string" ? { name: raw } : (raw && typeof raw === "object" ? raw : {});
      const name =
        typeof src.name === "string" && src.name.trim()
          ? src.name.trim().slice(0, 32)
          : SECTION_PRESETS[indexFallback % SECTION_PRESETS.length];
      const bars = clamp(Math.round(Number(src.bars) || 2), 1, 16);
      const beatPattern =
        typeof src.beatPattern === "string" && (BEAT_PATTERNS.includes(src.beatPattern) || src.beatPattern === "groove")
          ? src.beatPattern
          : this.beatPattern;

      let activeSlots = [true, true, true, true, true, true];
      if (Array.isArray(src.activeSlots)) {
        activeSlots = [];
        for (let i = 0; i < NUM_SLOTS; i++) {
          activeSlots.push(i < src.activeSlots.length ? Boolean(src.activeSlots[i]) : false);
        }
      } else if (name === "Intro") {
        activeSlots = [true, false, false, false, true, false];
      } else if (name === "Outro") {
        activeSlots = [false, true, false, false, true, false];
      }

      const id =
        typeof src.id === "string" && src.id.trim()
          ? src.id.trim()
          : "sec_" + (indexFallback + 1) + "_" + Math.random().toString(36).slice(2, 6);

      return { id, name, bars, beatPattern, activeSlots };
    }

    getSections() {
      return this.sections.map((sec) => ({
        id: sec.id,
        name: sec.name,
        bars: sec.bars,
        beatPattern: sec.beatPattern,
        activeSlots: sec.activeSlots.slice(),
      }));
    }

    setSections(sections) {
      if (!Array.isArray(sections)) return this.getSections();
      this.sections = sections.map((s, idx) => this._normalizeSection(s, idx));
      if (this.currentSectionIndex >= this.sections.length) {
        this.currentSectionIndex = Math.max(0, this.sections.length - 1);
      }
      this._emitStateChange();
      return this.getSections();
    }

    addSection(preset = "Verse") {
      const next = this._normalizeSection(preset, this.sections.length);
      this.sections.push(next);
      this._emitStateChange();
      return Object.assign({}, next, { activeSlots: next.activeSlots.slice() });
    }

    updateSection(secIndex, patch = {}) {
      if (secIndex < 0 || secIndex >= this.sections.length || !patch || typeof patch !== "object") {
        return null;
      }
      const cur = this.sections[secIndex];
      const merged = {
        id: cur.id,
        name: patch.name !== undefined ? patch.name : cur.name,
        bars: patch.bars !== undefined ? patch.bars : cur.bars,
        beatPattern: patch.beatPattern !== undefined ? patch.beatPattern : cur.beatPattern,
        activeSlots: patch.activeSlots !== undefined ? patch.activeSlots : cur.activeSlots,
      };
      this.sections[secIndex] = this._normalizeSection(merged, secIndex);
      this._emitStateChange();
      return Object.assign({}, this.sections[secIndex], {
        activeSlots: this.sections[secIndex].activeSlots.slice(),
      });
    }

    removeSection(secIndex) {
      if (secIndex < 0 || secIndex >= this.sections.length) return false;
      this.sections.splice(secIndex, 1);
      if (this.currentSectionIndex >= this.sections.length) {
        this.currentSectionIndex = Math.max(0, this.sections.length - 1);
      }
      this._emitStateChange();
      return true;
    }

    moveSection(secIndex, dir) {
      if (secIndex < 0 || secIndex >= this.sections.length) return false;
      const delta = dir === "up" || dir === -1 ? -1 : dir === "down" || dir === 1 ? 1 : 0;
      if (delta === 0) return false;
      const targetIdx = secIndex + delta;
      if (targetIdx < 0 || targetIdx >= this.sections.length) return false;
      const tmp = this.sections[secIndex];
      this.sections[secIndex] = this.sections[targetIdx];
      this.sections[targetIdx] = tmp;
      this._emitStateChange();
      return true;
    }

    // ---- Project Serialization & Offline 16-Bit WAV Export ----

    toProjectJson(meta = {}) {
      const m = meta && typeof meta === "object" ? meta : {};
      if (typeof m.id === "string" && m.id.trim()) this.projectId = m.id.trim();
      if (typeof m.name === "string" && m.name.trim()) this.projectName = m.name.trim().slice(0, 80);
      if (typeof m.scale === "string" && m.scale.trim()) this.scale = m.scale.trim();
      if (TIME_SIGS.includes(m.timeSig)) this.timeSig = m.timeSig;
      if (typeof m.autoEvolve === "boolean") this.autoEvolve = m.autoEvolve;
      this.updatedAt = nowIso();

      return {
        id: this.projectId,
        name: this.projectName,
        bpm: this.bpm,
        timeSig: this.timeSig,
        beatPattern: this.beatPattern,
        scale: this.scale,
        autoEvolve: this.autoEvolve,
        slots: this.slots.map((s) => this._serializeSlot(s, false)),
        sections: this.getSections(),
        createdAt: this.createdAt,
        updatedAt: this.updatedAt,
      };
    }

    loadProjectJson(project) {
      if (!project || typeof project !== "object") return false;
      if (this.isPlaying) {
        this.stop();
      }
      if (typeof project.id === "string" && project.id.trim()) {
        this.projectId = project.id.trim();
      }
      if (typeof project.name === "string" && project.name.trim()) {
        this.projectName = project.name.trim().slice(0, 80);
      }
      if (project.bpm !== undefined) {
        const n = Number(project.bpm);
        if (Number.isFinite(n)) {
          this.bpm = Math.round(clamp(n, BPM_RANGE[0], BPM_RANGE[1]));
        }
      }
      this.timeSig = TIME_SIGS.includes(project.timeSig) ? project.timeSig : "4/4";
      if (
        typeof project.beatPattern === "string" &&
        (BEAT_PATTERNS.includes(project.beatPattern) || project.beatPattern === "groove")
      ) {
        this.beatPattern = project.beatPattern;
      }
      if (typeof project.scale === "string" && project.scale.trim()) {
        this.scale = project.scale.trim();
      }
      if (typeof project.autoEvolve === "boolean") {
        this.autoEvolve = project.autoEvolve;
      }
      if (typeof project.createdAt === "string" && project.createdAt.trim()) {
        this.createdAt = project.createdAt.trim();
      }

      for (let i = 0; i < NUM_SLOTS; i++) {
        this.slots[i] = this._createDefaultSlot(i);
        if (Array.isArray(project.slots) && project.slots[i]) {
          this._applySlotPayloadImmediate(this.slots[i], project.slots[i], false);
          this.slots[i]._undoStack = [];
        }
      }

      if (Array.isArray(project.sections)) {
        this.sections = project.sections.map((s, idx) => this._normalizeSection(s, idx));
      }

      this._emitStateChange();
      return true;
    }

    async renderWavBlob(options = {}) {
      const mode = options && options.mode === "loop" ? "loop" : "song";
      const spb = this.getStepsPerBar();
      const anySolo = this.slots.some((s) => s.solo);
      const stepEvents = [];
      const beatSteps = [];
      let totalSteps = 0;

      const collectSlotEventsInWindow = (slot, windowStartStep, windowLenSteps) => {
        if (!slot || slot.events.length === 0) return;
        const slotLen = this.getSlotTotalSteps(slot);
        for (let localStep = 0; localStep < windowLenSteps; localStep++) {
          const slotStep = localStep % slotLen;
          const pitchMap = new Map();
          for (let e = 0; e < slot.events.length; e++) {
            const ev = slot.events[e];
            if (ev.step !== slotStep) continue;
            for (let m = 0; m < ev.midis.length; m++) {
              const midi = ev.midis[m];
              const prev = pitchMap.get(midi);
              if (!prev) {
                pitchMap.set(midi, { vel: ev.vel, gateSteps: ev.gateSteps });
              } else {
                if (ev.vel > prev.vel) prev.vel = ev.vel;
                if (ev.gateSteps > prev.gateSteps) prev.gateSteps = ev.gateSteps;
              }
            }
          }
          if (pitchMap.size > 0) {
            const midis = [];
            let maxVel = 0.05;
            let maxGate = slot.stepDiv;
            pitchMap.forEach((meta, midi) => {
              midis.push(midi);
              if (meta.vel > maxVel) maxVel = meta.vel;
              if (meta.gateSteps > maxGate) maxGate = meta.gateSteps;
            });
            stepEvents.push({
              step: windowStartStep + localStep,
              instrument: slot.instrument,
              midis,
              vel: maxVel,
              gateSteps: maxGate,
              volume: slot.volume,
            });
          }
        }
      };

      if (mode === "song" && this.sections.length > 0) {
        let cursorStep = 0;
        for (let sIdx = 0; sIdx < this.sections.length; sIdx++) {
          const sec = this.sections[sIdx];
          const secSteps = clamp(Number(sec.bars) || 2, 1, 32) * spb;
          const pat = sec.beatPattern || this.beatPattern;
          if (pat && pat !== "off") {
            for (let k = 0; k < secSteps; k++) {
              beatSteps.push({
                step: cursorStep + k,
                step16: k % spb,
                pattern: pat,
                gainScale: this.beatVolume,
              });
            }
          }
          for (let i = 0; i < NUM_SLOTS; i++) {
            const slot = this.slots[i];
            const activeInSec = sec.activeSlots[i] !== false;
            const audible = activeInSec && !slot.muted && (!anySolo || slot.solo);
            if (audible) {
              collectSlotEventsInWindow(slot, cursorStep, secSteps);
            }
          }
          cursorStep += secSteps;
        }
        totalSteps = Math.max(spb, cursorStep);
      } else {
        const loopBars = this.getLoopCycleBars();
        totalSteps = loopBars * spb;
        if (this.beatPattern && this.beatPattern !== "off") {
          for (let k = 0; k < totalSteps; k++) {
            beatSteps.push({
              step: k,
              step16: k % spb,
              pattern: this.beatPattern,
              gainScale: this.beatVolume,
            });
          }
        }
        for (let i = 0; i < NUM_SLOTS; i++) {
          const slot = this.slots[i];
          const audible = !slot.muted && (!anySolo || slot.solo);
          if (audible) {
            collectSlotEventsInWindow(slot, 0, totalSteps);
          }
        }
      }

      const engine =
        this.audioEngine ||
        (global.PrismAudioEngine ? new global.PrismAudioEngine() : null);
      if (!engine || typeof engine.renderOfflineGraph !== "function") {
        throw new Error("PrismAudioEngine.renderOfflineGraph is unavailable");
      }

      return engine.renderOfflineGraph({
        bpm: this.bpm,
        totalSteps,
        stepEvents,
        beatSteps,
        sampleRate: options.sampleRate || 44100,
        tailSec: typeof options.tailSec === "number" ? options.tailSec : 1.6,
        OfflineAudioContextClass: options.OfflineAudioContextClass || null,
      });
    }
  }

  PrismLoopEngine.BEAT_PATTERNS = BEAT_PATTERNS.slice();
  PrismLoopEngine.INSTRUMENTS = INSTRUMENTS.slice();
  PrismLoopEngine.QUANTIZE_TO_STEP_DIV = Object.assign({}, QUANTIZE_TO_STEP_DIV);
  PrismLoopEngine.BAR_CHOICES = BAR_CHOICES.slice();
  PrismLoopEngine.BPM_RANGE = BPM_RANGE.slice();
  PrismLoopEngine.BPM_PRESETS = BPM_PRESETS.slice();
  PrismLoopEngine.SECTION_PRESETS = SECTION_PRESETS.slice();

  global.PrismLoopEngine = PrismLoopEngine;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismLoopEngine;
  }
})(typeof window !== "undefined" ? window : globalThis);
