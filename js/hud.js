/**
 * hud.js — HUD panels, DBC signal decoder panel, Time Machine scrubber,
 * bus load waveform wall, influence graph overlay, frame log.
 *
 * All DOM manipulation lives here — main.js stays 3D-only.
 */

export class HUD {
  constructor() {
    // Cache DOM refs
    this._nodePanel     = document.getElementById('node-panel');
    this._nodeTitle     = document.getElementById('node-title');
    this._nodeDesc      = document.getElementById('node-desc');
    this._nodeCanId     = document.getElementById('node-canid');
    this._nodeBus       = document.getElementById('node-bus');
    this._nodeFreq      = document.getElementById('node-freq');
    this._signalList    = document.getElementById('signal-list');
    this._entropyBar    = document.getElementById('entropy-bar');
    this._entropyVal    = document.getElementById('entropy-val');
    this._frameLog      = document.getElementById('frame-log');
    this._busLoadBars   = {
      pcie:    document.getElementById('load-pcie'),
      ddr:     document.getElementById('load-ddr'),
      net:     document.getElementById('load-net'),
      sata:    document.getElementById('load-sata'),
      sys:     document.getElementById('load-sys'),
    };
    this._fpsEl         = document.getElementById('fps');
    this._frameCountEl  = document.getElementById('frame-count');
    this._errorCountEl  = document.getElementById('error-count');
    this._speedLabel    = document.getElementById('speed-label');
    this._timeScrubber  = document.getElementById('time-scrubber');
    this._timeScrubLabel = document.getElementById('time-scrub-label');
    this._waveCanvas    = document.getElementById('wave-canvas');
    this._waveCtx       = this._waveCanvas?.getContext('2d');

    this._frameCount    = 0;
    this._errorCount    = 0;
    this._selectedNode  = null;

    this._waveHistory   = [];
    this._MAX_WAVE      = 200;
    this._logQueue      = [];
    this._MAX_LOG       = 60;
    this._notifications = [];

    this._initScrubber();
    this._initWaveCanvas();
    this._startNotifyLoop();
  }

  // ── Node selection (system metrics version) ───────────────────────────────────────
  showNodeMeta(node, meta, entropy) {
    this._selectedNode = node;
    if (!this._nodePanel) return;
    this._nodePanel.classList.add('visible');
    this._nodeTitle.textContent = node.name;
    this._nodeDesc.textContent  = node.description;
    this._nodeCanId.textContent = `ID: ${node.canId}`;
    this._nodeBus.textContent   = `${node.bus.toUpperCase()} bus`;
    this._nodeFreq.textContent  = `${node.frequency} Hz`;

    // Entropy bar
    const pct   = Math.round((entropy ?? 0) * 100);
    const color = this._entropyColor(entropy ?? 0);
    if (this._entropyBar) {
      this._entropyBar.style.width      = `${pct}%`;
      this._entropyBar.style.background = color;
    }
    if (this._entropyVal) this._entropyVal.textContent = `Entropy: ${pct}%`;

    // Build signal rows from meta object
    if (!this._signalList) return;
    this._signalList.innerHTML = '';
    const metrics = [
      { key: 'usage_pct',   label: 'Usage',     unit: '%',    max: 100 },
      { key: 'temp_c',      label: 'Temp',      unit: '°C',   max: 110 },
      { key: 'freq_mhz',   label: 'Clock',     unit: 'MHz',  max: 5000 },
      { key: 'used_mb',    label: 'Used',      unit: 'MB',   max: meta.total_mb ?? 16384 },
      { key: 'read_mbps',  label: 'Read',      unit: 'MB/s', max: 3500 },
      { key: 'write_mbps', label: 'Write',     unit: 'MB/s', max: 3500 },
      { key: 'rx_kbps',   label: 'RX',        unit: 'KB/s', max: 125000 },
      { key: 'tx_kbps',   label: 'TX',        unit: 'KB/s', max: 125000 },
      { key: 'bits',       label: 'Pool',      unit: 'bits', max: 4096 },
      { key: 'load1',      label: 'Load avg',  unit: '',     max: 16 },
    ];
    for (const m of metrics) {
      const val = meta[m.key];
      if (val === undefined) continue;
      const pct = Math.max(0, Math.min(1, val / m.max));
      const row = document.createElement('div');
      row.className = 'signal-row';
      row.innerHTML = `
        <div class="sig-name">${m.label}</div>
        <div class="sig-bar-outer"><div class="sig-bar" style="width:${(pct*100).toFixed(1)}%;background:${color}"></div></div>
        <div class="sig-val">${typeof val === 'number' ? val.toFixed(val % 1 === 0 ? 0 : 1) : val} <span class="sig-unit">${m.unit}</span></div>
      `;
      this._signalList.appendChild(row);
    }
    // Show live label if present
    if (meta.label) {
      const lbl = document.createElement('div');
      lbl.className = 'sig-live-label';
      lbl.textContent = meta.label;
      this._signalList.prepend(lbl);
    }
  }

  // Legacy compat (main.js may call showNode on old path)
  showNode(node, signals, entropy) {
    this.showNodeMeta(node, {}, entropy);
  }

  // ── Machine info (from hello message) ──────────────────────────────────────
  onMachineInfo(info) {
    const el = document.getElementById('machine-info');
    if (el && info.hostname) {
      el.textContent = `${info.hostname}  •  ${info.num_cores || '?'}c  •  ${((info.ram_total_mb || 0) / 1024).toFixed(0)} GB`;
    }
  }

  hideNode() {
    this._selectedNode = null;
    this._nodePanel?.classList.remove('visible');
  }

  _entropyColor(e) {
    if (e < 0.4) return '#00BFFF';
    if (e < 0.7) return '#FFD700';
    return '#FF1744';
  }

  // ── Frame log ──────────────────────────────────────────────────────────────

  logFrame(frame) {
    this._frameCount++;
    if (frame.type === 'error') this._errorCount++;

    if (this._frameCountEl) this._frameCountEl.textContent = this._frameCount.toLocaleString();
    if (this._errorCountEl) this._errorCountEl.textContent = this._errorCount.toLocaleString();

    if (!this._frameLog) return;

    const isError = frame.type === 'error';
    const entry   = document.createElement('div');
    entry.className = `log-entry${isError ? ' log-error' : ''}`;
    const hex = (frame.data || []).map(b => b.toString(16).padStart(2,'0').toUpperCase()).join(' ');
    entry.innerHTML = `
      <span class="log-time">${new Date(frame.timestamp).toISOString().slice(11,23)}</span>
      <span class="log-id">${frame.canId}</span>
      <span class="log-node">${frame.nodeId}</span>
      <span class="log-data">${isError ? '⚡ERR' : hex}</span>
    `;
    this._frameLog.prepend(entry);

    // Trim
    while (this._frameLog.children.length > this._MAX_LOG) {
      this._frameLog.removeChild(this._frameLog.lastChild);
    }
  }

  // ── Bus load bars ──────────────────────────────────────────────────────────

  updateBusLoad(loads) {
    for (const [bus, bar] of Object.entries(this._busLoadBars)) {
      if (!bar) continue;
      const pct = Math.round((loads[bus] ?? 0) * 100);
      bar.style.width = `${pct}%`;
      // Color: green → yellow → red
      const h = Math.round(120 - pct * 1.2);
      bar.style.background = `hsl(${h},100%,55%)`;
    }
  }

  // ── Waveform wall (canvas) ─────────────────────────────────────────────────

  _initWaveCanvas() {
    if (!this._waveCanvas) return;
    // Defer until after first layout pass so offsetWidth is non-zero
    requestAnimationFrame(() => this._resizeWave());
    window.addEventListener('resize', () => this._resizeWave());
  }

  _resizeWave() {
    if (!this._waveCanvas) return;
    this._waveCanvas.width  = this._waveCanvas.offsetWidth  * window.devicePixelRatio;
    this._waveCanvas.height = this._waveCanvas.offsetHeight * window.devicePixelRatio;
    this._waveCtx = this._waveCanvas.getContext('2d');
  }

  pushWaveSample(loads) {
    this._waveHistory.push({ ...loads, t: performance.now() });
    if (this._waveHistory.length > this._MAX_WAVE) this._waveHistory.shift();
  }

  drawWave() {
    const ctx = this._waveCtx;
    const cvs = this._waveCanvas;
    if (!ctx || !cvs) return;

    const W = cvs.width, H = cvs.height;
    ctx.clearRect(0, 0, W, H);

    const buses = [
      { key: 'pcie', color: '#FF6B35' },
      { key: 'ddr',  color: '#00E5FF' },
      { key: 'net',  color: '#39FF14' },
    ];

    const n = this._waveHistory.length;
    if (n < 2) return;

    for (const { key, color } of buses) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth   = 1.5 * window.devicePixelRatio;
      ctx.shadowColor = color;
      ctx.shadowBlur  = 6 * window.devicePixelRatio;

      for (let i = 0; i < n; i++) {
        const x   = (i / (this._MAX_WAVE - 1)) * W;
        const val = this._waveHistory[i][key] ?? 0;
        const y   = H - val * H * 0.85 - H * 0.05;
        if (i === 0) ctx.moveTo(x, y);
        else         ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Fill under line
      ctx.lineTo(W, H); ctx.lineTo(0, H);
      ctx.closePath();
      ctx.fillStyle = color + '18';
      ctx.fill();
    }
  }

  // ── FPS counter ───────────────────────────────────────────────────────────

  updateFPS(fps) {
    if (this._fpsEl) this._fpsEl.textContent = `${fps} FPS`;
  }

  // ── Time machine scrubber ─────────────────────────────────────────────────

  _initScrubber() {
    const sc = this._timeScrubber;
    if (!sc) return;
    sc.addEventListener('input', () => {
      const v = sc.value;
      if (this._timeScrubLabel) {
        const sec = Math.round((1 - v / 100) * 60);
        this._timeScrubLabel.textContent = sec === 0 ? 'LIVE' : `-${sec}s`;
      }
      this.onScrub?.(parseFloat(v) / 100); // 0=oldest,1=live
    });
  }

  getScrubberPos() {
    return this._timeScrubber ? parseFloat(this._timeScrubber.value) / 100 : 1;
  }

  // ── Speed label ────────────────────────────────────────────────────────────

  updateSpeed(v) {
    if (this._speedLabel) this._speedLabel.textContent = `${v.toFixed(1)}×`;
  }

  // ── Toast notifications ───────────────────────────────────────────────────

  notify(msg, type = 'info') {
    this._notifications.push({ msg, type, born: Date.now() });
  }

  _startNotifyLoop() {
    const el = document.getElementById('notifications');
    if (!el) return;
    setInterval(() => {
      const now = Date.now();
      this._notifications = this._notifications.filter(n => now - n.born < 4000);
      el.innerHTML = '';
      for (const n of this._notifications.slice(-4)) {
        const d = document.createElement('div');
        d.className = `notif notif-${n.type}`;
        d.textContent = n.msg;
        el.appendChild(d);
      }
    }, 200);
  }
}
