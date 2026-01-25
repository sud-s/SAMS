/**
 * audio.js — Procedural Web Audio Engine for Aura-Bus.
 *
 * Generates synthesized sounds in response to bus events:
 *  • Normal frames    → subtle resonant click (low, barely audible)
 *  • Heartbeat IDs    → rhythmic sub-bass pulse (40 Hz, gated)
 *  • Error frames     → dissonant detune chord (jarring)
 *  • Node silence     → pitch-drop "flatline" drone (gradual)
 *  • Error storm      → chaotic noise burst with distortion
 */
export class AudioEngine {
  constructor() {
    this.ctx        = null;
    this.masterGain = null;
    this.enabled    = false;

    // Track last-heard time per node (for flatline detection)
    this.lastSeen   = {};
    this.flatlines  = {};   // nodeId → OscillatorNode (playing flatline)

    // Heartbeat gate tracker
    this._heartbeatTimer = 0;
  }

  /** Must be called from a user-gesture handler (button click, etc.) */
  init() {
    if (this.ctx) return;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.4;
    this.masterGain.connect(this.ctx.destination);
    this.enabled = true;
  }

  setEnabled(v) {
    this.enabled = v;
    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(v ? 0.4 : 0, this.ctx.currentTime, 0.1);
    }
  }

  /** Called every frame with a new CAN frame */
  onFrame(frame) {
    if (!this.enabled || !this.ctx) return;
    this.lastSeen[frame.nodeId] = this.ctx.currentTime;

    // Stop any flatline for this node
    if (this.flatlines[frame.nodeId]) {
      this._stopFlatline(frame.nodeId);
    }

    // Heartbeat nodes: kernel + CPU package → sub-bass pulse
    if (frame.nodeId === 'kernel' || frame.nodeId === 'cpu_pkg' ||
        frame.nodeId === 'engine' || frame.nodeId === 'abs') {
      this._heartbeat();
      return;
    }

    // Other data frames → subtle tick
    this._tick(frame.bus);
  }

  onError(frame) {
    if (!this.enabled || !this.ctx) return;
    this._errorChord();
  }

  onErrorStorm() {
    if (!this.enabled || !this.ctx) return;
    this._stormBurst();
  }

  /** Call periodically (e.g. every second) to detect silent nodes */
  checkSilence(nodeIds) {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    for (const id of nodeIds) {
      const last = this.lastSeen[id] ?? 0;
      if (now - last > 5 && !this.flatlines[id]) {
        this._startFlatline(id);
      }
    }
  }

  // ── Private synthesis methods ────────────────────────────────────────────────

  _heartbeat() {
    const now = this.ctx.currentTime;
    // Throttle to ~2 per second
    if (now - this._heartbeatTimer < 0.45) return;
    this._heartbeatTimer = now;

    const osc  = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 42;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.6, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.36);
  }

  _tick(bus) {
    const now = this.ctx.currentTime;
    // Frequency map covers both system bus names and legacy CAN bus names
    const freqMap = {
      // System topology buses
      pcie: 900, ddr: 600, net: 1400, sata: 700, sys: 1100,
      // Legacy CAN buses
      powertrain: 800, body: 1200, adas: 1600, safety: 600, diagnostic: 400, gateway: 1000,
    };
    const freq = freqMap[bus] ?? 900;
    const osc  = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.04, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  _errorChord() {
    const now = this.ctx.currentTime;
    const baseFreqs = [220, 277, 330, 415]; // diminished-ish chord
    for (const f of baseFreqs) {
      const osc  = this.ctx.createOscillator();
      const dist = this.ctx.createWaveShaper();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.value = f + (Math.random() - 0.5) * 20;
      dist.curve = this._makeDistCurve(80);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
      osc.connect(dist);
      dist.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.55);
    }
  }

  _stormBurst() {
    const now = this.ctx.currentTime;
    // White noise burst
    const bufSz  = this.ctx.sampleRate * 1.5;
    const buffer = this.ctx.createBuffer(1, bufSz, this.ctx.sampleRate);
    const data   = buffer.getChannelData(0);
    for (let i = 0; i < bufSz; i++) data[i] = (Math.random() * 2 - 1) * 0.3;
    const src  = this.ctx.createBufferSource();
    const filt = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    src.buffer = buffer;
    filt.type = 'bandpass';
    filt.frequency.value = 800;
    filt.Q.value = 0.5;
    gain.gain.setValueAtTime(0.5, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
    src.connect(filt);
    filt.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    // Repeating error chords during storm
    for (let i = 0; i < 5; i++) {
      setTimeout(() => this._errorChord(), i * 250);
    }
  }

  _startFlatline(nodeId) {
    const now  = this.ctx.currentTime;
    const osc  = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.linearRampToValueAtTime(120, now + 4); // pitch drop
    gain.gain.setValueAtTime(0.08, now);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    this.flatlines[nodeId] = { osc, gain };
  }

  _stopFlatline(nodeId) {
    const fl = this.flatlines[nodeId];
    if (!fl) return;
    const now = this.ctx.currentTime;
    fl.gain.gain.setTargetAtTime(0, now, 0.1);
    try { fl.osc.stop(now + 0.3); } catch(e) {}
    delete this.flatlines[nodeId];
  }

  _makeDistCurve(amount) {
    const samples = 256;
    const curve   = new Float32Array(samples);
    const deg     = Math.PI / 180;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = ((3 + amount) * x * 20 * deg) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }
}
