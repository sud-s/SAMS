#!/usr/bin/env python3
"""
tui.py — Aura-Sys Terminal Dashboard
──────────────────────────────────────
Full-screen Textual TUI. Reads /proc directly — no bridge needed.

Usage:
    pip3 install textual
    python3 tui.py
"""

import os
import time
from collections import deque
from pathlib import Path

from textual.app import App, ComposeResult
from textual.widget import Widget
from textual.widgets import Header, Footer
from textual.reactive import reactive
from rich.text import Text
from rich.panel import Panel
from rich.console import Console, ConsoleOptions, RenderResult
from rich.measure import Measurement

# ── /proc readers ─────────────────────────────────────────────────────────────

_prev_cpu:  dict = {}
_prev_disk: dict = {}
_prev_net:  dict = {}
_prev_time: float = time.time()


def read_cpu_usage() -> dict:
    result = {}
    try:
        lines = Path("/proc/stat").read_text().splitlines()
    except OSError:
        return result
    for line in lines:
        if not line.startswith("cpu"):
            break
        parts = line.split()
        name  = parts[0]
        vals  = list(map(int, parts[1:8]))
        idle  = vals[3] + vals[4]
        total = sum(vals)
        key   = "pkg" if name == "cpu" else f"core_{name[3:]}"
        prev  = _prev_cpu.get(key)
        if prev:
            d_idle  = idle  - prev["idle"]
            d_total = total - prev["total"]
            result[key] = max(0.0, min(100.0, 100.0 * (1.0 - d_idle / max(d_total, 1))))
        else:
            result[key] = 0.0
        _prev_cpu[key] = {"idle": idle, "total": total}
    return result


def read_cpu_freq() -> dict:
    result = {}
    for i in range(32):
        p = Path(f"/sys/devices/system/cpu/cpu{i}/cpufreq/scaling_cur_freq")
        if p.exists():
            try:
                result[i] = int(p.read_text()) // 1000
            except Exception:
                pass
    return result


def read_cpu_temp() -> float:
    for zone in sorted(Path("/sys/class/thermal").glob("thermal_zone*")):
        try:
            ttype = (zone / "type").read_text().strip()
            if "x86_pkg_temp" in ttype or "cpu" in ttype.lower():
                return int((zone / "temp").read_text()) / 1000.0
        except Exception:
            pass
    try:
        return int(Path("/sys/class/thermal/thermal_zone0/temp").read_text()) / 1000.0
    except Exception:
        return 0.0


def read_meminfo() -> dict:
    try:
        data = {}
        for line in Path("/proc/meminfo").read_text().splitlines():
            k, v = line.split(":", 1)
            data[k.strip()] = int(v.split()[0])
        total    = data.get("MemTotal", 1)
        avail    = data.get("MemAvailable", 0)
        used     = total - avail
        sw_total = data.get("SwapTotal", 0)
        sw_used  = sw_total - data.get("SwapFree", 0)
        return {
            "ram_total_mb": total // 1024,
            "ram_used_mb":  used  // 1024,
            "ram_pct":      100.0 * used / max(total, 1),
            "swap_total_mb": sw_total // 1024,
            "swap_used_mb":  sw_used  // 1024,
            "swap_pct":      100.0 * sw_used / max(sw_total, 1),
        }
    except Exception:
        return {}


def read_diskstats(dt: float) -> dict:
    result = {}
    try:
        lines = Path("/proc/diskstats").read_text().splitlines()
    except Exception:
        return result
    for line in lines:
        parts = line.split()
        if len(parts) < 14:
            continue
        dev = parts[2]
        if not any(dev.startswith(p) for p in ("sd", "nvme", "vd", "hd", "xvd")):
            continue
        if any(c.isdigit() for c in dev[-2:]) and not dev.startswith("nvme"):
            continue
        rd, wr = int(parts[5]), int(parts[9])
        if dev in _prev_disk and dt > 0:
            result[dev] = {
                "read_mbps":  max(0, (rd - _prev_disk[dev]["rd"]) * 512 / 1e6 / dt),
                "write_mbps": max(0, (wr - _prev_disk[dev]["wr"]) * 512 / 1e6 / dt),
            }
        _prev_disk[dev] = {"rd": rd, "wr": wr}
    return result


def read_netdev(dt: float) -> dict:
    result = {}
    try:
        lines = Path("/proc/net/dev").read_text().splitlines()[2:]
    except Exception:
        return result
    for line in lines:
        parts = line.split()
        if len(parts) < 10:
            continue
        iface = parts[0].rstrip(":")
        if iface == "lo":
            continue
        rx, tx = int(parts[1]), int(parts[9])
        if iface in _prev_net and dt > 0:
            result[iface] = {
                "rx_kbps": max(0, (rx - _prev_net[iface]["rx"]) / 1e3 / dt),
                "tx_kbps": max(0, (tx - _prev_net[iface]["tx"]) / 1e3 / dt),
            }
        _prev_net[iface] = {"rx": rx, "tx": tx}
    return result


def read_loadavg() -> tuple:
    try:
        parts = Path("/proc/loadavg").read_text().split()
        return float(parts[0]), float(parts[1]), float(parts[2])
    except Exception:
        return 0.0, 0.0, 0.0


def read_entropy() -> int:
    try:
        return int(Path("/proc/sys/kernel/random/entropy_avail").read_text())
    except Exception:
        return 0


def read_uptime() -> float:
    try:
        return float(Path("/proc/uptime").read_text().split()[0])
    except Exception:
        return 0.0


# ── Render helpers ────────────────────────────────────────────────────────────

def bar(pct: float, width: int = 20) -> Text:
    filled = max(0, min(width, int(pct / 100 * width)))
    empty  = width - filled
    color  = "bright_cyan" if pct < 50 else "yellow" if pct < 75 else "orange1" if pct < 90 else "bright_red"
    t = Text(no_wrap=True)
    t.append("█" * filled, style=color)
    t.append("░" * empty,  style="grey23")
    return t


def sparkline(history: deque, width: int = 28) -> Text:
    blocks = " ▁▂▃▄▅▆▇█"
    t = Text(no_wrap=True)
    vals = list(history)[-width:]
    if not vals:
        t.append("─" * width, style="grey23")
        return t
    mx = max(vals) or 1
    for v in vals:
        idx   = int(v / mx * (len(blocks) - 1))
        ratio = v / mx
        style = "bright_cyan" if ratio < 0.4 else "yellow" if ratio < 0.75 else "bright_red"
        t.append(blocks[idx], style=style)
    return t


def fmt_uptime(s: float) -> str:
    s = int(s)
    d, s = divmod(s, 86400)
    h, s = divmod(s, 3600)
    m, s = divmod(s, 60)
    return f"{d}d {h:02d}:{m:02d}:{s:02d}" if d else f"{h:02d}:{m:02d}:{s:02d}"


def pct_color(pct: float) -> str:
    return "bright_cyan" if pct < 50 else "yellow" if pct < 75 else "orange1" if pct < 90 else "bright_red"


# ── Widgets ───────────────────────────────────────────────────────────────────

class CPUWidget(Widget):
    data: reactive[dict] = reactive({})

    def __init__(self):
        super().__init__()
        self._cpu   = {}
        self._freq  = {}
        self._temp  = 0.0
        self._load  = (0.0, 0.0, 0.0)
        self._hist: dict[str, deque] = {}

    def set_data(self, cpu, freq, temp, load):
        self._cpu  = cpu
        self._freq = freq
        self._temp = temp
        self._load = load
        for k, v in cpu.items():
            self._hist.setdefault(k, deque(maxlen=30)).append(v)
        self.refresh()

    def render(self) -> Text:
        cpu  = self._cpu
        freq = self._freq
        temp = self._temp
        load = self._load

        t = Text(no_wrap=True)
        pkg = cpu.get("pkg", 0.0)

        t.append("⬡ CPU\n", style="bold bright_cyan")
        t.append("─" * 48 + "\n", style="grey23")

        # Package row
        t.append(f" Package  ", style="bold bright_white")
        t.append_text(bar(pkg, 24))
        t.append(f" {pkg:5.1f}%", style=f"bold {pct_color(pkg)}")
        t.append(f"  {temp:.0f}°C", style="bright_red" if temp > 80 else "yellow")
        t.append(f"  load {load[0]:.2f}\n", style="grey70")

        # Sparkline
        t.append(f" history  ", style="grey50")
        t.append_text(sparkline(self._hist.get("pkg", deque()), 24))
        t.append("\n\n", style="")

        # Per-core rows
        cores = sorted(
            [(k, v) for k, v in cpu.items() if k.startswith("core_")],
            key=lambda x: int(x[0].split("_")[1])
        )
        for key, pct in cores:
            idx = int(key.split("_")[1])
            mhz = self._freq.get(idx, 0)
            ghz = f"{mhz/1000:.2f}" if mhz else "?.??"
            t.append(f" Core {idx:<3} ", style="bright_white")
            t.append_text(bar(pct, 24))
            t.append(f" {pct:5.1f}%", style=f"bold {pct_color(pct)}")
            t.append(f"  {ghz} GHz\n", style="grey70")

        return t


class MemWidget(Widget):
    def __init__(self):
        super().__init__()
        self._mem  = {}
        self._ram_hist  = deque(maxlen=30)
        self._swap_hist = deque(maxlen=30)

    def set_data(self, mem):
        self._mem = mem
        self._ram_hist.append(mem.get("ram_pct", 0))
        self._swap_hist.append(mem.get("swap_pct", 0))
        self.refresh()

    def render(self) -> Text:
        m = self._mem
        t = Text(no_wrap=True)

        ram_pct  = m.get("ram_pct",  0.0)
        swap_pct = m.get("swap_pct", 0.0)
        used     = m.get("ram_used_mb",  0)
        total    = m.get("ram_total_mb", 1)
        su       = m.get("swap_used_mb",  0)
        st       = m.get("swap_total_mb", 0)

        t.append("⬡ Memory\n", style="bold bright_cyan")
        t.append("─" * 48 + "\n", style="grey23")

        t.append(" RAM      ", style="bold bright_white")
        t.append_text(bar(ram_pct, 24))
        t.append(f" {ram_pct:5.1f}%", style=f"bold {pct_color(ram_pct)}")
        t.append(f"  {used/1024:.1f}/{total/1024:.1f} GB\n", style="grey70")

        t.append(" history  ", style="grey50")
        t.append_text(sparkline(self._ram_hist, 24))
        t.append("\n\n")

        t.append(" Swap     ", style="bold bright_white")
        t.append_text(bar(swap_pct, 24))
        t.append(f" {swap_pct:5.1f}%", style=f"bold {pct_color(swap_pct)}")
        if st > 0:
            t.append(f"  {su}/{st} MB\n", style="grey70")
        else:
            t.append("  no swap\n", style="grey50")

        t.append(" history  ", style="grey50")
        t.append_text(sparkline(self._swap_hist, 24))
        t.append("\n")

        return t


class DiskNetWidget(Widget):
    def __init__(self):
        super().__init__()
        self._disks = {}
        self._nets  = {}
        self._rx_hist: dict[str, deque] = {}
        self._tx_hist: dict[str, deque] = {}

    def set_data(self, disks, nets):
        self._disks = disks
        self._nets  = nets
        for iface, n in nets.items():
            self._rx_hist.setdefault(iface, deque(maxlen=30)).append(n["rx_kbps"])
            self._tx_hist.setdefault(iface, deque(maxlen=30)).append(n["tx_kbps"])
        self.refresh()

    def render(self) -> Text:
        t = Text(no_wrap=True)

        t.append("⬡ Storage\n", style="bold bright_green")
        t.append("─" * 48 + "\n", style="grey23")

        if self._disks:
            for dev, d in self._disks.items():
                total = d["read_mbps"] + d["write_mbps"]
                pct   = min(100.0, total / 5.0)
                t.append(f" {dev:<10}", style="bold bright_white")
                t.append_text(bar(pct, 20))
                t.append(f"  R:{d['read_mbps']:5.1f} W:{d['write_mbps']:5.1f} MB/s\n", style="grey70")
        else:
            t.append(" no disk activity\n", style="grey50")

        t.append("\n⬡ Network\n", style="bold bright_green")
        t.append("─" * 48 + "\n", style="grey23")

        if self._nets:
            for iface, n in self._nets.items():
                total = n["rx_kbps"] + n["tx_kbps"]
                pct   = min(100.0, total / 1000.0)
                icon  = "📶" if iface.startswith("w") else "🔌"
                t.append(f" {icon} {iface:<9}", style="bold bright_white")
                t.append_text(bar(pct, 20))
                t.append(f"  ↓{n['rx_kbps']:6.0f} ↑{n['tx_kbps']:6.0f} KB/s\n", style="grey70")
                t.append(f"   {'':10}", style="")
                t.append_text(sparkline(self._rx_hist.get(iface, deque()), 20))
                t.append("\n")
        else:
            t.append(" no network activity\n", style="grey50")

        return t


class EntropyWidget(Widget):
    def __init__(self):
        super().__init__()
        self._bits   = 0
        self._uptime = 0.0
        self._host   = os.uname().nodename
        self._kernel = os.uname().release
        self._hist   = deque(maxlen=30)

    def set_data(self, bits, uptime):
        self._bits   = bits
        self._uptime = uptime
        self._hist.append(bits)
        self.refresh()

    def render(self) -> Text:
        bits   = self._bits
        pct    = min(100.0, bits / 40.96)
        t = Text(no_wrap=True)

        t.append("⬡ System\n", style="bold bright_yellow")
        t.append("─" * 48 + "\n", style="grey23")
        t.append(" Host    ", style="grey70")
        t.append(f" {self._host}\n", style="bold bright_white")
        t.append(" Kernel  ", style="grey70")
        t.append(f" {self._kernel}\n", style="bright_white")
        t.append(" Uptime  ", style="grey70")
        t.append(f" {fmt_uptime(self._uptime)}\n\n", style="bright_white")

        t.append("⬡ Entropy Pool\n", style="bold bright_yellow")
        t.append("─" * 48 + "\n", style="grey23")
        t.append(" Pool    ", style="bold bright_white")
        t.append_text(bar(pct, 24))
        t.append(f" {bits} bits\n", style=f"bold {pct_color(100 - pct)}")
        t.append(" history ", style="grey50")
        t.append_text(sparkline(self._hist, 24))
        t.append("\n")

        return t


# ── App ───────────────────────────────────────────────────────────────────────

class AuraSysTUI(App):

    CSS = """
    Screen {
        background: #020408;
        layout: grid;
        grid-size: 2 2;
        grid-gutter: 1 2;
        padding: 0 1;
    }

    CPUWidget {
        row-span: 2;
        border: round #00E5FF;
        padding: 0 1;
        height: 100%;
    }

    MemWidget {
        border: round #00E5FF;
        padding: 0 1;
        height: 1fr;
    }

    DiskNetWidget {
        border: round #39FF14;
        padding: 0 1;
        height: 1fr;
    }

    EntropyWidget {
        border: round #FFD700;
        padding: 0 1;
        height: 1fr;
    }

    Header {
        background: #020408;
        color: #00E5FF;
        text-style: bold;
        height: 1;
    }

    Footer {
        background: #020408;
        color: #3A5A7A;
        height: 1;
    }
    """

    TITLE    = "⬡ Aura-Sys — Linux Hardware Telemetry"
    BINDINGS = [("q", "quit", "Quit"), ("r", "reset", "Reset")]

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        yield CPUWidget()
        yield MemWidget()
        yield DiskNetWidget()
        yield EntropyWidget()
        yield Footer()

    def on_mount(self) -> None:
        global _prev_time
        # warm-up reads so first delta is non-zero
        read_cpu_usage()
        read_diskstats(0.5)
        read_netdev(0.5)
        _prev_time = time.time()
        self.set_interval(0.5, self._tick)

    def _tick(self) -> None:
        global _prev_time
        now = time.time()
        dt  = max(now - _prev_time, 0.01)
        _prev_time = now

        cpu   = read_cpu_usage()
        freq  = read_cpu_freq()
        temp  = read_cpu_temp()
        load  = read_loadavg()
        mem   = read_meminfo()
        disks = read_diskstats(dt)
        nets  = read_netdev(dt)
        bits  = read_entropy()
        up    = read_uptime()

        self.query_one(CPUWidget).set_data(cpu, freq, temp, load)
        self.query_one(MemWidget).set_data(mem)
        self.query_one(DiskNetWidget).set_data(disks, nets)
        self.query_one(EntropyWidget).set_data(bits, up)

    def action_reset(self) -> None:
        _prev_cpu.clear()
        _prev_disk.clear()
        _prev_net.clear()


if __name__ == "__main__":
    AuraSysTUI().run()
