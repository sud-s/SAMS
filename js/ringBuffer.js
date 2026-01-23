/**
 * RingBuffer — Fixed-capacity circular telemetry store.
 * Stores the last `capacity` CAN/LIN frames for Time Machine replay.
 * O(1) push, O(1) index access, no GC pressure after init.
 */
export class RingBuffer {
  constructor(capacity = 72000) { // ~60s at 1200 fps burst
    this.capacity = capacity;
    this.buffer   = new Array(capacity);
    this.head     = 0;   // next write index
    this.size     = 0;   // total frames stored (capped at capacity)
    this.totalPushed = 0;
  }

  /** Push a frame into the buffer */
  push(frame) {
    this.buffer[this.head] = frame;
    this.head = (this.head + 1) % this.capacity;
    if (this.size < this.capacity) this.size++;
    this.totalPushed++;
  }

  /**
   * Read frame at logical index `i` (0 = oldest, size-1 = newest).
   */
  at(i) {
    if (i < 0 || i >= this.size) return null;
    const oldest = (this.head - this.size + this.capacity) % this.capacity;
    return this.buffer[(oldest + i) % this.capacity];
  }

  /** Get all frames from startIndex to endIndex (logical) */
  slice(startIdx = 0, endIdx = this.size) {
    const result = [];
    for (let i = startIdx; i < Math.min(endIdx, this.size); i++) {
      result.push(this.at(i));
    }
    return result;
  }

  /** Latest frame */
  get latest() { return this.at(this.size - 1); }

  /** Frames within the last N milliseconds */
  getRecentMs(ms) {
    const cutoff = Date.now() - ms;
    const result = [];
    for (let i = this.size - 1; i >= 0; i--) {
      const f = this.at(i);
      if (!f || f.timestamp < cutoff) break;
      result.unshift(f);
    }
    return result;
  }

  /** Bus load: frames per second across all buses in last window (default 1s) */
  getBusLoad(windowMs = 1000) {
    const recent = this.getRecentMs(windowMs);
    const loads = {};
    const counts = {};
    for (const f of recent) {
      counts[f.bus] = (counts[f.bus] || 0) + 1;
    }
    for (const [bus, count] of Object.entries(counts)) {
      // Max theoretical frame rates per bus type (system topology)
      const maxRate = {
        pcie: 200,   // CPU cores + NVMe + GPU at 5 Hz each (~60 msg/s)
        ddr:  60,    // RAM channels + swap at 5 Hz each
        net:  40,    // Ethernet + Wi-Fi at 3 Hz each
        sata: 20,    // SATA at 2 Hz
        sys:  30,    // Kernel + entropy at ~7 Hz combined
        // Legacy CAN bus names (bridge.py / vcan mode)
        powertrain: 350, body: 100, adas: 50, safety: 20, diagnostic: 10, lin: 40,
      };
      loads[bus] = Math.min((count / (windowMs / 1000)) / (maxRate[bus] || 100), 1.0);
    }
    return loads;
  }

  clear() {
    this.head = 0;
    this.size = 0;
    this.totalPushed = 0;
  }
}
