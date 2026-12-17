/* PRISM Studio Main Frontend Controller
 * Bridges FastAPI REST/WS state, PrismAudioEngine, PrismStageController,
 * 3x HW LCD & Virtual Button Decks, Pin Diagnostics Scorecard, and Live Logs.
 */
(function () {
  "use strict";

  const BOARD_DECK_CONFIG = [
    {
      id: "stm1",
      title: "STM1",
      role: "Central Hub · 3x Buzzer · 24x8 Dot · Dual-UART",
      buttons: [
        { idx: 0, name: "MODE", pin: "PC10", caption: "스케일 전환 / 1.5s HW 진단" },
        { idx: 1, name: "UP", pin: "PC11", caption: "웨이브+ / 옥타브+" },
        { idx: 2, name: "DOWN", pin: "PC12", caption: "웨이브- / 옥타브-" },
        { idx: 3, name: "READY", pin: "PC13/B1", caption: "준비 / 1.5s 마스터 바인드" },
      ],
      quickCmds: [
        { label: "!PING", cmd: "!PING" },
        { label: "!STAT", cmd: "!STAT" },
        { label: "SONG ON", cmd: "!SONG,1" },
        { label: "SONG OFF", cmd: "!SONG,0" },
        { label: "SIM ON", cmd: "!SIM,1" },
        { label: "SIM OFF", cmd: "!SIM,0" },
      ],
    },
    {
      id: "stm2_i",
      title: "STM2-I",
      role: "Input Node · 6ch HC-SR04 5V-FT TDM",
      buttons: [
        { idx: 0, name: "MODE", pin: "PC10", caption: "표시 전환 / 1.5s 자동 캘리브" },
        { idx: 1, name: "UP", pin: "PC11", caption: "천장 상한+ / 진단 다음" },
        { idx: 2, name: "DOWN", pin: "PC12", caption: "천장 상한- / 진단 이전" },
        { idx: 3, name: "READY", pin: "PC13/B1", caption: "준비 토글 / 링크 확인" },
      ],
      quickCmds: [
        { label: "!PING", cmd: "!PING" },
        { label: "!STAT", cmd: "!STAT" },
      ],
    },
    {
      id: "stm2_o",
      title: "STM2-O",
      role: "Output Node · 6ch SG90 50 Hz Wave",
      buttons: [
        { idx: 0, name: "MODE", pin: "PC10", caption: "웨이브 프리셋 / 1.5s HW 진단" },
        { idx: 1, name: "UP", pin: "PC11", caption: "프리셋+ / 진단 다음" },
        { idx: 2, name: "DOWN", pin: "PC12", caption: "프리셋- / 진단 이전" },
        { idx: 3, name: "READY", pin: "PC13/B1", caption: "준비 토글 / 소프트스타트" },
      ],
      quickCmds: [
        { label: "!PING", cmd: "!PING" },
        { label: "!STAT", cmd: "!STAT" },
      ],
    },
  ];

  // App runtime state
  let activeTab = "stage";
  let latestState = null;
  let latestStageTelemetry = null;
  let loopPadUI = null;
  let pinBoardFilter = "ALL";
  let logBoardFilter = "ALL";
  let logPaused = false;
  const logBuffer = [];
  const MAX_LOG_ITEMS = 800;
  let ws = null;
  let wsRetryMs = 500;
  let userSelectedSource = false;
  let autoSwitchedToLive = false;
  const loadedInstAssets = new Set();

  // Initialize Offline Audio Engine & Stage Controller
  const audioEngine = new window.PrismAudioEngine();
  const stageCtrl = new window.PrismStageController({
    stageCanvas: document.getElementById("stage-canvas"),
    scopeCanvas: document.getElementById("scope-canvas"),
    dotCanvas: document.getElementById("dot-canvas"),
    servoCanvas: document.getElementById("servo-canvas"),
    audioEngine,
    onTelemetryUpdate: updateStageKpis,
    onRecorderStateChange: updateRecorderButtons,
    onSongAutoChange: (songKey) => {
      const sel = document.getElementById("song-select");
      if (sel && sel.value !== songKey) sel.value = songKey;
      const accEl = document.getElementById("playalong-acc");
      if (accEl) accEl.textContent = songKey === "free" ? "ACC --%" : "ACC 0%";
    },
    onBpmAutoChange: (bpm) => {
      const sel = document.getElementById("beat-bpm-select");
      if (sel) sel.value = String(bpm);
    },
  });

  // ---- Helpers ----
  async function postJson(url, body) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---- Single-Owner Tab Navigation & Audio/Telemetry Handoff (AUD-16, AUD-17) ----
  function switchTab(target) {
    const validTabs = ["stage", "hw", "pins", "logs", "looppad"];
    const nextTab = validTabs.includes(target) ? target : "stage";
    const prevTab = activeTab;

    if (prevTab !== nextTab) {
      if (prevTab === "stage") {
        stageCtrl.setAudioOwned(false);
        stageCtrl.setRenderActive(false);
        if (typeof audioEngine.allNotesOff === "function") audioEngine.allNotesOff();
      } else if (prevTab === "looppad") {
        if (loopPadUI && typeof loopPadUI.onTabDeactivated === "function") {
          loopPadUI.onTabDeactivated();
        }
        if (typeof audioEngine.allNotesOff === "function") audioEngine.allNotesOff();
      }
    }

    activeTab = nextTab;

    document.querySelectorAll(".tab-btn").forEach((b) => {
      const active = b.dataset.tab === nextTab;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.classList.toggle("active", p.id === "panel-" + nextTab);
    });

    if (nextTab === "stage") {
      stageCtrl.setAudioOwned(true);
      stageCtrl.setRenderActive(true);
      if (typeof audioEngine.setBpm === "function") {
        audioEngine.setBpm(stageCtrl.bpm);
      }
      const extraInstEl = document.getElementById("extra-inst-select");
      const activeCard = document.querySelector(".inst-card.active");
      const stageInst =
        (extraInstEl && extraInstEl.value) ||
        (activeCard && activeCard.dataset.inst) ||
        "handpan";
      audioEngine.setInstrument(stageInst);
      updateAudioEngineStatus();
      const playModeEl = document.getElementById("play-mode-select");
      if (playModeEl) {
        stageCtrl.setPlayMode(playModeEl.value);
      }
    } else if (nextTab === "looppad" && loopPadUI) {
      if (typeof loopPadUI.onTabActivated === "function") {
        loopPadUI.onTabActivated();
      } else if (typeof loopPadUI.refreshAll === "function") {
        loopPadUI.refreshAll();
      }
    } else if (nextTab === "pins" && latestState) {
      renderPinScorecard(latestState.pin_scorecard);
    } else if (nextTab === "logs") {
      renderLogs();
    }
  }

  function initTabs() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchTab(btn.dataset.tab);
      });
    });
  }

  // ---- Catalog SSOT Hydration & Selector Synchronization (AUD-12, AUD-13) ----
  function syncCatalogSelectors() {
    const cat = window.PrismCatalog;
    if (!cat) return;

    // 1. Tab 1 Beat Backing Selector (9 canonical beats)
    const beatBackingEl = document.getElementById("beat-backing-select");
    if (beatBackingEl && Array.isArray(cat.BEAT_PATTERNS) && cat.BEAT_PATTERNS.length > 0) {
      const prevVal = beatBackingEl.value || "off";
      beatBackingEl.innerHTML = cat.BEAT_PATTERNS
        .map((bp) => `<option value="${escapeHtml(bp.id)}">${escapeHtml(bp.label)}</option>`)
        .join("");
      const nextVal = cat.BEAT_PATTERNS.some((b) => b.id === prevVal) ? prevVal : "off";
      beatBackingEl.value = nextVal;
      stageCtrl.setBeatBacking(nextVal);
    }

    // 2. Tab 1 Master 30-Instrument Selector
    const extraInstEl = document.getElementById("extra-inst-select");
    if (
      extraInstEl &&
      Array.isArray(cat.INSTRUMENT_CATEGORIES) &&
      Array.isArray(cat.INSTRUMENTS) &&
      cat.INSTRUMENTS.length > 0
    ) {
      const prevInst = extraInstEl.value || "handpan";
      extraInstEl.innerHTML = cat.INSTRUMENT_CATEGORIES.map((c) => {
        const opts = cat.INSTRUMENTS.filter((ins) => ins.category === c.id)
          .map((ins) => `<option value="${escapeHtml(ins.id)}">${escapeHtml(ins.label)}</option>`)
          .join("");
        return `<optgroup label="${escapeHtml(c.groupLabel)}">${opts}</optgroup>`;
      }).join("");
      extraInstEl.value = cat.INSTRUMENTS.some((ins) => ins.id === prevInst) ? prevInst : "handpan";
    }

    // 3. Tab 5 Loop Pad dropdowns & pills
    if (loopPadUI && typeof loopPadUI.syncCatalogUI === "function") {
      loopPadUI.syncCatalogUI();
    }
  }

  async function hydrateCatalogFromServer() {
    try {
      const res = await fetch("/api/catalog");
      if (!res.ok) return;
      const data = await res.json();
      if (data && window.PrismCatalog && typeof window.PrismCatalog.hydrateFromServer === "function") {
        window.PrismCatalog.hydrateFromServer(data);
        syncCatalogSelectors();
      }
    } catch (_) {
      // Offline fallback remains active from local PrismCatalog
    }
  }

  // ---- Top Bar Controls ----
  function initTopControls() {
    document.getElementById("btn-audio-pc").addEventListener("click", async () => {
      audioEngine.unlock();
      audioEngine.setAudioMode("pc");
      updateAudioButtons("pc", latestState ? latestState.hw_mute_confirmed : false, latestState);
      const res = await postJson("/api/audio-mode", { mode: "pc" });
      if (res && res.state) applyServerState(res.state);
    });

    document.getElementById("btn-audio-hw").addEventListener("click", async () => {
      audioEngine.setAudioMode("hw");
      updateAudioButtons("hw", false, latestState);
      const res = await postJson("/api/audio-mode", { mode: "hw" });
      if (res && res.state) applyServerState(res.state);
    });

    document.getElementById("btn-src-live").addEventListener("click", () => {
      audioEngine.unlock();
      userSelectedSource = true;
      setInputSourceUI("live");
    });

    document.getElementById("btn-src-sim").addEventListener("click", () => {
      audioEngine.unlock();
      userSelectedSource = true;
      setInputSourceUI("sim");
    });

    document.getElementById("btn-master-bind").addEventListener("click", async () => {
      await postJson("/api/command", { node: "stm1", cmd: "!BIND" });
    });

    document.getElementById("btn-rescan-ports").addEventListener("click", async () => {
      const res = await postJson("/api/ports/rescan", {});
      if (res && res.state) applyServerState(res.state);
    });
  }

  function setInputSourceUI(src) {
    stageCtrl.setInputSource(src);
    document.getElementById("btn-src-live").classList.toggle("active", src === "live");
    document.getElementById("btn-src-sim").classList.toggle("active", src === "sim");
  }

  function updateAudioButtons(mode, hwMuteConfirmed, state) {
    const pcBtn = document.getElementById("btn-audio-pc");
    const hwBtn = document.getElementById("btn-audio-hw");
    pcBtn.classList.toggle("active-gold", mode === "pc");
    hwBtn.classList.toggle("active-gold", mode === "hw");

    const badge = document.getElementById("hw-buzzer-badge");
    const text = document.getElementById("hw-buzzer-text");
    const stm1Online = Boolean(state && state.nodes && state.nodes.stm1 && state.nodes.stm1.link_status === "ONLINE");

    if (mode === "hw") {
      badge.dataset.state = "live";
      text.textContent = "HW BUZZER: LIVE";
    } else if (hwMuteConfirmed) {
      badge.dataset.state = "muted";
      text.textContent = "HW BUZZER: MUTED";
    } else if (stm1Online) {
      badge.dataset.state = "syncing";
      text.textContent = "HW BUZZER: MUTING...";
    } else {
      badge.dataset.state = "muted";
      text.textContent = "HW BUZZER: AUTO-MUTE";
    }
  }

  // ---- Stage Toolbar, Instrument Cards & Sliders ----
  function initSynthControls() {
    const playModeEl = document.getElementById("play-mode-select");
    if (playModeEl) {
      stageCtrl.setPlayMode(playModeEl.value);
      playModeEl.addEventListener("change", (e) => {
        stageCtrl.setPlayMode(e.target.value);
      });
    }

    const harmonyEl = document.getElementById("harmony-select");
    if (harmonyEl) {
      stageCtrl.setHarmonyMode(harmonyEl.value);
      harmonyEl.addEventListener("change", (e) => {
        stageCtrl.setHarmonyMode(e.target.value);
      });
    }

    const octaveEl = document.getElementById("octave-select");
    if (octaveEl) {
      stageCtrl.setOctaveShift(parseInt(octaveEl.value, 10) || 0);
      octaveEl.addEventListener("change", (e) => {
        stageCtrl.setOctaveShift(parseInt(e.target.value, 10) || 0);
      });
    }

    document.getElementById("song-select").addEventListener("change", (e) => {
      stageCtrl.setSong(e.target.value);
      const accEl = document.getElementById("playalong-acc");
      accEl.textContent = e.target.value === "free" ? "ACC --%" : "ACC 0%";
    });

    const pitchSnapEl = document.getElementById("pitch-snap-select");
    if (pitchSnapEl) {
      stageCtrl.setPitchSnapMode(pitchSnapEl.value);
      pitchSnapEl.addEventListener("change", (e) => {
        stageCtrl.setPitchSnapMode(e.target.value);
      });
    }

    const stabilizerEl = document.getElementById("stabilizer-select");
    if (stabilizerEl) {
      stageCtrl.setStabilizerMode(stabilizerEl.value);
      stabilizerEl.addEventListener("change", (e) => {
        stageCtrl.setStabilizerMode(e.target.value);
      });
    }

    const beatSyncEl = document.getElementById("beat-sync-select");
    if (beatSyncEl) {
      stageCtrl.setBeatSyncMode(beatSyncEl.value);
      beatSyncEl.addEventListener("change", (e) => {
        if (e.target.value !== "free") audioEngine.unlock();
        stageCtrl.setBeatSyncMode(e.target.value);
      });
    }

    const beatBackingEl = document.getElementById("beat-backing-select");
    if (beatBackingEl) {
      stageCtrl.setBeatBacking(beatBackingEl.value);
      beatBackingEl.addEventListener("change", (e) => {
        if (e.target.value !== "off") audioEngine.unlock();
        stageCtrl.setBeatBacking(e.target.value);
      });
    }

    const beatBpmEl = document.getElementById("beat-bpm-select");
    if (beatBpmEl) {
      stageCtrl.setBpm(Number(beatBpmEl.value) || 96);
      beatBpmEl.addEventListener("change", (e) => {
        stageCtrl.setBpm(Number(e.target.value) || 96);
      });
    }

    document.getElementById("btn-rec").addEventListener("click", () => {
      audioEngine.unlock();
      stageCtrl.toggleRecording();
    });

    document.getElementById("btn-replay").addEventListener("click", () => {
      audioEngine.unlock();
      stageCtrl.toggleReplay();
    });

    document.getElementById("btn-export-rec").addEventListener("click", () => {
      stageCtrl.exportRecordingJson();
    });

    // 6 Instrument cards + 30-instrument master selector dropdown
    const vocalBar = document.getElementById("vocal-bar");
    const cards = document.querySelectorAll(".inst-card");
    const extraInstEl = document.getElementById("extra-inst-select");

    const applyStageInstrument = (inst) => {
      if (!inst) return;
      audioEngine.unlock();
      audioEngine.setInstrument(inst);
      cards.forEach((c) => c.classList.toggle("active", c.dataset.inst === inst));
      if (extraInstEl && extraInstEl.value !== inst) {
        extraInstEl.value = inst;
      }
      if (vocalBar) vocalBar.classList.toggle("visible", inst === "vocal");
      updateAudioEngineStatus();
    };

    cards.forEach((card) => {
      card.addEventListener("click", () => {
        applyStageInstrument(card.dataset.inst);
      });
    });

    if (extraInstEl) {
      extraInstEl.addEventListener("change", (e) => {
        applyStageInstrument(e.target.value);
      });
    }

    // CHIMERA Vocal Lyrics Controls
    const VOCAL_PRESETS = {
      arirang: "아리랑 아리랑 아라리요 아리랑 고개로 넘어간다",
      twinkle: "반짝반짝 작은별 아름답게 비치네",
      canon: "라 라 라 라 솔 파 미 레 도 미 솔 도",
      english: "Hello world sing with the light of the wave",
    };
    const vocalPresetEl = document.getElementById("vocal-preset");
    const vocalModeEl = document.getElementById("vocal-mode");
    const vocalBodyEl = document.getElementById("vocal-body");
    const vocalBpmEl = document.getElementById("vocal-bpm");
    const vocalInputEl = document.getElementById("vocal-lyrics-input");
    const vocalResetEl = document.getElementById("btn-vocal-reset");
    const vocalKaraokeEl = document.getElementById("vocal-karaoke");

    const renderVocalKaraoke = (vState) => {
      if (!vocalKaraokeEl) return;
      if (vState.error) {
        vocalKaraokeEl.innerHTML = `<span class="syl-chip">${escapeHtml(vState.error)}</span>`;
        return;
      }
      if (!vState.ready) {
        vocalKaraokeEl.innerHTML = `<span class="syl-chip">CHIMERA WASM 로딩 중...</span>`;
        return;
      }
      const syls = vState.syllables || [];
      if (syls.length === 0) {
        vocalKaraokeEl.innerHTML = `<span class="syl-chip">가사를 입력하세요</span>`;
        return;
      }
      const curIdx =
        vState.activeText && syls.length > 0
          ? (vState.sylIdx - 1 + syls.length) % syls.length
          : vState.sylIdx % syls.length;
      vocalKaraokeEl.innerHTML = syls
        .map(
          (s, i) =>
            `<span class="syl-chip${i === curIdx ? " active" : ""}">${escapeHtml(s.text)}</span>`
        )
        .join("");
    };

    audioEngine.onVocalStateChange = renderVocalKaraoke;

    if (vocalPresetEl && vocalInputEl) {
      vocalPresetEl.addEventListener("change", (e) => {
        const txt = VOCAL_PRESETS[e.target.value] || VOCAL_PRESETS.arirang;
        vocalInputEl.value = txt;
        audioEngine.setVocalLyrics(txt);
      });
      vocalInputEl.addEventListener("input", (e) => {
        audioEngine.setVocalLyrics(e.target.value);
      });
    }
    if (vocalModeEl) {
      vocalModeEl.addEventListener("change", (e) => {
        audioEngine.setVocalConfig({ lyricMode: e.target.value });
      });
    }
    if (vocalBodyEl) {
      vocalBodyEl.addEventListener("change", (e) => {
        audioEngine.setVocalConfig({ body: e.target.value });
      });
    }
    if (vocalBpmEl) {
      vocalBpmEl.addEventListener("change", (e) => {
        audioEngine.setVocalConfig({ bpm: Number(e.target.value) });
      });
    }
    if (vocalResetEl) {
      vocalResetEl.addEventListener("click", () => {
        audioEngine.resetVocalCursor();
      });
    }

    // Sliders
    const volSlider = document.getElementById("slider-vol");
    const vibSlider = document.getElementById("slider-vib");
    const revSlider = document.getElementById("slider-rev");

    const syncSliders = () => {
      const v = Number(volSlider.value);
      const b = Number(vibSlider.value);
      const r = Number(revSlider.value);
      document.getElementById("val-vol").textContent = v + "%";
      document.getElementById("val-vib").textContent = b + "%";
      document.getElementById("val-rev").textContent = r + "%";
      audioEngine.setParams({ volume: v / 100, vibrato: b / 100, reverb: r / 100 });
    };

    volSlider.addEventListener("input", syncSliders);
    vibSlider.addEventListener("input", syncSliders);
    revSlider.addEventListener("input", syncSliders);
    syncSliders();
  }

  function updateAudioEngineStatus() {
    const el = document.getElementById("audio-engine-status");
    if (!el) return;
    if (audioEngine.audioMode === "hw") {
      el.textContent = "PC SYNTH MUTED (HW MODE)";
    } else if (audioEngine.isUnlocked()) {
      el.textContent = "LIVE · " + audioEngine.instrument.toUpperCase();
    } else {
      el.textContent = "READY · CLICK STAGE";
    }
  }

  function bindAutoAudioUnlock() {
    const tryUnlock = () => {
      try {
        audioEngine.unlock();
      } catch (_) {}
      updateAudioEngineStatus();
      if (audioEngine.isUnlocked()) {
        document.removeEventListener("pointerdown", tryUnlock, true);
        document.removeEventListener("keydown", tryUnlock, true);
      }
    };
    tryUnlock();
    if (!audioEngine.isUnlocked()) {
      document.addEventListener("pointerdown", tryUnlock, { capture: true, passive: true });
      document.addEventListener("keydown", tryUnlock, { capture: true, passive: true });
    }
  }

  function updateStageKpis(t) {
    latestStageTelemetry = t;
    // Route live ultrasonic telemetry to Tab 5 ONLY when looppad tab is active (AUD-16)
    if (activeTab === "looppad" && loopPadUI) {
      loopPadUI.ingestTelemetry(t);
    }
    if (activeTab !== "stage") return;
    if (t && t.active && !audioEngine.isUnlocked()) {
      try {
        audioEngine.unlock();
      } catch (_) {}
    }

    const vocalSyl = audioEngine.getCurrentVocalSyllableText();
    const noteText = vocalSyl && t.active ? `${vocalSyl} · ${t.note || "---"}` : (t.note || "---");
    document.getElementById("kpi-note").textContent = noteText;
    document.getElementById("kpi-hz").textContent = t.hz > 0 ? Math.round(t.hz) + " Hz" : "0 Hz";
    document.getElementById("kpi-z").textContent = Math.round(t.zMm || 0) + " mm";
    document.getElementById("kpi-hands").textContent = String(t.hands || 0);
    if (stageCtrl.songKey !== "free") {
      document.getElementById("playalong-acc").textContent = "ACC " + t.accuracyPct + "%";
    }
    updateAudioEngineStatus();
  }

  function updateRecorderButtons(recState) {
    const btnRec = document.getElementById("btn-rec");
    const btnReplay = document.getElementById("btn-replay");
    const btnExport = document.getElementById("btn-export-rec");
    const countEl = document.getElementById("rec-count");

    btnRec.textContent = recState.recording ? "STOP REC" : "REC";
    btnRec.classList.toggle("is-danger", recState.recording);

    btnReplay.textContent = recState.replaying ? "STOP" : "REPLAY";
    btnReplay.classList.toggle("is-active", recState.replaying);
    btnReplay.disabled = recState.frameCount === 0 && !recState.replaying;

    btnExport.disabled = recState.frameCount === 0;
    countEl.textContent = recState.frameCount + "F";
  }

  // ---- Dynamic Nano Banana Asset Hydration (Zero 404s when absent) ----
  function syncAvailableAssets(avail) {
    if (!avail) return;
    if (avail["orchestra-stage.png"]) {
      stageCtrl.setStageAssetAvailable(true);
    }
    document.querySelectorAll(".inst-card[data-asset]").forEach((card) => {
      const assetFile = card.dataset.asset;
      if (avail[assetFile] && !loadedInstAssets.has(assetFile)) {
        loadedInstAssets.add(assetFile);
        const img = document.createElement("img");
        img.className = "inst-bg-img";
        img.src = "/assets/" + assetFile;
        img.alt = "";
        img.loading = "lazy";
        card.insertBefore(img, card.firstChild);
      }
    });
  }

  // ---- Tab 2: HW Control & LCD Decks ----
  function buildHwControlDecks() {
    const grid = document.getElementById("hw-deck-grid");
    grid.innerHTML = BOARD_DECK_CONFIG.map((cfg) => {
      const btnHtml = cfg.buttons
        .map(
          (b) => `
          <div class="vbtn-unit">
            <div class="vbtn-head">
              <span>${b.name}</span>
              <span class="vbtn-pin mono">${b.pin}</span>
            </div>
            <div class="vbtn-caption">${b.caption}</div>
            <div class="vbtn-actions">
              <button type="button" class="vbtn-short" data-vbtn-node="${cfg.id}" data-vbtn-idx="${b.idx}" data-vbtn-press="short">SHORT</button>
              <button type="button" class="vbtn-long" data-vbtn-node="${cfg.id}" data-vbtn-idx="${b.idx}" data-vbtn-press="long">1.5s LONG</button>
            </div>
          </div>`
        )
        .join("");

      const quickHtml = cfg.quickCmds
        .map(
          (q) =>
            `<button type="button" class="btn-secondary mono" data-qcmd-node="${cfg.id}" data-qcmd-val="${q.cmd}">${q.label}</button>`
        )
        .join("");

      return `
        <article class="panel-card hw-card" id="hw-card-${cfg.id}">
          <div class="hw-card-top">
            <div class="hw-title">
              <strong class="mono">${cfg.title}</strong>
              <span>${cfg.role}</span>
            </div>
            <span class="badge badge-disconnected mono" id="hw-badge-${cfg.id}">DISCONNECTED</span>
          </div>

          <div class="lcd-bezel">
            <div class="lcd-meta mono">
              <span>16x2 HD44780 I2C1 MIRROR</span>
              <span id="lcd-status-${cfg.id}">LCD --</span>
            </div>
            <div class="lcd-screen" id="lcd-screen-${cfg.id}">                \n                </div>
          </div>

          <div class="btn-deck">${btnHtml}</div>

          <div class="hw-metrics mono" id="hw-metrics-${cfg.id}">
            <div class="metric-box"><span class="metric-k">STATE</span><span class="metric-v">--</span></div>
            <div class="metric-box"><span class="metric-k">PORT</span><span class="metric-v">OFFLINE</span></div>
            <div class="metric-box"><span class="metric-k">DIAG</span><span class="metric-v">0</span></div>
          </div>

          <div class="hw-quick-bar">${quickHtml}</div>
        </article>`;
    }).join("");

    grid.addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-vbtn-node]");
      if (btn) {
        await postJson("/api/button", {
          node: btn.dataset.vbtnNode,
          idx: Number(btn.dataset.vbtnIdx),
          press: btn.dataset.vbtnPress,
        });
        return;
      }
      const qbtn = e.target.closest("button[data-qcmd-node]");
      if (qbtn) {
        await postJson("/api/command", {
          node: qbtn.dataset.qcmdNode,
          cmd: qbtn.dataset.qcmdVal,
        });
      }
    });
  }

  function updateHwDecks(state) {
    if (!state || !state.nodes) return;
    ["stm1", "stm2_i", "stm2_o"].forEach((nid) => {
      const nd = state.nodes[nid];
      if (!nd) return;

      const badge = document.getElementById("hw-badge-" + nid);
      if (badge) {
        const st = nd.link_status || "DISCONNECTED";
        badge.textContent = (nd.port ? nd.port + " · " : "") + st;
        badge.className = "badge mono " + (st === "ONLINE" ? "badge-ok" : st === "STALE" ? "badge-stale" : "badge-disconnected");
      }

      const lcdStatus = document.getElementById("lcd-status-" + nid);
      const lcdScreen = document.getElementById("lcd-screen-" + nid);
      if (lcdStatus && lcdScreen) {
        lcdStatus.textContent = nd.link_status === "ONLINE" ? (nd.lcd_ok ? "I2C1 OK" : "I2C1 NACK") : "OFFLINE";
        const r0 = (nd.lcd_r0 || "").padEnd(16, " ").slice(0, 16);
        const r1 = (nd.lcd_r1 || "").padEnd(16, " ").slice(0, 16);
        lcdScreen.textContent = r0 + "\n" + r1;
      }

      const metricsEl = document.getElementById("hw-metrics-" + nid);
      if (metricsEl) {
        let items = [];
        if (nid === "stm1") {
          items = [
            ["STATE", nd.state],
            ["EXEC", nd.exec_us + " us"],
            ["MUTE", nd.mute ? "MUTED" : "LIVE"],
            ["SCALE", nd.scale],
            ["LINK I/O", `${nd.pi}/${nd.po}`],
            ["CRC I/O", `${nd.crc_err_i}/${nd.crc_err_o}`],
          ];
        } else if (nid === "stm2_i") {
          items = [
            ["STATE", nd.state],
            ["SCAN", nd.scan_hz + " Hz"],
            ["CEILING", nd.ceiling_mm + " mm"],
            ["CAL", nd.cal ? "DONE" : "RAW"],
            ["CRC ERR", String(nd.crc_err)],
            ["PIN HEX", "0x" + nd.pin_hex],
          ];
        } else {
          items = [
            ["STATE", nd.state],
            ["WAVE", nd.wave_preset],
            ["SOFTST", "0x" + nd.soft_hex],
            ["CRC ERR", String(nd.crc_err)],
            ["S1..S3", (nd.servos_us || []).slice(0, 3).join("/")],
            ["S4..S6", (nd.servos_us || []).slice(3, 6).join("/")],
          ];
        }
        metricsEl.innerHTML = items
          .map(
            ([k, v]) =>
              `<div class="metric-box"><span class="metric-k">${escapeHtml(k)}</span><span class="metric-v">${escapeHtml(v)}</span></div>`
          )
          .join("");
      }
    });
  }

  // ---- Tab 3: Pin Diagnostics Scorecard ----
  function initPinDiagnostics() {
    document.getElementById("btn-refresh-pins").addEventListener("click", async () => {
      await Promise.all([
        postJson("/api/command", { node: "stm1", cmd: "!STAT" }),
        postJson("/api/command", { node: "stm2_i", cmd: "!STAT" }),
        postJson("/api/command", { node: "stm2_o", cmd: "!STAT" }),
      ]);
      try {
        const res = await fetch("/api/state");
        if (res.ok) applyServerState(await res.json());
      } catch (_) {}
    });

    const filterGrp = document.getElementById("pin-filter-group");
    filterGrp.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-board]");
      if (!btn) return;
      pinBoardFilter = btn.dataset.board;
      filterGrp.querySelectorAll("button").forEach((b) =>
        b.classList.toggle("active", b.dataset.board === pinBoardFilter)
      );
      if (latestState) renderPinScorecard(latestState.pin_scorecard);
    });
  }

  function renderPinScorecard(scorecard) {
    if (!scorecard) return;
    const sum = scorecard.summary || {};
    document.getElementById("pin-kpi-pass").textContent = String(sum.pass ?? 0);
    document.getElementById("pin-kpi-warn").textContent = String(sum.warn ?? 0);
    document.getElementById("pin-kpi-fault").textContent = String(sum.fault ?? 0);
    document.getElementById("pin-kpi-disc").textContent = String(sum.disconnected ?? 0);
    document.getElementById("pin-kpi-total").textContent = String(sum.total ?? 0);

    const tbody = document.getElementById("pin-table-body");
    const rows = (scorecard.rows || []).filter(
      (r) => pinBoardFilter === "ALL" || r.board === pinBoardFilter
    );

    tbody.innerHTML = rows
      .map((r) => {
        const stLower = String(r.status || "disconnected").toLowerCase();
        const specClass = r.spec.includes("5V-FT")
          ? "spec-ft"
          : r.spec.includes("3.3V-ONLY")
          ? "spec-forbidden"
          : "";
        return `
          <tr>
            <td class="mono">${escapeHtml(r.board)}</td>
            <td class="mono" style="color:var(--text-0);font-weight:700;">${escapeHtml(r.pin)}</td>
            <td class="mono">${escapeHtml(r.header)}</td>
            <td>${escapeHtml(r.function)}</td>
            <td class="mono ${specClass}">${escapeHtml(r.spec)}</td>
            <td class="mono">${escapeHtml(r.value)}</td>
            <td><span class="badge badge-${escapeHtml(stLower)} mono">${escapeHtml(r.status)}</span></td>
          </tr>`;
      })
      .join("");
  }

  // ---- Tab 4: Live Logs Console ----
  function initLogControls() {
    const filterGrp = document.getElementById("log-filter-group");
    filterGrp.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-log-board]");
      if (!btn) return;
      logBoardFilter = btn.dataset.logBoard;
      filterGrp.querySelectorAll("button").forEach((b) =>
        b.classList.toggle("active", b.dataset.logBoard === logBoardFilter)
      );
      renderLogs();
    });

    document.getElementById("log-search").addEventListener("input", renderLogs);
    document.getElementById("log-hide-highrate").addEventListener("change", renderLogs);

    const pauseBtn = document.getElementById("btn-log-pause");
    pauseBtn.addEventListener("click", () => {
      logPaused = !logPaused;
      pauseBtn.textContent = logPaused ? "재개" : "일시정지";
      pauseBtn.classList.toggle("is-active", logPaused);
      if (!logPaused) renderLogs();
    });

    document.getElementById("btn-log-clear").addEventListener("click", () => {
      logBuffer.length = 0;
      renderLogs();
    });

    document.getElementById("tx-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const node = document.getElementById("tx-node").value;
      const input = document.getElementById("tx-input");
      const cmd = input.value.trim();
      if (!cmd) return;
      await postJson("/api/command", { node, cmd });
      input.value = "";
    });
  }

  function appendLogs(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    for (let i = 0; i < items.length; i++) {
      logBuffer.push(items[i]);
    }
    if (logBuffer.length > MAX_LOG_ITEMS) {
      logBuffer.splice(0, logBuffer.length - MAX_LOG_ITEMS);
    }
    if (!logPaused && document.getElementById("panel-logs").classList.contains("active")) {
      renderLogs();
    }
  }

  function renderLogs() {
    const container = document.getElementById("log-console");
    if (!container) return;
    const query = (document.getElementById("log-search").value || "").trim().toLowerCase();
    const hideHigh = document.getElementById("log-hide-highrate").checked;

    const filtered = logBuffer.filter((e) => {
      if (logBoardFilter !== "ALL" && e.node !== logBoardFilter) return false;
      if (hideHigh && e.dir === "RX") {
        if (
          e.line.startsWith("$PLAY,") ||
          e.line.startsWith("$STAT1,") ||
          e.line.startsWith("$STATI,") ||
          e.line.startsWith("$STATO,")
        ) {
          return false;
        }
      }
      if (query && !e.line.toLowerCase().includes(query) && !e.node.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });

    const tail = filtered.slice(-250);
    container.innerHTML = tail
      .map(
        (e) =>
          `<div class="log-line">` +
          `<span class="log-ts">${escapeHtml(e.ts)}</span>` +
          `<span class="log-tag ${escapeHtml(e.node)}">${escapeHtml(e.node.toUpperCase())}</span>` +
          `<span class="log-dir ${escapeHtml(e.dir)}">${escapeHtml(e.dir)}</span>` +
          `<span class="log-text">${escapeHtml(e.line)}</span>` +
          `</div>`
      )
      .join("");
    container.scrollTop = container.scrollHeight;
  }

  // ---- Apply Server State Snapshot ----
  function applyServerState(state) {
    if (!state) return;
    latestState = state;

    // 1. Update 3-node status pills
    ["stm1", "stm2_i", "stm2_o"].forEach((nid) => {
      const nd = state.nodes && state.nodes[nid];
      const pill = document.getElementById("pill-" + nid);
      const portEl = document.getElementById("pill-port-" + nid);
      if (pill && nd) {
        pill.dataset.status = nd.link_status || "DISCONNECTED";
        portEl.textContent = nd.port || "OFFLINE";
      }
    });

    // 2. Sync audio routing & STM1 hardware mute confirmation
    const mode = state.audio_mode || "pc";
    if (audioEngine.audioMode !== mode) {
      audioEngine.setAudioMode(mode);
    }
    updateAudioButtons(mode, Boolean(state.hw_mute_confirmed), state);

    // 3. Feed hardware play & servo twins into stage controller
    const servos = state.nodes && state.nodes.stm2_o ? state.nodes.stm2_o.servos_us : null;
    stageCtrl.updateHardwareState(state.play, servos);
    if (!userSelectedSource && !autoSwitchedToLive && state.play && state.play.fresh) {
      autoSwitchedToLive = true;
      setInputSourceUI("live");
    }

    // 4. Hydrate Nano Banana PNG assets only when present on server
    syncAvailableAssets(state.available_assets);

    // 5. Update active secondary tabs
    updateHwDecks(state);
    if (document.getElementById("panel-pins").classList.contains("active")) {
      renderPinScorecard(state.pin_scorecard);
    }
  }

  // ---- WebSocket Stream with Graceful Backoff ----
  function connectWebSocket() {
    const wsPill = document.getElementById("ws-pill");
    const wsText = document.getElementById("ws-status-text");
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws`;

    try {
      ws = new WebSocket(url);
    } catch (_) {
      return;
    }

    ws.onopen = () => {
      wsRetryMs = 500;
      wsPill.dataset.ws = "open";
      wsText.textContent = "WS 50Hz LIVE";
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.state) applyServerState(msg.state);
        if (msg.logs && msg.logs.length > 0) appendLogs(msg.logs);
      } catch (_) {}
    };

    ws.onclose = () => {
      wsPill.dataset.ws = "closed";
      wsText.textContent = "WS RECONNECTING";
      setTimeout(connectWebSocket, wsRetryMs);
      wsRetryMs = Math.min(wsRetryMs * 1.6, 4000);
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch (_) {}
    };
  }

  // ---- Boot Sequence ----
  async function boot() {
    initTabs();
    initTopControls();
    initSynthControls();
    buildHwControlDecks();
    initPinDiagnostics();
    initLogControls();
    if (typeof window.PrismLoopPadUI === "function") {
      loopPadUI = new window.PrismLoopPadUI({
        audioEngine,
        stageCtrl,
        getLatestTelemetry: () => latestStageTelemetry,
      });
      window.prismLoopPadUI = loopPadUI;
    }

    // Sync local PrismCatalog immediately, then hydrate asynchronously from /api/catalog
    syncCatalogSelectors();
    hydrateCatalogFromServer();

    // Optional deep-link tab selection (?tab=looppad or #looppad)
    try {
      const reqTab =
        new URLSearchParams(window.location.search).get("tab") ||
        (window.location.hash ? window.location.hash.replace(/^#/, "") : "");
      if (reqTab && document.querySelector(`.tab-btn[data-tab="${reqTab}"]`)) {
        switchTab(reqTab);
      } else {
        stageCtrl.setAudioOwned(true);
        stageCtrl.setRenderActive(true);
      }
    } catch (_) {}

    // Hydrate immediately via REST so first paint has complete pin catalog & state
    try {
      const res = await fetch("/api/state");
      if (res.ok) {
        const state = await res.json();
        applyServerState(state);
        renderPinScorecard(state.pin_scorecard);
      }
    } catch (_) {}

    bindAutoAudioUnlock();
    stageCtrl.start();
    connectWebSocket();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
