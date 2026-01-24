/**
 * simulator.js — Aura-Sys built-in system telemetry simulator.
 *
 * Web Worker. Generates realistic fake hardware metrics that mimic
 * a real Fedora machine: idle CPU, compile spike, I/O burst, GC pause.
 *
 * Produces the same JSON frame format as sys_bridge.py so the browser
 * code works identically whether data comes from here or the live bridge.
 *
 * Message protocol:
 *   → { cmd: 'pause' | 'resume' | 'setSpeed' | 'errorStorm' }
 *   ← { type: 'frame', frame: SystemFrame }
 *   ← { type: 'error', frame: ErrorFrame }
 *   ← { type: 'hello', hostname: '…', num_cores: N, ram_total_mb: N }
 */

'use strict';

// ── Simulated machine state ────────────────────────────────────────────────────
const machine = {
  // CPU
  coreUsage:   new Float32Array(8).fill(3),   // % per core
  coreClock:   new Float32Array(8).fill(1800), // MHz per core
  cpuTemp:     45,
  loadAvg:     0.3,

  // Memory
  ramUsedMb:   3200,
  ramTotalMb:  16384,
  swapUsedMb:  0,
  swapTotalMb: 8192,

  // Disk
  readMbps:    0,
  writeMbps:   0,

  // Network
  rxKbps:      0,
  txKbps:      0,

  // Entropy pool
  entropyBits: 3200,

  // Scenario clock
  t: 0,
};

// ── Scenario engine ────────────────────────────────────────────────────────────
// A sequence of "scenes" that play in rotation to simulate realistic workloads
const SCENES = [
  { name: 'idle',     duration: 15, cpu: 4,   cpuJitter: 3,  disk: 0,   net: 50  },
  { name: 'browsing', duration: 20, cpu: 18,  cpuJitter: 12, disk: 2,   net: 800 },
  { name: 'compile',  duration: 30, cpu: 88,  cpuJitter: 8,  disk: 15,  net: 30  },
  { name: 'io_burst', duration: 10, cpu: 25,  cpuJitter: 10, disk: 280, net: 20  },
  { name: 'idle',     duration: 8,  cpu: 3,   cpuJitter: 2,  disk: 0,   net: 10  },
  { name: 'stream',   duration: 20, cpu: 35,  cpuJitter: 15, disk: 5,   net: 5000},
];

let sceneIdx  = 0;
let sceneClock = 0;

function currentScene() { return SCENES[sceneIdx]; }

function advanceScene(dt) {
  sceneClock += dt;
  if (sceneClock >= currentScene().duration) {
    sceneClock = 0;
    sceneIdx   = (sceneIdx + 1) % SCENES.length;
  }
}

// ── Physics update ─────────────────────────────────────────────────────────────
function updateMachine(dt) {
  machine.t += dt;
  const t = machine.t;
  const sc = currentScene();

  // Smooth target CPU toward scene target
  const targetCpu = sc.cpu + Math.sin(t * 0.8) * sc.cpuJitter * 0.5;
  const baseCpu   = machine.coreUsage[0] + (targetCpu - machine.coreUsage[0]) * dt * 1.2;

  // Per-core variation
  for (let i = 0; i < 8; i++) {
    const coreTarget = baseCpu
      + Math.sin(t * (0.3 + i * 0.15) + i) * sc.cpuJitter * 0.7
      + (Math.random() - 0.5) * 4;
    machine.coreUsage[i] += (coreTarget - machine.coreUsage[i]) * dt * 2.5;
    machine.coreUsage[i]  = Math.max(0.2, Math.min(100, machine.coreUsage[i]));

    // Clock: scales with load (800 MHz idle → 4500 MHz full)
    const targetMhz = 800 + (machine.coreUsage[i] / 100) * 3700;
    machine.coreClock[i] += (targetMhz - machine.coreClock[i]) * dt * 1.5;
  }

  // Temperature follows aggregate CPU
  const avgCpu     = machine.coreUsage.reduce((a, b) => a + b, 0) / 8;
  const targetTemp = 38 + avgCpu * 0.55 + Math.sin(t * 0.05) * 2;
  machine.cpuTemp  += (targetTemp - machine.cpuTemp) * dt * 0.3;

  // Load average (1-min)
  machine.loadAvg += ((avgCpu / 100 * 8) - machine.loadAvg) * dt * 0.1;

  // RAM: slowly grows, GC spikes free it every ~45s
  machine.ramUsedMb += dt * (avgCpu * 0.8 + 5);
  if (t % 45 < dt) machine.ramUsedMb -= 200 + Math.random() * 500; // GC
  machine.ramUsedMb = Math.max(2048, Math.min(machine.ramTotalMb * 0.92, machine.ramUsedMb));

  // Swap: only fills under memory pressure
  const memPct = machine.ramUsedMb / machine.ramTotalMb;
  machine.swapUsedMb = memPct > 0.82
    ? (machine.swapUsedMb + dt * 20) : Math.max(0, machine.swapUsedMb - dt * 5);

  // Disk I/O
  const diskTarget = sc.disk * (1 + Math.random() * 0.5);
  machine.readMbps  += (diskTarget * 0.6 - machine.readMbps)  * dt * 3;
  machine.writeMbps += (diskTarget * 0.4 - machine.writeMbps) * dt * 3;
  machine.readMbps  = Math.max(0, machine.readMbps);
  machine.writeMbps = Math.max(0, machine.writeMbps);

  // Network
  const netTarget = sc.net * (1 + (Math.random() - 0.5) * 0.4);
  machine.rxKbps += (netTarget * 0.75 - machine.rxKbps) * dt * 2;
  machine.txKbps += (netTarget * 0.25 - machine.txKbps) * dt * 2;
  machine.rxKbps = Math.max(0, machine.rxKbps);
  machine.txKbps = Math.max(0, machine.txKbps);

  // Entropy pool (drains on crypto ops, refills from hardware)
  machine.entropyBits += dt * (180 - machine.entropyBits * 0.05);
  machine.entropyBits  = Math.max(256, Math.min(4096, machine.entropyBits));

  advanceScene(dt);
}

// ── Frame builders ─────────────────────────────────────────────────────────────
function u8(v)    { return Math.max(0, Math.min(255, Math.round(v))); }
function u16lo(v) { return u8(v & 0xFF); }
function u16hi(v) { return u8((v >> 8) & 0xFF); }

function makeFrame(nodeId, canId, bus, data, meta) {
  return {
    timestamp: Date.now(),
    canId,
    nodeId,
    bus,
    dlc: 8,
    data: data.slice(0, 8).map(u8),
    type: 'data',
    meta,
  };
}

function makeErrorFrame(nodeId, bus, reason) {
  return {
    timestamp:  Date.now(),
    canId:      '0x000',
    nodeId,
    bus,
    dlc:        0,
    data:       [],
    type:       'error',
    errorCode:  Math.floor(Math.random() * 7) + 1,
    meta:       { label: reason ?? 'subsystem fault' },
  };
}

// Build one frame per node per tick
function buildFrames() {
  const frames = [];
  const avg    = machine.coreUsage.reduce((a, b) => a + b, 0) / 8;

  // Kernel heartbeat
  frames.push(makeFrame('kernel', '0x001', 'sys',
    [u8(avg), u8(machine.cpuTemp), u16lo(machine.ramUsedMb), u16hi(machine.ramUsedMb), 0, 0, 0, 0],
    { usage_pct: +avg.toFixed(1), load1: +machine.loadAvg.toFixed(2), label: `Kernel  load: ${machine.loadAvg.toFixed(2)}` }
  ));

  // CPU package
  frames.push(makeFrame('cpu_pkg', '0x010', 'pcie',
    [u8(avg), u8(machine.cpuTemp), 0, 0, 0, 0, 0, 0],
    { usage_pct: +avg.toFixed(1), temp_c: +machine.cpuTemp.toFixed(1), load1: +machine.loadAvg.toFixed(2), label: `CPU ${avg.toFixed(0)}%  ${machine.cpuTemp.toFixed(0)}°C` }
  ));

  // Cores
  for (let i = 0; i < 8; i++) {
    const canId = `0x0${(0x20 + i).toString(16).toUpperCase()}`;
    const mhz   = Math.round(machine.coreClock[i]);
    frames.push(makeFrame(`cpu_core_${i}`, canId, 'pcie',
      [u8(machine.coreUsage[i]), u8(machine.cpuTemp), u16lo(mhz), u16hi(mhz), 0, 0, 0, 0],
      { usage_pct: +machine.coreUsage[i].toFixed(1), freq_mhz: mhz, temp_c: +machine.cpuTemp.toFixed(1), label: `C${i}: ${machine.coreUsage[i].toFixed(0)}%  ${mhz} MHz` }
    ));
  }

  // RAM
  const ramPct = machine.ramUsedMb / machine.ramTotalMb * 100;
  frames.push(makeFrame('ram_ch0', '0x040', 'ddr',
    [u8(ramPct), u16lo(machine.ramUsedMb), u16hi(machine.ramUsedMb), 0, 0, 0, 0, 0],
    { usage_pct: +ramPct.toFixed(1), used_mb: Math.round(machine.ramUsedMb), total_mb: machine.ramTotalMb, label: `RAM ${Math.round(machine.ramUsedMb / 1024)}/${machine.ramTotalMb / 1024} GB` }
  ));
  frames.push(makeFrame('ram_ch1', '0x041', 'ddr',
    [u8(ramPct), 0, 0, 0, 0, 0, 0, 0],
    { usage_pct: +ramPct.toFixed(1), used_mb: Math.round(machine.ramUsedMb), total_mb: machine.ramTotalMb, label: `RAM ${ramPct.toFixed(0)}%` }
  ));

  // Swap
  const swapPct = machine.swapTotalMb > 0 ? machine.swapUsedMb / machine.swapTotalMb * 100 : 0;
  frames.push(makeFrame('swap', '0x042', 'ddr',
    [u8(swapPct), u16lo(machine.swapUsedMb), u16hi(machine.swapUsedMb), 0, 0, 0, 0, 0],
    { usage_pct: +swapPct.toFixed(1), used_mb: Math.round(machine.swapUsedMb), label: `Swap ${Math.round(machine.swapUsedMb)} MB` }
  ));

  // NVMe
  const nvmePct = Math.min(100, (machine.readMbps + machine.writeMbps) / 5);
  frames.push(makeFrame('nvme', '0x050', 'pcie',
    [u8(nvmePct), 0, 0, 0, 0, 0, 0, 0],
    { usage_pct: +nvmePct.toFixed(1), read_mbps: +machine.readMbps.toFixed(1), write_mbps: +machine.writeMbps.toFixed(1), label: `NVMe R:${machine.readMbps.toFixed(0)} W:${machine.writeMbps.toFixed(0)} MB/s` }
  ));

  // SATA (simulated: lower throughput than NVMe)
  const sataRead  = machine.readMbps  * 0.15 + Math.max(0, Math.sin(machine.t * 0.4) * 8);
  const sataWrite = machine.writeMbps * 0.15;
  const sataPct   = Math.min(100, (sataRead + sataWrite) / 5);
  frames.push(makeFrame('sata', '0x051', 'sata',
    [u8(sataPct), 0, 0, 0, 0, 0, 0, 0],
    { usage_pct: +sataPct.toFixed(1), read_mbps: +sataRead.toFixed(1), write_mbps: +sataWrite.toFixed(1), label: `sda R:${sataRead.toFixed(0)} W:${sataWrite.toFixed(0)} MB/s` }
  ));

  // Network
  const netPct = Math.min(100, (machine.rxKbps + machine.txKbps) / 100);
  frames.push(makeFrame('net_eth', '0x060', 'net',
    [u8(netPct), 0, 0, 0, 0, 0, 0, 0],
    { usage_pct: +netPct.toFixed(1), rx_kbps: +machine.rxKbps.toFixed(0), tx_kbps: +machine.txKbps.toFixed(0), label: `eth0 ↓${machine.rxKbps.toFixed(0)} ↑${machine.txKbps.toFixed(0)} KB/s` }
  ));

  // Wi-Fi (simulated: lower throughput than ethernet)
  const wifiRx = machine.rxKbps * 0.3 + Math.sin(machine.t * 0.7) * 50;
  const wifiTx = machine.txKbps * 0.3;
  const wifiPct = Math.min(100, (wifiRx + wifiTx) / 100);
  frames.push(makeFrame('net_wifi', '0x061', 'net',
    [u8(wifiPct), 0, 0, 0, 0, 0, 0, 0],
    { usage_pct: +wifiPct.toFixed(1), rx_kbps: +Math.max(0, wifiRx).toFixed(0), tx_kbps: +Math.max(0, wifiTx).toFixed(0), label: `wlan0 ↓${Math.max(0, wifiRx).toFixed(0)} ↑${Math.max(0, wifiTx).toFixed(0)} KB/s` }
  ));

  // GPU (simulated: mirrors CPU temp + random compute)
  const gpuLoad = Math.min(100, avg * 0.4 + Math.sin(machine.t * 0.2) * 15 + 5);
  frames.push(makeFrame('gpu', '0x070', 'pcie',
    [u8(gpuLoad), u8(machine.cpuTemp - 5), 0, 0, 0, 0, 0, 0],
    { usage_pct: +gpuLoad.toFixed(1), temp_c: +(machine.cpuTemp - 5).toFixed(1), label: `GPU ${gpuLoad.toFixed(0)}%` }
  ));

  // Entropy
  const entPct = machine.entropyBits / 40.96;
  frames.push(makeFrame('entropy', '0x080', 'sys',
    [u8(entPct), u16lo(Math.round(machine.entropyBits)), u16hi(Math.round(machine.entropyBits)), 0, 0, 0, 0, 0],
    { usage_pct: +entPct.toFixed(1), bits: Math.round(machine.entropyBits), label: `Entropy ${Math.round(machine.entropyBits)} bits` }
  ));

  return frames;
}

// ── Scheduler ──────────────────────────────────────────────────────────────────
let paused          = false;
let speedMultiplier = 1.0;
let errorStormActive = false;
let errorStormMs     = 0;
let lastTick         = performance.now();

function tick() {
  const now = performance.now();
  const raw = now - lastTick;
  lastTick  = now;

  if (paused) { setTimeout(tick, 32); return; }

  const dt = Math.min((raw / 1000) * speedMultiplier, 0.15);
  updateMachine(dt);

  const frames = buildFrames();
  for (const frame of frames) {
    // Rare spontaneous error (~0.2%)
    if (Math.random() < 0.002 || errorStormActive) {
      self.postMessage({ type: 'error', frame: makeErrorFrame(frame.nodeId, frame.bus) });
    }
    self.postMessage({ type: 'frame', frame });
  }

  if (errorStormActive) {
    errorStormMs -= raw;
    if (errorStormMs <= 0) errorStormActive = false;
  }

  setTimeout(tick, Math.max(50, 200 / speedMultiplier));  // ~5 Hz base
}

// ── Message handler ────────────────────────────────────────────────────────────
self.onmessage = ({ data: cmd }) => {
  switch (cmd.cmd) {
    case 'pause':       paused = true;  break;
    case 'resume':      paused = false; break;
    case 'setSpeed':    speedMultiplier = Math.max(0.1, Math.min(10, cmd.value)); break;
    case 'errorStorm':
      errorStormActive = true;
      errorStormMs     = 3000;
      // Immediate burst
      const victims = ['cpu_pkg', 'ram_ch0', 'nvme', 'net_eth', 'kernel'];
      for (const v of victims) {
        self.postMessage({ type: 'error', frame: makeErrorFrame(v, 'pcie', 'subsystem unreachable') });
      }
      break;
  }
};

// ── Boot — send hello + start ──────────────────────────────────────────────────
self.postMessage({
  type:         'hello',
  hostname:     'simulated-host',
  kernel:       '6.x (simulated)',
  num_cores:    8,
  ram_total_mb: machine.ramTotalMb,
  sample_hz:    5,
});

tick();
