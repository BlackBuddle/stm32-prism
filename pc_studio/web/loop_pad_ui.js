/* PRISM Studio 5th Tab — LOOP PAD Slim Coordinator
 * Orchestrates PrismLoopEngine, PrismLoopStageView, PrismLoopGridView, PrismLoopIOPanels,
 * 6-track loop slot rack, 12-pad playable scale strip, ultrasonic sensor ribbon, and tab lifecycle.
 * Consumes window.PrismCatalog as Single Source of Truth (AUD-01, AUD-12..17).
 */
(function (global) {
  "use strict";

  // Home-row A..L + U..O for 12 scale trigger pads
  const PAD_KEYS = ["A", "S", "D", "F", "G", "H", "J", "K", "L", "U", "I", "O"];

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function getCatalog() {
    return global.PrismCatalog || {};
  }

  function getInstrumentCategories() {
    const cat = getCatalog();
    return Array.isArray(cat.INSTRUMENT_CATEGORIES) && cat.INSTRUMENT_CATEGORIES.length
      ? cat.INSTRUMENT_CATEGORIES
      : [
          { id: "drum", label: "DRUM", groupLabel: "DRUMS & PERC" },
          { id: "club", label: "CLUB", groupLabel: "CLUB & EDM" },
          { id: "bass", label: "BASS", groupLabel: "BASS & GROOVE" },
          { id: "melodic", label: "MELODIC", groupLabel: "MELODIC & RETRO" },
          { id: "carol", label: "CAROL", groupLabel: "CAROL & HOLIDAY" },
        ];
  }

  function getInstruments() {
    const cat = getCatalog();
    return Array.isArray(cat.INSTRUMENTS) ? cat.INSTRUMENTS : [];
  }

  function getInstrumentCategory(instId) {
    const cat = getCatalog();
    if (typeof cat.getInstrumentCategory === "function") {
      return cat.getInstrumentCategory(instId);
    }
    const found = getInstruments().find((x) => x.id === instId);
    return found ? found.category : "melodic";
  }

  function getBarChoices() {
    const cat = getCatalog();
    return Array.isArray(cat.BAR_CHOICES) && cat.BAR_CHOICES.length ? cat.BAR_CHOICES : [1, 2, 4, 8];
  }

  function getQuantizeChoices() {
    const cat = getCatalog();
    return Array.isArray(cat.QUANTIZE_CHOICES) && cat.QUANTIZE_CHOICES.length
      ? cat.QUANTIZE_CHOICES
      : ["1/1", "3/4", "1/2", "3/8", "1/4", "3/16", "1/8", "1/16"];
  }

  function getQuantizeLabels() {
    const cat = getCatalog();
    return cat.QUANTIZE_LABELS || {
      "1/1": "1/1 (온음표)",
      "3/4": "3/4 (점2분)",
      "1/2": "1/2",
      "3/8": "3/8 (점4분)",
      "1/4": "1/4",
      "3/16": "3/16 (점8분)",
      "1/8": "1/8",
      "1/16": "1/16",
    };
  }

  function getQuantizeToStepDiv() {
    const cat = getCatalog();
    return cat.QUANTIZE_TO_STEP_DIV || {
      "1/1": 16,
      "3/4": 12,
      "1/2": 8,
      "3/8": 6,
      "1/4": 4,
      "3/16": 3,
      "1/8": 2,
      "1/16": 1,
    };
  }

  function getBeatPatterns() {
    const cat = getCatalog();
    return Array.isArray(cat.BEAT_PATTERNS) && cat.BEAT_PATTERNS.length
      ? cat.BEAT_PATTERNS
      : [
          { id: "off", label: "OFF" },
          { id: "click", label: "CLICK" },
          { id: "lofi", label: "LO-FI" },
          { id: "house", label: "HOUSE" },
          { id: "trap", label: "TRAP" },
          { id: "bossa", label: "BOSSA" },
          { id: "breakbeat", label: "BREAKBEAT" },
          { id: "carol_jingle", label: "CAROL JINGLE (4/4)" },
          { id: "carol_waltz", label: "CAROL WALTZ (3/4)" },
        ];
  }

  function getScales() {
    const cat = getCatalog();
    if (cat.SCALES && typeof cat.SCALES === "object") return cat.SCALES;
    return {
      c_major: { label: "C장조", rootPc: 0, intervals: [0, 2, 4, 5, 7, 9, 11], pitchClasses: [0, 2, 4, 5, 7, 9, 11] },
      pentatonic: { label: "펜타토닉", rootPc: 0, intervals: [0, 2, 4, 7, 9], pitchClasses: [0, 2, 4, 7, 9] },
      minor: { label: "C단조", rootPc: 0, intervals: [0, 2, 3, 5, 7, 8, 10], pitchClasses: [0, 2, 3, 5, 7, 8, 10] },
      a_minor: { label: "A단조", rootPc: 9, intervals: [0, 2, 3, 5, 7, 8, 10], pitchClasses: [9, 11, 0, 2, 4, 5, 7] },
      dorian: { label: "도리안", rootPc: 0, intervals: [0, 2, 3, 5, 7, 9, 10], pitchClasses: [0, 2, 3, 5, 7, 9, 10] },
      chromatic: { label: "반음계", rootPc: 0, intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], pitchClasses: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    };
  }

  function getScaleDef(scaleKey) {
    const scales = getScales();
    return scales[scaleKey] || scales.c_major || { label: "C장조", rootPc: 0, intervals: [0, 2, 4, 5, 7, 9, 11] };
  }

  function midiToName(midi) {
    const cat = getCatalog();
    if (typeof cat.midiToName === "function") return cat.midiToName(midi);
    const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    const m = clamp(Math.round(midi), 0, 127);
    return names[m % 12] + (Math.floor(m / 12) - 1);
  }

  // AUD-15: respects scale.rootPc offset (e.g. a_minor rootPc=9 with natural minor intervals)
  function buildScaleMidis(scaleKey, octave) {
    const sc = getScaleDef(scaleKey);
    const ivs = Array.isArray(sc.intervals) && sc.intervals.length ? sc.intervals : [0, 2, 4, 5, 7, 9, 11];
    const rootPc = ((Number(sc.rootPc) || 0) % 12 + 12) % 12;
    const baseMidi = (clamp(Number(octave) || 4, 1, 7) + 1) * 12 + rootPc;
    const out = [];
    for (let i = 0; i < 12; i++) {
      const deg = i % ivs.length;
      const octShift = Math.floor(i / ivs.length);
      out.push(clamp(baseMidi + octShift * 12 + ivs[deg], 24, 108));
    }
    return out;
  }

  function snapHzToScaleMidi(hz, scaleKey) {
    if (!hz || hz <= 30) return null;
    const rawMidi = clamp(69 + 12 * Math.log2(hz / 440), 24, 108);
    const sc = getScaleDef(scaleKey);
    const rootPc = ((Number(sc.rootPc) || 0) % 12 + 12) % 12;
    const allowedList = Array.isArray(sc.pitchClasses) && sc.pitchClasses.length
      ? sc.pitchClasses.map((v) => ((v % 12) + 12) % 12)
      : (sc.intervals || [0, 2, 4, 5, 7, 9, 11]).map((v) => (((rootPc + v) % 12) + 12) % 12);
    const allowed = new Set(allowedList);
    let bestMidi = Math.round(rawMidi);
    let bestDist = 999;
    const lo = Math.max(24, Math.floor(rawMidi) - 6);
    const hi = Math.min(108, Math.ceil(rawMidi) + 6);
    for (let m = lo; m <= hi; m++) {
      if (allowed.has(((m % 12) + 12) % 12)) {
        const d = Math.abs(m - rawMidi);
        if (d < bestDist) {
          bestDist = d;
          bestMidi = m;
        }
      }
    }
    return bestMidi;
  }

  class PrismLoopPadUI {
    constructor({ audioEngine, stageCtrl }) {
      this.audioEngine = audioEngine;
      this.stageCtrl = stageCtrl || null;

      this.selectedSlot = 0;
      this.selectedBar = 0;
      this.scale = "c_major";
      this.octave = 4;
      this.editorView = "stage"; // "stage" | "grid"
      this.playMode = "air_keys"; // "air_keys" | "trajectory"
      this.liveRhythmSync = true; // default ON: live stage/sensor/pads pulse to BPM & slot rhythm
      this.harmonyMode = "single"; // "single" | "triad" | "fifth"
      this.activeInstCategory = "melodic";
      this.noteGateSteps = 0; // 0 = AUTO (slot quantize stepDiv)
      this.autoEvolve = false;
      this.sensorFeedEnabled = true;
      this.currentProjectId = null;

      this.liveSourceKind = "none"; // "none" | "hw" | "pointer" | "ribbon"
      this.liveSensor = {
        active: false,
        midi: null,
        midis: [],
        note: "STANDBY",
        vel: 0,
        zMm: 0,
        x: 0.5,
      };
      this.ribbonActive = false;
      this.lastSensorUiUpdateMs = 0;
      this.lastSensorAuditionMs = 0;
      this.pressedKeys = new Set();
      this.heldPadMidis = new Set();
      this._pointerPadMidi = null;
      this._rehearsalTimer = null;
      this._rehearsalStepIdx = 0;
      this._rehearsalBeat = 0;
      this._rehearsalNextTargetMs = 0;

      this.panelEl = document.getElementById("panel-looppad");
      if (!this.panelEl) return;

      this.tabActive = Boolean(this.panelEl.classList.contains("active"));

      // AUD-01: Fail fast if loop_engine.js failed to load (no mock engine stub)
      if (typeof global.PrismLoopEngine !== "function") {
        console.error("[PrismLoopPadUI] window.PrismLoopEngine is required; check index.html <script> load order.");
        return;
      }

      this._cacheDom();

      this.engine = new global.PrismLoopEngine({
        audioEngine: this.audioEngine,
        onStep: (stepPayload) => this._handleStep(stepPayload),
        onStateChange: (statePayload) => this._handleStateChange(statePayload),
        onCycleBoundary: (cycleEvt) => this._handleCycleBoundary(cycleEvt),
        sampleLiveInput: () => this._sampleLiveInput(),
      });
      if (typeof this.engine.setSelectedSlot === "function") {
        this.engine.setSelectedSlot(this.selectedSlot);
      }
      if (typeof this.engine.setLiveRhythmSync === "function") {
        this.engine.setLiveRhythmSync(this.liveRhythmSync);
      }

      this._enginePlaysPadPreview =
        typeof this.engine.triggerLivePad === "function" &&
        /triggerScheduledNote|_preview|audition/i.test(
          Function.prototype.toString.call(this.engine.triggerLivePad)
        );

      // Compose modular Tab 5 subviews
      this.stageView =
        typeof global.PrismLoopStageView === "function"
          ? new global.PrismLoopStageView({
              canvas: this.dom.stageCanvas,
              getState: () => this._getNormalizedState(),
              getSlots: () => this._getNormalizedSlots(),
              getSelectedSlot: () => this._getNormalizedSlots()[this.selectedSlot] || null,
              getLiveSensor: () => this.liveSensor,
              getStageContext: () => {
                const slot = this._getNormalizedSlots()[this.selectedSlot] || null;
                return {
                  playMode: this.playMode,
                  scaleMidis: buildScaleMidis(this.scale, this.octave),
                  isLiveHw: Boolean(this.stageCtrl && this.stageCtrl.inputSource === "live"),
                  hwPlay: this.stageCtrl && this.stageCtrl.hwPlay ? this.stageCtrl.hwPlay : null,
                  liveRhythmSync: this.liveRhythmSync,
                  rhythmLabel: this.liveRhythmSync ? (slot ? slot.quantize : "1/8") : "FREE",
                  rehearsalActive: this._rehearsalTimer !== null,
                  rehearsalBeat: this._rehearsalBeat,
                };
              },
              onPointerNote: (evt) => this._handleStagePointerNote(evt),
              onPointerStateChange: (isDown) => {
                if (isDown && this.audioEngine && typeof this.audioEngine.unlock === "function") {
                  this.audioEngine.unlock();
                  this.syncActiveInstrumentToAudio(true, false);
                }
              },
            })
          : null;

      this.gridView =
        typeof global.PrismLoopGridView === "function"
          ? new global.PrismLoopGridView({
              gridEl: this.dom.stepGrid,
              barTabsEl: this.dom.barTabs,
              gridLenSelectEl: this.dom.gridLenSelect,
              editorTitleEl: this.dom.editorTitle,
              getState: () => this._getNormalizedState(),
              getSelectedSlot: () => this._getNormalizedSlots()[this.selectedSlot] || null,
              getSelectedBar: () => this.selectedBar,
              getEditorView: () => this.editorView,
              getScale: () => {
                const sc = getScaleDef(this.scale);
                return {
                  scaleKey: this.scale,
                  octave: this.octave,
                  rootPc: Number(sc.rootPc) || 0,
                  scaleMidis: buildScaleMidis(this.scale, this.octave),
                };
              },
              onToggleCell: (step, midi, opts) => this._handleGridToggleCell(step, midi, opts),
              onSelectBar: (barIdx, silent) => {
                this.selectedBar = Math.max(0, Number(barIdx) || 0);
                if (!silent && this.gridView) this.gridView.render();
              },
            })
          : null;

      this.ioPanels =
        typeof global.PrismLoopIOPanels === "function"
          ? new global.PrismLoopIOPanels({
              dom: this.dom,
              engine: this.engine,
              audioEngine: this.audioEngine,
              getState: () => this._getNormalizedState(),
              getSlots: () => this._getNormalizedSlots(),
              getSelectedSlot: () => this.selectedSlot,
              getMeta: () => ({
                scale: this.scale,
                autoEvolve: this.autoEvolve,
                currentProjectId: this.currentProjectId,
              }),
              setStatus: (msg, isError) => this.setStatus(msg, isError),
              onProjectApplied: (proj) => this._applyLoadedProject(proj),
              onSlotApplied: (slotIdx) => this.selectSlot(slotIdx),
              onAutoEvolveToggled: () => {
                this.autoEvolve = !this.autoEvolve;
                this._syncAutoEvolveBtn();
                this.setStatus(
                  this.autoEvolve
                    ? "AUTO-EVOLVE ENABLED · AI WILL HOT-SWAP ON NEXT BAR BEAT 1"
                    : "AUTO-EVOLVE DISABLED"
                );
              },
              onProjectIdChange: (id) => {
                this.currentProjectId = id || null;
              },
              onStateMutated: () => {
                this._syncRackInPlace();
                this._renderStepEditor();
                if (this.ioPanels) {
                  this.ioPanels.renderSections();
                  this.ioPanels.renderSongStats();
                }
              },
            })
          : null;

      this._buildRackSkeleton();
      this.syncCatalogUI();
      this._bindEvents();
      if (this.ioPanels) this.ioPanels.bindEvents();
      this.refreshAll();
      if (this.stageView) {
        this.stageView.setActive(this.tabActive && this.editorView === "stage");
      }
    }

    _cacheDom() {
      this.dom = {
        btnPlayLoop: document.getElementById("lp-btn-play-loop"),
        btnPlaySong: document.getElementById("lp-btn-play-song"),
        btnStop: document.getElementById("lp-btn-stop"),
        clockReadout: document.getElementById("lp-clock-readout"),
        transportBadge: document.getElementById("lp-transport-badge"),
        bpmSlider: document.getElementById("lp-bpm-slider"),
        bpmInput: document.getElementById("lp-bpm-input"),
        btnTap: document.getElementById("lp-btn-tap"),
        bpmPresets: document.getElementById("lp-bpm-presets"),
        beatSelect: document.getElementById("lp-beat-select"),
        timeSigSelect: document.getElementById("lp-timesig-select"),
        beatVol: document.getElementById("lp-beat-vol"),
        beatVolVal: document.getElementById("lp-beat-vol-val"),
        projectName: document.getElementById("lp-project-name"),
        btnProjSave: document.getElementById("lp-btn-proj-save"),
        btnProjLoad: document.getElementById("lp-btn-proj-load"),
        btnExportWav: document.getElementById("lp-btn-export-wav"),
        btnExportMidi: document.getElementById("lp-btn-export-midi"),
        btnExportJson: document.getElementById("lp-btn-export-json"),
        btnImportJson: document.getElementById("lp-btn-import-json"),
        importFile: document.getElementById("lp-import-file"),
        statusMsg: document.getElementById("lp-status-msg"),

        rackSummary: document.getElementById("lp-rack-summary"),
        btnOpenLoopLib: document.getElementById("lp-btn-open-looplib"),
        slotRack: document.getElementById("lp-slot-rack"),

        editorTitle: document.getElementById("lp-editor-title"),
        btnViewStage: document.getElementById("lp-view-stage"),
        btnViewGrid: document.getElementById("lp-view-grid"),
        liveRhythmSelect: document.getElementById("lp-live-rhythm-select"),
        playModeSelect: document.getElementById("lp-play-mode"),
        harmonySelect: document.getElementById("lp-harmony-select"),
        instStrip: document.getElementById("lp-inst-strip"),
        instCats: document.getElementById("lp-inst-cats"),
        instPills: document.getElementById("lp-inst-pills"),
        stageWrap: document.getElementById("lp-stage-wrap"),
        stageCanvas: document.getElementById("lp-stage-canvas"),
        barTabs: document.getElementById("lp-bar-tabs"),
        scaleSelect: document.getElementById("lp-scale-select"),
        octaveSelect: document.getElementById("lp-octave-select"),
        gridToolbar: document.getElementById("lp-grid-toolbar"),
        gridLenSelect: document.getElementById("lp-grid-len-select"),
        noteGateSelect: document.getElementById("lp-note-gate-select"),
        stepGrid: document.getElementById("lp-step-grid"),

        sensorDot: document.getElementById("lp-sensor-dot"),
        sensorNote: document.getElementById("lp-sensor-note"),
        sensorDetail: document.getElementById("lp-sensor-detail"),
        sensorRibbon: document.getElementById("lp-sensor-ribbon"),
        sensorRibbonFill: document.getElementById("lp-sensor-ribbon-fill"),
        sensorFeed: document.getElementById("lp-sensor-feed"),
        livePads: document.getElementById("lp-live-pads"),

        aiLatency: document.getElementById("lp-ai-latency"),
        btnAutoEvolve: document.getElementById("lp-btn-auto-evolve"),
        aiKey: document.getElementById("lp-ai-key"),
        aiChords: document.getElementById("lp-ai-chords"),
        aiDensity: document.getElementById("lp-ai-density"),
        aiTarget: document.getElementById("lp-ai-target"),
        aiRole: document.getElementById("lp-ai-role"),
        btnAiGen: document.getElementById("lp-btn-ai-gen"),
        btnAiFull: document.getElementById("lp-btn-ai-full"),

        secAddGroup: document.getElementById("lp-sec-add-group"),
        songStats: document.getElementById("lp-song-stats"),
        sectionList: document.getElementById("lp-section-list"),

        modal: document.getElementById("lp-library-modal"),
        modalTitle: document.getElementById("lp-modal-title"),
        modalSubbar: document.getElementById("lp-modal-subbar"),
        modalList: document.getElementById("lp-modal-list"),
        btnModalClose: document.getElementById("lp-btn-modal-close"),
      };
    }

    setStatus(msg, isError) {
      if (!this.dom.statusMsg) return;
      this.dom.statusMsg.textContent = msg;
      this.dom.statusMsg.style.color = isError ? "var(--fault)" : "var(--telemetry)";
    }

    // ---- Catalog Sync (PrismCatalog SSOT -> Tab 5 Selectors) ----
    _buildInstrumentOptionsHtml() {
      const cats = getInstrumentCategories();
      const insts = getInstruments();
      return cats
        .map((cat) => {
          const items = insts
            .filter((ins) => ins.category === cat.id)
            .map((ins) => `<option value="${ins.id}">${ins.label}</option>`)
            .join("");
          return `<optgroup label="${cat.groupLabel}">${items}</optgroup>`;
        })
        .join("");
    }

    syncCatalogUI() {
      const d = this.dom;
      if (!d) return;

      // Sync master beat dropdown (9 canonical beats)
      if (d.beatSelect) {
        const curBeat = d.beatSelect.value || "lofi";
        const beats = getBeatPatterns();
        d.beatSelect.innerHTML = beats
          .map((bp) => `<option value="${bp.id}">${bp.label}</option>`)
          .join("");
        d.beatSelect.value = beats.some((b) => b.id === curBeat) ? curBeat : "lofi";
      }

      // Sync scale selector (6 canonical scales including fixed a_minor)
      if (d.scaleSelect) {
        const curScale = this.scale || d.scaleSelect.value || "c_major";
        const scales = getScales();
        const keys = Object.keys(scales);
        if (keys.length > 0) {
          d.scaleSelect.innerHTML = keys
            .map((k) => `<option value="${k}">${scales[k].label || k}</option>`)
            .join("");
          this.scale = scales[curScale] ? curScale : "c_major";
          d.scaleSelect.value = this.scale;
        }
      }

      // Sync slot rack instrument dropdowns
      if (Array.isArray(this.slotCardEls) && this.slotCardEls.length > 0) {
        const instOpts = this._buildInstrumentOptionsHtml();
        const slots = this._getNormalizedSlots();
        this.slotCardEls.forEach((card, i) => {
          const sel = card.querySelector('select[data-field="instrument"]');
          if (!sel) return;
          const cur = (slots[i] && slots[i].instrument) || sel.value || "handpan";
          sel.innerHTML = instOpts;
          sel.value = cur;
        });
      }

      this._renderInstPills();
      this._renderLivePads();
      this._renderStepEditor();
      if (this.ioPanels) this.ioPanels.renderSections();
    }

    _getNormalizedState() {
      const raw = (this.engine && typeof this.engine.getState === "function" ? this.engine.getState() : {}) || {};
      const rawMode = String(raw.mode || "stopped").toLowerCase();
      const playing = Boolean(
        raw.playing != null ? raw.playing : raw.isPlaying != null ? raw.isPlaying : (rawMode === "loop" || rawMode === "song")
      );
      const mode = playing ? (rawMode === "song" ? "song" : "loop") : "stopped";
      const globalStep16 =
        typeof raw.globalStep16 === "number"
          ? raw.globalStep16
          : typeof raw.currentStep === "number"
          ? raw.currentStep
          : typeof raw.step16 === "number"
          ? raw.step16
          : 0;
      const countInBeatsLeft = Number(raw.countInBeatsLeft || 0);
      const currentSectionIndex =
        typeof raw.currentSectionIndex === "number"
          ? raw.currentSectionIndex
          : typeof raw.sectionIndex === "number"
          ? raw.sectionIndex
          : typeof raw.activeSectionIndex === "number"
          ? raw.activeSectionIndex
          : -1;
      const isCountingIn = Boolean(raw.isCountingIn);
      const timeSig = raw.timeSig === "3/4" || raw.timeSig === "6/8" ? raw.timeSig : "4/4";
      const stepsPerBar =
        typeof raw.stepsPerBar === "number" && (raw.stepsPerBar === 12 || raw.stepsPerBar === 16)
          ? raw.stepsPerBar
          : timeSig === "3/4" || timeSig === "6/8"
          ? 12
          : 16;
      const beatsPerBar = Math.round(stepsPerBar / 4);
      return {
        raw,
        playing,
        isCountingIn,
        mode,
        bpm: clamp(Math.round(Number(raw.bpm) || 96), 60, 160),
        timeSig,
        stepsPerBar,
        beatsPerBar,
        beatPattern: raw.beatPattern || "lofi",
        beatVolume: typeof raw.beatVolume === "number" ? raw.beatVolume : 0.85,
        globalStep16: Math.max(0, Math.floor(globalStep16)),
        countInBeatsLeft,
        currentSectionIndex,
      };
    }

    _getNormalizedSlots() {
      const rawSlots = (this.engine && typeof this.engine.getSlots === "function" ? this.engine.getSlots() : []) || [];
      const st = this._getNormalizedState();
      const rawState = st.raw || {};
      const spb = st.stepsPerBar || 16;
      const qChoices = getQuantizeChoices();
      const qToDiv = getQuantizeToStepDiv();
      const barChoices = getBarChoices();

      return Array.from({ length: 6 }, (_, i) => {
        const s = rawSlots[i] || {};
        const quantize = qChoices.includes(s.quantize) ? s.quantize : "1/8";
        const bars = barChoices.includes(Number(s.bars)) ? Number(s.bars) : 2;
        const customSteps =
          s.customSteps != null && Number(s.customSteps) > 0
            ? clamp(Math.round(Number(s.customSteps)), 4, 128)
            : null;
        const totalSteps = customSteps || bars * spb;
        const recState = String(
          s.recState || (rawState.slotRecStates && rawState.slotRecStates[i]) || "IDLE"
        ).toUpperCase();
        const hasPending = Boolean(
          s.hasPendingSwap || s.pendingLoop || s.pendingData || s.pendingSwap || s.hasPending
        );
        return {
          id: s.id || "slot_" + (i + 1),
          slotIndex: i,
          name: s.name || `SLOT ${i + 1}`,
          role: s.role || (i < 4 ? "player" : "ai"),
          aiRole: s.aiRole || (i === 4 ? "bass" : "counter_melody"),
          instrument: s.instrument || "handpan",
          bars,
          customSteps,
          totalSteps,
          quantize,
          stepDiv: Number(s.stepDiv) || qToDiv[quantize] || 2,
          volume: typeof s.volume === "number" ? clamp(s.volume, 0, 1) : 0.85,
          muted: Boolean(s.muted),
          solo: Boolean(s.solo),
          recState,
          hasPending,
          events: Array.isArray(s.events) ? s.events : [],
          tags: Array.isArray(s.tags) ? s.tags : [i < 4 ? "player" : "ai"],
        };
      });
    }

    // ---- Build 6 Persistent Slot Cards ----
    _buildRackSkeleton() {
      const instOpts = this._buildInstrumentOptionsHtml();
      const barOpts = getBarChoices().map((b) => `<option value="${b}">${b}B</option>`).join("");
      const qLabels = getQuantizeLabels();
      const qOpts = getQuantizeChoices()
        .map((q) => `<option value="${q}">${qLabels[q] || q}</option>`)
        .join("");

      const cardsHtml = Array.from({ length: 6 }, (_, i) => {
        const dots = Array.from(
          { length: 16 },
          (__, d) => `<span class="lp-mini-dot" data-dot="${d}"></span>`
        ).join("");
        return `
          <div class="lp-slot-card" data-slot="${i}" data-rec="IDLE">
            <div class="lp-slot-top">
              <button type="button" class="lp-slot-id mono" data-act="select" title="슬롯 ${i + 1} 선택">S${i + 1}</button>
              <input type="text" class="lp-slot-name" data-field="name" value="SLOT ${i + 1}" maxlength="32" aria-label="슬롯 ${i + 1} 이름" />
              <span class="lp-role-tag mono" data-el="role">PLAYER</span>
              <span class="lp-rec-tag mono" data-el="recTag" data-state="IDLE">IDLE</span>
              <div class="lp-mini-steps" data-el="miniSteps">${dots}</div>
            </div>
            <div class="lp-slot-bottom">
              <div class="lp-slot-ctrls">
                <select class="lp-slot-select mono" data-field="instrument" aria-label="슬롯 ${i + 1} 악기">${instOpts}</select>
                <select class="lp-slot-select mono" data-field="bars" aria-label="슬롯 ${i + 1} 마디 길이">${barOpts}</select>
                <select class="lp-slot-select mono" data-field="quantize" aria-label="슬롯 ${i + 1} 양자화">${qOpts}</select>
                <input type="range" class="lp-slot-vol" data-field="volume" min="0" max="100" value="85" title="슬롯 볼륨" aria-label="슬롯 ${i + 1} 볼륨" />
              </div>
              <div class="lp-slot-btns mono">
                <button type="button" class="lp-sbtn is-rec" data-act="rec" title="박자 정렬 녹음/오버더빙">REC</button>
                <button type="button" class="lp-sbtn is-mute" data-act="mute" title="음소거 (Mute)">M</button>
                <button type="button" class="lp-sbtn is-solo" data-act="solo" title="단독 재생 (Solo)">S</button>
                <button type="button" class="lp-sbtn" data-act="undo" title="최근 오버더빙 레이어 취소">UNDO</button>
                <button type="button" class="lp-sbtn" data-act="clear" title="슬롯 비우기">CLR</button>
                <button type="button" class="lp-sbtn" data-act="save" title="개별 루프 라이브러리에 저장">SAVE</button>
                <button type="button" class="lp-sbtn" data-act="load" title="개별 루프 라이브러리에서 불러오기">LOAD</button>
              </div>
            </div>
          </div>`;
      }).join("");

      this.dom.slotRack.innerHTML = cardsHtml;
      this.slotCardEls = Array.from(this.dom.slotRack.querySelectorAll(".lp-slot-card"));
    }

    // ---- Event Wiring ----
    _bindEvents() {
      const d = this.dom;
      const qToDiv = getQuantizeToStepDiv();

      d.btnPlayLoop.addEventListener("click", () => {
        this._stopRehearsalClock();
        this.audioEngine.unlock();
        this.engine.playLoop();
        this.setStatus("LOOP PLAYBACK STARTED");
      });

      d.btnPlaySong.addEventListener("click", () => {
        this._stopRehearsalClock();
        this.audioEngine.unlock();
        this.engine.playSong();
        this.setStatus("FULL SONG TIMELINE STARTED");
      });

      d.btnStop.addEventListener("click", () => {
        this._stopRehearsalClock();
        this.engine.stop();
        this.setStatus("TRANSPORT STOPPED");
      });

      const applyBpm = (val) => {
        const bpm = clamp(Math.round(Number(val) || 96), 60, 160);
        this.engine.setBpm(bpm);
        this._syncTransportControls();
        if (this.ioPanels) this.ioPanels.renderSongStats();
      };

      d.bpmSlider.addEventListener("input", (e) => applyBpm(e.target.value));
      d.bpmInput.addEventListener("change", (e) => applyBpm(e.target.value));

      d.btnTap.addEventListener("click", () => {
        const tapped = this.engine.tapTempo(performance.now());
        if (tapped) {
          this._syncTransportControls();
          if (this.ioPanels) this.ioPanels.renderSongStats();
          this.setStatus("TAP TEMPO -> " + Math.round(tapped) + " BPM");
        } else {
          this.setStatus("TAP TEMPO · KEEP TAPPING...");
        }
      });

      d.bpmPresets.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-bpm]");
        if (!btn) return;
        applyBpm(Number(btn.dataset.bpm));
      });

      d.beatSelect.addEventListener("change", (e) => {
        const val = e.target.value;
        if (val !== "off") this.audioEngine.unlock();
        if (val === "carol_waltz" && typeof this.engine.setTimeSig === "function") {
          this.engine.setTimeSig("3/4");
        } else if (val === "carol_jingle" && typeof this.engine.setTimeSig === "function") {
          this.engine.setTimeSig("4/4");
        }
        this.engine.setBeatPattern(val);
      });

      if (d.timeSigSelect) {
        d.timeSigSelect.addEventListener("change", (e) => {
          const ts = e.target.value === "3/4" || e.target.value === "6/8" ? e.target.value : "4/4";
          if (typeof this.engine.setTimeSig === "function") {
            this.engine.setTimeSig(ts);
          }
          this._syncTransportControls();
          this._renderStepEditor();
          if (this.ioPanels) this.ioPanels.renderSongStats();
          this._updateClockAndPlayheads();
          const suffix =
            ts === "3/4"
              ? " (WALTZ · 12 STEPS/BAR)"
              : ts === "6/8"
              ? " (CAROL 6/8 · 12 STEPS/BAR)"
              : " (16 STEPS/BAR)";
          this.setStatus(`TIME SIGNATURE -> ${ts}${suffix}`);
        });
      }

      d.beatVol.addEventListener("input", (e) => {
        const pct = clamp(Number(e.target.value) || 0, 0, 100);
        d.beatVolVal.textContent = pct + "%";
        this.engine.setBeatVolume(pct / 100);
      });

      // 6-Slot Loop Rack Delegated Events
      d.slotRack.addEventListener("click", (e) => {
        const card = e.target.closest(".lp-slot-card");
        if (!card) return;
        const slotIdx = Number(card.dataset.slot);
        const actBtn = e.target.closest("button[data-act]");

        if (!actBtn) {
          if (!e.target.closest("select, input")) {
            this.selectSlot(slotIdx);
          }
          return;
        }

        const act = actBtn.dataset.act;
        if (act === "select") {
          this.selectSlot(slotIdx);
        } else if (act === "rec") {
          this._stopRehearsalClock();
          this.audioEngine.unlock();
          this.selectSlot(slotIdx);
          this.engine.toggleRecordSlot(slotIdx);
        } else if (act === "mute") {
          const cur = this._getNormalizedSlots()[slotIdx];
          this.engine.updateSlotMeta(slotIdx, { muted: !cur.muted });
        } else if (act === "solo") {
          const cur = this._getNormalizedSlots()[slotIdx];
          this.engine.updateSlotMeta(slotIdx, { solo: !cur.solo });
        } else if (act === "undo") {
          this.engine.undoSlot(slotIdx);
          this.setStatus(`SLOT ${slotIdx + 1} · UNDO OVERDUB LAYER`);
        } else if (act === "clear") {
          this.engine.clearSlot(slotIdx);
          this.setStatus(`SLOT ${slotIdx + 1} · CLEARED`);
        } else if (act === "save") {
          if (this.ioPanels) this.ioPanels.saveSlotToLibrary(slotIdx);
        } else if (act === "load") {
          if (this.ioPanels) this.ioPanels.openLibraryModal("loops", slotIdx);
        }
      });

      d.slotRack.addEventListener("change", (e) => {
        const card = e.target.closest(".lp-slot-card");
        if (!card) return;
        const slotIdx = Number(card.dataset.slot);
        const field = e.target.dataset.field;
        if (!field) return;

        if (field === "name") {
          const clean = e.target.value.trim() || `SLOT ${slotIdx + 1}`;
          e.target.value = clean;
          this.engine.updateSlotMeta(slotIdx, { name: clean });
        } else if (field === "instrument") {
          this.audioEngine.unlock();
          this.engine.updateSlotMeta(slotIdx, { instrument: e.target.value });
          if (slotIdx === this.selectedSlot) {
            this.syncActiveInstrumentToAudio(true, true);
          }
        } else if (field === "bars") {
          const bars = Number(e.target.value) || 2;
          this.engine.updateSlotMeta(slotIdx, { bars });
          if (slotIdx === this.selectedSlot && this.selectedBar >= bars) {
            this.selectedBar = 0;
          }
          this._renderStepEditor();
        } else if (field === "quantize") {
          const q = e.target.value;
          this.engine.updateSlotMeta(slotIdx, {
            quantize: q,
            stepDiv: qToDiv[q] || 2,
          });
          this._syncLiveRhythmSelect();
          this._renderStepEditor();
        }
      });

      d.slotRack.addEventListener("input", (e) => {
        const card = e.target.closest(".lp-slot-card");
        if (!card || e.target.dataset.field !== "volume") return;
        const slotIdx = Number(card.dataset.slot);
        this.engine.updateSlotMeta(slotIdx, {
          volume: clamp(Number(e.target.value) || 0, 0, 100) / 100,
        });
      });

      // Live Stage / Step Grid View Toggle, Play Mode & Instant Instrument Strip
      if (d.btnViewStage) d.btnViewStage.addEventListener("click", () => this.setEditorView("stage"));
      if (d.btnViewGrid) d.btnViewGrid.addEventListener("click", () => this.setEditorView("grid"));

      if (d.liveRhythmSelect) {
        d.liveRhythmSelect.addEventListener("change", (e) => {
          const val = e.target.value;
          if (val === "free") {
            this.liveRhythmSync = false;
            this._stopRehearsalClock();
            if (typeof this.engine.setLiveRhythmSync === "function") {
              this.engine.setLiveRhythmSync(false);
            }
            this.setStatus("LIVE RHYTHM -> FREE (자유 연주)");
          } else {
            this.liveRhythmSync = true;
            if (typeof this.engine.setLiveRhythmSync === "function") {
              this.engine.setLiveRhythmSync(true);
            }
            if (qToDiv[val]) {
              this.engine.updateSlotMeta(this.selectedSlot, {
                quantize: val,
                stepDiv: qToDiv[val],
              });
              this._syncRackInPlace();
              this._renderStepEditor();
            }
            this.setStatus(`LIVE RHYTHM -> ${val} 박자 동기화 (${this.engine.bpm} BPM)`);
          }
        });
      }

      if (d.playModeSelect) {
        d.playModeSelect.addEventListener("change", (e) => {
          this.playMode = e.target.value === "trajectory" ? "trajectory" : "air_keys";
          if (this.stageView) this.stageView.clearTrail();
          if (this.tabActive && this.stageCtrl && typeof this.stageCtrl.setPlayMode === "function") {
            this.stageCtrl.setPlayMode(this.playMode);
          }
        });
      }

      if (d.harmonySelect) {
        d.harmonySelect.addEventListener("change", (e) => {
          const v = e.target.value;
          this.harmonyMode = v === "triad" || v === "fifth" ? v : "single";
          this.setStatus(`HARMONY -> ${this.harmonyMode === "triad" ? "3화음" : this.harmonyMode === "fifth" ? "5도" : "단음"}`);
        });
      }

      if (d.instCats) {
        d.instCats.addEventListener("click", (e) => {
          const catBtn = e.target.closest("button[data-lp-cat]");
          if (!catBtn) return;
          const cat = catBtn.dataset.lpCat;
          if (!cat || cat === this.activeInstCategory) return;
          this.activeInstCategory = cat;
          this._renderInstPills();
        });
      }

      if (d.instStrip) {
        d.instStrip.addEventListener("click", (e) => {
          const pill = e.target.closest("button[data-lp-inst]");
          if (!pill) return;
          const inst = pill.dataset.lpInst;
          if (!inst) return;
          this.audioEngine.unlock();
          this.engine.updateSlotMeta(this.selectedSlot, { instrument: inst });
          this.syncActiveInstrumentToAudio(true, true);
          this._syncRackInPlace();
          this._renderStepEditor();
          this.setStatus(`SLOT ${this.selectedSlot + 1} · INSTRUMENT -> ${inst.toUpperCase()}`);
        });
      }

      // Scale, Octave, Variable Grid Length & Note Gate Selectors
      d.scaleSelect.addEventListener("change", (e) => {
        this.scale = e.target.value;
        this._renderLivePads();
        this._renderStepEditor();
      });

      d.octaveSelect.addEventListener("change", (e) => {
        this.octave = Number(e.target.value) || 4;
        this._renderLivePads();
        this._renderStepEditor();
      });

      if (d.gridLenSelect) {
        d.gridLenSelect.addEventListener("change", (e) => {
          const val = e.target.value;
          const customSteps = val ? clamp(Math.round(Number(val)), 4, 128) : null;
          this.engine.updateSlotMeta(this.selectedSlot, { customSteps });
          this.selectedBar = 0;
          this._syncRackInPlace();
          this._renderStepEditor();
          this.setStatus(
            customSteps
              ? `SLOT ${this.selectedSlot + 1} · GRID LENGTH -> ${customSteps} STEPS`
              : `SLOT ${this.selectedSlot + 1} · GRID LENGTH -> AUTO (BARS)`
          );
        });
      }

      if (d.noteGateSelect) {
        d.noteGateSelect.addEventListener("change", (e) => {
          this.noteGateSteps = Math.max(0, Math.round(Number(e.target.value) || 0));
        });
      }

      d.sensorFeed.addEventListener("change", (e) => {
        this.sensorFeedEnabled = Boolean(e.target.checked);
      });

      this._bindSensorRibbon();
      this._bindLivePadsAndKeyboard();
    }

    _getSlotBeatNoteDurationSec(slot) {
      const st = this._getNormalizedState();
      const bpm = clamp(Number(st.bpm) || 96, 50, 200);
      const stepSec = 60 / bpm / 4;
      const div = slot && Number(slot.stepDiv) > 0 ? Number(slot.stepDiv) : 2;
      return clamp(div * stepSec * 0.92, 0.08, 1.4);
    }

    _syncLiveRhythmSelect() {
      const sel = this.dom && this.dom.liveRhythmSelect;
      if (!sel || document.activeElement === sel) return;
      if (!this.liveRhythmSync) {
        sel.value = "free";
        return;
      }
      const slot = this._getNormalizedSlots()[this.selectedSlot];
      const q = slot && slot.quantize ? slot.quantize : "1/8";
      if (Array.from(sel.options).some((o) => o.value === q)) {
        sel.value = q;
      }
    }

    _expandHarmonyMidis(rawMidis, slot) {
      const base = (Array.isArray(rawMidis) ? rawMidis : [rawMidis])
        .map((m) => Math.round(Number(m)))
        .filter((m) => Number.isFinite(m) && m >= 24 && m <= 108);
      if (base.length === 0) return [];
      const inst = slot ? slot.instrument : "";
      const isDrum = getCatalog().DRUM_KIT_INSTRUMENTS
        ? getCatalog().DRUM_KIT_INSTRUMENTS.has(inst)
        : false;
      if (isDrum || this.harmonyMode === "single") {
        return Array.from(new Set(base)).sort((a, b) => a - b).slice(0, 6);
      }
      const out = new Set();
      for (let i = 0; i < base.length; i++) {
        const root = base[i];
        if (this.harmonyMode === "fifth") {
          [0, 7, 12].forEach((off) => out.add(clamp(root + off, 24, 108)));
        } else {
          const pc = ((root % 12) + 12) % 12;
          let ivs = [0, 4, 7];
          if (pc === 2 || pc === 4 || pc === 9) ivs = [0, 3, 7];
          else if (pc === 11) ivs = [0, 3, 6];
          ivs.forEach((off) => out.add(clamp(root + off, 24, 108)));
        }
      }
      return Array.from(out).sort((a, b) => a - b).slice(0, 6);
    }

    _collectLiveInputForClock() {
      if (!this.tabActive) return null;
      const slot = this._getNormalizedSlots()[this.selectedSlot];
      const base = [];
      let vel = 0;

      const allowSensor =
        this.liveSensor.active &&
        (this.liveSourceKind !== "hw" || this.sensorFeedEnabled);
      if (allowSensor) {
        const sMidis = Array.isArray(this.liveSensor.midis) && this.liveSensor.midis.length > 0
          ? this.liveSensor.midis
          : this.liveSensor.midi != null
          ? [this.liveSensor.midi]
          : [];
        for (let i = 0; i < sMidis.length; i++) base.push(sMidis[i]);
        vel = Math.max(vel, this.liveSensor.vel || 0.82);
      }

      if (this.heldPadMidis.size > 0) {
        this.heldPadMidis.forEach((m) => base.push(m));
        vel = Math.max(vel, 0.88);
      }

      if (base.length === 0) return null;
      const midis = this._expandHarmonyMidis(base, slot);
      if (midis.length === 0) return null;
      return {
        active: true,
        midis,
        midi: midis[0],
        vel: clamp(vel || 0.82, 0.22, 1.0),
        velocity: clamp(vel || 0.82, 0.22, 1.0),
      };
    }

    _stopRehearsalClock() {
      if (this._rehearsalTimer !== null) {
        clearTimeout(this._rehearsalTimer);
        this._rehearsalTimer = null;
      }
      this._rehearsalStepIdx = 0;
      this._rehearsalBeat = 0;
      this._rehearsalNextTargetMs = 0;
    }

    _fireRehearsalTick() {
      const st = this._getNormalizedState();
      if (!this.tabActive || st.playing || !this.liveRhythmSync) {
        this._stopRehearsalClock();
        return;
      }
      const live = this._collectLiveInputForClock();
      if (!live) {
        this._stopRehearsalClock();
        return;
      }
      const slot = this._getNormalizedSlots()[this.selectedSlot];
      if (!slot) {
        this._stopRehearsalClock();
        return;
      }

      const spb = st.stepsPerBar || 16;
      const effDiv = Math.max(1, Math.min(Number(slot.stepDiv) || 2, spb));
      const stepInBar = (this._rehearsalStepIdx * effDiv) % spb;
      const beatIdx = Math.floor(stepInBar / 4);
      this._rehearsalBeat = beatIdx;

      const bpm = clamp(Number(st.bpm) || 96, 50, 200);
      const stepSec = 60 / bpm / 4;
      const durSec = clamp(effDiv * stepSec * 0.92, 0.08, 1.4);
      const accent = stepInBar === 0 ? 1.0 : 0.88;
      const polyScale = live.midis.length > 1 ? 1 / Math.pow(live.midis.length, 0.35) : 1;
      const effVel = clamp(live.vel * slot.volume * polyScale * accent, 0.05, 1.0);

      if (this.audioEngine && typeof this.audioEngine.unlock === "function") {
        this.audioEngine.unlock();
      }
      if (this.audioEngine && typeof this.audioEngine.triggerScheduledNote === "function") {
        for (let i = 0; i < live.midis.length; i++) {
          this.audioEngine.triggerScheduledNote(slot.instrument, live.midis[i], effVel, durSec);
        }
      }
      if (this.stageView) {
        this.stageView.notifyStepPulse(performance.now());
      }

      this._rehearsalStepIdx += 1;
      const intervalMs = Math.max(40, effDiv * stepSec * 1000);
      const nowMs = performance.now();
      if (this._rehearsalNextTargetMs <= 0) {
        this._rehearsalNextTargetMs = nowMs + intervalMs;
      } else {
        this._rehearsalNextTargetMs += intervalMs;
        if (this._rehearsalNextTargetMs < nowMs - intervalMs) {
          this._rehearsalNextTargetMs = nowMs + intervalMs;
        }
      }
      const delayMs = Math.max(12, Math.round(this._rehearsalNextTargetMs - nowMs));
      this._rehearsalTimer = setTimeout(() => this._fireRehearsalTick(), delayMs);
    }

    _syncRehearsalClock() {
      const st = this._getNormalizedState();
      if (!this.tabActive || st.playing || !this.liveRhythmSync) {
        this._stopRehearsalClock();
        return;
      }
      const live = this._collectLiveInputForClock();
      if (!live) {
        this._stopRehearsalClock();
        return;
      }
      if (this._rehearsalTimer === null) {
        this._rehearsalStepIdx = 0;
        this._rehearsalNextTargetMs = 0;
        this._fireRehearsalTick();
      }
    }

    _routeLiveStageNote(rawMidis, vel, opts = {}) {
      const st = this._getNormalizedState();
      const slot = this._getNormalizedSlots()[this.selectedSlot];
      if (!slot) return;
      const midis = this._expandHarmonyMidis(rawMidis, slot);
      if (midis.length === 0) return;
      const effVel = clamp(vel, 0.22, 1.0);
      const replaceLatch = Boolean(opts && opts.replaceLatch);

      if (this.audioEngine && typeof this.audioEngine.unlock === "function") {
        this.audioEngine.unlock();
      }

      if (st.playing) {
        this._stopRehearsalClock();
        if (this.liveRhythmSync) {
          if (typeof this.engine.triggerLivePad === "function") {
            this.engine.triggerLivePad(midis, effVel, this.selectedSlot, {
              audition: false,
              replaceLatch,
            });
          }
          return;
        }
        // FREE mode while transport playing
        if (slot.recState === "RECORDING" || slot.recState === "OVERDUBBING" || slot.recState === "ARMED") {
          if (typeof this.engine.triggerLivePad === "function") {
            this.engine.triggerLivePad(midis, effVel, this.selectedSlot, {
              audition: true,
              replaceLatch,
            });
          }
        } else if (this.audioEngine && typeof this.audioEngine.triggerScheduledNote === "function") {
          const durSec = this._getSlotBeatNoteDurationSec(slot);
          const polyScale = midis.length > 1 ? 1 / Math.pow(midis.length, 0.35) : 1;
          for (let i = 0; i < midis.length; i++) {
            this.audioEngine.triggerScheduledNote(slot.instrument, midis[i], clamp(effVel * slot.volume * polyScale, 0.05, 1.0), durSec);
          }
        }
        return;
      }

      // Transport STOPPED
      if (this.liveRhythmSync) {
        this._syncRehearsalClock();
      } else if (this.audioEngine && typeof this.audioEngine.triggerScheduledNote === "function") {
        const durSec = this._getSlotBeatNoteDurationSec(slot);
        const polyScale = midis.length > 1 ? 1 / Math.pow(midis.length, 0.35) : 1;
        for (let i = 0; i < midis.length; i++) {
          this.audioEngine.triggerScheduledNote(slot.instrument, midis[i], clamp(effVel * slot.volume * polyScale, 0.05, 1.0), durSec);
        }
      }
    }

    _handleStagePointerNote(evt) {
      if (!evt || !evt.active) {
        if (this.liveSourceKind === "pointer") this.liveSourceKind = "none";
        this.liveSensor.active = false;
        this.liveSensor.midi = null;
        this.liveSensor.midis = [];
        this._updateSensorBarDom();
        this._syncRehearsalClock();
        return;
      }
      this.liveSourceKind = "pointer";
      this.liveSensor = {
        active: true,
        midi: evt.midi,
        midis: [evt.midi],
        note: evt.note,
        vel: evt.vel,
        zMm: evt.zMm,
        x: evt.x,
      };
      this._updateSensorBarDom();

      if (evt.changed) {
        this._routeLiveStageNote([evt.midi], evt.vel * 0.88, { replaceLatch: true });
      }
    }

    _handleGridToggleCell(step, midi, opts) {
      this.audioEngine.unlock();
      const wasActive = Boolean(opts && opts.wasActive);
      const res =
        this.noteGateSteps > 0
          ? this.engine.toggleStepCell(this.selectedSlot, step, midi, 0.85, this.noteGateSteps)
          : this.engine.toggleStepCell(this.selectedSlot, step, midi, 0.85);
      if (
        !wasActive &&
        (!res || typeof res !== "object") &&
        typeof this.audioEngine.triggerScheduledNote === "function"
      ) {
        const slot = this._getNormalizedSlots()[this.selectedSlot];
        if (slot) {
          this.audioEngine.triggerScheduledNote(slot.instrument, midi, 0.78, 0.22);
        }
      }
    }

    _bindSensorRibbon() {
      const ribbon = this.dom.sensorRibbon;
      if (!ribbon) return;

      const updateFromPointer = (evt, isStart) => {
        const rect = ribbon.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = clamp((evt.clientX - rect.left) / rect.width, 0, 0.999);
        const ny = clamp((evt.clientY - rect.top) / rect.height, 0, 1);
        const scaleMidis = buildScaleMidis(this.scale, this.octave);
        const padIdx = clamp(Math.floor(nx * scaleMidis.length), 0, scaleMidis.length - 1);
        const midi = scaleMidis[padIdx];
        const vel = clamp(1.0 - ny * 0.72, 0.25, 1.0);
        const zMm = Math.round(65 + ny * 310);

        const prevMidi = this.liveSensor.active ? this.liveSensor.midi : null;
        this.liveSourceKind = "ribbon";
        this.liveSensor = {
          active: true,
          midi,
          midis: [midi],
          note: midiToName(midi),
          vel,
          zMm,
          x: nx,
        };
        this._updateSensorBarDom();

        if (isStart || midi !== prevMidi) {
          this._routeLiveStageNote([midi], vel * 0.85, { replaceLatch: true });
        }
      };

      ribbon.addEventListener("pointerdown", (e) => {
        if (!this.tabActive) return;
        this.audioEngine.unlock();
        this.ribbonActive = true;
        try {
          if (ribbon.setPointerCapture) ribbon.setPointerCapture(e.pointerId);
        } catch (_) {}
        updateFromPointer(e, true);
      });

      ribbon.addEventListener("pointermove", (e) => {
        if (!this.ribbonActive) return;
        updateFromPointer(e, false);
      });

      const releaseRibbon = () => {
        if (!this.ribbonActive) return;
        this.ribbonActive = false;
        if (this.liveSourceKind === "ribbon") this.liveSourceKind = "none";
        this.liveSensor.active = false;
        this.liveSensor.midi = null;
        this.liveSensor.midis = [];
        this._updateSensorBarDom();
        this._syncRehearsalClock();
      };

      ribbon.addEventListener("pointerup", releaseRibbon);
      ribbon.addEventListener("pointercancel", releaseRibbon);
    }

    _bindLivePadsAndKeyboard() {
      const padRow = this.dom.livePads;

      padRow.addEventListener("pointerdown", (e) => {
        if (!this.tabActive) return;
        const btn = e.target.closest("button.lp-pad-btn");
        if (!btn) return;
        e.preventDefault();
        const midi = Number(btn.dataset.midi);
        const padIdx = Number(btn.dataset.padIdx) || 0;
        const nx = clamp((padIdx + 0.5) / 12, 0.04, 0.96);
        this._pointerPadMidi = midi;
        this.heldPadMidis.add(midi);
        this.liveSourceKind = "pad";
        this.liveSensor = {
          active: true,
          midi,
          midis: Array.from(this.heldPadMidis),
          note: midiToName(midi),
          vel: 0.88,
          zMm: 140,
          x: nx,
        };
        this._updateSensorBarDom();
        this._triggerPadMidi(midi, 0.88);
        btn.classList.add("is-pressed");
      });

      const clearPadVisuals = () => {
        if (this._pointerPadMidi !== null) {
          this.heldPadMidis.delete(this._pointerPadMidi);
          this._pointerPadMidi = null;
          if (this.liveSourceKind === "pad" && this.heldPadMidis.size === 0) {
            this.liveSourceKind = "none";
            this.liveSensor.active = false;
            this.liveSensor.midi = null;
            this.liveSensor.midis = [];
            this._updateSensorBarDom();
          }
          this._syncRehearsalClock();
        }
        padRow.querySelectorAll(".lp-pad-btn.is-pressed").forEach((b) => b.classList.remove("is-pressed"));
      };
      global.addEventListener("pointerup", clearPadVisuals);
      global.addEventListener("pointercancel", clearPadVisuals);

      global.addEventListener("keydown", (e) => {
        const modalOpen = this.ioPanels ? this.ioPanels.isModalOpen() : Boolean(this.dom.modal && !this.dom.modal.hidden);
        if (e.key === "Escape" && modalOpen) {
          if (this.ioPanels) this.ioPanels.closeModal();
          return;
        }
        if (!this.tabActive || modalOpen) return;
        const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        if (e.code === "Space") {
          e.preventDefault();
          const st = this._getNormalizedState();
          this._stopRehearsalClock();
          if (st.playing) {
            this.engine.stop();
          } else {
            this.audioEngine.unlock();
            this.engine.playLoop();
          }
          return;
        }

        if (e.repeat) return;
        const upper = String(e.key || "").toUpperCase();
        const padIdx = PAD_KEYS.indexOf(upper);
        if (padIdx >= 0) {
          e.preventDefault();
          const scaleMidis = buildScaleMidis(this.scale, this.octave);
          const midi = scaleMidis[padIdx];
          if (typeof midi === "number") {
            this.pressedKeys.add(upper);
            this.heldPadMidis.add(midi);
            this._triggerPadMidi(midi, 0.88);
            const btn = padRow.querySelector(`button[data-pad-idx="${padIdx}"]`);
            if (btn) btn.classList.add("is-pressed");
          }
        }
      });

      global.addEventListener("keyup", (e) => {
        const upper = String(e.key || "").toUpperCase();
        if (!this.pressedKeys.has(upper)) return;
        this.pressedKeys.delete(upper);
        const padIdx = PAD_KEYS.indexOf(upper);
        const scaleMidis = buildScaleMidis(this.scale, this.octave);
        if (padIdx >= 0 && typeof scaleMidis[padIdx] === "number") {
          this.heldPadMidis.delete(scaleMidis[padIdx]);
        }
        this._syncRehearsalClock();
        const btn = padRow.querySelector(`button[data-pad-idx="${padIdx}"]`);
        if (btn) btn.classList.remove("is-pressed");
      });
    }

    _triggerPadMidi(midi, vel) {
      this._routeLiveStageNote([midi], vel);
    }

    // ---- Real-Time Ultrasonic Telemetry Bridge from app.js ----
    ingestTelemetry(t) {
      if (!this.tabActive) return;
      if (this.ribbonActive || this.liveSourceKind === "pad" || (this.stageView && this.stageView.isPointerActive())) return;

      const isActive = Boolean(
        t &&
          t.active &&
          (t.hz > 40 ||
            (Array.isArray(t.airHands) && t.airHands.length > 0) ||
            (typeof t.x === "number" && Number.isFinite(t.x) && t.zMm > 0))
      );
      if (!isActive) {
        if (this.liveSensor.active && this.liveSourceKind === "hw") {
          this.liveSourceKind = "none";
          this.liveSensor.active = false;
          this.liveSensor.midi = null;
          this.liveSensor.midis = [];
          this._updateSensorBarDom();
          this._syncRehearsalClock();
        }
        return;
      }

      const scaleMidis = buildScaleMidis(this.scale, this.octave);
      let baseMidis = [];
      if (
        this.playMode === "air_keys" &&
        Array.isArray(t.airHands) &&
        t.airHands.length > 0 &&
        scaleMidis.length > 0
      ) {
        const seen = new Set();
        for (let i = 0; i < t.airHands.length; i++) {
          const h = t.airHands[i];
          if (!h || typeof h.idx !== "number") continue;
          const zIdx = clamp(Math.floor(h.idx), 0, Math.min(5, scaleMidis.length - 1));
          const m = scaleMidis[zIdx];
          if (typeof m === "number" && !seen.has(m)) {
            seen.add(m);
            baseMidis.push(m);
          }
        }
      }
      if (baseMidis.length === 0) {
        let midi = null;
        if (typeof t.x === "number" && Number.isFinite(t.x) && scaleMidis.length > 0) {
          const nx = clamp(t.x, 0, 0.999);
          if (this.playMode === "air_keys") {
            const zoneIdx = clamp(Math.floor(nx * 6), 0, Math.min(5, scaleMidis.length - 1));
            midi = scaleMidis[zoneIdx];
          } else {
            const idx = clamp(Math.floor(nx * scaleMidis.length), 0, scaleMidis.length - 1);
            midi = scaleMidis[idx];
          }
        } else {
          midi = snapHzToScaleMidi(t.hz, this.scale);
        }
        if (midi != null) baseMidis = [midi];
      }

      const leadMidi = baseMidis.length > 0 ? baseMidis[0] : null;
      const zMm = Math.round(t.zMm || 180);
      const vel = clamp(1.0 - (zMm - 55) / 360, 0.22, 1.0);
      const prevSig = this.liveSensor.active
        ? (Array.isArray(this.liveSensor.midis) ? this.liveSensor.midis.join(",") : String(this.liveSensor.midi))
        : "";
      const nextSig = baseMidis.join(",");
      const changed = !this.liveSensor.active || prevSig !== nextSig;

      const rawX = Number(t.x);
      this.liveSourceKind = "hw";
      this.liveSensor = {
        active: baseMidis.length > 0,
        midi: leadMidi,
        midis: baseMidis,
        note: baseMidis.length > 0 ? baseMidis.map(midiToName).join("+") : "STANDBY",
        vel,
        zMm,
        x: clamp(Number.isFinite(rawX) ? rawX : 0.5, 0, 1),
      };

      const now = performance.now();
      if (this.sensorFeedEnabled && baseMidis.length > 0) {
        if (changed && now - this.lastSensorAuditionMs >= 45) {
          this._routeLiveStageNote(baseMidis, vel * 0.88, { replaceLatch: true });
          this.lastSensorAuditionMs = now;
        } else if (this.liveRhythmSync && this._rehearsalTimer === null) {
          this._syncRehearsalClock();
        }
      }

      if (changed || now - this.lastSensorUiUpdateMs >= 65) {
        this.lastSensorUiUpdateMs = now;
        this._updateSensorBarDom();
      }
    }

    _sampleLiveInput() {
      return this._collectLiveInputForClock();
    }

    _updateSensorBarDom() {
      const d = this.dom;
      const s = this.liveSensor;
      if (d.sensorDot) d.sensorDot.classList.toggle("is-live", s.active);
      if (s.active && s.midi != null) {
        if (d.sensorNote) d.sensorNote.textContent = `${s.note} (${s.midi})`;
        if (d.sensorDetail) d.sensorDetail.textContent = `Z ${s.zMm} mm · VEL ${Math.round(s.vel * 100)}%`;
        if (d.sensorRibbonFill) d.sensorRibbonFill.style.width = `${Math.round(clamp(s.x, 0.03, 1) * 100)}%`;
      } else {
        if (d.sensorNote) d.sensorNote.textContent = "STANDBY";
        if (d.sensorDetail) d.sensorDetail.textContent = "Z --- mm · VEL --%";
        if (d.sensorRibbonFill) d.sensorRibbonFill.style.width = "0%";
      }

      if (d.livePads) {
        const activeSet = new Set(
          Array.isArray(s.midis) && s.midis.length > 0
            ? s.midis
            : s.midi != null
            ? [s.midi]
            : []
        );
        d.livePads.querySelectorAll(".lp-pad-btn").forEach((btn) => {
          const m = Number(btn.dataset.midi);
          btn.classList.toggle("is-sensor-hit", Boolean(s.active && activeSet.has(m)));
        });
      }
    }

    // ---- Engine Callbacks ----
    _handleStep(stepPayload) {
      if (this.stageView) this.stageView.notifyStepPulse(performance.now());
      this._updateClockAndPlayheads(stepPayload);
    }

    _handleStateChange() {
      const st = this._getNormalizedState();
      if (st.playing) {
        this._stopRehearsalClock();
      }
      this._syncTransportControls();
      this._syncLiveRhythmSelect();
      this._syncRackInPlace();
      this._renderStepEditor();
      if (this.ioPanels) {
        this.ioPanels.renderSections();
        this.ioPanels.renderSongStats();
      }
      this._updateClockAndPlayheads();
    }

    _handleCycleBoundary(evt) {
      this._syncRackInPlace();
      this._renderStepEditor();
      if (!this.autoEvolve || !this.ioPanels || this.ioPanels.isAiComposeInFlight()) return;

      const reason = evt && evt.reason ? String(evt.reason) : "";
      const isRecOrOverdubDone =
        reason === "record_done" ||
        reason === "record_cycle_complete" ||
        reason === "overdub_cycle_complete" ||
        reason.includes("record") ||
        reason.includes("overdub");
      if (!isRecOrOverdubDone) return;

      const slots = this._getNormalizedSlots();
      const targetSlot = Number(this.dom.aiTarget.value) || 4;
      const hasPlayerMaterial = slots.some((s, idx) => idx !== targetSlot && s.events.length > 0);
      if (!hasPlayerMaterial) return;

      const role = this.dom.aiRole.value || "bass";
      this.ioPanels.runAiCompose({
        role,
        targetSlot,
        quantizeToNextBar: true,
        autoTriggered: true,
      });
    }

    // ---- Tab Lifecycle Hooks (AUD-16, AUD-17) ----
    onTabActivated() {
      this.tabActive = true;
      if (this.audioEngine && typeof this.audioEngine.unlock === "function") {
        this.audioEngine.unlock();
      }
      if (this.audioEngine && typeof this.audioEngine.setBpm === "function" && this.engine) {
        this.audioEngine.setBpm(this.engine.bpm);
      }
      if (this.engine && typeof this.engine.setSelectedSlot === "function") {
        this.engine.setSelectedSlot(this.selectedSlot);
      }
      this.syncActiveInstrumentToAudio(true, true);
      if (this.stageCtrl && typeof this.stageCtrl.setPlayMode === "function") {
        this.stageCtrl.setPlayMode(this.playMode);
      }
      if (this.stageView) {
        this.stageView.setActive(this.editorView === "stage");
      }
      this.refreshAll();
    }

    onTabDeactivated() {
      this.tabActive = false;
      this._stopRehearsalClock();
      if (this.stageView) {
        this.stageView.setActive(false);
      }
      if (this.engine) {
        const st = this._getNormalizedState();
        const slots = this._getNormalizedSlots();
        const anyRec = slots.some((s) => s.recState !== "IDLE");
        if (st.playing || anyRec) {
          this.engine.stop();
        }
      }
      this.ribbonActive = false;
      this.liveSourceKind = "none";
      this.pressedKeys.clear();
      this.heldPadMidis.clear();
      this._pointerPadMidi = null;
      this.liveSensor.active = false;
      this.liveSensor.midi = null;
      this.liveSensor.midis = [];
      if (this.dom && this.dom.livePads) {
        this.dom.livePads.querySelectorAll(".lp-pad-btn.is-pressed, .lp-pad-btn.is-sensor-hit").forEach((b) => {
          b.classList.remove("is-pressed", "is-sensor-hit");
        });
      }
      this._updateSensorBarDom();
      if (this.audioEngine && typeof this.audioEngine.allNotesOff === "function") {
        this.audioEngine.allNotesOff();
      }
    }

    // ---- Editor View, Instrument & Slot Coordination ----
    setEditorView(view) {
      this.editorView = view === "grid" ? "grid" : "stage";
      this._syncEditorViewDom();
      if (this.stageView) {
        this.stageView.setActive(this.tabActive && this.editorView === "stage");
      }
      this._renderStepEditor();
    }

    _syncEditorViewDom() {
      const d = this.dom;
      const isStage = this.editorView === "stage";
      if (d.btnViewStage) d.btnViewStage.classList.toggle("active", isStage);
      if (d.btnViewGrid) d.btnViewGrid.classList.toggle("active", !isStage);
      if (d.stageWrap) d.stageWrap.hidden = !isStage;
      if (d.gridToolbar) d.gridToolbar.hidden = isStage;
      if (d.stepGrid) d.stepGrid.hidden = isStage;
      if (d.barTabs) d.barTabs.hidden = isStage;
    }

    _renderInstPills() {
      const d = this.dom;
      if (!d.instPills) return;
      const slots = this._getNormalizedSlots();
      const slot = slots[this.selectedSlot];
      const activeInst = slot ? slot.instrument || "handpan" : "handpan";

      if (d.instCats) {
        d.instCats.querySelectorAll("button[data-lp-cat]").forEach((btn) => {
          const isAct = btn.dataset.lpCat === this.activeInstCategory;
          btn.classList.toggle("active", isAct);
          btn.setAttribute("aria-selected", isAct ? "true" : "false");
        });
      }

      const items = getInstruments().filter((ins) => ins.category === this.activeInstCategory);
      d.instPills.innerHTML = items
        .map((ins) => {
          const act = ins.id === activeInst ? " active" : "";
          return `<button type="button" class="lp-inst-pill${act}" data-lp-inst="${ins.id}">${ins.label}</button>`;
        })
        .join("");
    }

    syncActiveInstrumentToAudio(forceAudio, syncCategory) {
      const slots = this._getNormalizedSlots();
      const slot = slots[this.selectedSlot];
      if (!slot) return;
      const inst = slot.instrument || "handpan";

      if (syncCategory) {
        this.activeInstCategory = getInstrumentCategory(inst);
      }
      this._renderInstPills();

      if ((forceAudio || this.tabActive) && this.audioEngine && typeof this.audioEngine.setInstrument === "function") {
        this.audioEngine.setInstrument(inst);
      }
    }

    selectSlot(slotIdx) {
      const next = clamp(Number(slotIdx) || 0, 0, 5);
      const slots = this._getNormalizedSlots();
      this.selectedSlot = next;
      if (this.engine && typeof this.engine.setSelectedSlot === "function") {
        this.engine.setSelectedSlot(next);
      }
      if (this.selectedBar >= slots[next].bars) {
        this.selectedBar = 0;
      }
      this.syncActiveInstrumentToAudio(this.tabActive, true);
      this._syncLiveRhythmSelect();
      this._syncRackInPlace();
      this._renderStepEditor();
    }

    runAiCompose(opts) {
      if (this.ioPanels) {
        return this.ioPanels.runAiCompose(opts);
      }
      return Promise.resolve();
    }

    refreshAll() {
      this._syncEditorViewDom();
      this.syncActiveInstrumentToAudio(false, false);
      this._syncTransportControls();
      this._syncLiveRhythmSelect();
      this._syncAutoEvolveBtn();
      this._syncRackInPlace();
      this._renderLivePads();
      this._renderStepEditor();
      if (this.ioPanels) {
        this.ioPanels.renderSections();
        this.ioPanels.renderSongStats();
      }
      this._updateClockAndPlayheads();
      this._updateSensorBarDom();
    }

    _syncAutoEvolveBtn() {
      const btn = this.dom.btnAutoEvolve;
      if (!btn) return;
      btn.classList.toggle("is-evolve-on", this.autoEvolve);
      btn.setAttribute("aria-pressed", this.autoEvolve ? "true" : "false");
      btn.textContent = this.autoEvolve ? "AUTO-EVOLVE: ON (BEAT-1)" : "AUTO-EVOLVE: OFF";
    }

    _syncTransportControls() {
      const st = this._getNormalizedState();
      const d = this.dom;

      d.btnPlayLoop.classList.toggle("is-running", st.playing && st.mode === "loop");
      d.btnPlaySong.classList.toggle("is-running", st.playing && st.mode === "song");

      if (document.activeElement !== d.bpmSlider) d.bpmSlider.value = String(st.bpm);
      if (document.activeElement !== d.bpmInput) d.bpmInput.value = String(st.bpm);

      d.bpmPresets.querySelectorAll("button[data-bpm]").forEach((b) => {
        b.classList.toggle("active", Number(b.dataset.bpm) === st.bpm);
      });

      if (document.activeElement !== d.beatSelect && d.beatSelect.value !== st.beatPattern) {
        d.beatSelect.value = st.beatPattern;
      }

      if (d.timeSigSelect && document.activeElement !== d.timeSigSelect && d.timeSigSelect.value !== st.timeSig) {
        d.timeSigSelect.value = st.timeSig;
      }

      const volPct = Math.round(st.beatVolume * 100);
      if (document.activeElement !== d.beatVol) d.beatVol.value = String(volPct);
      d.beatVolVal.textContent = volPct + "%";
    }

    _syncRackInPlace() {
      const slots = this._getNormalizedSlots();
      const spb = this._getNormalizedState().stepsPerBar || 16;
      let activeCount = 0;

      for (let i = 0; i < 6; i++) {
        const s = slots[i];
        const card = this.slotCardEls[i];
        if (!card) continue;
        if (s.events.length > 0) activeCount++;

        card.classList.toggle("is-selected", i === this.selectedSlot);
        card.dataset.rec = s.recState;

        const nameInput = card.querySelector('input[data-field="name"]');
        if (nameInput && document.activeElement !== nameInput) {
          nameInput.value = s.name;
        }

        const roleEl = card.querySelector('[data-el="role"]');
        if (roleEl) {
          const isAi = s.role === "ai";
          roleEl.textContent = isAi ? "AI" : "PLAYER";
          roleEl.classList.toggle("is-ai", isAi);
        }

        const recTag = card.querySelector('[data-el="recTag"]');
        if (recTag) {
          if (s.recState === "ARMED") {
            recTag.dataset.state = "ARMED";
            recTag.textContent = "ARMED->B1";
          } else if (s.recState === "RECORDING") {
            recTag.dataset.state = "RECORDING";
            recTag.textContent = "REC";
          } else if (s.recState === "OVERDUBBING") {
            recTag.dataset.state = "OVERDUBBING";
            recTag.textContent = "OVERDUB";
          } else if (s.hasPending) {
            recTag.dataset.state = "PENDING";
            recTag.textContent = "NEXT BAR";
          } else {
            recTag.dataset.state = "IDLE";
            recTag.textContent = s.events.length > 0 ? `${s.events.length} EV` : "EMPTY";
          }
        }

        const instSel = card.querySelector('select[data-field="instrument"]');
        if (instSel && document.activeElement !== instSel) instSel.value = s.instrument;

        const barsSel = card.querySelector('select[data-field="bars"]');
        if (barsSel && document.activeElement !== barsSel) barsSel.value = String(s.bars);

        const qSel = card.querySelector('select[data-field="quantize"]');
        if (qSel && document.activeElement !== qSel) qSel.value = s.quantize;

        const volIn = card.querySelector('input[data-field="volume"]');
        if (volIn && document.activeElement !== volIn) {
          volIn.value = String(Math.round(s.volume * 100));
        }

        const btnRec = card.querySelector('button[data-act="rec"]');
        if (btnRec) {
          const isRec = s.recState === "RECORDING" || s.recState === "OVERDUBBING";
          const isArmed = s.recState === "ARMED";
          btnRec.classList.toggle("active", isRec);
          btnRec.classList.toggle("is-armed", isArmed);
          btnRec.textContent = isRec ? "STOP" : isArmed ? "ARMED" : s.events.length > 0 ? "DUB" : "REC";
        }

        const btnMute = card.querySelector('button[data-act="mute"]');
        if (btnMute) btnMute.classList.toggle("active", s.muted);

        const btnSolo = card.querySelector('button[data-act="solo"]');
        if (btnSolo) btnSolo.classList.toggle("active", s.solo);

        const occupied = new Array(16).fill(false);
        const totalSteps = Math.max(4, s.totalSteps || s.bars * spb);
        for (let k = 0; k < s.events.length; k++) {
          const ev = s.events[k];
          if (ev && Array.isArray(ev.midis) && ev.midis.length > 0) {
            const bucket = Math.floor(((ev.step % totalSteps) / totalSteps) * 16);
            occupied[clamp(bucket, 0, 15)] = true;
          }
        }
        const dots = card.querySelectorAll(".lp-mini-dot");
        const isAi = s.role === "ai";
        dots.forEach((dot, dIdx) => {
          dot.classList.toggle("has-note", occupied[dIdx]);
          dot.classList.toggle("is-ai", isAi);
        });
      }

      this.dom.rackSummary.textContent = `ACTIVE ${activeCount}/6`;

      if (this.dom.stageWrap) {
        const anyRec = slots.find((s) => s.recState === "RECORDING" || s.recState === "OVERDUBBING");
        const anyArmed = slots.find((s) => s.recState === "ARMED");
        this.dom.stageWrap.dataset.recState = anyRec
          ? anyRec.recState
          : anyArmed
          ? "ARMED"
          : "IDLE";
      }
      this.syncActiveInstrumentToAudio(false, false);
    }

    _renderStepEditor() {
      if (this.gridView) {
        this.gridView.render();
      }
    }

    _renderLivePads() {
      const sc = getScaleDef(this.scale);
      const rootPc = ((Number(sc.rootPc) || 0) % 12 + 12) % 12;
      const midis = buildScaleMidis(this.scale, this.octave);
      this.dom.livePads.innerHTML = midis
        .map((midi, idx) => {
          const isRoot = ((midi % 12) + 12) % 12 === rootPc ? " is-root" : "";
          const keyHint = PAD_KEYS[idx] || "";
          return `
            <button type="button" class="lp-pad-btn mono${isRoot}" data-pad-idx="${idx}" data-midi="${midi}" title="${midiToName(midi)} (키보드 ${keyHint})">
              <span class="lp-pad-note">${midiToName(midi)}</span>
              <span class="lp-pad-key">[${keyHint}]</span>
            </button>`;
        })
        .join("");
    }

    _updateClockAndPlayheads(stepPayload) {
      const st = this._getNormalizedState();
      const slots = this._getNormalizedSlots();
      const d = this.dom;

      const isCountingIn = Boolean((stepPayload && stepPayload.isCountingIn) || st.isCountingIn);
      const countInLeft =
        stepPayload && typeof stepPayload.countInBeatsLeft === "number"
          ? stepPayload.countInBeatsLeft
          : st.countInBeatsLeft;
      const gs =
        stepPayload && typeof stepPayload.globalStep16 === "number"
          ? stepPayload.globalStep16
          : st.globalStep16;
      const spb =
        stepPayload && typeof stepPayload.stepsPerBar === "number"
          ? stepPayload.stepsPerBar
          : st.stepsPerBar || 16;
      const bpb = Math.round(spb / 4);

      if (isCountingIn && countInLeft > 0) {
        const ciBeat = stepPayload && stepPayload.beat ? stepPayload.beat : (bpb + 1) - countInLeft;
        const ciStep = String(stepPayload && stepPayload.step1Based ? stepPayload.step1Based : 1).padStart(2, "0");
        d.clockReadout.textContent = `COUNT-IN · BEAT ${ciBeat} · STEP ${ciStep}`;
      } else {
        const barNum = String(Math.floor(gs / spb) + 1).padStart(2, "0");
        const beatNum = Math.floor((gs % spb) / 4) + 1;
        const stepNum = String((gs % spb) + 1).padStart(2, "0");
        d.clockReadout.textContent = `BAR ${barNum} · BEAT ${beatNum} · STEP ${stepNum}`;
      }

      const anyRecording = slots.some((s) => s.recState === "RECORDING" || s.recState === "OVERDUBBING");
      const anyArmed = slots.some((s) => s.recState === "ARMED");

      if (isCountingIn && countInLeft > 0) {
        d.transportBadge.dataset.mode = "countin";
        d.transportBadge.textContent = `COUNT-IN ${countInLeft}`;
      } else if (anyRecording) {
        d.transportBadge.dataset.mode = "recording";
        d.transportBadge.textContent = "REC · QUANTIZED";
      } else if (anyArmed) {
        d.transportBadge.dataset.mode = "armed";
        d.transportBadge.textContent = "ARMED -> BEAT 1";
      } else if (st.playing) {
        d.transportBadge.dataset.mode = st.mode;
        d.transportBadge.textContent = st.mode === "song" ? "SONG PLAY" : "LOOP PLAY";
      } else {
        d.transportBadge.dataset.mode = "stopped";
        d.transportBadge.textContent = "STOPPED";
      }

      // Update mini-step playhead across 6 slot cards
      for (let i = 0; i < 6; i++) {
        const card = this.slotCardEls[i];
        if (!card) continue;
        const totalSteps = Math.max(4, slots[i].totalSteps || slots[i].bars * spb);
        const sStep =
          stepPayload && Array.isArray(stepPayload.slotSteps) && typeof stepPayload.slotSteps[i] === "number"
            ? stepPayload.slotSteps[i]
            : gs % totalSteps;
        const headBucket = st.playing && !isCountingIn ? Math.floor((sStep / totalSteps) * 16) : -1;
        const dots = card.querySelectorAll(".lp-mini-dot");
        dots.forEach((dot, dIdx) => dot.classList.toggle("is-head", dIdx === headBucket));
      }

      if (this.gridView) this.gridView.updatePlayhead(stepPayload);
      if (this.ioPanels) this.ioPanels.updatePlayingSection(stepPayload);
    }

    _applyLoadedProject(proj) {
      if (!proj || typeof proj !== "object") return;
      this.currentProjectId = proj.id || null;
      if (proj.name && this.dom.projectName) this.dom.projectName.value = proj.name;
      const scales = getScales();
      if (proj.scale && scales[proj.scale]) {
        this.scale = proj.scale;
        if (this.dom.scaleSelect && Array.from(this.dom.scaleSelect.options).some((o) => o.value === proj.scale)) {
          this.dom.scaleSelect.value = proj.scale;
        }
      }
      if (typeof proj.autoEvolve === "boolean") {
        this.autoEvolve = proj.autoEvolve;
      }
      this.engine.loadProjectJson(proj);
      this.selectedBar = 0;
      this.refreshAll();
    }
  }

  global.PrismLoopPadUI = PrismLoopPadUI;
})(typeof window !== "undefined" ? window : globalThis);
