#!/bin/bash
# A.R.I.A. - avvio su macOS (doppio clic)
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  osascript -e 'display dialog "Per A.R.I.A. serve Python 3. Installalo da python.org oppure con: xcode-select --install" buttons {"OK"}'
  exit 1
fi
nohup python3 aria.py >/dev/null 2>&1 &
