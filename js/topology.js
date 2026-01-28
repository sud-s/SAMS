/**
 * topology.js — Aura-Sys system component graph.
 *
 * Maps your PC's hardware as "nodes" in 3D space.
 * Bus types mirror real interconnects: PCIe, DDR, SATA, Network, System.
 *
 * Coordinate system (Three.js):  X = left/right,  Y = up,  Z = front/back
 * Kernel = center. CPU cluster = front (-Z). Memory = left. Storage = right.
 */

export const BUS_COLORS = {
  pcie:   0xFF6B35,   // PCIe lanes  → orange
  ddr:    0x00E5FF,   // DDR memory  → cyan
  sata:   0xBF5FFF,   // SATA/USB    → violet
  net:    0x39FF14,   // Network     → neon green
  sys:    0xFFD700,   // System/OS   → gold
};

export const NODES = [

  // ── Kernel (central hub) ───────────────────────────────────────────────────
  {
    id: 'kernel',        name: 'Linux Kernel',     canId: '0x001',
    bus: 'sys',          color: 0xFFD700,           pos: [ 0.0,  0.5,  0.0],
    frequency: 10,       radius: 0.48,              isGateway: true,
    description: 'Kernel scheduler & resource manager. Routes all inter-subsystem communication.',
  },

  // ── CPU package ────────────────────────────────────────────────────────────
  {
    id: 'cpu_pkg',       name: 'CPU Package',       canId: '0x010',
    bus: 'pcie',         color: 0xFF6B35,           pos: [ 0.0,  0.0, -4.5],
    frequency: 5,        radius: 0.42,              isGateway: false,
    description: 'Physical CPU die. Aggregate utilisation, temperature & load average.',
  },

  // ── CPU Cores (up to 8 displayed) ─────────────────────────────────────────
  { id: 'cpu_core_0', name: 'Core 0', canId: '0x020', bus: 'pcie', color: 0xFF8C55,
    pos: [-4.2, -0.8, -6.0], frequency: 5, radius: 0.22, isGateway: false,
    description: 'CPU Core 0 utilisation & clock frequency.' },
  { id: 'cpu_core_1', name: 'Core 1', canId: '0x021', bus: 'pcie', color: 0xFF8C55,
    pos: [-1.4, -0.8, -6.0], frequency: 5, radius: 0.22, isGateway: false,
    description: 'CPU Core 1 utilisation & clock frequency.' },
  { id: 'cpu_core_2', name: 'Core 2', canId: '0x022', bus: 'pcie', color: 0xFF8C55,
    pos: [ 1.4, -0.8, -6.0], frequency: 5, radius: 0.22, isGateway: false,
    description: 'CPU Core 2 utilisation & clock frequency.' },
  { id: 'cpu_core_3', name: 'Core 3', canId: '0x023', bus: 'pcie', color: 0xFF8C55,
    pos: [ 4.2, -0.8, -6.0], frequency: 5, radius: 0.22, isGateway: false,
    description: 'CPU Core 3 utilisation & clock frequency.' },
  { id: 'cpu_core_4', name: 'Core 4', canId: '0x024', bus: 'pcie', color: 0xFF7040,
    pos: [-4.2, -0.8, -8.2], frequency: 5, radius: 0.22, isGateway: false,
    description: 'CPU Core 4 utilisation & clock frequency.' },
  { id: 'cpu_core_5', name: 'Core 5', canId: '0x025', bus: 'pcie', color: 0xFF7040,
    pos: [-1.4, -0.8, -8.2], frequency: 5, radius: 0.22, isGateway: false,
    description: 'CPU Core 5 utilisation & clock frequency.' },
  { id: 'cpu_core_6', name: 'Core 6', canId: '0x026', bus: 'pcie', color: 0xFF7040,
    pos: [ 1.4, -0.8, -8.2], frequency: 5, radius: 0.22, isGateway: false,
    description: 'CPU Core 6 utilisation & clock frequency.' },
  { id: 'cpu_core_7', name: 'Core 7', canId: '0x027', bus: 'pcie', color: 0xFF7040,
    pos: [ 4.2, -0.8, -8.2], frequency: 5, radius: 0.22, isGateway: false,
    description: 'CPU Core 7 utilisation & clock frequency.' },

  // ── Memory ─────────────────────────────────────────────────────────────────
  {
    id: 'ram_ch0',       name: 'RAM Ch A',          canId: '0x040',
    bus: 'ddr',          color: 0x00E5FF,           pos: [-5.5,  0.8, -1.5],
    frequency: 5,        radius: 0.30,              isGateway: false,
    description: 'DDR memory channel A. Physical memory utilisation and bandwidth.',
  },
  {
    id: 'ram_ch1',       name: 'RAM Ch B',          canId: '0x041',
    bus: 'ddr',          color: 0x00E5FF,           pos: [-5.5,  0.8,  1.0],
    frequency: 5,        radius: 0.30,              isGateway: false,
    description: 'DDR memory channel B. Mirrors channel A in dual-channel configuration.',
  },
  {
    id: 'swap',          name: 'Swap',              canId: '0x042',
    bus: 'ddr',          color: 0x007ACC,           pos: [-5.5,  0.8,  3.5],
    frequency: 1,        radius: 0.24,              isGateway: false,
    description: 'Swap space utilisation. High activity = memory pressure warning.',
  },

  // ── Storage ────────────────────────────────────────────────────────────────
  {
    id: 'nvme',          name: 'NVMe SSD',          canId: '0x050',
    bus: 'pcie',         color: 0xFF6B35,           pos: [ 5.5,  0.0,  0.0],
    frequency: 3,        radius: 0.32,              isGateway: false,
    description: 'NVMe storage I/O. Read/write throughput via PCIe lane.',
  },
  {
    id: 'sata',          name: 'SATA / HDD',        canId: '0x051',
    bus: 'sata',         color: 0xBF5FFF,           pos: [ 5.5,  0.0,  2.5],
    frequency: 2,        radius: 0.26,              isGateway: false,
    description: 'SATA storage device. Throughput and I/O pressure indicator.',
  },

  // ── Network ────────────────────────────────────────────────────────────────
  {
    id: 'net_eth',       name: 'Ethernet',          canId: '0x060',
    bus: 'net',          color: 0x39FF14,           pos: [-2.0,  2.5,  5.5],
    frequency: 3,        radius: 0.28,              isGateway: false,
    description: 'Ethernet NIC. Real-time RX/TX throughput from /proc/net/dev.',
  },
  {
    id: 'net_wifi',      name: 'Wi-Fi',             canId: '0x061',
    bus: 'net',          color: 0x22DD00,           pos: [ 2.0,  2.5,  5.5],
    frequency: 3,        radius: 0.26,              isGateway: false,
    description: 'Wireless NIC. Signal-driven packet rate visualised as comet trails.',
  },

  // ── GPU ────────────────────────────────────────────────────────────────────
  {
    id: 'gpu',           name: 'GPU',               canId: '0x070',
    bus: 'pcie',         color: 0xFF3366,           pos: [-5.0,  0.0, -3.5],
    frequency: 2,        radius: 0.36,              isGateway: false,
    description: 'Graphics Processing Unit. PCIe Gen4 lanes to CPU package.',
  },

  // ── RNG Entropy ────────────────────────────────────────────────────────────
  {
    id: 'entropy',       name: 'Entropy Pool',      canId: '0x080',
    bus: 'sys',          color: 0xFFD700,           pos: [ 0.0,  4.2,  0.0],
    frequency: 2,        radius: 0.26,              isGateway: false,
    description: '/proc/sys/kernel/random/entropy_avail — available randomness pool.',
  },
];

// ── Bus connections ────────────────────────────────────────────────────────────
export const CONNECTIONS = [
  // CPU cores → CPU package
  ['cpu_core_0', 'cpu_pkg',  'pcie'],
  ['cpu_core_1', 'cpu_pkg',  'pcie'],
  ['cpu_core_2', 'cpu_pkg',  'pcie'],
  ['cpu_core_3', 'cpu_pkg',  'pcie'],
  ['cpu_core_4', 'cpu_pkg',  'pcie'],
  ['cpu_core_5', 'cpu_pkg',  'pcie'],
  ['cpu_core_6', 'cpu_pkg',  'pcie'],
  ['cpu_core_7', 'cpu_pkg',  'pcie'],

  // CPU package → Kernel
  ['cpu_pkg',    'kernel',   'pcie'],

  // GPU → CPU package (PCIe lane) + GPU → Kernel
  ['gpu',        'cpu_pkg',  'pcie'],
  ['gpu',        'kernel',   'pcie'],

  // Memory → Kernel
  ['ram_ch0',    'kernel',   'ddr'],
  ['ram_ch1',    'kernel',   'ddr'],
  ['swap',       'ram_ch0',  'ddr'],

  // Storage → Kernel
  ['nvme',       'kernel',   'pcie'],
  ['sata',       'kernel',   'sata'],

  // Network → Kernel
  ['net_eth',    'kernel',   'net'],
  ['net_wifi',   'kernel',   'net'],

  // Entropy → Kernel
  ['entropy',    'kernel',   'sys'],
];

export function buildNodeMap() {
  const map = {};
  for (const n of NODES) map[n.id] = n;
  return map;
}

export function getPath(srcId, dstId) {
  if (srcId === 'kernel' || dstId === 'kernel') return [srcId, dstId];
  return [srcId, 'kernel'];
}
