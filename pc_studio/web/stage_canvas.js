/* PRISM Studio 60 FPS Interactive Orchestra Stage, Play-Along Conductor,
 * SIM/MOUSE Controller, Performance Recorder/Replay & Hardware Twin Renderers.
 */
(function (global) {
  "use strict";

  function getCatalog() {
    return global.PrismCatalog || {};
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function midiToHz(midi) {
    const cat = getCatalog();
    if (typeof cat.midiToHz === "function") return cat.midiToHz(midi);
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function midiToName(midi) {
    const cat = getCatalog();
    if (typeof cat.midiToName === "function") return cat.midiToName(midi);
    const names = Array.isArray(cat.NOTE_NAMES)
      ? cat.NOTE_NAMES
      : ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    const m = Math.round(midi);
    const oct = Math.floor(m / 12) - 1;
    const name = names[((m % 12) + 12) % 12];
    return name + oct;
  }

  // Playable pitch span across Stage X: C4 (60) -> C6 (84) (2 octaves)
  const MIDI_MIN = 60;
  const MIDI_MAX = 84;

  function xToMidi(x) {
    return MIDI_MIN + clamp(x, 0, 1) * (MIDI_MAX - MIDI_MIN);
  }

  function midiToX(midi) {
    return clamp((midi - MIDI_MIN) / (MIDI_MAX - MIDI_MIN), 0.04, 0.96);
  }

  function getSensorConstants() {
    const cat = getCatalog();
    return {
      sensorXMm: Array.isArray(cat.SENSOR_X_MM) ? cat.SENSOR_X_MM : [0, 76, 162, 248, 324, 405],
      arraySpanMm: Number(cat.ARRAY_SPAN_MM) || 405,
      zMinMm: Number(cat.Z_MIN_MM) || 50,
      zMaxMm: Number(cat.Z_MAX_MM) || 400,
    };
  }

  function zToNormY(zMm) {
    const cat = getCatalog();
    if (typeof cat.zToNormY === "function") return cat.zToNormY(zMm);
    const { zMinMm, zMaxMm } = getSensorConstants();
    const frac = clamp((zMm - zMinMm) / (zMaxMm - zMinMm), 0, 1);
    return 0.84 - frac * 0.70;
  }

  function normYToZ(ny) {
    const cat = getCatalog();
    if (typeof cat.normYToZ === "function") return cat.normYToZ(ny);
    const { zMinMm, zMaxMm } = getSensorConstants();
    const frac = clamp((0.84 - ny) / 0.70, 0, 1);
    return Math.round(zMinMm + frac * (zMaxMm - zMinMm));
  }

  function getAllowedBeatBackingIds() {
    const cat = getCatalog();
    const base = Array.isArray(cat.BEAT_PATTERN_IDS) && cat.BEAT_PATTERN_IDS.length
      ? cat.BEAT_PATTERN_IDS.slice()
      : ["off", "click", "lofi", "house", "trap", "bossa", "breakbeat", "carol_jingle", "carol_waltz"];
    if (!base.includes("groove")) base.push("groove");
    return base;
  }

  // Play-Along Conductor Songs: [midiNote, durationBeats, targetZ_mm]
  const PLAY_ALONG_SONGS = {
    free: { name: "FREE PLAY", bpm: 96, notes: [] },
    canon: {
      name: "CANON IN C",
      bpm: 84,
      notes: [
        [76, 1.5, 180], [74, 1.5, 200], [72, 1.5, 220], [71, 1.5, 210],
        [69, 1.5, 240], [67, 1.5, 250], [69, 1.5, 220], [71, 1.5, 190],
        [72, 1.0, 175], [76, 1.0, 165], [79, 1.0, 155], [76, 1.0, 180],
        [74, 1.5, 195], [72, 1.5, 210], [74, 1.5, 190], [76, 1.5, 170],
      ],
    },
    arirang: {
      name: "ARIRANG",
      bpm: 88,
      notes: [
        [67, 1.5, 220], [69, 0.75, 200], [67, 0.75, 220], [69, 1.5, 195],
        [72, 1.5, 175], [74, 1.5, 165], [76, 0.75, 155], [74, 0.75, 170],
        [72, 1.5, 185], [74, 1.5, 175], [72, 0.75, 190], [69, 0.75, 205],
        [67, 2.0, 220], [64, 1.0, 245], [67, 2.0, 215],
      ],
    },
    twinkle: {
      name: "TWINKLE STAR",
      bpm: 100,
      notes: [
        [60, 1, 220], [60, 1, 220], [67, 1, 180], [67, 1, 180],
        [69, 1, 170], [69, 1, 170], [67, 2, 185],
        [65, 1, 195], [65, 1, 195], [64, 1, 205], [64, 1, 205],
        [62, 1, 215], [62, 1, 215], [60, 2, 230],
      ],
    },
  };

  function buildSongTimeline(songKey) {
    const song = PLAY_ALONG_SONGS[songKey] || PLAY_ALONG_SONGS.free;
    const msPerBeat = 60000 / song.bpm;
    const timeline = [];
    let t = 0;
    for (let i = 0; i < song.notes.length; i++) {
      const [midi, beats, zMm] = song.notes[i];
      const dur = beats * msPerBeat;
      timeline.push({
        tStart: t,
        tEnd: t + dur,
        midi,
        name: midiToName(midi),
        x: midiToX(midi),
        zMm,
      });
      t += dur;
    }
    return { totalMs: Math.max(1, t), events: timeline };
  }

  class PrismStageController {
    constructor({
      stageCanvas,
      scopeCanvas,
      dotCanvas,
      servoCanvas,
      audioEngine,
      onTelemetryUpdate,
      onRecorderStateChange,
      onSongAutoChange,
      onBpmAutoChange,
    }) {
      this.stageCanvas = stageCanvas;
      this.scopeCanvas = scopeCanvas;
      this.dotCanvas = dotCanvas;
      this.servoCanvas = servoCanvas;
      this.audio = audioEngine;
      this.onTelemetryUpdate = onTelemetryUpdate || (() => {});
      this.onRecorderStateChange = onRecorderStateChange || (() => {});
      this.onSongAutoChange = onSongAutoChange || (() => {});
      this.onBpmAutoChange = onBpmAutoChange || (() => {});

      // Single-ownership audio & render gates (AUD-16)
      this.audioOwned = true;
      this.renderActive = true;

      // Optional Rhythm / Beat Backing Mode (9 canonical beats + legacy "groove")
      this.beatSyncMode = "free"; // "free" | "eighth" | "sixteenth"
      this.beatBacking = "off";
      this.bpm = 96;
      this.beatAnchorPerf = performance.now();
      this.lastStep16 = -1;
      this.beatPulseSeq = 0;
      this.currentBeat4 = 0;
      this.beatsPerCycle = 4;
      this.beatPhase = 0;

      this.inputSource = "sim"; // "live" | "sim"
      this.playMode = "air_keys"; // "air_keys" | "follow_path" | "trajectory"
      this.harmonyMode = "single"; // "single" | "triad" | "fifth"
      this.octaveShift = 0; // -2, -1, 0, +1
      this.pitchSnapMode = "c_major"; // "c_major" | "pentatonic" | "chromatic" | "free"
      this.stabilizerMode = "lock";   // "lock" | "balanced" | "raw"
      this.lockedMidi = null;
      this.liveStab = {
        init: false,
        x: 0.5,
        zMm: 200,
        hz: 0,
        amp: 0,
        lastActivePerf: 0,
      };
      this.chTracker = Array.from({ length: 6 }, () => ({
        buf: [600, 600, 600],
        idx: 0,
        filtMm: 600,
        prevFiltMm: 600,
        vzMmPerS: 0,
        active: false,
        lastValidPerf: 0,
        emptySincePerf: 0,
        peakHighMm: 0,
        armedBounce: false,
        triggerSeq: 0,
        lastGlissPerf: 0,
      }));
      this.twoHandSincePerf = 0;
      this.lastStepPerf = performance.now();
      this._lastAirRangesSig = "";
      this._lastAirPeakIdx = -1;
      this.songKey = "free";
      this.songTimeline = buildSongTimeline("free");
      this.songStartPerf = performance.now();
      this.accuracySamples = 0;
      this.accuracyHits = 0;
      this.accuracyPct = 0;

      // Stage background image (/assets/orchestra-stage.png) loaded conditionally
      this.stageBgImg = null;
      this.stageBgLoaded = false;
      this.stageBgRequested = false;

      // Live hardware mirror inputs
      this.hwPlay = {
        hands: 0,
        x: 0.5,
        z_mm: 0,
        hz0: 0,
        d0_pm: 0,
        note: "---",
        ranges_mm: [0, 0, 0, 0, 0, 0],
        dot_bytes: new Array(24).fill(0),
        fresh: false,
      };
      this.hwServosUs = [1500, 1500, 1500, 1500, 1500, 1500];

      // SIM / Mouse pointer state
      this.simActive = false;
      this.simX = 0.5;
      this.simZ = 190;
      this.simWavePhase = 0;

      // Critically-damped spring state for visual hand point
      this.dispX = 0.5;
      this.dispY = 0.5;
      this.velX = 0;
      this.velY = 0;
      this.trail = [];

      // Recorder / Replay
      this.recording = false;
      this.replaying = false;
      this.recordStartPerf = 0;
      this.replayStartPerf = 0;
      this.recordedFrames = [];
      this.replayIdx = 0;

      // Oscilloscope buffer
      this.scopeBuf = new Uint8Array(512);
      this.lastFrameTs = performance.now();
      this.rafId = null;

      this._bindPointerEvents();
      if (this.audio && typeof this.audio.setBpm === "function") {
        this.audio.setBpm(this.bpm);
      }
    }

    setStageAssetAvailable(available) {
      if (!available || this.stageBgRequested) return;
      this.stageBgRequested = true;
      const img = new Image();
      img.onload = () => {
        this.stageBgImg = img;
        this.stageBgLoaded = true;
      };
      img.onerror = () => {
        this.stageBgLoaded = false;
      };
      img.src = "/assets/orchestra-stage.png";
    }

    setInputSource(source) {
      this.inputSource = source === "live" ? "live" : "sim";
      if (this.inputSource === "live") {
        this.simActive = false;
      }
    }

    setSong(songKey) {
      this.songKey = PLAY_ALONG_SONGS[songKey] ? songKey : "free";
      this.songTimeline = buildSongTimeline(this.songKey);
      this.songStartPerf = performance.now();
      this.accuracySamples = 0;
      this.accuracyHits = 0;
      this.accuracyPct = 0;
      const song = PLAY_ALONG_SONGS[this.songKey];
      if (song && typeof song.bpm === "number" && this.songKey !== "free") {
        this.bpm = song.bpm;
        if (this.audio && typeof this.audio.setBpm === "function") {
          this.audio.setBpm(this.bpm);
        }
        this.beatAnchorPerf = performance.now();
        this.lastStep16 = -1;
        this.onBpmAutoChange(this.bpm);
      }
    }

    setBeatSyncMode(mode) {
      const valid = ["free", "half", "quarter", "eighth", "sixteenth"];
      const wasOff = this.beatSyncMode === "free" && this.beatBacking === "off";
      this.beatSyncMode = valid.includes(mode) ? mode : "free";
      if (wasOff && this.beatSyncMode !== "free") {
        this.beatAnchorPerf = performance.now();
        this.lastStep16 = -1;
      }
    }

    setAudioOwned(owned) {
      const next = Boolean(owned);
      if (this.audioOwned && !next) {
        this.simActive = false;
        if (this.replaying) this.stopReplay();
        this.lastStep16 = -1;
      } else if (!this.audioOwned && next) {
        this.beatAnchorPerf = performance.now();
        this.lastStep16 = -1;
      }
      this.audioOwned = next;
    }

    setRenderActive(active) {
      this.renderActive = Boolean(active);
    }

    setBeatBacking(mode) {
      const valid = getAllowedBeatBackingIds();
      const wasOff = this.beatSyncMode === "free" && this.beatBacking === "off";
      this.beatBacking = valid.includes(mode) ? mode : "off";
      this.beatsPerCycle = this.beatBacking === "carol_waltz" ? 3 : 4;
      if (wasOff && this.beatBacking !== "off") {
        this.beatAnchorPerf = performance.now();
        this.lastStep16 = -1;
      } else if (this.beatBacking !== "off") {
        this.lastStep16 = -1;
      }
    }

    setBpm(bpm) {
      const n = Number(bpm);
      if (Number.isFinite(n)) {
        this.bpm = clamp(Math.round(n), 50, 200);
        if (this.audio && typeof this.audio.setBpm === "function") {
          this.audio.setBpm(this.bpm);
        }
        if (this.beatBacking !== "off" || this.beatSyncMode !== "free") {
          this.beatAnchorPerf = performance.now();
          this.lastStep16 = -1;
        }
      }
    }

    setPlayMode(mode) {
      const valid = ["air_keys", "follow_path", "trajectory"];
      this.playMode = valid.includes(mode) ? mode : "air_keys";
      this.lockedMidi = null;
      this.trail = [];
      if (this.playMode === "follow_path" && this.songKey === "free") {
        this.setSong("canon");
        this.onSongAutoChange("canon");
      }
    }

    setHarmonyMode(mode) {
      const valid = ["single", "triad", "fifth"];
      this.harmonyMode = valid.includes(mode) ? mode : "single";
    }

    setOctaveShift(oct) {
      const n = Number(oct);
      this.octaveShift = clamp(Number.isFinite(n) ? Math.round(n) : 0, -2, 1);
      this.lockedMidi = null;
    }

    _getAirKeyMidis() {
      const baseMap = {
        c_major: [60, 62, 64, 65, 67, 69],
        pentatonic: [60, 62, 64, 67, 69, 72],
        chromatic: [60, 62, 64, 65, 67, 72],
        free: [60, 64, 67, 69, 71, 72],
      };
      const base = baseMap[this.pitchSnapMode] || baseMap.c_major;
      const shift = this.octaveShift * 12;
      return base.map((m) => clamp(m + shift, 36, 96));
    }

    _chordLabelForMidi(midi) {
      const name = midiToName(midi);
      if (this.harmonyMode === "single") return name;
      if (this.harmonyMode === "fifth") return name.replace(/\d+$/, "") + "5";
      const pc = ((midi % 12) + 12) % 12;
      const root = name.replace(/\d+$/, "");
      if (pc === 2 || pc === 4 || pc === 9) return root + "m";
      if (pc === 11) return root + "dim";
      return root + "maj";
    }

    _expandHarmony(baseVoices) {
      const out = [];
      const inst = this.audio ? this.audio.instrument : "";
      for (let i = 0; i < baseVoices.length; i++) {
        const bv = baseVoices[i];
        const midi = bv.midi;
        const amp = bv.amp;
        const meta = {
          zNorm: bv.zNorm,
          triggerSeq: bv.triggerSeq || 0,
          strumDir: bv.strumDir || 1,
          strumMs: bv.strumMs || 28,
        };
        // Ambient Swell automatically voices rich cinematic maj9/m9 chords even in single mode
        const effMode = inst === "pad" && this.harmonyMode === "single" ? "triad" : this.harmonyMode;
        if (effMode === "single") {
          out.push({ midi, hz: bv.hz || midiToHz(midi), amp, ...meta });
        } else if (effMode === "fifth") {
          [0, 7, 12].forEach((off, idx) => {
            const m = clamp(midi + off, 36, 100);
            out.push({ midi: m, hz: midiToHz(m), amp: idx === 0 ? amp : amp * 0.82, ...meta });
          });
        } else {
          // Diatonic C-Major triad (plus cinematic 9th for Ambient Swell)
          const pc = ((midi % 12) + 12) % 12;
          let intervals = [0, 4, 7];
          if (pc === 2 || pc === 4 || pc === 9) intervals = [0, 3, 7];
          else if (pc === 11) intervals = [0, 3, 6];
          if (inst === "pad") intervals = intervals.concat([14]);
          intervals.forEach((off, idx) => {
            const m = clamp(midi + off, 36, 100);
            out.push({ midi: m, hz: midiToHz(m), amp: idx === 0 ? amp : amp * 0.82, ...meta });
          });
        }
      }
      return out.slice(0, 6);
    }

    _stepAirKeysLive(now, rangesMm) {
      const dtSec = clamp((now - this.lastStepPerf) / 1000, 0.008, 0.1);
      this.lastStepPerf = now;
      const holdMs = this.stabilizerMode === "raw" ? 70 : this.stabilizerMode === "balanced" ? 130 : 190;
      const alpha = this.stabilizerMode === "raw" ? 0.85 : this.stabilizerMode === "balanced" ? 0.45 : 0.30;
      const inst = this.audio ? this.audio.instrument : "handpan";
      const midis = this._getAirKeyMidis();
      const glissHands = [];
      const rangesSig = Array.isArray(rangesMm) ? rangesMm.join(",") : "";
      const isNewSample = rangesSig !== this._lastAirRangesSig;
      this._lastAirRangesSig = rangesSig;

      // 1. Update per-channel median+EMA, vertical velocity vz, bounce-strike, & empty gap timers
      for (let i = 0; i < 6; i++) {
        const tr = this.chTracker[i];
        const raw = rangesMm && rangesMm[i] > 0 ? rangesMm[i] : 600;
        const enterThresh = tr.active ? 445 : 410;
        const valid = raw >= 45 && raw < enterThresh;
        const wasActive = tr.active;

        if (valid) {
          tr.lastValidPerf = now;
          tr.emptySincePerf = 0;
          if (isNewSample || !wasActive) {
            if (!wasActive) {
              tr.buf[0] = raw;
              tr.buf[1] = raw;
              tr.buf[2] = raw;
              tr.idx = 0;
            } else {
              tr.buf[tr.idx] = raw;
              tr.idx = (tr.idx + 1) % 3;
            }
          }
          const s = tr.buf.slice().sort((a, b) => a - b);
          const med = s[1];
          tr.prevFiltMm = tr.active ? tr.filtMm : raw;
          tr.filtMm = tr.active ? tr.filtMm + (med - tr.filtMm) * alpha : raw;
          tr.vzMmPerS = (tr.prevFiltMm - tr.filtMm) / dtSec; // positive = downward palm strike!
          tr.active = true;

          // Handpan vertical bounce re-strike without leaving beam
          if (!wasActive) {
            tr.triggerSeq++;
            tr.peakHighMm = tr.filtMm;
            tr.armedBounce = false;
          } else {
            if (tr.filtMm > tr.peakHighMm) tr.peakHighMm = tr.filtMm;
            if (tr.peakHighMm - tr.filtMm >= 32) tr.armedBounce = true;
            if (tr.armedBounce && tr.vzMmPerS > 170) {
              tr.triggerSeq++;
              tr.peakHighMm = tr.filtMm;
              tr.armedBounce = false;
            }
          }

          // Marimba fast independent horizontal glissando bar edge trigger (40 ms debounce)
          if (inst === "marimba" && (!wasActive || now - tr.lastGlissPerf >= 260 && tr.vzMmPerS > 190)) {
            tr.lastGlissPerf = now;
            tr.triggerSeq++;
            const zNorm = clamp((tr.filtMm - 50) / 340, 0, 1);
            glissHands.push({
              idx: i,
              zMm: tr.filtMm,
              zNorm,
              midi: midis[i],
              hz: midiToHz(midis[i]),
              amp: clamp(0.32 + zNorm * 0.68, 0.28, 1.0),
              triggerSeq: tr.triggerSeq,
              strumDir: 1,
              strumMs: 28,
            });
          }
        } else if (tr.active && now - tr.lastValidPerf <= holdMs) {
          tr.vzMmPerS *= 0.6;
        } else {
          if (tr.active || tr.emptySincePerf === 0) tr.emptySincePerf = now;
          tr.active = false;
          tr.filtMm = 600;
          tr.vzMmPerS = 0;
          tr.armedBounce = false;
        }
      }

      // Marimba fast glissando mode returns freshly struck bars immediately
      if (inst === "marimba" && glissHands.length > 0) {
        return glissHands.slice(0, 3);
      }

      // 1b. Suppress isolated far-distance 2-TX bistatic pair shadows (j, p=(j+3)%6)
      const bistaticSuppressed = [false, false, false, false, false, false];
      for (let j = 0; j < 6; j++) {
        const tr = this.chTracker[j];
        if (!tr.active || tr.filtMm < 240) continue;
        const leftAct = j > 0 && this.chTracker[j - 1].active;
        const rightAct = j < 5 && this.chTracker[j + 1].active;
        if (leftAct || rightAct) continue;
        const p = (j + 3) % 6;
        const ptr = this.chTracker[p];
        if (ptr.active && tr.filtMm >= ptr.filtMm + 5) {
          bistaticSuppressed[j] = true;
        }
      }

      // 2. Connected-Component Cluster + Valley Detection (1 cluster = strictly 1 hand!)
      const clusters = [];
      let curCluster = null;
      for (let i = 0; i < 6; i++) {
        const tr = this.chTracker[i];
        if (!tr.active || bistaticSuppressed[i]) {
          curCluster = null;
          continue;
        }
        // Split cluster if channel i is a deep valley (+100 mm farther than both neighbors)
        const isValley =
          curCluster !== null &&
          i < 5 &&
          this.chTracker[i + 1].active &&
          !bistaticSuppressed[i + 1] &&
          tr.filtMm >= Math.min(this.chTracker[i - 1].filtMm, this.chTracker[i + 1].filtMm) + 100;
        if (isValley) {
          curCluster = null;
          continue;
        }
        if (!curCluster) {
          curCluster = { minIdx: i, maxIdx: i, peakIdx: i, peakMm: tr.filtMm };
          clusters.push(curCluster);
        } else {
          curCluster.maxIdx = i;
          if (tr.filtMm < curCluster.peakMm) {
            curCluster.peakMm = tr.filtMm;
            curCluster.peakIdx = i;
          }
        }
      }

      // Far-distance single-cluster peak continuity hysteresis (prevents CH3->CH2->CH5->CH4 ping-pong)
      if (this._lastAirPeakIdx >= 0 && this._lastAirPeakIdx < 6) {
        const prevIdx = this._lastAirPeakIdx;
        const prevTr = this.chTracker[prevIdx];
        if (prevTr.active && !bistaticSuppressed[prevIdx]) {
          for (let ci = 0; ci < clusters.length; ci++) {
            const c = clusters[ci];
            if (prevIdx >= c.minIdx && prevIdx <= c.maxIdx && c.peakIdx !== prevIdx && c.peakMm >= 240) {
              const margin = Math.abs(c.peakIdx - prevIdx) >= 2 ? 12 : 6;
              if (c.peakMm + margin >= prevTr.filtMm) {
                c.peakIdx = prevIdx;
                c.peakMm = prevTr.filtMm;
              }
            }
          }
        }
      }

      // Build 1 peak hand per cluster, sorted closest first
      const peaks = clusters.map((c) => {
        const idx = c.peakIdx;
        const tr = this.chTracker[idx];
        const zNorm = clamp((tr.filtMm - 50) / 340, 0, 1);
        let midi = midis[idx];
        // Laser Harp: 6 beams x 3 vertical octave layers (50..160 / 160..280 / 280..410 mm = 18 notes!)
        if (inst === "laserharp") {
          const layer = tr.filtMm < 160 ? 0 : tr.filtMm < 280 ? 1 : 2;
          midi = clamp(midis[idx] + layer * 12, 36, 96);
        }
        // Handpan: velocity-scaled strike amplitude
        const strikeBoost = inst === "handpan" ? clamp(Math.abs(tr.vzMmPerS) / 450, 0, 0.45) : 0;
        const strumDir = tr.vzMmPerS > 40 ? -1 : 1; // moving DOWN = descending strum, UP = ascending
        const strumMs = clamp(52 - Math.abs(tr.vzMmPerS) * 0.08, 18, 52);
        return {
          idx,
          zMm: tr.filtMm,
          zNorm,
          midi,
          hz: midiToHz(midi),
          amp: clamp(0.28 + zNorm * 0.62 + strikeBoost, 0.25, 1.0),
          triggerSeq: tr.triggerSeq,
          strumDir,
          strumMs,
        };
      });

      peaks.sort((a, b) => a.zMm - b.zMm);
      const hands = [];
      if (peaks.length > 0) {
        hands.push(peaks[0]);
        let cand2 = null;
        for (let k = 1; k < peaks.length; k++) {
          const p2 = peaks[k];
          const gap = Math.abs(p2.idx - peaks[0].idx);
          const lo = Math.min(peaks[0].idx, p2.idx);
          const hi = Math.max(peaks[0].idx, p2.idx);
          let hasConfirmedEmptyGap = false;
          for (let g = lo + 1; g < hi; g++) {
            const gtr = this.chTracker[g];
            if (!gtr.active && gtr.emptySincePerf > 0 && now - gtr.emptySincePerf >= 120) {
              hasConfirmedEmptyGap = true;
              break;
            }
          }
          if (gap >= 3 || (gap >= 2 && hasConfirmedEmptyGap)) {
            cand2 = p2;
            break;
          }
        }
        if (cand2) {
          if (this.twoHandSincePerf === 0) this.twoHandSincePerf = now;
          if (now - this.twoHandSincePerf >= 60) {
            hands.push(cand2);
          }
        } else {
          this.twoHandSincePerf = 0;
        }
      } else {
        this.twoHandSincePerf = 0;
      }

      hands.sort((a, b) => a.idx - b.idx);
      this._lastAirPeakIdx = hands.length > 0 ? hands[0].idx : -1;

      // Ambient Swell 2-hand orchestral conduct: Left hand selects chord, Right hand height sweeps filter!
      if (inst === "pad" && hands.length === 2) {
        const rightZ = hands[1].zNorm;
        hands[0].zNorm = rightZ;
        hands[0].amp = clamp(0.28 + rightZ * 0.72, 0.25, 1.0);
        return [hands[0]];
      }

      return hands;
    }

    _sampleSongTarget(loopT) {
      const evts = this.songTimeline.events;
      if (!evts || evts.length === 0) return null;
      const totalMs = this.songTimeline.totalMs;
      let t = ((loopT % totalMs) + totalMs) % totalMs;
      for (let i = 0; i < evts.length; i++) {
        const e = evts[i];
        if (t >= e.tStart && t < e.tEnd) {
          const next = evts[(i + 1) % evts.length];
          const dur = Math.max(1, e.tEnd - e.tStart);
          const frac = (t - e.tStart) / dur;
          // Hold target steady for first 72% of note, then glide smoothly into next note
          const glide = frac > 0.72 ? (frac - 0.72) / 0.28 : 0;
          const s = glide * glide * (3 - 2 * glide);
          return {
            x: e.x + (next.x - e.x) * s,
            zMm: e.zMm + (next.zMm - e.zMm) * s,
            midi: e.midi,
            name: midiToName(clamp(e.midi + this.octaveShift * 12, 36, 96)),
            evt: e,
          };
        }
      }
      const first = evts[0];
      return { x: first.x, zMm: first.zMm, midi: first.midi, name: first.name, evt: first };
    }

    setPitchSnapMode(mode) {
      this.pitchSnapMode = mode || "c_major";
      this.lockedMidi = null;
    }

    setStabilizerMode(mode) {
      this.stabilizerMode = mode || "lock";
      this.liveStab.init = false;
    }

    _quantizePitch(rawHz) {
      if (!rawHz || rawHz < 40) {
        this.lockedMidi = null;
        return { hz: 0, note: "---" };
      }
      const midiFloat = 69 + 12 * Math.log2(rawHz / 440);
      if (this.pitchSnapMode === "free") {
        this.lockedMidi = null;
        return { hz: rawHz, note: midiToName(Math.round(midiFloat)) };
      }
      const allowed =
        this.pitchSnapMode === "pentatonic"
          ? [0, 2, 4, 7, 9]
          : this.pitchSnapMode === "c_major"
            ? [0, 2, 4, 5, 7, 9, 11]
            : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      const baseOct = Math.floor(midiFloat / 12);
      let bestMidi = Math.round(midiFloat);
      let bestDist = 999;
      for (let o = baseOct - 1; o <= baseOct + 1; o++) {
        for (let i = 0; i < allowed.length; i++) {
          const cand = o * 12 + allowed[i];
          const dist = Math.abs(midiFloat - cand);
          if (dist < bestDist) {
            bestDist = dist;
            bestMidi = cand;
          }
        }
      }
      if (this.lockedMidi !== null && bestMidi !== this.lockedMidi) {
        const distCur = Math.abs(midiFloat - this.lockedMidi);
        if (distCur < bestDist + 0.32) {
          bestMidi = this.lockedMidi;
        }
      }
      this.lockedMidi = bestMidi;
      const snappedHz = 440 * Math.pow(2, (bestMidi - 69) / 12);
      return { hz: snappedHz, note: midiToName(bestMidi) };
    }

    updateHardwareState(play, servosUs) {
      if (play) {
        this.hwPlay = play;
      }
      if (Array.isArray(servosUs) && servosUs.length === 6) {
        this.hwServosUs = servosUs.slice();
      }
    }

    // ---- Performance Recorder & Replay ----
    toggleRecording() {
      if (this.recording) {
        this.stopRecording();
      } else {
        this.stopReplay();
        this.recordedFrames = [];
        this.recording = true;
        this.recordStartPerf = performance.now();
        this._emitRecorderState();
      }
    }

    stopRecording() {
      if (!this.recording) return;
      this.recording = false;
      this._emitRecorderState();
    }

    toggleReplay() {
      if (this.replaying) {
        this.stopReplay();
      } else if (this.recordedFrames.length > 0) {
        this.stopRecording();
        this.audio.unlock();
        this.replaying = true;
        this.replayStartPerf = performance.now();
        this.replayIdx = 0;
        this._emitRecorderState();
      }
    }

    stopReplay() {
      if (!this.replaying) return;
      this.replaying = false;
      this._emitRecorderState();
    }

    exportRecordingJson() {
      if (this.recordedFrames.length === 0) return false;
      const payload = {
        format: "prism-studio-performance-v1",
        exported_at: new Date().toISOString(),
        frame_count: this.recordedFrames.length,
        frames: this.recordedFrames,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "prism_performance.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    }

    _emitRecorderState() {
      this.onRecorderStateChange({
        recording: this.recording,
        replaying: this.replaying,
        frameCount: this.recordedFrames.length,
      });
    }

    // ---- Pointer Interaction for SIM / MOUSE PLAY ----
    _bindPointerEvents() {
      const cv = this.stageCanvas;
      if (!cv) return;

      const updateFromEvent = (e) => {
        const rect = cv.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = clamp((e.clientX - rect.left) / rect.width, 0.02, 0.98);
        const ny = clamp((e.clientY - rect.top) / rect.height, 0.08, 0.90);
        this.simX = nx;
        this.simZ = normYToZ(ny);
      };

      cv.addEventListener("pointerdown", (e) => {
        if (!this.renderActive) return;
        if (this.replaying) this.stopReplay();
        this.audio.unlock();
        this.simActive = true;
        updateFromEvent(e);
        if (cv.setPointerCapture) {
          try {
            cv.setPointerCapture(e.pointerId);
          } catch (_) {}
        }
      });

      cv.addEventListener("pointermove", (e) => {
        if (!this.simActive) return;
        updateFromEvent(e);
      });

      const stopSim = (e) => {
        if (!this.simActive) return;
        this.simActive = false;
        if (cv.releasePointerCapture && e.pointerId !== undefined) {
          try {
            cv.releasePointerCapture(e.pointerId);
          } catch (_) {}
        }
      };

      cv.addEventListener("pointerup", stopSim);
      cv.addEventListener("pointercancel", stopSim);
      cv.addEventListener("pointerleave", (e) => {
        if (e.buttons === 0) this.simActive = false;
      });
    }

    start() {
      if (this.rafId !== null) return;
      this.lastFrameTs = performance.now();
      const tick = (now) => {
        const dt = clamp((now - this.lastFrameTs) / 1000, 0.001, 0.05);
        this.lastFrameTs = now;
        this._step(now, dt);
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    stop() {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _computeSimTelemetry(now) {
      this.simWavePhase = now * 0.0055;
      const active = this.simActive;
      const x = this.simX;
      const zMm = this.simZ;
      const midi = xToMidi(x);
      const hz = active ? midiToHz(midi) : 0;
      // Closer hand (smaller Z) -> louder amplitude
      const { zMinMm, zMaxMm } = getSensorConstants();
      const amp = active ? clamp(1.0 - (zMm - zMinMm) / (zMaxMm - zMinMm) * 0.72, 0.18, 0.96) : 0;
      const note = active ? midiToName(midi) : "---";

      // 6 simulated ultrasonic distances (Gaussian dip around pointer X)
      const ranges = [];
      for (let i = 0; i < 6; i++) {
        const cx = (i + 0.5) / 6;
        const distX = Math.abs(x - cx);
        if (active && distX < 0.28) {
          const influence = Math.exp(-(distX * distX) / 0.018);
          const d = Math.round(zMm + (1 - influence) * 190);
          ranges.push(clamp(d, 50, 420));
        } else {
          ranges.push(420);
        }
      }

      // Simulated 24x8 dot matrix (column-byte format, bit 0 = top or bottom)
      const dotBytes = new Array(24).fill(0);
      for (let c = 0; c < 24; c++) {
        const u = c / 23;
        if (active) {
          const env = Math.exp(-Math.pow((u - x) * 5.2, 2));
          const wave = Math.sin(u * 12.0 - this.simWavePhase * 2.2) * 0.5 + 0.5;
          const h = clamp(Math.round((0.15 + env * 0.75 + wave * 0.25) * amp * 7), 0, 7);
          let colMask = 0;
          for (let r = 0; r <= h; r++) {
            colMask |= 1 << (7 - r);
          }
          dotBytes[c] = colMask;
        } else {
          // Gentle idle horizon ripple
          const r = 6 + (Math.sin(u * 7.5 - this.simWavePhase * 0.6) > 0.2 ? 0 : 1);
          dotBytes[c] = 1 << clamp(r, 0, 7);
        }
      }

      // Simulated 6-servo wave angles clamped safely inside [600, 2400] us
      const servos = [];
      for (let i = 0; i < 6; i++) {
        const u = i / 5;
        const ampUs = active ? 620 * amp : 140;
        const offset = Math.sin(u * 3.8 - this.simWavePhase * (active ? 1.5 : 0.65) + x * 3.1) * ampUs;
        servos.push(clamp(Math.round(1500 + offset), 600, 2400));
      }

      return {
        active,
        hands: active ? 1 : 0,
        x,
        zMm,
        hz,
        amp,
        note,
        ranges,
        dotBytes,
        servos,
      };
    }

    _step(now, dt) {
      let frame;

      if (this.replaying && this.recordedFrames.length > 0) {
        const elapsed = now - this.replayStartPerf;
        while (
          this.replayIdx + 1 < this.recordedFrames.length &&
          this.recordedFrames[this.replayIdx + 1].t_ms <= elapsed
        ) {
          this.replayIdx++;
        }
        const rf = this.recordedFrames[this.replayIdx];
        if (this.audioOwned && rf.instrument && rf.instrument !== this.audio.instrument) {
          this.audio.setInstrument(rf.instrument);
        }
        this.simX = rf.x;
        this.simZ = rf.z_mm;
        this.simActive = rf.amp > 0.01;
        frame = this._computeSimTelemetry(now);
        frame.hz = rf.hz;
        frame.amp = rf.amp;
        frame.note = rf.note || (rf.hz > 0 ? midiToName(Math.round(69 + 12 * Math.log2(rf.hz / 440))) : "---");
        frame.active = rf.amp > 0.01;
        if (frame.active && frame.hz > 40) {
          const bm = Math.round(69 + 12 * Math.log2(frame.hz / 440));
          frame.voices = this._expandHarmony([{ midi: bm, hz: frame.hz, amp: frame.amp }]);
        } else {
          frame.voices = [];
        }

        const lastFrame = this.recordedFrames[this.recordedFrames.length - 1];
        if (elapsed > lastFrame.t_ms + 250) {
          this.stopReplay();
          this.simActive = false;
        }
      } else if (this.inputSource === "live" && !this.simActive && this.hwPlay && this.hwPlay.fresh) {
        const hp = this.hwPlay;
        if (this.playMode === "air_keys") {
          const airHands = this._stepAirKeysLive(now, hp.ranges_mm);
          const voices = this._expandHarmony(airHands);
          const active = airHands.length > 0;
          const lead = active ? airHands[0] : null;
          const noteLbl = active
            ? airHands.map((h) => this._chordLabelForMidi(h.midi)).join("+")
            : "---";
          frame = {
            active,
            hands: airHands.length,
            airHands,
            voices,
            x: lead ? (lead.idx + 0.5) / 6 : 0.5,
            zMm: lead ? lead.zMm : 200,
            hz: lead ? lead.hz : 0,
            amp: lead ? lead.amp : 0,
            note: noteLbl,
            ranges: hp.ranges_mm || [0, 0, 0, 0, 0, 0],
            dotBytes: hp.dot_bytes || new Array(24).fill(0),
            servos: this.hwServosUs,
          };
        } else {
          const { sensorXMm, arraySpanMm } = getSensorConstants();
          const hasHwHand = hp.hands > 0 && hp.z_mm > 0;
          let fbActive = false;
          let fbX = 0.5;
          let fbZ = 200;
          if (!hasHwHand && Array.isArray(hp.ranges_mm) && hp.ranges_mm.length === 6) {
            let wSum = 0;
            let xNum = 0;
            let zNum = 0;
            for (let i = 0; i < 6; i++) {
              const d = hp.ranges_mm[i];
              if (d >= 45 && d < 410) {
                const prox = 450 - d;
                const w = prox * prox;
                wSum += w;
                xNum += (sensorXMm[i] / arraySpanMm) * w;
                zNum += d * w;
              }
            }
            if (wSum > 0) {
              fbActive = true;
              fbX = clamp(xNum / wSum, 0, 1);
              fbZ = clamp(zNum / wSum, 50, 410);
            }
          }
          const rawActive = hasHwHand || fbActive;
          const rawX = hasHwHand ? clamp(hp.x, 0, 1) : fbX;
          const rawZ = hasHwHand ? hp.z_mm : fbZ;
          const rawHz = rawActive
            ? (hp.hz0 > 40 ? hp.hz0 : clamp(196 * Math.pow(2, rawX * 2.5), 65, 3520))
            : 0;
          const rawAmp = rawActive
            ? (hp.d0_pm > 0 ? clamp(hp.d0_pm / 500, 0.15, 1.0) : clamp(1.0 - (rawZ - 50) / 360, 0.25, 1.0))
            : 0;

          let outX = rawX;
          let outZ = rawZ;
          let outHz = rawHz;
          let outAmp = rawAmp;
          let outActive = rawActive;

          if (this.stabilizerMode !== "raw") {
            const isLock = this.stabilizerMode === "lock";
            const alpha = isLock ? 0.22 : 0.45;
            const deadX = isLock ? 0.025 : 0.015;
            const maxStepX = isLock ? 0.045 : 0.085;
            const holdMs = isLock ? 180 : 100;

            if (rawActive) {
              this.liveStab.lastActivePerf = now;
              if (!this.liveStab.init) {
                this.liveStab.x = rawX;
                this.liveStab.zMm = rawZ;
                this.liveStab.hz = rawHz;
                this.liveStab.amp = rawAmp;
                this.liveStab.init = true;
              } else {
                let dx = rawX - this.liveStab.x;
                if (Math.abs(dx) < deadX) {
                  dx = 0;
                } else {
                  dx = clamp(dx * alpha, -maxStepX, maxStepX);
                }
                this.liveStab.x = clamp(this.liveStab.x + dx, 0, 1);
                this.liveStab.zMm = this.liveStab.zMm + (rawZ - this.liveStab.zMm) * alpha;
                this.liveStab.amp = this.liveStab.amp + (rawAmp - this.liveStab.amp) * alpha;
                if (Math.abs(rawHz - this.liveStab.hz) > 1.5) {
                  this.liveStab.hz = this.liveStab.hz + (rawHz - this.liveStab.hz) * alpha;
                }
              }
              outX = this.liveStab.x;
              outZ = this.liveStab.zMm;
              outHz = this.liveStab.hz;
              outAmp = this.liveStab.amp;
              outActive = true;
            } else if (this.liveStab.init && now - this.liveStab.lastActivePerf <= holdMs) {
              outX = this.liveStab.x;
              outZ = this.liveStab.zMm;
              outHz = this.liveStab.hz;
              outAmp = this.liveStab.amp;
              outActive = true;
            } else {
              this.liveStab.init = false;
              this.lockedMidi = null;
            }
          }

          const shiftedHz = outActive ? clamp(outHz * Math.pow(2, this.octaveShift), 65, 3520) : 0;
          const q = outActive ? this._quantizePitch(shiftedHz) : { hz: 0, note: "---" };
          const baseMidi = q.hz > 40 ? Math.round(69 + 12 * Math.log2(q.hz / 440)) : 60;
          const voices = outActive ? this._expandHarmony([{ midi: baseMidi, hz: q.hz, amp: outAmp }]) : [];
          frame = {
            active: outActive,
            hands: outActive ? Math.max(1, hp.hands) : 0,
            airHands: [],
            voices,
            x: outX,
            zMm: outZ,
            hz: q.hz,
            amp: outAmp,
            note: outActive ? (this.harmonyMode === "single" ? q.note : this._chordLabelForMidi(baseMidi)) : "---",
            ranges: hp.ranges_mm || [0, 0, 0, 0, 0, 0],
            dotBytes: hp.dot_bytes || new Array(24).fill(0),
            servos: this.hwServosUs,
          };
        }
      } else {
        frame = this._computeSimTelemetry(now);
        if (this.playMode === "air_keys") {
          const midis = this._getAirKeyMidis();
          const idx = clamp(Math.floor(this.simX * 6), 0, 5);
          const airHands = frame.active
            ? [{ idx, zMm: frame.zMm, midi: midis[idx], hz: midiToHz(midis[idx]), amp: frame.amp }]
            : [];
          frame.airHands = airHands;
          frame.voices = this._expandHarmony(airHands);
          if (frame.active) {
            frame.hz = airHands[0].hz;
            frame.note = this._chordLabelForMidi(airHands[0].midi);
          }
        } else {
          frame.airHands = [];
          if (frame.active) {
            const shifted = clamp(frame.hz * Math.pow(2, this.octaveShift), 65, 3520);
            const q = this._quantizePitch(shifted);
            const bm = Math.round(69 + 12 * Math.log2(q.hz / 440));
            frame.hz = q.hz;
            frame.note = this.harmonyMode === "single" ? q.note : this._chordLabelForMidi(bm);
            frame.voices = this._expandHarmony([{ midi: bm, hz: q.hz, amp: frame.amp }]);
          } else {
            frame.voices = [];
          }
        }
      }

      // Record frame if recording active
      if (this.recording) {
        const tMs = Math.round(now - this.recordStartPerf);
        const last = this.recordedFrames[this.recordedFrames.length - 1];
        if (!last || tMs - last.t_ms >= 20) {
          this.recordedFrames.push({
            t_ms: tMs,
            x: Number(frame.x.toFixed(4)),
            z_mm: Math.round(frame.zMm),
            hz: Number(frame.hz.toFixed(2)),
            amp: Number(frame.amp.toFixed(3)),
            note: frame.note,
            instrument: this.audio.instrument,
          });
          if (this.recordedFrames.length % 15 === 0) {
            this._emitRecorderState();
          }
        }
      }

      // Optional Rhythm / Beat Backing Clock — strictly gated by audioOwned (AUD-13, AUD-16)
      let beatPulseHit = false;
      if (this.audioOwned && (this.beatBacking !== "off" || this.beatSyncMode !== "free")) {
        const stepsPerCycle = this.beatBacking === "carol_waltz" ? 12 : 16;
        this.beatsPerCycle = stepsPerCycle / 4;
        const stepMs = 60000 / Math.max(40, this.bpm) / 4; // 16th-note interval
        const elapsed = Math.max(0, now - this.beatAnchorPerf);
        const stepIndex = Math.floor(elapsed / stepMs);
        const subStep = stepIndex % stepsPerCycle;
        this.currentBeat4 = Math.floor(subStep / 4);
        this.beatPhase = (elapsed % (stepMs * 4)) / (stepMs * 4);
        if (stepIndex !== this.lastStep16) {
          this.lastStep16 = stepIndex;
          if (this.beatBacking !== "off" && this.audio && typeof this.audio.triggerBeatTick === "function") {
            this.audio.triggerBeatTick(subStep, this.beatBacking);
          }
          const syncDivMap = { sixteenth: 1, eighth: 2, quarter: 4, half: 8 };
          const syncDiv = syncDivMap[this.beatSyncMode] || 0;
          if (syncDiv > 0 && subStep % syncDiv === 0) {
            this.beatPulseSeq++;
            beatPulseHit = true;
          }
        }
      }

      if (
        this.audioOwned &&
        this.beatSyncMode !== "free" &&
        frame.active &&
        Array.isArray(frame.voices) &&
        frame.voices.length > 0
      ) {
        const accent = this.currentBeat4 === 0 ? 1.0 : 0.88;
        const stepSec = 60 / Math.max(40, this.bpm) / 4;
        const syncDivMap = { sixteenth: 1, eighth: 2, quarter: 4, half: 8 };
        const beatDurSec = stepSec * (syncDivMap[this.beatSyncMode] || 2);
        frame.voices = frame.voices.map((v) => ({
          ...v,
          amp: clamp((v.amp || 0.5) * accent, 0.05, 1.0),
          beatLocked: true,
          beatDurSec,
          triggerSeq: beatPulseHit ? this.beatPulseSeq : 0,
        }));
      }

      // Feed Polyphonic WebAudio synthesizer ONLY while Tab 1 owns audio (AUD-16)
      if (this.audioOwned) {
        if (Array.isArray(frame.voices)) {
          this.audio.updateVoices(frame.voices);
        } else {
          this.audio.updatePlay({
            active: frame.active,
            hz: frame.hz,
            amp: frame.amp,
          });
        }
      }

      // Render canvases ONLY while Tab 1 is visible (AUD-16)
      if (this.renderActive) {
        // Critically-damped spring interpolation for smooth stage pointer
        const targetX =
          this.inputSource === "live" && !this.simActive && this.playMode !== "air_keys"
            ? 0.08 + clamp(frame.x, 0, 1) * 0.84
            : clamp(frame.x, 0.02, 0.98);
        const targetY = zToNormY(frame.zMm || 200);
        const omega = 22.0; // natural angular frequency (critically damped: zeta = 1)
        const dx = this.dispX - targetX;
        const dy = this.dispY - targetY;
        const ax = -omega * omega * dx - 2 * omega * this.velX;
        const ay = -omega * omega * dy - 2 * omega * this.velY;
        this.velX += ax * dt;
        this.velY += ay * dt;
        this.dispX = clamp(this.dispX + this.velX * dt, 0.01, 0.99);
        this.dispY = clamp(this.dispY + this.velY * dt, 0.05, 0.94);

        if (frame.active) {
          this.trail.push({ x: this.dispX, y: this.dispY, life: 1.0 });
          if (this.trail.length > 28) this.trail.shift();
        }
        for (let i = this.trail.length - 1; i >= 0; i--) {
          this.trail[i].life -= dt * 2.4;
          if (this.trail[i].life <= 0) this.trail.splice(i, 1);
        }

        // Play-Along accuracy scoring
        this._updatePlayAlongScore(now, frame);

        // Render canvases
        this._drawStage(now, frame);
        this._drawScope();
        this._drawDotMatrix(frame.dotBytes);
        this._drawServoTwin(frame.servos);
      }

      this.onTelemetryUpdate({
        active: frame.active,
        hands: frame.hands,
        airHands: Array.isArray(frame.airHands) ? frame.airHands : [],
        note: frame.note,
        hz: frame.hz,
        zMm: frame.zMm,
        x: frame.x,
        accuracyPct: this.accuracyPct,
      });
    }

    _updatePlayAlongScore(now, frame) {
      if (this.songKey === "free" || this.songTimeline.events.length === 0) {
        this.accuracyPct = 0;
        return;
      }
      const loopT = (now - this.songStartPerf) % this.songTimeline.totalMs;
      let currentEvt = null;
      for (let i = 0; i < this.songTimeline.events.length; i++) {
        const e = this.songTimeline.events[i];
        if (loopT >= e.tStart && loopT < e.tEnd) {
          currentEvt = e;
          break;
        }
      }
      if (!currentEvt) return;
      this.accuracySamples++;
      if (frame.active) {
        const errX = Math.abs(frame.x - currentEvt.x);
        if (errX <= 0.075) {
          this.accuracyHits++;
        }
      }
      if (this.accuracySamples > 0) {
        this.accuracyPct = Math.round((this.accuracyHits / this.accuracySamples) * 100);
      }
    }

    _syncCanvasSize(canvas) {
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(10, Math.floor(rect.width));
      const h = Math.max(10, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.floor(w * dpr);
      const ph = Math.floor(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { ctx, w, h };
    }

    _drawStage(now, frame) {
      const view = this._syncCanvasSize(this.stageCanvas);
      if (!view) return;
      const { ctx, w, h } = view;

      // 1. Dark architectural orchestra stage backdrop
      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, "#0b0e14");
      bgGrad.addColorStop(0.55, "#101622");
      bgGrad.addColorStop(1, "#0d121b");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Subtle warm stage spotlight cone (brass gold, zero purple/neon)
      const spotGrad = ctx.createRadialGradient(w * 0.5, h * 0.12, 12, w * 0.5, h * 0.45, Math.max(w, h) * 0.68);
      spotGrad.addColorStop(0, "rgba(240, 180, 41, 0.08)");
      spotGrad.addColorStop(0.6, "rgba(240, 180, 41, 0.02)");
      spotGrad.addColorStop(1, "rgba(11, 14, 20, 0)");
      ctx.fillStyle = spotGrad;
      ctx.fillRect(0, 0, w, h);

      // Optional Nano Banana /assets/orchestra-stage.png underlay
      if (this.stageBgLoaded && this.stageBgImg) {
        ctx.save();
        ctx.globalAlpha = 0.28;
        const iw = this.stageBgImg.naturalWidth || w;
        const ih = this.stageBgImg.naturalHeight || h;
        const scale = Math.max(w / iw, h / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        ctx.drawImage(this.stageBgImg, (w - dw) / 2, (h - dh) / 2, dw, dh);
        ctx.restore();

        // Dark readability vignette over artwork
        const vig = ctx.createLinearGradient(0, 0, 0, h);
        vig.addColorStop(0, "rgba(11, 14, 20, 0.55)");
        vig.addColorStop(0.5, "rgba(11, 14, 20, 0.28)");
        vig.addColorStop(1, "rgba(11, 14, 20, 0.80)");
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, w, h);
      }

      // 2. Subtle acoustic pitch & Z-height engineering grid
      ctx.strokeStyle = "rgba(38, 48, 66, 0.65)";
      ctx.lineWidth = 1;
      const zMarks = [400, 300, 200, 100];
      ctx.font = '11px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      zMarks.forEach((z) => {
        const y = zToNormY(z) * h;
        ctx.beginPath();
        ctx.moveTo(46, y);
        ctx.lineTo(w - 14, y);
        ctx.stroke();
        ctx.fillStyle = "#64748b";
        ctx.fillText(z + "mm", 8, y);
      });

      // Vertical octave reference lines (shifted by octaveShift)
      const baseOct = 4 + this.octaveShift;
      const pitchRefs = [
        [60, `C${baseOct}`], [67, `G${baseOct}`], [72, `C${baseOct + 1}`], [79, `G${baseOct + 1}`], [84, `C${baseOct + 2}`],
      ];
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      if (this.playMode === "air_keys") {
        // 6-Zone Air Keys Architectural Pillars
        const airMidis = this._getAirKeyMidis();
        const activeIdxSet = new Set((frame.airHands || []).map((h) => h.idx));
        const zoneW = w / 6;
        for (let i = 0; i < 6; i++) {
          const zx = i * zoneW;
          const isHit = activeIdxSet.has(i);
          ctx.fillStyle = isHit ? "rgba(240, 180, 41, 0.14)" : "rgba(17, 22, 32, 0.22)";
          ctx.fillRect(zx + 2, 22, zoneW - 4, h - 50);
          ctx.strokeStyle = isHit ? "rgba(240, 180, 41, 0.72)" : "rgba(38, 48, 66, 0.55)";
          ctx.lineWidth = isHit ? 1.5 : 1;
          ctx.strokeRect(zx + 2, 22, zoneW - 4, h - 50);

          const keyLabel = this._chordLabelForMidi(airMidis[i]);
          ctx.fillStyle = isHit ? "#f0b429" : "#cbd5e1";
          ctx.font = 'bold 12px "JetBrains Mono", Consolas, monospace';
          ctx.fillText(keyLabel, zx + zoneW * 0.5, 6);
        }
        // Laser Harp: draw 2 crisp horizontal vertical-octave divider lines (160 mm, 280 mm = 18 laser cells)
        if (this.audio && this.audio.instrument === "laserharp") {
          ctx.save();
          ctx.strokeStyle = "rgba(240, 180, 41, 0.45)";
          ctx.setLineDash([6, 4]);
          ctx.lineWidth = 1.2;
          [160, 280].forEach((zCut, lIdx) => {
            const ly = zToNormY(zCut) * h;
            ctx.beginPath();
            ctx.moveTo(46, ly);
            ctx.lineTo(w - 14, ly);
            ctx.stroke();
            ctx.fillStyle = "#f0b429";
            ctx.font = '10px "JetBrains Mono", Consolas, monospace';
            ctx.textAlign = "right";
            ctx.fillText(lIdx === 0 ? "+1 OCT" : "+2 OCT", w - 16, ly - 10);
          });
          ctx.setLineDash([]);
          ctx.restore();
        }
      } else {
        pitchRefs.forEach(([midi, lbl]) => {
          const x = midiToX(midi) * w;
          ctx.strokeStyle = "rgba(38, 48, 66, 0.5)";
          ctx.beginPath();
          ctx.moveTo(x, 22);
          ctx.lineTo(x, h - 32);
          ctx.stroke();
          ctx.fillStyle = "#94a3b8";
          ctx.fillText(lbl, x, 6);
        });
      }

      // 3. 6 Ultrasonic Sensor Beam Cones rising from bottom array
      const { sensorXMm, arraySpanMm } = getSensorConstants();
      const sensorBaseY = h - 24;
      for (let i = 0; i < 6; i++) {
        const cx =
          this.playMode === "air_keys"
            ? ((i + 0.5) / 6) * w
            : (0.08 + (sensorXMm[i] / arraySpanMm) * 0.84) * w;
        const dMm = frame.ranges[i] || 0;
        const valid = dMm > 20 && dMm < 410;
        const hitY = valid ? zToNormY(dMm) * h : h * 0.14;
        const halfBase = Math.max(8, (w / 6) * 0.10);
        const halfTop = Math.max(22, (w / 6) * 0.34);

        const coneGrad = ctx.createLinearGradient(cx, sensorBaseY, cx, hitY);
        if (valid) {
          coneGrad.addColorStop(0, "rgba(240, 180, 41, 0.24)");
          coneGrad.addColorStop(0.65, "rgba(56, 189, 248, 0.12)");
          coneGrad.addColorStop(1, "rgba(56, 189, 248, 0.02)");
        } else {
          coneGrad.addColorStop(0, "rgba(56, 189, 248, 0.08)");
          coneGrad.addColorStop(1, "rgba(56, 189, 248, 0.0)");
        }

        ctx.fillStyle = coneGrad;
        ctx.beginPath();
        ctx.moveTo(cx - halfBase, sensorBaseY);
        ctx.lineTo(cx + halfBase, sensorBaseY);
        ctx.lineTo(cx + halfTop, hitY);
        ctx.lineTo(cx - halfTop, hitY);
        ctx.closePath();
        ctx.fill();

        // Echo reflection bar inside active beam
        if (valid) {
          ctx.strokeStyle = "rgba(240, 180, 41, 0.72)";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cx - 18, hitY);
          ctx.lineTo(cx + 18, hitY);
          ctx.stroke();
        }

        // Bottom sensor transducer pill
        ctx.fillStyle = valid ? "#171e2c" : "#111620";
        ctx.strokeStyle = valid ? "#38bdf8" : "#263042";
        ctx.lineWidth = 1;
        ctx.fillRect(cx - 34, sensorBaseY + 2, 68, 18);
        ctx.strokeRect(cx - 34, sensorBaseY + 2, 68, 18);

        ctx.fillStyle = valid ? "#cbd5e1" : "#64748b";
        ctx.font = '10px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const dText = dMm > 0 && dMm < 415 ? `C${i + 1} ${dMm}` : `C${i + 1} ---`;
        ctx.fillText(dText, cx, sensorBaseY + 11);
      }

      // 4. Play-Along Conductor Guide & Real-Time Target Trajectory Ribbon
      if (this.songKey !== "free" && this.songTimeline.events.length > 0) {
        const totalMs = this.songTimeline.totalMs;
        const loopT = (now - this.songStartPerf) % totalMs;
        const lookAheadMs = 2600;

        if (this.playMode === "follow_path" || this.playMode === "trajectory") {
          // Draw continuous real-time target trajectory curve over [now .. now + 2200 ms]
          const steps = 36;
          ctx.save();
          ctx.lineWidth = this.playMode === "follow_path" ? 3.5 : 2;
          ctx.lineCap = "round";
          for (let s = 0; s < steps; s++) {
            const t0 = loopT + (s / steps) * 2200;
            const t1 = loopT + ((s + 1) / steps) * 2200;
            const p0 = this._sampleSongTarget(t0);
            const p1 = this._sampleSongTarget(t1);
            if (!p0 || !p1) continue;
            const fade = 1 - s / steps;
            ctx.strokeStyle =
              s < 5
                ? `rgba(240, 180, 41, ${(0.85 * fade + 0.15).toFixed(2)})`
                : `rgba(56, 189, 248, ${(0.65 * fade + 0.12).toFixed(2)})`;
            ctx.beginPath();
            ctx.moveTo(p0.x * w, zToNormY(p0.zMm) * h);
            ctx.lineTo(p1.x * w, zToNormY(p1.zMm) * h);
            ctx.stroke();
          }

          // Real-time moving Target Pacer Ring + Direction Vector Arrow
          const curTarget = this._sampleSongTarget(loopT);
          const nextTarget = this._sampleSongTarget(loopT + 220);
          if (curTarget) {
            const tx = curTarget.x * w;
            const ty = zToNormY(curTarget.zMm) * h;
            const hit = frame.active && Math.abs(frame.x - curTarget.x) <= 0.085;
            if (nextTarget) {
              const nx = nextTarget.x * w;
              const ny = zToNormY(nextTarget.zMm) * h;
              const ang = Math.atan2(ny - ty, nx - tx);
              const dist = Math.hypot(nx - tx, ny - ty);
              if (dist > 6) {
                ctx.strokeStyle = "#38bdf8";
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.moveTo(tx, ty);
                ctx.lineTo(tx + Math.cos(ang) * 28, ty + Math.sin(ang) * 28);
                ctx.stroke();
              }
            }
            ctx.strokeStyle = hit ? "#10b981" : "#f0b429";
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(tx, ty, 22, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = hit ? "rgba(16, 185, 129, 0.24)" : "rgba(240, 180, 41, 0.16)";
            ctx.fill();
            ctx.fillStyle = "#f1f5f9";
            ctx.font = 'bold 11px "JetBrains Mono", Consolas, monospace';
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(curTarget.name, tx, ty);
          }
          ctx.restore();
        }

        this.songTimeline.events.forEach((evt) => {
          let dtStart = evt.tStart - loopT;
          if (dtStart < -600) dtStart += totalMs;
          if (dtStart > 0 && dtStart <= lookAheadMs) {
            const frac = dtStart / lookAheadMs;
            const tx = evt.x * w;
            const targetY = zToNormY(evt.zMm) * h;
            const orbY = targetY - frac * (targetY - 26);

            ctx.save();
            ctx.globalAlpha = 0.25 + (1 - frac) * 0.65;
            ctx.strokeStyle = "#38bdf8";
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.arc(tx, orbY, 9 + (1 - frac) * 4, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
            ctx.fill();
            ctx.fillStyle = "#cbd5e1";
            ctx.font = '10px "JetBrains Mono", Consolas, monospace';
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(midiToName(clamp(evt.midi + this.octaveShift * 12, 36, 96)), tx, orbY);
            ctx.restore();
          }
        });
      }

      // 5. Hand Visualization (2-Hand Air Keys Markers OR 1-Hand Trajectory Comet Trail)
      if (this.playMode === "air_keys") {
        const airHands = frame.airHands || [];
        if (airHands.length > 0) {
          airHands.forEach((hd, hIdx) => {
            const hx = ((hd.idx + 0.5) / 6) * w;
            const hy = zToNormY(hd.zMm) * h;
            const tag = `H${hIdx + 1} · ${this._chordLabelForMidi(hd.midi)} · ${Math.round(hd.zMm)}mm`;
            ctx.save();
            ctx.strokeStyle = hIdx === 0 ? "#f0b429" : "#38bdf8";
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.arc(hx, hy, 15, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = hIdx === 0 ? "#f0b429" : "#38bdf8";
            ctx.beginPath();
            ctx.arc(hx, hy, 5, 0, Math.PI * 2);
            ctx.fill();

            ctx.font = 'bold 11px "JetBrains Mono", Consolas, monospace';
            const tw = ctx.measureText(tag).width + 14;
            const bx = clamp(hx - tw * 0.5, 48, w - tw - 10);
            const by = clamp(hy - 34, 24, sensorBaseY - 28);
            ctx.fillStyle = "rgba(17, 22, 32, 0.92)";
            ctx.strokeStyle = hIdx === 0 ? "#f0b429" : "#38bdf8";
            ctx.lineWidth = 1;
            ctx.fillRect(bx, by, tw, 22);
            ctx.strokeRect(bx, by, tw, 22);
            ctx.fillStyle = "#f1f5f9";
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            ctx.fillText(tag, bx + 7, by + 11);
            ctx.restore();
          });
        } else {
          ctx.fillStyle = "rgba(148, 163, 184, 0.78)";
          ctx.font = '12px Pretendard, "Malgun Gothic", sans-serif';
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const instHints = {
            handpan: "HANDPAN: 6개 존 위에서 손을 위→아래로 톡 내려치거나 제자리 바운스 타격 (높이=배음 밝기)",
            pad: "AMBIENT SWELL: 왼손=코드 선택, 오른손 높이=오케스트라 필터 스웰 (한 손은 올릴수록 웅장해짐)",
            laserharp: "LASER HARP: 6개 빔 × 3개 수직 옥타브 층(18음) — 빔에 넣거나 위아래 층을 넘나들며 뜯기",
            marimba: "MARIMBA CHIME: 6개 존을 옆으로 빠르게 쓱 훑기(글리산도) · 낮게=마림바, 높게=크리스탈 차임",
            harp: "CONCERT HARP: 손을 위로 쓸면 상행 아르페지오, 아래로 쓸면 하행 스트럼 (속도=펼침 속도)",
            vocal: "VOCAL (CHIMERA): 가사가 진행되는 동안 손 위치/음역으로 실시간 멜로디·음정 조종",
          };
          const instKey = this.audio ? this.audio.instrument : "handpan";
          let hintText = instHints[instKey];
          if (!hintText) {
            const cat = getCatalog();
            const meta = (cat.INSTRUMENT_BY_ID && cat.INSTRUMENT_BY_ID[instKey]) || null;
            const instLbl = meta ? meta.label : String(instKey || "HANDPAN").toUpperCase();
            const catLbl = meta && meta.category ? meta.category.toUpperCase() : "SYNTH";
            hintText = `${instLbl} (${catLbl}): 6개 존 위에서 손을 움직여 실시간 연주하거나 상단 비트를 켜고 합주하세요`;
          }
          ctx.fillText(hintText, w * 0.5, h * 0.48);
        }

        // Subtle continuous MAP-GN X diamond indicator in live air_keys mode
        if (this.inputSource === "live" && this.hwPlay && this.hwPlay.hands > 0) {
          const mx = (0.08 + clamp(this.hwPlay.x, 0, 1) * 0.84) * w;
          const my = zToNormY(this.hwPlay.z_mm || 200) * h;
          const r = 7;
          ctx.save();
          ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(mx, 24);
          ctx.lineTo(mx, sensorBaseY);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = "rgba(56, 189, 248, 0.24)";
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(mx, my - r);
          ctx.lineTo(mx + r, my);
          ctx.lineTo(mx, my + r);
          ctx.lineTo(mx - r, my);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      } else {
        // 5b. Warm Amber-Gold Comet Trail (Trajectory & Follow-Path Modes)
        if (this.trail.length > 1) {
          for (let i = 1; i < this.trail.length; i++) {
            const p0 = this.trail[i - 1];
            const p1 = this.trail[i];
            const alpha = clamp(p1.life * 0.72, 0, 0.72);
            ctx.strokeStyle = `rgba(240, 180, 41, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1.5 + p1.life * 3.0;
            ctx.lineCap = "round";
            ctx.beginPath();
            ctx.moveTo(p0.x * w, p0.y * h);
            ctx.lineTo(p1.x * w, p1.y * h);
            ctx.stroke();
          }
        }

        // 6. Active Hand Reticle + Crosshairs
        const px = this.dispX * w;
        const py = this.dispY * h;
        if (frame.active) {
          ctx.save();
          ctx.strokeStyle = "rgba(240, 180, 41, 0.35)";
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(px, 24);
          ctx.lineTo(px, sensorBaseY);
          ctx.moveTo(46, py);
          ctx.lineTo(w - 14, py);
          ctx.stroke();
          ctx.setLineDash([]);

          // Outer ring
          ctx.strokeStyle = "#f0b429";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(px, py, 14, 0, Math.PI * 2);
          ctx.stroke();

          // Inner core
          ctx.fillStyle = "#f0b429";
          ctx.beginPath();
          ctx.arc(px, py, 4.5, 0, Math.PI * 2);
          ctx.fill();

          // Crisp readout tag
          const label = `${frame.note} · ${Math.round(frame.hz)} Hz · ${Math.round(frame.zMm)}mm`;
          ctx.font = 'bold 11px "JetBrains Mono", Consolas, monospace';
          const tw = ctx.measureText(label).width + 14;
          const bx = clamp(px + 18, 50, w - tw - 10);
          const by = clamp(py - 26, 26, sensorBaseY - 28);
          ctx.fillStyle = "rgba(17, 22, 32, 0.92)";
          ctx.strokeStyle = "#f0b429";
          ctx.lineWidth = 1;
          ctx.fillRect(bx, by, tw, 22);
          ctx.strokeRect(bx, by, tw, 22);
          ctx.fillStyle = "#f1f5f9";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(label, bx + 7, by + 11);
          ctx.restore();
        } else {
          // Subtle idle crosshair cue
          ctx.fillStyle = "rgba(148, 163, 184, 0.65)";
          ctx.font = '12px Pretendard, "Malgun Gothic", sans-serif';
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const hint =
            this.inputSource === "sim"
              ? "무대를 클릭/드래그하여 가상 연주 (X: 음정, Z: 거리/음량)"
              : "STM2-I 초음파 센서 위 손을 감지 대기 중 (SIM/MOUSE 전환 가능)";
          ctx.fillText(hint, w * 0.5, h * 0.48);
        }
      }

      // 7. Compact 3/4 or 4/4 Beat Pulse Strip at top-right when Beat/Rhythm Mode is active
      if (this.beatBacking !== "off" || this.beatSyncMode !== "free") {
        const bpb = this.beatsPerCycle === 3 ? 3 : 4;
        const boxW = bpb === 3 ? 132 : 148;
        const boxH = 24;
        const bx = w - boxW - 10;
        const by = 26;
        const pulse = clamp(1 - this.beatPhase * 1.4, 0, 1);

        ctx.save();
        ctx.fillStyle = "rgba(11, 14, 20, 0.88)";
        ctx.strokeStyle =
          this.currentBeat4 === 0 && pulse > 0.25
            ? `rgba(240, 180, 41, ${(0.45 + pulse * 0.5).toFixed(2)})`
            : "#37455e";
        ctx.lineWidth = 1;
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeRect(bx, by, boxW, boxH);

        ctx.font = 'bold 11px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let b = 0; b < bpb; b++) {
          const cx = bx + 14 + b * 20;
          const cy = by + boxH * 0.5;
          const isCur = b === this.currentBeat4;
          if (isCur) {
            const col = b === 0 ? "240, 180, 41" : "56, 189, 248";
            ctx.fillStyle = `rgba(${col}, ${(0.18 + pulse * 0.28).toFixed(2)})`;
            ctx.beginPath();
            ctx.arc(cx, cy, 8, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = b === 0 ? "#f0b429" : "#38bdf8";
          } else {
            ctx.fillStyle = "#64748b";
          }
          ctx.fillText(String(b + 1), cx, cy + 0.5);
          if (b < bpb - 1) {
            ctx.fillStyle = "#475569";
            ctx.fillText("·", cx + 10, cy + 0.5);
          }
        }

        ctx.fillStyle = "#cbd5e1";
        ctx.font = '10px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = "right";
        ctx.fillText(`${this.bpm} BPM`, bx + boxW - 7, by + boxH * 0.5 + 0.5);
        ctx.restore();
      }
    }

    _drawScope() {
      const view = this._syncCanvasSize(this.scopeCanvas);
      if (!view) return;
      const { ctx, w, h } = view;

      ctx.fillStyle = "#0b0e14";
      ctx.fillRect(0, 0, w, h);

      // Center zero line
      ctx.strokeStyle = "#263042";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      const hasAudio = this.audio.getWaveformData(this.scopeBuf);
      ctx.strokeStyle = hasAudio && this.audio.audioMode === "pc" ? "#f0b429" : "#38bdf8";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      const n = this.scopeBuf.length;
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * w;
        const v = (this.scopeBuf[i] - 128) / 128;
        const y = h / 2 + v * (h * 0.42);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    _drawDotMatrix(dotBytes) {
      const view = this._syncCanvasSize(this.dotCanvas);
      if (!view) return;
      const { ctx, w, h } = view;

      ctx.fillStyle = "#0b0e14";
      ctx.fillRect(0, 0, w, h);

      const cols = 24;
      const rows = 8;
      const padX = 12;
      const padY = 10;
      const panelGap = 6;
      const usableW = w - padX * 2 - panelGap * 2;
      const usableH = h - padY * 2;
      const cellW = usableW / cols;
      const cellH = usableH / rows;
      const radius = Math.max(2, Math.min(cellW, cellH) * 0.36);

      // Draw 3x 8x8 panel frames
      for (let p = 0; p < 3; p++) {
        const px = padX + p * (8 * cellW + panelGap) - 2;
        ctx.strokeStyle = "#263042";
        ctx.lineWidth = 1;
        ctx.strokeRect(px, padY - 2, 8 * cellW + 4, usableH + 4);
      }

      for (let c = 0; c < cols; c++) {
        const panel = Math.floor(c / 8);
        const cx = padX + c * cellW + panel * panelGap + cellW * 0.5;
        const byteVal = (dotBytes && dotBytes[c]) || 0;
        for (let r = 0; r < rows; r++) {
          const cy = padY + r * cellH + cellH * 0.5;
          const lit = Boolean(byteVal & (1 << r));
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fillStyle = lit ? "#f0b429" : "#1c2434";
          ctx.fill();
        }
      }
    }

    _drawServoTwin(servosUs) {
      const view = this._syncCanvasSize(this.servoCanvas);
      if (!view) return;
      const { ctx, w, h } = view;

      ctx.fillStyle = "#0b0e14";
      ctx.fillRect(0, 0, w, h);

      const count = 6;
      const slotW = w / count;
      const centerY = h * 0.54;
      const arcR = Math.min(slotW * 0.34, h * 0.30);

      for (let i = 0; i < count; i++) {
        const cx = slotW * (i + 0.5);
        const rawUs = servosUs && servosUs[i] !== undefined ? servosUs[i] : 1500;
        const safeUs = clamp(rawUs, 600, 2400);
        // Mirror visual angle for inverted SG90 horn mount (2050 us = idle DOWN, 950 us = wave UP)
        const deg = (1500 - safeUs) / 10.0; // -90 .. +90 deg (positive = UP)
        const rad = ((deg - 90) * Math.PI) / 180;
        const inRange = rawUs >= 600 && rawUs <= 2400;

        // Safe travel arc [-90..+90 deg]
        ctx.strokeStyle = "#263042";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, centerY, arcR, Math.PI, Math.PI * 2);
        ctx.stroke();

        // Active sweep from center
        ctx.strokeStyle = inRange ? "#38bdf8" : "#ef4444";
        ctx.lineWidth = 3;
        ctx.beginPath();
        const midAngle = -Math.PI / 2;
        if (rad >= midAngle) ctx.arc(cx, centerY, arcR, midAngle, rad);
        else ctx.arc(cx, centerY, arcR, rad, midAngle);
        ctx.stroke();

        // SG90 horn arm
        const tipX = cx + Math.cos(rad) * (arcR + 2);
        const tipY = centerY + Math.sin(rad) * (arcR + 2);
        ctx.strokeStyle = "#f0b429";
        ctx.lineWidth = 2.5;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cx, centerY);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();

        ctx.fillStyle = "#f1f5f9";
        ctx.beginPath();
        ctx.arc(cx, centerY, 3, 0, Math.PI * 2);
        ctx.fill();

        // Labels
        ctx.font = '10px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = "center";
        ctx.fillStyle = "#94a3b8";
        ctx.fillText("S" + (i + 1), cx, 13);
        ctx.fillStyle = inRange ? "#cbd5e1" : "#ef4444";
        ctx.fillText(`${rawUs}us`, cx, h - 16);
        ctx.fillStyle = "#64748b";
        ctx.fillText(`${deg >= 0 ? "+" : ""}${deg.toFixed(0)}°`, cx, h - 5);
      }
    }
  }

  global.PrismStageController = PrismStageController;
  global.PrismStageCanvas = PrismStageController;
})(typeof window !== "undefined" ? window : globalThis);
