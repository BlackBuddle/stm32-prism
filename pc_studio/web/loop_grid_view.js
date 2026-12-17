/* PRISM Studio Tab 5 — Step-Grid Editor Subview
 * Renders variable-length step matrix (customSteps 4..128), sustain tails (gateSteps 1..16),
 * bar tabs, scale pitch ladder (with rootPc support), playhead highlight, and pointer drag painting.
 */
(function (global) {
  "use strict";

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function getCatalog() {
    return global.PrismCatalog || {};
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
    return String(instId || "handpan");
  }

  class PrismLoopGridView {
    constructor({
      gridEl,
      barTabsEl,
      gridLenSelectEl,
      editorTitleEl,
      getState,
      getSelectedSlot,
      getSelectedBar,
      getEditorView,
      getScale,
      onToggleCell,
      onSelectBar,
    }) {
      this.gridEl = gridEl || null;
      this.barTabsEl = barTabsEl || null;
      this.gridLenSelectEl = gridLenSelectEl || null;
      this.editorTitleEl = editorTitleEl || null;
      this.getState = getState || (() => ({}));
      this.getSelectedSlot = getSelectedSlot || (() => null);
      this.getSelectedBar = getSelectedBar || (() => 0);
      this.getEditorView = getEditorView || (() => "stage");
      this.getScale = getScale || (() => ({
        scaleKey: "c_major",
        octave: 4,
        rootPc: 0,
        scaleMidis: [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79],
      }));
      this.onToggleCell = onToggleCell || (() => {});
      this.onSelectBar = onSelectBar || (() => {});

      this._dragging = false;
      this._paintValue = true;
      this._visitedKeys = new Set();
      this._suppressNextClick = false;

      this._bindEvents();
    }

    _bindEvents() {
      if (this.barTabsEl) {
        this.barTabsEl.addEventListener("click", (e) => {
          const btn = e.target.closest("button[data-bar]");
          if (!btn) return;
          this.onSelectBar(Number(btn.dataset.bar) || 0);
        });
      }

      if (!this.gridEl) return;

      const applyCell = (cell, isDrag) => {
        if (!cell) return;
        const step = Number(cell.dataset.step);
        const midi = Number(cell.dataset.midi);
        if (!Number.isFinite(step) || !Number.isFinite(midi)) return;
        const key = `${step}:${midi}`;
        if (this._visitedKeys.has(key)) return;

        const isActive = cell.classList.contains("is-active");
        if (isDrag && isActive === this._paintValue) {
          this._visitedKeys.add(key);
          return;
        }
        this._visitedKeys.add(key);
        this.onToggleCell(step, midi, { wasActive: isActive, isDrag });
      };

      this.gridEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        const cell = e.target.closest("button.lp-step-cell");
        if (!cell) return;
        e.preventDefault();
        this._dragging = true;
        this._paintValue = !cell.classList.contains("is-active");
        this._visitedKeys.clear();
        this._suppressNextClick = true;
        applyCell(cell, false);
      });

      this.gridEl.addEventListener("pointermove", (e) => {
        if (!this._dragging) return;
        const target =
          typeof document !== "undefined" && document.elementFromPoint
            ? document.elementFromPoint(e.clientX, e.clientY)
            : e.target;
        const cell = target && target.closest ? target.closest("button.lp-step-cell") : null;
        if (cell && this.gridEl.contains(cell)) {
          applyCell(cell, true);
        }
      });

      const stopDrag = () => {
        if (!this._dragging) return;
        this._dragging = false;
        this._visitedKeys.clear();
        setTimeout(() => {
          this._suppressNextClick = false;
        }, 0);
      };

      global.addEventListener("pointerup", stopDrag);
      global.addEventListener("pointercancel", stopDrag);

      // Keyboard accessibility (Enter / Space triggers click without preceding pointerdown)
      this.gridEl.addEventListener("click", (e) => {
        if (this._suppressNextClick) {
          this._suppressNextClick = false;
          return;
        }
        const cell = e.target.closest("button.lp-step-cell");
        if (!cell) return;
        const step = Number(cell.dataset.step);
        const midi = Number(cell.dataset.midi);
        if (!Number.isFinite(step) || !Number.isFinite(midi)) return;
        this.onToggleCell(step, midi, {
          wasActive: cell.classList.contains("is-active"),
          isDrag: false,
        });
      });
    }

    _getGridPitchesForSlot(slot, scaleMidis) {
      const base = Array.isArray(scaleMidis) ? scaleMidis.slice() : [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79];
      const set = new Set(base);
      const extras = [];
      const events = Array.isArray(slot.events) ? slot.events : [];
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!ev || !Array.isArray(ev.midis)) continue;
        for (let j = 0; j < ev.midis.length; j++) {
          const m = Number(ev.midis[j]);
          if (Number.isFinite(m) && !set.has(m)) {
            set.add(m);
            extras.push(m);
          }
        }
      }
      extras.sort((a, b) => b - a);
      const combined = base.concat(extras.slice(0, 4));
      combined.sort((a, b) => b - a); // High pitch on top, low pitch on bottom
      return combined;
    }

    render() {
      const slot = this.getSelectedSlot();
      if (!slot) return;

      const st = this.getState() || {};
      const spb = st.stepsPerBar || 16;
      const totalSteps = Math.max(4, slot.totalSteps || slot.bars * spb);
      const pageCount = Math.max(1, Math.ceil(totalSteps / spb));

      let selectedBar = Number(this.getSelectedBar()) || 0;
      if (selectedBar >= pageCount) {
        selectedBar = 0;
        this.onSelectBar(0, true);
      }

      if (this.gridLenSelectEl && document.activeElement !== this.gridLenSelectEl) {
        this.gridLenSelectEl.value = slot.customSteps ? String(slot.customSteps) : "";
      }

      if (this.editorTitleEl) {
        const instLabel = getInstrumentLabel(slot.instrument);
        const lenSuffix = slot.customSteps ? ` · ${slot.customSteps}S` : "";
        this.editorTitleEl.textContent =
          this.getEditorView() === "stage"
            ? `S${slot.slotIndex + 1} · ${instLabel}`
            : `S${slot.slotIndex + 1} · ${instLabel} · Q ${slot.quantize}${lenSuffix}`;
      }

      if (this.barTabsEl) {
        this.barTabsEl.innerHTML = Array.from({ length: pageCount }, (_, b) => {
          const active = b === selectedBar ? " active" : "";
          return `<button type="button" class="lp-bar-tab mono${active}" data-bar="${b}">BAR ${b + 1}</button>`;
        }).join("");
      }

      if (!this.gridEl) return;

      const barOffset = selectedBar * spb;
      const colCount = Math.max(1, Math.min(spb, totalSteps - barOffset));
      const stepNoteMap = new Map();
      const tailNoteMap = new Map();
      const events = Array.isArray(slot.events) ? slot.events : [];

      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!ev || !Array.isArray(ev.midis) || ev.midis.length === 0) continue;
        const evStep = Number(ev.step);
        const gate = clamp(Math.round(Number(ev.gateSteps) || 1), 1, 16);
        if (evStep >= barOffset && evStep < barOffset + colCount) {
          let s = stepNoteMap.get(evStep);
          if (!s) {
            s = new Set();
            stepNoteMap.set(evStep, s);
          }
          ev.midis.forEach((m) => s.add(Number(m)));
        }
        if (gate > 1) {
          const tailEnd = Math.min(totalSteps, evStep + gate);
          for (let ts = Math.max(barOffset, evStep + 1); ts < Math.min(barOffset + colCount, tailEnd); ts++) {
            let tSet = tailNoteMap.get(ts);
            if (!tSet) {
              tSet = new Set();
              tailNoteMap.set(ts, tSet);
            }
            ev.midis.forEach((m) => tSet.add(Number(m)));
          }
        }
      }

      const scaleInfo = this.getScale() || {};
      const rootPc = ((Number(scaleInfo.rootPc) || 0) % 12 + 12) % 12;
      const pitches = this._getGridPitchesForSlot(slot, scaleInfo.scaleMidis);
      const stepDiv = Math.max(1, slot.stepDiv || 2);
      const isAi = slot.role === "ai";

      const hdrCells = Array.from({ length: colCount }, (_, col) => {
        const beatCls = col % 4 === 0 ? " is-beat" : "";
        return `<span class="lp-grid-hdr-cell mono${beatCls}" data-hdr-col="${col}">${barOffset + col + 1}</span>`;
      }).join("");

      const rowsHtml = [
        `<div class="lp-grid-row"><span class="lp-pitch-lbl mono">STEP</span>${hdrCells}</div>`,
      ];

      for (let r = 0; r < pitches.length; r++) {
        const midi = pitches[r];
        const isRoot = ((midi % 12) + 12) % 12 === rootPc;
        const lblCls = isRoot ? " is-root" : "";
        const cells = [];
        for (let col = 0; col < colCount; col++) {
          const absStep = barOffset + col;
          const activeSet = stepNoteMap.get(absStep);
          const tailSet = tailNoteMap.get(absStep);
          const isActive = Boolean(activeSet && activeSet.has(midi));
          const isTail = !isActive && Boolean(tailSet && tailSet.has(midi));
          const isBeatCol = col % 4 === 0;
          const isSubdivOff = absStep % stepDiv !== 0;
          const cls =
            "lp-step-cell" +
            (isBeatCol ? " is-beat-col" : "") +
            (isSubdivOff && !isActive && !isTail ? " is-subdiv-off" : "") +
            (isActive ? " is-active" : "") +
            (isTail ? " is-tail" : "") +
            ((isActive || isTail) && isAi ? " is-ai-cell" : "");
          cells.push(
            `<button type="button" class="${cls}" data-step="${absStep}" data-col="${col}" data-midi="${midi}" title="Step ${absStep + 1} · ${midiToName(midi)}"></button>`
          );
        }
        rowsHtml.push(
          `<div class="lp-grid-row"><span class="lp-pitch-lbl mono${lblCls}">${midiToName(midi)}</span>${cells.join("")}</div>`
        );
      }

      this.gridEl.style.setProperty("--lp-cols", String(colCount));
      this.gridEl.classList.toggle("is-34", colCount === 12);
      this.gridEl.innerHTML = rowsHtml.join("");
    }

    updatePlayhead(stepPayload) {
      const slot = this.getSelectedSlot();
      if (!slot) return;
      const st = this.getState() || {};
      const isCountingIn = Boolean((stepPayload && stepPayload.isCountingIn) || st.isCountingIn);
      const gs =
        stepPayload && typeof stepPayload.globalStep16 === "number"
          ? stepPayload.globalStep16
          : st.globalStep16 || 0;
      const spb =
        stepPayload && typeof stepPayload.stepsPerBar === "number"
          ? stepPayload.stepsPerBar
          : st.stepsPerBar || 16;

      const totalSteps = Math.max(4, slot.totalSteps || slot.bars * spb);
      const slotStep =
        stepPayload && Array.isArray(stepPayload.slotSteps) && typeof stepPayload.slotSteps[slot.slotIndex] === "number"
          ? stepPayload.slotSteps[slot.slotIndex]
          : gs % totalSteps;
      const selectedBar = Number(this.getSelectedBar()) || 0;
      const playingBar = st.playing && !isCountingIn ? Math.floor(slotStep / spb) : -1;
      const headCol = st.playing && !isCountingIn && playingBar === selectedBar ? slotStep % spb : -1;

      if (this.barTabsEl) {
        this.barTabsEl.querySelectorAll(".lp-bar-tab").forEach((tab) => {
          tab.classList.toggle("is-playing-bar", Number(tab.dataset.bar) === playingBar);
        });
      }

      if (this.gridEl) {
        this.gridEl.querySelectorAll("[data-hdr-col]").forEach((h) => {
          h.classList.toggle("is-playhead", Number(h.dataset.hdrCol) === headCol);
        });
        this.gridEl.querySelectorAll(".lp-step-cell").forEach((cell) => {
          cell.classList.toggle("is-playhead", Number(cell.dataset.col) === headCol);
        });
      }
    }
  }

  global.PrismLoopGridView = PrismLoopGridView;
})(typeof window !== "undefined" ? window : globalThis);
