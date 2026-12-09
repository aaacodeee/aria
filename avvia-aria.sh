#!/bin/sh
# A.R.I.A. - avvio su Linux
cd "$(dirname "$0")" || exit 1
command -v python3 >/dev/null 2>&1 || { echo "Serve Python 3: sudo apt install python3  (o dnf/pacman)"; exit 1; }
nohup python3 aria.py >/dev/null 2>&1 &
