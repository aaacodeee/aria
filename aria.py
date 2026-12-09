"""A.R.I.A. — Advanced Responsive Intelligence Assistant.

Assistente vocale con interfaccia olografica per Windows, macOS e Linux. Solo libreria standard di Python 3.9+.
Avvio:  python3 aria.py   (oppure con i file «Avvia A.R.I.A.»)  →  interfaccia su http://127.0.0.1:7777

Sicurezza: ascolta solo su 127.0.0.1 e accetta comandi solo dalla sua pagina (controllo di Host e Origin e
intestazione X-Aria): un sito qualsiasi aperto nel browser non può comandare il computer.
© ACODE — tutti i diritti riservati. Vedi LICENZA.txt.
"""
from __future__ import annotations

import json
import mimetypes
import re
import socket
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from aria_core import (CONFIG, DEFAULTS, HOST, MONITOR, NAME, PORT, SECRET_KEYS, SHOP_URL, USER, VENDOR, VERSION, WEB,  # noqa: F401
                       BUS, GIORNI, MESI, NO, PENDING, YES, add_reminder, ask_confirm, clean_task, intro_file,
                       load_config, load_data, log, news, parse_when, pick, reminder_loop, run_confirmed, save_config,
                       save_data, upcoming, weather_say, when_text)
from aria_license import read_license
from aria_os import (HOME, IS_WIN, SYSTEM, APP_ALIASES, best_app, close_app, close_screens, find_files, launch_alias,
                     launch_app, list_apps, list_dir, media, mouse, mouse_supported, norm, open_app_window, open_other_monitors,
                     open_path, power, screenshot, set_brightness, set_volume, show_desktop, system_alias, web_search_url)
import aria_os

try:
    import aria_pro as PRO          # presente solo nel pacchetto Pro
except ImportError:
    PRO = None

# --- edizione: Free o Pro ---------------------------------------------------------------------------------
PRO_FEATURES = {
    "holodesk": "l'holodesk con le mani", "visione": "il riconoscimento degli oggetti", "promemoria": "promemoria e sveglie",
    "memoria": "la memoria", "briefing": "il briefing", "conversazione": "la conversazione continua", "ai": "l'intelligenza artificiale",
}
_lic_cache: tuple[str, dict | None] = ("", None)


def license_data() -> dict | None:
    global _lic_cache
    key = load_config().get("license_key") or ""
    if key != _lic_cache[0]:
        _lic_cache = (key, read_license(key) if key else None)
    return _lic_cache[1]


def pro_on() -> bool:
    return PRO is not None and license_data() is not None


def license_info() -> dict:
    d = license_data()
    return {"pro": pro_on(), "pro_package": PRO is not None, "licensed": bool(d),
            "owner": (d or {}).get("n", ""), "email": (d or {}).get("m", ""), "since": (d or {}).get("d", "")}


def gate(feature: str) -> dict | None:
    """Se la funzione è Pro e A.R.I.A. è in versione Free, restituisce la risposta di cortesia."""
    if pro_on():
        return None
    what = PRO_FEATURES.get(feature, "questa funzione")
    return {"say": f"{what[0].upper() + what[1:]}: questa è una funzione di A.R.I.A. Pro. La può attivare con una licenza, "
                   "la trova su acode punto it.", "upsell": feature}


def public_config(cfg: dict) -> dict:
    out = {k: v for k, v in cfg.items() if k not in SECRET_KEYS}
    out.update({"has_elevenlabs": bool(cfg.get("elevenlabs_key")), "has_gemini": bool(cfg.get("gemini_key")),
                "system": SYSTEM, "windows": IS_WIN, "version": VERSION, "intro_file": intro_file().name if intro_file() else "",
                "edition": "pro" if pro_on() else "free", "license": license_info(), "shop_url": SHOP_URL,
                "mouse_supported": mouse_supported(), "data_dir": str(USER)})
    return out


# --- aprire qualsiasi cosa ---------------------------------------------------------------------------------
SITES = {
    "youtube": "https://www.youtube.com", "google": "https://www.google.com", "gmail": "https://mail.google.com",
    "whatsapp": "https://web.whatsapp.com", "netflix": "https://www.netflix.com", "instagram": "https://www.instagram.com",
    "facebook": "https://www.facebook.com", "twitch": "https://www.twitch.tv", "amazon": "https://www.amazon.it",
    "chatgpt": "https://chatgpt.com", "claude": "https://claude.ai", "github": "https://github.com",
    "maps": "https://www.google.com/maps", "google maps": "https://www.google.com/maps", "tiktok": "https://www.tiktok.com",
    "x": "https://x.com", "twitter": "https://x.com", "linkedin": "https://www.linkedin.com", "reddit": "https://www.reddit.com",
    "wikipedia": "https://it.wikipedia.org", "meteo": "https://www.ilmeteo.it", "traduttore": "https://translate.google.it",
    "drive": "https://drive.google.com", "disney plus": "https://www.disneyplus.com", "prime video": "https://www.primevideo.com",
    "acode": "https://acode.it",
}


def open_anything(query: str) -> dict:
    """Capisce cosa aprire: sito, app, cartella, file, impostazione; altrimenti cerca sul web."""
    q = (query or "").strip().strip("«»\"'").rstrip(".!?")
    for _ in range(3):
        q = re.sub(r"^(?:il|lo|la|i|gli|le|l'|un|una|uno|sito(?: di)?|app(?:licazione)?(?: di)?|programma|file|cartella|documento)\s+", "", q, flags=re.I)
    if not q:
        return {"ok": False, "say": "Cosa devo aprire?"}
    n = norm(q)
    if re.match(r"^https?://", q, re.I) or re.match(r"^[\w-]+(\.[\w-]+)+(/\S*)?$", q):
        url = q if q.lower().startswith("http") else "https://" + q
        open_path(url)
        return {"ok": True, "say": f"Apro {q}.", "kind": "url", "target": url}
    folder = aria_os.user_folder(q)
    if folder is not None:
        open_path(str(folder))
        return {"ok": True, "say": f"Apro la cartella {q}.", "kind": "folder", "target": str(folder)}
    if (Path(q).is_absolute()) and Path(q).exists():
        open_path(q)
        return {"ok": True, "say": "Apro.", "kind": "path", "target": q}
    alias = system_alias(q)
    if alias and launch_alias(alias):
        return {"ok": True, "say": f"Apro {q}.", "kind": "app", "target": alias}
    app = best_app(APP_ALIASES.get(n, q))
    if app and launch_app(app):
        return {"ok": True, "say": f"Apro {app['name']}.", "kind": "app", "target": app["name"]}
    if n in SITES:
        open_path(SITES[n])
        return {"ok": True, "say": f"Apro {q}.", "kind": "url", "target": SITES[n]}
    files = find_files(q, limit=5)
    if files:
        open_path(files[0]["path"])
        return {"ok": True, "say": f"Apro {files[0]['name']}.", "kind": "file", "target": files[0]["path"]}
    url = web_search_url(q)
    open_path(url)
    return {"ok": True, "say": f"Non trovo «{q}» sul computer: lo cerco sul web.", "kind": "search", "target": url}


# --- cervello a regole (funziona anche senza AI) --------------------------------------------------------
PANELS = {"app": "apps", "applicazioni": "apps", "programmi": "apps", "file": "files", "cartelle": "files",
          "documenti": "files", "siti": "web", "web": "web", "internet": "web", "preferiti": "web", "sistema": "system",
          "stato": "system", "note": "notes", "appunti": "notes", "musica": "music", "orologio": "clock", "ora": "clock",
          "meteo": "weather", "fotocamera": "camera", "foto": "camera", "promemoria": "reminders", "memoria": "memory"}
ASK_TIME: dict = {}


def reminder_reply(cfg: dict, item: dict) -> dict:
    kind = item["kind"]
    if kind == "timer":
        return {"say": f"Timer avviato: suonerà {when_text(item['at'])}.", "refresh": "reminders"}
    if kind == "alarm":
        return {"say": f"Sveglia impostata per {when_text(item['at'])}.", "refresh": "reminders"}
    return {"say": f"D'accordo, {cfg.get('title') or 'signore'}: glielo ricorderò {when_text(item['at'])}.", "refresh": "reminders"}


def rules(text: str, cfg: dict) -> dict | None:
    t = norm(text)
    t = re.sub(r"^(?:hey |ehi |ok |ehy )?(?:aria|a r i a)\b ?", "", t).strip()
    t = re.sub(r"^(?:per favore |puoi |potresti |mi puoi |riesci a |vorrei che |voglio che )", "", t)
    t = re.sub(r" (?:per favore|grazie)$", "", t).strip()
    title = cfg.get("title") or "signore"
    if not t:
        return {"say": pick(cfg, "yes"), "listen": True}

    # conferme in sospeso («Vuole davvero spegnere?» → «sì»)
    if PENDING and time.time() < PENDING.get("expires", 0):
        if YES.fullmatch(t):
            return run_confirmed(cfg)
        if NO.fullmatch(t):
            PENDING.clear()
            return {"say": "Annullato."}
    PENDING.clear()
    # «ricordami di …» senza orario: chiedo quando, e qui arriva la risposta
    if ASK_TIME and time.time() < ASK_TIME.get("expires", 0):
        w = parse_when(t) or parse_when("tra " + t) or parse_when("alle " + t)
        task = ASK_TIME.get("text", "")
        ASK_TIME.clear()
        if w:
            return reminder_reply(cfg, add_reminder(w[0], task))
        if NO.fullmatch(t):
            return {"say": "Va bene, lascio stare."}
    ASK_TIME.clear()

    # ---- schermate e modalità
    if re.fullmatch(r"(?:attiva|avvia|apri|accendi)(?: la| il| l)? ?(?:holodesk|holo desk|olodesk|olo desk|modalita mani|mani|ologramma)|holodesk", t):
        return gate("holodesk") or {"say": "Holodesk attivo. Quando vuole, " + title + ".", "ui": "holodesk"}
    if re.fullmatch(r"(?:disattiva|chiudi|spegni)(?: la| il)? ?(?:holodesk|olodesk|modalita mani|mani)|(?:torna|vai) (?:alla )?plancia|plancia|dashboard", t):
        return {"say": "Torno alla plancia.", "ui": "dashboard"}
    if re.fullmatch(r"(?:attiva|usa|accendi)(?: la| il)? ?(?:modalita )?mouse|controlla(?: il)? mouse|mouse con le mani", t):
        return gate("holodesk") or {"say": "Modalità mouse attiva: la mano destra muove il puntatore, avvicina pollice e indice per cliccare.", "ui": "mouse"}
    if re.fullmatch(r"(?:disattiva|spegni|ferma)(?: la| il)? ?(?:modalita )?mouse", t):
        return {"say": "Modalità mouse disattivata.", "ui": "nomouse"}
    if re.fullmatch(r"(?:chiudi|spegni|esci da) (?:aria|tutto)|spegniti del tutto|chiuditi", t):
        return {"say": f"Arrivederci, {title}.", "ui": "quit"}
    if re.fullmatch(r"(?:dormi|riposo|standby|vai in standby|spegniti|a dopo|buonanotte|sparisci|riposati)", t):
        return {"say": pick(cfg, "standby"), "ui": "standby"}
    if re.fullmatch(r"(?:parliamo(?: un po)?|chiacchieriamo(?: un po)?|facciamo (?:due|quattro) chiacchiere|(?:attiva |avvia )?(?:la )?modalita conversazione|conversazione)", t):
        return gate("conversazione") or {"say": f"Con piacere, {title}. Mi parli pure, la ascolto senza bisogno di chiamarmi.", "ui": "conversation"}
    if re.fullmatch(r"(?:fine conversazione|basta cosi|(?:disattiva |chiudi )(?:la )?modalita conversazione|abbiamo finito)", t):
        return {"say": "Va bene. Mi chiami quando vuole.", "ui": "noconversation"}

    # ---- visione
    if re.fullmatch(r"(?:attiva|avvia|accendi|apri)(?: lo| il| la)? ?(?:scanner|modalita scanner|riconoscimento(?: degli)? oggett[oi]|visione)|scanner", t):
        return gate("visione") or {"say": "Scanner attivo. Inquadro e riconosco gli oggetti in tempo reale.", "ui": "scanner"}
    if re.fullmatch(r"(?:disattiva|spegni|chiudi|ferma)(?: lo| il| la)? ?(?:scanner|riconoscimento(?: degli)? oggett[oi])", t):
        return {"say": "Scanner disattivato.", "ui": "noscanner"}
    if re.search(r"\b(?:leggi(?:mi)?|cosa c e scritto|che c e scritto|cosa dice (?:questo|il foglio|l etichetta))\b", t) and not re.search(r"\bnotizie\b", t):
        return gate("visione") or {"ui": "scan", "scan": "read"}
    if re.search(r"\btraduci(?:mi)?\b.*\b(?:questo|testo|foglio|etichetta|scritta|cartello)\b|\btraduci(?:mi)?(?: questo)?$", t):
        return gate("visione") or {"ui": "scan", "scan": "translate"}
    if re.search(r"\b(?:descrivi(?:mi)?|cosa vedi|che cosa vedi|cosa c e davanti|guardati intorno|cosa vedi intorno)\b", t):
        return gate("visione") or {"ui": "scan", "scan": "describe"}
    if re.search(r"\b(?:cos e quest[oa]|che cos e quest[oa]|che cosa e quest[oa]|cosa e quest[oa]|cosa ho in mano|che cosa ho in mano|"
                 r"riconosci|scansiona|analizza quest[oa]|analizza l oggetto|identifica|guarda quest[oa]|di che oggetto si tratta|"
                 r"sai cos e|cosa sto tenendo|che oggetto e)\b", t):
        return gate("visione") or {"ui": "scan", "scan": "identify"}

    # ---- briefing e meteo
    if re.fullmatch(r"(?:fammi (?:il|un) )?briefing(?: (?:del mattino|della giornata|di oggi))?|aggiornami|(?:fammi )?il punto della situazione|"
                    r"com e la situazione|novita|cosa mi sono perso|rapporto|buongiorno jarvis|buongiorno", t):
        return gate("briefing") or PRO.briefing(cfg)
    if re.search(r"\b(?:che tempo fa|com e il tempo|meteo|piove|fa freddo|fa caldo|temperatura)\b", t) and not re.search(r"\b(?:apri|mostra)\b", t):
        return {"say": weather_say(cfg, tomorrow="domani" in t)}
    if re.fullmatch(r"(?:dimmi |leggi(?:mi)? )?(?:le )?(?:ultime )?notizie(?: di oggi)?|cosa succede nel mondo|che notizie ci sono", t):
        h = news(5)
        return {"say": ("Ecco i titoli principali. " + ". ".join(x.rstrip(".") for x in h[:4]) + ".") if h else "Non riesco a leggere le notizie adesso."}

    # ---- promemoria, timer, sveglie
    m = re.fullmatch(r"(?:imposta|metti|avvia|fai partire|fammi)? ?(?:un )?timer (?:di |da |per )?(.+)", t) or \
        re.fullmatch(r"(?:fai|conta) (?:partire )?(?:un )?(?:conto alla rovescia|countdown) (?:di |da )?(.+)", t)
    if m:
        w = parse_when("tra " + m.group(1))
        if w:
            return reminder_reply(cfg, add_reminder(w[0], "il timer è scaduto", "timer"))
    m = re.fullmatch(r"(?:svegliami|(?:imposta|metti|punta) (?:una |la )?sveglia|sveglia)(?: per)? (.+)", t)
    if m and gate("promemoria"):
        return gate("promemoria")
    if m:
        w = parse_when(m.group(1)) or parse_when("alle " + m.group(1))
        if w:
            return reminder_reply(cfg, add_reminder(w[0], "è ora di svegliarsi", "alarm"))
    m = re.fullmatch(r"(?:ricordami|ricorda(?:mi)? di|avvisami|fammi ricordare|promemoria|crea un promemoria|aggiungi un promemoria|"
                     r"dimmi|ricordami che|segnati che devo|devo)(?: che| di)? (.+)", t)
    if m and not re.match(r"(?:che ore|il meteo|le notizie|chi sei|come stai|una barzelletta)", m.group(1)) and gate("promemoria"):
        return gate("promemoria")
    if m and not re.match(r"(?:che ore|il meteo|le notizie|chi sei|come stai|una barzelletta)", m.group(1)):
        w = parse_when(m.group(1))
        if w and clean_task(w[1]):
            return reminder_reply(cfg, add_reminder(w[0], clean_task(w[1])))
        if t.startswith(("ricordami", "avvisami", "promemoria", "crea un promemoria", "aggiungi un promemoria", "fammi ricordare")):
            ASK_TIME.update({"text": clean_task(m.group(1)), "expires": time.time() + 30})
            return {"say": "Quando devo ricordarglielo?", "listen": True}
    if re.fullmatch(r"(?:quali|che) (?:sono i miei |)promemoria(?: ho)?|(?:i miei|mostrami i|elenca i) promemoria|cosa devo fare(?: oggi)?|"
                    r"ho (?:dei |qualche )?impegni(?: oggi)?|che impegni ho(?: oggi)?|agenda|quanto manca al timer", t):
        up = upcoming(5)
        if not pro_on():
            up = [r for r in up if r.get("kind") == "timer"]
        if not up:
            return {"say": "Non ci sono promemoria in programma."}
        lst = "; ".join(f"{when_text(r['at'])}, " + ({"timer": "il timer", "alarm": "la sveglia"}.get(r.get("kind"), r["text"])) for r in up[:4])
        return {"say": ("Ha un promemoria: " + lst if len(up) == 1 else f"Ha {len(up)} promemoria. " + lst[0].upper() + lst[1:]) + ".",
                **({"panel": "reminders"} if pro_on() else {})}
    if re.fullmatch(r"(?:cancella|elimina|annulla|togli)(?: tutti)? (?:i |tutti i )?promemoria", t):
        if not upcoming(1):
            return {"say": "Non ci sono promemoria da cancellare."}
        return ask_confirm({"action": "clear_reminders"}, "Cancello tutti i promemoria in programma. Confermi?")
    m = re.fullmatch(r"(?:annulla|cancella|ferma|elimina|stoppa|spegni)(?: il| la)? (timer|sveglia)", t)
    if m:
        kind = "timer" if m.group(1) == "timer" else "alarm"
        d = load_data()
        live = [r for r in d["reminders"] if not r.get("done") and r.get("kind") == kind]
        if not live:
            return {"say": f"Non ci sono {'timer attivi' if kind == 'timer' else 'sveglie impostate'}."}
        for r in live:
            r["done"] = True
        save_data(d)
        return {"say": ("Timer annullato." if kind == "timer" else "Sveglia annullata."), "refresh": "reminders"}
    m = re.fullmatch(r"(?:cancella|elimina|annulla|togli) il promemoria (?:di |per |che )?(.+)", t)
    if m:
        d, q = load_data(), set(m.group(1).split())
        for r in d["reminders"]:
            if not r.get("done") and len(q & set(norm(r.get("text", "")).split())) >= max(1, len(q) // 2):
                r["done"] = True
                save_data(d)
                return {"say": f"Ho cancellato il promemoria: {r['text']}.", "refresh": "reminders"}
        return {"say": "Non trovo quel promemoria."}

    # ---- memoria
    m = re.fullmatch(r"(?:ricordati|ricorda|tieni a mente|memorizza|segnati|prendi nota)(?: che| di)? (.+)", t)
    if m and gate("memoria"):
        return gate("memoria")
    if m:
        raw = re.sub(r"^.*?\b(?:ricordati|ricorda|tieni a mente|memorizza|segnati|prendi nota)(?:\s+(?:che|di))?\s+", "", text.strip(), flags=re.I)
        PRO.remember(raw.rstrip(".!? ") or m.group(1))
        return {"say": f"Memorizzato, {title}.", "refresh": "memory"}
    if re.fullmatch(r"(?:cosa|che cosa) (?:ricordi|sai)(?: di me)?|cosa ti ricordi(?: di me)?|cosa hai memorizzato|la tua memoria", t):
        if gate("memoria"):
            return gate("memoria")
        mem = load_data()["memory"]
        if not mem:
            return {"say": "Per ora non ho memorizzato nulla. Mi dica «ricordati che…» e me ne ricorderò."}
        last = [x["text"] for x in mem[-4:]]
        return {"say": ("Ricordo una cosa: " if len(mem) == 1 else f"Ricordo {len(mem)} cose. Le ultime che mi ha detto: ")
                + "; ".join(last) + ".", "panel": "memory"}
    if re.fullmatch(r"(?:dimentica|cancella) tutto(?: (?:quello )?che (?:sai|ricordi))?|azzera la memoria|cancella la memoria", t):
        return gate("memoria") or ask_confirm({"action": "forget_all"}, "Vuole davvero che dimentichi tutto quello che so di lei?")
    m = re.fullmatch(r"(?:dimentica|scordati|cancella dalla memoria)(?: che| di)? (.+)", t)
    if m:
        if gate("memoria"):
            return gate("memoria")
        gone = PRO.forget(m.group(1))
        return {"say": f"Dimenticato: {gone}." if gone else "Non trovo nulla del genere nella mia memoria.", "refresh": "memory"}

    # ---- controllo del PC
    if re.fullmatch(r"(?:spegni|arresta) (?:il )?(?:computer|pc|sistema)|spegnimento", t):
        return ask_confirm({"action": "shutdown"}, f"Vuole davvero spegnere il computer, {title}?")
    if re.fullmatch(r"riavvia (?:il )?(?:computer|pc|sistema)", t):
        return ask_confirm({"action": "restart"}, f"Confermi il riavvio del computer, {title}?")
    if re.fullmatch(r"(?:metti|manda) (?:il )?(?:computer|pc) in (?:sospensione|stop|pausa)|sospendi (?:il )?(?:computer|pc)|sospensione", t):
        return ask_confirm({"action": "sleep"}, "Metto il computer in sospensione?")
    if re.fullmatch(r"(?:annulla|ferma|blocca) (?:lo )?(?:spegnimento|riavvio)", t):
        power("abort")
        return {"say": "Spegnimento annullato."}
    if re.fullmatch(r"blocca (?:il )?(?:computer|pc|schermo)|blocca", t):
        threading.Timer(1.5, power, args=("lock",)).start()
        return {"say": f"Blocco il computer. A dopo, {title}."}
    if re.fullmatch(r"(?:fai|fammi|cattura) (?:uno |lo )?(?:screenshot|schermata)|screenshot|cattura (?:lo )?schermo|fotografa lo schermo", t):
        p = screenshot()
        if not p:
            return {"say": "Non riesco a fare la schermata su questo sistema."}
        return {"say": "Schermata salvata nella cartella Immagini, A.R.I.A.", "opened_path": p}
    if re.fullmatch(r"(?:mostra il desktop|riduci (?:tutto|tutte le finestre)|minimizza tutto)", t):
        show_desktop()
        return {"say": pick(cfg, "ack")}
    m = re.fullmatch(r"(?:metti |imposta )?(?:il )?volume (?:al |a |su )?(\d{1,3})(?: per ?cento)?", t)
    if m:
        set_volume(int(m.group(1)))
        return {"say": f"Volume al {min(100, int(m.group(1)))} per cento."}
    m = re.fullmatch(r"(?:metti |imposta )?(?:la )?luminosita (?:al |a |su )?(\d{1,3})(?: per ?cento)?", t)
    if m:
        ok = set_brightness(int(m.group(1)))
        return {"say": f"Luminosità al {int(m.group(1))} per cento." if ok else "Su questo schermo non posso regolare la luminosità."}

    # ---- conversazione
    if re.fullmatch(r"(?:che )?ore sono|che ora e|dimmi l ora", t):
        return {"say": f"Sono le {time.strftime('%H:%M')}."}
    if re.fullmatch(r"che giorno e(?: oggi)?|che data e(?: oggi)?|che giorno siamo", t):
        lt = time.localtime()
        return {"say": f"Oggi è {GIORNI[lt.tm_wday]} {lt.tm_mday} {MESI[lt.tm_mon - 1]}."}
    if re.fullmatch(r"(?:grazie|grazie mille|perfetto|ottimo lavoro|brava|bravissima|ottimo|grande)", t):
        return {"say": pick(cfg, "thanks")}
    if re.fullmatch(r"(?:come stai|tutto bene|come va)", t):
        return {"say": pick(cfg, "howareyou")}
    m = re.fullmatch(r"(?:mostra(?:mi)?|apri|fammi vedere)(?: il| i| la| le| lo| gli)? (?:pannello )?(?:delle |dei |degli |del |della )?"
                     r"(app|applicazioni|programmi|file|cartelle|siti|preferiti|sistema|stato|note|appunti|orologio|meteo|fotocamera|promemoria|memoria)", t)
    if m:
        return gate("holodesk") or {"say": "Ecco.", "panel": PANELS[m.group(1)], "ui": "holodesk"}
    m = re.fullmatch(r"(?:chiudi|nascondi)(?: tutti)? (?:i |il )?pannell[oi]", t)
    if m:
        return {"say": "Pulito.", "panel": "close_all"}

    # ---- musica e volume
    if re.fullmatch(r"(?:metti|fai partire|accendi)(?: un po di| della| la)? musica", t):
        r = open_anything("spotify")
        threading.Timer(4, media, args=("playpause",)).start()
        return {"say": "Musica in arrivo." if r.get("ok") else "Non trovo Spotify: provo con i tasti multimediali."}
    m = re.fullmatch(r"(?:metti )?(?:pausa|in pausa|play|riprendi|ferma la musica|metti in pausa(?: la musica)?|fai ripartire la musica|stop musica)", t)
    if m:
        media("playpause")
        return {"say": pick(cfg, "ack")}
    if re.fullmatch(r"(?:prossima|canzone successiva|prossima canzone|avanti|salta|brano successivo)", t):
        media("next")
        return {"say": "Prossima."}
    if re.fullmatch(r"(?:canzone precedente|precedente|indietro|brano precedente)", t):
        media("prev")
        return {"say": "Precedente."}
    m = re.fullmatch(r"(alza|abbassa)(?: il)? volume(?: di (\d+))?|volume (su|giu)|(alza|abbassa)(?: un po)?", t)
    if m:
        up = (m.group(1) or m.group(4)) == "alza" or m.group(3) == "su"
        for _ in range(max(1, min(25, int(m.group(2) or 5)))):
            media("volup" if up else "voldown")
        return {"say": "Volume " + ("alzato." if up else "abbassato.")}
    if re.fullmatch(r"(?:togli l )?audio|muto|silenzio|togli il muto|metti muto", t):
        media("mute")
        return {"say": pick(cfg, "ack")}

    # ---- aprire e chiudere
    m = re.fullmatch(r"cerca (.+?) su (youtube|google|amazon|wikipedia)", t) or re.fullmatch(r"cerca (?:su )?(youtube|google) (.+)", t)
    if m:
        what, where = (m.group(1), m.group(2)) if m.re.pattern.startswith("cerca (.+?)") else (m.group(2), m.group(1))
        urls = {"youtube": "https://www.youtube.com/results?search_query=", "google": "https://www.google.com/search?q=",
                "amazon": "https://www.amazon.it/s?k=", "wikipedia": "https://it.wikipedia.org/w/index.php?search="}
        open_path(urls[where] + urllib.parse.quote(what))
        return {"say": f"Cerco {what} su {where.capitalize()}."}
    m = re.fullmatch(r"cerca(?: il)? file (.+)", t)
    if m:
        if not pro_on():
            files = find_files(m.group(1), limit=5)
            if files:
                open_path(files[0]["path"])
                return {"say": f"Apro {files[0]['name']}."}
            return {"say": "Non trovo quel file."}
        return {"say": "Cerco.", "files_query": m.group(1), "panel": "files", "ui": "holodesk"}
    m = re.fullmatch(r"(?:apri|avvia|lancia|fai partire|metti|vai su|portami su|mostrami il sito|apri il sito) (.+)", t)
    if m:
        raw = re.match(r"^.*?\b(?:apri il sito|mostrami il sito|apri|avvia|lancia|fai partire|metti|vai su|portami su)\s+(.+)$",
                       text.strip(), re.I | re.S)
        return {**open_anything(raw.group(1) if raw else m.group(1)), "opened": True}
    m = re.fullmatch(r"chiudi (.+)", t)
    if m:
        return close_app(m.group(1))
    return None


def handle_chat(text: str, history: list[dict]) -> dict:
    cfg = load_config()
    out = rules(text, cfg)
    if out is not None:
        return out
    if not pro_on():
        return {"say": "Non ho capito il comando. Le domande libere, con l'intelligenza artificiale, fanno parte di A.R.I.A. Pro. "
                       "Intanto posso aprire app e siti, cercare sul web, gestire musica, volume, timer, meteo e notizie.",
                "ai": False, "upsell": "ai"}
    if not cfg.get("gemini_key"):
        return {"say": "Per le domande libere mi serve l'intelligenza artificiale: inserisca la chiave gratuita di Gemini nelle impostazioni. "
                       "Intanto posso aprire app e siti, gestire promemoria, musica e holodesk.", "ai": False, "need_key": "gemini"}
    try:
        data = PRO.ai_answer(cfg, text, history)
    except RuntimeError as exc:
        return {"say": str(exc), "ai": False}
    res: dict = {"say": str(data.get("say") or "").strip() or pick(cfg, "ack"), "ai": True}
    for target in (data.get("open") or [])[:3]:
        if isinstance(target, str) and target.strip():
            open_anything(target)
    for target in (data.get("close") or [])[:3]:
        if isinstance(target, str) and target.strip():
            close_app(target)
    ui = data.get("ui")
    if ui in ("holodesk", "dashboard", "standby", "mouse", "scanner", "conversation", "scan"):
        res["ui"] = ui
        if ui == "scan":
            res["scan"] = data.get("scan") if data.get("scan") in PRO.VISION_PROMPTS else "identify"
            res.pop("say", None) if not data.get("say") else None
    elif ui == "briefing":
        return PRO.briefing(cfg)
    if data.get("panel") in ("apps", "files", "web", "system", "notes", "music", "clock", "weather", "reminders", "memory"):
        res["panel"] = data["panel"]
    r = data.get("remind")
    if isinstance(r, dict) and r.get("text"):
        ts = None
        try:
            if r.get("in_minutes"):
                ts = time.time() + float(r["in_minutes"]) * 60
            elif r.get("at"):
                hh, mm = (int(x) for x in str(r["at"]).split(":")[:2])
                day = str(r.get("date") or time.strftime("%Y-%m-%d"))
                y, mo, dd = (int(x) for x in day.split("-")[:3])
                ts = time.mktime((y, mo, dd, hh, mm, 0, 0, 0, -1))
                if ts < time.time():
                    ts += 86400
        except (ValueError, TypeError):
            ts = None
        if ts:
            add_reminder(ts, str(r["text"])[:200])
            res["refresh"] = "reminders"
    if isinstance(data.get("remember"), str) and data["remember"].strip():
        PRO.remember(data["remember"])
    if data.get("media") in ("playpause", "next", "prev", "mute"):
        media(data["media"])
    if isinstance(data.get("volume"), (int, float)) and not isinstance(data.get("volume"), bool):
        set_volume(int(data["volume"]))
    return res




# --- server HTTP ----------------------------------------------------------------------------------------
STATIC = {"/": "index.html", "/index.html": "index.html", "/style.css": "style.css", "/app.js": "app.js",
          "/hands.js": "hands.js", "/vision.js": "vision.js", "/fx.js": "fx.js", "/icon.svg": "icon.svg"}
PRO_ONLY_API = {"/api/tts", "/api/vision", "/api/verify", "/api/voices", "/api/memory", "/api/briefing", "/api/confirm", "/api/mouse"}
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("font/woff2", ".woff2")
ALLOWED_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}


class Handler(BaseHTTPRequestHandler):
    server_version = "ARIA/" + VERSION
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # meno rumore: solo errori
        pass

    def _send(self, code: int, body: bytes, ctype: str, extra: dict | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        extra = dict(extra or {})
        self.send_header("Cache-Control", extra.pop("Cache-Control", "no-store"))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in extra.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, data, code: int = 200) -> None:
        self._send(code, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _host_ok(self) -> bool:
        return (self.headers.get("Host") or "") in ALLOWED_HOSTS

    def _api_ok(self) -> bool:
        """Solo la pagina di A.R.I.A.: stesso host, stessa origine (se presente) e intestazione dedicata."""
        origin = self.headers.get("Origin")
        if origin and origin not in (f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"):
            return False
        return self._host_ok() and self.headers.get("X-Aria") == "1"

    def _body(self) -> dict:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        limit = 8_000_000 if self.path.startswith("/api/vision") else 200_000
        if n <= 0 or n > limit:
            if n > limit:
                self.close_connection = True
            return {}
        try:
            data = json.loads(self.rfile.read(n).decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    def do_GET(self):  # noqa: N802
        if not self._host_ok():
            self._json({"error": "host"}, 403)
            return
        url = urllib.parse.urlsplit(self.path)
        path = url.path
        if path.startswith("/vendor/"):
            f = (VENDOR / urllib.parse.unquote(path[len("/vendor/"):])).resolve()
            if VENDOR.resolve() not in f.parents or not f.is_file():
                self._json({"error": "non trovato"}, 404)
                return
            ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
            if ctype.startswith("text/"):
                ctype += "; charset=utf-8"
            self._send(200, f.read_bytes(), ctype, {"Cache-Control": "max-age=604800"})
            return
        if path in STATIC and (WEB / STATIC[path]).is_file():
            f = WEB / STATIC[path]
            ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype.endswith("javascript"):
                ctype += "; charset=utf-8"
            self._send(200, f.read_bytes(), ctype, {"Content-Security-Policy": "frame-ancestors 'none'"})
            return
        if path == "/intro":
            f = intro_file()
            if not f:
                self._json({"error": "nessun file intro"}, 404)
                return
            self._send(200, f.read_bytes(), mimetypes.guess_type(f.name)[0] or "audio/mpeg")
            return
        if not path.startswith("/api/"):
            self._json({"error": "non trovato"}, 404)
            return
        if not self._api_ok() and not (path == "/api/image" and self._host_ok()):
            self._json({"error": "vietato"}, 403)
            return
        q = urllib.parse.parse_qs(url.query)
        if path in PRO_ONLY_API and not pro_on():
            self._json({"error": "Funzione di A.R.I.A. Pro", "upsell": True}, 402)
            return
        try:
            if path == "/api/state":
                self._json(public_config(load_config()))
            elif path == "/api/apps":
                self._json({"items": list_apps(force=q.get("refresh") == ["1"])})
            elif path == "/api/files":
                self._json(list_dir((q.get("path") or [""])[0]))
            elif path == "/api/find":
                self._json({"items": find_files((q.get("q") or [""])[0])})
            elif path == "/api/sys":
                self._json(MONITOR.snapshot())
            elif path == "/api/license":
                self._json(license_info())
            elif path == "/api/bus":
                ch = (q.get("ch") or ["primary"])[0]
                if ch not in ("primary", "screens"):
                    raise ValueError("canale")
                seq, items = BUS.wait(ch, int((q.get("since") or ["-1"])[0]), 20.0)
                self._json({"seq": seq, "items": items, "primary": BUS.alive("primary", 30)})
            elif path == "/api/reminders":
                items = upcoming(30)
                self._json({"items": items if pro_on() else [r for r in items if r.get("kind") == "timer"]})
            elif path == "/api/memory":
                self._json({"items": load_data()["memory"][-100:]})
            elif path == "/api/briefing":
                cfg = load_config()
                if q.get("auto") == ["1"]:
                    d, today = load_data(), time.strftime("%Y-%m-%d")
                    if str(cfg.get("auto_briefing", "si")).lower() == "no" or d.get("briefing_day") == today or time.localtime().tm_hour < 5:
                        self._json({"skip": True})
                        return
                    d["briefing_day"] = today
                    save_data(d)
                self._json(PRO.briefing(cfg))
            elif path == "/api/voices":
                self._json({"items": PRO.elevenlabs_voices(load_config())})
            elif path == "/api/image":
                p = Path((q.get("path") or [""])[0]).resolve()
                if not (HOME in p.parents) or p.suffix.lower() not in (".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp") \
                        or not p.is_file() or p.stat().st_size > 25_000_000:
                    self._json({"error": "immagine non disponibile"}, 404)
                else:
                    self._send(200, p.read_bytes(), mimetypes.guess_type(p.name)[0] or "image/jpeg")
            else:
                self._json({"error": "non trovato"}, 404)
        except PermissionError as exc:
            self._json({"error": str(exc)}, 403)
        except RuntimeError as exc:
            self._json({"error": str(exc)}, 502)
        except ValueError as exc:
            self._json({"error": f"richiesta non valida ({exc})"}, 400)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):  # noqa: N802
        body = self._body()
        if not self._api_ok():
            self._json({"error": "vietato"}, 403)
            return
        path = urllib.parse.urlsplit(self.path).path
        if path in PRO_ONLY_API and not pro_on():
            self._json({"error": "Funzione di A.R.I.A. Pro", "upsell": True}, 402)
            return
        try:
            if path == "/api/chat":
                self._json(handle_chat(str(body.get("text") or "")[:2000], body.get("history") or []))
            elif path == "/api/open":
                target = str(body.get("target") or "")
                if body.get("path"):
                    p = Path(str(body["path"])).resolve()
                    if not (p == HOME or HOME in p.parents) or not p.exists():
                        self._json({"ok": False, "say": "File non disponibile."}, 403)
                        return
                    open_path(str(p))
                    self._json({"ok": True, "say": "Apro " + p.name + "."})
                elif body.get("app_id"):
                    app = next((a for a in list_apps() if a["id"] == str(body["app_id"])), None)
                    self._json({"ok": bool(app and launch_app(app))})
                elif body.get("url"):
                    url = str(body["url"])
                    if not re.match(r"^https?://", url):
                        self._json({"ok": False, "say": "Indirizzo non valido."}, 400)
                        return
                    open_path(url)
                    self._json({"ok": True})
                else:
                    self._json(open_anything(target))
            elif path == "/api/quit":
                self._json({"ok": True})
                BUS.post("screens", {"t": "quit"})
                threading.Timer(1.5, close_screens).start()
                threading.Timer(2.0, self.server.shutdown).start()
            elif path == "/api/close":
                self._json(close_app(str(body.get("name") or "")))
            elif path == "/api/mouse":
                x, y = body.get("x"), body.get("y")
                mouse(str(body.get("action") or "move"), float(x) if x is not None else None,
                      float(y) if y is not None else None, int(body.get("dy") or 0))
                self._json({"ok": True})
            elif path == "/api/media":
                media(str(body.get("cmd") or ""))
                self._json({"ok": True})
            elif path == "/api/license":
                key = str(body.get("key") or "").strip()
                info = read_license(key) if key else None
                if key and not info:
                    self._json({"ok": False, "msg": "Licenza non valida: controlla di averla copiata tutta, dall'inizio «ARIA-» alla fine."})
                    return
                cfg = load_config()
                cfg["license_key"] = key
                save_config(cfg)
                MONITOR.alerts = pro_on()
                li = license_info()
                self._json({"ok": True, **li, "msg": ("Licenza Pro attivata: grazie, " + (info.get("n") or "") + "!") if info and li["pro"]
                            else "Licenza valida: per usare le funzioni Pro scarica il pacchetto A.R.I.A. Pro." if info else "Licenza rimossa."})
            elif path == "/api/config":
                cfg = load_config()
                for k, v in body.items():
                    if k == "license_key":
                        continue
                    if k in DEFAULTS and isinstance(v, (str, int, float, list)) and not isinstance(v, bool):
                        if isinstance(v, str):
                            v = v.strip()[:400]
                        cfg[k] = v
                save_config(cfg)
                self._json(public_config(cfg))
            elif path == "/api/tts":
                self._tts(str(body.get("text") or ""))
            elif path == "/api/vision":
                try:
                    self._json(PRO.vision(load_config(), str(body.get("image") or ""), str(body.get("mode") or "identify"),
                                      str(body.get("question") or "")))
                except RuntimeError as exc:
                    self._json({"say": str(exc), "error": str(exc), "name": "", "details": []}, 200)
            elif path == "/api/verify":
                self._json(PRO.verify_key(str(body.get("which") or ""), load_config()))
            elif path == "/api/bus":
                ch = str(body.get("ch") or "")
                if ch not in ("primary", "screens") or not isinstance(body.get("msg"), dict):
                    raise ValueError("messaggio")
                BUS.post(ch, body["msg"])
                self._json({"ok": True})
            elif path == "/api/reminders":
                if body.get("delete"):
                    d = load_data()
                    for r in d["reminders"]:
                        if r.get("id") == body["delete"]:
                            r["done"] = True
                    save_data(d)
                elif body.get("text") and body.get("at") and pro_on():
                    add_reminder(float(body["at"]), str(body["text"])[:200], str(body.get("kind") or "reminder"))
                elif body.get("in_seconds"):
                    add_reminder(time.time() + float(body["in_seconds"]), str(body.get("text") or "il timer è scaduto")[:200],
                                 str(body.get("kind") or "timer"))
                self._json({"items": upcoming(30)})
            elif path == "/api/memory":
                d = load_data()
                if body.get("delete"):
                    d["memory"] = [m for m in d["memory"] if m.get("id") != body["delete"]]
                    save_data(d)
                elif body.get("text"):
                    PRO.remember(str(body["text"]))
                    d = load_data()
                self._json({"items": d["memory"][-100:]})
            elif path == "/api/confirm":  # un avviso chiede «vuole che…?»: la prossima risposta «sì» esegue l'azione
                a = body.get("confirm")
                if isinstance(a, dict) and a.get("action") in ("kill",):
                    ask_confirm({"action": "kill", "pid": int(a.get("pid") or 0), "name": str(a.get("name") or "")[:80]}, "", 60)
                self._json({"ok": True})
            else:
                self._json({"error": "non trovato"}, 404)
        except RuntimeError as exc:
            self._json({"error": str(exc)}, 502)
        except (ValueError, TypeError) as exc:
            self._json({"error": f"richiesta non valida ({exc})"}, 400)

    def _tts(self, text: str) -> None:
        text = text.strip()
        if not text:
            self._json({"error": "testo vuoto"}, 400)
            return
        started = []

        def write(chunk):
            if chunk is None:
                self.send_response(200)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                started.append(1)
                return
            self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
        try:
            PRO.tts_stream(load_config(), text, write)
        except PRO.TTSError:
            if started:
                self.close_connection = True
                return
            raise
        if started:
            self.wfile.write(b"0\r\n\r\n")




class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = not IS_WIN      # su Windows SO_REUSEADDR permetterebbe DUE server sulla stessa porta

    def server_bind(self):
        if IS_WIN and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def open_window() -> None:
    url = f"http://127.0.0.1:{PORT}/"
    open_app_window(url, USER / "browser-profile")
    if pro_on() and IS_WIN and str(load_config().get("monitors", "tutti")).lower() != "principale":
        threading.Thread(target=open_other_monitors, args=(url, USER), daemon=True).start()


def main() -> None:
    aria_os.APPS_CACHE = USER / "apps-cache.json"
    if not CONFIG.exists():
        save_config(dict(DEFAULTS))
    try:
        httpd = Server((HOST, PORT), Handler)
    except OSError:
        log.info("A.R.I.A. è già accesa: apro la finestra.")
        if "--no-window" not in sys.argv:
            open_window()
        return
    MONITOR.alerts = pro_on()
    threading.Thread(target=list_apps, daemon=True).start()   # prepara l'elenco delle app
    threading.Thread(target=MONITOR.run, daemon=True).start()
    threading.Thread(target=reminder_loop, daemon=True).start()
    log.info("%s %s (%s, %s) su http://%s:%d — dati in %s", NAME, VERSION, "Pro" if pro_on() else "Free", SYSTEM, HOST, PORT, USER)
    if "--no-window" not in sys.argv:
        threading.Timer(0.6, open_window).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
