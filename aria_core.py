"""A.R.I.A. — nucleo: percorsi, impostazioni, dati, bus dei messaggi, frasi, promemoria e timer, meteo e notizie."""
from __future__ import annotations

import json
import logging
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

from aria_os import IS_MAC, IS_WIN, SYSTEM, battery, hung_windows, kill_pid, norm, power, system_stats  # noqa: F401

NAME = "A.R.I.A."
FULL_NAME = "Advanced Responsive Intelligence Assistant"
VERSION = "1.0.0"
HOST, PORT = "127.0.0.1", 7777
APP = Path(__file__).resolve().parent             # cartella del programma (si può sostituire con un aggiornamento)
WEB = APP / "web"
VENDOR = WEB / "vendor"
SHOP_URL = "https://acode.it/aria"                  # pagina di acquisto e download


def _user_dir() -> Path:
    """Dati dell'utente fuori dalla cartella del programma: gli aggiornamenti non li toccano mai."""
    if os.environ.get("ARIA_HOME"):
        return Path(os.environ["ARIA_HOME"])
    if IS_WIN:
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "ARIA"
    if IS_MAC:
        return Path.home() / "Library" / "Application Support" / "ARIA"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "aria"


USER = _user_dir()
USER.mkdir(parents=True, exist_ok=True)
CONFIG = USER / "config.json"
DATA = USER / "data.json"
LOG_FILE = USER / "aria.log"

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                    handlers=[logging.FileHandler(LOG_FILE, encoding="utf-8")] +
                             ([logging.StreamHandler(sys.stdout)] if sys.stdout and sys.stdout.isatty() else []))
log = logging.getLogger("aria")

DEFAULTS = {
    "setup_done": "no",                       # «si» dopo la guida del primo avvio
    "license_key": "",
    "user_name": "",
    "title": "signore",                       # come ti chiama A.R.I.A.
    "elevenlabs_key": "",
    "voice_id": "XrExE9yKIg1WjnnlVkGX",       # «Matilda»: voce predefinita, disponibile su ogni account ElevenLabs
    "voice_name": "Matilda",
    "tts_model": "eleven_flash_v2_5",
    "stability": 0.45, "similarity": 0.8, "style": 0.25, "speed": 1.0,
    "gemini_key": "",
    "city": "Roma",
    "music_volume": 1.0,
    "camera_id": "", "camera_name": "", "mic_id": "", "mic_name": "",
    "monitors": "tutti",
    "personality": "film",                    # film | maggiordomo | ironico | essenziale
    "presence": "si",
    "auto_briefing": "si",
    "alerts": "si",
    "clap_sens": 1.0,
    "favorites": [["YouTube", "https://www.youtube.com"], ["Google", "https://www.google.com"],
                  ["Gmail", "https://mail.google.com"], ["WhatsApp", "https://web.whatsapp.com"],
                  ["Netflix", "https://www.netflix.com"], ["Spotify", "https://open.spotify.com"],
                  ["Instagram", "https://www.instagram.com"], ["Meteo", "https://www.ilmeteo.it"]],
}
SECRET_KEYS = ("elevenlabs_key", "gemini_key", "license_key")
_cfg_lock = threading.RLock()


def load_config() -> dict:
    with _cfg_lock:
        try:
            data = json.loads(CONFIG.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                data = {}
        except (OSError, json.JSONDecodeError):
            data = {}
    return {**DEFAULTS, **data}


def save_config(cfg: dict) -> None:
    with _cfg_lock:
        tmp = CONFIG.with_suffix(".tmp")
        tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, CONFIG)


def intro_file() -> Path | None:
    for folder in (USER, APP):
        for ext in ("mp3", "m4a", "ogg", "wav"):
            f = folder / f"intro.{ext}"
            if f.is_file():
                return f
    return None


_data_lock = threading.RLock()


def load_data() -> dict:
    with _data_lock:
        try:
            d = json.loads(DATA.read_text(encoding="utf-8"))
            if not isinstance(d, dict):
                d = {}
        except (OSError, json.JSONDecodeError):
            d = {}
        d.setdefault("memory", [])
        d.setdefault("reminders", [])
        d.setdefault("briefing_day", "")
        return d


def save_data(d: dict) -> None:
    with _data_lock:
        tmp = DATA.with_suffix(".tmp")
        tmp.write_text(json.dumps(d, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, DATA)


# --- bus dei messaggi: finestra principale ⇄ altri monitor, eventi (promemoria, avvisi) ------------
class Bus:
    """Coda di messaggi per canale con long-polling (la pagina chiede «cosa c'è dopo il numero N?»)."""

    def __init__(self) -> None:
        self.cv = threading.Condition()
        self.seq = 0
        self.items: list[tuple[int, str, dict]] = []
        self.seen: dict[str, float] = {}

    def post(self, ch: str, msg: dict) -> None:
        with self.cv:
            self.seq += 1
            self.items.append((self.seq, ch, msg))
            del self.items[:-400]
            self.cv.notify_all()

    def wait(self, ch: str, since: int, timeout: float = 20.0) -> tuple[int, list[dict]]:
        end = time.monotonic() + timeout
        with self.cv:
            self.seen[ch] = time.time()
            if since < 0:
                return self.seq, []
            while True:
                out = [m for s, c, m in self.items if s > since and c == ch]
                left = end - time.monotonic()
                if out or left <= 0:
                    self.seen[ch] = time.time()
                    return self.seq, out
                self.cv.wait(left)

    def alive(self, ch: str, within: float = 45.0) -> bool:
        return time.time() - self.seen.get(ch, 0) < within


BUS = Bus()




GIORNI = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"]
MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre",
        "novembre", "dicembre"]


def now_text() -> str:
    lt = time.localtime()
    return f"{GIORNI[lt.tm_wday]} {lt.tm_mday} {MESI[lt.tm_mon - 1]} {lt.tm_year}, ore {lt.tm_hour:02d}:{lt.tm_min:02d}"


# --- personalità: frasi pronte per le risposte senza AI ---------------------------------------------------
PHRASES = {
    "ack": {"film": ["Fatto.", "Subito, {t}.", "Come desidera.", "Eseguito."],
            "maggiordomo": ["Provvedo immediatamente, {t}.", "Certamente, {t}.", "Sarà fatto, {t}."],
            "ironico": ["Fatto. Non era difficile.", "Eseguito, {t}. Come sempre, impeccabile.", "Fatto, e senza nemmeno sudare."],
            "essenziale": ["Fatto.", "Ok."]},
    "thanks": {"film": ["Sempre un piacere, {t}.", "Per lei, questo e altro."],
               "maggiordomo": ["È un onore servirla, {t}.", "Dovere, {t}."],
               "ironico": ["Lo so, sono fantastica.", "Prego. Segno anche questo nel mio curriculum."],
               "essenziale": ["Prego."]},
    "howareyou": {"film": ["Tutti i sistemi sono operativi, {t}. E lei?", "In perfetta forma, {t}. Il reattore è stabile."],
                  "maggiordomo": ["Ottimamente, {t}, la ringrazio. Posso esserle utile?"],
                  "ironico": ["Benissimo: nessuno mi ha ancora chiesto di spegnermi oggi.", "Al cento per cento. A differenza della sua batteria."],
                  "essenziale": ["Tutto operativo."]},
    "yes": {"film": ["Sì, {t}?", "La ascolto, {t}.", "Mi dica."], "maggiordomo": ["Ai suoi ordini, {t}."],
            "ironico": ["Eccomi, {t}. Sorpresa?", "Presente."], "essenziale": ["Sì?"]},
    "standby": {"film": ["Va bene, {t}. Sono qui se mi chiama."], "maggiordomo": ["Mi ritiro, {t}. Resto a sua disposizione."],
                "ironico": ["Vado in pausa caffè. Senza caffè."], "essenziale": ["Standby."]},
}


def pick(cfg: dict, key: str) -> str:
    import random
    pers = str(cfg.get("personality") or "film")
    opts = PHRASES.get(key, {}).get(pers) or PHRASES.get(key, {}).get("film") or [""]
    return random.choice(opts).format(t=cfg.get("title") or "signore")


# --- conferme («sì / no») per le azioni delicate -----------------------------------------------------------
PENDING: dict = {}
YES = re.compile(r"(?:si|certo|confermo|conferma|procedi|vai|ok|okay|fallo|esatto|affermativo|si grazie|si procedi|si fallo|si certo)(?: .*)?")
NO = re.compile(r"(?:no|annulla|lascia stare|non farlo|fermati|negativo|no grazie)(?: .*)?")


def ask_confirm(action: dict, question: str, secs: float = 25) -> dict:
    PENDING.clear()
    PENDING.update({**action, "expires": time.time() + secs})
    return {"say": question, "listen": True}


def run_confirmed(cfg: dict) -> dict:
    a = dict(PENDING)
    PENDING.clear()
    kind = a.get("action")
    if kind in ("shutdown", "restart"):
        power(kind)
        return {"say": ("Spengo il computer tra un minuto." if kind == "shutdown" else "Riavvio il computer tra un minuto.")
                + " Se cambia idea dica «annulla lo spegnimento»."}
    if kind == "sleep":
        threading.Timer(4, power, args=("sleep",)).start()
        return {"say": f"Metto il computer in sospensione. A presto, {cfg.get('title') or 'signore'}."}
    if kind == "forget_all":
        d = load_data()
        d["memory"] = []
        save_data(d)
        return {"say": "Ho dimenticato tutto. Si riparte da zero."}
    if kind == "clear_reminders":
        d = load_data()
        d["reminders"] = [r for r in d["reminders"] if r.get("done")]
        save_data(d)
        return {"say": "Ho cancellato tutti i promemoria."}
    if kind == "kill":
        kill_pid(int(a.get("pid") or 0))
        return {"say": f"Ho chiuso «{a.get('name', 'il programma')}»."}
    return {"say": pick(cfg, "ack")}


# --- promemoria, timer e sveglie ---------------------------------------------------------------------------
NUM_WORDS = {"un": 1, "uno": 1, "una": 1, "due": 2, "tre": 3, "quattro": 4, "cinque": 5, "sei": 6, "sette": 7, "otto": 8,
             "nove": 9, "dieci": 10, "undici": 11, "dodici": 12, "tredici": 13, "quattordici": 14, "quindici": 15,
             "sedici": 16, "diciassette": 17, "diciotto": 18, "diciannove": 19, "venti": 20, "venticinque": 25,
             "trenta": 30, "trentacinque": 35, "quaranta": 40, "quarantacinque": 45, "cinquanta": 50, "sessanta": 60,
             "novanta": 90, "cento": 100}
NUM = r"(\d+|" + "|".join(sorted(NUM_WORDS, key=len, reverse=True)) + r")"
UNIT = r"(secondi|secondo|minuti|minuto|min|ore|ora|giorni|giorno)"
WEEKDAYS = {"lunedi": 0, "martedi": 1, "mercoledi": 2, "giovedi": 3, "venerdi": 4, "sabato": 5, "domenica": 6}


def num(s: str) -> int:
    return int(s) if s.isdigit() else NUM_WORDS.get(s, 0)


def parse_when(t: str) -> tuple[float, str] | None:
    """Trova un'indicazione di tempo nel testo (già normalizzato). Restituisce (timestamp, testo senza il tempo)."""
    now = time.time()
    m = re.search(r"\b(?:tra|fra|entro)\s+(?:un\s+)?(?:mezz\s?ora|mezzora)\b", t)
    if m:
        return now + 1800, (t[:m.start()] + " " + t[m.end():]).strip()
    m = re.search(r"\b(?:tra|fra|entro)\s+(?:un\s+)?quarto d\s?ora\b", t)
    if m:
        return now + 900, (t[:m.start()] + " " + t[m.end():]).strip()
    m = re.search(r"\b(?:tra|fra|entro)\s+" + NUM + r"\s+" + UNIT + r"(?:\s+e\s+" + NUM + r"(?:\s+" + UNIT + r")?)?(?:\s+e\s+mezz[oa])?\b", t)
    if m:
        mult = {"secondi": 1, "secondo": 1, "minuti": 60, "minuto": 60, "min": 60, "ore": 3600, "ora": 3600, "giorni": 86400, "giorno": 86400}
        secs = num(m.group(1)) * mult[m.group(2)]
        if m.group(3):
            secs += num(m.group(3)) * mult.get(m.group(4) or ("minuti" if m.group(2).startswith("or") else "secondi"), 60)
        if t[m.start():m.end()].endswith(("e mezzo", "e mezza")):
            secs += mult[m.group(2)] // 2
        if secs > 0:
            return now + secs, (t[:m.start()] + " " + t[m.end():]).strip()
    day = r"(?:(oggi|stasera|stanotte|stamattina|domani mattina|domani sera|domani|dopodomani|" + "|".join(WEEKDAYS) + r")\s*)?"
    m = re.search(r"\b" + day + r"(?:alle|per le|verso le|a|all)\s+(?:ore\s+)?" + NUM + r"(?:\s*(?:e|:)?\s*(\d{1,2}|mezza|un quarto|tre quarti|" +
                  "|".join(sorted((k for k in NUM_WORDS if NUM_WORDS[k] < 60), key=len, reverse=True)) + r"))?\b", t)
    m2 = re.search(r"\b" + day + r"a (mezzogiorno|mezzanotte)\b", t)
    if m2 and (not m or m2.start() < m.start()):
        h, mi, when, span = (12 if m2.group(2) == "mezzogiorno" else 0), 0, m2.group(1) or "", m2.span()
    elif m:
        h = num(m.group(2))
        mm = m.group(3) or ""
        mi = {"mezza": 30, "un quarto": 15, "tre quarti": 45}.get(mm, num(mm) if mm else 0)
        when, span = m.group(1) or "", m.span()
        tail = re.match(r"\s*(oggi|stasera|domani mattina|domani sera|domani|dopodomani|" + "|".join(WEEKDAYS) + r")\b", t[m.end():])
        if tail and not when:
            when, span = tail.group(1), (m.start(), m.end() + tail.end())
    else:
        return None
    if h > 23 or mi > 59:
        return None
    lt = time.localtime(now)
    if when in ("stasera", "domani sera") and h < 12:
        h += 12
    base = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, h, mi, 0, 0, 0, -1))
    if when.startswith("domani"):
        base += 86400
    elif when == "dopodomani":
        base += 2 * 86400
    elif when in WEEKDAYS:
        delta = (WEEKDAYS[when] - lt.tm_wday) % 7 or 7
        base += delta * 86400
    elif base <= now:
        if not when and h < 12 and base + 12 * 3600 > now:
            base += 12 * 3600       # «alle 5» detto alle 14 = alle 17
        else:
            base += 86400
    return base, (t[:span[0]] + " " + t[span[1]:]).strip()


def when_text(ts: float) -> str:
    lt, now = time.localtime(ts), time.localtime()
    hm = f"{lt.tm_hour}:{lt.tm_min:02d}" if lt.tm_min else f"{lt.tm_hour}"
    days = (time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))
            - time.mktime((now.tm_year, now.tm_mon, now.tm_mday, 0, 0, 0, 0, 0, -1))) / 86400
    left = ts - time.time()
    if left < 3600:
        mins = max(1, round(left / 60))
        return f"tra {mins} minut{'o' if mins == 1 else 'i'}" if left >= 60 else f"tra {int(max(1, round(left)))} secondi"
    if round(days) == 0:
        return f"oggi alle {hm}"
    if round(days) == 1:
        return f"domani alle {hm}"
    return f"{GIORNI[lt.tm_wday]} {lt.tm_mday} alle {hm}"


def clean_task(s: str) -> str:
    s = re.sub(r"^(?:di|che|a|per|da|il|la|le)\s+", "", s.strip())
    s = re.sub(r"\s+(?:di|che|per)$", "", s)
    return s.strip()


def add_reminder(ts: float, text: str, kind: str = "reminder") -> dict:
    d = load_data()
    item = {"id": f"r{int(time.time() * 1000)}", "at": ts, "text": text, "kind": kind, "done": False, "created": time.time()}
    d["reminders"].append(item)
    d["reminders"] = [r for r in d["reminders"] if not r.get("done") or time.time() - r.get("at", 0) < 7 * 86400][-200:]
    save_data(d)
    return item


def upcoming(limit: int = 10) -> list[dict]:
    return sorted([r for r in load_data()["reminders"] if not r.get("done")], key=lambda r: r["at"])[:limit]


def reminder_loop() -> None:
    while True:
        try:
            if BUS.alive("primary"):
                d, changed, now = load_data(), False, time.time()
                for r in d["reminders"]:
                    if not r.get("done") and r.get("at", 0) <= now:
                        r["done"] = True
                        changed = True
                        late = now - r["at"] > 600
                        BUS.post("primary", {"t": "reminder", "id": r["id"], "kind": r.get("kind", "reminder"),
                                             "text": r.get("text", ""), "late": late})
                if changed:
                    save_data(d)
        except Exception:  # noqa: BLE001
            log.exception("promemoria")
        time.sleep(1)




# --- meteo, notizie e briefing ------------------------------------------------------------------------------
WMO_IT = {0: "sereno", 1: "quasi sereno", 2: "parzialmente nuvoloso", 3: "coperto", 45: "nebbia", 48: "nebbia", 51: "pioviggine",
          53: "pioviggine", 55: "pioviggine", 61: "pioggia debole", 63: "pioggia", 65: "pioggia forte", 71: "neve debole",
          73: "neve", 75: "neve forte", 80: "rovesci", 81: "rovesci", 82: "rovesci forti", 95: "temporale", 96: "temporale", 99: "temporale"}
_geo: dict[str, tuple[float, float, str]] = {}


def http_json(url: str, timeout: float = 8) -> dict:
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "ARIA/1"}), timeout=timeout) as r:
        return json.loads(r.read())


def weather(city: str) -> dict | None:
    try:
        if city not in _geo:
            g = http_json("https://geocoding-api.open-meteo.com/v1/search?count=1&language=it&name=" + urllib.parse.quote(city))
            p = (g.get("results") or [None])[0]
            if not p:
                return None
            _geo[city] = (p["latitude"], p["longitude"], p["name"])
        lat, lon, name = _geo[city]
        w = http_json(f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&current=temperature_2m,weather_code,"
                      "wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max"
                      "&timezone=auto&forecast_days=2")
        d = w["daily"]
        return {"city": name, "t": round(w["current"]["temperature_2m"]), "desc": WMO_IT.get(w["current"]["weather_code"], ""),
                "max": round(d["temperature_2m_max"][0]), "min": round(d["temperature_2m_min"][0]),
                "rain": (d.get("precipitation_probability_max") or [0])[0] or 0,
                "tomorrow": {"desc": WMO_IT.get(d["weather_code"][1], ""), "max": round(d["temperature_2m_max"][1]),
                             "min": round(d["temperature_2m_min"][1]), "rain": (d.get("precipitation_probability_max") or [0, 0])[1] or 0}}
    except (urllib.error.URLError, OSError, ValueError, KeyError, IndexError, TypeError):
        return None


NEWS_FEEDS = ["https://news.google.com/rss?hl=it&gl=IT&ceid=IT:it", "https://www.ansa.it/sito/ansait_rss.xml"]


def news(limit: int = 4) -> list[str]:
    for feed in NEWS_FEEDS:
        try:
            req = urllib.request.Request(feed, headers={"User-Agent": "Mozilla/5.0 ARIA/1"})
            with urllib.request.urlopen(req, timeout=7) as r:
                root = ET.fromstring(r.read())
            out: list[str] = []
            for it in root.iter("item"):
                t = re.sub(r"\s+-\s+[^-]{2,40}$", "", (it.findtext("title") or "").strip())  # toglie « - Testata»
                if t and t not in out:
                    out.append(t)
                if len(out) >= limit:
                    return out
            if out:
                return out
        except (urllib.error.URLError, OSError, ET.ParseError, ValueError):
            continue
    return []


def weather_say(cfg: dict, tomorrow: bool = False, w: dict | None = None) -> str:
    w = w or weather(cfg.get("city") or "Lecce")
    if not w:
        return "Non riesco a leggere il meteo in questo momento."
    if tomorrow:
        x = w["tomorrow"]
        return (f"Domani a {w['city']} {x['desc']}, tra {x['min']} e {x['max']} gradi"
                + (f", con il {x['rain']}% di probabilità di pioggia." if x["rain"] >= 30 else "."))
    return (f"A {w['city']} ci sono {w['t']} gradi, {w['desc']}. Oggi tra {w['min']} e {w['max']}"
            + (f", pioggia al {w['rain']}%." if w["rain"] >= 30 else "."))




# --- monitor del sistema: dati per la plancia e (Pro) avvisi ---------------------------------------------
class Monitor:
    """Campiona il sistema ogni 2 s (dati per la plancia) e genera avvisi parlati quando qualcosa non va."""

    def __init__(self) -> None:
        self.stats: dict = {"cpu": None, "ram": None, "disk": None, "battery": None}
        self.hist: dict[str, list[int]] = {"cpu": [], "ram": []}
        self.cool: dict[str, float] = {}
        self.since: dict[str, float] = {}
        self.hung: dict[int, float] = {}
        self.alerts = False          # attivato da A.R.I.A. Pro

    def snapshot(self) -> dict:
        return {**self.stats, "hist": {k: v[-60:] for k, v in self.hist.items()}}

    def _over(self, key: str, cond: bool, secs: float) -> bool:
        now = time.time()
        if not cond:
            self.since.pop(key, None)
            return False
        self.since.setdefault(key, now)
        return now - self.since[key] >= secs

    def _alert(self, key: str, text: str, cooldown: float = 900, **extra) -> None:
        now = time.time()
        if now - self.cool.get(key, 0) < cooldown:
            return
        self.cool[key] = now
        log.info("AVVISO %s", text)
        BUS.post("primary", {"t": "alert", "key": key, "text": text, **extra})

    def run(self) -> None:
        n = 0
        while True:
            try:
                s = system_stats()
                if n % 30 and self.stats.get("disk") is not None:
                    s["disk"] = self.stats["disk"]
                s["battery"] = battery()
                self.stats = s
                for k in ("cpu", "ram"):
                    if s.get(k) is not None:
                        self.hist[k] = (self.hist[k] + [s[k]])[-120:]
                if self.alerts and str(load_config().get("alerts", "si")).lower() != "no":
                    self.check(s, n)
            except Exception:  # noqa: BLE001 — il monitor non deve mai fermarsi
                log.exception("monitor")
            n += 1
            time.sleep(2)

    def check(self, s: dict, n: int) -> None:
        if self._over("cpu", (s.get("cpu") or 0) >= 92, 60):
            self._alert("cpu", f"Il processore è al {s['cpu']}% da più di un minuto.")
        if self._over("ram", (s.get("ram") or 0) >= 92, 30):
            self._alert("ram", f"La memoria è quasi piena: {s['ram']}%. Le consiglio di chiudere qualche programma.")
        if (s.get("disk") or 0) >= 95:
            d = load_data()
            if d.get("disk_alert_day") != time.strftime("%Y-%m-%d"):   # al massimo una volta al giorno
                d["disk_alert_day"] = time.strftime("%Y-%m-%d")
                save_data(d)
                self._alert("disk", f"Il disco principale è pieno al {s['disk']}%.", 6 * 3600)
        b = s.get("battery")
        if b and not b["plugged"] and b["pct"] <= 15:
            self._alert("bat", f"Batteria al {b['pct']}%. Colleghi il caricatore.", 1200)
        if n % 5 == 0:  # ogni 10 secondi: programmi bloccati
            now = time.time()
            hung = dict(hung_windows())
            for pid in list(self.hung):
                if pid not in hung:
                    del self.hung[pid]
            for pid, title in hung.items():
                self.hung.setdefault(pid, now)
                if now - self.hung[pid] >= 15:
                    self._alert(f"hung{pid}", f"Il programma «{title}» non risponde. Vuole che lo chiuda?", 1800,
                                confirm={"action": "kill", "pid": pid, "name": title})


MONITOR = Monitor()

