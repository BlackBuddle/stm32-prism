/* PRISM Studio WebAudio Voice Pools & 30-Instrument Synthesis Engine
 * Provides continuous expressive voice pools (Theremin [lazy], Violin, Trumpet, Pad)
 * and unified one-shot/scheduled synthesis across all 30 catalog instruments
 * (DRUM 3, CLUB 6, BASS 4, MELODIC 11, CAROL 6).
 * Zero external CDN dependencies. Compatible with browser (window) and Node (globalThis).
 */
(function (global) {
  "use strict";

  const DEFAULT_MAX_VOICES = 6;
  const FALLBACK_INSTRUMENT_IDS = [
    "handpan", "pad", "laserharp", "marimba", "harp", "piano", "violin", "trumpet", "vocal",
    "drum_club", "drum_808", "perc_latin",
    "supersaw", "acid303", "house_stab", "pluck_edm", "rave_horn",
    "sub808", "reese_bass", "wobble_bass", "fm_slap",
    "epiano", "chiptune", "dist_guitar",
    "sleigh_bells", "celesta", "music_box", "church_organ", "tubular_bells", "warm_strings",
  ];

  function _core() {
    return global.PrismAudioCore || null;
  }

  function _clamp(v, lo, hi) {
    const c = _core();
    return c && typeof c.clamp === "function" ? c.clamp(v, lo, hi) : Math.max(lo, Math.min(hi, v));
  }

  function _midiToHz(midi) {
    const c = _core();
    return c && typeof c.midiToHz === "function" ? c.midiToHz(midi) : 440 * Math.pow(2, (midi - 69) / 12);
  }

  function _getDistortionCurve(drive, hardClip = false) {
    const c = _core();
    if (c && typeof c.getDistortionCurve === "function") {
      return c.getDistortionCurve(drive, hardClip);
    }
    const n = 512;
    const curve = new Float32Array(n);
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
    return curve;
  }

  function _resolveNoiseBuf(ctx, noiseBuf) {
    const c = _core();
    if (c && typeof c.getOrCreateNoiseBuffer === "function") {
      return c.getOrCreateNoiseBuffer(ctx, noiseBuf);
    }
    return noiseBuf || null;
  }

  function _validInstrument(instrument) {
    const ids =
      global.PrismCatalog && Array.isArray(global.PrismCatalog.INSTRUMENT_IDS)
        ? global.PrismCatalog.INSTRUMENT_IDS
        : FALLBACK_INSTRUMENT_IDS;
    return ids.includes(instrument) ? instrument : "handpan";
  }

  // ---- Continuous Expressive Voice Pool Builders ----

  function mutePool(pool, now, tc) {
    if (!Array.isArray(pool)) return;
    for (let i = 0; i < pool.length; i++) {
      if (pool[i] && pool[i].outGain) {
        pool[i].outGain.gain.setTargetAtTime(0, now, tc);
      }
    }
  }

  function buildThereminPool(ctx, dest, lfo = null, maxVoices = DEFAULT_MAX_VOICES) {
    const vibGain = ctx.createGain();
    vibGain.gain.value = 4.5;
    if (lfo) lfo.connect(vibGain);

    const voices = [];
    for (let i = 0; i < maxVoices; i++) {
      const osc1 = ctx.createOscillator();
      osc1.type = "sine";
      osc1.frequency.value = 440;

      const osc2 = ctx.createOscillator();
      osc2.type = "sine";
      osc2.frequency.value = 880;

      const h2Gain = ctx.createGain();
      h2Gain.gain.value = 0.20;

      const outGain = ctx.createGain();
      outGain.gain.value = 0.0;

      vibGain.connect(osc1.frequency);
      vibGain.connect(osc2.frequency);

      osc1.connect(outGain);
      osc2.connect(h2Gain);
      h2Gain.connect(outGain);
      outGain.connect(dest);

      osc1.start();
      osc2.start();
      voices.push({ osc1, osc2, outGain });
    }
    return { voices, lfoGain: vibGain };
  }

  function buildViolinPool(ctx, dest, lfo = null, noiseBuffer = null, maxVoices = DEFAULT_MAX_VOICES) {
    const sourceSum = ctx.createGain();

    const f1 = ctx.createBiquadFilter();
    f1.type = "bandpass";
    f1.frequency.value = 280;
    f1.Q.value = 4.2;

    const f2 = ctx.createBiquadFilter();
    f2.type = "bandpass";
    f2.frequency.value = 550;
    f2.Q.value = 4.8;

    const f3 = ctx.createBiquadFilter();
    f3.type = "bandpass";
    f3.frequency.value = 2400;
    f3.Q.value = 3.8;

    const warmLp = ctx.createBiquadFilter();
    warmLp.type = "lowpass";
    warmLp.frequency.value = 2800;

    const bodySum = ctx.createGain();
    const g1 = ctx.createGain(); g1.gain.value = 0.85;
    const g2 = ctx.createGain(); g2.gain.value = 0.95;
    const g3 = ctx.createGain(); g3.gain.value = 0.55;
    const gDirect = ctx.createGain(); gDirect.gain.value = 0.28;

    sourceSum.connect(f1); f1.connect(g1); g1.connect(bodySum);
    sourceSum.connect(f2); f2.connect(g2); g2.connect(bodySum);
    sourceSum.connect(f3); f3.connect(g3); g3.connect(bodySum);
    sourceSum.connect(warmLp); warmLp.connect(gDirect); gDirect.connect(bodySum);

    let bowGain = null;
    const resolvedNoise = _resolveNoiseBuf(ctx, noiseBuffer);
    if (resolvedNoise) {
      const bowSrc = ctx.createBufferSource();
      bowSrc.buffer = resolvedNoise;
      bowSrc.loop = true;
      const bowFilter = ctx.createBiquadFilter();
      bowFilter.type = "bandpass";
      bowFilter.frequency.value = 1850;
      bowFilter.Q.value = 2.4;
      bowGain = ctx.createGain();
      bowGain.gain.value = 0.0;
      bowSrc.connect(bowFilter);
      bowFilter.connect(bowGain);
      bowGain.connect(bodySum);
      bowSrc.start();
    }

    bodySum.connect(dest);

    const vibGain = ctx.createGain();
    vibGain.gain.value = 3.8;
    if (lfo) lfo.connect(vibGain);

    const voices = [];
    for (let i = 0; i < maxVoices; i++) {
      const saw = ctx.createOscillator();
      saw.type = "sawtooth";
      saw.frequency.value = 440;

      const tri = ctx.createOscillator();
      tri.type = "triangle";
      tri.frequency.value = 440;

      const sawMix = ctx.createGain(); sawMix.gain.value = 0.52;
      const triMix = ctx.createGain(); triMix.gain.value = 0.42;

      const outGain = ctx.createGain();
      outGain.gain.value = 0.0;

      vibGain.connect(saw.frequency);
      vibGain.connect(tri.frequency);

      saw.connect(sawMix);
      tri.connect(triMix);
      sawMix.connect(outGain);
      triMix.connect(outGain);
      outGain.connect(sourceSum);

      saw.start();
      tri.start();
      voices.push({ saw, tri, outGain });
    }
    return { voices, lfoGain: vibGain, bowGain };
  }

  function buildTrumpetPool(ctx, dest, lfo = null, maxVoices = DEFAULT_MAX_VOICES) {
    const dynLp = ctx.createBiquadFilter();
    dynLp.type = "lowpass";
    dynLp.frequency.value = 1200;
    dynLp.Q.value = 1.6;

    const brassPeak = ctx.createBiquadFilter();
    brassPeak.type = "peaking";
    brassPeak.frequency.value = 1200;
    brassPeak.Q.value = 2.2;
    brassPeak.gain.value = 6.5;

    dynLp.connect(brassPeak);
    brassPeak.connect(dest);

    const vibGain = ctx.createGain();
    vibGain.gain.value = 2.6;
    if (lfo) lfo.connect(vibGain);

    const voices = [];
    for (let i = 0; i < maxVoices; i++) {
      const saw1 = ctx.createOscillator();
      saw1.type = "sawtooth";
      saw1.frequency.value = 440;

      const saw2 = ctx.createOscillator();
      saw2.type = "square";
      saw2.frequency.value = 440;
      saw2.detune.value = 3.5;

      const g1 = ctx.createGain(); g1.gain.value = 0.65;
      const g2 = ctx.createGain(); g2.gain.value = 0.25;

      const outGain = ctx.createGain();
      outGain.gain.value = 0.0;

      vibGain.connect(saw1.frequency);
      vibGain.connect(saw2.frequency);

      saw1.connect(g1);
      saw2.connect(g2);
      g1.connect(outGain);
      g2.connect(outGain);
      outGain.connect(dynLp);

      saw1.start();
      saw2.start();
      voices.push({ saw1, saw2, outGain });
    }
    return { voices, lfoGain: vibGain, dynLp };
  }

  function buildPadPool(ctx, dest, maxVoices = DEFAULT_MAX_VOICES) {
    const padSum = ctx.createGain();
    const padLp = ctx.createBiquadFilter();
    padLp.type = "lowpass";
    padLp.frequency.value = 650;
    padLp.Q.value = 1.4;

    const warmShelf = ctx.createBiquadFilter();
    warmShelf.type = "lowshelf";
    warmShelf.frequency.value = 240;
    warmShelf.gain.value = 4.0;

    padSum.connect(padLp);
    padLp.connect(warmShelf);
    warmShelf.connect(dest);

    const voices = [];
    for (let i = 0; i < maxVoices; i++) {
      const sawA = ctx.createOscillator();
      sawA.type = "sawtooth";
      sawA.frequency.value = 220;
      sawA.detune.value = -7;

      const sawB = ctx.createOscillator();
      sawB.type = "sawtooth";
      sawB.frequency.value = 220;
      sawB.detune.value = 7;

      const sub = ctx.createOscillator();
      sub.type = "sine";
      sub.frequency.value = 110;

      const gA = ctx.createGain(); gA.gain.value = 0.28;
      const gB = ctx.createGain(); gB.gain.value = 0.28;
      const gSub = ctx.createGain(); gSub.gain.value = 0.34;
      const outGain = ctx.createGain(); outGain.gain.value = 0.0;

      sawA.connect(gA); gA.connect(outGain);
      sawB.connect(gB); gB.connect(outGain);
      sub.connect(gSub); gSub.connect(outGain);
      outGain.connect(padSum);

      sawA.start();
      sawB.start();
      sub.start();
      voices.push({ sawA, sawB, sub, outGain });
    }
    return { voices, padLp };
  }

  // ---- Shared Pluck/Mallet/Acoustic Helpers (shared by live triggers & scheduled notes) ----

  function _synthHandpan(ctx, dest, noiseBuf, { baseHz, vel, t0, ringDur, bright, isLive }) {
    const peakGain = isLive ? 0.55 : 0.50;
    const midGain = isLive ? 0.24 : 0.22;
    const midTime = isLive ? 0.45 : Math.min(0.42, ringDur * 0.35);

    const noteBus = ctx.createGain();
    noteBus.gain.setValueAtTime(0.0001, t0);
    noteBus.gain.linearRampToValueAtTime(peakGain * vel, t0 + 0.008);
    noteBus.gain.exponentialRampToValueAtTime(midGain * vel, t0 + midTime);
    noteBus.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);

    const shellLp = ctx.createBiquadFilter();
    shellLp.type = "lowpass";
    shellLp.frequency.setValueAtTime(
      Math.min(5400, baseHz * (isLive ? 3.2 + bright * 4.5 : 5.2)),
      t0
    );
    shellLp.frequency.exponentialRampToValueAtTime(
      Math.max(isLive ? 360 : 300, baseHz * 1.9),
      t0 + (isLive ? 1.5 : ringDur * 0.65)
    );
    noteBus.connect(shellLp);
    shellLp.connect(dest);

    const partials = [
      { mul: 1.0, type: "sine", gain: 0.72, stop: isLive ? 2.8 : ringDur, det: 0 },
      { mul: 2.0, type: "sine", gain: isLive ? 0.28 + bright * 0.16 : 0.34, stop: isLive ? 1.9 : ringDur * 0.72, det: 1.8 },
      { mul: 2.998, type: "sine", gain: isLive ? 0.10 + bright * 0.14 : 0.16, stop: isLive ? 1.2 : ringDur * 0.48, det: -2.4 },
    ];
    partials.forEach((p) => {
      const osc = ctx.createOscillator();
      osc.type = p.type;
      osc.frequency.setValueAtTime(baseHz * p.mul * 1.006, t0);
      osc.frequency.exponentialRampToValueAtTime(baseHz * p.mul, t0 + (isLive ? 0.045 : 0.042));
      osc.detune.setValueAtTime(p.det, t0);
      const pg = ctx.createGain();
      pg.gain.setValueAtTime(p.gain, t0);
      pg.gain.exponentialRampToValueAtTime(0.0001, t0 + p.stop);
      osc.connect(pg);
      pg.connect(noteBus);
      osc.start(t0);
      osc.stop(t0 + p.stop + (isLive ? 0.05 : 0.04));
    });

    if (noiseBuf) {
      const tap = ctx.createBufferSource();
      tap.buffer = noiseBuf;
      const tf = ctx.createBiquadFilter();
      tf.type = "bandpass";
      tf.frequency.setValueAtTime(_clamp(baseHz * 2.2, isLive ? 320 : 280, 1600), t0);
      tf.Q.setValueAtTime(1.6, t0);
      const tg = ctx.createGain();
      tg.gain.setValueAtTime((isLive ? 0.18 : 0.15) * vel, t0);
      tg.gain.exponentialRampToValueAtTime(0.0001, t0 + (isLive ? 0.026 : 0.025));
      tap.connect(tf);
      tf.connect(tg);
      tg.connect(dest);
      tap.start(t0);
      tap.stop(t0 + 0.032);
    }
  }

  function _synthMarimba(ctx, dest, { baseHz, vel, t0, ringDur, chimeMix, isLive }) {
    const noteBus = ctx.createGain();
    noteBus.gain.setValueAtTime(0.0001, t0);
    noteBus.gain.linearRampToValueAtTime((isLive ? 0.54 : 0.52) * vel, t0 + 0.004);
    noteBus.gain.exponentialRampToValueAtTime(0.16 * vel, t0 + (isLive ? 0.24 : 0.22));
    noteBus.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);
    noteBus.connect(dest);

    const partials = [
      { mul: 1.0, type: "sine", gain: 0.76, stop: isLive ? 1.1 : ringDur * 0.88 },
      { mul: 4.0, type: "sine", gain: 0.20, stop: isLive ? 0.22 : Math.min(0.22, ringDur * 0.4) },
      { mul: 2.756, type: "sine", gain: isLive ? 0.05 + chimeMix * 0.24 : 0.14, stop: isLive ? 1.5 + chimeMix * 0.6 : ringDur },
    ];
    partials.forEach((p) => {
      const osc = ctx.createOscillator();
      osc.type = p.type;
      osc.frequency.setValueAtTime(baseHz * p.mul, t0);
      const pg = ctx.createGain();
      pg.gain.setValueAtTime(p.gain, t0);
      pg.gain.exponentialRampToValueAtTime(0.0001, t0 + p.stop);
      osc.connect(pg);
      pg.connect(noteBus);
      osc.start(t0);
      osc.stop(t0 + p.stop + 0.04);
    });
  }

  function _synthLaserHarp(ctx, dest, { baseHz, vel, t0, decay, bright, isLive }) {
    const noteBus = ctx.createGain();
    noteBus.gain.setValueAtTime(0.0001, t0);
    noteBus.gain.linearRampToValueAtTime((isLive ? 0.42 : 0.40) * vel, t0 + 0.006);
    noteBus.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.Q.setValueAtTime(isLive ? 3.2 : 3.0, t0);
    lp.frequency.setValueAtTime(isLive ? 900 + bright * 4200 : 1100 + vel * 3600, t0);
    lp.frequency.exponentialRampToValueAtTime(
      isLive ? 340 + bright * 900 : 360 + vel * 600,
      t0 + (isLive ? 0.45 : decay * 0.72)
    );
    noteBus.connect(lp);
    lp.connect(dest);

    const osc1 = ctx.createOscillator();
    osc1.type = "sawtooth";
    osc1.frequency.setValueAtTime(baseHz, t0);
    const osc2 = ctx.createOscillator();
    osc2.type = "triangle";
    osc2.frequency.setValueAtTime(baseHz * 2, t0);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(isLive ? 0.25 + bright * 0.25 : 0.34, t0);

    osc1.connect(noteBus);
    osc2.connect(g2);
    g2.connect(noteBus);
    osc1.start(t0);
    osc2.start(t0);
    osc1.stop(t0 + decay + 0.04);
    osc2.stop(t0 + decay + 0.04);
  }

  function _synthPiano(ctx, dest, noiseBuf, { baseHz, vel, t0, ringDur, isBass, isLive }) {
    const noteBus = ctx.createGain();
    noteBus.gain.setValueAtTime(0.0001, t0);
    noteBus.gain.linearRampToValueAtTime((!isLive && isBass ? 0.48 : 0.42) * vel, t0 + 0.005);
    noteBus.gain.exponentialRampToValueAtTime(
      (isLive ? 0.16 : 0.18) * vel,
      t0 + (isLive ? 0.28 : Math.min(0.28, ringDur * 0.35))
    );
    noteBus.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);

    const bodyLp = ctx.createBiquadFilter();
    bodyLp.type = "lowpass";
    bodyLp.frequency.setValueAtTime(Math.min(7200, baseHz * (!isLive && isBass ? 9.0 : 7.5)), t0);
    bodyLp.frequency.exponentialRampToValueAtTime(
      Math.max(isLive ? 420 : 260, baseHz * 1.9),
      t0 + (isLive ? 1.1 : ringDur * 0.72)
    );
    noteBus.connect(bodyLp);
    bodyLp.connect(dest);

    const partials = [
      { mul: 1, type: "triangle", gain: !isLive && isBass ? 0.70 : 0.62, detune: 0 },
      { mul: 2, type: "sine", gain: 0.28, detune: 1.2 },
      { mul: 3, type: "sine", gain: 0.14, detune: 2.6 },
      { mul: 4, type: "sine", gain: 0.07, detune: 4.1 },
    ];
    partials.forEach((p) => {
      const osc = ctx.createOscillator();
      osc.type = p.type;
      osc.frequency.setValueAtTime(baseHz * p.mul, t0);
      osc.detune.setValueAtTime(p.detune, t0);
      const pg = ctx.createGain();
      pg.gain.setValueAtTime(p.gain, t0);
      osc.connect(pg);
      pg.connect(noteBus);
      osc.start(t0);
      osc.stop(t0 + ringDur + (isLive ? 0.07 : 0.05));
    });

    if (noiseBuf) {
      const hammer = ctx.createBufferSource();
      hammer.buffer = noiseBuf;
      const hFilter = ctx.createBiquadFilter();
      hFilter.type = "bandpass";
      hFilter.frequency.setValueAtTime(_clamp(baseHz * 3.5, isLive ? 900 : 650, 4200), t0);
      hFilter.Q.setValueAtTime(1.8, t0);
      const hGain = ctx.createGain();
      hGain.gain.setValueAtTime((isLive ? 0.16 : 0.14) * vel, t0);
      hGain.gain.exponentialRampToValueAtTime(0.0001, t0 + (isLive ? 0.028 : 0.026));
      hammer.connect(hFilter);
      hFilter.connect(hGain);
      hGain.connect(dest);
      hammer.start(t0);
      hammer.stop(t0 + (isLive ? 0.035 : 0.034));
    }
  }

  function _synthHarp(ctx, dest, noiseBuf, { baseHz, vel, t0, ringDur, isLive }) {
    const noteBus = ctx.createGain();
    noteBus.gain.setValueAtTime(0.0001, t0);
    noteBus.gain.linearRampToValueAtTime((isLive ? 0.46 : 0.45) * vel, t0 + 0.009);
    noteBus.gain.exponentialRampToValueAtTime((isLive ? 0.22 : 0.21) * vel, t0 + (isLive ? 0.42 : 0.38));
    noteBus.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);

    const bodyLp = ctx.createBiquadFilter();
    bodyLp.type = "lowpass";
    bodyLp.Q.setValueAtTime(1.2, t0);
    bodyLp.frequency.setValueAtTime(Math.min(6000, baseHz * 6.5), t0);
    bodyLp.frequency.exponentialRampToValueAtTime(
      Math.max(isLive ? 380 : 320, baseHz * 1.6),
      t0 + (isLive ? 1.45 : ringDur * 0.65)
    );
    noteBus.connect(bodyLp);
    bodyLp.connect(dest);

    const partials = [
      { mul: 1, type: "triangle", gain: 0.65, stop: isLive ? 2.7 : ringDur },
      { mul: 2, type: "sine", gain: 0.30, stop: isLive ? 1.6 : ringDur * 0.65 },
      { mul: 3, type: "sine", gain: 0.13, stop: isLive ? 0.9 : ringDur * 0.38 },
    ];
    partials.forEach((p) => {
      const osc = ctx.createOscillator();
      osc.type = p.type;
      osc.frequency.setValueAtTime(baseHz * p.mul, t0);
      const pg = ctx.createGain();
      pg.gain.setValueAtTime(p.gain, t0);
      pg.gain.exponentialRampToValueAtTime(0.0001, t0 + p.stop);
      osc.connect(pg);
      pg.connect(noteBus);
      osc.start(t0);
      osc.stop(t0 + p.stop + 0.04);
    });

    if (noiseBuf) {
      const pluck = ctx.createBufferSource();
      pluck.buffer = noiseBuf;
      const pFilter = ctx.createBiquadFilter();
      pFilter.type = "bandpass";
      pFilter.frequency.setValueAtTime(_clamp(baseHz * 2.8, isLive ? 700 : 500, 3200), t0);
      pFilter.Q.setValueAtTime(2.0, t0);
      const pGain = ctx.createGain();
      pGain.gain.setValueAtTime((isLive ? 0.11 : 0.10) * vel, t0);
      pGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.022);
      pluck.connect(pFilter);
      pFilter.connect(pGain);
      pGain.connect(dest);
      pluck.start(t0);
      pluck.stop(t0 + 0.03);
    }
  }

  // ---- Exported Live One-Shot Triggers ----

  function triggerHandpanNote(ctx, dest, noiseBuf, midi, velocity, zNorm, whenSec) {
    if (!ctx || !dest) return false;
    const t0 = typeof whenSec === "number" && Number.isFinite(whenSec) ? whenSec : (ctx.currentTime || 0);
    _synthHandpan(ctx, dest, _resolveNoiseBuf(ctx, noiseBuf), {
      baseHz: _clamp(_midiToHz(midi), 65, 2200),
      vel: _clamp(velocity, 0.18, 1.0),
      t0,
      ringDur: 2.75,
      bright: _clamp(typeof zNorm === "number" ? zNorm : 0.5, 0, 1),
      isLive: true,
    });
    return true;
  }

  function triggerMarimbaNote(ctx, dest, noiseBuf, midi, velocity, zNorm, whenSec) {
    if (!ctx || !dest) return false;
    const t0 = typeof whenSec === "number" && Number.isFinite(whenSec) ? whenSec : (ctx.currentTime || 0);
    const chimeMix = _clamp(typeof zNorm === "number" ? zNorm : 0.4, 0, 1);
    _synthMarimba(ctx, dest, {
      baseHz: _clamp(_midiToHz(midi), 65, 3200),
      vel: _clamp(velocity, 0.18, 1.0),
      t0,
      ringDur: 1.35 + chimeMix * 0.8,
      chimeMix,
      isLive: true,
    });
    return true;
  }

  function triggerLaserArpPluck(ctx, dest, midi, velocity, zNorm, whenSec) {
    if (!ctx || !dest) return false;
    const t0 = typeof whenSec === "number" && Number.isFinite(whenSec) ? whenSec : (ctx.currentTime || 0);
    _synthLaserHarp(ctx, dest, {
      baseHz: _clamp(_midiToHz(midi), 65, 3520),
      vel: _clamp(velocity, 0.18, 1.0),
      t0,
      decay: 0.68,
      bright: _clamp(typeof zNorm === "number" ? zNorm : 0.5, 0, 1),
      isLive: true,
    });
    return true;
  }

  function triggerPianoNote(ctx, dest, noiseBuf, midi, velocity, whenSec) {
    if (!ctx || !dest) return false;
    const t0 = typeof whenSec === "number" && Number.isFinite(whenSec) ? whenSec : (ctx.currentTime || 0);
    _synthPiano(ctx, dest, _resolveNoiseBuf(ctx, noiseBuf), {
      baseHz: _clamp(_midiToHz(midi), 65, 3520),
      vel: _clamp(velocity, 0.12, 1.0),
      t0,
      ringDur: 1.65,
      isBass: midi < 54,
      isLive: true,
    });
    return true;
  }

  function triggerHarpNote(ctx, dest, noiseBuf, midi, velocity, delaySec, whenSec) {
    if (!ctx || !dest) return false;
    const baseT = typeof whenSec === "number" && Number.isFinite(whenSec) ? whenSec : (ctx.currentTime || 0);
    _synthHarp(ctx, dest, _resolveNoiseBuf(ctx, noiseBuf), {
      baseHz: _clamp(_midiToHz(midi), 65, 3520),
      vel: _clamp(velocity, 0.14, 1.0),
      t0: baseT + (delaySec || 0),
      ringDur: 2.65,
      isLive: true,
    });
    return true;
  }

  // ---- Scheduled 30-Instrument Synthesis ----

  function _synthDrumClub(ctx, dest, noiseBuf, pc, vel, t0, maxHz) {
    if (pc === 0) {
      const shaper = ctx.createWaveShaper();
      shaper.curve = _getDistortionCurve(2.6, false);
      shaper.oversample = "2x";
      const outG = ctx.createGain();
      outG.gain.setValueAtTime(0.0001, t0);
      outG.gain.linearRampToValueAtTime(0.72 * vel, t0 + 0.0025);
      outG.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.28);

      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(165, t0);
      osc.frequency.exponentialRampToValueAtTime(45, t0 + 0.065);
      osc.connect(shaper);
      shaper.connect(outG);
      outG.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.30);

      if (noiseBuf) {
        const click = ctx.createBufferSource();
        click.buffer = noiseBuf;
        const chp = ctx.createBiquadFilter();
        chp.type = "bandpass";
        chp.frequency.setValueAtTime(2800, t0);
        chp.Q.setValueAtTime(1.2, t0);
        const cg = ctx.createGain();
        cg.gain.setValueAtTime(0.32 * vel, t0);
        cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.008);
        click.connect(chp);
        chp.connect(cg);
        cg.connect(dest);
        click.start(t0);
        click.stop(t0 + 0.014);
      }
      return true;
    }
    if (pc === 1 || pc === 2) {
      if (noiseBuf) {
        [0, 0.012, 0.024, 0.036].forEach((off, idx) => {
          const st = t0 + off;
          const src = ctx.createBufferSource();
          src.buffer = noiseBuf;
          const bp = ctx.createBiquadFilter();
          bp.type = "bandpass";
          bp.frequency.setValueAtTime(1750, st);
          bp.Q.setValueAtTime(1.7, st);
          const g = ctx.createGain();
          const d = idx < 3 ? 0.016 : 0.145;
          const amp = (idx < 3 ? 0.42 : 0.56) * vel;
          g.gain.setValueAtTime(0.0001, st);
          g.gain.linearRampToValueAtTime(amp, st + 0.0015);
          g.gain.exponentialRampToValueAtTime(0.0001, st + d);
          src.connect(bp);
          bp.connect(g);
          g.connect(dest);
          src.start(st);
          src.stop(st + d + 0.015);
        });
      }
      return true;
    }
    if (pc === 3 || pc === 4) {
      const body = ctx.createOscillator();
      body.type = "triangle";
      body.frequency.setValueAtTime(200, t0);
      body.frequency.exponentialRampToValueAtTime(132, t0 + 0.075);
      const bg = ctx.createGain();
      bg.gain.setValueAtTime(0.0001, t0);
      bg.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.002);
      bg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.095);
      body.connect(bg);
      bg.connect(dest);
      body.start(t0);
      body.stop(t0 + 0.11);

      if (noiseBuf) {
        const sn = ctx.createBufferSource();
        sn.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(2200, t0);
        bp.Q.setValueAtTime(1.1, t0);
        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.0001, t0);
        sg.gain.linearRampToValueAtTime(0.54 * vel, t0 + 0.002);
        sg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.145);
        sn.connect(bp);
        bp.connect(sg);
        sg.connect(dest);
        sn.start(t0);
        sn.stop(t0 + 0.16);
      }
      return true;
    }
    if (pc === 5 || pc === 6) {
      if (noiseBuf) {
        const hh = ctx.createBufferSource();
        hh.buffer = noiseBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(Math.min(8500, maxHz), t0);
        hp.Q.setValueAtTime(0.9, t0);
        const hg = ctx.createGain();
        hg.gain.setValueAtTime(0.0001, t0);
        hg.gain.linearRampToValueAtTime(0.36 * vel, t0 + 0.0015);
        hg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.035);
        hh.connect(hp);
        hp.connect(hg);
        hg.connect(dest);
        hh.start(t0);
        hh.stop(t0 + 0.045);
      }
      return true;
    }
    if (pc === 7 || pc === 8) {
      if (noiseBuf) {
        const hh = ctx.createBufferSource();
        hh.buffer = noiseBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(Math.min(7200, maxHz), t0);
        hp.Q.setValueAtTime(0.85, t0);
        const hg = ctx.createGain();
        hg.gain.setValueAtTime(0.0001, t0);
        hg.gain.linearRampToValueAtTime(0.38 * vel, t0 + 0.002);
        hg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.24);
        hh.connect(hp);
        hp.connect(hg);
        hg.connect(dest);
        hh.start(t0);
        hh.stop(t0 + 0.26);
      }
      return true;
    }
    if (pc === 9 || pc === 10) {
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(Math.min(5400, maxHz), t0);
      hp.Q.setValueAtTime(0.9, t0);
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.0001, t0);
      cg.gain.linearRampToValueAtTime(0.36 * vel, t0 + 0.003);
      cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
      hp.connect(cg);
      cg.connect(dest);

      [312, 467, 623, 811, 1087].forEach((f) => {
        const sq = ctx.createOscillator();
        sq.type = "square";
        sq.frequency.setValueAtTime(f, t0);
        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.14, t0);
        sq.connect(sg);
        sg.connect(hp);
        sq.start(t0);
        sq.stop(t0 + 0.58);
      });
      if (noiseBuf) {
        const ns = ctx.createBufferSource();
        ns.buffer = noiseBuf;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.65, t0);
        ns.connect(ng);
        ng.connect(hp);
        ns.start(t0);
        ns.stop(t0 + 0.58);
      }
      return true;
    }
    // B (11): 909 High/Mid Tom
    const tom = ctx.createOscillator();
    tom.type = "sine";
    tom.frequency.setValueAtTime(240, t0);
    tom.frequency.exponentialRampToValueAtTime(110, t0 + 0.12);
    const tomTri = ctx.createOscillator();
    tomTri.type = "triangle";
    tomTri.frequency.setValueAtTime(240, t0);
    tomTri.frequency.exponentialRampToValueAtTime(110, t0 + 0.12);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t0);
    tg.gain.linearRampToValueAtTime(0.56 * vel, t0 + 0.003);
    tg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
    const triMix = ctx.createGain();
    triMix.gain.setValueAtTime(0.28, t0);
    tom.connect(tg);
    tomTri.connect(triMix);
    triMix.connect(tg);
    tg.connect(dest);
    tom.start(t0);
    tomTri.start(t0);
    tom.stop(t0 + 0.28);
    tomTri.stop(t0 + 0.28);
    return true;
  }

  function _synthDrum808(ctx, dest, noiseBuf, pc, vel, t0, maxHz) {
    if (pc === 0) {
      const shaper = ctx.createWaveShaper();
      shaper.curve = _getDistortionCurve(3.2, false);
      shaper.oversample = "2x";
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(260, t0);
      const outG = ctx.createGain();
      outG.gain.setValueAtTime(0.0001, t0);
      outG.gain.linearRampToValueAtTime(0.76 * vel, t0 + 0.003);
      outG.gain.exponentialRampToValueAtTime(0.32 * vel, t0 + 0.16);
      outG.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);

      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(135, t0);
      osc.frequency.exponentialRampToValueAtTime(36, t0 + 0.075);
      osc.connect(shaper);
      shaper.connect(lp);
      lp.connect(outG);
      outG.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.48);
      return true;
    }
    if (pc === 1 || pc === 2) {
      const body = ctx.createOscillator();
      body.type = "triangle";
      body.frequency.setValueAtTime(220, t0);
      body.frequency.exponentialRampToValueAtTime(145, t0 + 0.06);
      const bg = ctx.createGain();
      bg.gain.setValueAtTime(0.0001, t0);
      bg.gain.linearRampToValueAtTime(0.42 * vel, t0 + 0.002);
      bg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.085);
      body.connect(bg);
      bg.connect(dest);
      body.start(t0);
      body.stop(t0 + 0.10);

      if (noiseBuf) {
        const sn = ctx.createBufferSource();
        sn.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(2800, t0);
        bp.Q.setValueAtTime(1.2, t0);
        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.0001, t0);
        sg.gain.linearRampToValueAtTime(0.58 * vel, t0 + 0.0015);
        sg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);
        sn.connect(bp);
        bp.connect(sg);
        sg.connect(dest);
        sn.start(t0);
        sn.stop(t0 + 0.15);
      }
      return true;
    }
    if (pc === 3 || pc === 4) {
      const osc1 = ctx.createOscillator();
      osc1.type = "triangle";
      osc1.frequency.setValueAtTime(1650, t0);
      const osc2 = ctx.createOscillator();
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(520, t0);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(1150, t0);
      bp.Q.setValueAtTime(2.2, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.58 * vel, t0 + 0.0015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.042);
      osc1.connect(bp);
      osc2.connect(bp);
      bp.connect(g);
      g.connect(dest);
      osc1.start(t0);
      osc2.start(t0);
      osc1.stop(t0 + 0.05);
      osc2.stop(t0 + 0.05);
      return true;
    }
    if (pc === 5 || pc === 6) {
      if (noiseBuf) {
        const offsets = pc === 6 ? [0, 0.036, 0.072] : [0, 0.038];
        offsets.forEach((off, idx) => {
          const st = t0 + off;
          const hh = ctx.createBufferSource();
          hh.buffer = noiseBuf;
          const hp = ctx.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.setValueAtTime(Math.min(8800, maxHz), st);
          hp.Q.setValueAtTime(0.95, st);
          const hg = ctx.createGain();
          const amp = (0.34 - idx * 0.05) * vel;
          hg.gain.setValueAtTime(0.0001, st);
          hg.gain.linearRampToValueAtTime(amp, st + 0.0012);
          hg.gain.exponentialRampToValueAtTime(0.0001, st + 0.024);
          hh.connect(hp);
          hp.connect(hg);
          hg.connect(dest);
          hh.start(st);
          hh.stop(st + 0.032);
        });
      }
      return true;
    }
    if (pc === 7 || pc === 8) {
      const sq1 = ctx.createOscillator();
      sq1.type = "square";
      sq1.frequency.setValueAtTime(540, t0);
      const sq2 = ctx.createOscillator();
      sq2.type = "square";
      sq2.frequency.setValueAtTime(800, t0);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(700, t0);
      bp.Q.setValueAtTime(2.8, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.56 * vel, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.18 * vel, t0 + 0.045);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.24);
      sq1.connect(bp);
      sq2.connect(bp);
      bp.connect(g);
      g.connect(dest);
      sq1.start(t0);
      sq2.start(t0);
      sq1.stop(t0 + 0.26);
      sq2.stop(t0 + 0.26);
      return true;
    }
    if (pc === 9 || pc === 10) {
      if (noiseBuf) {
        const hh = ctx.createBufferSource();
        hh.buffer = noiseBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(Math.min(7600, maxHz), t0);
        hp.Q.setValueAtTime(0.9, t0);
        const hg = ctx.createGain();
        hg.gain.setValueAtTime(0.0001, t0);
        hg.gain.linearRampToValueAtTime(0.36 * vel, t0 + 0.002);
        hg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
        hh.connect(hp);
        hp.connect(hg);
        hg.connect(dest);
        hh.start(t0);
        hh.stop(t0 + 0.28);
      }
      return true;
    }
    // B (11): Deep 808 Low Tom
    const tom = ctx.createOscillator();
    tom.type = "sine";
    tom.frequency.setValueAtTime(160, t0);
    tom.frequency.exponentialRampToValueAtTime(68, t0 + 0.12);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t0);
    tg.gain.linearRampToValueAtTime(0.62 * vel, t0 + 0.003);
    tg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
    tom.connect(tg);
    tg.connect(dest);
    tom.start(t0);
    tom.stop(t0 + 0.36);
    return true;
  }

  function _synthPercLatin(ctx, dest, noiseBuf, pc, vel, t0, maxHz) {
    if (pc === 0) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(195, t0);
      osc.frequency.exponentialRampToValueAtTime(135, t0 + 0.085);
      const peak = ctx.createBiquadFilter();
      peak.type = "peaking";
      peak.frequency.setValueAtTime(155, t0);
      peak.Q.setValueAtTime(3.2, t0);
      peak.gain.setValueAtTime(6.0, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.62 * vel, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.28);
      osc.connect(peak);
      peak.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.30);
      return true;
    }
    if (pc === 1 || pc === 2) {
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(360, t0);
      osc.frequency.exponentialRampToValueAtTime(240, t0 + 0.055);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.48 * vel, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.15);

      if (noiseBuf) {
        const slap = ctx.createBufferSource();
        slap.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(1800, t0);
        bp.Q.setValueAtTime(1.8, t0);
        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.0001, t0);
        sg.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.0015);
        sg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.036);
        slap.connect(bp);
        bp.connect(sg);
        sg.connect(dest);
        slap.start(t0);
        slap.stop(t0 + 0.045);
      }
      return true;
    }
    if (pc === 3 || pc === 4) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(480, t0);
      osc.frequency.exponentialRampToValueAtTime(350, t0 + 0.045);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.56 * vel, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.16);
      return true;
    }
    if (pc === 5 || pc === 6) {
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(1180, t0);
      bp.Q.setValueAtTime(3.6, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.58 * vel, t0 + 0.0015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.055);
      bp.connect(g);
      g.connect(dest);
      [920, 1480].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 0 ? "sine" : "triangle";
        osc.frequency.setValueAtTime(f, t0);
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(idx === 0 ? 0.72 : 0.38, t0);
        osc.connect(pg);
        pg.connect(bp);
        osc.start(t0);
        osc.stop(t0 + 0.065);
      });
      return true;
    }
    if (pc === 7 || pc === 8) {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
      g.connect(dest);
      [
        { f: 820, amp: 0.65, stop: 0.34 },
        { f: 1230, amp: 0.45, stop: 0.24 },
        { f: 2050, amp: 0.28, stop: 0.16 },
      ].forEach((p) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(p.f, t0);
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(p.amp, t0);
        pg.gain.exponentialRampToValueAtTime(0.0001, t0 + p.stop);
        osc.connect(pg);
        pg.connect(g);
        osc.start(t0);
        osc.stop(t0 + p.stop + 0.03);
      });
      return true;
    }
    if (pc === 9 || pc === 10) {
      if (noiseBuf) {
        const sh = ctx.createBufferSource();
        sh.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(Math.min(5800, maxHz), t0);
        bp.Q.setValueAtTime(1.6, t0);
        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.0001, t0);
        sg.gain.linearRampToValueAtTime(0.38 * vel, t0 + 0.012);
        sg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.070);
        sh.connect(bp);
        bp.connect(sg);
        sg.connect(dest);
        sh.start(t0);
        sh.stop(t0 + 0.085);
      }
      return true;
    }
    // B (11): Timbale Rim Hit
    const ring = ctx.createOscillator();
    ring.type = "triangle";
    ring.frequency.setValueAtTime(310, t0);
    ring.frequency.exponentialRampToValueAtTime(285, t0 + 0.16);
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0.0001, t0);
    rg.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.002);
    rg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
    ring.connect(rg);
    rg.connect(dest);
    ring.start(t0);
    ring.stop(t0 + 0.24);

    const ping = ctx.createOscillator();
    ping.type = "sine";
    ping.frequency.setValueAtTime(1620, t0);
    const pg = ctx.createGain();
    pg.gain.setValueAtTime(0.0001, t0);
    pg.gain.linearRampToValueAtTime(0.32 * vel, t0 + 0.0015);
    pg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.09);
    ping.connect(pg);
    pg.connect(dest);
    ping.start(t0);
    ping.stop(t0 + 0.11);
    return true;
  }

  function triggerScheduledNote(engineCtx, opts = {}) {
    if (!engineCtx || typeof engineCtx !== "object") return false;
    const ctx = engineCtx.ctx;
    const dest = engineCtx.dest || engineCtx.voiceMixBus || (ctx ? ctx.destination : null);
    if (!ctx || !dest) return false;
    const noiseBuf = _resolveNoiseBuf(ctx, engineCtx.noiseBuffer || engineCtx.noiseBuf || null);

    const inst = _validInstrument(opts.instrument);
    const safeBpm = _clamp(
      typeof opts.bpm === "number" && Number.isFinite(opts.bpm) ? opts.bpm : 96,
      50,
      200
    );
    const safeMidi = _clamp(
      typeof opts.midi === "number" && Number.isFinite(opts.midi) ? opts.midi : 60,
      24,
      108
    );
    const baseHz = _clamp(_midiToHz(safeMidi), 32.7, 4186.0);
    const vel = _clamp(
      typeof opts.velocity === "number" && Number.isFinite(opts.velocity) ? opts.velocity : 0.8,
      0.05,
      1.0
    );
    const dur = _clamp(
      typeof opts.durationSec === "number" && Number.isFinite(opts.durationSec) ? opts.durationSec : 0.32,
      0.05,
      12.0
    );
    const t0 = Math.max(
      0,
      typeof opts.whenSec === "number" && Number.isFinite(opts.whenSec) ? opts.whenSec : (ctx.currentTime || 0)
    );

    if (inst === "handpan") {
      _synthHandpan(ctx, dest, noiseBuf, {
        baseHz, vel, t0,
        ringDur: _clamp(Math.max(dur * 1.45, 1.35), 0.45, 2.75),
        bright: 0.5,
        isLive: false,
      });
      return true;
    }

    if (inst === "pad") {
      const atk = Math.min(0.11, dur * 0.32);
      const rel = 0.36;
      const tEnd = t0 + dur + rel;

      const padBus = ctx.createGain();
      padBus.gain.setValueAtTime(0.0001, t0);
      padBus.gain.linearRampToValueAtTime(0.42 * vel, t0 + atk);
      padBus.gain.setValueAtTime(0.38 * vel, t0 + dur);
      padBus.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.setValueAtTime(1.3, t0);
      lp.frequency.setValueAtTime(Math.max(260, baseHz * 1.8), t0);
      lp.frequency.linearRampToValueAtTime(Math.min(3400, baseHz * 4.5 + vel * 900), t0 + dur * 0.55);
      lp.frequency.exponentialRampToValueAtTime(Math.max(240, baseHz * 1.5), tEnd);

      const shelf = ctx.createBiquadFilter();
      shelf.type = "lowshelf";
      shelf.frequency.setValueAtTime(240, t0);
      shelf.gain.setValueAtTime(3.2, t0);

      padBus.connect(lp);
      lp.connect(shelf);
      shelf.connect(dest);

      [
        { mul: 1.0, type: "sawtooth", det: -7, gain: 0.28 },
        { mul: 1.0, type: "sawtooth", det: 7, gain: 0.28 },
        { mul: 0.5, type: "sine", det: 0, gain: 0.34 },
      ].forEach((v) => {
        const osc = ctx.createOscillator();
        osc.type = v.type;
        osc.frequency.setValueAtTime(baseHz * v.mul, t0);
        osc.detune.setValueAtTime(v.det, t0);
        const g = ctx.createGain();
        g.gain.setValueAtTime(v.gain, t0);
        osc.connect(g);
        g.connect(padBus);
        osc.start(t0);
        osc.stop(tEnd + 0.04);
      });
      return true;
    }

    if (inst === "laserharp") {
      _synthLaserHarp(ctx, dest, {
        baseHz, vel, t0,
        decay: _clamp(Math.max(dur * 1.15, 0.52), 0.25, 1.15),
        bright: 0.5,
        isLive: false,
      });
      return true;
    }

    if (inst === "marimba") {
      _synthMarimba(ctx, dest, {
        baseHz, vel, t0,
        ringDur: _clamp(Math.max(dur * 1.25, 0.95), 0.35, 1.75),
        chimeMix: 0.4,
        isLive: false,
      });
      return true;
    }

    if (inst === "harp") {
      _synthHarp(ctx, dest, noiseBuf, {
        baseHz, vel, t0,
        ringDur: _clamp(Math.max(dur * 1.5, 1.45), 0.45, 2.65),
        isLive: false,
      });
      return true;
    }

    if (inst === "piano") {
      _synthPiano(ctx, dest, noiseBuf, {
        baseHz, vel, t0,
        ringDur: _clamp(Math.max(dur + 0.45, 0.95), 0.35, 2.25),
        isBass: safeMidi < 54,
        isLive: false,
      });
      return true;
    }

    if (inst === "violin") {
      const atk = Math.min(0.065, dur * 0.28);
      const rel = 0.17;
      const tEnd = t0 + dur + rel;

      const srcBus = ctx.createGain();
      srcBus.gain.setValueAtTime(0.0001, t0);
      srcBus.gain.linearRampToValueAtTime(0.46 * vel, t0 + atk);
      srcBus.gain.setValueAtTime(0.42 * vel, t0 + dur);
      srcBus.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const bodySum = ctx.createGain();
      [
        { type: "bandpass", hz: 280, q: 4.0, gain: 0.80 },
        { type: "bandpass", hz: 550, q: 4.5, gain: 0.90 },
        { type: "bandpass", hz: 2400, q: 3.6, gain: 0.50 },
        { type: "lowpass", hz: 2850, q: 0.9, gain: 0.30 },
      ].forEach((fm) => {
        const f = ctx.createBiquadFilter();
        f.type = fm.type;
        f.frequency.setValueAtTime(fm.hz, t0);
        f.Q.setValueAtTime(fm.q, t0);
        const fg = ctx.createGain();
        fg.gain.setValueAtTime(fm.gain, t0);
        srcBus.connect(f);
        f.connect(fg);
        fg.connect(bodySum);
      });
      bodySum.connect(dest);

      const saw = ctx.createOscillator();
      saw.type = "sawtooth";
      saw.frequency.setValueAtTime(baseHz, t0);
      const tri = ctx.createOscillator();
      tri.type = "triangle";
      tri.frequency.setValueAtTime(baseHz, t0);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.setValueAtTime(5.6, t0);
      const lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(baseHz * 0.0075, t0);
      lfo.connect(lfoGain);
      lfoGain.connect(saw.frequency);
      lfoGain.connect(tri.frequency);

      const sawG = ctx.createGain(); sawG.gain.setValueAtTime(0.52, t0);
      const triG = ctx.createGain(); triG.gain.setValueAtTime(0.42, t0);
      saw.connect(sawG);
      tri.connect(triG);
      sawG.connect(srcBus);
      triG.connect(srcBus);

      saw.start(t0);
      tri.start(t0);
      lfo.start(t0);
      saw.stop(tEnd + 0.04);
      tri.stop(tEnd + 0.04);
      lfo.stop(tEnd + 0.04);

      if (noiseBuf) {
        const bow = ctx.createBufferSource();
        bow.buffer = noiseBuf;
        bow.loop = true;
        const bf = ctx.createBiquadFilter();
        bf.type = "bandpass";
        bf.frequency.setValueAtTime(1850, t0);
        bf.Q.setValueAtTime(2.4, t0);
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.032 * vel, t0);
        bg.gain.exponentialRampToValueAtTime(0.0001, tEnd);
        bow.connect(bf);
        bf.connect(bg);
        bg.connect(bodySum);
        bow.start(t0);
        bow.stop(tEnd + 0.03);
      }
      return true;
    }

    if (inst === "trumpet") {
      const atk = Math.min(0.028, dur * 0.22);
      const rel = 0.13;
      const tEnd = t0 + dur + rel;

      const voiceBus = ctx.createGain();
      voiceBus.gain.setValueAtTime(0.0001, t0);
      voiceBus.gain.linearRampToValueAtTime(0.42 * vel, t0 + atk);
      voiceBus.gain.setValueAtTime(0.36 * vel, t0 + dur);
      voiceBus.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const dynLp = ctx.createBiquadFilter();
      dynLp.type = "lowpass";
      dynLp.Q.setValueAtTime(1.6, t0);
      dynLp.frequency.setValueAtTime(680, t0);
      dynLp.frequency.linearRampToValueAtTime(750 + vel * 2600, t0 + atk + 0.015);
      dynLp.frequency.exponentialRampToValueAtTime(800 + vel * 1200, tEnd);

      const brassPeak = ctx.createBiquadFilter();
      brassPeak.type = "peaking";
      brassPeak.frequency.setValueAtTime(1200, t0);
      brassPeak.Q.setValueAtTime(2.2, t0);
      brassPeak.gain.setValueAtTime(6.0, t0);

      voiceBus.connect(dynLp);
      dynLp.connect(brassPeak);
      brassPeak.connect(dest);

      const saw = ctx.createOscillator();
      saw.type = "sawtooth";
      saw.frequency.setValueAtTime(baseHz * 0.992, t0);
      saw.frequency.exponentialRampToValueAtTime(baseHz, t0 + 0.018);

      const sq = ctx.createOscillator();
      sq.type = "square";
      sq.frequency.setValueAtTime(baseHz, t0);
      sq.detune.setValueAtTime(3.5, t0);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.setValueAtTime(5.4, t0);
      const lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(baseHz * 0.0045, t0);
      lfo.connect(lfoGain);
      lfoGain.connect(saw.frequency);
      lfoGain.connect(sq.frequency);

      const g1 = ctx.createGain(); g1.gain.setValueAtTime(0.65, t0);
      const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.24, t0);
      saw.connect(g1);
      sq.connect(g2);
      g1.connect(voiceBus);
      g2.connect(voiceBus);

      saw.start(t0);
      sq.start(t0);
      lfo.start(t0);
      saw.stop(tEnd + 0.04);
      sq.stop(tEnd + 0.04);
      lfo.stop(tEnd + 0.04);
      return true;
    }

    if (inst === "vocal") {
      const atk = Math.min(0.075, dur * 0.28);
      const rel = 0.24;
      const tEnd = t0 + dur + rel;

      const vowels = [
        [{ f: 730, q: 5.2, g: 1.0 }, { f: 1090, q: 6.2, g: 0.72 }, { f: 2440, q: 7.5, g: 0.36 }],
        [{ f: 450, q: 5.5, g: 1.0 }, { f: 800, q: 6.4, g: 0.65 }, { f: 2400, q: 7.5, g: 0.30 }],
        [{ f: 530, q: 5.4, g: 0.95 }, { f: 1840, q: 6.8, g: 0.68 }, { f: 2480, q: 7.6, g: 0.34 }],
      ];
      const vStart = vowels[Math.abs(Math.round(safeMidi)) % vowels.length];
      const vMorph = vowels[(Math.abs(Math.round(safeMidi)) + 1) % vowels.length];

      const glottalBus = ctx.createGain();
      glottalBus.gain.setValueAtTime(0.0001, t0);
      glottalBus.gain.linearRampToValueAtTime(0.54 * vel, t0 + atk);
      glottalBus.gain.setValueAtTime(0.48 * vel, t0 + dur);
      glottalBus.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const choirOut = ctx.createGain();
      const warmLp = ctx.createBiquadFilter();
      warmLp.type = "lowpass";
      warmLp.frequency.setValueAtTime(3800, t0);
      choirOut.connect(warmLp);
      warmLp.connect(dest);

      for (let i = 0; i < 3; i++) {
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(vStart[i].f, t0);
        bp.frequency.linearRampToValueAtTime(vMorph[i].f, t0 + dur);
        bp.Q.setValueAtTime(vStart[i].q, t0);
        const fg = ctx.createGain();
        fg.gain.setValueAtTime(vStart[i].g, t0);
        glottalBus.connect(bp);
        bp.connect(fg);
        fg.connect(choirOut);
      }

      const chestLp = ctx.createBiquadFilter();
      chestLp.type = "lowpass";
      chestLp.frequency.setValueAtTime(Math.max(240, baseHz * 1.4), t0);
      const chestG = ctx.createGain();
      chestG.gain.setValueAtTime(0.24, t0);
      glottalBus.connect(chestLp);
      chestLp.connect(chestG);
      chestG.connect(choirOut);

      const sawL = ctx.createOscillator();
      sawL.type = "sawtooth";
      sawL.frequency.setValueAtTime(baseHz, t0);
      sawL.detune.setValueAtTime(-5.5, t0);

      const sawR = ctx.createOscillator();
      sawR.type = "sawtooth";
      sawR.frequency.setValueAtTime(baseHz, t0);
      sawR.detune.setValueAtTime(5.5, t0);

      const sub = ctx.createOscillator();
      sub.type = "sine";
      sub.frequency.setValueAtTime(baseHz, t0);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.setValueAtTime(5.3, t0);
      const lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(baseHz * 0.0065, t0);
      lfo.connect(lfoGain);
      lfoGain.connect(sawL.frequency);
      lfoGain.connect(sawR.frequency);
      lfoGain.connect(sub.frequency);

      const gSaw = ctx.createGain(); gSaw.gain.setValueAtTime(0.38, t0);
      const gSub = ctx.createGain(); gSub.gain.setValueAtTime(0.28, t0);
      sawL.connect(gSaw);
      sawR.connect(gSaw);
      sub.connect(gSub);
      gSaw.connect(glottalBus);
      gSub.connect(glottalBus);

      sawL.start(t0);
      sawR.start(t0);
      sub.start(t0);
      lfo.start(t0);
      sawL.stop(tEnd + 0.04);
      sawR.stop(tEnd + 0.04);
      sub.stop(tEnd + 0.04);
      lfo.stop(tEnd + 0.04);

      if (noiseBuf) {
        const breath = ctx.createBufferSource();
        breath.buffer = noiseBuf;
        breath.loop = true;
        const bf = ctx.createBiquadFilter();
        bf.type = "bandpass";
        bf.frequency.setValueAtTime(2600, t0);
        bf.Q.setValueAtTime(1.8, t0);
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.035 * vel, t0);
        bg.gain.exponentialRampToValueAtTime(0.0001, tEnd);
        breath.connect(bf);
        bf.connect(bg);
        bg.connect(glottalBus);
        breath.start(t0);
        breath.stop(tEnd + 0.03);
      }
      return true;
    }

    const maxHz = Math.min(18000, (ctx.sampleRate || 44100) * 0.45);
    const pc = ((Math.round(safeMidi) % 12) + 12) % 12;

    if (inst === "drum_club") return _synthDrumClub(ctx, dest, noiseBuf, pc, vel, t0, maxHz);
    if (inst === "drum_808") return _synthDrum808(ctx, dest, noiseBuf, pc, vel, t0, maxHz);
    if (inst === "perc_latin") return _synthPercLatin(ctx, dest, noiseBuf, pc, vel, t0, maxHz);

    if (inst === "supersaw") {
      const atk = Math.min(0.008, dur * 0.15);
      const rel = Math.min(0.22, Math.max(0.07, dur * 0.58));
      const tEnd = t0 + dur + rel;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.46 * vel, t0 + atk);
      env.gain.setValueAtTime(0.38 * vel, t0 + dur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const sparkle = ctx.createBiquadFilter();
      sparkle.type = "highshelf";
      sparkle.frequency.setValueAtTime(3200, t0);
      sparkle.gain.setValueAtTime(5.0, t0);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(Math.min(11000, maxHz), t0);
      lp.Q.setValueAtTime(0.8, t0);

      env.connect(sparkle);
      sparkle.connect(lp);
      lp.connect(dest);

      [-22, -11, 0, 11, 22].forEach((det) => {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(baseHz, t0);
        osc.detune.setValueAtTime(det, t0);
        const og = ctx.createGain();
        og.gain.setValueAtTime(det === 0 ? 0.26 : 0.19, t0);
        osc.connect(og);
        og.connect(env);
        osc.start(t0);
        osc.stop(tEnd + 0.04);
      });
      return true;
    }

    if (inst === "acid303") {
      const bodyDur = Math.max(dur, 0.08);
      const rel = Math.min(0.12, Math.max(0.05, dur * 0.55));
      const tEnd = t0 + bodyDur + rel;
      const mix = ctx.createGain();
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.setValueAtTime(14.0, t0);
      const fHi = _clamp(baseHz * 12, 650, maxHz);
      const fLo = _clamp(baseHz * 1.6, 110, fHi);
      lp.frequency.setValueAtTime(fHi, t0);
      lp.frequency.exponentialRampToValueAtTime(fLo, t0 + Math.min(0.18, bodyDur * 0.85));

      const shaper = ctx.createWaveShaper();
      shaper.curve = _getDistortionCurve(3.8, false);
      shaper.oversample = "2x";

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.004);
      env.gain.exponentialRampToValueAtTime(0.24 * vel, t0 + Math.min(bodyDur, 0.16));
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      mix.connect(lp);
      lp.connect(shaper);
      shaper.connect(env);
      env.connect(dest);

      const saw = ctx.createOscillator();
      saw.type = "sawtooth";
      saw.frequency.setValueAtTime(baseHz, t0);
      const sq = ctx.createOscillator();
      sq.type = "square";
      sq.frequency.setValueAtTime(baseHz, t0);
      const gSaw = ctx.createGain(); gSaw.gain.setValueAtTime(0.65, t0);
      const gSq = ctx.createGain(); gSq.gain.setValueAtTime(0.35, t0);
      saw.connect(gSaw);
      sq.connect(gSq);
      gSaw.connect(mix);
      gSq.connect(mix);

      saw.start(t0);
      sq.start(t0);
      saw.stop(tEnd + 0.04);
      sq.stop(tEnd + 0.04);
      return true;
    }

    if (inst === "house_stab") {
      const stabDur = _clamp(Math.max(dur * 0.7, 0.22), 0.18, 0.48);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.52 * vel, t0 + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + stabDur);

      const bite = ctx.createBiquadFilter();
      bite.type = "peaking";
      bite.frequency.setValueAtTime(2400, t0);
      bite.Q.setValueAtTime(1.8, t0);
      bite.gain.setValueAtTime(5.0, t0);

      env.connect(bite);
      bite.connect(dest);

      [
        { mul: 1, type: "sine", gain: 0.48 },
        { mul: 2, type: "sine", gain: 0.36 },
        { mul: 3, type: "triangle", gain: 0.22 },
        { mul: 4, type: "sine", gain: 0.16 },
      ].forEach((p) => {
        const osc = ctx.createOscillator();
        osc.type = p.type;
        osc.frequency.setValueAtTime(Math.min(baseHz * p.mul, maxHz), t0);
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(p.gain, t0);
        osc.connect(pg);
        pg.connect(env);
        osc.start(t0);
        osc.stop(t0 + stabDur + 0.03);
      });
      return true;
    }

    if (inst === "pluck_edm") {
      const tailDur = _clamp(Math.max(dur + 0.28, 0.52), 0.28, 1.4);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.004);
      env.gain.exponentialRampToValueAtTime(0.14 * vel, t0 + 0.11);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + tailDur);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.setValueAtTime(3.6, t0);
      lp.frequency.setValueAtTime(Math.min(6500, maxHz), t0);
      lp.frequency.exponentialRampToValueAtTime(380, t0 + 0.095);

      env.connect(lp);
      lp.connect(dest);

      [-9, 9].forEach((det) => {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(baseHz, t0);
        osc.detune.setValueAtTime(det, t0);
        const og = ctx.createGain();
        og.gain.setValueAtTime(0.46, t0);
        osc.connect(og);
        og.connect(env);
        osc.start(t0);
        osc.stop(t0 + tailDur + 0.04);
      });
      return true;
    }

    if (inst === "rave_horn") {
      const bodyDur = Math.max(dur, 0.10);
      const rel = Math.min(0.16, Math.max(0.06, dur * 0.55));
      const tEnd = t0 + bodyDur + rel;

      const mix = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      shaper.curve = _getDistortionCurve(3.4, false);
      shaper.oversample = "2x";

      const hornPeak = ctx.createBiquadFilter();
      hornPeak.type = "peaking";
      hornPeak.frequency.setValueAtTime(1800, t0);
      hornPeak.Q.setValueAtTime(2.4, t0);
      hornPeak.gain.setValueAtTime(6.5, t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.48 * vel, t0 + 0.010);
      env.gain.setValueAtTime(0.40 * vel, t0 + bodyDur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      mix.connect(shaper);
      shaper.connect(hornPeak);
      hornPeak.connect(env);
      env.connect(dest);

      [-14, 0, 14].forEach((det) => {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(baseHz * 0.94, t0);
        osc.frequency.exponentialRampToValueAtTime(baseHz, t0 + 0.035);
        osc.detune.setValueAtTime(det, t0);
        const og = ctx.createGain();
        og.gain.setValueAtTime(0.32, t0);
        osc.connect(og);
        og.connect(mix);
        osc.start(t0);
        osc.stop(tEnd + 0.04);
      });
      return true;
    }

    if (inst === "sub808") {
      const subHz = _clamp(baseHz * 0.5, 32.7, 520);
      const bodyDur = Math.max(dur, 0.10);
      const rel = Math.min(0.18, Math.max(0.07, dur * 0.60));
      const tEnd = t0 + bodyDur + rel;

      const mix = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      shaper.curve = _getDistortionCurve(2.8, false);
      shaper.oversample = "2x";

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(280, t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.68 * vel, t0 + 0.005);
      env.gain.setValueAtTime(0.56 * vel, t0 + bodyDur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      mix.connect(shaper);
      shaper.connect(lp);
      lp.connect(env);
      env.connect(dest);

      const sin = ctx.createOscillator();
      sin.type = "sine";
      sin.frequency.setValueAtTime(subHz * 1.45, t0);
      sin.frequency.exponentialRampToValueAtTime(subHz, t0 + 0.032);
      const tri = ctx.createOscillator();
      tri.type = "triangle";
      tri.frequency.setValueAtTime(subHz * 1.45, t0);
      tri.frequency.exponentialRampToValueAtTime(subHz, t0 + 0.032);

      const gSin = ctx.createGain(); gSin.gain.setValueAtTime(0.76, t0);
      const gTri = ctx.createGain(); gTri.gain.setValueAtTime(0.24, t0);
      sin.connect(gSin);
      tri.connect(gTri);
      gSin.connect(mix);
      gTri.connect(mix);

      sin.start(t0);
      tri.start(t0);
      sin.stop(tEnd + 0.04);
      tri.stop(tEnd + 0.04);
      return true;
    }

    if (inst === "reese_bass") {
      const subHz = _clamp(baseHz * 0.5, 32.7, 520);
      const bodyDur = Math.max(dur, 0.11);
      const rel = Math.min(0.18, Math.max(0.07, dur * 0.60));
      const tEnd = t0 + bodyDur + rel;

      const mix = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      shaper.curve = _getDistortionCurve(3.6, false);
      shaper.oversample = "2x";

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.setValueAtTime(2.4, t0);
      lp.frequency.setValueAtTime(480, t0);
      lp.frequency.linearRampToValueAtTime(1100, t0 + Math.min(0.24, bodyDur * 0.6));
      lp.frequency.exponentialRampToValueAtTime(500, tEnd);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.52 * vel, t0 + Math.min(0.014, bodyDur * 0.18));
      env.gain.setValueAtTime(0.46 * vel, t0 + bodyDur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      mix.connect(shaper);
      shaper.connect(lp);
      lp.connect(env);
      env.connect(dest);

      [-18, 18].forEach((det) => {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(subHz, t0);
        osc.detune.setValueAtTime(det, t0);
        const og = ctx.createGain();
        og.gain.setValueAtTime(0.45, t0);
        osc.connect(og);
        og.connect(mix);
        osc.start(t0);
        osc.stop(tEnd + 0.04);
      });
      return true;
    }

    if (inst === "wobble_bass") {
      const subHz = _clamp(baseHz * 0.5, 32.7, 520);
      const bodyDur = Math.max(dur, 0.12);
      const rel = Math.min(0.15, Math.max(0.06, dur * 0.55));
      const tEnd = t0 + bodyDur + rel;

      const carrier = ctx.createOscillator();
      carrier.type = "sawtooth";
      carrier.frequency.setValueAtTime(subHz, t0);

      const fmMod = ctx.createOscillator();
      fmMod.type = "sine";
      fmMod.frequency.setValueAtTime(subHz * 2, t0);
      const fmGain = ctx.createGain();
      fmGain.gain.setValueAtTime(subHz * 1.4, t0);
      fmMod.connect(fmGain);
      fmGain.connect(carrier.frequency);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.setValueAtTime(7.0, t0);
      lp.frequency.setValueAtTime(990, t0);

      const wobLfo = ctx.createOscillator();
      wobLfo.type = "sine";
      wobLfo.frequency.setValueAtTime((safeBpm / 60) * 2.0, t0);
      const wobDepth = ctx.createGain();
      wobDepth.gain.setValueAtTime(810, t0);
      wobLfo.connect(wobDepth);
      wobDepth.connect(lp.frequency);

      const shaper = ctx.createWaveShaper();
      shaper.curve = _getDistortionCurve(4.4, false);
      shaper.oversample = "2x";

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.50 * vel, t0 + 0.008);
      env.gain.setValueAtTime(0.45 * vel, t0 + bodyDur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      carrier.connect(lp);
      lp.connect(shaper);
      shaper.connect(env);
      env.connect(dest);

      carrier.start(t0);
      fmMod.start(t0);
      wobLfo.start(t0);
      carrier.stop(tEnd + 0.04);
      fmMod.stop(tEnd + 0.04);
      wobLfo.stop(tEnd + 0.04);
      return true;
    }

    if (inst === "fm_slap") {
      const subHz = _clamp(baseHz * 0.5, 32.7, 660);
      const slapDur = _clamp(Math.max(dur + 0.14, 0.36), 0.22, 1.2);

      const carrier = ctx.createOscillator();
      carrier.type = "sine";
      carrier.frequency.setValueAtTime(subHz, t0);

      const mod = ctx.createOscillator();
      mod.type = "sine";
      mod.frequency.setValueAtTime(subHz * 2, t0);
      const modGain = ctx.createGain();
      modGain.gain.setValueAtTime(subHz * 5.2, t0);
      modGain.gain.exponentialRampToValueAtTime(Math.max(12, subHz * 0.25), t0 + 0.11);
      mod.connect(modGain);
      modGain.connect(carrier.frequency);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.58 * vel, t0 + 0.003);
      env.gain.exponentialRampToValueAtTime(0.24 * vel, t0 + 0.11);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + slapDur);

      carrier.connect(env);
      env.connect(dest);
      carrier.start(t0);
      mod.start(t0);
      carrier.stop(t0 + slapDur + 0.04);
      mod.stop(t0 + slapDur + 0.04);

      if (noiseBuf) {
        const pop = ctx.createBufferSource();
        pop.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(2400, t0);
        bp.Q.setValueAtTime(1.6, t0);
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(0.28 * vel, t0);
        pg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.018);
        pop.connect(bp);
        bp.connect(pg);
        pg.connect(dest);
        pop.start(t0);
        pop.stop(t0 + 0.024);
      }
      return true;
    }

    if (inst === "epiano") {
      const ringDur = _clamp(Math.max(dur + 0.45, 0.95), 0.35, 2.2);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.48 * vel, t0 + 0.005);
      env.gain.exponentialRampToValueAtTime(0.22 * vel, t0 + 0.26);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);

      const trem = ctx.createGain();
      trem.gain.setValueAtTime(0.86, t0);
      const tremLfo = ctx.createOscillator();
      tremLfo.type = "sine";
      tremLfo.frequency.setValueAtTime(4.5, t0);
      const tremDepth = ctx.createGain();
      tremDepth.gain.setValueAtTime(0.14, t0);
      tremLfo.connect(tremDepth);
      tremDepth.connect(trem.gain);

      env.connect(trem);
      trem.connect(dest);

      const body1 = ctx.createOscillator();
      body1.type = "sine";
      body1.frequency.setValueAtTime(baseHz, t0);
      const g1 = ctx.createGain(); g1.gain.setValueAtTime(0.70, t0);

      const body2 = ctx.createOscillator();
      body2.type = "sine";
      body2.frequency.setValueAtTime(Math.min(baseHz * 2, maxHz), t0);
      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.22, t0);
      g2.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur * 0.65);

      const tine = ctx.createOscillator();
      tine.type = "sine";
      tine.frequency.setValueAtTime(Math.min(baseHz * 7, maxHz), t0);
      const gTine = ctx.createGain();
      gTine.gain.setValueAtTime(0.24, t0);
      gTine.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);

      body1.connect(g1); g1.connect(env);
      body2.connect(g2); g2.connect(env);
      tine.connect(gTine); gTine.connect(env);

      body1.start(t0);
      body2.start(t0);
      tine.start(t0);
      tremLfo.start(t0);
      body1.stop(t0 + ringDur + 0.04);
      body2.stop(t0 + ringDur + 0.04);
      tine.stop(t0 + 0.20);
      tremLfo.stop(t0 + ringDur + 0.04);
      return true;
    }

    if (inst === "chiptune") {
      const rel = 0.028;
      const tEnd = t0 + dur + rel;

      const sq = ctx.createOscillator();
      sq.type = "square";
      sq.frequency.setValueAtTime(baseHz * 0.985, t0);
      sq.frequency.setValueAtTime(baseHz, t0 + 0.014);

      const vib = ctx.createOscillator();
      vib.type = "square";
      vib.frequency.setValueAtTime(12.0, t0);
      const vibG = ctx.createGain();
      vibG.gain.setValueAtTime(baseHz * 0.015, t0);
      vib.connect(vibG);
      vibG.connect(sq.frequency);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.32 * vel, t0 + 0.003);
      env.gain.setValueAtTime(0.28 * vel, t0 + dur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      sq.connect(env);
      env.connect(dest);
      sq.start(t0);
      vib.start(t0);
      sq.stop(tEnd + 0.02);
      vib.stop(tEnd + 0.02);
      return true;
    }

    if (inst === "dist_guitar") {
      const bodyDur = Math.max(dur, 0.10);
      const rel = Math.min(0.15, Math.max(0.06, dur * 0.55));
      const tEnd = t0 + bodyDur + rel;

      const mix = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      shaper.curve = _getDistortionCurve(11.0, true);
      shaper.oversample = "2x";

      const cabBp = ctx.createBiquadFilter();
      cabBp.type = "bandpass";
      cabBp.frequency.setValueAtTime(950, t0);
      cabBp.Q.setValueAtTime(1.4, t0);

      const cabLp = ctx.createBiquadFilter();
      cabLp.type = "lowpass";
      cabLp.frequency.setValueAtTime(2800, t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.004);
      env.gain.setValueAtTime(0.38 * vel, t0 + bodyDur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      mix.connect(shaper);
      shaper.connect(cabBp);
      cabBp.connect(cabLp);
      cabLp.connect(env);
      env.connect(dest);

      const saw = ctx.createOscillator();
      saw.type = "sawtooth";
      saw.frequency.setValueAtTime(baseHz, t0);
      const sq = ctx.createOscillator();
      sq.type = "square";
      sq.frequency.setValueAtTime(baseHz, t0);
      sq.detune.setValueAtTime(4.0, t0);

      const gSaw = ctx.createGain(); gSaw.gain.setValueAtTime(0.58, t0);
      const gSq = ctx.createGain(); gSq.gain.setValueAtTime(0.42, t0);
      saw.connect(gSaw);
      sq.connect(gSq);
      gSaw.connect(mix);
      gSq.connect(mix);

      saw.start(t0);
      sq.start(t0);
      saw.stop(tEnd + 0.04);
      sq.stop(tEnd + 0.04);

      if (noiseBuf) {
        const pick = ctx.createBufferSource();
        pick.buffer = noiseBuf;
        const pBp = ctx.createBiquadFilter();
        pBp.type = "bandpass";
        pBp.frequency.setValueAtTime(2600, t0);
        pBp.Q.setValueAtTime(1.5, t0);
        const pG = ctx.createGain();
        pG.gain.setValueAtTime(0.24 * vel, t0);
        pG.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.016);
        pick.connect(pBp);
        pBp.connect(pG);
        pG.connect(dest);
        pick.start(t0);
        pick.stop(t0 + 0.022);
      }
      return true;
    }

    if (inst === "sleigh_bells") {
      const shimmerDur = _clamp(Math.max(dur * 0.85, 0.26), 0.18, 0.65);
      const pitchScale = _clamp(Math.pow(baseHz / 440, 0.16), 0.82, 1.24);
      const bellBus = ctx.createGain();
      bellBus.gain.setValueAtTime(0.0001, t0);
      bellBus.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.008);
      bellBus.gain.exponentialRampToValueAtTime(0.0001, t0 + shimmerDur);
      bellBus.connect(dest);

      [
        { f: 3200, g: 0.42, d: shimmerDur },
        { f: 4650, g: 0.34, d: shimmerDur * 0.88 },
        { f: 6180, g: 0.28, d: shimmerDur * 0.76 },
        { f: 7840, g: 0.22, d: shimmerDur * 0.65 },
      ].forEach((p, idx) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(Math.min(p.f * pitchScale, maxHz), t0);
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(p.g, t0 + idx * 0.004);
        pg.gain.exponentialRampToValueAtTime(0.0001, t0 + p.d);
        osc.connect(pg);
        pg.connect(bellBus);
        osc.start(t0 + idx * 0.004);
        osc.stop(t0 + p.d + 0.03);
      });

      if (noiseBuf) {
        const rattle = ctx.createBufferSource();
        rattle.buffer = noiseBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(Math.min(7500, maxHz), t0);
        hp.Q.setValueAtTime(1.1, t0);
        const rg = ctx.createGain();
        rg.gain.setValueAtTime(0.0001, t0);
        rg.gain.linearRampToValueAtTime(0.32 * vel, t0 + 0.006);
        rg.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.min(0.16, shimmerDur * 0.7));
        rattle.connect(hp);
        hp.connect(rg);
        rg.connect(dest);
        rattle.start(t0);
        rattle.stop(t0 + Math.min(0.18, shimmerDur * 0.75));
      }
      return true;
    }

    if (inst === "celesta") {
      const celHz = _clamp(baseHz * 2.0, 130, maxHz * 0.48);
      const ringDur = _clamp(Math.max(dur * 1.5, 1.35), 0.45, 2.4);
      const noteBus = ctx.createGain();
      noteBus.gain.setValueAtTime(0.0001, t0);
      noteBus.gain.linearRampToValueAtTime(0.46 * vel, t0 + 0.004);
      noteBus.gain.exponentialRampToValueAtTime(0.18 * vel, t0 + 0.28);
      noteBus.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);
      noteBus.connect(dest);

      const fund = ctx.createOscillator();
      fund.type = "sine";
      fund.frequency.setValueAtTime(celHz, t0);
      const gFund = ctx.createGain(); gFund.gain.setValueAtTime(0.76, t0);

      const bodyTri = ctx.createOscillator();
      bodyTri.type = "triangle";
      bodyTri.frequency.setValueAtTime(celHz, t0);
      const gTri = ctx.createGain();
      gTri.gain.setValueAtTime(0.22, t0);
      gTri.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur * 0.6);

      const sparkle = ctx.createOscillator();
      sparkle.type = "sine";
      sparkle.frequency.setValueAtTime(Math.min(celHz * 3.98, maxHz), t0);
      const gSpk = ctx.createGain();
      gSpk.gain.setValueAtTime(0.24, t0);
      gSpk.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.min(0.32, ringDur * 0.45));

      fund.connect(gFund); gFund.connect(noteBus);
      bodyTri.connect(gTri); gTri.connect(noteBus);
      sparkle.connect(gSpk); gSpk.connect(noteBus);

      fund.start(t0);
      bodyTri.start(t0);
      sparkle.start(t0);
      fund.stop(t0 + ringDur + 0.04);
      bodyTri.stop(t0 + ringDur + 0.04);
      sparkle.stop(t0 + Math.min(0.36, ringDur * 0.5));

      if (noiseBuf) {
        const felt = ctx.createBufferSource();
        felt.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(Math.min(3600, maxHz), t0);
        bp.Q.setValueAtTime(2.2, t0);
        const fg = ctx.createGain();
        fg.gain.setValueAtTime(0.11 * vel, t0);
        fg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.015);
        felt.connect(bp);
        bp.connect(fg);
        fg.connect(dest);
        felt.start(t0);
        felt.stop(t0 + 0.022);
      }
      return true;
    }

    if (inst === "music_box") {
      const boxHz = _clamp(baseHz * 2.0, 130, maxHz * 0.42);
      const ringDur = _clamp(Math.max(dur * 1.4, 1.25), 0.40, 2.2);
      const noteBus = ctx.createGain();
      noteBus.gain.setValueAtTime(0.0001, t0);
      noteBus.gain.linearRampToValueAtTime(0.44 * vel, t0 + 0.002);
      noteBus.gain.exponentialRampToValueAtTime(0.16 * vel, t0 + 0.24);
      noteBus.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);
      noteBus.connect(dest);

      [
        { mul: 1.0, g: 0.78, stop: ringDur },
        { mul: 2.756, g: 0.26, stop: ringDur * 0.55 },
        { mul: 5.404, g: 0.14, stop: Math.min(0.22, ringDur * 0.25) },
      ].forEach((p) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(Math.min(boxHz * p.mul, maxHz), t0);
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(p.g, t0);
        pg.gain.exponentialRampToValueAtTime(0.0001, t0 + p.stop);
        osc.connect(pg);
        pg.connect(noteBus);
        osc.start(t0);
        osc.stop(t0 + p.stop + 0.03);
      });
      return true;
    }

    if (inst === "church_organ") {
      const atk = Math.min(0.055, dur * 0.25);
      const rel = Math.min(0.28, Math.max(0.09, dur * 0.60));
      const tEnd = t0 + dur + rel;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.42 * vel, t0 + atk);
      env.gain.setValueAtTime(0.38 * vel, t0 + dur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const warmLp = ctx.createBiquadFilter();
      warmLp.type = "lowpass";
      warmLp.frequency.setValueAtTime(Math.min(5200, maxHz), t0);
      warmLp.Q.setValueAtTime(0.7, t0);
      env.connect(warmLp);
      warmLp.connect(dest);

      [
        { mul: 0.5, type: "sine", gain: 0.34, det: 0 },
        { mul: 1.0, type: "triangle", gain: 0.42, det: -4.5 },
        { mul: 1.0, type: "triangle", gain: 0.42, det: 4.5 },
        { mul: 2.0, type: "sine", gain: 0.28, det: 2.0 },
        { mul: 3.0, type: "sine", gain: 0.16, det: -2.0 },
        { mul: 4.0, type: "sine", gain: 0.12, det: 3.5 },
      ].forEach((p) => {
        const osc = ctx.createOscillator();
        osc.type = p.type;
        osc.frequency.setValueAtTime(_clamp(baseHz * p.mul, 32.7, maxHz), t0);
        osc.detune.setValueAtTime(p.det, t0);
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(p.gain, t0);
        osc.connect(pg);
        pg.connect(env);
        osc.start(t0);
        osc.stop(tEnd + 0.04);
      });
      return true;
    }

    if (inst === "tubular_bells") {
      const ringDur = _clamp(Math.max(dur * 2.2, 2.4), 1.1, 4.2);
      const bellBus = ctx.createGain();
      bellBus.gain.setValueAtTime(0.0001, t0);
      bellBus.gain.linearRampToValueAtTime(0.48 * vel, t0 + 0.004);
      bellBus.gain.exponentialRampToValueAtTime(0.22 * vel, t0 + 0.55);
      bellBus.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);
      bellBus.connect(dest);

      [
        { mul: 1.0, g: 0.62, stop: ringDur, det: 0 },
        { mul: 2.0, g: 0.36, stop: ringDur * 0.82, det: 3.0 },
        { mul: 2.756, g: 0.26, stop: ringDur * 0.62, det: -4.0 },
        { mul: 4.07, g: 0.16, stop: ringDur * 0.42, det: 5.5 },
      ].forEach((p) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(Math.min(baseHz * p.mul, maxHz), t0);
        osc.detune.setValueAtTime(p.det, t0);
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(p.g, t0);
        pg.gain.exponentialRampToValueAtTime(0.0001, t0 + p.stop);
        osc.connect(pg);
        pg.connect(bellBus);
        osc.start(t0);
        osc.stop(t0 + p.stop + 0.04);
      });

      if (noiseBuf) {
        const clap = ctx.createBufferSource();
        clap.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(_clamp(baseHz * 3.8, 1200, 4800), t0);
        bp.Q.setValueAtTime(2.6, t0);
        const cg = ctx.createGain();
        cg.gain.setValueAtTime(0.22 * vel, t0);
        cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.024);
        clap.connect(bp);
        bp.connect(cg);
        cg.connect(dest);
        clap.start(t0);
        clap.stop(t0 + 0.032);
      }
      return true;
    }

    if (inst === "warm_strings") {
      const atk = Math.min(0.085, dur * 0.32);
      const bodyDur = Math.max(dur, 0.10);
      const rel = Math.min(0.36, Math.max(0.12, dur * 0.72));
      const tEnd = t0 + bodyDur + rel;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.42 * vel, t0 + atk);
      env.gain.setValueAtTime(0.38 * vel, t0 + bodyDur);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.setValueAtTime(0.9, t0);
      lp.frequency.setValueAtTime(Math.max(420, baseHz * 2.2), t0);
      lp.frequency.linearRampToValueAtTime(Math.min(3400, baseHz * 5.2 + 800), t0 + atk + Math.min(0.12, bodyDur * 0.4));
      lp.frequency.exponentialRampToValueAtTime(Math.max(380, baseHz * 1.9), tEnd);

      const shelf = ctx.createBiquadFilter();
      shelf.type = "lowshelf";
      shelf.frequency.setValueAtTime(260, t0);
      shelf.gain.setValueAtTime(3.5, t0);

      env.connect(lp);
      lp.connect(shelf);
      shelf.connect(dest);

      const vib = ctx.createOscillator();
      vib.type = "sine";
      vib.frequency.setValueAtTime(5.2, t0);
      const vibG = ctx.createGain();
      vibG.gain.setValueAtTime(baseHz * 0.006, t0);
      vib.connect(vibG);

      [
        { mul: 1.0, type: "sawtooth", det: -9, g: 0.28 },
        { mul: 1.0, type: "sawtooth", det: 9, g: 0.28 },
        { mul: 0.5, type: "sawtooth", det: -5, g: 0.24 },
        { mul: 0.5, type: "triangle", det: 5, g: 0.24 },
      ].forEach((v) => {
        const osc = ctx.createOscillator();
        osc.type = v.type;
        osc.frequency.setValueAtTime(_clamp(baseHz * v.mul, 32.7, maxHz), t0);
        osc.detune.setValueAtTime(v.det, t0);
        vibG.connect(osc.frequency);
        const og = ctx.createGain();
        og.gain.setValueAtTime(v.g, t0);
        osc.connect(og);
        og.connect(env);
        osc.start(t0);
        osc.stop(tEnd + 0.04);
      });
      vib.start(t0);
      vib.stop(tEnd + 0.04);
      return true;
    }

    return false;
  }

  const PrismAudioSynths = {
    mutePool,
    buildThereminPool,
    buildViolinPool,
    buildTrumpetPool,
    buildPadPool,
    triggerHandpanNote,
    triggerMarimbaNote,
    triggerLaserArpPluck,
    triggerPianoNote,
    triggerHarpNote,
    triggerScheduledNote,
  };

  global.PrismAudioSynths = PrismAudioSynths;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismAudioSynths;
  }
})(typeof window !== "undefined" ? window : globalThis);
