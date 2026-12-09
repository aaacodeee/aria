"""A.R.I.A. — livello di sistema operativo: Windows, macOS e Linux.

Tutto quello che tocca il sistema (aprire app e file, tasti multimediali, volume, mouse, statistiche,
batteria, screenshot, blocco/spegnimento, browser in modalità app, più monitor) passa da qui.
Solo libreria standard di Python.
"""
from __future__ import annotations

import ctypes
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.parse
from pathlib import Path

log = logging.getLogger("aria")
HOME = Path.home()
SYSTEM = "windows" if os.name == "nt" else "mac" if sys.platform == "darwin" else "linux"
IS_WIN, IS_MAC, IS_LINUX = SYSTEM == "windows", SYSTEM == "mac", SYSTEM == "linux"
NO_WINDOW = 0x08000000 if IS_WIN else 0
SIMULATE = os.environ.get("ARIA_SIMULATE") == "1"      # prove: registra le azioni senza eseguirle


def norm(text: str) -> str:
    t = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def run(cmd: list[str], timeout: float = 10, quiet: bool = True) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(cmd, capture_output=True, timeout=timeout, creationflags=NO_WINDOW)
    except (OSError, subprocess.SubprocessError) as exc:
        if not quiet:
            log.warning("%s: %s", cmd[0], exc)
        return None


def spawn(cmd: list[str]) -> bool:
    try:
        subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW,
                         start_new_session=not IS_WIN)
        return True
    except OSError as exc:
        log.warning("Avvio non riuscito %s: %s", cmd[0], exc)
        return False


def has(cmd: str) -> bool:
    return shutil.which(cmd) is not None


def powershell(cmd: str, timeout: float = 20) -> str:
    r = run(["powershell", "-NoProfile", "-NonInteractive", "-Command", cmd], timeout)
    return r.stdout.decode("utf-8", "replace") if r else ""


def osascript(script: str, timeout: float = 10) -> str:
    r = run(["osascript", "-e", script], timeout)
    return r.stdout.decode("utf-8", "replace").strip() if r else ""


# ================================ cartelle dell'utente ================================
def _xdg_dir(name: str) -> Path | None:
    if not IS_LINUX or not has("xdg-user-dir"):
        return None
    r = run(["xdg-user-dir", name], 3)
    p = Path(r.stdout.decode().strip()) if r and r.stdout.strip() else None
    return p if p and p.is_dir() and p != HOME else None


_FOLDER_KEYS = {"desktop": ("Desktop", "DESKTOP"), "scrivania": ("Desktop", "DESKTOP"), "documenti": ("Documents", "DOCUMENTS"),
                "download": ("Downloads", "DOWNLOAD"), "downloads": ("Downloads", "DOWNLOAD"), "scaricati": ("Downloads", "DOWNLOAD"),
                "immagini": ("Pictures", "PICTURES"), "foto": ("Pictures", "PICTURES"), "musica": ("Music", "MUSIC"),
                "video": ("Videos", "VIDEOS"), "filmati": ("Movies", "VIDEOS"), "home": ("", "")}
_IT_NAMES = {"Desktop": "Scrivania", "Documents": "Documenti", "Downloads": "Scaricati", "Pictures": "Immagini",
             "Music": "Musica", "Videos": "Video"}


def user_folder(alias: str) -> Path | None:
    key = norm(alias)
    if key not in _FOLDER_KEYS:
        return None
    eng, xdg = _FOLDER_KEYS[key]
    if not eng:
        return HOME
    if IS_MAC and eng == "Videos":
        eng = "Movies"
    p = _xdg_dir(xdg) if xdg else None
    if p:
        return p
    for cand in (HOME / eng, HOME / "OneDrive" / eng, HOME / _IT_NAMES.get(eng, eng)):
        if cand.exists():
            return cand
    return HOME / eng


def search_roots() -> list[Path]:
    out = []
    for k in ("desktop", "documenti", "download", "immagini", "musica", "video"):
        p = user_folder(k)
        if p and p.is_dir() and p not in out:
            out.append(p)
    if (HOME / "OneDrive").is_dir():
        out.append(HOME / "OneDrive")
    return out


# ================================ app installate ================================
_apps: tuple[float, list[dict]] = (0.0, [])
_apps_lock = threading.Lock()
APPS_CACHE: Path | None = None   # impostato da aria.py: elenco salvato su disco per un avvio istantaneo


def _scan_apps() -> list[dict]:
    items: list[dict] = []
    if IS_WIN:
        raw = powershell("[Console]::OutputEncoding=[Text.Encoding]::UTF8; "
                         "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress", 120)
        try:
            data = json.loads(raw or "[]")
        except json.JSONDecodeError:
            data = []
        for a in [data] if isinstance(data, dict) else data:
            items.append({"name": str(a.get("Name") or "").strip(), "id": str(a.get("AppID") or "").strip()})
    elif IS_MAC:
        for root in (Path("/Applications"), Path("/System/Applications"), Path("/System/Applications/Utilities"), HOME / "Applications"):
            if root.is_dir():
                for p in root.glob("*.app"):
                    items.append({"name": p.stem, "id": str(p)})
    else:
        roots = [Path("/usr/share/applications"), Path("/usr/local/share/applications"), HOME / ".local/share/applications",
                 Path("/var/lib/flatpak/exports/share/applications"), HOME / ".local/share/flatpak/exports/share/applications",
                 Path("/var/lib/snapd/desktop/applications")]
        for root in roots:
            if not root.is_dir():
                continue
            for f in root.glob("*.desktop"):
                try:
                    txt = f.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    continue
                sec = txt.split("[Desktop Entry]", 1)[-1].split("\n[", 1)[0]
                if re.search(r"^(NoDisplay|Hidden)=true", sec, re.M) or not re.search(r"^Type=Application", sec, re.M):
                    continue
                name = (re.search(r"^Name\[it\]=(.+)$", sec, re.M) or re.search(r"^Name=(.+)$", sec, re.M))
                if name:
                    items.append({"name": name.group(1).strip(), "id": str(f)})
    seen, out = set(), []
    for a in items:
        n = a["name"]
        if not n or not a["id"] or n.lower() in seen or re.search(r"uninstall|disinstalla|readme|leggimi|documentation", n, re.I):
            continue
        seen.add(n.lower())
        out.append(a)
    out.sort(key=lambda a: a["name"].lower())
    return out


def list_apps(force: bool = False) -> list[dict]:
    """Tutte le app installate. La prima volta usa l'elenco salvato su disco, poi lo aggiorna in background."""
    global _apps
    with _apps_lock:
        if not force and _apps[1] and time.time() - _apps[0] < 900:
            return _apps[1]
        if not _apps[1] and APPS_CACHE and APPS_CACHE.exists() and not force:
            try:
                cached = json.loads(APPS_CACHE.read_text(encoding="utf-8"))
                if cached:
                    _apps = (time.time() - 800, cached)   # valido ma da rinfrescare presto
                    threading.Thread(target=list_apps, kwargs={"force": True}, daemon=True).start()
                    return cached
            except (OSError, json.JSONDecodeError):
                pass
    if SIMULATE:
        items = [{"name": n, "id": n} for n in ("Spotify", "Google Chrome", "Microsoft Edge", "Blocco note", "Calcolatrice",
                                                 "Word", "Excel", "Discord", "Steam", "Visual Studio Code", "Telegram")]
    else:
        try:
            items = _scan_apps()
        except Exception as exc:  # noqa: BLE001 — un elenco app mancante non deve bloccare nulla
            log.warning("Elenco app non disponibile: %s", exc)
            items = []
    if items:
        with _apps_lock:
            _apps = (time.time(), items)
        if APPS_CACHE:
            try:
                APPS_CACHE.write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
    return items or _apps[1]


def best_app(query: str) -> dict | None:
    q = norm(query)
    if not q:
        return None
    best, score = None, 0.0
    for app in list_apps():
        n = norm(app["name"])
        if n == q:
            return app
        s = 0.0
        if n.startswith(q):
            s = 0.9
        elif re.search(r"\b" + re.escape(q) + r"\b", n):
            s = 0.8
        elif q in n:
            s = 0.6
        else:
            words = q.split()
            if words and all(w in n for w in words):
                s = 0.55
        if s > score or (s == score and best and len(n) < len(norm(best["name"]))):
            best, score = app, s
    return best if score >= 0.55 else None


# comandi «di sistema» detti a voce, per ogni sistema operativo
SYSTEM_ALIASES = {
    "windows": {"blocco note": "notepad", "notepad": "notepad", "calcolatrice": "calc", "paint": "mspaint",
                "esplora file": "explorer", "esplora risorse": "explorer", "gestione attivita": "taskmgr", "task manager": "taskmgr",
                "prompt dei comandi": "cmd", "terminale": "wt", "impostazioni": "ms-settings:", "pannello di controllo": "control",
                "fotocamera": "microsoft.windows.camera:", "store": "ms-windows-store:", "wifi": "ms-settings:network-wifi",
                "bluetooth": "ms-settings:bluetooth", "audio": "ms-settings:sound", "schermo": "ms-settings:display"},
    "mac": {"blocco note": "TextEdit", "note": "Notes", "calcolatrice": "Calculator", "terminale": "Terminal",
            "impostazioni": "System Settings", "monitoraggio attivita": "Activity Monitor", "gestione attivita": "Activity Monitor",
            "finder": "Finder", "esplora file": "Finder", "fotocamera": "Photo Booth", "posta": "Mail", "calendario": "Calendar",
            "musica": "Music", "foto": "Photos", "messaggi": "Messages"},
    "linux": {"blocco note": "gedit", "calcolatrice": "gnome-calculator", "terminale": "x-terminal-emulator",
              "impostazioni": "gnome-control-center", "esplora file": "nautilus", "file": "nautilus",
              "gestione attivita": "gnome-system-monitor", "monitor di sistema": "gnome-system-monitor"},
}
APP_ALIASES = {"chrome": "Google Chrome", "edge": "Microsoft Edge", "vscode": "Visual Studio Code", "vs code": "Visual Studio Code",
               "word": "Word", "excel": "Excel", "powerpoint": "PowerPoint"}


def open_path(target: str) -> bool:
    """Apre file, cartelle e indirizzi con il programma predefinito del sistema."""
    log.info("APRO %s", target)
    if SIMULATE:
        return True
    if IS_WIN:
        try:
            os.startfile(target)  # noqa: S606 — file, cartelle, http:, ms-settings: …
            return True
        except OSError as exc:
            log.warning("Apertura non riuscita: %s", exc)
            return False
    return spawn(["open", target] if IS_MAC else ["xdg-open", target])


def launch_app(app: dict) -> bool:
    log.info("AVVIO %s", app.get("name"))
    if SIMULATE:
        return True
    if IS_WIN:
        return spawn(["explorer.exe", "shell:AppsFolder\\" + app["id"]])
    if IS_MAC:
        return spawn(["open", app["id"]])
    desk = Path(app["id"])
    if has("gtk-launch"):
        return spawn(["gtk-launch", desk.stem])
    if has("gio"):
        return spawn(["gio", "launch", str(desk)])
    m = re.search(r"^Exec=(.+)$", desk.read_text(encoding="utf-8", errors="replace"), re.M)
    if m:
        return spawn([x for x in re.sub(r"%[a-zA-Z]", "", m.group(1)).split() if x])
    return False


def launch_alias(cmd: str) -> bool:
    log.info("AVVIO %s", cmd)
    if SIMULATE:
        return True
    if IS_WIN:
        if ":" in cmd:
            return open_path(cmd)
        return spawn(["cmd", "/c", "start", "", cmd])
    if IS_MAC:
        return spawn(["open", "-a", cmd])
    return spawn([cmd]) if has(cmd) else False


def system_alias(name: str) -> str | None:
    return SYSTEM_ALIASES[SYSTEM].get(norm(name))


# ================================ chiudere le app ================================
WIN_PROCESS = {"chrome": "chrome", "google chrome": "chrome", "spotify": "Spotify", "discord": "Discord", "blocco note": "notepad",
               "notepad": "notepad", "word": "WINWORD", "excel": "EXCEL", "powerpoint": "POWERPNT", "steam": "steam",
               "telegram": "Telegram", "whatsapp": "WhatsApp", "teams": "ms-teams", "calcolatrice": "CalculatorApp", "vlc": "vlc",
               "firefox": "firefox", "paint": "mspaint", "vscode": "Code", "vs code": "Code", "brave": "brave", "opera": "opera"}
PROTECTED = {"explorer", "finder", "dock", "systemuiserver", "loginwindow", "gnome-shell", "plasmashell", "kwin", "xorg"}


def close_app(name: str, own_title: str = "A.R.I.A") -> dict:
    n = norm(name)
    if not n:
        return {"ok": False, "say": "Quale app devo chiudere?"}
    if n in ("esplora file", "finder", "explorer") or n in PROTECTED:
        return {"ok": False, "say": "Quella la lascio aperta: serve al sistema."}
    log.info("CHIUDO %s", name)
    if SIMULATE:
        return {"ok": True, "say": f"Chiudo {name}."}
    if IS_WIN:
        safe = re.sub(r"[^\w .-]", "", name).strip().replace("'", "")
        if n in ("edge", "microsoft edge"):   # A.R.I.A. gira anche in Edge: chiudo solo le altre finestre
            out = powershell("$p = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and "
                             f"$_.MainWindowTitle -notlike '*{own_title}*' }}; foreach ($x in $p) {{ [void]$x.CloseMainWindow() }}; "
                             "($p | Measure-Object).Count", 12).strip()
            ok = out.isdigit() and int(out) > 0
        else:
            exe = WIN_PROCESS.get(n) or re.sub(r"[^A-Za-z0-9_.-]", "", name.strip().split()[0])
            r = run(["taskkill", "/IM", exe + ".exe", "/T"], 10) if exe else None
            ok = bool(r and r.returncode == 0)
            if not ok and len(safe) >= 2:
                out = powershell(
                    f"$n='{safe}'; $p = Get-Process | Where-Object {{ $_.MainWindowHandle -ne 0 -and "
                    "$_.ProcessName -notmatch '^(explorer|pythonw?|msedge)$' -and "
                    "($_.MainWindowTitle -like \"*$n*\" -or $_.ProcessName -like \"*$($n -replace ' ','')*\") }; "
                    "foreach ($x in $p) { [void]$x.CloseMainWindow() }; ($p | Measure-Object).Count", 12).strip()
                ok = out.isdigit() and int(out) > 0
    elif IS_MAC:
        app = best_app(name)
        target = app["name"] if app else name.strip()
        osascript(f'tell application "{target.replace(chr(34), "")}" to quit', 8)
        ok = True
    else:
        key = re.sub(r"[^\w.-]", "", name.strip().split()[0].lower())
        r = run(["pkill", "-TERM", "-i", "-f", key], 5) if key and len(key) >= 3 else None
        ok = bool(r and r.returncode == 0)
    return {"ok": ok, "say": f"Chiudo {name}." if ok else f"Non vedo {name} aperto."}


# ================================ tasti multimediali, volume ================================
if IS_WIN:
    user32 = ctypes.windll.user32
    try:
        user32.SetProcessDPIAware()
    except Exception:  # noqa: BLE001
        pass
VK = {"playpause": 0xB3, "next": 0xB0, "prev": 0xB1, "volup": 0xAF, "voldown": 0xAE, "mute": 0xAD}


def _mac_player() -> str:
    running = osascript('tell application "System Events" to get name of every process whose background only is false')
    return "Spotify" if "Spotify" in running else "Music"


def media(cmd: str) -> None:
    if SIMULATE or cmd not in VK:
        return
    if IS_WIN:
        user32.keybd_event(VK[cmd], 0, 0, 0)
        user32.keybd_event(VK[cmd], 0, 2, 0)
    elif IS_MAC:
        if cmd in ("volup", "voldown"):
            osascript(f"set volume output volume ((output volume of (get volume settings)) {'+' if cmd == 'volup' else '-'} 4)")
        elif cmd == "mute":
            osascript("set volume output muted (not (output muted of (get volume settings)))")
        else:
            verb = {"playpause": "playpause", "next": "next track", "prev": "previous track"}[cmd]
            osascript(f'tell application "{_mac_player()}" to {verb}')
    else:
        if cmd in ("volup", "voldown", "mute"):
            if has("pactl"):
                arg = {"volup": ["set-sink-volume", "@DEFAULT_SINK@", "+4%"], "voldown": ["set-sink-volume", "@DEFAULT_SINK@", "-4%"],
                       "mute": ["set-sink-mute", "@DEFAULT_SINK@", "toggle"]}[cmd]
                run(["pactl"] + arg, 3)
            elif has("amixer"):
                run(["amixer", "-q", "set", "Master", {"volup": "4%+", "voldown": "4%-", "mute": "toggle"}[cmd]], 3)
        elif has("playerctl"):
            run(["playerctl", {"playpause": "play-pause", "next": "next", "prev": "previous"}[cmd]], 3)


def set_volume(pct: int) -> None:
    pct = max(0, min(100, int(pct)))
    if SIMULATE:
        return
    if IS_WIN:
        for _ in range(50):
            media("voldown")
        for _ in range(round(pct / 2)):
            media("volup")
    elif IS_MAC:
        osascript(f"set volume output volume {pct}")
    elif has("pactl"):
        run(["pactl", "set-sink-volume", "@DEFAULT_SINK@", f"{pct}%"], 3)
    elif has("amixer"):
        run(["amixer", "-q", "set", "Master", f"{pct}%"], 3)


def show_desktop() -> None:
    if SIMULATE:
        return
    if IS_WIN:
        for vk in (0x5B, 0x44):
            user32.keybd_event(vk, 0, 0, 0)
        for vk in (0x44, 0x5B):
            user32.keybd_event(vk, 0, 2, 0)
    elif IS_MAC:
        osascript('tell application "System Events" to key code 103')   # F11 = mostra scrivania
    elif has("wmctrl"):
        run(["wmctrl", "-k", "on"], 3)


# ================================ mouse (modalità mouse dell'holodesk) ================================
_MOUSE_WIN = {"down": 0x0002, "up": 0x0004, "rdown": 0x0008, "rup": 0x0010, "wheel": 0x0800}
_cg = None


def _mac_cg():
    global _cg
    if _cg is None:
        _cg = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
        _cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
        _cg.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, _CGPoint, ctypes.c_uint32]
        _cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
        _cg.CFRelease.argtypes = [ctypes.c_void_p]
        _cg.CGMainDisplayID.restype = ctypes.c_uint32
        _cg.CGDisplayPixelsWide.argtypes = _cg.CGDisplayPixelsHigh.argtypes = [ctypes.c_uint32]
        _cg.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p
        _cg.CGEventCreateScrollWheelEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int32]
    return _cg


class _CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


_mouse_pos = [0.5, 0.5]
_mouse_down = [False]


def mouse(action: str, x: float | None = None, y: float | None = None, dy: int = 0) -> None:
    if SIMULATE:
        return
    if x is not None and y is not None:
        _mouse_pos[0], _mouse_pos[1] = max(0.0, min(1.0, x)), max(0.0, min(1.0, y))
    if IS_WIN:
        if x is not None and y is not None:
            w, h = user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
            user32.SetCursorPos(int(_mouse_pos[0] * (w - 1)), int(_mouse_pos[1] * (h - 1)))
        if action == "click":
            user32.mouse_event(_MOUSE_WIN["down"], 0, 0, 0, 0)
            user32.mouse_event(_MOUSE_WIN["up"], 0, 0, 0, 0)
        elif action == "rclick":
            user32.mouse_event(_MOUSE_WIN["rdown"], 0, 0, 0, 0)
            user32.mouse_event(_MOUSE_WIN["rup"], 0, 0, 0, 0)
        elif action in ("down", "up"):
            user32.mouse_event(_MOUSE_WIN[action], 0, 0, 0, 0)
        elif action == "scroll":
            user32.mouse_event(_MOUSE_WIN["wheel"], 0, 0, ctypes.c_uint32(int(dy) & 0xFFFFFFFF).value, 0)
    elif IS_MAC:
        try:
            cg = _mac_cg()
            disp = cg.CGMainDisplayID()
            pt = _CGPoint(_mouse_pos[0] * (cg.CGDisplayPixelsWide(disp) - 1), _mouse_pos[1] * (cg.CGDisplayPixelsHigh(disp) - 1))

            def post(kind: int, button: int = 0) -> None:
                ev = cg.CGEventCreateMouseEvent(None, kind, pt, button)
                cg.CGEventPost(0, ev)
                cg.CFRelease(ev)
            # 1 down, 2 up, 3 rdown, 4 rup, 5 moved, 6 dragged
            if action in ("move", "down", "up", "click", "rclick") and x is not None:
                post(6 if _mouse_down[0] else 5)
            if action in ("down", "click"):
                post(1)
                _mouse_down[0] = True
            if action in ("up", "click"):
                post(2)
                _mouse_down[0] = False
            if action == "rclick":
                post(3, 1)
                post(4, 1)
            if action == "scroll":
                ev = cg.CGEventCreateScrollWheelEvent(None, 0, 1, int(dy / 40))
                cg.CGEventPost(0, ev)
                cg.CFRelease(ev)
        except OSError as exc:
            log.warning("Mouse non disponibile su questo Mac: %s", exc)
    elif has("xdotool"):
        w, h = screen_size()
        if x is not None and y is not None:
            run(["xdotool", "mousemove", str(int(_mouse_pos[0] * (w - 1))), str(int(_mouse_pos[1] * (h - 1)))], 2)
        act = {"click": ["click", "1"], "rclick": ["click", "3"], "down": ["mousedown", "1"], "up": ["mouseup", "1"],
               "scroll": ["click", "4" if dy > 0 else "5"]}.get(action)
        if act:
            run(["xdotool"] + act, 2)


_size: tuple[int, int] | None = None


def screen_size() -> tuple[int, int]:
    global _size
    if _size:
        return _size
    _size = (1920, 1080)
    if IS_LINUX and has("xdotool"):
        r = run(["xdotool", "getdisplaygeometry"], 2)
        if r and r.stdout:
            a = r.stdout.decode().split()
            if len(a) == 2:
                _size = (int(a[0]), int(a[1]))
    return _size


def mouse_supported() -> bool:
    return IS_WIN or IS_MAC or (IS_LINUX and has("xdotool"))


# ================================ statistiche di sistema ================================
class _MEM(ctypes.Structure):
    _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong), ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong), ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong), ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]


_cpu_prev: tuple[int, int] | None = None


def _cpu_linux() -> int | None:
    global _cpu_prev
    try:
        f = [int(x) for x in Path("/proc/stat").read_text().split("\n", 1)[0].split()[1:]]
    except (OSError, ValueError):
        return None
    idle, total = f[3] + (f[4] if len(f) > 4 else 0), sum(f)
    out = None
    if _cpu_prev:
        dt, di = total - _cpu_prev[0], idle - _cpu_prev[1]
        out = round(max(0, min(100, (dt - di) * 100 / dt))) if dt > 0 else 0
    _cpu_prev = (total, idle)
    return out


def _mac_stats() -> tuple[int | None, int | None]:
    cpu = ram = None
    r = run(["ps", "-A", "-o", "%cpu="], 4)
    if r:
        try:
            cpu = round(min(100, sum(float(x) for x in r.stdout.decode().split()) / (os.cpu_count() or 1)))
        except ValueError:
            pass
    vm, mem = run(["vm_stat"], 3), run(["sysctl", "-n", "hw.memsize"], 3)
    if vm and mem:
        try:
            page = int(re.search(r"page size of (\d+)", vm.stdout.decode()).group(1))
            pages = {k.strip(): int(v.strip().rstrip(".")) for k, v in
                     (line.split(":", 1) for line in vm.stdout.decode().splitlines()[1:] if ":" in line)}
            used = (pages.get("Pages active", 0) + pages.get("Pages wired down", 0) + pages.get("Pages occupied by compressor", 0)) * page
            ram = round(used * 100 / int(mem.stdout.decode().strip()))
        except (AttributeError, ValueError):
            pass
    return cpu, ram


def system_stats() -> dict:
    global _cpu_prev
    out = {"cpu": None, "ram": None, "disk": None}
    try:
        total, _used, free = shutil.disk_usage(str(HOME.anchor or "/"))
        out["disk"] = round((1 - free / total) * 100)
    except OSError:
        pass
    if IS_WIN:
        m = _MEM()
        m.dwLength = ctypes.sizeof(_MEM)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)):
            out["ram"] = int(m.dwMemoryLoad)
        idle, kern, usr = ctypes.c_ulonglong(), ctypes.c_ulonglong(), ctypes.c_ulonglong()
        if ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kern), ctypes.byref(usr)):
            busy_total = (kern.value + usr.value, idle.value)
            if _cpu_prev:
                dt, di = busy_total[0] - _cpu_prev[0], busy_total[1] - _cpu_prev[1]
                out["cpu"] = round(max(0, min(100, (dt - di) * 100 / dt))) if dt > 0 else 0
            _cpu_prev = busy_total
    elif IS_MAC:
        out["cpu"], out["ram"] = _mac_stats()
    else:
        out["cpu"] = _cpu_linux()
        try:
            mem = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines() if ":" in line)
            t, a = int(mem["MemTotal"].split()[0]), int(mem["MemAvailable"].split()[0])
            out["ram"] = round((1 - a / t) * 100)
        except (OSError, KeyError, ValueError):
            pass
    return out


class _POWER(ctypes.Structure):
    _fields_ = [("ACLineStatus", ctypes.c_ubyte), ("BatteryFlag", ctypes.c_ubyte), ("BatteryLifePercent", ctypes.c_ubyte),
                ("SystemStatusFlag", ctypes.c_ubyte), ("BatteryLifeTime", ctypes.c_ulong), ("BatteryFullLifeTime", ctypes.c_ulong)]


def battery() -> dict | None:
    if IS_WIN:
        p = _POWER()
        if not ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(p)) or p.BatteryFlag == 128 or p.BatteryLifePercent > 100:
            return None
        return {"pct": int(p.BatteryLifePercent), "plugged": p.ACLineStatus == 1}
    if IS_MAC:
        r = run(["pmset", "-g", "batt"], 3)
        m = re.search(r"(\d+)%;\s*(\w+)", r.stdout.decode()) if r else None
        if not m:
            return None
        return {"pct": int(m.group(1)), "plugged": "AC Power" in r.stdout.decode() or m.group(2) in ("charged", "charging")}
    for b in sorted(Path("/sys/class/power_supply").glob("BAT*")):
        try:
            return {"pct": int((b / "capacity").read_text().strip()),
                    "plugged": (b / "status").read_text().strip() in ("Charging", "Full", "Not charging")}
        except (OSError, ValueError):
            continue
    return None


def hung_windows() -> list[tuple[int, str]]:
    """Finestre che il sistema considera «non rispondono» (solo Windows)."""
    if not IS_WIN:
        return []
    from ctypes import wintypes
    u = ctypes.windll.user32
    u.IsHungAppWindow.argtypes = [wintypes.HWND]
    u.IsWindowVisible.argtypes = [wintypes.HWND]
    u.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    out: list[tuple[int, str]] = []
    proc_t = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def cb(hwnd, _):
        if u.IsWindowVisible(hwnd) and u.IsHungAppWindow(hwnd):
            n = u.GetWindowTextLengthW(hwnd)
            if n:
                buf = ctypes.create_unicode_buffer(n + 1)
                u.GetWindowTextW(hwnd, buf, n + 1)
                pid = wintypes.DWORD()
                u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if "A.R.I.A" not in buf.value:
                    out.append((int(pid.value), buf.value[:60]))
        return True

    u.EnumWindows(proc_t(cb), 0)
    return out


def kill_pid(pid: int) -> None:
    if SIMULATE or pid <= 4 or pid == os.getpid():
        return
    if IS_WIN:
        run(["taskkill", "/PID", str(int(pid)), "/F", "/T"], 10)
    else:
        try:
            os.kill(int(pid), 15)
        except OSError:
            pass


# ================================ schermata, blocco, energia ================================
def screenshot() -> str | None:
    folder = (user_folder("immagini") or HOME) / "A.R.I.A"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / time.strftime("schermata-%Y%m%d-%H%M%S.png")
    if SIMULATE:
        return str(path)
    if IS_WIN:
        powershell("Add-Type -AssemblyName System.Windows.Forms,System.Drawing; "
                   "$b=[System.Windows.Forms.SystemInformation]::VirtualScreen; "
                   "$i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($i); "
                   "$g.CopyFromScreen($b.Left,$b.Top,0,0,$i.Size); $i.Save('%s'); $g.Dispose(); $i.Dispose()" % str(path).replace("'", "''"), 20)
    elif IS_MAC:
        run(["screencapture", "-x", str(path)], 15)
    else:
        for cmd in (["gnome-screenshot", "-f", str(path)], ["spectacle", "-b", "-n", "-o", str(path)], ["grim", str(path)],
                    ["scrot", str(path)], ["import", "-window", "root", str(path)]):
            if has(cmd[0]):
                run(cmd, 15)
                if path.exists():
                    break
    return str(path) if path.exists() else None


def set_brightness(pct: int) -> bool:
    pct = max(0, min(100, int(pct)))
    if SIMULATE:
        return True
    if IS_WIN:
        out = powershell("try { (Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods -ErrorAction Stop)"
                         ".WmiSetBrightness(1,%d); 'ok' } catch { 'no' }" % pct, 12)
        return "ok" in out
    if IS_LINUX and has("brightnessctl"):
        r = run(["brightnessctl", "set", f"{pct}%"], 4)
        return bool(r and r.returncode == 0)
    return False


_power_timer: threading.Timer | None = None


def power(action: str) -> None:
    """lock, sleep, shutdown, restart (tra 60 s, annullabile), abort."""
    global _power_timer
    log.info("ENERGIA %s", action)
    if SIMULATE:
        return
    if action == "abort":
        if _power_timer:
            _power_timer.cancel()
            _power_timer = None
        if IS_WIN:
            run(["shutdown", "/a"], 5)
        return
    if action == "lock":
        if IS_WIN:
            user32.LockWorkStation()
        elif IS_MAC:
            run(["pmset", "displaysleepnow"], 5)
        else:
            run(["loginctl", "lock-session"], 5) or run(["xdg-screensaver", "lock"], 5)
        return
    if action == "sleep":
        if IS_WIN:
            spawn(["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"])
        elif IS_MAC:
            run(["pmset", "sleepnow"], 5)
        else:
            run(["systemctl", "suspend"], 5)
        return
    if IS_WIN:
        spawn(["shutdown", "/s" if action == "shutdown" else "/r", "/t", "60", "/c", "Richiesto ad A.R.I.A."])
        return

    def go() -> None:
        if IS_MAC:
            osascript(f'tell application "System Events" to {"shut down" if action == "shutdown" else "restart"}')
        else:
            run(["systemctl", "poweroff" if action == "shutdown" else "reboot"], 10)
    _power_timer = threading.Timer(60, go)
    _power_timer.daemon = True
    _power_timer.start()


# ================================ browser in modalità app ================================
def find_browser() -> list[str] | None:
    """Edge o Chrome (o Chromium, Brave): servono per il riconoscimento vocale e la modalità app a tutto schermo."""
    if IS_WIN:
        cands = [r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe", r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe",
                 r"%ProgramFiles%\Google\Chrome\Application\chrome.exe", r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
                 r"%LocalAppData%\Google\Chrome\Application\chrome.exe"]
        for p in cands:
            exe = os.path.expandvars(p)
            if os.path.isfile(exe):
                return [exe]
        return None
    if IS_MAC:
        for app in ("Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"):
            for root in (Path("/Applications"), HOME / "Applications"):
                exe = root / f"{app}.app" / "Contents" / "MacOS" / app
                if exe.is_file():
                    return [str(exe)]
        return None
    for name in ("google-chrome", "google-chrome-stable", "microsoft-edge", "microsoft-edge-stable", "brave-browser",
                 "chromium", "chromium-browser"):
        exe = shutil.which(name)
        if exe:
            return [exe]
    return None


BROWSER_FLAGS = ["--no-first-run", "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required",
                 "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows",
                 "--disable-renderer-backgrounding", "--disable-features=Translate,msEdgeTranslate"]


def open_app_window(url: str, profile: Path, fullscreen: bool = True, extra: list[str] | None = None) -> subprocess.Popen | None:
    exe = find_browser()
    if not exe:
        import webbrowser
        webbrowser.open(url)
        return None
    args = exe + [f"--app={url}", f"--user-data-dir={profile}"] + BROWSER_FLAGS + (extra or [])
    if fullscreen:
        args.append("--start-fullscreen")
    try:
        return subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW,
                                start_new_session=not IS_WIN)
    except OSError as exc:
        log.warning("Browser non avviato: %s", exc)
        import webbrowser
        webbrowser.open(url)
        return None


# ================================ più monitor (Windows) ================================
def win_monitors() -> list[dict]:
    """Monitor in pixel fisici, il principale per primo (chiamare nel thread con DPI per-monitor)."""
    from ctypes import wintypes
    u = ctypes.windll.user32

    class MONITORINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD)]

    u.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.c_void_p]
    out: list[dict] = []
    proc_t = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM)

    def cb(hmon, _hdc, _rc, _data):
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        if u.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            r = mi.rcMonitor
            out.append({"left": r.left, "top": r.top, "right": r.right, "bottom": r.bottom, "primary": bool(mi.dwFlags & 1)})
        return True

    u.EnumDisplayMonitors(None, None, proc_t(cb), 0)
    out.sort(key=lambda m: (not m["primary"], m["left"], m["top"]))
    return out


def win_find_window(title_part: str = "", pid: int = 0) -> int:
    from ctypes import wintypes
    u = ctypes.windll.user32
    u.IsWindowVisible.argtypes = [wintypes.HWND]
    u.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    u.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    found: list[int] = []
    proc_t = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def cb(hwnd, _data):
        if not u.IsWindowVisible(hwnd):
            return True
        cls = ctypes.create_unicode_buffer(64)
        u.GetClassNameW(hwnd, cls, 64)
        if not cls.value.startswith("Chrome_WidgetWin"):
            return True
        n = u.GetWindowTextLengthW(hwnd)
        title = ""
        if n:
            buf = ctypes.create_unicode_buffer(n + 1)
            u.GetWindowTextW(hwnd, buf, n + 1)
            title = buf.value
        if pid:
            p = wintypes.DWORD()
            u.GetWindowThreadProcessId(hwnd, ctypes.byref(p))
            if p.value == pid and n:
                found.append(hwnd)
                return False
        elif title_part and title_part in title:
            found.append(hwnd)
            return False
        return True

    u.EnumWindows(proc_t(cb), 0)
    return found[0] if found else 0


def win_cover_monitor(hwnd: int, mon: dict) -> None:
    """Toglie bordi e barra del titolo e stende la finestra su tutto il monitor."""
    u = ctypes.windll.user32
    get_long = getattr(u, "GetWindowLongPtrW", u.GetWindowLongW)
    set_long = getattr(u, "SetWindowLongPtrW", u.SetWindowLongW)
    get_long.restype = ctypes.c_ssize_t
    set_long.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_ssize_t]
    style = get_long(ctypes.c_void_p(hwnd), -16)
    set_long(ctypes.c_void_p(hwnd), -16, style & ~(0x00C00000 | 0x00040000))
    u.ShowWindow(ctypes.c_void_p(hwnd), 1)
    u.SetWindowPos(ctypes.c_void_p(hwnd), None, mon["left"], mon["top"], mon["right"] - mon["left"], mon["bottom"] - mon["top"], 0x0020 | 0x0040)


def win_kill_profile(profile: Path) -> None:
    """Chiude eventuali finestre rimaste aperte da un avvio precedente con lo stesso profilo del browser."""
    needle = str(profile).replace("'", "''")
    powershell("Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' or Name='chrome.exe'\" | "
               f"Where-Object {{ $_.CommandLine -like '*{needle}*' }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force "
               "-ErrorAction SilentlyContinue }", 20)


SCREEN_PROCS: list[subprocess.Popen] = []


def open_other_monitors(url: str, base: Path) -> None:
    """Su ogni monitor secondario: una finestra «specchio» con un profilo del browser tutto suo, poi stesa senza bordi."""
    if not IS_WIN:
        return
    try:
        try:
            ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
        except (AttributeError, OSError):
            pass
        mons = win_monitors()
        log.info("Monitor trovati: %s", ", ".join(f"{m['right'] - m['left']}x{m['bottom'] - m['top']}@{m['left']},{m['top']}" for m in mons))
        if len(mons) < 2:
            return
        time.sleep(1.5)
        for n, mon in enumerate(mons[1:], start=2):
            w, h = mon["right"] - mon["left"], mon["bottom"] - mon["top"]
            profile = base / f"browser-profile-monitor{n}"
            win_kill_profile(profile)
            proc = open_app_window(f"{url}?screen={n}", profile, fullscreen=False,
                                   extra=[f"--window-position={mon['left'] + 40},{mon['top'] + 40}",
                                          f"--window-size={max(640, w - 80)},{max(480, h - 80)}"])
            if not proc:
                return
            SCREEN_PROCS.append(proc)
            for i in range(100):  # fino a 25 secondi
                time.sleep(0.25)
                hwnd = win_find_window(pid=proc.pid) or (win_find_window(f"monitor {n}") if i > 8 else 0)
                if hwnd:
                    time.sleep(0.4)
                    win_cover_monitor(hwnd, mon)
                    time.sleep(1.0)
                    win_cover_monitor(hwnd, mon)
                    log.info("Finestra del monitor %d sistemata (%dx%d)", n, w, h)
                    break
            else:
                log.warning("Finestra per il monitor %d non trovata", n)
    except Exception:  # noqa: BLE001 — il secondo schermo non deve mai bloccare A.R.I.A.
        log.exception("Errore nell'apertura sugli altri monitor")


def close_screens() -> None:
    for p in SCREEN_PROCS:
        try:
            p.terminate()
        except OSError:
            pass


# ================================ ricerca file ================================
SKIP_DIRS = {"appdata", "node_modules", ".git", "$recycle.bin", "__pycache__", ".venv", "venv", "library", ".cache"}


def find_files(query: str, limit: int = 20, deadline_s: float = 4.0) -> list[dict]:
    q = norm(query)
    if not q:
        return []
    words, out, t0 = q.split(), [], time.monotonic()
    for root in search_roots():
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [x for x in dirnames if x.lower() not in SKIP_DIRS and not x.startswith(".")]
            for name in filenames + dirnames:
                if all(w in norm(name) for w in words):
                    p = Path(dirpath) / name
                    out.append({"name": name, "path": str(p), "dir": p.is_dir()})
                    if len(out) >= limit:
                        return out
            if time.monotonic() - t0 > deadline_s:
                return out
    return out


def list_dir(path_text: str) -> dict:
    if path_text and not os.path.isabs(path_text):
        p = user_folder(path_text) or HOME / path_text
    else:
        p = Path(path_text) if path_text else HOME
    p = p.resolve()
    if not (p == HOME or HOME in p.parents) or not p.is_dir():
        raise PermissionError("Cartella non disponibile.")
    entries = []
    try:
        for e in os.scandir(p):
            if e.name.startswith(".") or e.name.lower() in ("desktop.ini", "thumbs.db") or e.name.lower() in SKIP_DIRS:
                continue
            try:
                st = e.stat()
                entries.append({"name": e.name, "path": e.path, "dir": e.is_dir(), "size": st.st_size, "mtime": st.st_mtime})
            except OSError:
                continue
    except OSError as exc:
        raise PermissionError(str(exc)) from None
    entries.sort(key=lambda x: (not x["dir"], -x["mtime"]))
    return {"path": str(p), "name": p.name or str(p), "parent": str(p.parent) if p != HOME else "", "items": entries[:300]}


def web_search_url(q: str) -> str:
    return "https://www.google.com/search?q=" + urllib.parse.quote(q)
