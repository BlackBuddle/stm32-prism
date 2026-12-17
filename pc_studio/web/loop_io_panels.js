/* PRISM Studio Tab 5 — I/O Panels, AI Companion, Library Modal & Song Arranger
 * Manages /api/loops, /api/projects, /api/ai/compose, /api/export/midi,
 * Offline WAV export, JSON import/export, and Song Arranger timeline controls.
 */
(function (global) {
  "use strict";

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function safeFilename(name, ext) {
    const base = String(name || "prism_session")
      .trim()
      .replace(/[^a-zA-Z0-9가-힣_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48);
    return (base || "prism_session") + ext;
  }

  function formatMmSs(totalSec) {
    const s = Math.max(0, Math.round(Number(totalSec) || 0));
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return mm + ":" + ss;
  }

  function getCatalog() {
    return global.PrismCatalog || {};
  }

  function getBeatPatterns() {
    const cat = getCatalog();
    if (Array.isArray(cat.BEAT_PATTERNS) && cat.BEAT_PATTERNS.length) {
      return cat.BEAT_PATTERNS;
    }
    return [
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

  function getSectionBarChoices() {
    const cat = getCatalog();
    return Array.isArray(cat.SECTION_BAR_CHOICES) && cat.SECTION_BAR_CHOICES.length
      ? cat.SECTION_BAR_CHOICES
      : [1, 2, 3, 4, 5, 6, 7, 8];
  }

  function getSectionPresets() {
    const cat = getCatalog();
    if (cat.SECTION_PRESETS && typeof cat.SECTION_PRESETS === "object") {
      return cat.SECTION_PRESETS;
    }
    return {
      Intro: { bars: 2, activeSlots: [true, false, false, false, true, false] },
      Verse: { bars: 4, activeSlots: [true, true, false, false, true, false] },
      Chorus: { bars: 4, activeSlots: [true, true, true, false, true, true] },
      Bridge: { bars: 2, activeSlots: [false, true, false, true, false, true] },
      Outro: { bars: 2, activeSlots: [true, false, false, false, true, false] },
    };
  }

  class PrismLoopIOPanels {
    constructor({
      dom,
      engine,
      audioEngine,
      getState,
      getSlots,
      getSelectedSlot,
      getMeta,
      setStatus,
      onProjectApplied,
      onSlotApplied,
      onAnalysisUpdated,
      onAutoEvolveToggled,
      onProjectIdChange,
      onStateMutated,
    }) {
      this.dom = dom || {};
      this.engine = engine;
      this.audioEngine = audioEngine;
      this.getState = getState || (() => ({}));
      this.getSlots = getSlots || (() => []);
      this.getSelectedSlot = getSelectedSlot || (() => 0);
      this.getMeta = getMeta || (() => ({ scale: "c_major", autoEvolve: false, currentProjectId: null }));
      this.setStatus = setStatus || (() => {});
      this.onProjectApplied = onProjectApplied || (() => {});
      this.onSlotApplied = onSlotApplied || (() => {});
      this.onAnalysisUpdated = onAnalysisUpdated || (() => {});
      this.onAutoEvolveToggled = onAutoEvolveToggled || (() => {});
      this.onProjectIdChange = onProjectIdChange || (() => {});
      this.onStateMutated = onStateMutated || (() => {});

      this.aiSeedCounter = 1;
      this._aiComposeInFlight = false;
      this._modalMode = null; // "loops" | "projects"
      this._modalTargetSlot = 0;
    }

    isModalOpen() {
      return Boolean(this.dom.modal && !this.dom.modal.hidden);
    }

    isAiComposeInFlight() {
      return this._aiComposeInFlight;
    }

    bindEvents() {
      const d = this.dom;

      // Project Save / Load / Export / Import
      if (d.btnProjSave) d.btnProjSave.addEventListener("click", () => this.saveProjectToServer());
      if (d.btnProjLoad) d.btnProjLoad.addEventListener("click", () => this.openLibraryModal("projects", this.getSelectedSlot()));
      if (d.btnOpenLoopLib) d.btnOpenLoopLib.addEventListener("click", () => this.openLibraryModal("loops", this.getSelectedSlot()));
      if (d.btnExportWav) d.btnExportWav.addEventListener("click", () => this.exportWav());
      if (d.btnExportMidi) d.btnExportMidi.addEventListener("click", () => this.exportMidi());
      if (d.btnExportJson) d.btnExportJson.addEventListener("click", () => this.exportJson());
      if (d.btnImportJson && d.importFile) d.btnImportJson.addEventListener("click", () => d.importFile.click());
      if (d.importFile) d.importFile.addEventListener("change", (e) => this.handleImportJsonFile(e));

      // AI Companion Controls
      if (d.btnAutoEvolve) {
        d.btnAutoEvolve.addEventListener("click", () => {
          this.onAutoEvolveToggled();
        });
      }

      if (d.btnAiGen) {
        d.btnAiGen.addEventListener("click", () => {
          if (this.audioEngine && typeof this.audioEngine.unlock === "function") {
            this.audioEngine.unlock();
          }
          const role = d.aiRole ? d.aiRole.value : "bass";
          const targetSlot = d.aiTarget ? Number(d.aiTarget.value) || 4 : 4;
          const st = this.getState();
          this.runAiCompose({
            role,
            targetSlot,
            quantizeToNextBar: Boolean(st.playing),
            autoTriggered: false,
          });
        });
      }

      if (d.btnAiFull) {
        d.btnAiFull.addEventListener("click", () => {
          if (this.audioEngine && typeof this.audioEngine.unlock === "function") {
            this.audioEngine.unlock();
          }
          const targetSlot = d.aiTarget ? Number(d.aiTarget.value) || 4 : 4;
          const st = this.getState();
          this.runAiCompose({
            role: "full_arrange",
            targetSlot,
            quantizeToNextBar: Boolean(st.playing),
            autoTriggered: false,
          });
        });
      }

      // Song Arranger Controls
      if (d.secAddGroup) {
        d.secAddGroup.addEventListener("click", (e) => {
          const btn = e.target.closest("button[data-sec-preset]");
          if (!btn) return;
          this.addArrangerSection(btn.dataset.secPreset);
        });
      }

      if (d.sectionList) {
        d.sectionList.addEventListener("click", (e) => {
          const card = e.target.closest(".lp-sec-card");
          if (!card) return;
          const secIdx = Number(card.dataset.secIdx);

          const navBtn = e.target.closest("button[data-sec-act]");
          if (navBtn) {
            const act = navBtn.dataset.secAct;
            if (act === "left") this.engine.moveSection(secIdx, -1);
            else if (act === "right") this.engine.moveSection(secIdx, 1);
            else if (act === "del") this.engine.removeSection(secIdx);
            this.renderSections();
            this.renderSongStats();
            return;
          }

          const slotPill = e.target.closest("button[data-sec-slot]");
          if (slotPill) {
            const sIdx = Number(slotPill.dataset.secSlot);
            const secs = this.engine.getSections() || [];
            const sec = secs[secIdx];
            if (!sec) return;
            const mask = Array.from({ length: 6 }, (_, k) =>
              Array.isArray(sec.activeSlots) ? Boolean(sec.activeSlots[k]) : k === 0
            );
            mask[sIdx] = !mask[sIdx];
            this.engine.updateSection(secIdx, { activeSlots: mask });
            this.renderSections();
          }
        });

        d.sectionList.addEventListener("change", (e) => {
          const card = e.target.closest(".lp-sec-card");
          if (!card) return;
          const secIdx = Number(card.dataset.secIdx);
          const field = e.target.dataset.secField;
          if (!field) return;

          if (field === "name") {
            const clean = e.target.value.trim() || "Section";
            e.target.value = clean;
            this.engine.updateSection(secIdx, { name: clean });
          } else if (field === "bars") {
            this.engine.updateSection(secIdx, { bars: clamp(Number(e.target.value) || 2, 1, 8) });
            this.renderSongStats();
          } else if (field === "beatPattern") {
            this.engine.updateSection(secIdx, { beatPattern: e.target.value });
          }
        });
      }

      // Library Modal
      if (d.btnModalClose) d.btnModalClose.addEventListener("click", () => this.closeModal());
      if (d.modal) {
        d.modal.addEventListener("click", (e) => {
          if (e.target === d.modal) this.closeModal();
        });
      }
      if (d.modalList) {
        d.modalList.addEventListener("click", (e) => this._handleModalListClick(e));
      }
    }

    // ---- Song Arranger Timeline Rendering ----
    addArrangerSection(presetName) {
      const st = this.getState();
      const presets = getSectionPresets();
      const cfg = presets[presetName] || presets.Verse || { bars: 4, activeSlots: [true, true, false, false, true, false] };
      const presetObj = {
        name: presetName,
        bars: cfg.bars,
        beatPattern: st.beatPattern || "lofi",
        activeSlots: cfg.activeSlots.slice(),
      };
      this.engine.addSection(presetObj);
      const secs = this.engine.getSections() || [];
      const lastIdx = secs.length - 1;
      if (lastIdx >= 0 && secs[lastIdx] && secs[lastIdx].name === "[object Object]") {
        this.engine.updateSection(lastIdx, presetObj);
      }
      this.renderSections();
      this.renderSongStats();
    }

    renderSections() {
      const d = this.dom;
      if (!d.sectionList) return;
      const secs = (this.engine && typeof this.engine.getSections === "function" ? this.engine.getSections() : []) || [];
      const st = this.getState();

      if (secs.length === 0) {
        d.sectionList.innerHTML =
          `<div class="lp-sec-empty mono">섹션이 없습니다. 상단 + INTRO / + VERSE / + CHORUS 버튼으로 송 타임라인을 구성하세요.</div>`;
        return;
      }

      const barChoices = getSectionBarChoices();
      const beatPatterns = getBeatPatterns();
      const barOpts = (curBars) =>
        barChoices
          .map((b) => `<option value="${b}"${Number(curBars) === b ? " selected" : ""}>${b} BARS</option>`)
          .join("");
      const beatOpts = (curBeat) =>
        beatPatterns
          .map((bp) => `<option value="${bp.id}"${curBeat === bp.id ? " selected" : ""}>${bp.label}</option>`)
          .join("");

      d.sectionList.innerHTML = secs
        .map((sec, idx) => {
          const isPlayingSec = st.playing && st.mode === "song" && st.currentSectionIndex === idx;
          const slotPills = Array.from({ length: 6 }, (_, sIdx) => {
            const on = Array.isArray(sec.activeSlots) ? Boolean(sec.activeSlots[sIdx]) : sIdx === 0;
            const cls =
              "lp-sec-slot-pill mono" +
              (on ? " active" : "") +
              (sIdx >= 4 ? " is-ai-slot" : "");
            return `<button type="button" class="${cls}" data-sec-slot="${sIdx}" title="섹션에서 슬롯 ${sIdx + 1} 활성화 토글">S${sIdx + 1}</button>`;
          }).join("");

          return `
            <div class="lp-sec-card${isPlayingSec ? " is-playing" : ""}" data-sec-idx="${idx}">
              <div class="lp-sec-head">
                <span class="lp-sec-idx mono">#${idx + 1}</span>
                <input type="text" class="lp-sec-name-input" data-sec-field="name" value="${escapeHtml(sec.name || "Section")}" maxlength="20" aria-label="섹션 ${idx + 1} 이름" />
                <div class="lp-sec-nav mono">
                  <button type="button" class="lp-sec-iconbtn" data-sec-act="left" title="왼쪽 이동">&lt;</button>
                  <button type="button" class="lp-sec-iconbtn" data-sec-act="right" title="오른쪽 이동">&gt;</button>
                  <button type="button" class="lp-sec-iconbtn is-del" data-sec-act="del" title="섹션 삭제">X</button>
                </div>
              </div>
              <div class="lp-sec-meta">
                <select class="lp-slot-select mono" data-sec-field="bars" aria-label="섹션 ${idx + 1} 마디 수">${barOpts(sec.bars || 2)}</select>
                <select class="lp-slot-select mono" data-sec-field="beatPattern" aria-label="섹션 ${idx + 1} 비트 패턴">${beatOpts(sec.beatPattern || "lofi")}</select>
              </div>
              <div class="lp-sec-slots">${slotPills}</div>
            </div>`;
        })
        .join("");
    }

    renderSongStats() {
      const d = this.dom;
      if (!d.songStats) return;
      const secs = (this.engine && typeof this.engine.getSections === "function" ? this.engine.getSections() : []) || [];
      const st = this.getState();
      let totalBars = secs.reduce((acc, s) => acc + (Number(s.bars) || 0), 0);
      let totalSec = (totalBars * (st.beatsPerBar || 4) * 60) / Math.max(60, st.bpm || 96);

      if (this.engine && typeof this.engine.getSongStats === "function") {
        const stats = this.engine.getSongStats();
        if (stats && typeof stats.totalBars === "number") totalBars = stats.totalBars;
        if (stats && typeof stats.totalDurationSec === "number") totalSec = stats.totalDurationSec;
        else if (stats && typeof stats.totalSeconds === "number") totalSec = stats.totalSeconds;
      }

      d.songStats.textContent = `TOTAL ${totalBars} BARS · ${formatMmSs(totalSec)}`;
    }

    updatePlayingSection(stepPayload) {
      const d = this.dom;
      if (!d.sectionList) return;
      const st = this.getState();
      const curSecIdx =
        stepPayload && typeof stepPayload.currentSectionIndex === "number"
          ? stepPayload.currentSectionIndex
          : st.currentSectionIndex;
      d.sectionList.querySelectorAll(".lp-sec-card").forEach((card) => {
        const idx = Number(card.dataset.secIdx);
        card.classList.toggle("is-playing", Boolean(st.playing && st.mode === "song" && curSecIdx === idx));
      });
    }

    // ---- Real-Time AI Companion (/api/ai/compose) ----
    async runAiCompose({ role, targetSlot, quantizeToNextBar, autoTriggered }) {
      if (this._aiComposeInFlight) return;
      this._aiComposeInFlight = true;

      const slots = this.getSlots();
      const st = this.getState();
      const tIdx = clamp(Number(targetSlot) || 4, 0, 5);
      const target = slots[tIdx] || { instrument: "piano", bars: 2, quantize: "1/8" };

      try {
        if (!autoTriggered) {
          this.setStatus(`AI COMPOSING (${String(role || "bass").toUpperCase()})...`);
        }

        const res = await fetch("/api/ai/compose", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            role: role || "bass",
            targetSlot: tIdx,
            instrument: target.instrument,
            bars: target.bars,
            quantize: target.quantize,
            bpm: st.bpm,
            beatPattern: st.beatPattern,
            slots,
            seed: this.aiSeedCounter++,
          }),
        });

        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data || !data.ok) {
          throw new Error((data && data.error) || "AI compose failed");
        }

        this.applyAiAnalysisReadout(data.analysis, data.engine);
        this.onAnalysisUpdated(data.analysis, data.engine);

        const qSwap = Boolean(quantizeToNextBar && st.playing);
        if (role === "full_arrange") {
          if (Array.isArray(data.aiLoops) && data.aiLoops.length > 0) {
            data.aiLoops.forEach((loopObj, idx) => {
              const destIdx =
                typeof loopObj.slotIndex === "number"
                  ? clamp(loopObj.slotIndex, 0, 5)
                  : idx === 0
                  ? 4
                  : 5;
              this.engine.loadSlotData(destIdx, loopObj, { quantizeToNextBar: qSwap });
            });
          } else if (data.loop) {
            this.engine.loadSlotData(tIdx, data.loop, { quantizeToNextBar: qSwap });
          }
          if (Array.isArray(data.sections) && data.sections.length > 0) {
            this.engine.setSections(data.sections);
          }
          this.setStatus(
            qSwap
              ? "AI FULL ARRANGEMENT QUEUED FOR NEXT BAR BEAT 1"
              : "AI FULL ARRANGEMENT APPLIED (SLOTS + TIMELINE)"
          );
        } else if (data.loop) {
          this.engine.loadSlotData(tIdx, data.loop, { quantizeToNextBar: qSwap });
          this.setStatus(
            autoTriggered
              ? `AUTO-EVOLVE -> SLOT ${tIdx + 1} QUEUED FOR BEAT 1`
              : qSwap
              ? `AI ${String(role || "bass").toUpperCase()} -> SLOT ${tIdx + 1} QUEUED FOR BEAT 1`
              : `AI ${String(role || "bass").toUpperCase()} -> SLOT ${tIdx + 1} GENERATED`
          );
        }

        this.onStateMutated();
      } catch (err) {
        this.setStatus(`AI COMPOSE ERROR: ${err.message || err}`, true);
      } finally {
        this._aiComposeInFlight = false;
      }
    }

    applyAiAnalysisReadout(analysis, engineName) {
      if (!analysis) return;
      const d = this.dom;
      const conf =
        typeof analysis.confidence === "number"
          ? ` (${Math.round(analysis.confidence * 100)}%)`
          : "";
      if (d.aiKey) {
        d.aiKey.textContent = (analysis.label || `${analysis.keyName || "C"} ${analysis.scaleType || "Major"}`) + conf;
      }
      const chords = Array.isArray(analysis.chordsByBar)
        ? analysis.chordsByBar.map((c) => c.symbol || "C").join(" -> ")
        : "--";
      if (d.aiChords) d.aiChords.textContent = chords || "--";

      const densPct = Math.round((Number(analysis.density) || 0) * 100);
      const openPct = Math.round((Number(analysis.openStepRatio != null ? analysis.openStepRatio : 1)) * 100);
      if (d.aiDensity) d.aiDensity.textContent = `${densPct}% · OPEN ${openPct}%`;

      const msText =
        typeof analysis.elapsedMs === "number" ? `${analysis.elapsedMs.toFixed(2)} ms` : "< 5 ms";
      if (d.aiLatency) d.aiLatency.textContent = `${(engineName || "LOCAL THEORY").toUpperCase()} · ${msText}`;
    }

    // ---- Persistence & Library Modal (/api/loops, /api/projects) ----
    _buildProjectPayload() {
      const d = this.dom;
      const meta = this.getMeta() || {};
      const projName = (d.projectName && d.projectName.value ? d.projectName.value : "").trim() || "PRISM Session 01";
      if (d.projectName) d.projectName.value = projName;
      const base = this.engine.toProjectJson({
        id: meta.currentProjectId || undefined,
        name: projName,
        scale: meta.scale || "c_major",
        autoEvolve: Boolean(meta.autoEvolve),
      });
      return {
        ...base,
        id: meta.currentProjectId || base.id || undefined,
        name: projName,
        scale: meta.scale || "c_major",
        autoEvolve: Boolean(meta.autoEvolve),
      };
    }

    async saveSlotToLibrary(slotIdx) {
      const slots = this.getSlots();
      const st = this.getState();
      const slot = slots[slotIdx];
      if (!slot) return;

      try {
        const payload = {
          slotIndex: slot.slotIndex,
          name: slot.name,
          role: slot.role,
          aiRole: slot.aiRole,
          instrument: slot.instrument,
          bars: slot.bars,
          customSteps: slot.customSteps != null ? slot.customSteps : undefined,
          quantize: slot.quantize,
          stepDiv: slot.stepDiv,
          volume: slot.volume,
          muted: slot.muted,
          solo: slot.solo,
          bpm: st.bpm,
          tags: slot.tags,
          events: slot.events,
        };
        const res = await fetch("/api/loops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data || !data.ok) throw new Error("Save loop rejected");
        this.setStatus(`SAVED LOOP "${slot.name}" (${data.loop.id})`);
      } catch (err) {
        this.setStatus(`LOOP SAVE FAILED: ${err.message || err}`, true);
      }
    }

    async saveProjectToServer() {
      try {
        const payload = this._buildProjectPayload();
        const res = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data || !data.ok) throw new Error("Save project rejected");
        const nextId = data.project && data.project.id ? data.project.id : (this.getMeta().currentProjectId || null);
        this.onProjectIdChange(nextId);
        this.setStatus(`PROJECT SAVED: "${payload.name}" (${nextId || "OK"})`);
      } catch (err) {
        this.setStatus(`PROJECT SAVE FAILED: ${err.message || err}`, true);
      }
    }

    async openLibraryModal(mode, targetSlot) {
      this._modalMode = mode;
      this._modalTargetSlot = clamp(Number(targetSlot) || 0, 0, 5);
      const d = this.dom;
      if (!d.modal) return;
      d.modal.hidden = false;

      if (mode === "loops") {
        if (d.modalTitle) d.modalTitle.textContent = "LOOP LIBRARY (개별 루프 보관함)";
        const targetSelectOpts = Array.from(
          { length: 6 },
          (_, i) =>
            `<option value="${i}"${i === this._modalTargetSlot ? " selected" : ""}>LOAD INTO SLOT ${i + 1}</option>`
        ).join("");
        if (d.modalSubbar) {
          d.modalSubbar.innerHTML = `
            <span>저장된 루프를 선택한 슬롯으로 즉시(또는 재생 중 다음 마디 Beat 1에) 불러옵니다.</span>
            <select class="select-ctrl mono lp-select-xs" id="lp-modal-slot-sel">${targetSelectOpts}</select>`;
          const selEl = document.getElementById("lp-modal-slot-sel");
          if (selEl) {
            selEl.addEventListener("change", (e) => {
              this._modalTargetSlot = clamp(Number(e.target.value) || 0, 0, 5);
            });
          }
        }
      } else {
        if (d.modalTitle) d.modalTitle.textContent = "SONG PROJECT LIBRARY (전체 곡 프로젝트 보관함)";
        if (d.modalSubbar) {
          d.modalSubbar.innerHTML = `<span>6개 슬롯 루프와 송 어레인저 타임라인 전체를 복원합니다.</span>`;
        }
      }

      await this._refreshModalList();
    }

    closeModal() {
      if (this.dom.modal) this.dom.modal.hidden = true;
      this._modalMode = null;
    }

    async _refreshModalList() {
      const d = this.dom;
      if (!d.modalList) return;
      d.modalList.innerHTML = `<div class="lp-sec-empty mono">LOADING...</div>`;
      try {
        if (this._modalMode === "loops") {
          const res = await fetch("/api/loops");
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          const items = (data && data.loops) || [];
          if (items.length === 0) {
            d.modalList.innerHTML = `<div class="lp-sec-empty mono">저장된 개별 루프가 없습니다. 각 슬롯의 SAVE 버튼을 눌러 저장하세요.</div>`;
            return;
          }
          d.modalList.innerHTML = items
            .map(
              (item) => `
              <div class="lp-lib-item">
                <div class="lp-lib-meta">
                  <span class="lp-lib-title">${escapeHtml(item.name || item.id)}</span>
                  <span class="lp-lib-sub mono">${escapeHtml((item.instrument || "handpan").toUpperCase())} · ${Number(item.bars) || 2}B · Q ${escapeHtml(item.quantize || "1/8")} · ${Number(item.bpm) || 96} BPM · ${Number(item.eventCount) || 0} EVENTS</span>
                </div>
                <div class="lp-lib-actions">
                  <button type="button" class="btn-primary lp-btn-xs" data-lib-act="load-loop" data-lib-id="${escapeHtml(item.id)}">LOAD</button>
                  <button type="button" class="btn-secondary is-danger lp-btn-xs" data-lib-act="del-loop" data-lib-id="${escapeHtml(item.id)}">DELETE</button>
                </div>
              </div>`
            )
            .join("");
        } else if (this._modalMode === "projects") {
          const res = await fetch("/api/projects");
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          const items = (data && data.projects) || [];
          if (items.length === 0) {
            d.modalList.innerHTML = `<div class="lp-sec-empty mono">저장된 프로젝트가 없습니다. 상단 SAVE PROJECT 버튼으로 저장하세요.</div>`;
            return;
          }
          d.modalList.innerHTML = items
            .map(
              (item) => `
              <div class="lp-lib-item">
                <div class="lp-lib-meta">
                  <span class="lp-lib-title">${escapeHtml(item.name || item.id)}</span>
                  <span class="lp-lib-sub mono">${Number(item.bpm) || 96} BPM · BEAT ${escapeHtml((item.beatPattern || "lofi").toUpperCase())} · ${Number(item.sectionCount) || 0} SECTIONS · ${Number(item.totalBars) || 0} BARS</span>
                </div>
                <div class="lp-lib-actions">
                  <button type="button" class="btn-primary lp-btn-xs" data-lib-act="load-proj" data-lib-id="${escapeHtml(item.id)}">LOAD</button>
                  <button type="button" class="btn-secondary is-danger lp-btn-xs" data-lib-act="del-proj" data-lib-id="${escapeHtml(item.id)}">DELETE</button>
                </div>
              </div>`
            )
            .join("");
        }
      } catch (err) {
        d.modalList.innerHTML = `<div class="lp-sec-empty mono">LOAD ERROR: ${escapeHtml(err.message || err)}</div>`;
      }
    }

    async _handleModalListClick(e) {
      const btn = e.target.closest("button[data-lib-act]");
      if (!btn) return;
      const act = btn.dataset.libAct;
      const id = btn.dataset.libId;
      if (!id) return;

      try {
        if (act === "load-loop") {
          const res = await fetch(`/api/loops/${encodeURIComponent(id)}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (data && data.loop) {
            const st = this.getState();
            this.engine.loadSlotData(this._modalTargetSlot, data.loop, {
              quantizeToNextBar: Boolean(st.playing),
            });
            this.onSlotApplied(this._modalTargetSlot);
            this.closeModal();
            this.setStatus(
              st.playing
                ? `LOOP "${data.loop.name}" QUEUED INTO SLOT ${this._modalTargetSlot + 1} (BEAT 1)`
                : `LOOP "${data.loop.name}" LOADED INTO SLOT ${this._modalTargetSlot + 1}`
            );
          }
        } else if (act === "del-loop") {
          const res = await fetch(`/api/loops/${encodeURIComponent(id)}`, { method: "DELETE" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          await this._refreshModalList();
          this.setStatus(`DELETED LOOP ${id}`);
        } else if (act === "load-proj") {
          const res = await fetch(`/api/projects/${encodeURIComponent(id)}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (data && data.project) {
            this.onProjectApplied(data.project);
            this.closeModal();
            this.setStatus(`PROJECT LOADED: "${data.project.name}"`);
          }
        } else if (act === "del-proj") {
          const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          if (this.getMeta().currentProjectId === id) {
            this.onProjectIdChange(null);
          }
          await this._refreshModalList();
          this.setStatus(`DELETED PROJECT ${id}`);
        }
      } catch (err) {
        this.setStatus(`LIBRARY ACTION FAILED: ${err.message || err}`, true);
      }
    }

    // ---- WAV / MIDI / JSON Export & Import ----
    _downloadBlob(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    async exportWav() {
      const btn = this.dom.btnExportWav;
      const origText = btn ? btn.textContent : "EXPORT WAV";
      if (btn) {
        btn.disabled = true;
        btn.textContent = "RENDERING...";
      }
      this.setStatus("RENDERING OFFLINE 16-BIT STEREO WAV...");
      try {
        const secs = this.engine.getSections() || [];
        const mode = secs.length > 0 ? "song" : "loop";
        const blob = await this.engine.renderWavBlob({ mode });
        const fname = safeFilename(this.dom.projectName ? this.dom.projectName.value : "prism_session", ".wav");
        this._downloadBlob(blob, fname);
        this.setStatus(`WAV EXPORT COMPLETE: ${fname}`);
      } catch (err) {
        this.setStatus(`WAV EXPORT FAILED: ${err.message || err}`, true);
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = origText;
        }
      }
    }

    async exportMidi() {
      this.setStatus("BUILDING MULTI-TRACK SMF TYPE-1 MIDI...");
      try {
        const payload = {
          ...this._buildProjectPayload(),
          useArrangement: true,
        };
        const res = await fetch("/api/export/midi", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const fname = safeFilename(payload.name, ".mid");
        this._downloadBlob(blob, fname);
        this.setStatus(`MIDI EXPORT COMPLETE: ${fname}`);
      } catch (err) {
        this.setStatus(`MIDI EXPORT FAILED: ${err.message || err}`, true);
      }
    }

    exportJson() {
      const payload = this._buildProjectPayload();
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const fname = safeFilename(payload.name, ".prism.json");
      this._downloadBlob(blob, fname);
      this.setStatus(`JSON EXPORTED: ${fname}`);
    }

    async handleImportJsonFile(e) {
      const file = e.target && e.target.files && e.target.files[0];
      if (e.target) e.target.value = "";
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object") {
          throw new Error("Invalid JSON object");
        }
        if (Array.isArray(parsed.slots)) {
          this.onProjectApplied(parsed);
          this.setStatus(`IMPORTED SONG PROJECT: "${parsed.name || file.name}"`);
        } else if (Array.isArray(parsed.events)) {
          const st = this.getState();
          const slotIdx = this.getSelectedSlot();
          this.engine.loadSlotData(slotIdx, parsed, {
            quantizeToNextBar: Boolean(st.playing),
          });
          this.onSlotApplied(slotIdx);
          this.setStatus(`IMPORTED LOOP INTO SLOT ${slotIdx + 1}`);
        } else {
          throw new Error("Unrecognized PRISM JSON schema");
        }
      } catch (err) {
        this.setStatus(`IMPORT FAILED: ${err.message || err}`, true);
      }
    }
  }

  global.PrismLoopIOPanels = PrismLoopIOPanels;
})(typeof window !== "undefined" ? window : globalThis);
