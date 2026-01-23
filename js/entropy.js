/**
 * EntropyEngine — Per-node Shannon entropy calculator.
 *
 * Entropy = -Σ p(x) * log2(p(x))
 *
 * Low entropy (e.g. 0.0–1.5 bits) = repetitive/structured data  → cool blue
 * High entropy (e.g. 3.5–4.0 bits) = random/encrypted data      → hot red
 *
 * This is the core of our anomaly detection: normal ECU traffic has
 * predictable, low-entropy payloads. An attack, corrupt node, or
 * replay injection shows up as sudden entropy spikes.
 */
export class EntropyEngine {
  constructor(windowSize = 64) {
    this.windowSize = windowSize;
    // Per-node sliding window of payload bytes
    this.windows = {};
    // Per-node latest entropy value (0.0 – 1.0 normalised)
    this.levels  = {};
    // History for spark-line display (last 60 values)
    this.history = {};
  }

  /** Feed a new frame's payload bytes for a node */
  update(nodeId, dataBytes) {
    if (!this.windows[nodeId]) {
      this.windows[nodeId] = [];
      this.history[nodeId] = [];
    }
    const win = this.windows[nodeId];
    for (const byte of dataBytes) {
      win.push(byte);
      if (win.length > this.windowSize) win.shift();
    }
    const e = this._shannonEntropy(win);
    // Max possible entropy for byte values 0-255 is 8 bits
    const normalised = Math.min(e / 8.0, 1.0);
    this.levels[nodeId] = normalised;

    const hist = this.history[nodeId];
    hist.push(normalised);
    if (hist.length > 60) hist.shift();

    return normalised;
  }

  /** Get current 0-1 entropy level for node */
  getLevel(nodeId) {
    return this.levels[nodeId] ?? 0;
  }

  /** Get spark-line history array for node */
  getHistory(nodeId) {
    return this.history[nodeId] ?? [];
  }

  /** Shannon H = -Σ p * log2(p) over byte distribution  */
  _shannonEntropy(bytes) {
    if (bytes.length === 0) return 0;
    const freq = new Uint32Array(256);
    for (const b of bytes) freq[b]++;
    let h = 0;
    const n = bytes.length;
    for (let i = 0; i < 256; i++) {
      if (freq[i] === 0) continue;
      const p = freq[i] / n;
      h -= p * Math.log2(p);
    }
    return h;
  }

  /**
   * Returns a THREE.Color-compatible hex string for a given entropy level.
   * 0.0  → #0080FF (cool blue, normal)
   * 0.5  → #FFD700 (amber, suspicious)
   * 1.0  → #FF1744 (red, anomalous)
   */
  static levelToColor(level) {
    // Lerp: blue → amber → red
    let r, g, b;
    if (level < 0.5) {
      const t = level * 2;
      r = Math.round(0   + t * (255 - 0));
      g = Math.round(128 + t * (215 - 128));
      b = Math.round(255 + t * (0   - 255));
    } else {
      const t = (level - 0.5) * 2;
      r = 255;
      g = Math.round(215 + t * (23 - 215));
      b = Math.round(0   + t * (68 - 0));
    }
    return `rgb(${r},${g},${b})`;
  }
}
