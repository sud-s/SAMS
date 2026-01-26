#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
#  Aura-Bus — Ghost Car setup script
#  Sets up a virtual CAN interface (vcan0) on Linux.
#  Tested on Fedora / Ubuntu / Arch.
# ─────────────────────────────────────────────────────────────
set -e

RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'
BOLD='\033[1m'; RESET='\033[0m'

echo -e "${CYAN}${BOLD}"
echo "  ⬡  Aura-Bus — Ghost Car Setup"
echo "─────────────────────────────────────────────────────────"
echo -e "${RESET}"

# ── 1. Install can-utils if missing ─────────────────────────
if ! command -v cangen &>/dev/null; then
  echo -e "${CYAN}Installing can-utils...${RESET}"
  if command -v dnf &>/dev/null;    then sudo dnf install -y can-utils
  elif command -v apt-get &>/dev/null; then sudo apt-get install -y can-utils
  elif command -v pacman &>/dev/null;  then sudo pacman -S --noconfirm can-utils
  else echo -e "${RED}Could not detect package manager. Install can-utils manually.${RESET}"; exit 1; fi
fi

# ── 2. Install Python deps for the WS bridge ────────────────
echo -e "${CYAN}Checking Python dependencies...${RESET}"
python3 -c "import can" 2>/dev/null || pip3 install --quiet python-can
python3 -c "import websockets" 2>/dev/null || pip3 install --quiet websockets

# ── 3. Load vcan kernel module ───────────────────────────────
echo -e "${CYAN}Loading vcan kernel module...${RESET}"
sudo modprobe vcan

# ── 4. Create & bring up vcan0 ───────────────────────────────
if ip link show vcan0 &>/dev/null; then
  echo -e "${GREEN}vcan0 already exists — bringing it up${RESET}"
  sudo ip link set up vcan0 2>/dev/null || true
else
  echo -e "${CYAN}Creating vcan0 interface...${RESET}"
  sudo ip link add dev vcan0 type vcan
  sudo ip link set up vcan0
fi

echo -e "${GREEN}${BOLD}"
echo "  ✓ vcan0 is live"
echo "─────────────────────────────────────────────────────────"
echo -e "${RESET}"
echo -e "Next steps (run each in a separate terminal tab):"
echo ""
echo -e "  ${CYAN}Tab 1${RESET} — Start the WebSocket bridge:"
echo "    python3 bridge.py"
echo ""
echo -e "  ${CYAN}Tab 2${RESET} — Generate CAN traffic:"
echo "    cangen vcan0 -g 10 -v"
echo ""
echo -e "  ${CYAN}Tab 3${RESET} — Serve Aura-Bus:"
echo "    python3 -m http.server 8742 --bind 127.0.0.1"
echo ""
echo -e "  ${CYAN}Browser${RESET} → http://127.0.0.1:8742"
echo "    Click '📡 Live vcan0' to switch from simulator to real data"
echo ""
echo -e "  ${CYAN}Error storm trigger:${RESET}"
echo "    for i in \$(seq 100); do cansend vcan0 7DF#FFFFFFFFFFFFFFFF; sleep 0.01; done"
echo ""
