(() => {
  // prism_bridge_entry.ts
  var enc = new TextEncoder;
  var dec = new TextDecoder;
  var wasmMod = null;
  var wasmExp = null;
  async function initChimera(url) {
    if (wasmExp)
      return;
    const res = await fetch(url);
    if (!res.ok)
      throw new Error(`chimera: ${url}: HTTP ${res.status}`);
    const mod = await WebAssembly.compile(await res.arrayBuffer());
    wasmExp = (await WebAssembly.instantiate(mod, {})).exports;
    wasmMod = mod;
  }
  function chimeraModule() {
    if (!wasmMod)
      throw new Error("chimera wasm not loaded");
    return wasmMod;
  }
  function call(fn, args = {}) {
    if (!wasmExp)
      throw new Error("chimera wasm not loaded");
    const e = wasmExp;
    const bytes = enc.encode(JSON.stringify({ fn, ...args }));
    const p = e.chimera_alloc(bytes.length);
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes);
    const status = e.chimera_call(p, bytes.length);
    e.chimera_free(p, bytes.length);
    const out = dec.decode(new Uint8Array(e.memory.buffer, e.chimera_result_ptr(), e.chimera_result_len()));
    const v = JSON.parse(out);
    if (status !== 0)
      throw new Error(`chimera ${fn}: ${v.error}`);
    return v;
  }
  var BODIES = {
    female: { female: 1, child: 0 },
    male: { female: 0, child: 0 },
    child: { female: 0.4, child: 1 }
  };
  async function fetchGzText(url) {
    const res = await fetch(url);
    if (!res.ok)
      throw new Error(`${url}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes[0] === 31 && bytes[1] === 139) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      return new Response(stream).text();
    }
    return new TextDecoder().decode(bytes);
  }

  class ChimeraVocalBridge {
    ctx = null;
    node = null;
    masterGain = null;
    ready = false;
    loading = null;
    g2pLoaded = false;
    bodyName = "female";
    body = BODIES.female;
    volume = 0.85;
    vibratoCents = 24;
    tagSeq = 1;
    schedId = 1;
    async init() {
      if (this.ready) {
        if (this.ctx && this.ctx.state === "suspended") {
          await this.ctx.resume().catch(() => {});
        }
        return;
      }
      if (this.loading)
        return this.loading;
      this.loading = (async () => {
        await initChimera("/chimera/chimera.wasm");
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtx({ sampleRate: 48000 });
        this.ctx = ctx;
        await ctx.audioWorklet.addModule("/chimera/chimera-worklet.js");
        const node = new AudioWorkletNode(ctx, "chimera", {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          processorOptions: { module: chimeraModule() }
        });
        const gain = ctx.createGain();
        gain.gain.value = this.volume;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -8;
        comp.ratio.value = 5;
        comp.attack.value = 0.004;
        comp.release.value = 0.14;
        node.connect(gain);
        gain.connect(comp);
        comp.connect(ctx.destination);
        this.node = node;
        this.masterGain = gain;
        node.port.postMessage({ type: "telemetry", enabled: false });
        node.port.postMessage({ type: "body", body: this.body });
        node.port.postMessage({ type: "sungVibrato", cents: this.vibratoCents });
        this.ready = true;
        if (ctx.state === "suspended") {
          ctx.resume().catch(() => {});
        }
        fetchGzText("/chimera/cmudict.txt.gz").then((text) => {
          call("g2pLoad", { text });
          this.g2pLoaded = true;
        }).catch(() => {});
      })();
      this.loading.catch(() => {
        this.loading = null;
      });
      return this.loading;
    }
    parseLyrics(text, lang = "en") {
      if (!this.ready)
        return [];
      try {
        return call("lyricsToSyllables", { text: text || "", lang });
      } catch {
        return [];
      }
    }
    setBody(name) {
      if (name in BODIES) {
        this.bodyName = name;
        this.body = BODIES[name];
        if (this.node) {
          this.node.port.postMessage({ type: "body", body: this.body });
        }
      }
    }
    setVolume(vol) {
      this.volume = Math.max(0, Math.min(1.2, vol));
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
      }
    }
    setVibratoDepth(depth01) {
      this.vibratoCents = Math.round(Math.max(0, Math.min(1, depth01)) * 55);
      if (this.node) {
        this.node.port.postMessage({ type: "sungVibrato", cents: this.vibratoCents });
      }
    }
    noteOn(syl, midi, legatoFrom) {
      if (!this.ready || !this.node)
        return 0;
      const tag = this.tagSeq++;
      const gestures = call("planNoteOn", {
        syl,
        midi,
        options: {
          body: this.body,
          vibrato: this.vibratoCents,
          tag,
          ...legatoFrom ? { legatoFrom } : {}
        }
      });
      this.node.port.postMessage({
        type: "schedule",
        gestures,
        segments: [],
        end: 0,
        id: this.schedId++,
        replace: true,
        lead: 0.015
      });
      return tag;
    }
    melisma(midi, tag) {
      if (!this.ready || !this.node || !tag)
        return;
      const gestures = call("planMelisma", {
        midi,
        options: {
          vibrato: this.vibratoCents,
          tag
        }
      });
      this.node.port.postMessage({
        type: "schedule",
        gestures,
        segments: [],
        end: 0,
        id: this.schedId++,
        replace: false,
        lead: 0.012
      });
    }
    noteOff(syl, midi, tag) {
      if (!this.ready || !this.node)
        return;
      if (tag) {
        this.node.port.postMessage({ type: "release", tag });
      }
      if (syl) {
        try {
          const gestures = call("planNoteOff", { syl, midi, body: this.body });
          this.node.port.postMessage({
            type: "schedule",
            gestures,
            segments: [],
            end: 0,
            id: this.schedId++,
            replace: false,
            lead: 0.01
          });
        } catch {}
      }
    }
    stopAll() {
      if (!this.ready || !this.node)
        return;
      this.node.port.postMessage({ type: "stopSpeech" });
    }
  }
  window.ChimeraVocalBridge = new ChimeraVocalBridge;
})();
