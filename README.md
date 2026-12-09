<p align="center"><img src="assets/aria-256.png" width="128" alt="A.R.I.A."></p>
<h1 align="center">A.R.I.A.</h1>
<p align="center"><b>Advanced Responsive Intelligence Assistant</b><br>L'assistente vocale olografico per Windows, macOS e Linux · by <a href="https://acode.it">ACODE</a></p>

![Plancia di A.R.I.A.](docs/plancia.jpg)

## Cosa fa
- Si sveglia con **due battiti di mani** o dicendo **«Aria»**
- Comandi vocali in italiano: apre app, siti, file e cartelle, gestisce musica e volume
- Ora, meteo, notizie, timer, voce del sistema
- Interfaccia olografica a tutto schermo, in stile film

**A.R.I.A. Pro** aggiunge voce naturale ElevenLabs, intelligenza artificiale Gemini, riconoscimento oggetti con la webcam, holodesk comandato con le mani, memoria, promemoria, briefing, più monitor e avvisi di sistema → [acode.it/aria](https://acode.it/aria)

## Installazione

**Windows** (PowerShell)
```powershell
irm https://acode.it/aria/install.ps1 | iex
```

**macOS / Linux** (Terminale)
```bash
curl -fsSL https://acode.it/aria/install.sh | bash
```

Oppure scarica `ARIA-Free.zip` dalle [Releases](../../releases/latest), estrailo e avvia:
- Windows: `Avvia ARIA.cmd`
- macOS: `Avvia ARIA.command`
- Linux: `./avvia-aria.sh`

Al primo avvio una guida ti accompagna nella configurazione (microfono, webcam, città, chiavi per la versione Pro).

### Requisiti
- Python 3.9 o successivo (nessuna libreria esterna)
- Microsoft Edge o Google Chrome (per il riconoscimento vocale)
- Microfono; webcam per le funzioni visive di Pro
- Linux: `xdotool` per la modalità mouse, `pactl`/`amixer` e `playerctl` per volume e musica

## Privacy
A.R.I.A. gira in locale su `127.0.0.1:7777` e non è raggiungibile da altri dispositivi. Impostazioni e dati restano in `%APPDATA%\ARIA` (Windows), `~/Library/Application Support/ARIA` (macOS) o `~/.config/aria` (Linux).

## Licenza
A.R.I.A. Free è gratuito per uso personale e commerciale; vedi [LICENSE](LICENSE). Componenti di terze parti in [TERZE-PARTI.txt](TERZE-PARTI.txt).

Supporto: acodewebsite@gmail.com

© ACODE
