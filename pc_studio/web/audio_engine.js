/* PRISM Studio Offline Polyphonic WebAudio Synthesizer Facade (6 Voices, 30 Instruments)
 * Thin stateful facade owning AudioContext, master/reverb/limiter/analyser graph,
 * ChimeraVocalBridge lifecycle, and continuous voice pools; delegates DSP, beats, and
 * 30-instrument synthesis to PrismCatalog, PrismAudioCore, PrismAudioBeats, PrismAudioSynths.
 * Zero external CDN dependencies. Compatible with browser (window) and Node (globalThis).
 */
(function (global) {
  "use strict";

  const FALLBACK_BEAT_PATTERNS = [
    "off", "click", "lofi", "house", "trap", "bossa", "breakbeat", "carol_jingle", "carol_waltz",
  ];
  const FALLBACK_INSTRUMENTS = [
    "handpan", "pad", "laserharp", "marimba", "harp", "piano", "violin", "trumpet", "vocal",
    "drum_club", "drum_808", "perc_latin",
    "supersaw", "acid303", "house_stab", "pluck_edm", "rave_horn",
    "sub808", "reese_bass", "wobble_bass", "fm_slap",
    "epiano", "chiptune", "dist_guitar",
    "sleigh_bells", "celesta", "music_box", "church_organ", "tubular_bells", "warm_strings",
  ];
  const FALLBACK_NEW_SYNTH_SET = new Set(FALLBACK_INSTRUMENTS.slice(9));

  function _catalog() {
    return global.PrismCatalog || null;
  }

  function _core() {
    return global.PrismAudioCore || null;
  }

  function _beats() {
    return global.PrismAudioBeats || null;
  }

  function _synths() {
    return global.PrismAudioSynths || null;
  }

  function _getBeatPatterns() {
    const cat = _catalog();
    return cat && Array.isArray(cat.BEAT_PATTERN_IDS) ? cat.BEAT_PATTERN_IDS.slice() : FALLBACK_BEAT_PATTERNS.slice();
  }

  function _getInstruments() {
    const cat = _catalog();
    return cat && Array.isArray(cat.INSTRUMENT_IDS) ? cat.INSTRUMENT_IDS.slice() : FALLBACK_INSTRUMENTS.slice();
  }

  function _isNewSynthInstrument(inst) {
    const cat = _catalog();
    const set = cat && cat.NEW_SYNTH_INSTRUMENTS ? cat.NEW_SYNTH_INSTRUMENTS : FALLBACK_NEW_SYNTH_SET;
    return set.has(inst);
  }

  function _clamp(v, lo, hi) {
    const c = _core();
    return c && typeof c.clamp === "function" ? c.clamp(v, lo, hi) : Math.max(lo, Math.min(hi, v));
  }

  function _midiToHz(midi) {
    const c = _core();
    return c && typeof c.midiToHz === "function" ? c.midiToHz(midi) : 440 * Math.pow(2, (midi - 69) / 12);
  }

  function _hzToMidi(hz) {
    const c = _core();
    if (c && typeof c.hzToMidi === "function") return c.hzToMidi(hz);
    if (!hz || hz <= 0) return 60;
    return Math.round(69 + 12 * Math.log2(hz / 440));
  }

  function _createConcertHallIR(ctx, durationSec, decayRate) {
    return _core().createConcertHallIR(ctx, durationSec, decayRate);
  }

  function _createNoiseBuffer(ctx, durationSec) {
    return _core().createNoiseBuffer(ctx, durationSec);
  }

  function _encodeWav16Bit(audioBuffer) {
    return _core().encodeWav16Bit(audioBuffer);
  }

  function _encodeWav16BitBytes(audioBuffer) {
    return _core().encodeWav16BitBytes(audioBuffer);
  }

  const MAX_POLY_VOICES = (_core() && _core().MAX_POLY_VOICES) || 6;

  class PrismAudioEngine {
    constructor() {
      this.ctx = null;
      this.initialized = false;
      this.audioMode = "pc"; // "pc" | "hw"
      this.instrument = "handpan";
      this.volume = 0.76;
      this.vibratoDepth = 0.30; // 0..1
      this.reverbMix = 0.42; // 0..1
      this.bpm = 96;

      this.currentHz = 440;
      this.currentAmp = 0;
      this.isPlaying = false;
      this.activePianoMidis = new Set();
      this.activeHarpMidis = new Set();
      this.activeHandpanMidis = new Set();
      this.activeMarimbaMidis = new Set();
      this.activeLaserMidis = new Set();
      this.activeSynthMidis = new Set();
      this.lastTriggerSeqMap = new Map();
      this.padVoices = [];
      this.padLp = null;

      // CHIMERA Vocal Synth state
      this.vocalLyricsText = "아리랑 아리랑 아라리요 아리랑 고개로 넘어간다";
      this.vocalSyllables = [];
      this.vocalSylIdx = 0;
      this.vocalLyricMode = "auto_beat"; // "auto_beat" | "hand_tap"
      this.vocalBpm = 92;
      this.vocalBody = "female"; // "female" | "male" | "child"
      this.vocalActiveTag = 0;
      this.vocalHeldMidi = -1;
      this.vocalHeldSyl = null;
      this.vocalLastBeatPerf = 0;
      this.vocalReady = false;
      this.vocalError = null;
      this.onVocalStateChange = null;

      // Audio graph nodes
      this.masterGain = null;
      this.dryGain = null;
      this.wetGain = null;
      this.convolver = null;
      this.compressor = null;
      this.analyser = null;
      this.voiceMixBus = null;
      this.noiseBuffer = null;

      // Polyphonic continuous voice pools (Theremin is lazy-allocated per AUD-03)
      this.thereminVoices = [];
      this.violinVoices = [];
      this.violinBowGain = null;
      this.trumpetVoices = [];
      this.trumpetDynLp = null;

      this.lfo = null;
      this.lfoGainTheremin = null;
      this.lfoGainViolin = null;
      this.lfoGainTrumpet = null;
    }

    isUnlocked() {
      return Boolean(this.ctx && this.ctx.state === "running");
    }

    unlock() {
      if (!this.initialized) {
        this._initGraph();
      }
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      if (this.instrument === "vocal") {
        this._ensureVocalReady();
      }
      return this.isUnlocked();
    }

    _ensureVocalReady() {
      const core = _core();
      const bridge = core ? core.getVocalBridge() : global.ChimeraVocalBridge;
      if (!bridge) return;
      if (bridge.ready) {
        this.vocalReady = true;
        if (core) {
          core.safeVocalSetVolume(this.audioMode === "pc" ? this.volume : 0);
          core.safeVocalSetVibratoDepth(this.vibratoDepth);
          core.safeVocalSetBody(this.vocalBody);
        }
        if (this.vocalSyllables.length === 0 && this.vocalLyricsText) {
          this.setVocalLyrics(this.vocalLyricsText);
        }
        return;
      }
      bridge
        .init()
        .then(() => {
          this.vocalReady = true;
          this.vocalError = null;
          if (core) {
            core.safeVocalSetVolume(this.audioMode === "pc" ? this.volume : 0);
            core.safeVocalSetVibratoDepth(this.vibratoDepth);
            core.safeVocalSetBody(this.vocalBody);
          }
          this.setVocalLyrics(this.vocalLyricsText);
          this._emitVocalState();
        })
        .catch((err) => {
          this.vocalError = String(err);
          this._emitVocalState();
        });
    }

    _emitVocalState() {
      if (typeof this.onVocalStateChange === "function") {
        this.onVocalStateChange({
          ready: this.vocalReady,
          error: this.vocalError,
          syllables: this.vocalSyllables,
          sylIdx: this.vocalSylIdx,
          activeText: this.vocalHeldSyl ? this.vocalHeldSyl.text : "",
        });
      }
    }

    setVocalLyrics(text) {
      this.vocalLyricsText = String(text || "").trim();
      const bridge = global.ChimeraVocalBridge;
      if (bridge && bridge.ready) {
        this.vocalSyllables = bridge.parseLyrics(this.vocalLyricsText, "en");
      } else {
        this.vocalSyllables = [];
      }
      this.vocalSylIdx = 0;
      this._emitVocalState();
      return this.vocalSyllables;
    }

    setVocalConfig({ lyricMode, bpm, body }) {
      if (lyricMode === "auto_beat" || lyricMode === "hand_tap") {
        this.vocalLyricMode = lyricMode;
      }
      if (typeof bpm === "number" && Number.isFinite(bpm)) {
        this.vocalBpm = _clamp(Math.round(bpm), 50, 160);
      }
      if (body === "female" || body === "male" || body === "child") {
        this.vocalBody = body;
        const core = _core();
        if (core) core.safeVocalSetBody(body);
      }
    }

    resetVocalCursor() {
      this.vocalSylIdx = 0;
      this.vocalLastBeatPerf = 0;
      this._emitVocalState();
    }

    getCurrentVocalSyllableText() {
      if (this.instrument !== "vocal") return "";
      if (this.vocalHeldSyl && this.vocalHeldSyl.text) return this.vocalHeldSyl.text;
      if (this.vocalSyllables.length > 0) {
        const s = this.vocalSyllables[this.vocalSylIdx % this.vocalSyllables.length];
        return s ? s.text : "";
      }
      return "";
    }

    _releaseVocal() {
      const core = _core();
      if (core && this.vocalActiveTag) {
        core.safeVocalNoteOff(this.vocalHeldSyl, this.vocalHeldMidi, this.vocalActiveTag);
      }
      this.vocalActiveTag = 0;
      this.vocalHeldMidi = -1;
      this.vocalHeldSyl = null;
      this._emitVocalState();
    }

    _clearActiveNoteSets() {
      this.activePianoMidis.clear();
      this.activeHarpMidis.clear();
      this.activeHandpanMidis.clear();
      this.activeMarimbaMidis.clear();
      this.activeLaserMidis.clear();
      this.activeSynthMidis.clear();
      this.lastTriggerSeqMap.clear();
    }

    _mutePool(pool, now, tc) {
      const synths = _synths();
      if (synths && typeof synths.mutePool === "function") {
        synths.mutePool(pool, now, tc);
      } else if (Array.isArray(pool)) {
        for (let i = 0; i < pool.length; i++) {
          if (pool[i] && pool[i].outGain) {
            pool[i].outGain.gain.setTargetAtTime(0, now, tc);
          }
        }
      }
    }

    _muteAllContinuousPools(now, fastTc = 0.015, padTc = 0.04) {
      this._mutePool(this.thereminVoices, now, fastTc);
      this._mutePool(this.violinVoices, now, fastTc);
      this._mutePool(this.trumpetVoices, now, fastTc);
      this._mutePool(this.padVoices, now, padTc);
      if (this.violinBowGain) {
        this.violinBowGain.gain.setTargetAtTime(0, now, fastTc);
      }
    }

    /**
     * AUD-02 / AUD-16: Immediately silence all continuous pools, active note trackers,
     * and ChimeraVocalBridge speech/notes on tab handoff or stop.
     */
    allNotesOff() {
      if (this.initialized && this.ctx) {
        const now = this.ctx.currentTime;
        this._muteAllContinuousPools(now, 0.012, 0.025);
      }
      this._releaseVocal();
      const core = _core();
      if (core && typeof core.safeVocalStopAll === "function") {
        core.safeVocalStopAll();
      } else if (global.ChimeraVocalBridge && global.ChimeraVocalBridge.ready && typeof global.ChimeraVocalBridge.stopAll === "function") {
        try {
          global.ChimeraVocalBridge.stopAll();
        } catch (_err) {}
      }
      this._clearActiveNoteSets();
      this.isPlaying = false;
      this.currentAmp = 0;
    }

    _ensureThereminPool() {
      if (!this.initialized || !this.ctx || !this.voiceMixBus || this.thereminVoices.length > 0) {
        return;
      }
      const synths = _synths();
      if (!synths || typeof synths.buildThereminPool !== "function") return;
      const built = synths.buildThereminPool(this.ctx, this.voiceMixBus, this.lfo, MAX_POLY_VOICES);
      this.thereminVoices = built.voices;
      this.lfoGainTheremin = built.lfoGain;
      this._applyMixParams();
    }

    _initGraph() {
      const core = _core();
      const synths = _synths();
      const ctx = core ? core.createAudioContext() : null;
      if (!ctx) return;

      this.ctx = ctx;
      this.noiseBuffer = core.createNoiseBuffer(ctx, 2.0);

      // Master chain: voiceMixBus -> (dry + convolver wet) -> masterGain -> compressor -> analyser -> destination
      this.voiceMixBus = ctx.createGain();
      this.voiceMixBus.gain.value = 0.9;

      this.dryGain = ctx.createGain();
      this.wetGain = ctx.createGain();
      this.convolver = ctx.createConvolver();
      this.convolver.buffer = core.createConcertHallIR(ctx, 2.1, 2.8);

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.audioMode === "pc" ? this.volume : 0.0;

      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.14;

      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.78;

      this.voiceMixBus.connect(this.dryGain);
      this.voiceMixBus.connect(this.convolver);
      this.convolver.connect(this.wetGain);

      this.dryGain.connect(this.masterGain);
      this.wetGain.connect(this.masterGain);
      this.masterGain.connect(this.compressor);
      this.compressor.connect(this.analyser);
      this.analyser.connect(ctx.destination);

      // Shared vibrato LFO (5.8 Hz)
      this.lfo = ctx.createOscillator();
      this.lfo.type = "sine";
      this.lfo.frequency.value = 5.8;

      // AUD-03: theremin pool is lazy-allocated only when setInstrument("theremin") is called
      if (synths) {
        const vPool = synths.buildViolinPool(ctx, this.voiceMixBus, this.lfo, this.noiseBuffer, MAX_POLY_VOICES);
        this.violinVoices = vPool.voices;
        this.lfoGainViolin = vPool.lfoGain;
        this.violinBowGain = vPool.bowGain;

        const tPool = synths.buildTrumpetPool(ctx, this.voiceMixBus, this.lfo, MAX_POLY_VOICES);
        this.trumpetVoices = tPool.voices;
        this.lfoGainTrumpet = tPool.lfoGain;
        this.trumpetDynLp = tPool.dynLp;

        const pPool = synths.buildPadPool(ctx, this.voiceMixBus, MAX_POLY_VOICES);
        this.padVoices = pPool.voices;
        this.padLp = pPool.padLp;
      }

      this.lfo.start();
      this.initialized = true;
      if (this.instrument === "theremin") {
        this._ensureThereminPool();
      }
      this._applyMixParams();
    }

    _applyMixParams() {
      if (!this.initialized) return;
      const now = this.ctx.currentTime;
      const targetMaster = this.audioMode === "pc" ? this.volume : 0.0;
      this.masterGain.gain.setTargetAtTime(targetMaster, now, 0.015);
      this.dryGain.gain.setTargetAtTime(1.0 - this.reverbMix * 0.45, now, 0.02);
      this.wetGain.gain.setTargetAtTime(this.reverbMix * 0.85, now, 0.02);

      const hzRef = _clamp(this.currentHz || 440, 110, 1800);
      const vibHz = hzRef * 0.018 * this.vibratoDepth;
      if (this.lfoGainTheremin) this.lfoGainTheremin.gain.setTargetAtTime(vibHz * 1.15, now, 0.03);
      if (this.lfoGainViolin) this.lfoGainViolin.gain.setTargetAtTime(vibHz * 0.95, now, 0.03);
      if (this.lfoGainTrumpet) this.lfoGainTrumpet.gain.setTargetAtTime(vibHz * 0.6, now, 0.03);

      const core = _core();
      if (core) {
        core.safeVocalSetVolume(this.audioMode === "pc" ? this.volume : 0);
        core.safeVocalSetVibratoDepth(this.vibratoDepth);
      }
    }

    setAudioMode(mode) {
      this.audioMode = mode === "hw" ? "hw" : "pc";
      const core = _core();
      if (core) {
        core.safeVocalSetVolume(this.audioMode === "pc" ? this.volume : 0);
        if (this.audioMode === "hw") {
          this._releaseVocal();
          core.safeVocalStopAll();
        }
      }
      if (this.initialized) {
        const now = this.ctx.currentTime;
        const target = this.audioMode === "pc" ? this.volume : 0.0;
        this.masterGain.gain.setTargetAtTime(target, now, 0.012);
        if (this.audioMode === "hw") {
          this._muteAllContinuousPools(now, 0.012, 0.04);
          this._clearActiveNoteSets();
        }
      }
    }

    setInstrument(name) {
      const validIds = _getInstruments();
      if (name !== "theremin" && !validIds.includes(name)) return;
      if (this.instrument === "vocal" && name !== "vocal") {
        this._releaseVocal();
        const core = _core();
        if (core) core.safeVocalStopAll();
      }
      this.instrument = name;
      this._clearActiveNoteSets();
      if (name === "vocal") {
        this._ensureVocalReady();
      } else if (name === "theremin" && this.initialized) {
        this._ensureThereminPool();
      }
      if (this.initialized) {
        const now = this.ctx.currentTime;
        if (name !== "theremin") this._mutePool(this.thereminVoices, now, 0.02);
        if (name !== "violin") {
          this._mutePool(this.violinVoices, now, 0.02);
          if (this.violinBowGain) this.violinBowGain.gain.setTargetAtTime(0, now, 0.02);
        }
        if (name !== "trumpet") this._mutePool(this.trumpetVoices, now, 0.02);
        if (name !== "pad") this._mutePool(this.padVoices, now, 0.06);
      }
    }

    setParams({ volume, vibrato, reverb }) {
      if (typeof volume === "number") this.volume = _clamp(volume, 0, 1);
      if (typeof vibrato === "number") this.vibratoDepth = _clamp(vibrato, 0, 1);
      if (typeof reverb === "number") this.reverbMix = _clamp(reverb, 0, 1);
      this._applyMixParams();
    }

    setBpm(bpm) {
      const n = Number(bpm);
      if (Number.isFinite(n)) {
        this.bpm = _clamp(Math.round(n), 50, 200);
      }
      return this.bpm;
    }

    triggerBeatTick(step16, backingMode) {
      if (!this.initialized || this.audioMode !== "pc" || !this.dryGain) return;
      if (!backingMode || backingMode === "off") return;
      this.triggerBeatStep(step16, backingMode, this.ctx.currentTime, this.ctx, this.dryGain, this.noiseBuffer, 1.0);
    }

    triggerBeatStep(step16, pattern, whenSec, targetCtx, targetDest, targetNoiseBuf, gainScale = 1.0) {
      const isOffline = Boolean(targetCtx && targetCtx !== this.ctx);
      if (!isOffline) {
        if (!this.initialized || this.audioMode !== "pc" || !this.ctx || !this.dryGain) {
          return false;
        }
      }
      if (!pattern || pattern === "off") return false;

      const ctx = isOffline ? targetCtx : this.ctx;
      const dest = targetDest || (isOffline ? ctx.destination : this.dryGain);
      const noiseBuf = targetNoiseBuf || (!isOffline ? this.noiseBuffer : null);
      const beats = _beats();
      if (!beats || typeof beats.triggerBeatStep !== "function") return false;
      return beats.triggerBeatStep(ctx, dest, noiseBuf, step16, pattern, whenSec, gainScale);
    }

    triggerScheduledNote(
      instrument,
      midi,
      velocity,
      durationSec,
      whenSec,
      targetCtx,
      targetDest,
      targetNoiseBuf,
      bpmOverride
    ) {
      const isOffline = Boolean(targetCtx && targetCtx !== this.ctx);
      if (!isOffline) {
        if (!this.initialized || this.audioMode !== "pc" || !this.ctx || !this.voiceMixBus) {
          return false;
        }
      }
      const ctx = isOffline ? targetCtx : this.ctx;
      const dest = targetDest || (isOffline ? ctx.destination : this.voiceMixBus);
      const noiseBuffer = targetNoiseBuf || (!isOffline ? this.noiseBuffer : null);
      const synths = _synths();
      if (!synths || typeof synths.triggerScheduledNote !== "function") return false;
      const bpmVal = typeof bpmOverride === "number" && Number.isFinite(bpmOverride) ? bpmOverride : this.bpm;
      return synths.triggerScheduledNote(
        { ctx, dest, noiseBuffer },
        { instrument, midi, velocity, durationSec, whenSec, bpm: bpmVal }
      );
    }

    createOfflineMixGraph(offlineCtx, options = {}) {
      const core = _core();
      const opts = Object.assign({}, options, {
        reverbMix: typeof options.reverbMix === "number" ? options.reverbMix : this.reverbMix,
      });
      return core.createOfflineMixGraph(offlineCtx, opts);
    }

    encodeWav16Bit(audioBuffer) {
      return _encodeWav16Bit(audioBuffer);
    }

    async renderOfflineGraph({
      bpm = 96,
      totalSteps = 32,
      stepEvents = [],
      beatSteps = [],
      reverbMix,
      volume = 0.88,
      sampleRate = 44100,
      tailSec = 1.6,
      OfflineAudioContextClass = null,
    } = {}) {
      const OfflineCtx =
        OfflineAudioContextClass || global.OfflineAudioContext || global.webkitOfflineAudioContext;
      if (!OfflineCtx) {
        throw new Error("OfflineAudioContext is not available in this environment");
      }

      const safeBpm = _clamp(typeof bpm === "number" && Number.isFinite(bpm) ? bpm : 96, 60, 160);
      const safeTotalSteps = Math.max(1, Math.floor(totalSteps || 16));
      const stepSec = 60 / safeBpm / 4;
      const totalDurationSec = safeTotalSteps * stepSec + Math.max(0.2, tailSec);
      const totalFrames = Math.max(1, Math.ceil(totalDurationSec * sampleRate));

      const offlineCtx = new OfflineCtx(2, totalFrames, sampleRate);
      const graph = this.createOfflineMixGraph(offlineCtx, {
        volume,
        reverbMix: typeof reverbMix === "number" ? reverbMix : this.reverbMix,
      });

      if (Array.isArray(beatSteps)) {
        for (let i = 0; i < beatSteps.length; i++) {
          const b = beatSteps[i];
          if (!b || !b.pattern || b.pattern === "off") continue;
          const absStep = typeof b.step === "number" ? b.step : 0;
          const step16 = typeof b.step16 === "number" ? b.step16 : absStep % 16;
          const whenSec = Math.max(0, absStep * stepSec);
          const gScale = typeof b.gainScale === "number" ? b.gainScale : 1.0;
          this.triggerBeatStep(
            step16,
            b.pattern,
            whenSec,
            offlineCtx,
            graph.dryGain,
            graph.noiseBuffer,
            gScale
          );
        }
      }

      if (Array.isArray(stepEvents)) {
        for (let i = 0; i < stepEvents.length; i++) {
          const ev = stepEvents[i];
          if (!ev) continue;
          const absStep = typeof ev.step === "number" ? ev.step : 0;
          const whenSec = Math.max(0, absStep * stepSec);
          const gateSteps = _clamp(typeof ev.gateSteps === "number" ? ev.gateSteps : 2, 1, 32);
          const durSec =
            typeof ev.durationSec === "number" && ev.durationSec > 0
              ? ev.durationSec
              : Math.max(0.06, gateSteps * stepSec * 0.92);
          const slotVol = typeof ev.volume === "number" ? _clamp(ev.volume, 0, 1.5) : 0.85;
          const rawVel = typeof ev.vel === "number" ? _clamp(ev.vel, 0.05, 1.0) : 0.8;
          const midis = Array.isArray(ev.midis)
            ? ev.midis
            : typeof ev.midi === "number"
              ? [ev.midi]
              : [];
          if (midis.length === 0) continue;
          const polyScale = midis.length > 1 ? 1 / Math.pow(midis.length, 0.35) : 1;
          const effVel = _clamp(rawVel * slotVol * polyScale, 0.05, 1.0);

          for (let m = 0; m < midis.length; m++) {
            this.triggerScheduledNote(
              ev.instrument || "handpan",
              midis[m],
              effVel,
              durSec,
              whenSec,
              offlineCtx,
              graph.voiceMixBus,
              graph.noiseBuffer,
              safeBpm
            );
          }
        }
      }

      const renderedBuffer = await offlineCtx.startRendering();
      return _encodeWav16Bit(renderedBuffer);
    }

    async renderOfflineWav(opts) {
      return this.renderOfflineGraph(opts);
    }

    updateVoices(voices) {
      const clean = [];
      const seenMidi = new Map();
      if (Array.isArray(voices)) {
        for (let i = 0; i < voices.length; i++) {
          const v = voices[i];
          if (!v || !v.hz || v.hz < 40 || !v.amp || v.amp <= 0.01) continue;
          const hz = _clamp(v.hz, 65, 3600);
          const amp = _clamp(v.amp, 0, 1);
          const midi = typeof v.midi === "number" ? v.midi : _hzToMidi(hz);
          const zNorm = typeof v.zNorm === "number" ? _clamp(v.zNorm, 0, 1) : amp;
          const triggerSeq = typeof v.triggerSeq === "number" ? v.triggerSeq : 0;
          const beatLocked = Boolean(v.beatLocked);
          const beatDurSec = typeof v.beatDurSec === "number" && v.beatDurSec > 0 ? v.beatDurSec : 0;
          const strumDir = v.strumDir === -1 ? -1 : 1;
          const strumMs = typeof v.strumMs === "number" ? _clamp(v.strumMs, 16, 65) : 28;
          if (seenMidi.has(midi)) {
            const idx = seenMidi.get(midi);
            if (amp > clean[idx].amp) clean[idx].amp = amp;
            if (triggerSeq > clean[idx].triggerSeq) clean[idx].triggerSeq = triggerSeq;
            if (beatLocked) clean[idx].beatLocked = true;
            if (beatDurSec > 0) clean[idx].beatDurSec = beatDurSec;
          } else if (clean.length < MAX_POLY_VOICES) {
            seenMidi.set(midi, clean.length);
            clean.push({ midi, hz, amp, zNorm, triggerSeq, beatLocked, beatDurSec, strumDir, strumMs });
          }
        }
      }

      this.isPlaying = clean.length > 0;
      if (!this.initialized) return;

      const now = this.ctx.currentTime;
      if (this.audioMode !== "pc") {
        this.masterGain.gain.setTargetAtTime(0, now, 0.012);
        this.activePianoMidis.clear();
        this.activeHarpMidis.clear();
        this.activeSynthMidis.clear();
        if (this.vocalActiveTag) this._releaseVocal();
        return;
      }

      const activeCount = clean.length;
      const polyScale = activeCount > 0 ? 1 / Math.sqrt(activeCount) : 1;
      const leadHz = activeCount > 0 ? clean[0].hz : this.currentHz;
      let maxAmp = 0;
      for (let i = 0; i < activeCount; i++) {
        if (clean[i].amp > maxAmp) maxAmp = clean[i].amp;
      }
      this.currentHz = leadHz;
      this.currentAmp = maxAmp;

      const vibHz = _clamp(leadHz || 440, 110, 1800) * 0.018 * this.vibratoDepth;
      if (this.lfoGainTheremin) this.lfoGainTheremin.gain.setTargetAtTime(vibHz * 1.15, now, 0.04);
      if (this.lfoGainViolin) this.lfoGainViolin.gain.setTargetAtTime(vibHz * 0.95, now, 0.04);
      if (this.lfoGainTrumpet) this.lfoGainTrumpet.gain.setTargetAtTime(vibHz * 0.55, now, 0.04);

      const synths = _synths();
      const core = _core();

      if (this.instrument === "handpan") {
        this._muteAllContinuousPools(now, 0.02, 0.06);
        const nextMidis = new Set();
        for (let i = 0; i < activeCount; i++) {
          const v = clean[i];
          nextMidis.add(v.midi);
          const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
          const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
          const shouldTrigger = v.beatLocked ? seqChanged : !this.activeHandpanMidis.has(v.midi) || seqChanged;
          if (shouldTrigger && synths) {
            synths.triggerHandpanNote(this.ctx, this.voiceMixBus, this.noiseBuffer, v.midi, v.amp * polyScale, v.zNorm, now);
            this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
          }
        }
        this.activeHandpanMidis = nextMidis;
      } else if (this.instrument === "pad") {
        const isBeatLocked = clean.some((v) => v.beatLocked);
        if (isBeatLocked) {
          this._muteAllContinuousPools(now, 0.015, 0.04);
          const nextMidis = new Set();
          for (let i = 0; i < activeCount; i++) {
            const v = clean[i];
            nextMidis.add(v.midi);
            const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
            const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
            if (seqChanged) {
              const dur = v.beatDurSec > 0 ? _clamp(v.beatDurSec * 0.92, 0.08, 1.4) : 0.35;
              this.triggerScheduledNote("pad", v.midi, v.amp * polyScale, dur, now);
              this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
            }
          }
          this.activeSynthMidis = nextMidis;
        } else {
          this._mutePool(this.thereminVoices, now, 0.02);
          this._mutePool(this.violinVoices, now, 0.02);
          this._mutePool(this.trumpetVoices, now, 0.02);
          if (this.violinBowGain) this.violinBowGain.gain.setTargetAtTime(0, now, 0.02);

          let avgZ = 0;
          for (let i = 0; i < activeCount; i++) avgZ += clean[i].zNorm;
          avgZ = activeCount > 0 ? avgZ / activeCount : 0;
          const cutoff = 320 + avgZ * 3200;
          if (this.padLp) this.padLp.frequency.setTargetAtTime(cutoff, now, 0.09);

          for (let i = 0; i < this.padVoices.length; i++) {
            const slot = this.padVoices[i];
            if (i < activeCount) {
              const v = clean[i];
              slot.sawA.frequency.setTargetAtTime(v.hz, now, 0.045);
              slot.sawB.frequency.setTargetAtTime(v.hz, now, 0.045);
              slot.sub.frequency.setTargetAtTime(v.hz * 0.5, now, 0.045);
              slot.outGain.gain.setTargetAtTime(v.amp * 0.56 * polyScale, now, 0.22);
            } else {
              slot.outGain.gain.setTargetAtTime(0, now, 0.42);
            }
          }
        }
      } else if (this.instrument === "laserharp") {
        this._muteAllContinuousPools(now, 0.02, 0.06);
        const nextMidis = new Set();
        for (let i = 0; i < activeCount; i++) {
          const v = clean[i];
          nextMidis.add(v.midi);
          const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
          const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
          const shouldTrigger = v.beatLocked ? seqChanged : !this.activeLaserMidis.has(v.midi);
          if (shouldTrigger && synths) {
            synths.triggerLaserArpPluck(this.ctx, this.voiceMixBus, v.midi, v.amp * polyScale, v.zNorm, now);
            if (v.beatLocked) this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
          }
        }
        this.activeLaserMidis = nextMidis;
      } else if (this.instrument === "marimba") {
        this._muteAllContinuousPools(now, 0.02, 0.06);
        const nextMidis = new Set();
        for (let i = 0; i < activeCount; i++) {
          const v = clean[i];
          nextMidis.add(v.midi);
          const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
          const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
          const shouldTrigger = v.beatLocked ? seqChanged : !this.activeMarimbaMidis.has(v.midi) || seqChanged;
          if (shouldTrigger && synths) {
            synths.triggerMarimbaNote(this.ctx, this.voiceMixBus, this.noiseBuffer, v.midi, v.amp * polyScale, v.zNorm, now);
            this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
          }
        }
        this.activeMarimbaMidis = nextMidis;
      } else if (this.instrument === "theremin") {
        this._ensureThereminPool();
        this._mutePool(this.violinVoices, now, 0.015);
        this._mutePool(this.trumpetVoices, now, 0.015);
        this._mutePool(this.padVoices, now, 0.04);
        if (this.violinBowGain) this.violinBowGain.gain.setTargetAtTime(0, now, 0.015);
        for (let i = 0; i < this.thereminVoices.length; i++) {
          const slot = this.thereminVoices[i];
          if (i < activeCount) {
            const v = clean[i];
            slot.osc1.frequency.setTargetAtTime(v.hz, now, 0.022);
            slot.osc2.frequency.setTargetAtTime(v.hz * 2, now, 0.022);
            slot.outGain.gain.setTargetAtTime(v.amp * 0.54 * polyScale, now, 0.022);
          } else {
            slot.outGain.gain.setTargetAtTime(0, now, 0.022);
          }
        }
      } else if (this.instrument === "violin") {
        const isBeatLocked = clean.some((v) => v.beatLocked);
        if (isBeatLocked) {
          this._muteAllContinuousPools(now, 0.015, 0.04);
          const nextMidis = new Set();
          for (let i = 0; i < activeCount; i++) {
            const v = clean[i];
            nextMidis.add(v.midi);
            const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
            const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
            if (seqChanged) {
              const dur = v.beatDurSec > 0 ? _clamp(v.beatDurSec * 0.92, 0.08, 1.4) : 0.32;
              this.triggerScheduledNote("violin", v.midi, v.amp * polyScale, dur, now);
              this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
            }
          }
          this.activeSynthMidis = nextMidis;
        } else {
          this._mutePool(this.thereminVoices, now, 0.015);
          this._mutePool(this.trumpetVoices, now, 0.015);
          this._mutePool(this.padVoices, now, 0.04);
          if (this.violinBowGain) {
            this.violinBowGain.gain.setTargetAtTime(activeCount > 0 ? maxAmp * 0.042 : 0, now, 0.03);
          }
          for (let i = 0; i < this.violinVoices.length; i++) {
            const slot = this.violinVoices[i];
            if (i < activeCount) {
              const v = clean[i];
              slot.saw.frequency.setTargetAtTime(v.hz, now, 0.026);
              slot.tri.frequency.setTargetAtTime(v.hz, now, 0.026);
              slot.outGain.gain.setTargetAtTime(v.amp * 0.58 * polyScale, now, 0.032);
            } else {
              slot.outGain.gain.setTargetAtTime(0, now, 0.032);
            }
          }
        }
      } else if (this.instrument === "trumpet") {
        const isBeatLocked = clean.some((v) => v.beatLocked);
        if (isBeatLocked) {
          this._muteAllContinuousPools(now, 0.015, 0.04);
          const nextMidis = new Set();
          for (let i = 0; i < activeCount; i++) {
            const v = clean[i];
            nextMidis.add(v.midi);
            const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
            const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
            if (seqChanged) {
              const dur = v.beatDurSec > 0 ? _clamp(v.beatDurSec * 0.92, 0.08, 1.4) : 0.30;
              this.triggerScheduledNote("trumpet", v.midi, v.amp * polyScale, dur, now);
              this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
            }
          }
          this.activeSynthMidis = nextMidis;
        } else {
          this._mutePool(this.thereminVoices, now, 0.015);
          this._mutePool(this.violinVoices, now, 0.015);
          this._mutePool(this.padVoices, now, 0.04);
          if (this.violinBowGain) this.violinBowGain.gain.setTargetAtTime(0, now, 0.015);
          const cutoff = 650 + maxAmp * 2750;
          if (this.trumpetDynLp) this.trumpetDynLp.frequency.setTargetAtTime(cutoff, now, 0.025);
          for (let i = 0; i < this.trumpetVoices.length; i++) {
            const slot = this.trumpetVoices[i];
            if (i < activeCount) {
              const v = clean[i];
              slot.saw1.frequency.setTargetAtTime(v.hz, now, 0.018);
              slot.saw2.frequency.setTargetAtTime(v.hz, now, 0.018);
              slot.outGain.gain.setTargetAtTime(v.amp * 0.48 * polyScale, now, 0.02);
            } else {
              slot.outGain.gain.setTargetAtTime(0, now, 0.02);
            }
          }
        }
      } else if (this.instrument === "piano") {
        this._muteAllContinuousPools(now, 0.015, 0.04);
        const nextMidis = new Set();
        for (let i = 0; i < activeCount; i++) {
          const v = clean[i];
          nextMidis.add(v.midi);
          const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
          const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
          const shouldTrigger = v.beatLocked ? seqChanged : !this.activePianoMidis.has(v.midi);
          if (shouldTrigger && synths) {
            synths.triggerPianoNote(this.ctx, this.voiceMixBus, this.noiseBuffer, v.midi, v.amp * polyScale, now);
            if (v.beatLocked) this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
          }
        }
        this.activePianoMidis = nextMidis;
      } else if (this.instrument === "harp") {
        this._muteAllContinuousPools(now, 0.015, 0.04);
        const nextMidis = new Set();
        const newlyTriggered = [];
        for (let i = 0; i < activeCount; i++) {
          const v = clean[i];
          nextMidis.add(v.midi);
          const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
          const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
          const shouldTrigger = v.beatLocked ? seqChanged : !this.activeHarpMidis.has(v.midi);
          if (shouldTrigger) {
            newlyTriggered.push(v);
            if (v.beatLocked) this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
          }
        }
        const dir = newlyTriggered.length > 0 && newlyTriggered[0].strumDir === -1 ? -1 : 1;
        const stepSec = (newlyTriggered.length > 0 ? newlyTriggered[0].strumMs : 28) / 1000;
        newlyTriggered.sort((a, b) => (a.midi - b.midi) * dir);
        newlyTriggered.forEach((v, idx) => {
          if (synths) {
            synths.triggerHarpNote(this.ctx, this.voiceMixBus, this.noiseBuffer, v.midi, v.amp * polyScale, idx * stepSec, now);
          }
        });
        this.activeHarpMidis = nextMidis;
      } else if (this.instrument === "vocal") {
        this._muteAllContinuousPools(now, 0.015, 0.04);
        const bridge = global.ChimeraVocalBridge;
        if (!bridge || !bridge.ready) return;
        if (this.vocalSyllables.length === 0 && this.vocalLyricsText) {
          this.setVocalLyrics(this.vocalLyricsText);
        }
        if (this.vocalSyllables.length === 0) return;

        if (activeCount === 0) {
          if (this.vocalActiveTag) {
            this._releaseVocal();
          }
          return;
        }

        const lead = clean[0];
        const targetMidi = _clamp(69 + 12 * Math.log2(lead.hz / 440), 40, 84);
        const nowMs = typeof performance !== "undefined" && typeof performance.now === "function"
          ? performance.now()
          : Date.now();
        const beatMs = 60000 / Math.max(50, this.vocalBpm);

        if (lead.beatLocked) {
          const prevSeq = this.lastTriggerSeqMap.get(-1) || 0;
          const seqChanged = lead.triggerSeq > 0 && lead.triggerSeq !== prevSeq;
          if (seqChanged) {
            const prevSyl = this.vocalHeldSyl;
            const prevMidi = this.vocalHeldMidi;
            const syl = this.vocalSyllables[this.vocalSylIdx % this.vocalSyllables.length];
            const legatoFrom = this.vocalActiveTag && prevSyl ? { syl: prevSyl, midi: prevMidi } : undefined;
            this.vocalActiveTag = bridge.noteOn(syl, targetMidi, legatoFrom);
            this.vocalHeldSyl = syl;
            this.vocalHeldMidi = targetMidi;
            this.vocalLastBeatPerf = nowMs;
            this.vocalSylIdx = (this.vocalSylIdx + 1) % this.vocalSyllables.length;
            this.lastTriggerSeqMap.set(-1, lead.triggerSeq);
            this._emitVocalState();
          } else if (this.vocalActiveTag && Math.abs(targetMidi - this.vocalHeldMidi) >= 0.25) {
            bridge.melisma(targetMidi, this.vocalActiveTag);
            this.vocalHeldMidi = targetMidi;
          }
        } else if (this.vocalLyricMode === "auto_beat") {
          const needNewSyl = !this.vocalActiveTag || nowMs - this.vocalLastBeatPerf >= beatMs;
          if (needNewSyl) {
            const prevSyl = this.vocalHeldSyl;
            const prevMidi = this.vocalHeldMidi;
            const syl = this.vocalSyllables[this.vocalSylIdx % this.vocalSyllables.length];
            const legatoFrom = this.vocalActiveTag && prevSyl ? { syl: prevSyl, midi: prevMidi } : undefined;
            this.vocalActiveTag = bridge.noteOn(syl, targetMidi, legatoFrom);
            this.vocalHeldSyl = syl;
            this.vocalHeldMidi = targetMidi;
            this.vocalLastBeatPerf = nowMs;
            this.vocalSylIdx = (this.vocalSylIdx + 1) % this.vocalSyllables.length;
            this._emitVocalState();
          } else if (Math.abs(targetMidi - this.vocalHeldMidi) >= 0.25) {
            bridge.melisma(targetMidi, this.vocalActiveTag);
            this.vocalHeldMidi = targetMidi;
          }
        } else {
          const midiStep = Math.abs(Math.round(targetMidi) - Math.round(this.vocalHeldMidi)) >= 1;
          if (!this.vocalActiveTag || midiStep) {
            const prevSyl = this.vocalHeldSyl;
            const prevMidi = this.vocalHeldMidi;
            const syl = this.vocalSyllables[this.vocalSylIdx % this.vocalSyllables.length];
            const legatoFrom = this.vocalActiveTag && prevSyl ? { syl: prevSyl, midi: prevMidi } : undefined;
            this.vocalActiveTag = bridge.noteOn(syl, targetMidi, legatoFrom);
            this.vocalHeldSyl = syl;
            this.vocalHeldMidi = targetMidi;
            this.vocalLastBeatPerf = nowMs;
            this.vocalSylIdx = (this.vocalSylIdx + 1) % this.vocalSyllables.length;
            this._emitVocalState();
          } else if (Math.abs(targetMidi - this.vocalHeldMidi) >= 0.25) {
            bridge.melisma(targetMidi, this.vocalActiveTag);
            this.vocalHeldMidi = targetMidi;
          }
        }
      } else if (_isNewSynthInstrument(this.instrument)) {
        this._muteAllContinuousPools(now, 0.015, 0.04);
        const nextMidis = new Set();
        const baseDur = core ? core.getLiveSynthDuration(this.instrument, this.bpm) : 0.55;
        for (let i = 0; i < activeCount; i++) {
          const v = clean[i];
          nextMidis.add(v.midi);
          const prevSeq = this.lastTriggerSeqMap.get(v.midi) || 0;
          const seqChanged = v.triggerSeq > 0 && v.triggerSeq !== prevSeq;
          const shouldTrigger = v.beatLocked ? seqChanged : !this.activeSynthMidis.has(v.midi) || seqChanged;
          if (shouldTrigger) {
            const dur = v.beatLocked && v.beatDurSec > 0 ? _clamp(v.beatDurSec * 0.92, 0.08, 1.2) : baseDur;
            this.triggerScheduledNote(this.instrument, v.midi, v.amp * polyScale, dur, now);
            this.lastTriggerSeqMap.set(v.midi, v.triggerSeq);
          }
        }
        this.activeSynthMidis = nextMidis;
      }
    }

    updatePlay({ active, hz, amp }) {
      if (Boolean(active) && hz > 40 && amp > 0.01) {
        this.updateVoices([{ midi: _hzToMidi(hz), hz, amp }]);
      } else {
        this.updateVoices([]);
      }
    }

    getWaveformData(targetArray) {
      if (!this.analyser) {
        targetArray.fill(128);
        return false;
      }
      this.analyser.getByteTimeDomainData(targetArray);
      return true;
    }
  }

  PrismAudioEngine.BEAT_PATTERNS = _getBeatPatterns();
  PrismAudioEngine.INSTRUMENTS = _getInstruments();
  PrismAudioEngine.createConcertHallIR = _createConcertHallIR;
  PrismAudioEngine.createNoiseBuffer = _createNoiseBuffer;
  PrismAudioEngine.encodeWav16Bit = _encodeWav16Bit;
  PrismAudioEngine.encodeWav16BitBytes = _encodeWav16BitBytes;
  PrismAudioEngine.midiToHz = _midiToHz;
  PrismAudioEngine.hzToMidi = _hzToMidi;

  global.PrismAudioEngine = PrismAudioEngine;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismAudioEngine;
  }
})(typeof window !== "undefined" ? window : globalThis);
