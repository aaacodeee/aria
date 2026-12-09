#!/usr/bin/env bash
# A.R.I.A. - installazione per macOS e Linux
#   Free:  curl -fsSL https://acode.it/aria/install.sh | bash
#   Pro:   curl -fsSL https://acode.it/aria/install.sh | bash -s -- --pro
set -euo pipefail

SITE="${ARIA_SITE:-https://acode.it/aria}"
GITHUB="${ARIA_GITHUB:-https://github.com/aaacodeee/aria/releases/latest/download}"
PRO_PATH="pro-aaxbwpldayw1"
EDITION="free"; START=1; DEST=""
while [ $# -gt 0 ]; do
  case "$1" in
    --pro) EDITION="pro" ;;
    --no-start) START=0 ;;
    --dir) DEST="$2"; shift ;;
    *) echo "Opzione sconosciuta: $1" ;;
  esac
  shift
done

c() { printf '\033[36m%s\033[0m\n' "$*"; }
ok() { printf '\033[32m✔ %s\033[0m\n' "$*"; }
die() { printf '\033[31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

OS="$(uname -s)"
case "$OS" in Darwin) SYS=mac ;; Linux) SYS=linux ;; *) die "Sistema non supportato: $OS (su Windows usa install.ps1)";; esac
[ -n "$DEST" ] || { [ "$SYS" = mac ] && DEST="$HOME/Applications/ARIA" || DEST="$HOME/.local/share/aria"; }

c "A.R.I.A. — Advanced Responsive Intelligence Assistant ($EDITION, $SYS)"

# 1. Python 3.9+
PY="$(command -v python3 || true)"
if [ -z "$PY" ] || ! "$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; then
  if [ "$SYS" = mac ]; then
    die "Serve Python 3.9 o successivo. Installalo da https://www.python.org/downloads/macos/ (oppure: xcode-select --install) e rilancia questo comando."
  else
    die "Serve Python 3.9 o successivo. Esempio: sudo apt install python3   (Fedora: sudo dnf install python3, Arch: sudo pacman -S python)"
  fi
fi
ok "Python: $("$PY" --version 2>&1)"

# 2. Browser (serve Chrome o Edge per il riconoscimento vocale)
if [ "$SYS" = mac ]; then
  ls "/Applications/Google Chrome.app" "/Applications/Microsoft Edge.app" >/dev/null 2>&1 && ok "Browser trovato" \
    || c "Consiglio: installa Google Chrome o Microsoft Edge (servono per la voce)."
else
  command -v google-chrome >/dev/null 2>&1 || command -v google-chrome-stable >/dev/null 2>&1 || command -v microsoft-edge >/dev/null 2>&1 \
    && ok "Browser trovato" || c "Consiglio: installa Google Chrome (il riconoscimento vocale non funziona con Chromium)."
fi

# 3. Scarica
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
ZIP="ARIA-Free.zip"; URLS="$SITE/download/$ZIP $GITHUB/$ZIP"
if [ "$EDITION" = pro ]; then ZIP="ARIA-Pro.zip"; URLS="$SITE/$PRO_PATH/$ZIP"; fi
GOT=0
for u in $URLS; do
  c "Scarico $u"
  if curl -fL --retry 2 --progress-bar -o "$TMP/$ZIP" "$u"; then GOT=1; break; fi
done
[ "$GOT" = 1 ] || die "Download non riuscito. Controlla la connessione o scarica lo zip da $SITE"

# 4. Estrai (i dati dell'utente stanno altrove: l'aggiornamento non li tocca)
mkdir -p "$DEST"
"$PY" - "$TMP/$ZIP" "$DEST" <<'PYEOF'
import sys, zipfile, os, shutil
src, dest = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(src) as z:
    names = z.namelist()
    root = names[0].split("/")[0] + "/" if all(n.startswith(names[0].split("/")[0] + "/") for n in names) else ""
    for n in names:
        rel = n[len(root):]
        if not rel:
            continue
        out = os.path.join(dest, rel)
        if n.endswith("/"):
            os.makedirs(out, exist_ok=True)
            continue
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with z.open(n) as fi, open(out, "wb") as fo:
            shutil.copyfileobj(fi, fo)
        mode = (z.getinfo(n).external_attr >> 16) & 0o777
        if mode:
            os.chmod(out, mode)
PYEOF
chmod +x "$DEST/avvia-aria.sh" "$DEST/Avvia ARIA.command" 2>/dev/null || true
# il pacchetto Free non deve contenere file Pro di una vecchia installazione (e viceversa: vengono riscritti)
[ "$EDITION" = free ] && rm -f "$DEST/aria_pro.py" "$DEST/web/hands.js" "$DEST/web/vision.js" && rm -rf "$DEST/web/vendor/models" "$DEST/web/vendor/wasm" "$DEST/web/vendor/vision_bundle.mjs"
ok "Installata in $DEST"

# 5. Collegamenti
if [ "$SYS" = mac ]; then
  APPB="$HOME/Applications/A.R.I.A.app"
  mkdir -p "$APPB/Contents/MacOS" "$APPB/Contents/Resources"
  cat > "$APPB/Contents/MacOS/ARIA" <<SH
#!/bin/bash
cd "$DEST" && exec $PY aria.py
SH
  chmod +x "$APPB/Contents/MacOS/ARIA"
  cp "$DEST/assets/aria.icns" "$APPB/Contents/Resources/aria.icns" 2>/dev/null || true
  cat > "$APPB/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>A.R.I.A.</string><key>CFBundleExecutable</key><string>ARIA</string>
<key>CFBundleIdentifier</key><string>it.acode.aria</string><key>CFBundleIconFile</key><string>aria.icns</string>
<key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/>
</dict></plist>
PL
  ok "App creata: $APPB (la trovi in Launchpad / Applicazioni)"
else
  mkdir -p "$HOME/.local/share/applications" "$HOME/.local/bin"
  cat > "$HOME/.local/bin/aria" <<SH
#!/bin/sh
cd "$DEST" && exec $PY aria.py "\$@"
SH
  chmod +x "$HOME/.local/bin/aria"
  cat > "$HOME/.local/share/applications/aria.desktop" <<DT
[Desktop Entry]
Type=Application
Name=A.R.I.A.
Comment=Advanced Responsive Intelligence Assistant
Exec=$HOME/.local/bin/aria
Icon=$DEST/assets/aria.png
Terminal=false
Categories=Utility;
DT
  ok "Collegamento creato nel menu delle applicazioni (comando: aria)"
fi

if [ "$START" = 1 ]; then
  c "Avvio A.R.I.A.…"
  (cd "$DEST" && nohup "$PY" aria.py >/dev/null 2>&1 &)
fi
ok "Fatto. Al primo avvio si apre la guida."
