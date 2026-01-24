#!/usr/bin/env python3
"""
sys_bridge.py — Aura-Sys Hardware Telemetry WebSocket Bridge
─────────────────────────────────────────────────────────────
Reads your Fedora machine's /proc kernel filesystem in real time
and streams structured JSON "frames" to connected browser clients.

Sampled metrics (Linux /proc + /sys):
  CPU utilization per-core  → /proc/stat
  CPU frequency per-core    → /sys/devices/system/cpu/cpuN/cpufreq/scaling_cur_freq
  Memory / swap usage       → /proc/meminfo
  Disk I/O (bytes/s, IOPS)  → /proc/diskstats
  Network I/O (bytes/s)     → /proc/net/dev
  CPU temperature           → /sys/class/thermal/thermal_zone*/temp
  Load average              → /proc/loadavg
  Entropy injection         → /proc/sys/kernel/random/entropy_avail

Usage:
  python3 sys_bridge.py           # default ws://127.0.0.1:8765
  python3 sys_bridge.py 9000      # custom port
  python3 sys_bridge.py 8765 0.25 # port + sample interval (seconds)
"""

import asyncio
import json
import os
import sys
import time
import signal
import math
from collections import defaultdict, deque
from pathlib import Path

try:
    import websockets
except ImportError:
    print("❌  websockets not installed.  Run:  pip3 install websockets")
    sys.exit(1)

# ─── Config ────────────────────────────────────────────────────────────────────
WS_HOST         = "127.0.0.1"
WS_PORT         = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
SAMPLE_INTERVAL = float(sys.argv[2]) if len(sys.argv) > 2 else 0.20   # 5 Hz
MAX_CORES       = 16   # cap for the display

# ─── Node ID mapping: logical name → CAN-like hex ID ──────────────────────────
NODE_CAN_IDS = {
    "kernel":    "0x001",
    "cpu_pkg":   "0x010",
    # Cores 0-15
    **{f"cpu_core_{i}": f"0x{0x020 + i:03X}" for i in range(MAX_CORES)},
    "ram_ch0":   "0x040",
    "ram_ch1":   "0x041",
    "swap":      "0x042",
    "nvme":      "0x050",
    "sata":      "0x051",
    "net_eth":   "0x060",
    "net_wifi":  "0x061",
    "gpu":       "0x070",
    "entropy":   "0x080",
}

# Bus assignment per node
NODE_BUS = {
    "kernel":   "sys",
    "cpu_pkg":  "pcie",
    "ram_ch0":  "ddr",
    "ram_ch1":  "ddr",
    "swap":     "ddr",
    "nvme":     "pcie",
    "sata":     "sata",
    "net_eth":  "net",
    "net_wifi": "net",
    "gpu":      "pcie",
    "entropy":  "sys",
}
for i in range(MAX_CORES):
    NODE_BUS[f"cpu_core_{i}"] = "pcie"

# ─── State ─────────────────────────────────────────────────────────────────────
clients: set = set()
_prev_cpu:   dict = {}
_prev_disk:  dict = {}
_prev_net:   dict = {}
_prev_time:  float = 0.0
_history:    dict = defaultdict(lambda: deque(maxlen=60))

# ─── /proc readers ─────────────────────────────────────────────────────────────

def read_cpu_usage() -> dict:
    """Returns per-core CPU utilisation 0-100 and overall."""
    result = {}
    try:
        with open("/proc/stat") as f:
            lines = f.readlines()
    except OSError:
        return result

    for line in lines:
        if not line.startswith("cpu"):
            break
        parts = line.split()
        name  = parts[0]             # "cpu", "cpu0", "cpu1", …
        vals  = list(map(int, parts[1:8]))
        idle  = vals[3] + vals[4]    # idle + iowait
        total = sum(vals)

        key = "cpu_pkg" if name == "cpu" else f"cpu_core_{name[3:]}"
        prev = _prev_cpu.get(key)
        if prev:
            d_idle  = idle  - prev["idle"]
            d_total = total - prev["total"]
            usage = 100.0 * (1.0 - d_idle / max(d_total, 1))
            result[key] = max(0.0, min(100.0, usage))
        else:
            result[key] = 0.0
        _prev_cpu[key] = {"idle": idle, "total": total}

    return result


def read_cpu_freq_mhz() -> dict:
    """Per-core CPU frequency from cpufreq sysfs."""
    result = {}
    base = Path("/sys/devices/system/cpu")
    for i in range(MAX_CORES):
        p = base / f"cpu{i}" / "cpufreq" / "scaling_cur_freq"
        if p.exists():
            try:
                result[f"cpu_core_{i}"] = int(p.read_text()) // 1000  # kHz→MHz
            except Exception:
                pass
    return result


def read_cpu_temp() -> float:
    """Return aggregate CPU package temperature (°C)."""
    for zone in sorted(Path("/sys/class/thermal").glob("thermal_zone*")):
        try:
            ttype = (zone / "type").read_text().strip()
            if "x86_pkg_temp" in ttype or "cpu" in ttype.lower():
                return int((zone / "temp").read_text()) / 1000.0
        except Exception:
            pass
    # Fallback: first zone
    try:
        p = Path("/sys/class/thermal/thermal_zone0/temp")
        return int(p.read_text()) / 1000.0
    except Exception:
        return 0.0


def read_meminfo() -> dict:
    """Returns dict with keys: total_mb, used_mb, used_pct, swap_total_mb, swap_used_mb."""
    result = {}
    try:
        with open("/proc/meminfo") as f:
            data = {}
            for line in f:
                k, v = line.split(":", 1)
                data[k.strip()] = int(v.split()[0])  # kB
    except Exception:
        return result

    total    = data.get("MemTotal", 0)
    avail    = data.get("MemAvailable", 0)
    used     = total - avail
    sw_total = data.get("SwapTotal", 0)
    sw_free  = data.get("SwapFree", 0)
    sw_used  = sw_total - sw_free

    result["ram_total_mb"] = total // 1024
    result["ram_used_mb"]  = used  // 1024
    result["ram_used_pct"] = 100.0 * used / max(total, 1)
    result["swap_total_mb"] = sw_total // 1024
    result["swap_used_mb"]  = sw_used  // 1024
    result["swap_used_pct"] = 100.0 * sw_used / max(sw_total, 1)
    return result


def read_diskstats(dt: float) -> dict:
    """Returns MB/s read and write per disk device."""
    result = {}
    try:
        with open("/proc/diskstats") as f:
            lines = f.readlines()
    except Exception:
        return result

    for line in lines:
        parts = line.split()
        if len(parts) < 14:
            continue
        dev  = parts[2]
        # Only real block devices (sda, nvme0n1, vda…) not partitions
        if any(c.isdigit() for c in dev[-2:]) and not dev.startswith("nvme"):
            continue
        if not any(dev.startswith(p) for p in ("sd", "nvme", "vd", "hd", "xvd")):
            continue

        rd_sects = int(parts[5])   # 512-byte sectors read
        wr_sects = int(parts[9])   # 512-byte sectors written

        if dev in _prev_disk and dt > 0:
            d_rd = rd_sects - _prev_disk[dev]["rd"]
            d_wr = wr_sects - _prev_disk[dev]["wr"]
            result[dev] = {
                "read_mbps":  max(0, d_rd * 512 / 1e6 / dt),
                "write_mbps": max(0, d_wr * 512 / 1e6 / dt),
            }
        _prev_disk[dev] = {"rd": rd_sects, "wr": wr_sects}

    return result


def read_netdev(dt: float) -> dict:
    """Returns KB/s rx and tx per interface."""
    result = {}
    try:
        with open("/proc/net/dev") as f:
            lines = f.readlines()[2:]   # skip 2-line header
    except Exception:
        return result

    for line in lines:
        parts = line.split()
        if len(parts) < 10:
            continue
        iface  = parts[0].rstrip(":")
        if iface == "lo":
            continue
        rx = int(parts[1])   # bytes received
        tx = int(parts[9])   # bytes transmitted

        if iface in _prev_net and dt > 0:
            d_rx = rx - _prev_net[iface]["rx"]
            d_tx = tx - _prev_net[iface]["tx"]
            result[iface] = {
                "rx_kbps": max(0, d_rx / 1e3 / dt),
                "tx_kbps": max(0, d_tx / 1e3 / dt),
            }
        _prev_net[iface] = {"rx": rx, "tx": tx}

    return result


def read_loadavg() -> tuple:
    """Returns (load1, load5, load15)."""
    try:
        parts = open("/proc/loadavg").read().split()
        return float(parts[0]), float(parts[1]), float(parts[2])
    except Exception:
        return 0.0, 0.0, 0.0


def read_entropy_bits() -> int:
    """Available entropy from the kernel's random pool."""
    try:
        return int(open("/proc/sys/kernel/random/entropy_avail").read())
    except Exception:
        return 0


def _read_gpu_usage() -> float:
    """
    Best-effort GPU utilisation from sysfs.
    Supports AMDGPU (DRM busy_percent) and Intel i915 (GT busy).
    Falls back to a CPU-correlated estimate if unavailable.
    """
    # AMDGPU: /sys/class/drm/card*/device/gpu_busy_percent
    for p in Path("/sys/class/drm").glob("card*/device/gpu_busy_percent"):
        try:
            return float(p.read_text().strip())
        except Exception:
            pass
    # Intel i915: /sys/class/drm/card*/gt/gt0/rc6_residency_ms (inverse of busy)
    # Not straightforward — skip and fall through to estimate
    # Estimate: mirror ~40% of CPU package load (typical desktop GPU idle)
    try:
        cpu_lines = open("/proc/stat").readline().split()
        vals = list(map(int, cpu_lines[1:8]))
        idle  = vals[3] + vals[4]
        total = sum(vals)
        prev  = _prev_cpu.get("cpu_pkg")
        if prev:
            d_idle  = idle  - prev["idle"]
            d_total = total - prev["total"]
            cpu_pct = 100.0 * (1.0 - d_idle / max(d_total, 1))
            return max(0.0, min(100.0, cpu_pct * 0.4 + 5.0))
    except Exception:
        pass
    return 5.0


# ─── Frame factory ─────────────────────────────────────────────────────────────

def make_frame(node_id: str, meta: dict) -> dict:
    """Pack a telemetry reading into the Aura-Sys frame format."""
    can_id = NODE_CAN_IDS.get(node_id, "0xFFF")
    bus    = NODE_BUS.get(node_id, "sys")
    ts     = int(time.time() * 1000)

    # Pack key metric into 8 "CAN data" bytes so the existing entropy engine
    # and pulse logic keeps working
    pct    = int(meta.get("usage_pct", 0)) & 0xFF
    temp   = int(meta.get("temp_c",    0)) & 0xFF
    freq_l = int(meta.get("freq_mhz",  0)) & 0xFF
    freq_h = (int(meta.get("freq_mhz", 0)) >> 8) & 0xFF
    mb_l   = int(meta.get("used_mb",   0)) & 0xFF
    mb_h   = (int(meta.get("used_mb",  0)) >> 8) & 0xFF
    extra  = int(meta.get("extra",     0)) & 0xFF
    flags  = int(meta.get("flags",     0)) & 0xFF

    data = [pct, temp, freq_l, freq_h, mb_l, mb_h, extra, flags]

    # Track history for entropy calculation (treat usage bytes as payload)
    _history[node_id].append(pct)

    return {
        "timestamp": ts,
        "canId":     can_id,
        "nodeId":    node_id,
        "bus":       bus,
        "dlc":       8,
        "data":      data,
        "type":      "data",
        "meta":      meta,          # rich metrics for HUD panel
    }


# ─── Sample cycle ──────────────────────────────────────────────────────────────

async def sample_and_broadcast():
    global _prev_time
    now = time.time()
    dt  = now - _prev_time if _prev_time else SAMPLE_INTERVAL
    _prev_time = now

    frames = []

    # ── CPU ──────────────────────────────────────────────────────────────────
    cpu_usage = read_cpu_usage()
    cpu_freq  = read_cpu_freq_mhz()
    cpu_temp  = read_cpu_temp()
    load1, load5, _ = read_loadavg()

    # CPU package (aggregate)
    pkg_usage = cpu_usage.get("cpu_pkg", 0.0)
    frames.append(make_frame("cpu_pkg", {
        "usage_pct": round(pkg_usage, 1),
        "temp_c":    round(cpu_temp, 1),
        "load1":     round(load1, 2),
        "load5":     round(load5, 2),
        "label":     f"CPU {pkg_usage:.0f}%  {cpu_temp:.0f}°C",
    }))

    # Per-core
    num_cores = 0
    for i in range(MAX_CORES):
        key   = f"cpu_core_{i}"
        usage = cpu_usage.get(key)
        if usage is None:
            break
        num_cores += 1
        freq = cpu_freq.get(key, 0)
        frames.append(make_frame(key, {
            "usage_pct": round(usage, 1),
            "freq_mhz":  freq,
            "temp_c":    round(cpu_temp, 1),
            "label":     f"C{i}: {usage:.0f}%  {freq} MHz",
        }))

    # ── Memory ───────────────────────────────────────────────────────────────
    mem = read_meminfo()
    if mem:
        frames.append(make_frame("ram_ch0", {
            "usage_pct": round(mem["ram_used_pct"], 1),
            "used_mb":   mem["ram_used_mb"],
            "total_mb":  mem["ram_total_mb"],
            "label":     f"RAM {mem['ram_used_mb']} / {mem['ram_total_mb']} MB",
        }))
        frames.append(make_frame("ram_ch1", {
            "usage_pct": round(mem["ram_used_pct"], 1),
            "used_mb":   mem["ram_used_mb"],
            "total_mb":  mem["ram_total_mb"],
            "label":     f"RAM {mem['ram_used_pct']:.0f}%",
        }))
        if mem["swap_total_mb"] > 0:
            frames.append(make_frame("swap", {
                "usage_pct": round(mem["swap_used_pct"], 1),
                "used_mb":   mem["swap_used_mb"],
                "total_mb":  mem["swap_total_mb"],
                "label":     f"Swap {mem['swap_used_mb']} MB",
            }))

    # ── Disk ─────────────────────────────────────────────────────────────────
    disks = read_diskstats(dt)
    node_map = {"nvme": "nvme", "sda": "sata", "hda": "sata", "vda": "sata", "xvda": "sata"}
    emitted_nodes: set = set()
    for dev, disk_stats in disks.items():
        node_key = next((v for k, v in node_map.items() if dev.startswith(k)), "sata")
        # Only emit one frame per node type (first device wins)
        if node_key in emitted_nodes:
            continue
        emitted_nodes.add(node_key)
        total_mbps = disk_stats["read_mbps"] + disk_stats["write_mbps"]
        frames.append(make_frame(node_key, {
            "usage_pct":    min(100.0, total_mbps * 5),   # scale to %
            "read_mbps":    round(disk_stats["read_mbps"],  2),
            "write_mbps":   round(disk_stats["write_mbps"], 2),
            "device":       dev,
            "label":        f"{dev} R:{disk_stats['read_mbps']:.1f} W:{disk_stats['write_mbps']:.1f} MB/s",
        }))

    # ── Network ───────────────────────────────────────────────────────────────
    nets = read_netdev(dt)
    for iface, net_stats in nets.items():
        is_wifi = iface.startswith("w")
        node_key = "net_wifi" if is_wifi else "net_eth"
        total_kbps = net_stats["rx_kbps"] + net_stats["tx_kbps"]
        frames.append(make_frame(node_key, {
            "usage_pct": min(100.0, total_kbps / 100),  # 10 MB/s = 100%
            "rx_kbps":   round(net_stats["rx_kbps"], 1),
            "tx_kbps":   round(net_stats["tx_kbps"], 1),
            "iface":     iface,
            "label":     f"{iface} ↓{net_stats['rx_kbps']:.0f} ↑{net_stats['tx_kbps']:.0f} KB/s",
        }))

    # ── Entropy pool ──────────────────────────────────────────────────────────
    ent_bits = read_entropy_bits()
    frames.append(make_frame("entropy", {
        "usage_pct": min(100.0, ent_bits / 40.96),   # 4096 max → 100%
        "bits":      ent_bits,
        "label":     f"Entropy pool: {ent_bits} bits",
    }))

    # ── GPU (best-effort via sysfs; falls back to simulated) ──────────────────
    gpu_usage = _read_gpu_usage()
    frames.append(make_frame("gpu", {
        "usage_pct": round(gpu_usage, 1),
        "label":     f"GPU {gpu_usage:.0f}%",
    }))

    # ── Kernel heartbeat ──────────────────────────────────────────────────────
    frames.append(make_frame("kernel", {
        "usage_pct": round(pkg_usage, 1),
        "load1":     round(load1, 2),
        "uptime_s":  int(time.time()),
        "label":     f"Kernel  load: {load1:.2f}",
    }))

    # ── Broadcast ─────────────────────────────────────────────────────────────
    if clients:
        payload_list = [
            json.dumps({"type": "frame", "frame": f, "total_cores": num_cores})
            for f in frames
        ]
        dead = set()
        for ws in list(clients):
            try:
                for p in payload_list:
                    await ws.send(p)
            except Exception:
                dead.add(ws)
        clients.difference_update(dead)


# ─── WebSocket handler ─────────────────────────────────────────────────────────

async def ws_handler(websocket):
    clients.add(websocket)
    # websockets 16.x: remote_address may be a tuple or object
    try:
        addr = websocket.remote_address
    except Exception:
        addr = "unknown"
    print(f"  + {addr} connected  ({len(clients)} total)", flush=True)

    # Send welcome / capabilities
    num_cores = sum(1 for p in Path("/sys/devices/system/cpu").glob("cpu[0-9]*")
                    if (p / "cpufreq").exists())
    mem = read_meminfo()
    try:
        await websocket.send(json.dumps({
            "type":       "hello",
            "version":    "1.0",
            "hostname":   os.uname().nodename,
            "kernel":     os.uname().release,
            "num_cores":  num_cores,
            "ram_total_mb": mem.get("ram_total_mb", 0),
            "sample_hz":  round(1 / SAMPLE_INTERVAL, 1),
        }))
    except Exception:
        clients.discard(websocket)
        return

    try:
        async for raw in websocket:
            try:
                cmd = json.loads(raw)
                if cmd.get("cmd") == "ping":
                    await websocket.send(json.dumps({"type": "pong"}))
            except Exception:
                pass
    except Exception:
        pass
    finally:
        clients.discard(websocket)
        print(f"  - {addr} disconnected  ({len(clients)} total)", flush=True)


# ─── Sample loop ───────────────────────────────────────────────────────────────

async def sample_loop():
    # Warm up: first read to initialise deltas
    read_cpu_usage()
    read_diskstats(SAMPLE_INTERVAL)
    read_netdev(SAMPLE_INTERVAL)
    await asyncio.sleep(SAMPLE_INTERVAL)

    while True:
        t0 = asyncio.get_event_loop().time()
        try:
            await sample_and_broadcast()
        except Exception as e:
            print(f"  ⚠  sample error: {e}", flush=True)
        elapsed = asyncio.get_event_loop().time() - t0
        await asyncio.sleep(max(0, SAMPLE_INTERVAL - elapsed))


# ─── Main ──────────────────────────────────────────────────────────────────────

async def main():
    loop = asyncio.get_event_loop()

    mem = read_meminfo()
    cpu_count = sum(1 for _ in Path("/sys/devices/system/cpu").glob("cpu[0-9]*"))

    print(f"""
{'─'*58}
  ⬡  Aura-Sys • Hardware Telemetry Bridge
{'─'*58}
  Host      : {os.uname().nodename}
  Kernel    : {os.uname().release}
  CPU cores : {cpu_count}
  RAM       : {mem.get('ram_total_mb', '?')} MB
  WS        : ws://{WS_HOST}:{WS_PORT}
  Sample    : {1/SAMPLE_INTERVAL:.0f} Hz  ({SAMPLE_INTERVAL*1000:.0f} ms)
{'─'*58}
  Browser   → http://127.0.0.1:8742
  Then click  📡 Live System  in the HUD
{'─'*58}
""", flush=True)

    asyncio.create_task(sample_loop())

    stop = loop.create_future()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set_result, None)

    async with websockets.serve(ws_handler, WS_HOST, WS_PORT):
        await stop

    print("\n  Bridge stopped cleanly.")


if __name__ == "__main__":
    asyncio.run(main())
