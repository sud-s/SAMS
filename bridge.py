#!/usr/bin/env python3
"""
bridge.py — Aura-Bus vcan0 ↔ Browser WebSocket Bridge.

Reads raw CAN frames from a SocketCAN interface (default: vcan0) and
broadcasts them as JSON to every connected browser client in real time.

Protocol (browser ← bridge):
  { "type": "frame", "frame": { ...CANFrame } }
  { "type": "error", "frame": { ...ErrorFrame } }
  { "type": "status", "msg": "...", "iface": "vcan0", "connected": true }

Protocol (browser → bridge):
  { "cmd": "setIface", "value": "vcan0" }   — switch CAN interface
  { "cmd": "ping" }                          — keepalive
"""

import asyncio
import json
import signal
import time
import sys
from collections import defaultdict

try:
    import can
except ImportError:
    print("❌  python-can not found. Run: pip3 install python-can")
    sys.exit(1)

try:
    import websockets
    from websockets.server import serve
except ImportError:
    print("❌  websockets not found. Run: pip3 install websockets")
    sys.exit(1)

# ── Config ─────────────────────────────────────────────────────────────────────
WS_HOST   = "127.0.0.1"
WS_PORT   = 8765
CAN_IFACE = "vcan0"
CAN_BUSTYPE = "socketcan"

# Known CAN ID → (nodeId, busType) mappings matching topology.js
# Extend this to match your real DBC
CAN_ID_MAP = {
    0x025: ("steering",     "powertrain"),
    0x040: ("bcm",          "body"),
    0x050: ("airbag",       "safety"),
    0x0C8: ("engine",       "powertrain"),
    0x126: ("gateway",      "gateway"),
    0x1A0: ("tcu",          "powertrain"),
    0x1B4: ("abs",          "powertrain"),
    0x270: ("doorFL",       "body"),
    0x271: ("doorFR",       "body"),
    0x272: ("doorRL",       "body"),
    0x273: ("doorRR",       "body"),
    0x3B0: ("infotainment", "body"),
    0x408: ("adas",         "adas"),
    0x7DF: ("obd",          "diagnostic"),
}

# ── State ──────────────────────────────────────────────────────────────────────
clients: set = set()
stats = defaultdict(int)  # frame counts per nodeId
current_iface = CAN_IFACE
bus_instance = None

# ── Helpers ───────────────────────────────────────────────────────────────────
def can_msg_to_frame(msg) -> dict:
    arb_id = msg.arbitration_id
    node_id, bus_type = CAN_ID_MAP.get(arb_id, ("unknown", "body"))
    is_error = msg.is_error_frame

    return {
        "timestamp": int(msg.timestamp * 1000),  # ms epoch
        "canId":  f"0x{arb_id:03X}",
        "nodeId": node_id,
        "bus":    bus_type,
        "dlc":    msg.dlc,
        "data":   list(msg.data),
        "type":   "error" if is_error else "data",
        **({"errorCode": 1} if is_error else {}),
    }

async def broadcast(payload: dict):
    if not clients:
        return
    msg = json.dumps(payload)
    # Send to all clients concurrently; remove dead ones
    dead = set()
    for ws in clients:
        try:
            await ws.send(msg)
        except Exception:
            dead.add(ws)
    clients.difference_update(dead)

# ── CAN reader loop (runs in executor thread) ─────────────────────────────────
def read_can_blocking(loop, iface):
    """
    Blocking CAN reader — runs in a thread pool (not the event loop).
    Calls asyncio.run_coroutine_threadsafe to post each frame.
    """
    global bus_instance
    print(f"  🚗  Opening {iface} …", flush=True)
    try:
        bus_instance = can.interface.Bus(channel=iface, bustype=CAN_BUSTYPE)
    except Exception as e:
        print(f"  ❌  Could not open {iface}: {e}", flush=True)
        asyncio.run_coroutine_threadsafe(
            broadcast({"type": "status", "msg": str(e), "iface": iface, "connected": False}),
            loop,
        )
        return

    asyncio.run_coroutine_threadsafe(
        broadcast({"type": "status", "msg": f"Connected to {iface}", "iface": iface, "connected": True}),
        loop,
    )
    print(f"  ✓  Listening on {iface}", flush=True)

    while True:
        try:
            msg = bus_instance.recv(timeout=1.0)
        except Exception as e:
            print(f"  ⚠  recv error: {e}", flush=True)
            break
        if msg is None:
            continue  # timeout — loop again

        frame = can_msg_to_frame(msg)
        stats[frame["nodeId"]] += 1

        payload = {
            "type": "error" if frame["type"] == "error" else "frame",
            "frame": frame,
        }
        asyncio.run_coroutine_threadsafe(broadcast(payload), loop)

    if bus_instance:
        bus_instance.shutdown()
        bus_instance = None

# ── WebSocket handler ─────────────────────────────────────────────────────────
async def ws_handler(websocket):
    global current_iface

    clients.add(websocket)
    remote = websocket.remote_address
    print(f"  + Client connected: {remote}", flush=True)

    # Send current status immediately
    await websocket.send(json.dumps({
        "type": "status",
        "msg": f"Bridge running — interface: {current_iface}",
        "iface": current_iface,
        "connected": bus_instance is not None,
    }))

    try:
        async for raw in websocket:
            try:
                cmd = json.loads(raw)
                if cmd.get("cmd") == "ping":
                    await websocket.send(json.dumps({"type": "pong"}))
                elif cmd.get("cmd") == "setIface":
                    current_iface = cmd.get("value", CAN_IFACE)
                    print(f"  ↺  Switching to {current_iface}", flush=True)
                elif cmd.get("cmd") == "stats":
                    await websocket.send(json.dumps({"type": "stats", "data": dict(stats)}))
            except Exception:
                pass
    except Exception:
        pass
    finally:
        clients.discard(websocket)
        print(f"  - Client disconnected: {remote}", flush=True)

# ── Main ──────────────────────────────────────────────────────────────────────
async def main():
    loop = asyncio.get_event_loop()

    # Start CAN reader in a background thread
    loop.run_in_executor(None, read_can_blocking, loop, current_iface)

    # Stats broadcast every 5s
    async def stats_loop():
        while True:
            await asyncio.sleep(5)
            if clients:
                await broadcast({"type": "stats", "data": dict(stats)})

    asyncio.create_task(stats_loop())

    print(f"\n{'─'*56}")
    print(f"  ⬡  Aura-Bus WebSocket Bridge")
    print(f"{'─'*56}")
    print(f"  WS endpoint  : ws://{WS_HOST}:{WS_PORT}")
    print(f"  CAN interface: {current_iface}")
    print(f"{'─'*56}")
    print(f"  Run in another terminal:")
    print(f"    cangen {current_iface} -g 10 -v")
    print(f"{'─'*56}\n")

    async with serve(ws_handler, WS_HOST, WS_PORT):
        # Keep running until Ctrl-C
        stop = asyncio.get_event_loop().create_future()
        loop.add_signal_handler(signal.SIGINT,  stop.set_result, None)
        loop.add_signal_handler(signal.SIGTERM, stop.set_result, None)
        await stop

    if bus_instance:
        bus_instance.shutdown()
    print("\n  Bridge shut down cleanly.")

if __name__ == "__main__":
    if len(sys.argv) > 1:
        CAN_IFACE     = sys.argv[1]
        current_iface = CAN_IFACE
    asyncio.run(main())
