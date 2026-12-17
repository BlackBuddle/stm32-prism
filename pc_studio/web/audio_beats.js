/* PRISM Studio Unified WebAudio Drum & Beat Pattern Engine
 * Supports all 9 canonical beat patterns (off, click, lofi, house, trap, bossa, breakbeat,
 * carol_jingle, carol_waltz) plus legacy "groove" alias across Tab 1 live backing,
 * Tab 5 Loop Engine real-time playback, and OfflineAudioContext WAV rendering.
 * Zero external CDN dependencies. Compatible with browser (window) and Node (globalThis).
 */
(function (global) {
  "use strict";

  const FALLBACK_BEAT_PATTERNS = [
    "off",
    "click",
    "lofi",
    "house",
    "trap",
    "bossa",
    "breakbeat",
    "carol_jingle",
    "carol_waltz",
  ];

  function _clamp(v, lo, hi) {
    if (global.PrismAudioCore && typeof global.PrismAudioCore.clamp === "function") {
      return global.PrismAudioCore.clamp(v, lo, hi);
    }
    return Math.max(lo, Math.min(hi, v));
  }

  function _resolveNoiseBuf(ctx, noiseBuf) {
    if (global.PrismAudioCore && typeof global.PrismAudioCore.getOrCreateNoiseBuffer === "function") {
      return global.PrismAudioCore.getOrCreateNoiseBuffer(ctx, noiseBuf);
    }
    return noiseBuf || null;
  }

  function triggerBeatStep(ctx, dest, noiseBuf, step16, pattern, whenSec, gainScale = 1.0) {
    if (!ctx || !dest || !pattern || pattern === "off") return false;

    const resolvedNoise = _resolveNoiseBuf(ctx, noiseBuf);
    const t0 = Math.max(
      0,
      typeof whenSec === "number" && Number.isFinite(whenSec) ? whenSec : (ctx.currentTime || 0)
    );
    const gScale = _clamp(
      typeof gainScale === "number" && Number.isFinite(gainScale) ? gainScale : 1.0,
      0,
      2.0
    );
    if (gScale <= 0.0001) return false;

    const s = ((Math.floor(step16) % 16) + 16) % 16;

    // Drum synthesis primitives (100% self-terminating WebAudio nodes)
    const fireKick = (start, fStart, fEnd, sweepSec, decaySec, peakGain, subTail = false) => {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(fStart, start);
      osc.frequency.exponentialRampToValueAtTime(Math.max(28, fEnd), start + sweepSec);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(peakGain * gScale, start + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, start + decaySec);
      osc.connect(g);
      g.connect(dest);
      osc.start(start);
      osc.stop(start + decaySec + 0.02);

      if (subTail) {
        const harm = ctx.createOscillator();
        harm.type = "triangle";
        harm.frequency.setValueAtTime(fStart * 1.5, start);
        harm.frequency.exponentialRampToValueAtTime(Math.max(38, fEnd * 2), start + sweepSec * 1.1);
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.setValueAtTime(220, start);
        const hg = ctx.createGain();
        hg.gain.setValueAtTime(0.0001, start);
        hg.gain.linearRampToValueAtTime(peakGain * 0.24 * gScale, start + 0.005);
        hg.gain.exponentialRampToValueAtTime(0.0001, start + decaySec * 0.85);
        harm.connect(lp);
        lp.connect(hg);
        hg.connect(dest);
        harm.start(start);
        harm.stop(start + decaySec + 0.02);
      }
    };

    const fireSnare = (start, bodyHz, noiseHz, noiseQ, decaySec, bodyGainVal, noiseGainVal, darkLpHz = 0) => {
      if (bodyGainVal > 0.001) {
        const bodyOsc = ctx.createOscillator();
        bodyOsc.type = "triangle";
        bodyOsc.frequency.setValueAtTime(bodyHz, start);
        bodyOsc.frequency.exponentialRampToValueAtTime(Math.max(80, bodyHz * 0.65), start + Math.min(0.065, decaySec));
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.0001, start);
        bg.gain.linearRampToValueAtTime(bodyGainVal * gScale, start + 0.003);
        bg.gain.exponentialRampToValueAtTime(0.0001, start + Math.min(0.095, decaySec));
        bodyOsc.connect(bg);
        bg.connect(dest);
        bodyOsc.start(start);
        bodyOsc.stop(start + Math.min(0.11, decaySec + 0.02));
      }

      if (resolvedNoise && noiseGainVal > 0.001) {
        const snSrc = ctx.createBufferSource();
        snSrc.buffer = resolvedNoise;
        const snBp = ctx.createBiquadFilter();
        snBp.type = "bandpass";
        snBp.frequency.setValueAtTime(noiseHz, start);
        snBp.Q.setValueAtTime(noiseQ, start);
        const snGain = ctx.createGain();
        snGain.gain.setValueAtTime(0.0001, start);
        snGain.gain.linearRampToValueAtTime(noiseGainVal * gScale, start + 0.002);
        snGain.gain.exponentialRampToValueAtTime(0.0001, start + decaySec);

        snSrc.connect(snBp);
        if (darkLpHz > 0) {
          const lp = ctx.createBiquadFilter();
          lp.type = "lowpass";
          lp.frequency.setValueAtTime(darkLpHz, start);
          snBp.connect(lp);
          lp.connect(snGain);
        } else {
          snBp.connect(snGain);
        }
        snGain.connect(dest);
        snSrc.start(start);
        snSrc.stop(start + decaySec + 0.02);
      }
    };

    const fireClap = (start, peakGain, decaySec = 0.13) => {
      if (!resolvedNoise) return;
      const offsets = [0, 0.010, 0.020];
      offsets.forEach((off, idx) => {
        const st = start + off;
        const src = ctx.createBufferSource();
        src.buffer = resolvedNoise;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(1750, st);
        bp.Q.setValueAtTime(1.8, st);
        const g = ctx.createGain();
        const dur = idx < 2 ? 0.018 : decaySec;
        const amp = (idx < 2 ? peakGain * 0.65 : peakGain) * gScale;
        g.gain.setValueAtTime(0.0001, st);
        g.gain.linearRampToValueAtTime(amp, st + 0.0015);
        g.gain.exponentialRampToValueAtTime(0.0001, st + dur);
        src.connect(bp);
        bp.connect(g);
        g.connect(dest);
        src.start(st);
        src.stop(st + dur + 0.015);
      });
    };

    const fireHat = (start, hpHz, decaySec, peakGain) => {
      if (!resolvedNoise) return;
      const hhSrc = ctx.createBufferSource();
      hhSrc.buffer = resolvedNoise;
      const hhHp = ctx.createBiquadFilter();
      hhHp.type = "highpass";
      hhHp.frequency.setValueAtTime(hpHz, start);
      hhHp.Q.setValueAtTime(0.85, start);
      const hhGain = ctx.createGain();
      hhGain.gain.setValueAtTime(0.0001, start);
      hhGain.gain.linearRampToValueAtTime(peakGain * gScale, start + 0.0018);
      hhGain.gain.exponentialRampToValueAtTime(0.0001, start + decaySec);
      hhSrc.connect(hhHp);
      hhHp.connect(hhGain);
      hhGain.connect(dest);
      hhSrc.start(start);
      hhSrc.stop(start + decaySec + 0.012);
    };

    const fireClaveRim = (start, peakGain) => {
      const osc1 = ctx.createOscillator();
      osc1.type = "triangle";
      osc1.frequency.setValueAtTime(860, start);
      const osc2 = ctx.createOscillator();
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(1740, start);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(1280, start);
      bp.Q.setValueAtTime(3.2, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(peakGain * gScale, start + 0.0015);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.042);
      osc1.connect(bp);
      osc2.connect(bp);
      bp.connect(g);
      g.connect(dest);
      osc1.start(start);
      osc2.start(start);
      osc1.stop(start + 0.05);
      osc2.stop(start + 0.05);
    };

    const fireSleighJingle = (start, peakGain, decaySec = 0.095) => {
      const maxBeatHz = Math.min(18000, (ctx.sampleRate || 44100) * 0.45);
      if (resolvedNoise) {
        const src = ctx.createBufferSource();
        src.buffer = resolvedNoise;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(Math.min(7500, maxBeatHz), start);
        hp.Q.setValueAtTime(1.1, start);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, start);
        g.gain.linearRampToValueAtTime(peakGain * 0.72 * gScale, start + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, start + decaySec);
        src.connect(hp);
        hp.connect(g);
        g.connect(dest);
        src.start(start);
        src.stop(start + decaySec + 0.015);
      }
      [3380, 4890, 6540].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(Math.min(f, maxBeatHz), start);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, start);
        g.gain.linearRampToValueAtTime(peakGain * (0.20 - idx * 0.04) * gScale, start + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, start + decaySec * 0.9);
        osc.connect(g);
        g.connect(dest);
        osc.start(start);
        osc.stop(start + decaySec + 0.015);
      });
    };

    const fireTrianglePing = (start, peakGain, decaySec = 0.28) => {
      const maxBeatHz = Math.min(18000, (ctx.sampleRate || 44100) * 0.45);
      [2460, 3910, 5670].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(Math.min(f, maxBeatHz), start);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, start);
        g.gain.linearRampToValueAtTime(peakGain * (0.45 - idx * 0.12) * gScale, start + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, start + decaySec * (1 - idx * 0.18));
        osc.connect(g);
        g.connect(dest);
        osc.start(start);
        osc.stop(start + decaySec + 0.02);
      });
    };

    if (pattern === "click") {
      if (s % 4 !== 0) return false;
      const isAccent = s === 0;
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(isAccent ? 1200 : 880, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime((isAccent ? 0.28 : 0.18) * gScale, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.035);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.04);
      return true;
    }

    if (pattern === "groove") {
      // Legacy Tab 1 backing alias preserved for backwards compatibility
      let fired = false;
      if (s === 0 || s === 6 || s === 8 || s === 10) {
        fireKick(t0, 135, 44, 0.085, 0.18, s === 0 ? 0.36 : 0.28, false);
        fired = true;
      }
      if (s === 4 || s === 12) {
        fireSnare(t0, 190, 1850, 1.4, 0.095, 0.16, 0.20);
        fired = true;
      }
      if (s % 2 === 0 || s === 15) {
        const hv = s === 15 ? 0.045 : s % 4 === 0 ? 0.095 : 0.072;
        fireHat(t0, 7500, 0.035, hv);
        fired = true;
      }
      return fired;
    }

    if (pattern === "lofi") {
      let fired = false;
      if (s === 0 || s === 7 || s === 10) {
        fireKick(t0, 118, 46, 0.075, 0.21, s === 0 ? 0.35 : 0.26, false);
        fired = true;
      }
      if (s === 4 || s === 12) {
        fireSnare(t0 + 0.006, 178, 1450, 1.2, 0.105, 0.15, 0.17, 3400);
        fired = true;
      }
      if (s % 2 === 0 || s === 15) {
        const swingSec = s % 4 === 2 ? 0.014 : 0;
        const hv = s === 15 ? 0.038 : s % 4 === 0 ? 0.078 : 0.056;
        fireHat(t0 + swingSec, 6200, 0.042, hv);
        fired = true;
      }
      return fired;
    }

    if (pattern === "house") {
      let fired = false;
      if (s % 4 === 0) {
        fireKick(t0, 152, 45, 0.075, 0.22, 0.38, true);
        fired = true;
      }
      if (s === 4 || s === 12) {
        fireClap(t0, 0.19, 0.125);
        fireSnare(t0, 195, 2100, 1.5, 0.085, 0.09, 0.11);
        fired = true;
      }
      if (s % 4 === 2) {
        fireHat(t0, 6800, 0.135, 0.115);
        fired = true;
      } else if (s === 3 || s === 7 || s === 11 || s === 15) {
        fireHat(t0, 8000, 0.028, 0.052);
        fired = true;
      }
      return fired;
    }

    if (pattern === "trap") {
      let fired = false;
      if (s === 0 || s === 6 || s === 10 || s === 14) {
        const isMain = s === 0 || s === 10;
        fireKick(t0, isMain ? 142 : 124, 37, 0.095, isMain ? 0.36 : 0.24, isMain ? 0.40 : 0.27, true);
        fired = true;
      }
      if (s === 4 || s === 12) {
        fireSnare(t0, 215, 2600, 1.6, 0.095, 0.17, 0.22);
        fireClap(t0, 0.13, 0.09);
        fired = true;
      }
      if (s === 3 || s === 7 || s === 11 || s === 15) {
        fireHat(t0, 8400, 0.022, 0.082);
        fireHat(t0 + 0.038, 8800, 0.020, 0.068);
        if (s === 7 || s === 15) {
          fireHat(t0 + 0.074, 9100, 0.018, 0.056);
        }
        fired = true;
      } else if (s % 2 === 0 || s === 9 || s === 13) {
        fireHat(t0, 8200, 0.030, s % 4 === 0 ? 0.095 : 0.068);
        fired = true;
      }
      return fired;
    }

    if (pattern === "bossa") {
      let fired = false;
      if (s === 0 || s === 4 || s === 8 || s === 12) {
        const accent = s === 4 || s === 12 ? 0.30 : 0.25;
        fireKick(t0, 96, 50, 0.065, 0.20, accent, false);
        fired = true;
      } else if (s === 3 || s === 7 || s === 11 || s === 15) {
        fireKick(t0, 88, 52, 0.05, 0.13, 0.15, false);
        fired = true;
      }
      if (s === 0 || s === 3 || s === 6 || s === 10 || s === 13) {
        fireClaveRim(t0, 0.22);
        fired = true;
      }
      const shakerAmp = s % 4 === 2 ? 0.072 : s % 2 === 0 ? 0.052 : 0.034;
      fireHat(t0, 5600, 0.036, shakerAmp);
      return true || fired;
    }

    if (pattern === "breakbeat") {
      let fired = false;
      if (s === 0 || s === 2 || s === 10 || s === 11) {
        const kv = s === 0 ? 0.38 : s === 10 ? 0.34 : 0.25;
        fireKick(t0, 148, 46, 0.07, 0.17, kv, false);
        fired = true;
      }
      if (s === 4 || s === 12) {
        fireSnare(t0, 205, 2050, 1.35, 0.11, 0.20, 0.25);
        fired = true;
      } else if (s === 7 || s === 9 || s === 15) {
        fireSnare(t0, 195, 1950, 1.6, 0.065, 0.075, 0.105);
        fired = true;
      }
      if (s === 6 || s === 14) {
        fireHat(t0, 7000, 0.095, 0.095);
        fired = true;
      } else if (s % 2 === 0 || s === 3 || s === 13) {
        fireHat(t0, 7700, 0.030, s % 4 === 0 ? 0.088 : 0.060);
        fired = true;
      }
      return fired;
    }

    if (pattern === "carol_jingle") {
      let fired = false;
      if (s % 2 === 0) {
        const isAccent = s % 4 === 0;
        fireSleighJingle(t0, isAccent ? 0.22 : 0.13, isAccent ? 0.11 : 0.075);
        fired = true;
      }
      if (s === 0 || s === 8) {
        fireKick(t0, 108, 42, 0.085, 0.26, s === 0 ? 0.36 : 0.28, true);
        fired = true;
      }
      if (s === 4 || s === 12) {
        fireSnare(t0, 210, 2300, 1.4, 0.10, 0.16, 0.21);
        fired = true;
      }
      if (s === 0) {
        fireTrianglePing(t0, 0.20, 0.32);
        fired = true;
      }
      return fired;
    }

    if (pattern === "carol_waltz") {
      const s12 = ((Math.floor(step16) % 12) + 12) % 12;
      let fired = false;
      if (s12 === 0) {
        fireKick(t0, 104, 42, 0.09, 0.28, 0.36, true);
        fireSleighJingle(t0, 0.14, 0.09);
        fired = true;
      } else if (s12 === 4 || s12 === 8) {
        fireSleighJingle(t0, 0.21, 0.115);
        fireTrianglePing(t0, 0.17, 0.26);
        fired = true;
      } else if (s12 === 2 || s12 === 6 || s12 === 10) {
        fireSleighJingle(t0, 0.10, 0.065);
        fired = true;
      }
      return fired;
    }

    return false;
  }

  function getBeatPatterns() {
    if (global.PrismCatalog && Array.isArray(global.PrismCatalog.BEAT_PATTERN_IDS)) {
      return global.PrismCatalog.BEAT_PATTERN_IDS.slice();
    }
    return FALLBACK_BEAT_PATTERNS.slice();
  }

  const PrismAudioBeats = {
    triggerBeatStep,
    getBeatPatterns,
    ALLOWED_BEAT_PATTERNS: getBeatPatterns().concat(["groove"]),
  };

  global.PrismAudioBeats = PrismAudioBeats;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismAudioBeats;
  }
})(typeof window !== "undefined" ? window : globalThis);
