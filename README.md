# ⬡ Aura-Sys — 3D Linux Hardware Telemetry Visualizer

> Watch your Linux machine's nervous system in real time.  
> CPU cores, RAM channels, NVMe, network — rendered as a living 3D neural map  
> driven by raw `/proc` kernel data. No car required.

---

## ⚡ Quick Start (2 terminals)

### Terminal 1 — Serve the visualizer
```bash
cd ~/Desktop/Aura-Bus
python3 -m http.server 8742 --bind 127.0.0.1
```
Open **http://127.0.0.1:8742** → the built-in simulator starts immediately.

### Terminal 2 — Start live `/proc` feed  *(optional but cool)*
```bash
# Install websockets if needed
pip3 install websockets

cd ~/Desktop/Aura-Bus
python3 sys_bridge.py
```
Then click **📡 Live System** in the browser HUD → nodes now pulse with *your actual hardware*.

---

## 🔥 The Demo Video Setup

```
┌─────────────────────┐  ┌─────────────────────────────────────────┐
│   Terminal          │  │   Browser — http://127.0.0.1:8742       │
│                     │  │                                          │
│  $ python3          │  │   ⬡ Aura-Sys   ◉ LIVE /proc             │
│    sys_bridge.py    │  │                                          │
│                     │  │   [3D node graph pulsing in real time]   │
│  $ stress-ng        │  │                                          │
│    --cpu 8 --vm 1   │  │   CPU nodes → fire neon comet trails     │
│    --timeout 30     │  │   RAM node  → fills cyan                 │
│                     │  │   Entropy   → spikes red during compile  │
└─────────────────────┘  └─────────────────────────────────────────┘
```

**Install stress tools (Fedora):**
```bash
sudo dnf install stress-ng
```

**Trigger effects:**
```bash
# CPU storm → all 8 core nodes turn red, trails go dense
stress-ng --cpu 8 --timeout 20

# Memory pressure → RAM nodes glow, swap activates
stress-ng --vm 2 --vm-bytes 80% --timeout 30

# Disk I/O burst → NVMe node fires orange comets
dd if=/dev/urandom of=/tmp/aura_test bs=1M count=2048 conv=fdatasync

# Network spike → network nodes light up green
curl -o /dev/null https://speed.cloudflare.com/__down?bytes=104857600
```

---

## 🗺️ What's in the 3D Scene

| Node | Maps to | Bus | Colour |
|---|---|---|---|
| **Linux Kernel** | Scheduler / IPC hub | System | 🟡 Gold |
| **CPU Package** | `/proc/stat` aggregate | PCIe | 🟠 Orange |
| **Core 0-7** | `/proc/stat` per-core | PCIe | 🟠 Orange gradient |
| **RAM Ch A/B** | `/proc/meminfo` | DDR | 🔵 Cyan |
| **Swap** | `/proc/meminfo` | DDR | 🔵 Dark cyan |
| **NVMe** | `/proc/diskstats` | PCIe | 🟠 Orange |
| **SATA/HDD** | `/proc/diskstats` | SATA | 🟣 Violet |
| **Ethernet** | `/proc/net/dev` eth* | Net | 🟢 Neon green |
| **Wi-Fi** | `/proc/net/dev` w* | Net | 🟢 Neon green |
| **GPU** | `/sys/class/drm` (AMDGPU/Intel) or estimated | PCIe | 🔴 Red |
| **Entropy Pool** | `/proc/sys/kernel/random/entropy_avail` | System | 🟡 Gold |

---

## 🎛️ HUD Controls

| Button | Action |
|---|---|
| **📡 Live System** | Switch from simulator → real `/proc` via WebSocket bridge |
| **👻 Ghost Trails** | 2-second neon comet trails per packet |
| **🧠 Entropy Map** | Colour nodes by Shannon entropy (blue→amber→red) |
| **🕸 Dep Graph** | Render directed dependency edges |
| **🔊 Audio** | Procedural synthesis: heartbeat bass, error chords |
| **⚡ Fault Storm** | Inject error frames + shockwave cascade |
| **⏸ Pause** | Freeze simulation |
| **📂 Load DBC** | Upload a custom `.json` DBC signal map to override defaults |
| **Speed slider** | 0.1× – 10× playback speed |
| **⏮ History scrubber** | Replay last 60 seconds of data — drag left to scrub back in time |
| **Click any node** | Open live metrics panel (usage, temp, freq…) |
| **Drag / scroll** | Orbit + zoom the 3D scene |

---

## 🏗️ Architecture

```
Browser (Three.js + WebGL)
    ↑
    │  WebSocket  ws://localhost:8765
    │  (when Live mode active)
    ↓
sys_bridge.py
    │  reads every 200ms
    ├─ /proc/stat          → CPU per-core utilisation
    ├─ /sys/.../cur_freq   → CPU clock per-core
    ├─ /proc/meminfo       → RAM / swap usage
    ├─ /proc/diskstats     → disk read/write MB/s
    ├─ /proc/net/dev       → network RX/TX KB/s
    ├─ /sys/class/thermal/ → CPU temperature
    ├─ /sys/class/drm/     → GPU utilisation (AMDGPU / Intel)
    └─ /proc/loadavg       → 1/5/15-min load
```

When **Live mode is OFF**, `simulator.js` (Web Worker) generates  
realistic synthetic load with idle → compile → I/O burst → stream scenarios.

---

## � vCAN Mode (optional — for CAN bus enthusiasts)

Aura-Sys also ships a legacy **virtual CAN** mode that replays automotive ECU
traffic over a `vcan0` loopback interface. This is completely separate from the
`/proc` system telemetry mode above.

### Setup
```bash
# One-time setup: creates vcan0 and installs can-utils
chmod +x setup_vcan.sh
./setup_vcan.sh
```

### Run (3 terminals)
```bash
# Tab 1 — CAN ↔ WebSocket bridge (reads vcan0, streams to browser)
python3 bridge.py

# Tab 2 — Generate synthetic CAN traffic
cangen vcan0 -g 10 -v

# Tab 3 — Serve the visualizer
python3 -m http.server 8742 --bind 127.0.0.1
```

Open **http://127.0.0.1:8742** and click **📡 Live System**.

**Inject an error storm:**
```bash
for i in $(seq 100); do cansend vcan0 7DF#FFFFFFFFFFFFFFFF; sleep 0.01; done
```

> `bridge.py` requires `python-can`: `pip3 install python-can websockets`

---

## 📂 Custom DBC Signal Maps

The **📂 Load DBC** button in the HUD lets you upload a `.json` DBC file at
runtime to override the built-in signal definitions. The format mirrors
`data/default_dbc.json`:

```json
{
  "0x0C8": {
    "name": "Engine_Status",
    "node": "engine",
    "signals": [
      { "name": "Engine_RPM", "startByte": 0, "length": 2,
        "factor": 0.25, "offset": 0, "unit": "RPM", "min": 0, "max": 8000 }
    ]
  }
}
```

Each key is a hex CAN ID. Signals are decoded little-endian from `startByte`
with `value = raw * factor + offset`.

---

## ⏮ Time Machine

The scrubber at the bottom of the HUD stores the **last 60 seconds** of frames
in a zero-copy ring buffer (72 000-frame capacity). Drag left to scrub back in
time — node entropy and pulse states update to reflect the historical snapshot.
Drag back to the right edge to return to live.

---

## �📁 Files

```
Aura-Bus/
├── index.html          ← HUD layout, canvas
├── style.css           ← Glassmorphism design system
├── sys_bridge.py       ← /proc → WebSocket bridge (live system data)
├── bridge.py           ← vcan0 → WebSocket bridge (CAN bus mode)
├── tui.py              ← Full-screen terminal dashboard (Textual TUI)
├── setup_vcan.sh       ← One-shot vcan0 setup script
├── js/
│   ├── main.js         ← Three.js scene, render loop, live mode toggle
│   ├── topology.js     ← System component graph (CPU/RAM/Disk/Net/GPU)
│   ├── simulator.js    ← Synthetic system telemetry (Web Worker)
│   ├── ws_source.js    ← Reconnecting WebSocket client
│   ├── particles.js    ← Packet comet trails (GPU particles)
│   ├── audio.js        ← Procedural Web Audio engine
│   ├── entropy.js      ← Shannon entropy calculator
│   ├── hud.js          ← All DOM panels
│   ├── ringBuffer.js   ← 72k-frame circular telemetry store
│   └── shaders.js      ← Custom GLSL (Fresnel, bloom, bus flow)
└── data/
    └── default_dbc.json  ← Signal definitions for CAN IDs
```

---

## 🛠️ Why This Flexes

1. **Linux internals knowledge** — reading kernel virtual FS (`/proc`, `/sys`) directly
2. **Async data pipelines** — `asyncio` + `websockets` + GPU render loop running simultaneously
3. **Shannon entropy on hardware data** — original anomaly detection approach
4. **Zero-copy ring buffer** — O(1) push/read, no GC pressure, 60-second history with scrubable replay
5. **Custom GLSL shaders** — Fresnel rim lighting, animated bus flow, bloom post-processing
6. **Web Worker isolation** — physics / simulation never blocks the render thread
7. **Dual data sources** — live `/proc` telemetry *and* virtual CAN bus mode, hot-switchable at runtime

---

## 🖥️ Terminal Dashboard (TUI)

No browser? Run the full-screen terminal dashboard — same `/proc` data, live sparklines, color-coded bars, 2 Hz refresh.

```bash
pip3 install textual
python3 tui.py
```

Press `Q` to quit, `R` to reset counters.
