/* PRISM Studio WebAudio Core DSP Utilities, Buffers, Offline Mix Graph & 16-bit WAV Encoder
 * Zero external CDN dependencies. Compatible with browser (window) and Node (globalThis).
 */
(function (global) {
  "use strict";

  const MAX_POLY_VOICES = 6;
  const offlineNoiseCache = new WeakMap();
  const shaperCurveCache = new Map();

  const FALLBACK_DRUM_SET = new Set(["drum_club", "drum_808", "perc_latin"]);
  const FALLBACK_STAB_SET = new Set([
    "acid303",
    "house_stab",
    "pluck_edm",
    "rave_horn",
    "fm_slap",
    "epiano",
    "sleigh_bells",
    "celesta",
    "music_box",
  ]);

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function hzToMidi(hz) {
    if (global.PrismCatalog && typeof global.PrismCatalog.hzToMidi === "function") {
      return global.PrismCatalog.hzToMidi(hz);
    }
    if (!hz || hz <= 0) return 60;
    return Math.round(69 + 12 * Math.log2(hz / 440));
  }

  function midiToHz(midi) {
    if (global.PrismCatalog && typeof global.PrismCatalog.midiToHz === "function") {
      return global.PrismCatalog.midiToHz(midi);
    }
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function createAudioContext() {
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) return null;
    return new AudioCtx();
  }

  function getDistortionCurve(drive, hardClip = false) {
    const key = (hardClip ? "H:" : "S:") + String(drive);
    let curve = shaperCurveCache.get(key);
    if (curve) return curve;
    const n = 512;
    curve = new Float32Array(n);
    const norm = Math.tanh(drive) || 1;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      if (hardClip) {
        const y = Math.tanh(x * drive) * 1.15;
        curve[i] = y > 0.85 ? 0.85 : y < -0.85 ? -0.85 : y;
      } else {
        curve[i] = Math.tanh(x * drive) / norm;
      }
    }
    shaperCurveCache.set(key, curve);
    return curve;
  }

  function getLiveSynthDuration(inst, bpm = 96) {
    const cat = global.PrismCatalog;
    const drumSet = cat && cat.DRUM_KIT_INSTRUMENTS ? cat.DRUM_KIT_INSTRUMENTS : FALLBACK_DRUM_SET;
    const stabSet = cat && cat.STAB_PLUCK_INSTRUMENTS ? cat.STAB_PLUCK_INSTRUMENTS : FALLBACK_STAB_SET;
    const safeBpm = clamp(typeof bpm === "number" && Number.isFinite(bpm) ? bpm : 96, 50, 200);
    const beatSec = 60 / safeBpm;
    if (drumSet.has(inst)) return clamp(beatSec * 0.55, 0.22, 0.45);
    if (stabSet.has(inst)) return clamp(beatSec * 0.68, 0.24, 0.55);
    return clamp(beatSec * 0.92, 0.30, 0.85);
  }

  function createConcertHallIR(ctx, durationSec = 2.1, decayRate = 2.8) {
    const rate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * durationSec));
    const buffer = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decayRate);
        const white = Math.random() * 2 - 1;
        const alpha = 0.25 + 0.55 * (1 - t);
        lp = lp + alpha * (white - lp);
        const early = i < rate * 0.035 && i % 431 < 4 ? 0.35 : 0;
        data[i] = (lp * 0.7 + early * white) * env;
      }
    }
    return buffer;
  }

  function createNoiseBuffer(ctx, durationSec = 2.0) {
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function getOrCreateNoiseBuffer(ctx, providedBuf) {
    if (providedBuf) return providedBuf;
    if (!ctx || typeof ctx.createBuffer !== "function") return null;
    let cached = offlineNoiseCache.get(ctx);
    if (!cached) {
      cached = createNoiseBuffer(ctx, 1.5);
      offlineNoiseCache.set(ctx, cached);
    }
    return cached;
  }

  function createOfflineMixGraph(offlineCtx, options = {}) {
    const volume = typeof options.volume === "number" ? clamp(options.volume, 0, 1.5) : 0.88;
    const reverbMix = typeof options.reverbMix === "number" ? clamp(options.reverbMix, 0, 1) : 0.42;

    const noiseBuffer = getOrCreateNoiseBuffer(offlineCtx, null);
    const voiceMixBus = offlineCtx.createGain();
    voiceMixBus.gain.value = 0.9;

    const dryGain = offlineCtx.createGain();
    dryGain.gain.value = 1.0 - reverbMix * 0.45;

    const wetGain = offlineCtx.createGain();
    wetGain.gain.value = reverbMix * 0.82;

    const convolver = offlineCtx.createConvolver();
    convolver.buffer = createConcertHallIR(offlineCtx, 2.0, 2.8);

    const masterGain = offlineCtx.createGain();
    masterGain.gain.value = volume;

    const compressor = offlineCtx.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 12;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.14;

    voiceMixBus.connect(dryGain);
    voiceMixBus.connect(convolver);
    convolver.connect(wetGain);

    dryGain.connect(masterGain);
    wetGain.connect(masterGain);
    masterGain.connect(compressor);
    compressor.connect(offlineCtx.destination);

    return {
      voiceMixBus,
      dryGain,
      wetGain,
      convolver,
      masterGain,
      compressor,
      noiseBuffer,
    };
  }

  function encodeWav16BitBytes(audioBuffer) {
    const sampleRate = Math.max(8000, Math.round(audioBuffer.sampleRate || 44100));
    const numFrames = Math.max(0, audioBuffer.length | 0);
    const srcChannels = Math.max(1, audioBuffer.numberOfChannels || 1);
    const left = audioBuffer.getChannelData(0);
    const right = srcChannels > 1 ? audioBuffer.getChannelData(1) : left;

    const numChannels = 2;
    const bytesPerSample = 2;
    const blockAlign = numChannels * bytesPerSample;
    const byteRate = sampleRate * blockAlign;
    const dataSize = numFrames * blockAlign;
    const arrayBuf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(arrayBuf);

    function writeAscii(offset, str) {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeAscii(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(8, "WAVE");
    writeAscii(12, "fmt ");
    view.setUint32(16, 16, true); // Subchunk1Size (PCM)
    view.setUint16(20, 1, true);  // AudioFormat = 1 (Linear PCM)
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true); // BitsPerSample = 16
    writeAscii(36, "data");
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < numFrames; i++) {
      const sL = clamp(left[i] || 0, -1, 1);
      const sR = clamp(right[i] || 0, -1, 1);
      view.setInt16(offset, sL < 0 ? Math.round(sL * 32768) : Math.round(sL * 32767), true);
      view.setInt16(offset + 2, sR < 0 ? Math.round(sR * 32768) : Math.round(sR * 32767), true);
      offset += 4;
    }
    return new Uint8Array(arrayBuf);
  }

  function encodeWav16Bit(audioBuffer) {
    const bytes = encodeWav16BitBytes(audioBuffer);
    return new Blob([bytes.buffer], { type: "audio/wav" });
  }

  // ---- Chimera Vocal Bridge Safe Call Helpers ----

  function getVocalBridge() {
    return global.ChimeraVocalBridge || null;
  }

  function safeVocalStopAll() {
    const bridge = getVocalBridge();
    if (!bridge || !bridge.ready || typeof bridge.stopAll !== "function") return false;
    try {
      bridge.stopAll();
      return true;
    } catch (_err) {
      return false;
    }
  }

  function safeVocalSetVolume(vol) {
    const bridge = getVocalBridge();
    if (!bridge || !bridge.ready || typeof bridge.setVolume !== "function") return false;
    try {
      bridge.setVolume(vol);
      return true;
    } catch (_err) {
      return false;
    }
  }

  function safeVocalSetVibratoDepth(depth) {
    const bridge = getVocalBridge();
    if (!bridge || !bridge.ready || typeof bridge.setVibratoDepth !== "function") return false;
    try {
      bridge.setVibratoDepth(depth);
      return true;
    } catch (_err) {
      return false;
    }
  }

  function safeVocalSetBody(body) {
    const bridge = getVocalBridge();
    if (!bridge || !bridge.ready || typeof bridge.setBody !== "function") return false;
    try {
      bridge.setBody(body);
      return true;
    } catch (_err) {
      return false;
    }
  }

  function safeVocalNoteOff(syl, midi, tag) {
    const bridge = getVocalBridge();
    if (!bridge || !bridge.ready || !tag || typeof bridge.noteOff !== "function") return false;
    try {
      bridge.noteOff(syl, midi >= 0 ? midi : 60, tag);
      return true;
    } catch (_err) {
      return false;
    }
  }

  const PrismAudioCore = {
    MAX_POLY_VOICES,
    clamp,
    midiToHz,
    hzToMidi,
    createAudioContext,
    createConcertHallIR,
    createNoiseBuffer,
    getOrCreateNoiseBuffer,
    getDistortionCurve,
    createOfflineMixGraph,
    encodeWav16Bit,
    encodeWav16BitBytes,
    getLiveSynthDuration,
    getVocalBridge,
    safeVocalStopAll,
    safeVocalSetVolume,
    safeVocalSetVibratoDepth,
    safeVocalSetBody,
    safeVocalNoteOff,
  };

  global.PrismAudioCore = PrismAudioCore;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismAudioCore;
  }
})(typeof window !== "undefined" ? window : globalThis);
