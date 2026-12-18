/* PRISM Studio Tab 5 — Live 2D Ultrasonic Stage View
 * 60 FPS interactive ultrasonic stage canvas with pauseable rAF lifecycle,
 * pointer gesture capture, critically-damped baton marker, and beat/REC HUD.
 */
(function (global) {
  "use strict";

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function getCatalog() {
    return global.PrismCatalog || {};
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

  function midiToHz(midi) {
    const cat = getCatalog();
    if (typeof cat.midiToHz === "function") return cat.midiToHz(midi);
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function midiToName(midi) {
    const cat = getCatalog();
    if (typeof cat.midiToName === "function") return cat.midiToName(midi);
    const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    const m = clamp(Math.round(midi), 0, 127);
    return names[m % 12] + (Math.floor(m / 12) - 1);
  }

  function getInstrumentLabel(instId) {
    const cat = getCatalog();
    if (cat.INSTRUMENT_BY_ID && cat.INSTRUMENT_BY_ID[instId]) {
      return cat.INSTRUMENT_BY_ID[instId].label;
    }
    if (Array.isArray(cat.INSTRUMENTS)) {
      const found = cat.INSTRUMENTS.find((x) => x.id === instId);
      if (found) return found.label;
    }
    return String(instId || "HANDPAN").toUpperCase();
  }

  class PrismLoopStageView {
    constructor({
      canvas,
      getState,
      getSlots,
      getSelectedSlot,
      getLiveSensor,
      getStageContext,
      onPointerNote,
      onPointerStateChange,
    }) {
      this.canvas = canvas || null;
      this.getState = getState || (() => ({}));
      this.getSlots = getSlots || (() => []);
      this.getSelectedSlot = getSelectedSlot || (() => null);
      this.getLiveSensor = getLiveSensor || (() => ({ active: false, midi: null, note: "STANDBY", vel: 0, zMm: 0, x: 0.5 }));
      this.getStageContext = getStageContext || (() => ({
        playMode: "air_keys",
        scaleMidis: [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79],
        isLiveHw: false,
        hwPlay: null,
      }));
      this.onPointerNote = onPointerNote || (() => {});
      this.onPointerStateChange = onPointerStateChange || (() => {});

      this.active = false;
      this.pointerActive = false;
      this.pointerX = 0.5;
      this.pointerZ = 190;
      this.dispX = 0.5;
      this.dispY = 0.5;
      this.velX = 0;
      this.velY = 0;
      this.trail = [];
      this._rafId = null;
      this._lastFrameTs = performance.now();
      this._lastStepPulseMs = 0;

      this._bindPointerEvents();
    }

    _bindPointerEvents() {
      const cv = this.canvas;
      if (!cv) return;

      const updateFromPointer = (evt, isStart) => {
        const rect = cv.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = clamp((evt.clientX - rect.left) / rect.width, 0.02, 0.98);
        const ny = clamp((evt.clientY - rect.top) / rect.height, 0.08, 0.90);
        const zMm = normYToZ(ny);
        const { zMinMm, zMaxMm } = getSensorConstants();
        const vel = clamp(1.0 - ((zMm - zMinMm) / (zMaxMm - zMinMm)) * 0.72, 0.25, 1.0);

        const ctxInfo = this.getStageContext() || {};
        const scaleMidis = Array.isArray(ctxInfo.scaleMidis) && ctxInfo.scaleMidis.length
          ? ctxInfo.scaleMidis
          : [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79];
        let midi;
        if (ctxInfo.playMode === "air_keys") {
          const zoneIdx = clamp(Math.floor(nx * 6), 0, Math.min(5, scaleMidis.length - 1));
          midi = scaleMidis[zoneIdx];
        } else {
          const idx = clamp(Math.floor(nx * scaleMidis.length), 0, scaleMidis.length - 1);
          midi = scaleMidis[idx];
        }

        const prevSensor = this.getLiveSensor() || {};
        const prevMidi = prevSensor.active ? prevSensor.midi : null;
        this.pointerX = nx;
        this.pointerZ = zMm;

        this.onPointerNote({
          active: true,
          midi,
          note: midiToName(midi),
          vel,
          zMm,
          x: nx,
          isStart,
          changed: isStart || midi !== prevMidi,
        });
      };

      cv.addEventListener("pointerdown", (e) => {
        if (!this.active) return;
        this.pointerActive = true;
        this.onPointerStateChange(true);
        try {
          if (cv.setPointerCapture) cv.setPointerCapture(e.pointerId);
        } catch (_) {}
        updateFromPointer(e, true);
      });

      cv.addEventListener("pointermove", (e) => {
        if (!this.pointerActive) return;
        updateFromPointer(e, false);
      });

      const releaseStage = (e) => {
        if (!this.pointerActive) return;
        this.pointerActive = false;
        this.onPointerStateChange(false);
        this.onPointerNote({ active: false, midi: null, isStart: false, changed: true });
        if (cv.releasePointerCapture && e && e.pointerId !== undefined) {
          try {
            cv.releasePointerCapture(e.pointerId);
          } catch (_) {}
        }
      };

      cv.addEventListener("pointerup", releaseStage);
      cv.addEventListener("pointercancel", releaseStage);
      cv.addEventListener("pointerleave", (e) => {
        if (e.buttons === 0 && this.pointerActive) {
          releaseStage(e);
        }
      });
    }

    isPointerActive() {
      return this.pointerActive;
    }

    clearTrail() {
      this.trail = [];
    }

    notifyStepPulse(now) {
      this._lastStepPulseMs = typeof now === "number" ? now : performance.now();
    }

    setActive(flag) {
      const next = Boolean(flag);
      if (next === this.active) {
        if (next && this._rafId === null) this._startRaf();
        return;
      }
      this.active = next;
      if (next) {
        this._startRaf();
      } else {
        this._stopRaf();
        if (this.pointerActive) {
          this.pointerActive = false;
          this.onPointerStateChange(false);
        }
      }
    }

    start() {
      this.setActive(true);
    }

    stop() {
      this.setActive(false);
    }

    _startRaf() {
      if (this._rafId !== null || !this.canvas) return;
      this._lastFrameTs = performance.now();
      const tick = (now) => {
        if (!this.active) {
          this._rafId = null;
          return;
        }
        const dt = clamp((now - this._lastFrameTs) / 1000, 0.001, 0.05);
        this._lastFrameTs = now;
        this.draw(now, dt);
        this._rafId = requestAnimationFrame(tick);
      };
      this._rafId = requestAnimationFrame(tick);
    }

    _stopRaf() {
      if (this._rafId !== null) {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
    }

    syncSize() {
      const canvas = this.canvas;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return null;
      const w = Math.floor(rect.width);
      const h = Math.floor(rect.height);
      const dpr = Math.min(global.devicePixelRatio || 1, 2);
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

    draw(now, dt) {
      const view = this.syncSize();
      if (!view) return;
      const { ctx, w, h } = view;

      const slots = this.getSlots() || [];
      const slot = this.getSelectedSlot() || slots[0] || { slotIndex: 0, instrument: "handpan" };
      const st = this.getState() || {};
      const liveSensor = this.getLiveSensor() || {};
      const stageCtx = this.getStageContext() || {};
      const playMode = stageCtx.playMode === "trajectory" ? "trajectory" : "air_keys";
      const isLiveHw = Boolean(stageCtx.isLiveHw);
      const hwPlay = stageCtx.hwPlay || null;
      const scaleMidis = Array.isArray(stageCtx.scaleMidis) && stageCtx.scaleMidis.length
        ? stageCtx.scaleMidis
        : [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79];
      const { sensorXMm, arraySpanMm } = getSensorConstants();

      // Determine active hand/baton telemetry
      const active = Boolean(this.pointerActive || liveSensor.active);
      const liveXNum = Number(liveSensor.x);
      const handX = this.pointerActive
        ? this.pointerX
        : clamp(Number.isFinite(liveXNum) ? liveXNum : 0.5, 0.0, 1.0);
      const handZ = this.pointerActive
        ? this.pointerZ
        : liveSensor.zMm > 0
        ? liveSensor.zMm
        : 200;

      // Critically-damped spring interpolation for smooth hand/baton marker
      const targetX =
        !this.pointerActive && playMode === "trajectory"
          ? 0.08 + clamp(handX, 0, 1) * 0.84
          : clamp(handX, 0.02, 0.98);
      const targetY = zToNormY(handZ);
      const omega = 22.0;
      const dx = this.dispX - targetX;
      const dy = this.dispY - targetY;
      const ax = -omega * omega * dx - 2 * omega * this.velX;
      const ay = -omega * omega * dy - 2 * omega * this.velY;
      this.velX += ax * dt;
      this.velY += ay * dt;
      this.dispX = clamp(this.dispX + this.velX * dt, 0.01, 0.99);
      this.dispY = clamp(this.dispY + this.velY * dt, 0.05, 0.94);

      if (active) {
        this.trail.push({ x: this.dispX, y: this.dispY, life: 1.0 });
        if (this.trail.length > 28) this.trail.shift();
      }
      for (let i = this.trail.length - 1; i >= 0; i--) {
        this.trail[i].life -= dt * 2.4;
        if (this.trail[i].life <= 0) this.trail.splice(i, 1);
      }

      // Compute 6-channel ultrasonic ranges
      let rangesMm;
      if (!this.pointerActive && isLiveHw && hwPlay && Array.isArray(hwPlay.ranges_mm) && hwPlay.ranges_mm.length === 6) {
        rangesMm = hwPlay.ranges_mm;
      } else {
        rangesMm = [];
        for (let i = 0; i < 6; i++) {
          const cxNorm =
            playMode === "air_keys"
              ? (i + 0.5) / 6
              : 0.08 + (sensorXMm[i] / arraySpanMm) * 0.84;
          const distX = Math.abs(handX - cxNorm);
          if (active && distX < 0.28) {
            const influence = Math.exp(-(distX * distX) / 0.018);
            rangesMm.push(clamp(Math.round(handZ + (1 - influence) * 190), 50, 420));
          } else {
            rangesMm.push(420);
          }
        }
      }

      // 1. Dark architectural stage backdrop
      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, "#0b0e14");
      bgGrad.addColorStop(0.55, "#101622");
      bgGrad.addColorStop(1, "#0d121b");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      const spotGrad = ctx.createRadialGradient(w * 0.5, h * 0.12, 10, w * 0.5, h * 0.45, Math.max(w, h) * 0.65);
      spotGrad.addColorStop(0, "rgba(240, 180, 41, 0.07)");
      spotGrad.addColorStop(0.6, "rgba(240, 180, 41, 0.02)");
      spotGrad.addColorStop(1, "rgba(11, 14, 20, 0)");
      ctx.fillStyle = spotGrad;
      ctx.fillRect(0, 0, w, h);

      // 2. Horizontal Z-height engineering grid (400..100 mm)
      ctx.strokeStyle = "rgba(38, 48, 66, 0.65)";
      ctx.lineWidth = 1;
      const zMarks = [400, 300, 200, 100];
      ctx.font = '10px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      zMarks.forEach((z) => {
        const y = zToNormY(z) * h;
        ctx.beginPath();
        ctx.moveTo(42, y);
        ctx.lineTo(w - 10, y);
        ctx.stroke();
        ctx.fillStyle = "#64748b";
        ctx.fillText(z + "mm", 6, y);
      });

      const sensorBaseY = h - 22;

      // 3. Mode-specific pitch reference overlay (Air Keys 6 zones OR Trajectory lines)
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      if (playMode === "air_keys") {
        const activeZone = active ? clamp(Math.floor(handX * 6), 0, 5) : -1;
        const zoneW = w / 6;
        for (let i = 0; i < 6; i++) {
          const zx = i * zoneW;
          const isHit = i === activeZone;
          ctx.fillStyle = isHit ? "rgba(240, 180, 41, 0.14)" : "rgba(17, 22, 32, 0.22)";
          ctx.fillRect(zx + 2, 26, zoneW - 4, sensorBaseY - 28);
          ctx.strokeStyle = isHit ? "rgba(240, 180, 41, 0.72)" : "rgba(38, 48, 66, 0.55)";
          ctx.lineWidth = isHit ? 1.5 : 1;
          ctx.strokeRect(zx + 2, 26, zoneW - 4, sensorBaseY - 28);

          ctx.fillStyle = isHit ? "#f0b429" : "#94a3b8";
          ctx.font = 'bold 11px "JetBrains Mono", Consolas, monospace';
          ctx.fillText(midiToName(scaleMidis[i]), zx + zoneW * 0.5, 29);
        }
      } else {
        const refIndices = [0, 3, 6, 9, 11];
        refIndices.forEach((idx) => {
          const rx = (0.06 + (idx / 11) * 0.88) * w;
          ctx.strokeStyle = "rgba(38, 48, 66, 0.55)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(rx, 26);
          ctx.lineTo(rx, sensorBaseY);
          ctx.stroke();
          ctx.fillStyle = "#94a3b8";
          ctx.font = '10px "JetBrains Mono", Consolas, monospace';
          ctx.fillText(midiToName(scaleMidis[idx]), rx, 28);
        });
      }

      // 4. 6 Real Physical Ultrasonic Beam Cones
      for (let i = 0; i < 6; i++) {
        const cx =
          playMode === "air_keys"
            ? ((i + 0.5) / 6) * w
            : (0.08 + (sensorXMm[i] / arraySpanMm) * 0.84) * w;
        const dMm = rangesMm[i] || 0;
        const valid = dMm > 20 && dMm < 410;
        const hitY = valid ? zToNormY(dMm) * h : h * 0.16;
        const halfBase = Math.max(7, (w / 6) * 0.09);
        const halfTop = Math.max(18, (w / 6) * 0.30);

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

        if (valid) {
          ctx.strokeStyle = "rgba(240, 180, 41, 0.72)";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cx - 16, hitY);
          ctx.lineTo(cx + 16, hitY);
          ctx.stroke();
        }

        const pillW = Math.min(64, Math.max(50, w / 6 - 10));
        ctx.fillStyle = valid ? "#171e2c" : "#111620";
        ctx.strokeStyle = valid ? "#38bdf8" : "#263042";
        ctx.lineWidth = 1;
        ctx.fillRect(cx - pillW * 0.5, sensorBaseY + 2, pillW, 17);
        ctx.strokeRect(cx - pillW * 0.5, sensorBaseY + 2, pillW, 17);

        ctx.fillStyle = valid ? "#cbd5e1" : "#64748b";
        ctx.font = '9.5px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const dText = dMm > 0 && dMm < 415 ? `C${i + 1} ${Math.round(dMm)}` : `C${i + 1} ---`;
        ctx.fillText(dText, cx, sensorBaseY + 10.5);
      }

      // Continuous MAP-GN X diamond indicator when live hardware is active in air_keys mode
      if (playMode === "air_keys" && isLiveHw && hwPlay && hwPlay.hands > 0) {
        const mx = (0.08 + clamp(hwPlay.x, 0, 1) * 0.84) * w;
        const my = zToNormY(hwPlay.z_mm || 200) * h;
        const r = 6.5;
        ctx.save();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(mx, 26);
        ctx.lineTo(mx, sensorBaseY);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = "rgba(56, 189, 248, 0.24)";
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 1.5;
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

      // 5. Smooth Fading 2D Trajectory Trail + Hand/Baton Reticle
      if (this.trail.length > 1) {
        ctx.save();
        ctx.lineCap = "round";
        for (let i = 1; i < this.trail.length; i++) {
          const p0 = this.trail[i - 1];
          const p1 = this.trail[i];
          const alpha = clamp(p1.life * 0.72, 0, 0.72);
          ctx.strokeStyle = `rgba(240, 180, 41, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.4 + p1.life * 2.8;
          ctx.beginPath();
          ctx.moveTo(p0.x * w, p0.y * h);
          ctx.lineTo(p1.x * w, p1.y * h);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (active) {
        const px = this.dispX * w;
        const py = this.dispY * h;
        ctx.save();
        ctx.strokeStyle = "rgba(240, 180, 41, 0.32)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(px, 26);
        ctx.lineTo(px, sensorBaseY);
        ctx.moveTo(42, py);
        ctx.lineTo(w - 10, py);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = "#f0b429";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, py, 12, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = "#f0b429";
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.fill();

        const noteTxt = liveSensor.note || "---";
        const hzTxt = liveSensor.midi != null ? Math.round(midiToHz(liveSensor.midi)) + "Hz" : "";
        const tag = `${noteTxt} · ${hzTxt} · ${Math.round(handZ)}mm`;
        ctx.font = 'bold 10px "JetBrains Mono", Consolas, monospace';
        const tw = ctx.measureText(tag).width + 12;
        const bx = clamp(px + 15, 46, w - tw - 8);
        const by = clamp(py - 24, 28, sensorBaseY - 24);
        ctx.fillStyle = "rgba(17, 22, 32, 0.92)";
        ctx.strokeStyle = "#f0b429";
        ctx.lineWidth = 1;
        ctx.fillRect(bx, by, tw, 20);
        ctx.strokeRect(bx, by, tw, 20);
        ctx.fillStyle = "#f1f5f9";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(tag, bx + 6, by + 10);
        ctx.restore();
      } else {
        ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
        ctx.font = '11px Pretendard, "Malgun Gothic", sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const bpmNum = Math.round(Number(st.bpm) || 96);
        const rLbl = stageCtx.rhythmLabel || (slot && slot.quantize) || "1/8";
        const syncDesc = stageCtx.liveRhythmSync === false
          ? "FREE 자유연주"
          : `${bpmNum} BPM · ${rLbl} 리듬 동기화 ON`;
        const hint = isLiveHw
          ? `${syncDesc} · 초음파 센서 위 손을 대면 박자 맞춰 연주 · PLAY LOOP=비트 합주 / REC=녹음`
          : `${syncDesc} · 무대를 누르고 있으면 박자 맞춰 연주 · PLAY LOOP=비트 합주 / REC=녹음`;
        ctx.fillText(hint, w * 0.5, h * 0.52);
      }

      // 6. Top-Left Active Slot Badge
      const instName = getInstrumentLabel(slot.instrument);
      const baseNote = active && liveSensor.note ? liveSensor.note : midiToName(scaleMidis[0]);
      const rBadge = stageCtx.liveRhythmSync === false ? "FREE" : (stageCtx.rhythmLabel || slot.quantize || "1/8");
      const slotBadgeText = `SLOT ${slot.slotIndex + 1} · ${instName} · ${rBadge} · ${baseNote}`;
      ctx.save();
      ctx.font = 'bold 10px "JetBrains Mono", Consolas, monospace';
      const sbW = ctx.measureText(slotBadgeText).width + 14;
      ctx.fillStyle = "rgba(11, 14, 20, 0.90)";
      ctx.strokeStyle = "#f0b429";
      ctx.lineWidth = 1;
      ctx.fillRect(8, 4, sbW, 19);
      ctx.strokeRect(8, 4, sbW, 19);
      ctx.fillStyle = "#f0b429";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(slotBadgeText, 15, 13.5);
      ctx.restore();

      // 7. Recording / Armed / Overdub Border Highlight & Center-Top Status Pill
      const anyRecSlot = slots.find((s) => s.recState === "RECORDING" || s.recState === "OVERDUBBING");
      const anyArmedSlot = slots.find((s) => s.recState === "ARMED");
      let recBanner = null;
      let borderCol = null;
      if (st.isCountingIn && st.countInBeatsLeft > 0) {
        recBanner = `ARMED (COUNT-IN ${st.countInBeatsLeft})`;
        borderCol = "#f59e0b";
      } else if (anyRecSlot) {
        recBanner =
          anyRecSlot.recState === "OVERDUBBING"
            ? `OVERDUB · S${anyRecSlot.slotIndex + 1}`
            : `REC (BEAT-QUANTIZED) · S${anyRecSlot.slotIndex + 1}`;
        borderCol = "#ef4444";
      } else if (anyArmedSlot) {
        recBanner = `ARMED (COUNT-IN) · S${anyArmedSlot.slotIndex + 1}`;
        borderCol = "#f59e0b";
      }

      if (borderCol) {
        ctx.save();
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
        ctx.font = 'bold 10px "JetBrains Mono", Consolas, monospace';
        const rw = ctx.measureText(recBanner).width + 14;
        const rx = clamp(sbW + 14, 12, Math.max(12, w - 210 - rw));
        ctx.fillStyle = borderCol === "#ef4444" ? "rgba(239, 68, 68, 0.22)" : "rgba(245, 158, 11, 0.22)";
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1;
        ctx.fillRect(rx, 4, rw, 19);
        ctx.strokeRect(rx, 4, rw, 19);
        ctx.fillStyle = borderCol === "#ef4444" ? "#fca5a5" : "#fcd34d";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(recBanner, rx + 7, 13.5);
        ctx.restore();
      }

      // 8. Top-Right 3/4 or 4/4 Beat Transport / Live Rehearsal Pulse Strip
      const spb = st.stepsPerBar || 16;
      const bpb = st.beatsPerBar || Math.round(spb / 4);
      const gs = st.globalStep16 || 0;
      const rehearsalOn = !st.playing && Boolean(stageCtx.rehearsalActive);
      const beatActive = Boolean(st.playing || rehearsalOn);
      const curBeat = st.playing
        ? Math.floor((gs % spb) / 4)
        : rehearsalOn
        ? clamp(Number(stageCtx.rehearsalBeat) || 0, 0, bpb - 1)
        : 0;
      const bpmDisp = Math.round(Number(st.bpm) || 96);
      const curBar = String(Math.floor(gs / spb) + 1).padStart(2, "0");
      const curStep = String((gs % spb) + 1).padStart(2, "0");
      const pulse = beatActive ? clamp(1 - (now - this._lastStepPulseMs) / 220, 0, 1) : 0;

      const rightLabel = st.playing
        ? `${bpmDisp} BPM · B${curBar}:${curStep}`
        : `${bpmDisp} BPM · ${rBadge}`;
      ctx.save();
      ctx.font = '9.5px "JetBrains Mono", Consolas, monospace';
      const rightLabelW = ctx.measureText(rightLabel).width;
      const dotsSpan = bpb * 17 + 10;
      const boxW = Math.max(196, Math.ceil(dotsSpan + rightLabelW + 18));
      const boxH = 19;
      const bx = w - boxW - 8;
      const by = 4;
      ctx.fillStyle = "rgba(11, 14, 20, 0.90)";
      ctx.strokeStyle =
        beatActive && curBeat === 0 && pulse > 0.25
          ? `rgba(240, 180, 41, ${(0.45 + pulse * 0.5).toFixed(2)})`
          : "#37455e";
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx, by, boxW, boxH);

      ctx.font = 'bold 10px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let b = 0; b < bpb; b++) {
        const dotX = bx + 12 + b * 17;
        const dotY = by + boxH * 0.5;
        const isCur = beatActive && b === curBeat;
        if (isCur) {
          const rgb = b === 0 ? "240, 180, 41" : "56, 189, 248";
          ctx.fillStyle = `rgba(${rgb}, ${(0.22 + pulse * 0.30).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(dotX, dotY, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = b === 0 ? "#f0b429" : "#38bdf8";
        } else {
          ctx.fillStyle = "#64748b";
        }
        ctx.fillText(String(b + 1), dotX, dotY + 0.5);
        if (b < bpb - 1) {
          ctx.fillStyle = "#475569";
          ctx.fillText("·", dotX + 8.5, dotY + 0.5);
        }
      }

      ctx.fillStyle = beatActive ? "#cbd5e1" : "#94a3b8";
      ctx.font = '9.5px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = "right";
      ctx.fillText(rightLabel, bx + boxW - 6, by + boxH * 0.5 + 0.5);
      ctx.restore();
    }
  }

  global.PrismLoopStageView = PrismLoopStageView;
})(typeof window !== "undefined" ? window : globalThis);
