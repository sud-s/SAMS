<div align="center">
  <img src="aura.svg" alt="Aura-Sys" height="96" />

  <h1>Aura-Sys</h1>
  <p><strong>3D Linux Hardware Telemetry Visualizer</strong></p>
  <p>Watch your machine's nervous system in real time — CPU cores, RAM, NVMe, GPU and network rendered as a living 3D neural map, driven directly from the Linux kernel's <code>/proc</code> filesystem.</p>

  <video src="aura.webm" autoplay loop muted playsinline width="100%"></video>

  <br/>

  ![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)
  ![Platform](https://img.shields.io/badge/platform-Linux-orange?style=flat-square)
  ![Python](https://img.shields.io/badge/python-3.8%2B-yellow?style=flat-square)
  ![Three.js](https://img.shields.io/badge/Three.js-r160-cyan?style=flat-square)
  ![No build step](https://img.shields.io/badge/build-none-green?style=flat-square)
</div>

---

## What is Aura-Sys?

Aura-Sys maps your Linux PC's hardware as interconnected nodes in a 3D scene. Every node represents a real subsystem — a CPU core, a RAM channel, your NVMe drive, your network card — and every edge is a real bus (PCIe, DDR, SATA, Network, System). Packet trails, bloom shaders, and Shannon entropy heatmaps turn raw `/proc` numbers into something you can actually *feel*.

No Electron. No npm install. No build step. Just a Python HTTP server and a browser.

---

## Features at a glance

| | |
|---|---|
| **Live `/proc` telemetry** | CPU per-core usage + clock, RAM/swap, disk I/O, network RX/TX, GPU, entropy pool — all at 5 Hz |
| **3D WebGL scene** | Three.js r160, custom GLSL shaders, Fresnel rim lighting, UnrealBloom post-processing |
| **Ghost trails** | GPU particle system — neon comet trails per data packet, 2-second fade |
| **Shannon entropy heatmap** | Each node is coloured by the entropy of its own data stream (blue → amber → red) |
| **Time Machine** | Zero-copy ring buffer stores 60 seconds / 72 000 frames — scrub back in time with the HUD slider |
| **Procedural audio** | Web Audio API — heartbeat bass on idle, rising chords under load, dissonant crash on errors |
| **Fault Storm** | Inject synthetic error frames and watch shockwave cascades ripple through the graph |
| **Terminal TUI** | Full-screen Textual dashboard — same `/proc` data, no browser needed |
| **vCAN mode** | Optional virtual CAN bus mode for automotive ECU traffic replay |
| **Custom DBC maps** | Upload a `.json` signal map at runtime to override node definitions |
| **No dependencies in the browser** | Everything loads from a CDN import map — zero local installs for the frontend |

---

## Quick start

### Requirements

- Linux (any distro — Fedora, Ubuntu, Arch, Debian…)
- Python 3.8+
- A modern browser (Chrome, Firefox, Edge)

### 1 — Clone and serve

```bash
git clone https://github.com/sud-s/aura-sys.git
cd aura-sys
python3 -m http.server 8742 --bind 127.0.0.1
```

Open **http://127.0.0.1:8742** — the built-in simulator starts immediately. No Python packages needed for this step.

### 2 — Connect live hardware data *(optional)*

In a second terminal:

```bash
pip3 install websockets
python3 sys_bridge.py
```

Then click **📡 Live System** in the browser HUD. The nodes will now pulse with your actual hardware metrics.

That's it. Two terminals, one browser tab.

---

## Running the Terminal Dashboard (no browser)

If you prefer a terminal-only workflow, Aura-Sys ships a full-screen TUI built with [Textual](https://textual.textualize.io/). It reads `/proc` directly — no bridge needed.

```bash
pip3 install textual
python3 tui.py
```

```
┌─────────────────────────────────────────────────────────────────┐
│ ⬡ Aura-Sys — Linux Hardware Telemetry          12:34:56        │
├──────────────────────────────┬──────────────────────────────────┤
│ ⬡ CPU                        │ ⬡ Memory                         │
│ ─────────────────────────── │ ─────────────────────────────── │
│  Package  ████████░░░░░░░░  │  RAM     ████████████░░░░  62%  │
│           42.3%  61°C  0.87 │          7.8 / 15.9 GB          │
│  history  ▂▃▄▅▄▃▂▃▄▅▆▅▄▃▂  │  history ▄▄▅▅▅▆▆▆▆▆▆▆▆▆▆        │
│                              │                                  │
│  Core 0   ████░░░░░░░░░░░░  │  Swap    ░░░░░░░░░░░░░░░░   0%  │
│  Core 1   ██████░░░░░░░░░░  ├──────────────────────────────────┤
│  Core 2   ███░░░░░░░░░░░░░  │ ⬡ Storage / Network              │
│  Core 3   █████░░░░░░░░░░░  │  nvme0n1  R:0.0  W:1.2 MB/s     │
│  ...                        │  🔌 eth0  ↓ 124  ↑  18 KB/s     │
├──────────────────────────────┤                                  │
│ ⬡ System / Entropy           │ ⬡ Entropy Pool                   │
│  Host    mymachine           │  Pool  ████████████░░░░  3258b  │
│  Kernel  6.8.0-fc40          │                                  │
│  Uptime  02:14:33            │                                  │
└──────────────────────────────┴──────────────────────────────────┘
 Q Quit   R Reset
```

**Keybindings:** `Q` quit · `R` reset counters

---

## The 3D scene — what each node means

| Node | Real data source | Bus | Colour |
|---|---|---|---|
| **Linux Kernel** | Scheduler heartbeat / load average | System | 🟡 Gold |
| **CPU Package** | `/proc/stat` — aggregate utilisation + temp | PCIe | 🟠 Orange |
| **Core 0 – 7** | `/proc/stat` per-core + `/sys/.../scaling_cur_freq` | PCIe | 🟠 Orange gradient |
| **RAM Ch A** | `/proc/meminfo` — physical memory used | DDR | 🔵 Cyan |
| **RAM Ch B** | `/proc/meminfo` — mirrors Ch A in dual-channel | DDR | 🔵 Cyan |
| **Swap** | `/proc/meminfo` — swap utilisation | DDR | 🔵 Dark cyan |
| **NVMe SSD** | `/proc/diskstats` — read/write MB/s via PCIe | PCIe | 🟠 Orange |
| **SATA / HDD** | `/proc/diskstats` — SATA throughput | SATA | 🟣 Violet |
| **Ethernet** | `/proc/net/dev` — RX/TX KB/s for `eth*` | Net | 🟢 Neon green |
| **Wi-Fi** | `/proc/net/dev` — RX/TX KB/s for `w*` | Net | 🟢 Neon green |
| **GPU** | `/sys/class/drm/*/gpu_busy_percent` (AMDGPU/Intel) | PCIe | 🔴 Red |
| **Entropy Pool** | `/proc/sys/kernel/random/entropy_avail` | System | 🟡 Gold |

---

## HUD controls

| Control | What it does |
|---|---|
| **📡 Live System** | Toggle between built-in simulator and live `/proc` data via WebSocket bridge |
| **👻 Ghost Trails** | Enable/disable GPU particle comet trails on every data packet |
| **🧠 Entropy Map** | Colour nodes by Shannon entropy of their own data stream (blue → amber → red) |
| **🕸 Dep Graph** | Overlay directed dependency edges between subsystems |
| **🔊 Audio** | Procedural Web Audio — heartbeat bass, load chords, error crashes |
| **⚡ Fault Storm** | Inject 100 error frames and trigger shockwave cascade |
| **⏸ Pause** | Freeze the simulation at the current frame |
| **📷 Reset Cam** | Snap camera back to the default orbit position |
| **📂 Load DBC** | Upload a custom `.json` signal map to redefine node labels and metrics |
| **Speed slider** | 0.1× – 10× simulation playback speed |
| **⏮ History scrubber** | Drag left to replay the last 60 seconds of telemetry |
| **Click any node** | Open the live metrics panel — usage %, temperature, clock, read/write, RX/TX |
| **Left-drag** | Orbit the 3D scene |
| **Right-drag / two-finger** | Pan up, down, left, right |
| **Scroll** | Zoom in / out |

---

## Stress testing — make it light up

Install stress tools first:

```bash
# Fedora / RHEL
sudo dnf install stress-ng

# Ubuntu / Debian
sudo apt install stress-ng
```

Then trigger effects:

```bash
# CPU storm — all 8 core nodes turn red, trails go dense
stress-ng --cpu 8 --timeout 20

# Memory pressure — RAM nodes fill cyan, swap activates
stress-ng --vm 2 --vm-bytes 80% --timeout 30

# Disk I/O burst — NVMe node fires orange comets
dd if=/dev/urandom of=/tmp/aura_test bs=1M count=2048 conv=fdatasync

# Network spike — Ethernet/Wi-Fi nodes light up green
curl -o /dev/null https://speed.cloudflare.com/__down?bytes=104857600

# Entropy drain — entropy node pulses gold then dims
cat /dev/urandom | head -c 100M > /dev/null
```

---

## sys_bridge.py — the live data pipeline

`sys_bridge.py` is a standalone Python asyncio WebSocket server. It reads the Linux kernel's virtual filesystems at 5 Hz and streams structured JSON frames to the browser.

```
Browser (Three.js + WebGL)
    ↑
    │  WebSocket  ws://127.0.0.1:8765
    │
    ↓
sys_bridge.py
    ├─ /proc/stat                              → CPU per-core utilisation
    ├─ /sys/devices/system/cpu/cpuN/cpufreq/   → CPU clock per-core (MHz)
    ├─ /proc/meminfo                           → RAM / swap usage
    ├─ /proc/diskstats                         → disk read/write MB/s
    ├─ /proc/net/dev                           → network RX/TX KB/s
    ├─ /sys/class/thermal/thermal_zone*/       → CPU temperature (°C)
    ├─ /sys/class/drm/card*/gpu_busy_percent   → GPU utilisation (AMDGPU/Intel)
    ├─ /proc/loadavg                           → 1/5/15-min load average
    └─ /proc/sys/kernel/random/entropy_avail   → kernel entropy pool (bits)
```

**Custom port and sample rate:**

```bash
python3 sys_bridge.py 9000        # custom port
python3 sys_bridge.py 8765 0.1    # port + 10 Hz sample rate
```

When Live mode is **off**, `simulator.js` (a Web Worker) generates realistic synthetic load — idle → compile spike → I/O burst → network stream — so the visualizer always has something to show.

---

## vCAN mode — automotive CAN bus replay

Aura-Sys also ships a legacy virtual CAN mode for replaying automotive ECU traffic over a `vcan0` loopback interface. This is completely separate from the `/proc` telemetry mode.

### One-time setup

```bash
chmod +x setup_vcan.sh
./setup_vcan.sh
```

This loads the `vcan` kernel module, creates the `vcan0` interface, and installs `can-utils`.

### Run (3 terminals)

```bash
# Terminal 1 — CAN ↔ WebSocket bridge
python3 bridge.py

# Terminal 2 — generate synthetic CAN traffic
cangen vcan0 -g 10 -v

# Terminal 3 — serve the visualizer
python3 -m http.server 8742 --bind 127.0.0.1
```

Open **http://127.0.0.1:8742** and click **📡 Live System**.

**Inject an error storm:**

```bash
for i in $(seq 100); do cansend vcan0 7DF#FFFFFFFFFFFFFFFF; sleep 0.01; done
```

> Requires `python-can`: `pip3 install python-can websockets`

---

## Custom DBC signal maps

The **📂 Load DBC** button lets you upload a `.json` file at runtime to override the built-in signal definitions. Format mirrors `data/default_dbc.json`:

```json
{
  "0x0C8": {
    "name": "Engine_Status",
    "node": "engine",
    "signals": [
      {
        "name": "Engine_RPM",
        "startByte": 0,
        "length": 2,
        "factor": 0.25,
        "offset": 0,
        "unit": "RPM",
        "min": 0,
        "max": 8000
      }
    ]
  }
}
```

Each key is a hex CAN ID. Signals are decoded little-endian from `startByte` with `value = raw * factor + offset`.

---

## Deploying to Vercel

**Yes — the visualizer works on Vercel**, with one important caveat.

The static frontend (`index.html`, `style.css`, `js/`, `data/`) is pure HTML/CSS/JS with no server-side code, so Vercel hosts it perfectly.

**What works on Vercel:**
- The full 3D scene with the built-in simulator
- Ghost trails, entropy map, audio, fault storm, time machine scrubber
- Everything in the HUD

**What does NOT work on Vercel:**
- **📡 Live System** — `sys_bridge.py` is a local Python process that reads your machine's `/proc`. It must run on the same machine whose hardware you want to monitor. Vercel has no access to your local filesystem.

**How to use both:**

Deploy the frontend to Vercel for the demo/simulator. When you want live data, run `sys_bridge.py` locally and open the Vercel URL — then click Live System. The browser will connect to `ws://127.0.0.1:8765` on your local machine regardless of where the frontend is hosted.

> Note: if your Vercel deployment is served over HTTPS, browsers will block connections to a plain `ws://` (non-secure) local WebSocket. In that case, run the frontend locally with `python3 -m http.server` for live mode.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Browser                                                    │
│                                                             │
│  main.js ──── Three.js scene, render loop, orbit controls  │
│     │                                                       │
│     ├── topology.js   ── node/edge definitions              │
│     ├── particles.js  ── GPU comet trail system             │
│     ├── shaders.js    ── GLSL (Fresnel, bloom, bus flow)    │
│     ├── entropy.js    ── Shannon entropy calculator         │
│     ├── ringBuffer.js ── 72k-frame zero-copy circular store │
│     ├── hud.js        ── all DOM panels                     │
│     ├── audio.js      ── procedural Web Audio engine        │
│     ├── ws_source.js  ── reconnecting WebSocket client      │
│     └── simulator.js  ── synthetic telemetry (Web Worker)  │
│                                                             │
└──────────────────────┬──────────────────────────────────────┘
                       │ ws://127.0.0.1:8765  (live mode only)
┌──────────────────────▼──────────────────────────────────────┐
│  sys_bridge.py  (Python asyncio + websockets)               │
│                                                             │
│  /proc/stat · /proc/meminfo · /proc/diskstats               │
│  /proc/net/dev · /proc/loadavg · /proc/sys/kernel/random/   │
│  /sys/devices/system/cpu/*/cpufreq/                         │
│  /sys/class/thermal/ · /sys/class/drm/                      │
└─────────────────────────────────────────────────────────────┘
```

---

## Project structure

```
aura-sys/
├── index.html            ← HUD layout and canvas
├── style.css             ← Glassmorphism design system + CSS tokens
├── aura.svg              ← Logo (SVG, CSS-tinted at runtime)
├── aura.webm             ← Demo video
├── sys_bridge.py         ← /proc → WebSocket bridge (live system data)
├── bridge.py             ← vcan0 → WebSocket bridge (CAN bus mode)
├── tui.py                ← Full-screen Textual terminal dashboard
├── setup_vcan.sh         ← One-shot vcan0 kernel module + interface setup
├── LICENSE
├── js/
│   ├── main.js           ← Three.js scene, render loop, live mode toggle
│   ├── topology.js       ← Node/edge graph (CPU, RAM, disk, net, GPU)
│   ├── simulator.js      ← Synthetic telemetry Web Worker
│   ├── ws_source.js      ← Auto-reconnecting WebSocket client
│   ├── particles.js      ← GPU particle comet trail system
│   ├── audio.js          ← Procedural Web Audio synthesis engine
│   ├── entropy.js        ← Shannon entropy calculator
│   ├── hud.js            ← All DOM panels and HUD logic
│   ├── ringBuffer.js     ← 72 000-frame zero-copy circular buffer
│   ├── parser.js         ← DBC signal decoder
│   └── shaders.js        ← Custom GLSL shaders
└── data/
    └── default_dbc.json  ← Default CAN ID → signal definitions
```

---

## Technical highlights

**Linux internals** — reads the kernel's virtual filesystems (`/proc`, `/sys`) directly. No third-party monitoring agents, no daemons, no root required.

**Async data pipeline** — `sys_bridge.py` uses Python `asyncio` + `websockets`. The sample loop, WebSocket server, and client handler all run concurrently in a single thread with zero blocking.

**Shannon entropy on hardware data** — each node computes the Shannon entropy of its own rolling data window. High entropy = chaotic/bursty activity (red). Low entropy = steady/idle (blue). This gives you an anomaly signal that no simple percentage bar can.

**Zero-copy ring buffer** — `ringBuffer.js` is a fixed-size circular store with O(1) push and O(1) indexed read. No garbage collection pressure. Holds 72 000 frames (60 seconds at 20 fps × 60 nodes).

**Custom GLSL shaders** — Fresnel rim lighting on every node sphere, animated flow lines on bus edges, UnrealBloom post-processing pass, chromatic aberration vignette.

**Web Worker isolation** — `simulator.js` runs in a dedicated Web Worker thread. The physics/simulation loop never competes with the render loop for the main thread.

**Dual data sources** — live `/proc` telemetry and virtual CAN bus mode are hot-switchable at runtime without reloading the page.

---

## Troubleshooting

**The page loads but nodes don't move**
The simulator runs automatically. If you see a static scene, check the browser console for WebGL errors. Try a different browser or disable hardware acceleration overrides.

**📡 Live System button does nothing**
Make sure `sys_bridge.py` is running in a separate terminal and that port 8765 is not blocked by a firewall. Check the browser console for WebSocket connection errors.

**GPU node always shows ~5%**
AMDGPU and Intel i915 expose `gpu_busy_percent` via sysfs. NVIDIA does not — the bridge falls back to a CPU-correlated estimate. For accurate NVIDIA data, install `nvidia-smi` and extend `_read_gpu_usage()` in `sys_bridge.py`.

**TUI crashes on import**
```bash
pip3 install --upgrade textual
```
Textual requires Python 3.8+ and a terminal that supports 256 colours.

**vCAN setup fails**
The `vcan` kernel module requires a Linux kernel with `CONFIG_CAN_VCAN=m`. Most desktop kernels include it. If `modprobe vcan` fails, check `dmesg` for details.

---

## License

MIT © 2026 sud-s — see [LICENSE](LICENSE) for the full text.
