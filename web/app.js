/* A.R.I.A. — interfaccia: standby, intro, plancia, holodesk con le mani, visione, voce,
   promemoria, memoria, briefing, avvisi, presenza, più monitor. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const H = { "Content-Type": "application/json", "X-Aria": "1" };
  const api = {
    get: (p) => fetch(p, { headers: H }).then(r => r.json().then(j => (r.ok ? j : Promise.reject(new Error(j.error || r.status))))),
    post: (p, b) => fetch(p, { method: "POST", headers: H, body: JSON.stringify(b || {}) })
      .then(r => r.json().then(j => (r.ok ? j : Promise.reject(new Error(j.error || j.say || r.status))))),
  };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;

  let CFG = { title: "signore", user_name: "Andrea", city: "Lecce", has_elevenlabs: false, has_gemini: false, music_volume: 1, favorites: [], personality: "film", presence: "si" };
  const S = { mode: "standby", busy: false, followUntil: 0, speaking: false, history: [], weather: null, mouseMode: false, waking: false,
    pending: "", convo: false, convoUntil: 0, scanning: false, scannerOn: false, awaitConfirm: false, lastActivity: Date.now(), memCount: 0 };

  /* ---- più monitor: la finestra principale ascolta e parla; le altre (?screen=2…) la rispecchiano ---- */
  const SCREEN = Math.max(1, parseInt(new URLSearchParams(location.search).get("screen"), 10) || 1);
  const SECONDARY = SCREEN > 1;
  function bc(msg) { if (!SECONDARY && CFG.monitors !== "principale") api.post("/api/bus", { ch: "screens", msg }).catch(() => {}); }
  function toPrimary(msg) { if (SECONDARY) api.post("/api/bus", { ch: "primary", msg }).catch(() => {}); }
  async function busLoop(ch, onMsg) {
    let since = -1, fails = 0, primarySeen = false, primaryMissing = 0;
    for (;;) {
      try {
        const r = await api.get(`/api/bus?ch=${ch}&since=${since}`);
        fails = 0;
        const first = since < 0; since = r.seq;
        if (!first) for (const m of r.items) { try { onMsg(m); } catch (e) { console.warn("bus", e); } }
        if (SECONDARY) {
          if (r.primary) { primarySeen = true; primaryMissing = 0; } else if (primarySeen && ++primaryMissing >= 2) { window.close(); }
        }
      } catch (e) {
        if (++fails >= 4 && SECONDARY) { window.close(); document.body.innerHTML = ""; }
        await sleep(Math.min(5000, 600 * fails));
      }
    }
  }

  function toast(msg, err) {
    const t = $("#toast"); t.textContent = msg; t.classList.toggle("err", !!err); t.classList.add("show");
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 4200);
  }
  function logLine(text, who) {
    const li = document.createElement("li"); li.className = who || ""; li.textContent = text;
    bc({ t: "log", text, who });
    const ul = $("#log"); ul.prepend(li); while (ul.children.length > 14) ul.lastChild.remove();
  }
  function setStatus(t) { $("#status").textContent = t; }
  function showHeard(t) { bc({ t: "heard", s: t }); $("#heard").textContent = t ? "«" + t + "»" : ""; $("#hHeard").textContent = t ? "«" + t + "»" : ""; }
  function showReply(t) { bc({ t: "reply", s: t }); $("#reply").textContent = t || ""; $("#hReply").textContent = t || ""; }
  function gesturePop(sym) { const d = document.createElement("div"); d.className = "gesture-pop"; d.textContent = sym; document.body.appendChild(d); setTimeout(() => d.remove(), 950); }

  /* ======================= AUDIO ======================= */
  const AC = window.AudioContext || window.webkitAudioContext;
  let ctx = null, master, musicBus, voiceBus, voiceAnalyser, micAnalyser = null, reverb;
  function audio() {
    if (ctx) { if (ctx.state === "suspended") ctx.resume(); return ctx; }
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.25;
    master = ctx.createGain(); master.gain.value = 1;
    master.connect(comp); comp.connect(ctx.destination);
    musicBus = ctx.createGain(); musicBus.gain.value = 1; musicBus.connect(master);
    voiceAnalyser = ctx.createAnalyser(); voiceAnalyser.fftSize = 1024;
    voiceBus = ctx.createGain(); voiceBus.gain.value = 1.15; voiceBus.connect(voiceAnalyser); voiceAnalyser.connect(master);
    reverb = ctx.createConvolver(); reverb.buffer = impulse(3.2, 2.4);
    const rv = ctx.createGain(); rv.gain.value = 0.5; reverb.connect(rv); rv.connect(musicBus);
    return ctx;
  }
  function impulse(sec, decay) {
    const len = ctx.sampleRate * sec, b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay); }
    return b;
  }
  function duck(on) {
    if (!musicBus) return;
    musicBus.gain.setTargetAtTime(on ? 0.3 : 1, ctx.currentTime, on ? 0.08 : 0.5);
  }

  /* ---- musica dell'intro: il tuo intro.mp3, oppure una traccia epica sintetizzata ---- */
  let introEl = null;
  async function playIntroMusic() {
    if (SECONDARY) return CFG.intro_file ? "file" : "synth";
    audio();
    const vol = Number(CFG.music_volume ?? 1);
    if (CFG.intro_file) {
      try {
        introEl = new Audio("/intro"); introEl.preload = "auto";
        const src = ctx.createMediaElementSource(introEl), g = ctx.createGain();
        g.gain.value = 1.0 * vol; src.connect(g); g.connect(musicBus); introEl._gain = g;
        await introEl.play();
        return "file";
      } catch (e) { console.warn("intro.mp3 non riproducibile, uso la traccia sintetica", e); introEl = null; }
    }
    synthIntro(ctx.currentTime + 0.05, vol);
    return "synth";
  }
  function stopIntroMusic(fade = 2.5) {
    if (introEl && introEl._gain) {
      const g = introEl._gain.gain, el = introEl; g.setTargetAtTime(0, ctx.currentTime, fade / 4);
      setTimeout(() => { el.pause(); }, fade * 1000 + 300); introEl = null;
    }
  }
  function synthIntro(t0, vol) {
    const out = ctx.createGain(); out.gain.value = 0.9 * vol; out.connect(musicBus); out.connect(reverb);
    const BOOM = t0 + 5.0;
    const env = (g, t, a, peak, d, end = 0.0001) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(end, t + a + d); };
    const noiseBuf = (() => { const b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return b; })();
    const drum = (t, v = 1, f0 = 140) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.45);
      env(g, t, 0.005, 1.1 * v, 0.9); o.connect(g); g.connect(out); o.start(t); o.stop(t + 1.2);
      const n = ctx.createBufferSource(), ng = ctx.createGain(), lp = ctx.createBiquadFilter();
      n.buffer = noiseBuf; lp.type = "lowpass"; lp.frequency.value = 900; env(ng, t, 0.002, 0.45 * v, 0.18);
      n.connect(lp); lp.connect(ng); ng.connect(out); n.start(t); n.stop(t + 0.4);
    };
    const drone = ctx.createOscillator(), drone2 = ctx.createOscillator(), dl = ctx.createBiquadFilter(), dg = ctx.createGain();
    drone.type = drone2.type = "sawtooth"; drone.frequency.value = 55; drone2.frequency.value = 55.4;
    dl.type = "lowpass"; dl.Q.value = 6; dl.frequency.setValueAtTime(120, t0); dl.frequency.exponentialRampToValueAtTime(1800, BOOM - 0.05);
    dg.gain.setValueAtTime(0.0001, t0); dg.gain.exponentialRampToValueAtTime(0.32, t0 + 1.5); dg.gain.exponentialRampToValueAtTime(0.5, BOOM - 0.05); dg.gain.exponentialRampToValueAtTime(0.0001, BOOM + 0.1);
    drone.connect(dl); drone2.connect(dl); dl.connect(dg); dg.connect(out); drone.start(t0); drone2.start(t0); drone.stop(BOOM + 0.2); drone2.stop(BOOM + 0.2);
    const rs = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), rg = ctx.createGain();
    rs.buffer = noiseBuf; rs.loop = true; bp.type = "bandpass"; bp.Q.value = 2.5; bp.frequency.setValueAtTime(300, t0 + 1); bp.frequency.exponentialRampToValueAtTime(9000, BOOM);
    rg.gain.setValueAtTime(0.0001, t0 + 1); rg.gain.exponentialRampToValueAtTime(0.4, BOOM - 0.02); rg.gain.exponentialRampToValueAtTime(0.0001, BOOM + 0.05);
    rs.connect(bp); bp.connect(rg); rg.connect(out); rs.start(t0 + 1); rs.stop(BOOM + 0.1);
    [0, 1.33, 2.33, 3.0, 3.5, 3.9, 4.2, 4.45, 4.65, 4.8].forEach((d, i) => drum(t0 + d, 0.55 + i * 0.05, 120 + i * 4));
    drum(BOOM, 1.6, 170); drum(BOOM + 0.02, 1.2, 90);
    const chord = (t, notes, dur, v) => notes.forEach((f, i) => {
      [-7, 0, 7].forEach(det => {
        const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
        o.type = i < 2 ? "sawtooth" : "square"; o.frequency.value = f; o.detune.value = det;
        lp.type = "lowpass"; lp.frequency.setValueAtTime(5200, t); lp.frequency.exponentialRampToValueAtTime(900, t + dur);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v / notes.length, t + 0.03); g.gain.setTargetAtTime(0.0001, t + dur * 0.55, dur / 4);
        o.connect(lp); lp.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 1.5);
      });
    });
    const Am = [110, 164.8, 220, 261.6, 329.6], F = [87.3, 130.8, 174.6, 220, 261.6], C = [130.8, 196, 261.6, 329.6, 392], G = [98, 146.8, 196, 246.9, 293.7];
    chord(BOOM, Am, 2.6, 0.55); chord(BOOM + 2.4, F, 1.3, 0.42); chord(BOOM + 3.6, C, 1.3, 0.42); chord(BOOM + 4.8, G, 3.2, 0.48);
    const arp = [440, 523.3, 659.3, 880, 659.3, 523.3, 440, 329.6];
    const step = 60 / 100 / 4;
    for (let i = 0; i < 64; i++) {
      const t = BOOM + 0.3 + i * step, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "triangle"; o.frequency.value = arp[i % arp.length] * (i >= 40 ? 0.891 : 1);
      const v = 0.16 * Math.min(1, i / 6) * (i > 52 ? (64 - i) / 12 : 1);
      env(g, t, 0.004, Math.max(0.0002, v), step * 1.6); o.connect(g); g.connect(out); o.start(t); o.stop(t + step * 2);
    }
    [0.0, 1.2, 2.4, 3.0, 3.6, 4.8, 5.4, 6.0].forEach(d => drum(BOOM + 2.4 + d, 0.8, 110));
    const pad = ctx.createOscillator(), pad2 = ctx.createOscillator(), pg = ctx.createGain(), pl = ctx.createBiquadFilter();
    pad.type = pad2.type = "sawtooth"; pad.frequency.value = 220; pad2.frequency.value = 330.4; pl.type = "lowpass"; pl.frequency.value = 1400;
    pg.gain.setValueAtTime(0.0001, BOOM + 7.5); pg.gain.exponentialRampToValueAtTime(0.12, BOOM + 8.5); pg.gain.exponentialRampToValueAtTime(0.0001, BOOM + 13);
    pad.connect(pl); pad2.connect(pl); pl.connect(pg); pg.connect(out); pad.start(BOOM + 7.5); pad2.start(BOOM + 7.5); pad.stop(BOOM + 13.5); pad2.stop(BOOM + 13.5);
  }
  function blip(f = 1800, v = 0.08, d = 0.06) {
    if (!ctx) return;
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
    o.type = "sine"; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 1.5, t + d);
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + d + 0.02);
  }
  // campanello cristallino per promemoria e sveglie (sintesi FM)
  function chime(times = 1) {
    audio();
    const notes = [1318.5, 1046.5, 1568];
    for (let k = 0; k < times; k++) notes.forEach((f, i) => {
      const t = ctx.currentTime + k * 1.1 + i * 0.16, o = ctx.createOscillator(), m = ctx.createOscillator(), mg = ctx.createGain(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f; m.frequency.value = f * 3.5; mg.gain.value = f * 0.6;
      m.connect(mg); mg.connect(o.frequency);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
      o.connect(g); g.connect(master); g.connect(reverb); o.start(t); m.start(t); o.stop(t + 1.5); m.stop(t + 1.5);
    });
  }
  // «whoosh» per aperture di schermate
  function whoosh(up = true) {
    if (!ctx) return;
    const t = ctx.currentTime, n = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
    const b = ctx.createBuffer(1, ctx.sampleRate * 0.6, ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    n.buffer = b; bp.type = "bandpass"; bp.Q.value = 3;
    bp.frequency.setValueAtTime(up ? 400 : 3000, t); bp.frequency.exponentialRampToValueAtTime(up ? 3500 : 300, t + 0.45);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.08); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    n.connect(bp); bp.connect(g); g.connect(master); n.start(t); n.stop(t + 0.6);
  }

  /* ======================= VOCE (ElevenLabs, riserva Windows) ======================= */
  let speakChain = Promise.resolve(), elevenFailUntil = 0, curAudio = null;
  function speak(text) {
    if (!text) return Promise.resolve();
    speakChain = speakChain.then(() => speakNow(text)).catch(() => {});
    return speakChain;
  }
  async function speakNow(text) {
    showReply(text); logLine(text, "j");
    S.speaking = true; duck(true); reactors("talking", true);
    try {
      if (CFG.has_elevenlabs && isPro() && Date.now() > elevenFailUntil) {
        try { await playEleven(text); return; } catch (e) {
          console.warn(e); toast(e.message, true);
          elevenFailUntil = Date.now() + (/chiave|crediti|voce|permess/i.test(e.message) ? 600000 : 30000);
        }
      }
      await playBrowserVoice(text);
    } finally {
      S.speaking = false; duck(false); reactors("talking", false);
      S.followUntil = Date.now() + 7000; S.lastActivity = Date.now();
    }
  }
  async function playEleven(text) {
    audio();
    const r = await fetch("/api/tts", { method: "POST", headers: H, body: JSON.stringify({ text }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || "Voce ElevenLabs non disponibile"); }
    const el = new Audio(); curAudio = el;
    const src = ctx.createMediaElementSource(el); src.connect(voiceBus);
    const ended = new Promise(res => { el.onended = res; el.onerror = res; });
    if (window.MediaSource && MediaSource.isTypeSupported("audio/mpeg") && r.body) {
      const ms = new MediaSource(); el.src = URL.createObjectURL(ms);
      await new Promise(res => ms.addEventListener("sourceopen", res, { once: true }));
      const sb = ms.addSourceBuffer("audio/mpeg"), reader = r.body.getReader();
      const idle = () => sb.updating ? new Promise(res => sb.addEventListener("updateend", res, { once: true })) : Promise.resolve();
      let started = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        await idle(); sb.appendBuffer(value); await idle();
        if (!started && sb.buffered.length && sb.buffered.end(0) > 0.3) { started = true; el.play().catch(() => {}); }
      }
      await idle(); try { ms.endOfStream(); } catch (_) {}
      if (!started) el.play().catch(() => {});
    } else {
      el.src = URL.createObjectURL(await r.blob()); el.play().catch(() => {});
    }
    const guard = sleep(Math.min(60000, 4000 + text.length * 110));
    await Promise.race([ended, guard]);
    curAudio = null;
  }
  function pickVoice() {
    const vs = speechSynthesis.getVoices().filter(v => /^it/i.test(v.lang));
    const pref = ["Isabella", "Elsa", "Alice", "Federica", "Paola", "Google italiano", "Natural"];
    for (const p of pref) { const v = vs.find(x => x.name.includes(p)); if (v) return v; }
    return vs.find(v => !/cosimo|diego|giuseppe|luca|male/i.test(v.name)) || vs[0] || null;
  }
  function playBrowserVoice(text) {
    return new Promise(res => {
      if (!window.speechSynthesis) return res();
      const u = new SpeechSynthesisUtterance(text); u.lang = "it-IT"; u.rate = 1.03; u.pitch = 1.05;
      const v = pickVoice(); if (v) u.voice = v;
      u.onend = u.onerror = () => res();
      speechSynthesis.cancel(); speechSynthesis.speak(u);
      setTimeout(res, 3000 + text.length * 120);
    });
  }
  function stopTalking() { try { curAudio && curAudio.pause(); speechSynthesis.cancel(); } catch (_) {} }
  function reactors(cls, on) { bc({ t: "react", cls, on }); if (cls === "talking" && SECONDARY) S.speaking = on; $$(".reactor").forEach(r => r.classList.toggle(cls, on)); }

  /* ======================= ASCOLTO: «Aria» + battito di mani ======================= */
  const WAKE_RX = "aria|a\\.r\\.i\\.a\\.?|arya|ària";
  // «Aria» vale come richiamo solo all'inizio della frase (anche «ehi Aria», «ok Aria»): «apri la finestra, c'è aria» no
  const WAKE = new RegExp(`^\\s*(?:(?:ehi|hey|ok|ciao|senti)[\\s,]+)?(${WAKE_RX})(?![a-zàèéìòù])`, "i");
  const AFTER_WAKE = new RegExp(`^\\s*(?:(?:ehi|hey|ok|ciao|senti)[\\s,]+)?(${WAKE_RX})[\\s,.!?]*`, "i");
  let rec = null, recOn = false, micStream = null, clapTimer = null;
  function recStart() {
    const track = micStream && CFG.mic_id ? micStream.getAudioTracks()[0] : null;
    if (track) { try { rec.start(track); recOn = true; return; } catch (e) { if (!(e instanceof TypeError)) throw e; } }
    rec.start(); recOn = true;
  }
  function startRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast("Il riconoscimento vocale richiede Edge o Chrome", true); return; }
    if (rec) return;
    rec = new SR(); rec.lang = "it-IT"; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i], txt = r[0].transcript.trim();
        if (!txt) continue;
        if (!r.isFinal) {
          if (S.mode !== "standby" && !S.speaking) showHeard(txt + "…");
          if (S.mode === "standby" && WAKE.test(txt) && !S.waking) wake();
          continue;
        }
        onUtterance(txt);
      }
    };
    rec.onerror = (e) => { if (e.error === "not-allowed") { toast("Permesso microfono negato", true); markStatus("stMic", "warn", "permesso negato"); } };
    rec.onend = () => { recOn = false; setTimeout(() => { try { recStart(); } catch (_) {} }, 250); };
    try { recStart(); } catch (_) {}
  }
  function onUtterance(txt) {
    S.lastActivity = Date.now();
    // durante l'intro: se dopo «Aria» c'era un comando, lo eseguo appena finisce il saluto
    if (S.mode === "intro" || S.waking) {
      const rest = WAKE.test(txt) ? txt.replace(AFTER_WAKE, "").trim() : "";
      if (rest.length > 3) S.pending = rest;
      return;
    }
    if (pick) {
      if (/\b(avvia|conferma|ok|okay|vai|parti|procedi)\b/i.test(txt)) pickGo();
      else if (/\b(annulla|lascia stare|chiudi)\b/i.test(txt)) pickCancel();
      return;
    }
    if (S.speaking) { if (/\b(basta|stop|zitta|silenzio|fermati)\b/i.test(txt)) stopTalking(); return; }
    if (S.scanning && /\b(chiudi|basta|fine|ok grazie|grazie)\b/i.test(txt) && !WAKE.test(txt)) { closeScan(); return; }
    if (!$("#briefing").hidden && /\b(chiudi|basta|ok|grazie)\b/i.test(txt) && !WAKE.test(txt)) { closeBriefing(); return; }
    if (S.mode === "standby") {
      if (WAKE.test(txt)) { const rest = txt.replace(AFTER_WAKE, "").trim(); wake(rest.length > 3 ? rest : ""); }
      return;
    }
    const hasWake = WAKE.test(txt);
    const free = S.convo || Date.now() < S.followUntil;
    if (!hasWake && !free) { showHeard(""); return; }
    let cmd = hasWake ? txt.replace(AFTER_WAKE, "") : txt;
    cmd = cmd.trim();
    if (S.convo) S.convoUntil = Date.now() + 120000;
    if (!cmd) { S.followUntil = Date.now() + 9000; blip(1400); speak(sayYes()); return; }
    command(cmd);
  }
  function sayYes() {
    const t = CFG.title || "signore";
    return ({ maggiordomo: `Ai suoi ordini, ${t}.`, ironico: `Eccomi, ${t}. Sorpresa?`, essenziale: "Sì?" })[CFG.personality] || `Sì, ${t}?`;
  }
  function listenNow() {
    S.followUntil = Date.now() + 9000; blip(1400); showHeard("Ti ascolto…"); setStatus("Ti ascolto"); reactors("listening", true);
    clearTimeout(listenNow.t); listenNow.t = setTimeout(() => { reactors("listening", false); if ($("#status").textContent === "Ti ascolto") setStatus(S.convo ? "Conversazione" : "In ascolto"); if ($("#heard").textContent === "«Ti ascolto…»") showHeard(""); }, 9000);
  }
  function setConvo(on) {
    S.convo = on; S.convoUntil = Date.now() + 120000;
    $("#convoBadge").hidden = !on;
    bc({ t: "convo", on });
  }

  async function startMic() {
    if (micAnalyser) return;
    try {
      const c = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: CFG.mic_id ? { ...c, deviceId: { exact: CFG.mic_id } } : c }); }
      catch (e) { if (!CFG.mic_id) throw e; console.warn("Microfono scelto non disponibile, uso quello predefinito", e); stream = await navigator.mediaDevices.getUserMedia({ audio: c }); }
      micStream = stream;
      audio();
      const src = ctx.createMediaStreamSource(stream);
      micAnalyser = ctx.createAnalyser(); micAnalyser.fftSize = 1024; src.connect(micAnalyser);
      clapLoop();
      const label = (stream.getAudioTracks()[0] || {}).label || "predefinito";
      markStatus("stMic", "ok", label.replace(/\s*\(.*$/, ""));
    } catch (e) { console.warn("microfono", e); toast("Microfono non disponibile: niente battito di mani", true); markStatus("stMic", "warn", "non disponibile"); }
  }
  function clapLoop() {
    if (!micAnalyser) return;
    const buf = new Float32Array(micAnalyser.fftSize);
    // soglia adattiva al rumore di fondo, rilevamento dell'attacco e feedback visivo
    let floor = 0.004, prevPeak = 0, lastClap = 0, claps = [];
    const sens = Math.min(3, Math.max(0.3, Number(CFG.clap_sens) || 1));
    clearInterval(clapTimer);
    clapTimer = setInterval(() => {
      if (ctx && ctx.state !== "running") { ctx.resume().catch(() => {}); return; }
      micAnalyser.getFloatTimeDomainData(buf);
      let peak = 0, sum = 0;
      for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; sum += buf[i] * buf[i]; }
      const rms = Math.sqrt(sum / buf.length), now = performance.now();
      const thr = Math.max(0.06 / sens, floor * 10 / sens);
      const sharp = peak > thr && peak > prevPeak * 1.8 && peak / Math.max(rms, 1e-4) > 3;
      if (window.ARIA && window.ARIA.clapDebug && peak > thr * 0.5)
        console.log(`clap? peak=${peak.toFixed(3)} rms=${rms.toFixed(3)} soglia=${thr.toFixed(3)} fondo=${floor.toFixed(4)} -> ${sharp}`);
      prevPeak = peak;
      if (sharp) {
        if (now - lastClap > 110) {
          lastClap = now; claps = claps.filter(t => now - t < 1200); claps.push(now);
          clapFeedback(claps.length);
          if (claps.length >= 2 && now - claps[claps.length - 2] > 110) { claps = []; onDoubleClap(); }
        }
      } else if (peak < thr) {
        floor = floor * 0.985 + Math.min(rms, 0.08) * 0.015;
      }
    }, 15);
  }
  function clapFeedback(n) {
    if (S.mode !== "standby") return;
    const core = $(".sb-core"), sub = $(".sb-sub");
    if (core && core.animate) core.animate([{ filter: "brightness(1)" }, { filter: "brightness(2.2)" }, { filter: "brightness(1)" }], { duration: 260 });
    if (sub) {
      if (!sub.dataset.orig) sub.dataset.orig = sub.innerHTML;
      sub.textContent = n >= 2 ? "👏👏" : "👏 …ancora una volta";
      clearTimeout(sub._t); sub._t = setTimeout(() => { sub.innerHTML = sub.dataset.orig; }, 1300);
    }
  }
  async function restartMic() {
    clearInterval(clapTimer);
    if (micStream) micStream.getTracks().forEach(t => t.stop());
    micStream = null; micAnalyser = null;
    await startMic();
    if (rec) { rec.onend = null; try { rec.abort(); } catch (_) {} rec = null; }
    setTimeout(startRecognition, 300);
  }
  async function restartCamera() {
    if (S.mode !== "holodesk") return;
    Hands.stop(); await startHolodesk();
  }
  function onDoubleClap() {
    if (S.mode === "standby") wake();
    else if (S.mode === "dashboard" && !S.speaking) { blip(1200); listenNow(); }
  }

  /* ======================= COMANDI ======================= */
  async function command(text) {
    if (SECONDARY) { toPrimary({ t: "cmd", text }); return; }
    S.lastActivity = Date.now(); S.awaitConfirm = false;
    showHeard(text); logLine(text, "me"); setStatus("Elaboro"); reactors("thinking", true);
    S.history.push({ role: "user", text });
    let res;
    try { res = await api.post("/api/chat", { text, history: S.history.slice(-10) }); }
    catch (e) { res = { say: "Il mio server non risponde: è ancora acceso?" }; }
    reactors("thinking", false); setStatus(S.convo ? "Conversazione" : "In ascolto");
    await applyResult(res);
  }
  async function applyResult(res) {
    if (!res) return;
    if (res.ui === "holodesk") enterHolodesk();
    else if (res.ui === "dashboard") { setMouseMode(false); setScanner(false); setMode("dashboard"); }
    else if (res.ui === "mouse") setMouseMode(true);
    else if (res.ui === "nomouse") setMouseMode(false);
    else if (res.ui === "scanner") enterHolodesk(() => setScanner(true));
    else if (res.ui === "noscanner") setScanner(false);
    else if (res.ui === "conversation") setConvo(true);
    else if (res.ui === "noconversation") setConvo(false);
    if (res.panel === "close_all") closeAllPanels();
    else if (res.panel) { const open = () => openPanel(res.panel, res.files_query ? { query: res.files_query } : undefined); if (S.mode !== "holodesk") enterHolodesk(open); else open(); }
    if (res.refresh) refreshSide(res.refresh);
    if (res.need_key) showSetup(true);
    if (res.opened_path) toast("Salvata in " + res.opened_path);
    if (res.ui === "scan") { scan(res.scan || "identify"); return; }
    if (res.ui === "briefing") { showBriefing(res); }
    if (res.say) {
      S.history.push({ role: "assistant", text: res.say });
      await speak(res.say);
      if (res.listen) { S.awaitConfirm = true; S.followUntil = Date.now() + 15000; reactors("listening", true); setTimeout(() => reactors("listening", false), 6000); }
    }
    if (res.ui === "briefing") closeBriefingLater();
    if (res.ui === "standby") { await sleep(300); goStandby(true); }
    if (res.upsell) setTimeout(() => upsell(res.upsell), 300);
    if (res.ui === "quit") { bc({ t: "quit" }); stopIntroMusic(0.5); stopPresence(); await api.post("/api/quit").catch(() => {}); window.close(); setTimeout(() => { document.body.innerHTML = ""; }, 300); }
  }

  /* ======================= SCHERMATE ======================= */
  function setMode(m) {
    if (S.mode === m) return;
    const prev = S.mode; S.mode = m;
    bc({ t: "mode", m });
    document.body.className = "mode-" + m + (S.mouseMode ? " mouse-mode" : "") + (S.scannerOn && m === "holodesk" ? " scanner-on" : "") + (SECONDARY ? " secondary" : "");
    if (SECONDARY) return;
    if (m === "holodesk") { stopPresence(); startHolodesk(); }
    else if (prev === "holodesk") { stopHolodesk(); setTimeout(startPresence, 600); }
    if (m === "dashboard") { refreshSide("all"); }
    $$(".dock button[data-panel]").forEach(b => b.classList.toggle("active", !!PANELS_OPEN[b.dataset.panel]));
  }
  function goStandby(byUser) {
    setMouseMode(false); setScanner(false); setConvo(false); stopIntroMusic(1.5); closeAllPanels(); closeScan(); closeBriefing();
    setMode("standby"); showHeard(""); showReply("");
    if (byUser) PR.armed = false;   // l'ha chiesto lui: non risvegliarti finché non si allontana
  }

  async function wake(pending = "") {
    if (SECONDARY) { toPrimary({ t: "wake" }); return; }
    if (S.mode !== "standby" || S.waking) return;
    S.waking = true; S.pending = pending || S.pending; PR.armed = false; audio();
    try {
      await runIntro();
      setMode("dashboard");
      refreshWeather().catch(() => {});
      let brief = null;
      if (!S.pending && isPro()) { try { brief = await api.get("/api/briefing?auto=1"); if (brief.skip) brief = null; } catch (_) {} }
      if (brief) { showBriefing(brief); await speak(brief.say); closeBriefingLater(); }
      else await speak(greeting());
      showSetup(true);
      setTimeout(() => stopIntroMusic(4), CFG.intro_file ? 9000 : 0);
    } finally { S.waking = false; }
    const p = S.pending; S.pending = "";
    if (p) command(p);
  }
  function greeting() {
    const t = CFG.title || "signore", h = new Date().getHours();
    const part = h < 5 ? "Buonanotte" : h < 13 ? "Buongiorno" : h < 18 ? "Buon pomeriggio" : "Buonasera";
    const w = S.weather && S.weather.now ? ` A ${CFG.city} ci sono ${Math.round(S.weather.now.t)} gradi, ${S.weather.now.desc.toLowerCase()}.` : "";
    const P = {
      film: [`${part}, ${t}. Bentornato.${w}`, `Bentornato, ${t}. Tutti i sistemi sono operativi.${w}`, `${part}, ${t}. La aspettavo.${w}`],
      maggiordomo: [`${part}, ${t}. È un piacere rivederla.${w} Resto a sua completa disposizione.`],
      ironico: [`Oh, guarda chi si rivede. ${part}, ${t}.${w}`, `Bentornato, ${t}. Ho tenuto in ordine l'universo mentre era via.${w}`],
      essenziale: [`${part}.${w}`],
    };
    const list = P[CFG.personality] || P.film;
    return list[Math.floor(Math.random() * list.length)];
  }

  async function runIntro() {
    const intro = $("#intro"); setMode("intro");
    intro.className = "screen"; void intro.offsetWidth;
    const title = $(".intro-title"), sub = $(".intro-sub"), boot = $("#introBoot");
    title.innerHTML = "A.R.I.A.".split("").map(c => `<span>${c}</span>`).join(""); sub.textContent = ""; boot.innerHTML = "";
    const kind = await playIntroMusic();
    intro.classList.add("go");
    const lines = ["Inizializzazione nucleo", "Rete neurale", "Sensori audio", "Modulo visivo", "Interfaccia olografica", "Protocolli di sicurezza"];
    (async () => { for (const l of lines) { boot.innerHTML += `${esc(l)} ${".".repeat(24 - l.length)} <span>OK</span>\n`; await sleep(380); } })();
    await sleep(2500);
    for (const s of $$("span", title)) { s.classList.add("on"); if (s.textContent !== ".") blip(900 + Math.random() * 600, 0.05, 0.05); await sleep(s.textContent === "." ? 90 : 190); }
    await sleep(Math.max(0, 5000 - 2500 - 1300 - 40));
    intro.classList.add("boom"); if (window.FX) FX.pulse("47,228,255", { n: 3, a: 0.5, w: 3 });
    const msg = "SISTEMI ONLINE";
    for (const ch of msg) { sub.textContent += ch; await sleep(55); }
    await sleep(kind === "file" ? 2600 : 2300);
    intro.classList.add("out");
    await sleep(850);
  }

  /* ======================= PLANCIA ======================= */
  function buildReactors() {
    $$(".reactor .r-seg").forEach(g => {
      let h = "";
      for (let i = 0; i < 36; i++) h += `<rect x="-3" y="-108" width="6" height="${i % 3 ? 10 : 18}" transform="rotate(${i * 10})"/>`;
      g.innerHTML = h;
    });
    $$(".reactor .r-ticks").forEach(g => {
      let h = "";
      for (let i = 0; i < 120; i++) { const major = i % 10 === 0, a = i * 3 * Math.PI / 180, r1 = 202, r2 = major ? 214 : 207;
        h += `<line class="${major ? "major" : ""}" x1="${(Math.sin(a) * r1).toFixed(1)}" y1="${(-Math.cos(a) * r1).toFixed(1)}" x2="${(Math.sin(a) * r2).toFixed(1)}" y2="${(-Math.cos(a) * r2).toFixed(1)}"/>`; }
      g.innerHTML = h;
    });
  }
  const GIORNI = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];
  const MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
  function clock() {
    const d = new Date(), hm = d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
    $("#dClock").textContent = hm; $("#hClock").textContent = hm;
    $("#dDate").textContent = `${GIORNI[d.getDay()]} ${d.getDate()} ${MESI[d.getMonth()]}`;
    const c = $("#bigClock"); if (c) c.textContent = d.toLocaleTimeString("it-IT");
    if (S.convo && Date.now() > S.convoUntil) { setConvo(false); toast("Conversazione terminata"); }
    renderRemCountdown();
  }
  let lastStats = {};
  async function stats() {
    if (S.mode === "standby" || S.mode === "intro") return;
    try { lastStats = await api.get("/api/sys"); } catch (_) { return; }
    for (const [id, k] of [["gCpu", "cpu"], ["gRam", "ram"], ["gDisk", "disk"]]) {
      const v = lastStats[k], g = $("#" + id);
      g.querySelector("b").textContent = v == null ? "--" : v + "%";
      g.querySelector(".g-val").style.strokeDashoffset = 238.8 * (1 - (v || 0) / 100);
      g.classList.toggle("hot", v > 85);
    }
    const b = lastStats.battery; $("#batTxt").textContent = b ? `🔋 ${b.pct}%${b.plugged ? " ⚡" : ""}` : "";
    drawSpark(lastStats.hist || {});
    const sp = $("#sysPanel"); if (sp) sp._update && sp._update(lastStats);
  }
  function drawSpark(hist) {
    const cv = $("#spark"); if (!cv || !cv.offsetWidth) return;
    const W = cv.width = cv.offsetWidth * 2, Hh = cv.height = cv.offsetHeight * 2, g = cv.getContext("2d");
    g.clearRect(0, 0, W, Hh);
    g.strokeStyle = "rgba(47,228,255,.12)"; g.lineWidth = 1;
    for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(0, Hh * i / 4); g.lineTo(W, Hh * i / 4); g.stroke(); }
    const line = (arr, col) => {
      if (!arr || arr.length < 2) return;
      const n = 60, pts = arr.slice(-n);
      g.beginPath();
      pts.forEach((v, i) => { const x = W - (pts.length - 1 - i) * (W / (n - 1)), y = Hh - (v / 100) * (Hh - 6) - 3; i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.strokeStyle = col; g.lineWidth = 3; g.shadowColor = col; g.shadowBlur = 10; g.stroke(); g.shadowBlur = 0;
      g.lineTo(W, Hh); g.lineTo(W - (pts.length - 1) * (W / (n - 1)), Hh); g.closePath();
      const grd = g.createLinearGradient(0, 0, 0, Hh); grd.addColorStop(0, col.replace("rgb", "rgba").replace(")", ",.25)")); grd.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = grd; g.fill();
    };
    line(hist.ram, "rgb(255,174,66)"); line(hist.cpu, "rgb(47,228,255)");
  }
  const WMO = { 0: ["Sereno", "☀️"], 1: ["Quasi sereno", "🌤"], 2: ["Parzialmente nuvoloso", "⛅"], 3: ["Coperto", "☁️"], 45: ["Nebbia", "🌫"], 48: ["Nebbia", "🌫"],
    51: ["Pioviggine", "🌦"], 53: ["Pioviggine", "🌦"], 55: ["Pioviggine", "🌦"], 61: ["Pioggia debole", "🌧"], 63: ["Pioggia", "🌧"], 65: ["Pioggia forte", "🌧"],
    66: ["Pioggia gelata", "🌧"], 67: ["Pioggia gelata", "🌧"], 71: ["Neve debole", "🌨"], 73: ["Neve", "🌨"], 75: ["Neve forte", "❄️"], 77: ["Neve", "🌨"],
    80: ["Rovesci", "🌦"], 81: ["Rovesci", "🌧"], 82: ["Rovesci forti", "⛈"], 85: ["Neve", "🌨"], 86: ["Neve", "🌨"], 95: ["Temporale", "⛈"], 96: ["Temporale", "⛈"], 99: ["Temporale", "⛈"] };
  async function refreshWeather() {
    if (S.weather && Date.now() - S.weather.at < 15 * 60000 && S.weather.city === CFG.city) return S.weather;
    const geo = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(CFG.city || "Lecce")}&count=1&language=it`).then(r => r.json());
    const p = geo.results && geo.results[0]; if (!p) throw new Error("città");
    const w = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=5`).then(r => r.json());
    const cw = WMO[w.current.weather_code] || ["", "🌡"];
    S.weather = { at: Date.now(), city: CFG.city, place: p.name,
      now: { t: w.current.temperature_2m, desc: cw[0], ic: cw[1], wind: w.current.wind_speed_10m, hum: w.current.relative_humidity_2m },
      days: w.daily.time.map((d, i) => ({ d: GIORNI[new Date(d).getDay()].slice(0, 3), ic: (WMO[w.daily.weather_code[i]] || ["", "🌡"])[1], max: Math.round(w.daily.temperature_2m_max[i]), min: Math.round(w.daily.temperature_2m_min[i]) })) };
    renderWeather($("#wxCard"));
    const wp = $("#panel-weather"); if (wp) renderWeather(wp.querySelector(".p-body"));
    return S.weather;
  }
  function renderWeather(box) {
    const w = S.weather; if (!w || !box) return;
    const now = box.querySelector(".wx-now") || box.appendChild(Object.assign(document.createElement("div"), { className: "wx-now" }));
    const days = box.querySelector(".wx-days") || box.appendChild(Object.assign(document.createElement("div"), { className: "wx-days" }));
    now.innerHTML = `${w.now.ic} ${Math.round(w.now.t)}°<small>${esc(w.now.desc)} · vento ${Math.round(w.now.wind)} km/h · umidità ${w.now.hum}%</small>`;
    days.innerHTML = w.days.map(d => `<div>${d.d}<b>${d.ic}</b>${d.max}° / ${d.min}°</div>`).join("");
    const c = $("#wxCity"); if (c) c.textContent = (w.place || "").toUpperCase();
  }
  function wave() {
    const cv = $("#wave"), g = cv.getContext("2d"), data = new Uint8Array(512), react = $("#dashReactor");
    let lvl = 0;
    const loop = () => {
      requestAnimationFrame(loop);
      if (S.mode !== "dashboard" && S.mode !== "standby") return;
      const an = S.speaking && voiceAnalyser ? voiceAnalyser : micAnalyser;
      if (an) an.getByteTimeDomainData(data); else data.fill(128);
      let sum = 0; for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
      const fake = S.speaking && !curAudio;
      const target = fake ? 0.35 + Math.sin(performance.now() / 120) * 0.2 : Math.min(1, Math.sqrt(sum / data.length) * (S.speaking ? 5 : 3));
      lvl += (target - lvl) * 0.3;
      if (react) react.style.setProperty("--lvl", lvl.toFixed(3));
      if (window.FX) FX.level = S.speaking ? lvl : lvl * 0.4;
      if (S.mode !== "dashboard") return;
      g.clearRect(0, 0, cv.width, cv.height);
      const mid = cv.height / 2, col = S.speaking ? "47,228,255" : "61,255,158";
      for (const [w, a, k] of [[1, 0.25, 1.9], [2, 0.9, 1.6]]) {
        g.lineWidth = w; g.strokeStyle = `rgba(${col},${a})`; g.shadowColor = `rgb(${col})`; g.shadowBlur = 8;
        g.beginPath();
        for (let i = 0; i < data.length; i++) {
          const x = (i / (data.length - 1)) * cv.width;
          let v = (data[i] - 128) / 128;
          if (fake) v = Math.sin(i / 9 + performance.now() / 90) * 0.35 * Math.sin(i / data.length * Math.PI);
          const y = mid + v * mid * k * Math.sin((i / data.length) * Math.PI);
          i ? g.lineTo(x, y) : g.moveTo(x, y);
        }
        g.stroke();
      }
    };
    loop();
  }
  // flusso di «dati» decorativo nella colonna sinistra
  function ticker() {
    const el = $("#ticker"); if (!el) return;
    const words = ["NEURAL NET", "VOICE LINK", "OPTICS", "THERMAL", "SUBNET", "UPLINK", "CACHE", "VECTOR", "QUANTUM BUS", "HOLO GRID", "SENSOR ARRAY", "CORE TEMP"];
    setInterval(() => {
      if (S.mode !== "dashboard") return;
      const hex = () => Math.floor(Math.random() * 0xffff).toString(16).toUpperCase().padStart(4, "0");
      const line = `0x${hex()}${hex()}  ${words[Math.floor(Math.random() * words.length)].padEnd(12, " ")} ${(Math.random() * 99).toFixed(2).padStart(5, "0")}  ${Math.random() > 0.08 ? "OK" : "SYNC"}`;
      const d = document.createElement("div"); d.textContent = line; el.appendChild(d);
      while (el.children.length > 16) el.firstChild.remove();
    }, 420);
  }
  function markStatus(id, cls, txt) { const li = $("#" + id); if (!li) return; li.className = cls || ""; li.querySelector("b").textContent = txt; }
  function refreshStatus() {
    if (!isPro()) {
      markStatus("stVoice", "ok", "voce del sistema"); markStatus("stAI", "", "solo Pro"); markStatus("stMem", "", "solo Pro"); markStatus("stCam", "", "solo Pro");
      return;
    }
    markStatus("stVoice", CFG.has_elevenlabs ? "ok" : "warn", CFG.has_elevenlabs ? "ElevenLabs · " + (CFG.voice_name || "") : "voce del sistema");
    markStatus("stAI", CFG.has_gemini ? "ok" : "warn", CFG.has_gemini ? "Gemini attiva" : "chiave mancante");
    markStatus("stMem", "ok", S.memCount ? `${S.memCount} ricordi` : "vuota");
    if (CFG.presence === "no") markStatus("stCam", "", "disattivata");
  }
  function showSetup(on) {
    if (!isPro()) { $("#setupCard").hidden = true; return; }
    const miss = [];
    if (!CFG.has_elevenlabs) miss.push("la voce ElevenLabs");
    if (!CFG.has_gemini) miss.push("l'intelligenza Gemini (domande, riconoscimento oggetti, briefing)");
    $("#setupCard").hidden = !on || !miss.length || SECONDARY;
    $("#setupTxt").textContent = miss.length ? "Manca " + miss.join(" e ") + "." : "";
  }

  /* ---- promemoria e memoria sulla plancia ---- */
  let REM = [];
  async function refreshSide(what) {
    if (what === "all" || what === "reminders") {
      try { REM = (await api.get("/api/reminders")).items || []; } catch (_) { REM = REM || []; }
      renderRem(); const p = $("#panel-reminders"); if (p && p._refresh) p._refresh(); const c = $("#panel-clock"); if (c && c._refresh) c._refresh();
    }
    if ((what === "all" || what === "memory") && isPro()) {
      try { const m = (await api.get("/api/memory")).items || []; S.memCount = m.length; } catch (_) {}
      const p = $("#panel-memory"); if (p && p._refresh) p._refresh();
      refreshStatus();
    }
  }
  const fmtWhen = (ts) => {
    const d = new Date(ts * 1000), now = new Date(), left = ts * 1000 - Date.now();
    if (left < 3600e3) { const m = Math.max(0, Math.floor(left / 60000)), s = Math.max(0, Math.floor(left / 1000) % 60); return `${m}:${String(s).padStart(2, "0")}`; }
    const hm = d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
    const days = Math.round((new Date(d.toDateString()) - new Date(now.toDateString())) / 864e5);
    return days === 0 ? hm : days === 1 ? "dom " + hm : GIORNI[d.getDay()].slice(0, 3) + " " + hm;
  };
  function renderRem() {
    const ul = $("#remList"); if (!ul) return;
    ul.innerHTML = REM.length ? REM.slice(0, 5).map(r => `<li data-at="${r.at}"><b>${fmtWhen(r.at)}</b>${r.kind === "timer" ? "⏱ timer" : r.kind === "alarm" ? "⏰ sveglia" : esc(r.text)}</li>`).join("")
      : `<li class="muted">Nessun promemoria</li>`;
  }
  function renderRemCountdown() { $$("#remList li[data-at]").forEach(li => { const at = +li.dataset.at; if (at * 1000 - Date.now() < 3600e3) li.querySelector("b").textContent = fmtWhen(at); }); }

  /* ======================= AVVISI E PROMEMORIA ======================= */
  function showAlert({ icon = "🔔", title = "AVVISO", text = "", warn = false, sticky = 15000, actions = [] }) {
    const a = document.createElement("div"); a.className = "alert" + (warn ? " warn" : "");
    a.innerHTML = `<span class="ic">${icon}</span><b>${esc(title)}</b><p>${esc(text)}</p>` + (actions.length ? `<div class="btns">${actions.map((x, i) => `<button class="btn" data-i="${i}">${esc(x[0])}</button>`).join("")}</div>` : "");
    const close = () => { a.classList.add("out"); setTimeout(() => a.remove(), 420); };
    a.addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (b) { actions[+b.dataset.i][1](); } close(); });
    $("#alerts").prepend(a); while ($("#alerts").children.length > 4) $("#alerts").lastChild.remove();
    setTimeout(close, sticky);
    logLine(text, "al");
    return a;
  }
  async function onReminder(d) {
    const t = CFG.title || "signore";
    const kind = d.kind || "reminder";
    const say = kind === "timer" ? `${cap(t)}, il timer è scaduto.` : kind === "alarm" ? `${new Date().getHours() < 12 ? "Buongiorno" : "Ciao"}, ${t}. È ora di svegliarsi.`
      : `${cap(t)}, le ricordo: ${d.text}.` + (d.late ? " Era previsto qualche minuto fa." : "");
    showAlert({ icon: kind === "timer" ? "⏱" : kind === "alarm" ? "⏰" : "🔔", title: kind === "timer" ? "TIMER" : kind === "alarm" ? "SVEGLIA" : "PROMEMORIA",
      text: kind === "reminder" ? d.text : say, sticky: 60000 });
    bc({ t: "alert", icon: kind === "timer" ? "⏱" : kind === "alarm" ? "⏰" : "🔔", title: "PROMEMORIA", text: kind === "reminder" ? d.text : say });
    if (window.FX) FX.pulse("255,174,66", { n: 3, a: 0.45 });
    chime(kind === "alarm" ? 3 : kind === "timer" ? 2 : 1);
    await sleep(kind === "alarm" ? 2600 : 900);
    await speak(say);
    refreshSide("reminders");
  }
  async function onSysAlert(d) {
    const acts = d.confirm ? [["Chiudilo", () => command("sì")], ["Lascia stare", () => command("no")]] : [];
    showAlert({ icon: "⚠", title: "AVVISO DI SISTEMA", text: d.text, warn: true, sticky: d.confirm ? 60000 : 20000, actions: acts });
    bc({ t: "alert", icon: "⚠", title: "AVVISO DI SISTEMA", text: d.text, warn: true });
    $$(".reactor").forEach(r => r.classList.add("alert")); setTimeout(() => $$(".reactor").forEach(r => r.classList.remove("alert")), 6000);
    if (d.confirm) { await api.post("/api/confirm", { confirm: d.confirm }).catch(() => {}); }
    await speak(d.text);
    if (d.confirm) { S.awaitConfirm = true; S.followUntil = Date.now() + 30000; }
  }

  /* ======================= BRIEFING ======================= */
  async function showBriefing(b) {
    if (!b || !b.items) return;
    bc({ t: "briefing", b });
    const ov = $("#briefing"), box = $("#bfItems"), d = new Date();
    $("#bfDate").textContent = `${GIORNI[d.getDay()]} ${d.getDate()} ${MESI[d.getMonth()]} · ${d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}`.toUpperCase();
    box.innerHTML = b.items.filter(x => x.k !== "time").map(x => `<div class="bf-item ${x.k}"><b>${esc(x.title)}</b><p>${esc(x.text)}</p></div>`).join("");
    ov.hidden = false; whoosh(true); bfShown = Date.now();
    for (const el of $$(".bf-item", box)) { await sleep(450); el.classList.add("on"); blip(1500, 0.04, 0.05); }
  }
  let bfShown = 0;
  function closeBriefingLater() { const left = Math.max(3000, 12000 - (Date.now() - bfShown)); clearTimeout(closeBriefingLater.t); closeBriefingLater.t = setTimeout(closeBriefing, left); }
  function closeBriefing() { const ov = $("#briefing"); if (!ov.hidden) { ov.hidden = true; bc({ t: "briefing-close" }); } }

  /* ======================= VISIONE: scansione e riconoscimento ======================= */
  const SCAN = { stream: null, own: false, raf: 0, dets: [], pct: 0, closeT: 0, busy: false };
  const SCAN_LABEL = { identify: "RICONOSCIMENTO OGGETTO", read: "LETTURA TESTO", translate: "TRADUZIONE", describe: "ANALISI SCENA", ask: "ANALISI" };
  const SCAN_HINT = { identify: "Mostra l'oggetto al centro dell'inquadratura", read: "Avvicina il testo alla fotocamera", translate: "Avvicina il testo da tradurre", describe: "Analizzo l'ambiente…", ask: "Guardo…" };
  async function camStream(w = 1280, h = 720) {
    const base = { width: { ideal: w }, height: { ideal: h } };
    try { return await navigator.mediaDevices.getUserMedia({ video: CFG.camera_id ? { ...base, deviceId: { exact: CFG.camera_id } } : base }); }
    catch (e) { if (!CFG.camera_id) throw e; return await navigator.mediaDevices.getUserMedia({ video: base }); }
  }
  // mappa un riquadro del video (pixel del video) sullo schermo (object-fit: cover + specchio)
  function boxToScreen(v, b) {
    const W = innerWidth, Hh = innerHeight, vw = v.videoWidth || 1280, vh = v.videoHeight || 720, s = Math.max(W / vw, Hh / vh);
    const ox = (W - vw * s) / 2, oy = (Hh - vh * s) / 2;
    return { x: ox + (vw - b.x - b.w) * s, y: oy + b.y * s, w: b.w * s, h: b.h * s };
  }
  function drawBoxes(cv, v, dets, opts = {}) {
    const W = innerWidth, Hh = innerHeight;
    if (cv.width !== W || cv.height !== Hh) { cv.width = W; cv.height = Hh; }
    const g = cv.getContext("2d"); g.clearRect(0, 0, W, Hh);
    const t = performance.now() / 1000;
    dets.forEach((d, i) => {
      const r = boxToScreen(v, d.box); d.screen = r;
      const main = i === opts.main, col = main ? "255,174,66" : "47,228,255", L = Math.min(28, r.w / 4, r.h / 4);
      g.strokeStyle = `rgba(${col},.95)`; g.lineWidth = main ? 3 : 2; g.shadowColor = `rgb(${col})`; g.shadowBlur = 12;
      g.beginPath();
      for (const [x, y, dx, dy] of [[r.x, r.y, 1, 1], [r.x + r.w, r.y, -1, 1], [r.x, r.y + r.h, 1, -1], [r.x + r.w, r.y + r.h, -1, -1]]) {
        g.moveTo(x, y + dy * L); g.lineTo(x, y); g.lineTo(x + dx * L, y);
      }
      g.stroke(); g.shadowBlur = 0;
      g.fillStyle = `rgba(${col},.07)`; g.fillRect(r.x, r.y, r.w, r.h);
      if (main) { g.setLineDash([6, 8]); g.lineDashOffset = -t * 30; g.strokeStyle = `rgba(${col},.5)`; g.lineWidth = 1; g.strokeRect(r.x - 6, r.y - 6, r.w + 12, r.h + 12); g.setLineDash([]); }
      const label = `${d.it.toUpperCase()}  ${Math.round(d.score * 100)}%`;
      g.font = "600 13px Orbitron, sans-serif"; const tw = g.measureText(label).width + 16;
      const ly = r.y > 26 ? r.y - 26 : r.y + 4;
      g.fillStyle = `rgba(0,16,26,.8)`; g.fillRect(r.x, ly, tw, 22);
      g.fillStyle = `rgb(${col})`; g.fillRect(r.x, ly, 3, 22); g.fillText(label, r.x + 9, ly + 16);
    });
  }
  function mainDetection(v, dets) {
    if (!dets.length) return -1;
    const cx = (v.videoWidth || 1) / 2, cy = (v.videoHeight || 1) / 2;
    let best = -1, score = -1;
    dets.forEach((d, i) => {
      if (d.label === "person" && dets.length > 1) return;   // di solito la persona è chi regge l'oggetto
      const bx = d.box.x + d.box.w / 2, by = d.box.y + d.box.h / 2;
      const s = d.score * (1 - Math.hypot(bx - cx, by - cy) / Math.hypot(cx, cy) * 0.7) * Math.sqrt(d.box.w * d.box.h);
      if (s > score) { score = s; best = i; }
    });
    return best < 0 ? 0 : best;
  }
  function grabFrame(v, crop) {
    const vw = v.videoWidth, vh = v.videoHeight; if (!vw) return "";
    let sx = 0, sy = 0, sw = vw, sh = vh;
    if (crop) { const m = 0.25; sx = Math.max(0, crop.x - crop.w * m); sy = Math.max(0, crop.y - crop.h * m); sw = Math.min(vw - sx, crop.w * (1 + 2 * m)); sh = Math.min(vh - sy, crop.h * (1 + 2 * m)); }
    const k = Math.min(1, 1280 / Math.max(sw, sh)), c = document.createElement("canvas");
    c.width = Math.round(sw * k); c.height = Math.round(sh * k);
    c.getContext("2d").drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.86);
  }
  async function scan(mode = "identify", opts = {}) {
    if (SECONDARY) { toPrimary({ t: "cmd", text: "cos'è questo" }); return; }
    if (!isPro() || !hasVision()) { upsell("visione"); return; }
    if (S.scanning) return;
    S.scanning = true; S.lastActivity = Date.now();
    const ov = $("#scan"), v = $("#scanCam"), cv = $("#scanCanvas");
    ov.className = "overlay"; ov.hidden = false; $("#scanResult").hidden = true;
    $("#scanMode").textContent = SCAN_LABEL[mode] || SCAN_LABEL.identify; $("#scanHint").textContent = SCAN_HINT[mode] || "";
    setPct(0); whoosh(true); reactors("thinking", true);
    stopPresence();
    try {
      const holo = $("#cam").srcObject;
      if (holo) { SCAN.stream = holo; SCAN.own = false; } else { await sleep(150); SCAN.stream = await camStream(); SCAN.own = true; }
      v.srcObject = SCAN.stream; await v.play();
    } catch (e) {
      reactors("thinking", false); closeScan();
      speak("Non riesco ad accendere la fotocamera: forse la sta usando un'altra app."); return;
    }
    // riconoscimento locale continuo (riquadri sul video) mentre analizzo
    let detOn = true;
    const loop = async () => {
      if (!detOn || !S.scanning) return;
      const t = performance.now();
      try { if (!SCAN.busy) { SCAN.busy = true; SCAN.dets = await Vision.detectObjects(v); SCAN.busy = false; } } catch (_) { SCAN.busy = false; }
      drawBoxes(cv, v, SCAN.dets, { main: mainDetection(v, SCAN.dets) });
      SCAN.raf = setTimeout(loop, Math.max(90, (performance.now() - t) * 2));   // su PC lenti rallenta da solo
    };
    Vision.objects().then(loop).catch(() => {});
    const t0 = performance.now(), dur = opts.crop ? 500 : 1400;
    while (performance.now() - t0 < dur) { setPct(Math.round(55 * (performance.now() - t0) / dur)); await sleep(60); if (!S.scanning) return; }
    const main = mainDetection(v, SCAN.dets);
    const image = grabFrame(v, opts.crop || null);
    blip(2400, 0.1, 0.12); window.FX && FX.pulse("47,228,255", { n: 1 });
    ov.classList.add("frozen"); v.pause(); detOn = false;
    $("#scanHint").textContent = "ANALISI IN CORSO…";
    let pct = 55; const pt = setInterval(() => { pct = Math.min(95, pct + (95 - pct) * 0.08); setPct(Math.round(pct)); }, 120);
    let res;
    if (CFG.has_gemini && image) {
      try { res = await api.post("/api/vision", { image, mode }); } catch (e) { res = { say: "L'analisi non è riuscita: " + e.message, name: "", details: [] }; }
      if (res.error && SCAN.dets.length) res = localGuess(main, res.error);
    } else res = localGuess(main);
    clearInterval(pt); setPct(100); reactors("thinking", false);
    if (!S.scanning) return;
    ov.classList.add("done"); $("#scanHint").textContent = "";
    showScanResult(res, mode);
    await speak(res.say || "Fatto.");
    S.followUntil = Date.now() + 10000;
    clearTimeout(SCAN.closeT); SCAN.closeT = setTimeout(() => { if (S.scanning && !S.speaking) closeScan(); }, 30000);
  }
  function localGuess(i, why) {
    const d = SCAN.dets[i];
    const t = CFG.title || "signore";
    if (!d) return { name: "Nessun oggetto", category: "", confidence: 0, details: [], say: why || `Non riconosco nulla di preciso, ${t}. Provi ad avvicinare l'oggetto.` };
    const others = SCAN.dets.filter((_, k) => k !== i).map(x => x.it);
    return { name: cap(d.it), category: "riconoscimento locale", confidence: Math.round(d.score * 100),
      details: [`Affidabilità ${Math.round(d.score * 100)}%`].concat(others.length ? [`Vedo anche: ${[...new Set(others)].join(", ")}`] : []),
      say: `Direi che è: ${d.it}.` + (CFG.has_gemini ? "" : ` Per un'analisi dettagliata mi serve la chiave Gemini nelle impostazioni, ${t}.`) };
  }
  function setPct(p) { $("#scanPct").textContent = p + "%"; }
  function showScanResult(r, mode) {
    $("#srCat").textContent = (r.category || SCAN_LABEL[mode] || "").toString();
    $("#srName").textContent = r.name || (mode === "read" ? "Testo" : mode === "translate" ? "Traduzione" : "Risultato");
    const conf = Math.max(0, Math.min(100, Number(r.confidence) || 0));
    $("#srConfBar").style.width = conf + "%"; $("#srConf").textContent = conf ? conf + "%" : "";
    $(".sr-conf").style.display = conf ? "" : "none";
    $("#srDetails").innerHTML = (r.details || []).map((d, i) => `<li style="animation-delay:${0.15 * i}s">${esc(d)}</li>`).join("");
    const tx = $("#srText"); tx.hidden = !r.text; tx.textContent = r.text || "";
    $("#scanResult").hidden = false;
    bc({ t: "alert", icon: "◎", title: "SCANSIONE", text: (r.name ? r.name + " — " : "") + (r.say || "") });
  }
  function closeScan() {
    if (!S.scanning && $("#scan").hidden) return;
    S.scanning = false; clearTimeout(SCAN.raf); clearTimeout(SCAN.closeT);
    const v = $("#scanCam"); v.pause(); v.srcObject = null;
    if (SCAN.own && SCAN.stream) SCAN.stream.getTracks().forEach(t => t.stop());
    SCAN.stream = null; SCAN.own = false; SCAN.dets = [];
    $("#scan").hidden = true; reactors("thinking", false);
    if (S.mode !== "holodesk") setTimeout(startPresence, 500);
  }

  /* ---- scanner continuo nell'holodesk ---- */
  const LIVE = { on: false, t: 0, dets: [], busy: false };
  function setScanner(on) {
    if (SECONDARY || LIVE.on === on) return;
    if (on && (!isPro() || !hasVision())) { upsell("visione"); return; }
    if (on && S.mode !== "holodesk") { enterHolodesk(() => setScanner(true)); return; }
    LIVE.on = S.scannerOn = on;
    document.body.classList.toggle("scanner-on", on);
    $$('.dock button[data-act="scanner"]').forEach(b => b.classList.toggle("active", on));
    const cv = $("#scanLayer"); cv.getContext("2d").clearRect(0, 0, cv.width, cv.height);
    if (on) { Vision.objects().then(liveLoop).catch(() => toast("Modello degli oggetti non disponibile", true)); }
  }
  async function liveLoop() {
    if (!LIVE.on || S.mode !== "holodesk") { LIVE.on = S.scannerOn = false; document.body.classList.remove("scanner-on"); return; }
    const v = $("#cam"), t = performance.now();
    try { if (v.videoWidth && !S.scanning) { LIVE.dets = await Vision.detectObjects(v); drawBoxes($("#scanLayer"), v, LIVE.dets, { main: -1 }); } } catch (_) {}
    LIVE.t = setTimeout(liveLoop, Math.max(130, (performance.now() - t) * 2.5));
  }
  function liveHit(x, y) { return LIVE.on ? LIVE.dets.find(d => d.screen && x >= d.screen.x && x <= d.screen.x + d.screen.w && y >= d.screen.y && y <= d.screen.y + d.screen.h) : null; }

  /* ======================= PRESENZA: si sveglia quando ti siedi ======================= */
  const PR = { stream: null, video: null, timer: 0, faceSince: 0, lastFace: 0, armed: true, busy: false, starting: false };
  async function startPresence() {
    if (SECONDARY || !isPro() || !hasVision() || !$("#guide").hidden || CFG.presence === "no" || PR.stream || PR.starting || S.mode === "holodesk" || S.scanning || pick || !$("#settings").hidden) return;
    PR.starting = true;
    try {
      const base = { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 10 } };
      let s;
      try { s = await navigator.mediaDevices.getUserMedia({ video: CFG.camera_id ? { ...base, deviceId: { exact: CFG.camera_id } } : base }); }
      catch (e) { if (!CFG.camera_id) throw e; s = await navigator.mediaDevices.getUserMedia({ video: base }); }
      if (S.mode === "holodesk" || S.scanning || pick) { s.getTracks().forEach(t => t.stop()); return; }
      PR.stream = s;
      PR.video = PR.video || Object.assign(document.createElement("video"), { muted: true, playsInline: true });
      PR.video.srcObject = s; await PR.video.play();
      await Vision.faces();
      clearInterval(PR.timer); PR.timer = setInterval(presenceTick, 500);
      markStatus("stCam", "ok", "attiva");
    } catch (e) { console.warn("presenza", e); markStatus("stCam", "warn", "fotocamera occupata"); }
    finally { PR.starting = false; }
  }
  function stopPresence() {
    clearInterval(PR.timer); PR.timer = 0;
    if (PR.stream) PR.stream.getTracks().forEach(t => t.stop());
    PR.stream = null; if (PR.video) PR.video.srcObject = null;
    if (CFG.presence !== "no") markStatus("stCam", "", "in pausa");
  }
  async function presenceTick() {
    if (PR.busy || !PR.video) return;
    PR.busy = true;
    let faces = [];
    try { faces = await Vision.detectFaces(PR.video); } catch (_) {}
    PR.busy = false;
    const now = Date.now();
    if (faces.length) {
      if (!PR.faceSince) PR.faceSince = now;
      PR.lastFace = now;
      if (S.mode === "standby" && PR.armed && !S.waking && now - PR.faceSince > 1500) { PR.armed = false; wake(); }
    } else {
      PR.faceSince = 0;
      if (!PR.armed && now - PR.lastFace > 60000) PR.armed = true;   // si è allontanato: al ritorno lo saluto
      if (S.mode === "dashboard" && PR.lastFace && now - PR.lastFace > 10 * 60000 && now - S.lastActivity > 10 * 60000 && !S.speaking && !S.convo && $("#settings").hidden) {
        goStandby(false); PR.armed = true;
      }
    }
  }

  /* ======================= HOLODESK: pannelli ======================= */
  const PANELS_OPEN = {};
  let zTop = 10, cascade = 0;
  const ICONS = {
    apps: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    files: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
    notes: '<path d="M5 3h10l4 4v14H5z"/><path d="M8 11h8M8 15h8M8 7h5"/>',
    system: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
    weather: '<path d="M7 18a4 4 0 0 1 0-8 5 5 0 0 1 9.6-1.5A3.5 3.5 0 1 1 17 18z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    mouse: '<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 7v4"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    exit: '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
    reminders: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
    memory: '<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1z"/><path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/>',
    scanner: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><circle cx="12" cy="12" r="3.5"/><path d="M12 6v2M12 16v2M6 12h2M16 12h2"/>',
  };
  const DOCK = [["apps", "App"], ["files", "File"], ["web", "Web"], ["notes", "Note"], ["reminders", "Promemoria"], ["memory", "Memoria"],
    ["system", "Sistema"], ["music", "Musica"], ["weather", "Meteo"], ["clock", "Orologio"], ["camera", "Foto"], ["scanner", "Scanner"],
    ["mouse", "Mouse"], ["mic", "Parla"], ["exit", "Plancia"]];
  const DOCK_ACTS = ["mouse", "mic", "exit", "scanner"];
  function buildDock() {
    $("#dock").innerHTML = DOCK.map(([k, l]) => `<button data-${DOCK_ACTS.includes(k) ? "act" : "panel"}="${k}" data-label="${l}"><svg viewBox="0 0 24 24">${ICONS[k]}</svg></button>`).join("");
    $("#dock").addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.panel) togglePanel(b.dataset.panel);
      else if (b.dataset.act === "mouse") { setMouseMode(!S.mouseMode); }
      else if (b.dataset.act === "mic") listenNow();
      else if (b.dataset.act === "scanner") setScanner(!LIVE.on);
      else if (b.dataset.act === "exit") { setMouseMode(false); setScanner(false); setMode("dashboard"); }
    });
  }
  const TITLES = { apps: "APPLICAZIONI", files: "FILE", web: "WEB", notes: "NOTE", system: "SISTEMA", music: "MUSICA", weather: "METEO", clock: "OROLOGIO", camera: "FOTO", reminders: "PROMEMORIA", memory: "MEMORIA" };
  const SIZES = { apps: [560, 520], files: [520, 520], web: [460, 330], notes: [380, 360], system: [380, 280], music: [380, 250], weather: [420, 230], clock: [400, 320], camera: [440, 400], reminders: [440, 460], memory: [440, 460] };
  function togglePanel(k) { if (PANELS_OPEN[k]) closePanel(PANELS_OPEN[k]); else openPanel(k); }
  function openPanel(k, opts = {}) {
    if (!TITLES[k]) return;
    let p = PANELS_OPEN[k];
    if (p) { p.style.zIndex = ++zTop; p.classList.add("drop"); setTimeout(() => p.classList.remove("drop"), 500); if (opts.query && p._search) p._search(opts.query); return p; }
    const [w, h] = SIZES[k];
    p = document.createElement("div"); p.className = "panel"; p.id = "panel-" + k; p.dataset.kind = k;
    const W = innerWidth, Hh = innerHeight, n = cascade++ % 6;
    p.style.cssText = `width:${w}px;height:${h}px;left:${Math.max(10, W / 2 - w / 2 - 200 + n * 80)}px;top:${Math.max(60, Hh / 2 - h / 2 - 80 + n * 36)}px;z-index:${++zTop}`;
    p.innerHTML = `<div class="p-head">${TITLES[k]}<button class="p-x" title="Chiudi">✕</button></div><div class="p-body"></div>`;
    p.querySelector(".p-x").addEventListener("click", () => closePanel(p));
    $("#panels").appendChild(p); PANELS_OPEN[k] = p;
    BUILD[k](p.querySelector(".p-body"), p, opts);
    $$(`.dock button[data-panel="${k}"]`).forEach(b => b.classList.add("active"));
    blip(1600, 0.05, 0.08); whoosh(true);
    return p;
  }
  function closePanel(p) {
    if (!p || p.classList.contains("closing")) return;
    p.classList.add("closing"); p._close && p._close();
    delete PANELS_OPEN[p.dataset.kind];
    $$(`.dock button[data-panel="${p.dataset.kind}"]`).forEach(b => b.classList.remove("active"));
    setTimeout(() => p.remove(), 260); blip(700, 0.05, 0.1);
  }
  function closeAllPanels() { Object.values(PANELS_OPEN).forEach(closePanel); }
  const hue = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${(h % 160) + 170} 90% 60%)`; };
  async function openTarget(body, label) {
    try { const r = await api.post("/api/open", body); if (r.say) toast(r.say); else toast("Apro " + label); }
    catch (e) { toast(e.message, true); }
  }

  const BUILD = {
    apps(b) {
      b.innerHTML = `<div class="letters"></div><div class="scroll"><div class="tile-grid"><p class="muted">Carico le applicazioni…</p></div></div>`;
      const grid = $(".tile-grid", b), letters = $(".letters", b);
      let all = [], filter = "";
      const render = () => {
        const items = filter ? all.filter(a => filter === "#" ? !/^[a-z]/i.test(a.name) : a.name.toUpperCase().startsWith(filter)) : all;
        grid.innerHTML = items.length ? "" : `<p class="muted">Nessuna app</p>`;
        for (const a of items.slice(0, 300)) {
          const t = document.createElement("button"); t.className = "tile";
          t.innerHTML = `<i style="--c:${hue(a.name)}">${esc(a.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 1).toUpperCase() || "•")}</i>${esc(a.name)}`;
          t.addEventListener("click", () => openTarget({ app_id: a.id }, a.name));
          grid.appendChild(t);
        }
        $(".scroll", b).scrollTop = 0;
      };
      api.get("/api/apps").then(r => {
        all = r.items || [];
        const set = new Set(all.map(a => /^[a-z]/i.test(a.name) ? a.name[0].toUpperCase() : "#"));
        letters.innerHTML = `<button class="letter on" data-l="">Tutte</button>` + [...set].sort().map(l => `<button class="letter" data-l="${l}">${l}</button>`).join("");
        letters.addEventListener("click", e => { const l = e.target.closest(".letter"); if (!l) return; filter = l.dataset.l; $$(".letter", letters).forEach(x => x.classList.toggle("on", x === l)); render(); });
        render();
      }).catch(e => { grid.innerHTML = `<p class="muted">${esc(e.message)}</p>`; });
    },
    files(b, p, opts) {
      b.innerHTML = `<div class="btns quick"></div><div class="crumbs"></div><div class="scroll list"></div>`;
      const quick = $(".quick", b), crumbs = $(".crumbs", b), list = $(".list", b);
      [["Desktop", "desktop"], ["Documenti", "documenti"], ["Download", "download"], ["Immagini", "immagini"], ["Musica", "musica"], ["Video", "video"]].forEach(([l, k]) => {
        const bt = document.createElement("button"); bt.className = "btn"; bt.textContent = l; bt.onclick = () => load(k); quick.appendChild(bt);
      });
      const ICON = (it) => it.dir ? "📁" : /\.(jpe?g|png|gif|webp|bmp)$/i.test(it.name) ? "" : /\.(mp4|mkv|avi|mov)$/i.test(it.name) ? "🎬" : /\.(mp3|wav|flac|m4a)$/i.test(it.name) ? "🎵" : /\.pdf$/i.test(it.name) ? "📕" : /\.(docx?|odt|txt|rtf)$/i.test(it.name) ? "📝" : /\.(xlsx?|csv)$/i.test(it.name) ? "📊" : /\.(exe|lnk|msi)$/i.test(it.name) ? "⚙️" : "📄";
      const size = (n) => n > 1e9 ? (n / 1e9).toFixed(1) + " GB" : n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : n > 1e3 ? Math.round(n / 1e3) + " KB" : n + " B";
      const rows = (items) => {
        list.innerHTML = items.length ? "" : `<p class="muted">Cartella vuota</p>`;
        for (const it of items.slice(0, 150)) {
          const r = document.createElement("button"); r.className = "row-item";
          const img = !it.dir && /\.(jpe?g|png|gif|webp|bmp)$/i.test(it.name) && it.size < 15e6;
          r.innerHTML = `<span class="ic">${img ? `<img loading="lazy" src="/api/image?path=${encodeURIComponent(it.path)}">` : ICON(it)}</span><span class="nm">${esc(it.name)}</span><small>${it.dir ? "" : size(it.size)}</small>`;
          r.onclick = () => it.dir ? load(it.path) : openTarget({ path: it.path }, it.name);
          list.appendChild(r);
        }
        list.scrollTop = 0;
      };
      const load = async (path) => {
        list.innerHTML = `<p class="muted">…</p>`;
        try {
          const d = await api.get("/api/files?path=" + encodeURIComponent(path || ""));
          crumbs.innerHTML = "";
          if (d.parent) { const up = document.createElement("button"); up.className = "btn"; up.textContent = "⬆ Su"; up.onclick = () => load(d.parent); crumbs.appendChild(up); }
          const op = document.createElement("button"); op.className = "btn"; op.textContent = "Apri in Esplora"; op.onclick = () => openTarget({ path: d.path }, d.name); crumbs.appendChild(op);
          crumbs.appendChild(Object.assign(document.createElement("span"), { textContent: d.path }));
          rows(d.items);
        } catch (e) { list.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
      };
      p._search = async (q) => {
        crumbs.textContent = "Cerco «" + q + "»…"; list.innerHTML = "";
        try { const r = await api.get("/api/find?q=" + encodeURIComponent(q)); crumbs.textContent = `Risultati per «${q}»`; rows(r.items); }
        catch (e) { crumbs.textContent = e.message; }
      };
      opts && opts.query ? p._search(opts.query) : load("desktop");
    },
    web(b) {
      b.innerHTML = `<div class="scroll"><div class="tile-grid"></div></div><p class="muted">Di' «cerca … su Google» o «apri …»</p>`;
      const g = $(".tile-grid", b);
      for (const [name, url] of (CFG.favorites || [])) {
        const t = document.createElement("button"); t.className = "tile";
        t.innerHTML = `<i style="--c:${hue(name)}">${esc(name[0] || "•")}</i>${esc(name)}`;
        t.onclick = () => openTarget({ url }, name); g.appendChild(t);
      }
    },
    notes(b) {
      let saved = ""; try { saved = localStorage.getItem("aria-notes") || ""; } catch (_) {}
      b.innerHTML = `<textarea class="notes" placeholder="Scrivi qui le tue note…"></textarea>`;
      const ta = $("textarea", b); ta.value = saved;
      ta.addEventListener("input", () => { try { localStorage.setItem("aria-notes", ta.value); } catch (_) {} });
    },
    system(b, p) {
      p.id = "sysPanel";
      b.innerHTML = ["CPU", "RAM", "DISCO"].map(l => `<div class="stat-row"><span>${l}</span><div class="bar"><i></i></div><b>--</b></div>`).join("") + `<p class="muted"></p>`;
      p._update = (s) => {
        const rows = $$(".stat-row", b);
        [s.cpu, s.ram, s.disk].forEach((v, i) => { rows[i].querySelector("i").style.width = (v || 0) + "%"; rows[i].querySelector("b").textContent = v == null ? "--" : v + "%"; });
        $("p", b).textContent = `Mani: ${hasHands() && Hands.ready ? Math.round(Hands.fps) + " fps" : "—"} · Voce: ${CFG.has_elevenlabs ? "ElevenLabs " + (CFG.voice_name || "") : "Windows"}` + (s.battery ? ` · Batteria ${s.battery.pct}%` : "");
      };
      p._update(lastStats);
    },
    music(b) {
      b.innerHTML = `<div class="btns"><button class="btn big" data-m="prev">⏮</button><button class="btn big" data-m="playpause">⏯</button><button class="btn big" data-m="next">⏭</button></div>
        <div class="btns"><button class="btn" data-m="voldown">🔉 −</button><button class="btn" data-m="mute">🔇</button><button class="btn" data-m="volup">🔊 +</button><button class="btn" data-open="spotify">Apri Spotify</button></div>
        <p class="muted">Comanda la musica di qualsiasi app (Spotify, YouTube…)</p>`;
      b.addEventListener("click", (e) => {
        const t = e.target.closest("button"); if (!t) return;
        if (t.dataset.m) { const n = /vol/.test(t.dataset.m) ? 3 : 1; for (let i = 0; i < n; i++) api.post("/api/media", { cmd: t.dataset.m }); }
        if (t.dataset.open) openTarget({ target: t.dataset.open }, "Spotify");
      });
    },
    weather(b) {
      b.innerHTML = `<div class="wx-now">Carico…</div><div class="wx-days"></div>`;
      refreshWeather().then(() => renderWeather(b)).catch(() => { $(".wx-now", b).textContent = "Meteo non disponibile"; });
      if (S.weather) renderWeather(b);
    },
    clock(b, p) {
      b.innerHTML = `<div class="big-num" id="bigClock"></div><div class="muted" id="timerLeft">Nessun timer attivo</div>
        <div class="btns">${[1, 5, 10, 25].map(m => `<button class="btn" data-t="${m}">${m} min</button>`).join("")}<button class="btn" data-t="0">Stop</button></div>`;
      clock();
      const tick = () => {
        const t = REM.find(r => r.kind === "timer"), el = $("#timerLeft", b); if (!el) return;
        el.textContent = t ? "Timer: " + fmtWhen(t.at) : "Nessun timer attivo";
      };
      const iv = setInterval(tick, 500); tick();
      p._refresh = tick; p._close = () => clearInterval(iv);
      b.addEventListener("click", async (e) => {
        const t = e.target.closest("[data-t]"); if (!t) return;
        const m = Number(t.dataset.t);
        if (m) { await api.post("/api/reminders", { in_seconds: m * 60, kind: "timer", text: "il timer è scaduto" }).catch(() => {}); toast(`Timer di ${m} minuti avviato`); }
        else { for (const r of REM.filter(r => r.kind === "timer")) await api.post("/api/reminders", { delete: r.id }).catch(() => {}); toast("Timer fermato"); }
        refreshSide("reminders");
      });
    },
    reminders(b, p) {
      b.innerHTML = `<div class="p-input"><input placeholder="es. tra 20 minuti chiamare Marco · domani alle 9 dentista"><button class="btn">＋</button></div>
        <div class="btns">${[1, 5, 10, 25].map(m => `<button class="btn" data-t="${m}">⏱ ${m} min</button>`).join("")}</div><div class="scroll list"></div>`;
      const list = $(".list", b), inp = $("input", b);
      p._refresh = () => {
        list.innerHTML = REM.length ? "" : `<p class="muted">Nessun promemoria. Prova: «Aria, ricordami tra 10 minuti di…»</p>`;
        for (const r of REM) {
          const row = document.createElement("div"); row.className = "row-item";
          row.innerHTML = `<span class="ic">${r.kind === "timer" ? "⏱" : r.kind === "alarm" ? "⏰" : "🔔"}</span><span class="nm"><b style="color:var(--or)">${fmtWhen(r.at)}</b> · ${esc(r.kind === "reminder" ? r.text : r.kind === "timer" ? "Timer" : "Sveglia")}</span><button class="del" title="Elimina">✕</button>`;
          $(".del", row).onclick = async () => { await api.post("/api/reminders", { delete: r.id }).catch(() => {}); refreshSide("reminders"); };
          list.appendChild(row);
        }
      };
      const add = () => { const v = inp.value.trim(); if (!v) return; inp.value = ""; command(/^(ricordami|timer|sveglia|svegliami)/i.test(v) ? v : "ricordami " + v); };
      $(".p-input .btn", b).onclick = add; inp.addEventListener("keydown", e => { if (e.key === "Enter") { e.stopPropagation(); add(); } });
      b.addEventListener("click", async (e) => { const t = e.target.closest("[data-t]"); if (!t) return; await api.post("/api/reminders", { in_seconds: +t.dataset.t * 60, kind: "timer", text: "il timer è scaduto" }).catch(() => {}); toast(`Timer di ${t.dataset.t} minuti avviato`); refreshSide("reminders"); });
      p._refresh();
    },
    memory(b, p) {
      b.innerHTML = `<div class="p-input"><input placeholder="Cosa devo ricordare? (es. il mio colore preferito è il blu)"><button class="btn">＋</button></div><div class="scroll list"></div>`;
      const list = $(".list", b), inp = $("input", b);
      p._refresh = async () => {
        let items = []; try { items = (await api.get("/api/memory")).items || []; } catch (_) {}
        S.memCount = items.length;
        list.innerHTML = items.length ? "" : `<p class="muted">Memoria vuota. Prova: «Aria, ricordati che…»</p>`;
        for (const m of items.slice().reverse()) {
          const row = document.createElement("div"); row.className = "row-item";
          row.innerHTML = `<span class="ic">🧠</span><span class="nm" title="${esc(m.text)}">${esc(m.text)}</span><button class="del" title="Dimentica">✕</button>`;
          $(".del", row).onclick = async () => { await api.post("/api/memory", { delete: m.id }).catch(() => {}); p._refresh(); refreshStatus(); };
          list.appendChild(row);
        }
      };
      const add = async () => { const v = inp.value.trim(); if (!v) return; inp.value = ""; await api.post("/api/memory", { text: v }).catch(() => {}); toast("Memorizzato"); p._refresh(); };
      $(".p-input .btn", b).onclick = add; inp.addEventListener("keydown", e => { if (e.key === "Enter") { e.stopPropagation(); add(); } });
      p._refresh();
    },
    camera(b) {
      b.innerHTML = `<div class="btns"><button class="btn" data-c="shot">📸 Scatta (3 s)</button><button class="btn" data-c="save" disabled>💾 Salva</button></div><div class="scroll"><p class="muted">Scatta una foto con la webcam</p></div>`;
      let url = "";
      b.addEventListener("click", async (e) => {
        const t = e.target.closest("[data-c]"); if (!t) return;
        if (t.dataset.c === "shot") {
          for (const n of [3, 2, 1]) { toast(String(n)); blip(1000, 0.06); await sleep(800); }
          const v = $("#cam"), c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
          const g = c.getContext("2d"); g.translate(c.width, 0); g.scale(-1, 1); g.drawImage(v, 0, 0);
          url = c.toDataURL("image/jpeg", 0.92); blip(2400, 0.12, 0.15);
          $(".scroll", b).innerHTML = `<img class="snap" src="${url}">`; $("[data-c=save]", b).disabled = false;
        } else if (url) {
          const a = document.createElement("a"); a.href = url; a.download = `aria-foto-${Date.now()}.jpg`; a.click(); toast("Foto salvata in Download");
        }
      });
    },
  };

  /* ======================= HOLODESK: le mani ======================= */
  const P = {};            // puntatori attivi: mani (L, R, L2…) e mouse (M)
  let mouseSend = 0, fistSince = 0, lastHandsAt = 0;
  async function startHolodesk() {
    $("#holoHelp").classList.remove("gone"); setTimeout(() => $("#holoHelp").classList.add("gone"), 12000);
    $("#handInfo").textContent = "Avvio fotocamera…";
    try {
      await Hands.start($("#cam"), onHands, (s) => { if (s) $("#handInfo").textContent = s; }, CFG.camera_id || "");
      $("#handInfo").textContent = "Mostra le mani alla fotocamera";
    } catch (e) {
      console.error(e);
      $("#handInfo").textContent = /Permission|NotAllowed/i.test(e.name + e.message) ? "Permesso fotocamera negato" : (/NotFound|Device/i.test(e.name) ? "Nessuna fotocamera trovata" : "Tracciamento mani non disponibile (serve internet al primo avvio)");
      toast($("#handInfo").textContent + " — puoi usare il mouse", true);
    }
  }
  function stopHolodesk() {
    setScanner(false); closeScan();
    Hands.stop();
    for (const id of Object.keys(P)) endPointer(id, true);
    const sk = $("#skeleton"); sk.getContext("2d").clearRect(0, 0, sk.width, sk.height);
  }
  function onHands(hands) {
    if (S.mode !== "holodesk") return;
    Hands.draw($("#skeleton"), hands);
    const now = performance.now();
    if (hands.length) lastHandsAt = now;
    $("#handInfo").textContent = hands.length ? `${hands.length === 1 ? "1 mano" : hands.length + " mani"} · ${Math.round(Hands.fps)} fps` : "Mostra le mani alla fotocamera";
    if (S.mouseMode) { mouseModeFrame(hands, now); return; }
    for (const h of hands) { if (h.gesture) onGesture(h.gesture, h); if (h.swipe) onSwipe(h.swipe); }
    const seen = new Set();
    for (const h of hands) { seen.add(h.id); updatePointer(h.id, h.x, h.y, h.pinch, h.pinchAmount); }
    for (const id of Object.keys(P)) if (id !== "M" && !seen.has(id)) endPointer(id, true);
  }

  function cursorEl(id) {
    let c = $("#cur-" + id);
    if (!c) { c = document.createElement("div"); c.className = "hc"; c.id = "cur-" + id; c.innerHTML = '<div class="ring"></div>'; $("#cursors").appendChild(c); }
    return c;
  }
  const TAPPABLE = "button:not([disabled]), [data-tap]";
  function hit(x, y) { const el = document.elementFromPoint(x, y); return el; }

  function updatePointer(id, x, y, pinch, amount = 0) {
    const isMouse = id === "M";
    let p = P[id];
    if (!p) p = P[id] = { id, x, y, pinch: false, mode: "none" };
    p.x = x; p.y = y;
    if (!isMouse) {
      const c = cursorEl(id); c.style.left = x + "px"; c.style.top = y + "px"; c.classList.toggle("pinch", pinch);
      c.querySelector(".ring").style.setProperty("--p", (amount * 300) + "deg");
    }
    const el = hit(x, y);
    // evidenziazione (solo mani: col mouse ci pensa :hover)
    if (!isMouse) {
      const tap = el && el.closest(TAPPABLE);
      if (p.hl !== tap) { p.hl && p.hl.classList.remove("hl"); tap && tap.classList.add("hl"); p.hl = tap; }
    }
    const pan = el && el.closest(".panel");
    if (p.hoverPanel !== pan) { p.hoverPanel && p.hoverPanel.classList.remove("hover"); pan && pan.classList.add("hover"); p.hoverPanel = pan; }

    if (pinch && !p.pinch) pinchStart(p, el, isMouse);
    else if (pinch && p.pinch) pinchMove(p);
    else if (!pinch && p.pinch) pinchEnd(p, false);
    p.pinch = pinch;
  }
  function endPointer(id, lost) {
    const p = P[id]; if (!p) return;
    if (p.pinch) pinchEnd(p, lost);
    p.hl && p.hl.classList.remove("hl"); p.hoverPanel && p.hoverPanel.classList.remove("hover");
    const c = $("#cur-" + id); c && c.remove();
    delete P[id];
  }
  function pinchStart(p, el, isMouse) {
    p.sx = p.x; p.sy = p.y; p.st = performance.now();
    if (LIVE.on && !(el && el.closest(".panel, .dock, button"))) {
      const d = liveHit(p.x, p.y);
      if (d) { p.mode = "none"; blip(2200, 0.08, 0.08); scan("identify", { crop: d.box }); return; }
    }
    p.tapEl = !isMouse && el ? el.closest(TAPPABLE) : null;
    p.panel = el ? el.closest(".panel") : null;
    p.scrollEl = el ? el.closest(".scroll") : null;
    p.onHead = !!(el && el.closest(".p-head"));
    p.mode = "pending";
    if (p.tapEl) p.tapEl.classList.add("pressed");
    if (p.panel) {
      const other = Object.values(P).find(o => o !== p && o.panel === p.panel && (o.mode === "drag" || o.mode === "pending"));
      if (other) beginResize(p, other);
    }
  }
  function beginDrag(p) {
    p.mode = "drag"; p.tapEl && p.tapEl.classList.remove("pressed");
    const pan = p.panel; pan.classList.add("grab"); pan.classList.remove("drop"); pan.style.zIndex = ++zTop;
    p.ox = p.x - pan.offsetLeft; p.oy = p.y - pan.offsetTop;
    $("#trash").classList.add("show");
  }
  function beginResize(p, other) {
    if (other.mode !== "drag") beginDrag(other);
    p.mode = "resize"; p.partner = other; p.tapEl && p.tapEl.classList.remove("pressed"); other.tapEl && other.tapEl.classList.remove("pressed");
    const pan = p.panel;
    p.d0 = Math.max(40, Math.hypot(p.x - other.x, p.y - other.y)); p.w0 = pan.offsetWidth; p.h0 = pan.offsetHeight;
    pan.classList.add("grab");
  }
  function overTrash(x, y) { const r = $("#trash").getBoundingClientRect(); return x > r.left - 30 && x < r.right + 30 && y > r.top - 30 && y < r.bottom + 30; }
  function pinchMove(p) {
    const dx = p.x - p.sx, dy = p.y - p.sy, moved = Math.hypot(dx, dy);
    if (p.mode === "pending" && moved > 24) {
      if (p.scrollEl && !p.onHead && Math.abs(dy) > Math.abs(dx) * 1.2) {
        p.mode = "scroll"; p.scroll0 = p.scrollEl.scrollTop; p.tapEl && p.tapEl.classList.remove("pressed");
      } else if (p.panel) beginDrag(p);
      else { p.mode = "none"; p.tapEl && p.tapEl.classList.remove("pressed"); }
    }
    if (p.mode === "scroll") p.scrollEl.scrollTop = p.scroll0 - dy * 1.6;
    if (p.mode === "drag") {
      const resizer = Object.values(P).find(o => o.mode === "resize" && o.partner === p);
      if (resizer) return applyResize(resizer);
      const pan = p.panel, W = innerWidth, Hh = innerHeight;
      pan.style.left = Math.max(-pan.offsetWidth + 80, Math.min(W - 80, p.x - p.ox)) + "px";
      pan.style.top = Math.max(0, Math.min(Hh - 60, p.y - p.oy)) + "px";
      const hot = overTrash(p.x, p.y);
      $("#trash").classList.toggle("hot", hot); pan.classList.toggle("doomed", hot);
    }
    if (p.mode === "resize") applyResize(p);
  }
  function applyResize(r) {
    const o = r.partner, pan = r.panel; if (!o || !pan) return;
    const k = Math.hypot(r.x - o.x, r.y - o.y) / r.d0;
    const w = Math.max(260, Math.min(innerWidth * 0.95, r.w0 * k)), h = Math.max(160, Math.min(innerHeight * 0.9, r.h0 * k));
    const cx = (r.x + o.x) / 2, cy = (r.y + o.y) / 2;
    pan.style.width = w + "px"; pan.style.height = h + "px";
    pan.style.left = (cx - w / 2) + "px"; pan.style.top = Math.max(0, cy - h / 2) + "px";
  }
  function pinchEnd(p, lost) {
    const dt = performance.now() - p.st, moved = Math.hypot(p.x - p.sx, p.y - p.sy);
    if (p.tapEl) p.tapEl.classList.remove("pressed");
    if (p.mode === "pending" && p.tapEl && !lost && dt < 1200 && moved < 30) { const el = p.tapEl; el.classList.add("pressed"); setTimeout(() => el.classList.remove("pressed"), 220); blip(2000, 0.04, 0.04); el.click(); }
    if (p.mode === "drag") {
      const pan = p.panel, hot = overTrash(p.x, p.y);
      pan.classList.remove("grab", "doomed");
      if (hot && !lost) closePanel(pan); else { pan.classList.add("drop"); setTimeout(() => pan.classList.remove("drop"), 600); }
      const res = Object.values(P).find(o => o.mode === "resize" && o.partner === p);
      if (res) { res.mode = "none"; res.partner = null; }
    }
    if (p.mode === "resize") {
      const o = p.partner;
      if (o && o.mode === "drag") { o.ox = o.x - p.panel.offsetLeft; o.oy = o.y - p.panel.offsetTop; }
      else p.panel && p.panel.classList.remove("grab");
      p.panel && (p.panel.classList.add("drop"), setTimeout(() => p.panel && p.panel.classList.remove("drop"), 600));
    }
    if (!Object.values(P).some(o => o !== p && o.mode === "drag")) { $("#trash").classList.remove("show", "hot"); }
    p.mode = "none"; p.panel = null; p.tapEl = null; p.partner = null;
  }

  // il mouse vero funziona come una mano (utile senza fotocamera)
  function bindMouse() {
    const hd = $("#holodesk");
    hd.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || S.mouseMode) return;
      if (e.target.closest("button, input, textarea, select, .scroll img")) return;
      updatePointer("M", e.clientX, e.clientY, true); e.preventDefault();
    });
    window.addEventListener("pointermove", (e) => { if (P.M) updatePointer("M", e.clientX, e.clientY, P.M.pinch); });
    window.addEventListener("pointerup", (e) => { if (P.M) { updatePointer("M", e.clientX, e.clientY, false); endPointer("M"); } });
  }

  /* ---- modalità mouse: la mano comanda il vero cursore di Windows ---- */
  function setMouseMode(on) {
    if (S.mouseMode === on) return;
    if (on && !CFG.mouse_supported) { toast(CFG.system === "linux" ? "Per la modalità mouse su Linux installa «xdotool»" : "Modalità mouse non disponibile su questo sistema", true); return; }
    if (on && S.mode !== "holodesk") { enterHolodesk(() => setMouseMode(true)); return; }
    S.mouseMode = on; document.body.classList.toggle("mouse-mode", on);
    $$('.dock button[data-act="mouse"]').forEach(b => b.classList.toggle("active", on));
    for (const id of Object.keys(P)) if (id !== "M") endPointer(id, true);
    if (on) { speak(`Lascio il lavoro nelle sue abili mani, ${CFG.title}.`); }
    else if (P.MM) { api.post("/api/mouse", { action: "up" }); delete P.MM; }
  }
  function mouseModeFrame(hands, now) {
    const main = hands.find(h => h.id === "R") || hands[0];
    const other = hands.find(h => h !== main);
    if (!main) { if (P.MM && P.MM.down) { api.post("/api/mouse", { action: "up" }); P.MM.down = false; } fistSince = 0; return; }
    // pugno chiuso per 1 secondo = esci dalla modalità mouse
    if (main.fist) { fistSince = fistSince || now; if (now - fistSince > 1000) { fistSince = 0; setMouseMode(false); speak("Modalità mouse disattivata."); return; } }
    else fistSince = 0;
    const c = cursorEl("MM"); c.classList.add("mouse"); c.style.left = main.x + "px"; c.style.top = main.y + "px"; c.classList.toggle("pinch", main.pinch);
    const st = P.MM || (P.MM = { down: false, scrollY: null });
    const nx = main.x / innerWidth, ny = main.y / innerHeight;
    if (main.pinch && !st.down) { st.down = true; api.post("/api/mouse", { action: "down", x: nx, y: ny }); }
    else if (!main.pinch && st.down) { st.down = false; api.post("/api/mouse", { action: "up", x: nx, y: ny }); }
    else if (now - mouseSend > 33) { mouseSend = now; api.post("/api/mouse", { action: "move", x: nx, y: ny }).catch(() => {}); }
    // seconda mano: pizzica e muovi su/giù per scorrere
    if (other && other.pinch) {
      if (st.scrollY == null) st.scrollY = other.y;
      const d = other.y - st.scrollY;
      if (Math.abs(d) > 18) { api.post("/api/mouse", { action: "scroll", dy: Math.round(-d * 4) }); st.scrollY = other.y; }
    } else st.scrollY = null;
  }

  /* ---- gesti: palmo aperto, pollice in su, scorrimento ---- */
  function onGesture(g) {
    if (g === "palm") { api.post("/api/media", { cmd: "playpause" }).catch(() => {}); gesturePop("⏯"); blip(1200, 0.06, 0.08); }
    else if (g === "thumbsup") {
      gesturePop("👍"); blip(2000, 0.06, 0.08);
      if (pick) pickGo();
      else if (S.scanning) closeScan();
      else if (!$("#briefing").hidden) closeBriefing();
      else if (S.awaitConfirm) command("sì");
    }
  }
  function onSwipe(dir) {
    const panels = Object.values(PANELS_OPEN).sort((a, b) => (+a.style.zIndex) - (+b.style.zIndex));
    if (panels.length > 1) {
      const p = dir === "left" ? panels[0] : panels[panels.length - 2];
      p.style.zIndex = ++zTop; p.classList.remove("focus"); void p.offsetWidth; p.classList.add("focus");
      gesturePop(dir === "left" ? "⟵" : "⟶"); whoosh(dir === "right");
    } else {
      api.post("/api/media", { cmd: dir === "right" ? "next" : "prev" }).catch(() => {});
      gesturePop(dir === "right" ? "⏭" : "⏮");
    }
  }


  /* ======================= SCELTA FOTOCAMERA E MICROFONO PRIMA DELL'HOLODESK ======================= */
  let pick = null;
  function enterHolodesk(after) {
    if (SECONDARY) { toPrimary({ t: "act", act: "holodesk" }); return; }
    if (!isPro() || !hasHands()) { upsell("holodesk"); return; }
    if (S.mode === "holodesk") { if (after) after(); return; }
    if (pick) { if (after) pick.after.push(after); return; }
    pick = { after: after ? [after] : [], streams: [], raf: 0 };
    $("#settings").hidden = true; stopPreviews(); stopPresence();
    $("#devPick").hidden = false; whoosh(true);
    $("#dpHint").textContent = "Parla: la barra deve muoversi. Invio, 👍 o «avvia» per partire.";
    blip(1300);
    setTimeout(() => pickFill().then(pickPreview), 150);
  }
  async function pickFill() {
    let list = [];
    try { list = await navigator.mediaDevices.enumerateDevices(); } catch (_) {}
    const fill = (sel, kind, cur, label) => {
      const keep = sel.dataset.touched ? sel.value : cur;
      const items = list.filter(d => d.kind === kind && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
      sel.innerHTML = `<option value="">Predefinit${kind === "videoinput" ? "a" : "o"} di Windows</option>` +
        items.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || label + " " + (i + 1))}</option>`).join("");
      sel.value = items.some(d => d.deviceId === keep) ? keep : "";
    };
    fill($("#dpCam"), "videoinput", CFG.camera_id || "", "Fotocamera");
    fill($("#dpMic"), "audioinput", CFG.mic_id || "", "Microfono");
  }
  function pickStop() {
    if (!pick) return;
    cancelAnimationFrame(pick.raf);
    pick.streams.forEach(s => s.getTracks().forEach(t => t.stop())); pick.streams = [];
    $("#dpPrev").srcObject = null; $("#dpMeter").style.width = "0";
  }
  async function pickPreview() {
    if (!pick) return;
    pickStop();
    const p = pick, cam = $("#dpCam").value, mic = $("#dpMic").value;
    try {
      const v = await navigator.mediaDevices.getUserMedia({ video: cam ? { deviceId: { exact: cam } } : true });
      if (pick !== p) { v.getTracks().forEach(t => t.stop()); return; }
      p.streams.push(v); $("#dpPrev").srcObject = v; $("#dpPrev").play().catch(() => {});
    } catch (e) { $("#dpHint").textContent = "Fotocamera non disponibile (" + e.name + "): forse la usa un'altra app."; }
    try {
      const a = await navigator.mediaDevices.getUserMedia({ audio: mic ? { deviceId: { exact: mic } } : true });
      if (pick !== p) { a.getTracks().forEach(t => t.stop()); return; }
      p.streams.push(a); audio();
      const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(a).connect(an);
      const buf = new Float32Array(an.fftSize);
      const loop = () => {
        if (pick !== p) return;
        an.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x;
        $("#dpMeter").style.width = Math.min(100, Math.sqrt(s / buf.length) * 400) + "%";
        p.raf = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) { $("#dpHint").textContent = "Microfono non disponibile (" + e.name + ")."; }
    await pickFill();   // dopo il permesso compaiono i nomi veri dei dispositivi
  }
  async function pickGo() {
    if (!pick) return;
    const p = pick, camSel = $("#dpCam"), micSel = $("#dpMic");
    const cam = camSel.value, mic = micSel.value;
    const body = { camera_id: cam, camera_name: cam ? camSel.selectedOptions[0].textContent : "",
      mic_id: mic, mic_name: mic ? micSel.selectedOptions[0].textContent : "" };
    const micChanged = mic !== (CFG.mic_id || ""), camChanged = cam !== (CFG.camera_id || "");
    pickStop(); pick = null; $("#devPick").hidden = true;
    delete camSel.dataset.touched; delete micSel.dataset.touched;
    if (micChanged || camChanged) {
      try { CFG = await api.post("/api/config", body); } catch (e) { toast(e.message, true); CFG = { ...CFG, ...body }; }
    }
    if (micChanged) restartMic().then(() => toast("Microfono: " + (CFG.mic_name || "predefinito di Windows")));
    setMode("holodesk");
    p.after.forEach(f => { try { f(); } catch (e) { console.warn(e); } });
  }
  function pickCancel() {
    if (!pick) return;
    pickStop(); pick = null; $("#devPick").hidden = true;
    delete $("#dpCam").dataset.touched; delete $("#dpMic").dataset.touched;
    setTimeout(startPresence, 400);
  }


  /* ======================= EDIZIONE FREE / PRO ======================= */
  const isPro = () => CFG.edition === "pro";
  const hasVision = () => typeof window.Vision !== "undefined";
  const hasHands = () => typeof window.Hands !== "undefined";
  const UPSELL_TXT = {
    holodesk: "L'holodesk con le mani, i gesti e la modalità mouse", visione: "Il riconoscimento degli oggetti, la lettura e la traduzione",
    promemoria: "Promemoria e sveglie", memoria: "La memoria", briefing: "Il briefing quotidiano", conversazione: "La conversazione continua",
    ai: "Le domande libere con l'intelligenza artificiale", voce: "La voce naturale ElevenLabs",
  };
  function upsell(feature) {
    $("#upWhat").textContent = `${UPSELL_TXT[feature] || "Questa funzione"} fa parte di A.R.I.A. Pro.`;
    $("#upsell").hidden = false; whoosh(true);
  }
  function applyEdition() {
    const pro = isPro();
    document.body.classList.toggle("free", !pro);
    const b = $("#edBadge"); b.textContent = pro ? "PRO" : "FREE"; b.classList.toggle("pro", pro);
    $$('[data-act="holodesk"], [data-act="scan"], [data-act="briefing"]').forEach(x => x.classList.toggle("locked", !pro));
    const st = $("#licState"); st.textContent = pro ? "PRO ATTIVA" : CFG.license && CFG.license.licensed ? "LICENZA OK" : "FREE"; st.className = "pill " + (pro ? "ok" : "");
    const L = CFG.license || {};
    $("#licOwner").textContent = L.licensed ? `Licenza intestata a ${L.owner || "—"} ${L.email ? "<" + L.email + ">" : ""} · dal ${L.since || "—"}`
      + (L.pro_package ? "" : " · questo è il pacchetto Free: per usare le funzioni Pro installa A.R.I.A. Pro.") : "Nessuna licenza inserita.";
  }
  async function activateLicense(key, out) {
    out.className = "hint"; out.textContent = "Verifico la licenza…";
    try {
      const r = await api.post("/api/license", { key });
      out.textContent = (r.ok ? "✔ " : "✖ ") + r.msg; out.className = "hint " + (r.ok && r.pro ? "ok" : r.ok ? "" : "err");
      CFG = await api.get("/api/state"); applyEdition(); refreshStatus();
      if (r.ok && r.pro) { chime(1); if (window.FX) FX.pulse("255,174,66", { n: 3 }); }
      return r.ok;
    } catch (e) { out.textContent = "✖ " + e.message; out.className = "hint err"; return false; }
  }

  /* ======================= GUIDA DEL PRIMO AVVIO ======================= */
  const GD = { i: 0, steps: [], streams: [], raf: 0 };
  function guideSteps() {
    const s = ["welcome", "devices", "edition"];
    if (isPro()) s.push("voice", "ai");
    s.push("profile", "done");
    return s;
  }
  function openGuide() {
    if (SECONDARY) return;
    stopPresence(); closeSettings && ($("#settings").hidden = true);
    GD.steps = guideSteps(); GD.i = 0; $("#guide").hidden = false; whoosh(true);
    renderGuide();
  }
  function guideStop() {
    cancelAnimationFrame(GD.raf);
    GD.streams.forEach(s => s.getTracks().forEach(t => t.stop())); GD.streams = [];
  }
  async function closeGuide(finish) {
    guideStop(); $("#guide").hidden = true;
    if (finish) {
      try { CFG = await api.post("/api/config", { setup_done: "si" }); } catch (_) {}
      applyEdition(); refreshStatus(); showSetup(true);
      if (S.mode === "standby") wake();
    }
    setTimeout(startPresence, 500);
  }
  function stepNav() {
    const box = $("#gdSteps");
    box.innerHTML = GD.steps.map((_, k) => `<i class="${k < GD.i ? "done" : k === GD.i ? "on" : ""}"></i>`).join("");
    $("#gdBack").style.visibility = GD.i ? "visible" : "hidden";
    const st = GD.steps[GD.i];
    $("#gdSkip").style.visibility = ["voice", "ai", "devices"].includes(st) ? "visible" : "hidden";
    $("#gdNext").textContent = st === "done" ? "Avvia A.R.I.A. ▶" : st === "welcome" ? "Iniziamo →" : "Avanti →";
    $("#gdHint").textContent = `Passo ${GD.i + 1} di ${GD.steps.length}`;
  }
  function keyStep(which) {
    const el = which === "elevenlabs";
    return `<h2>${el ? "La voce" : "L'intelligenza"}<small>${el ? "ELEVENLABS · VOCE NATURALE" : "GEMINI · GRATUITA"}</small></h2>
      <p>${el ? "Per una voce naturale, come nei film, A.R.I.A. usa ElevenLabs. Serve una chiave personale (c'è anche il piano gratuito)."
              : "Per rispondere a qualsiasi domanda, riconoscere gli oggetti e fare il briefing, A.R.I.A. usa Gemini di Google. La chiave è gratuita."}</p>
      <ol class="steps">${el
        ? `<li>Apri <button class="link" data-url="https://elevenlabs.io/app/developers/api-keys">elevenlabs.io → Developers → API Keys</button> e accedi.</li>
           <li>«Create API Key», nome <b>ARIA</b>. Permessi: <b>Text to Speech = Access</b> e <b>Voices = Read</b>.</li>
           <li>Copia la chiave (inizia con <b>sk_</b>) e incollala qui sotto.</li>`
        : `<li>Apri <button class="link" data-url="https://aistudio.google.com/app/apikey">aistudio.google.com → Get API key</button> e accedi con Google.</li>
           <li>«Create API key» e copiala.</li><li>Incollala qui sotto.</li>`}</ol>
      <div class="row"><input type="password" id="gdKey" placeholder="${el ? "sk_…" : "chiave Gemini"}" autocomplete="off"><button class="chip" id="gdVerify">Salva e verifica</button></div>
      <p class="hint" id="gdKeyMsg">${(el ? CFG.has_elevenlabs : CFG.has_gemini) ? "✔ Una chiave è già salvata: puoi verificarla o sostituirla." : "Puoi anche saltare questo passo e farlo dopo dalle impostazioni."}</p>`;
  }
  async function renderGuide() {
    guideStop(); stepNav();
    const b = $("#gdBody"), st = GD.steps[GD.i];
    if (st === "welcome") {
      b.innerHTML = `<div class="gd-hero"><div class="sb-ring"><div class="sb-ring2"></div><div class="sb-core"><span></span></div></div>
        <div><h2>Benvenuto in A.R.I.A.<small>ADVANCED RESPONSIVE INTELLIGENCE ASSISTANT</small></h2>
        <p>Ti guido nella configurazione: ci vogliono un paio di minuti. Prepareremo <b>microfono e fotocamera</b>, la tua <b>edizione</b>
        ${isPro() ? ", la <b>voce</b>, l'<b>intelligenza artificiale</b>" : ""} e il tuo <b>profilo</b>.</p>
        <p>Quando il browser chiede il permesso per microfono e fotocamera, scegli <b>Consenti</b>: servono per sentirti e vederti, e tutto resta sul tuo computer.</p></div></div>`;
    } else if (st === "devices") {
      b.innerHTML = `<h2>Microfono e fotocamera<small>PROVA DEI DISPOSITIVI</small></h2>
        <div class="gd-grid2"><div><label>Microfono <select id="gdMic"><option value="">Predefinito</option></select></label>
          <div class="bar meter" style="margin-top:10px"><i id="gdMeter"></i></div><p class="hint" id="gdMicHint">Parla: la barra deve muoversi.</p>
          <label style="margin-top:12px">Fotocamera <select id="gdCam"><option value="">Predefinita</option></select></label></div>
          <video id="gdPrev" class="cam-prev" muted playsinline></video></div>
        <p class="hint">${CFG.system === "linux" ? "Su Linux il riconoscimento vocale funziona con Google Chrome (non con Chromium)." : "Il riconoscimento vocale usa il servizio del browser (Edge o Chrome)."}</p>`;
      const fill = async () => {
        let list = []; try { list = await navigator.mediaDevices.enumerateDevices(); } catch (_) {}
        for (const [sel, kind, cur] of [[$("#gdMic"), "audioinput", CFG.mic_id], [$("#gdCam"), "videoinput", CFG.camera_id]]) {
          const keep = sel.value || cur || "";
          const items = list.filter(d => d.kind === kind && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
          sel.innerHTML = `<option value="">Predefinit${kind === "videoinput" ? "a" : "o"}</option>` + items.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || (kind === "videoinput" ? "Fotocamera " : "Microfono ") + (i + 1))}</option>`).join("");
          sel.value = items.some(d => d.deviceId === keep) ? keep : "";
        }
      };
      const preview = async () => {
        guideStop();
        const mic = $("#gdMic").value, cam = $("#gdCam").value;
        try { const v = await navigator.mediaDevices.getUserMedia({ video: cam ? { deviceId: { exact: cam } } : true }); GD.streams.push(v); $("#gdPrev").srcObject = v; $("#gdPrev").play().catch(() => {}); }
        catch (e) { $("#gdMicHint").textContent = "Fotocamera non disponibile (" + e.name + ")."; }
        try {
          const a = await navigator.mediaDevices.getUserMedia({ audio: mic ? { deviceId: { exact: mic } } : true }); GD.streams.push(a); audio();
          const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(a).connect(an);
          const buf = new Float32Array(an.fftSize);
          const loop = () => { an.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x; const el = $("#gdMeter"); if (!el) return; el.style.width = Math.min(100, Math.sqrt(s / buf.length) * 400) + "%"; GD.raf = requestAnimationFrame(loop); };
          loop();
        } catch (e) { $("#gdMicHint").textContent = "Microfono non disponibile (" + e.name + "): controlla i permessi del browser."; }
        await fill();
      };
      await fill(); preview();
      $("#gdMic").onchange = $("#gdCam").onchange = preview;
    } else if (st === "edition") {
      const L = CFG.license || {};
      b.innerHTML = `<h2>La tua edizione<small>${isPro() ? "A.R.I.A. PRO ATTIVA" : "FREE O PRO"}</small></h2>
        <div class="gd-cards"><div class="gd-card"><b>FREE</b><ul><li>Standby, intro e plancia olografica</li><li>Risveglio con «Aria» o con il battito di mani</li>
          <li>Comandi vocali: app, siti, file, musica, volume</li><li>Ora, meteo, notizie e timer</li><li>Voce del sistema</li></ul></div>
          <div class="gd-card pro"><b>PRO</b><ul><li>Voce naturale ElevenLabs e intelligenza Gemini</li><li>Riconoscimento oggetti, lettura e traduzione</li>
          <li>Holodesk con mani, gesti e mouse</li><li>Memoria, promemoria, sveglie e briefing</li><li>Risveglio con la webcam, più monitor, avvisi</li></ul></div></div>
        <p>${isPro() ? `✔ Licenza Pro attiva${L.owner ? ", intestata a <b>" + esc(L.owner) + "</b>" : ""}.` : "Hai una licenza Pro? Incollala qui. Altrimenti continua con la versione Free: potrai attivare Pro quando vuoi."}</p>
        <div class="row"><input id="gdLic" placeholder="ARIA-…" autocomplete="off"><button class="chip" id="gdLicGo">Attiva</button><button class="chip ghost" data-shop>Acquista Pro</button></div>
        <p class="hint" id="gdLicMsg"></p>`;
      $("#gdLicGo").onclick = async () => {
        const v = $("#gdLic").value.trim(); if (!v) return;
        if (await activateLicense(v, $("#gdLicMsg")) && isPro()) { GD.steps = guideSteps(); stepNav(); }
      };
    } else if (st === "voice" || st === "ai") {
      const which = st === "voice" ? "elevenlabs" : "gemini";
      b.innerHTML = keyStep(which);
      $("#gdVerify").onclick = async () => {
        const out = $("#gdKeyMsg"), v = $("#gdKey").value.trim();
        out.className = "hint"; out.textContent = "Verifico…";
        try {
          if (v) CFG = await api.post("/api/config", which === "elevenlabs" ? { elevenlabs_key: v } : { gemini_key: v });
          const r = await api.post("/api/verify", { which });
          out.textContent = (r.ok ? "✔ " : "✖ ") + r.msg; out.className = "hint " + (r.ok ? "gd-ok" : "gd-err");
          if (r.ok) { $("#gdKey").value = ""; blip(2200, 0.06, 0.1); if (which === "elevenlabs") { elevenFailUntil = 0; speak("Perfetto. Questa è la mia voce."); } }
        } catch (e) { out.textContent = "✖ " + e.message; out.className = "hint gd-err"; }
      };
    } else if (st === "profile") {
      b.innerHTML = `<h2>Il tuo profilo<small>COME DEVO CHIAMARTI</small></h2>
        <div class="gd-grid2"><label>Il tuo nome <input id="gdName" value="${esc(CFG.user_name || "")}" placeholder="es. Andrea"></label>
          <label>Come ti chiama A.R.I.A. <input id="gdTitle" value="${esc(CFG.title || "signore")}" placeholder="signore, signora, capo…"></label>
          <label>Città per il meteo <input id="gdCity" value="${esc(CFG.city || "")}" placeholder="es. Milano"></label>
          <label>Personalità ${isPro() ? "" : "(Pro)"}<select id="gdPers" ${isPro() ? "" : "disabled"}>
            <option value="film">Elegante, con ironia garbata</option><option value="maggiordomo">Maggiordomo formale</option>
            <option value="ironico">Ironica</option><option value="essenziale">Essenziale</option></select></label></div>`;
      $("#gdPers").value = CFG.personality || "film";
    } else if (st === "done") {
      b.innerHTML = `<h2>Tutto pronto<small>${isPro() ? "A.R.I.A. PRO" : "A.R.I.A. FREE"}</small></h2>
        <p>Per svegliarmi: <b>batti le mani due volte</b>, di' <b>«Aria»</b> o premi <b>Spazio</b>. Poi parla, per esempio:</p>
        <div class="gd-cards"><div class="gd-card"><b>PROVA SUBITO</b><ul><li>«Aria, apri YouTube»</li><li>«Aria, che tempo fa?»</li><li>«Aria, timer di 5 minuti»</li>
          <li>«Aria, metti il volume al 30»</li><li>«Aria, dormi»</li></ul></div>
          <div class="gd-card pro"><b>${isPro() ? "CON PRO" : "CON PRO (DA ATTIVARE)"}</b><ul><li>«Aria, cos'è questo?»</li><li>«Aria, attiva holodesk»</li>
          <li>«Aria, ricordami domani alle 9 di…»</li><li>«Aria, briefing»</li><li>Qualsiasi domanda</li></ul></div></div>
        <p class="hint">Puoi riaprire questa guida da ⚙ Impostazioni → Licenza.</p>`;
    }
  }
  async function guideSave() {
    const st = GD.steps[GD.i];
    if (st === "devices") {
      const mic = $("#gdMic"), cam = $("#gdCam");
      const body = { mic_id: mic.value, mic_name: mic.value ? mic.selectedOptions[0].textContent : "", camera_id: cam.value, camera_name: cam.value ? cam.selectedOptions[0].textContent : "" };
      const micChanged = body.mic_id !== (CFG.mic_id || "");
      try { CFG = await api.post("/api/config", body); } catch (_) {}
      if (micChanged) restartMic();
    } else if (st === "profile") {
      const body = { user_name: $("#gdName").value.trim(), title: $("#gdTitle").value.trim() || "signore", city: $("#gdCity").value.trim() || CFG.city };
      if (isPro()) body.personality = $("#gdPers").value;
      try { CFG = await api.post("/api/config", body); S.weather = null; refreshWeather().catch(() => {}); } catch (_) {}
    }
  }
  function bindGuide() {
    $("#gdNext").onclick = async () => { await guideSave(); if (GD.i >= GD.steps.length - 1) return closeGuide(true); GD.i++; renderGuide(); };
    $("#gdBack").onclick = () => { if (GD.i > 0) { GD.i--; renderGuide(); } };
    $("#gdSkip").onclick = () => { if (GD.i < GD.steps.length - 1) { GD.i++; renderGuide(); } };
    $("#upX").onclick = () => { $("#upsell").hidden = true; };
    $("#upLic").onclick = () => { $("#upsell").hidden = true; openSettings("lic"); };
    $("#licGo").onclick = () => { const v = $("#sLic").value.trim(); if (v) activateLicense(v, $("#licMsg")).then(ok => { if (ok) $("#sLic").value = ""; }); };
    $("#openGuide").onclick = () => { $("#settings").hidden = true; stopPreviews(); openGuide(); };
    document.addEventListener("click", (e) => { if (e.target.closest("[data-shop]")) { e.preventDefault(); api.post("/api/open", { url: CFG.shop_url || "https://acode.it/aria" }).catch(() => {}); toast("Apro la pagina di A.R.I.A. Pro nel browser"); } });
  }

  /* ======================= IMPOSTAZIONI ======================= */
  function openSettings(tab) {
    const m = $("#settings"); m.hidden = false; whoosh(true);
    $("#verTxt").textContent = "v" + (CFG.version || "2.0");
    $("#sName").value = CFG.user_name || ""; $("#sTitle").value = CFG.title || ""; $("#sCity").value = CFG.city || "";
    $("#sModel").value = CFG.tts_model || "eleven_flash_v2_5";
    $("#sStab").value = CFG.stability; $("#sSim").value = CFG.similarity; $("#sStyle").value = CFG.style; $("#sSpeed").value = CFG.speed; $("#sMusic").value = CFG.music_volume;
    $("#sClap").value = CFG.clap_sens || 1; $("#sMonitors").value = CFG.monitors || "tutti"; $("#sPers").value = CFG.personality || "film";
    $("#sPresence").checked = CFG.presence !== "no"; $("#sBrief").checked = CFG.auto_briefing !== "no"; $("#sAlerts").checked = CFG.alerts !== "no";
    $("#sEl").value = ""; $("#sGm").value = "";
    keyPills();
    $("#introState").textContent = CFG.intro_file ? `Musica intro: ${CFG.intro_file} ✔` : `Musica intro: traccia sintetica. Per usare la tua canzone metti un file «intro.mp3» in ${CFG.data_dir || "nella cartella dei dati"}.`;
    const sel = $("#sVoice");
    if (!sel.dataset.loaded) sel.innerHTML = `<option value="${esc(CFG.voice_id)}">${esc(CFG.voice_name || CFG.voice_id)}</option>`;
    if (CFG.has_elevenlabs && !sel.dataset.loaded) loadVoices();
    applyEdition();
    if (tab) $$(".tabs button").find(b => b.dataset.tab === tab)?.click();
  }
  function keyPills() {
    for (const [id, has] of [["#elState", CFG.has_elevenlabs], ["#gmState", CFG.has_gemini]]) {
      const el = $(id); el.textContent = has ? "INSERITA" : "MANCANTE"; el.className = "pill " + (has ? "ok" : "err");
    }
  }
  function closeSettings() { $("#settings").hidden = true; stopPreviews(); setTimeout(startPresence, 400); }
  let prevStream = null, meterStream = null, meterRaf = 0;
  function stopPreviews() {
    cancelAnimationFrame(meterRaf);
    [prevStream, meterStream].forEach(s => s && s.getTracks().forEach(t => t.stop()));
    prevStream = meterStream = null; $("#camPrev").srcObject = null; $("#micMeter").style.width = "0";
  }
  async function loadDevices() {
    let list = [];
    try { list = await navigator.mediaDevices.enumerateDevices(); } catch (_) {}
    const fill = (sel, kind, cur, label) => {
      const items = list.filter(d => d.kind === kind && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
      sel.innerHTML = `<option value="">Predefinit${kind === "videoinput" ? "a" : "o"} di Windows</option>` +
        items.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || label + " " + (i + 1))}</option>`).join("");
      sel.value = items.some(d => d.deviceId === cur) ? cur : "";
    };
    fill($("#sCam"), "videoinput", CFG.camera_id, "Fotocamera");
    fill($("#sMic"), "audioinput", CFG.mic_id, "Microfono");
    if (CFG.mic_id && !$("#sMic").value) $("#devHint").textContent = `Il microfono salvato (${CFG.mic_name || "?"}) non è collegato: uso quello predefinito.`;
  }
  async function previewDevices() {
    stopPreviews(); stopPresence();
    const cam = $("#sCam").value, mic = $("#sMic").value;
    if (S.mode !== "holodesk") {
      await sleep(150);
      try { prevStream = await navigator.mediaDevices.getUserMedia({ video: cam ? { deviceId: { exact: cam } } : true }); $("#camPrev").srcObject = prevStream; $("#camPrev").play().catch(() => {}); }
      catch (e) { $("#devHint").textContent = "Fotocamera non disponibile (" + e.name + "): forse la usa un'altra app."; }
    } else { $("#camPrev").srcObject = $("#cam").srcObject; $("#camPrev").play().catch(() => {}); }
    try {
      meterStream = await navigator.mediaDevices.getUserMedia({ audio: mic ? { deviceId: { exact: mic } } : true });
      audio();
      const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(meterStream).connect(an);
      const buf = new Float32Array(an.fftSize);
      const loop = () => {
        an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v;
        $("#micMeter").style.width = Math.min(100, Math.sqrt(s / buf.length) * 400) + "%";
        meterRaf = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) { $("#devHint").textContent = "Microfono non disponibile (" + e.name + ")."; }
    await loadDevices(); $("#sCam").value = cam; $("#sMic").value = mic;
  }
  async function loadVoices() {
    const sel = $("#sVoice");
    try {
      const r = await api.get("/api/voices");
      const items = r.items.sort((a, b) => (a.category === "professional") - (b.category === "professional") || (b.gender === "female") - (a.gender === "female") || a.name.localeCompare(b.name));
      if (!items.some(v => v.id === CFG.voice_id)) items.unshift({ id: CFG.voice_id, name: (CFG.voice_name || "Aurora") + " (libreria)", gender: "female" });
      sel.innerHTML = items.map(v => `<option value="${esc(v.id)}" data-name="${esc(v.name)}">${esc(v.name)}${v.gender ? " · " + (v.gender === "female" ? "femminile" : v.gender === "male" ? "maschile" : v.gender) : ""}${v.accent ? " · " + esc(v.accent) : ""}${v.category === "premade" ? " · predefinita ✔" : v.category === "professional" ? " · libreria (serve piano a pagamento)" : ""}</option>`).join("");
      sel.value = CFG.voice_id; sel.dataset.loaded = "1";
    } catch (e) { toast(e.message, true); }
  }
  async function saveSettings() {
    const sel = $("#sVoice"), opt = sel.selectedOptions[0];
    const camSel = $("#sCam"), micSel = $("#sMic");
    const devChanged = { cam: camSel.value !== (CFG.camera_id || "") && camSel.options.length > 1, mic: micSel.value !== (CFG.mic_id || "") && micSel.options.length > 1 };
    const body = {
      user_name: $("#sName").value, title: $("#sTitle").value || "signore", city: $("#sCity").value || "Lecce", tts_model: $("#sModel").value,
      stability: +$("#sStab").value, similarity: +$("#sSim").value, style: +$("#sStyle").value, speed: +$("#sSpeed").value, music_volume: +$("#sMusic").value,
      clap_sens: +$("#sClap").value, monitors: $("#sMonitors").value, personality: $("#sPers").value,
      presence: $("#sPresence").checked ? "si" : "no", auto_briefing: $("#sBrief").checked ? "si" : "no", alerts: $("#sAlerts").checked ? "si" : "no" };
    if (devChanged.cam) Object.assign(body, { camera_id: camSel.value, camera_name: camSel.value ? camSel.selectedOptions[0].textContent : "" });
    if (devChanged.mic) Object.assign(body, { mic_id: micSel.value, mic_name: micSel.value ? micSel.selectedOptions[0].textContent : "" });
    if (sel.value) { body.voice_id = sel.value; body.voice_name = (opt && opt.dataset.name) || CFG.voice_name; }
    if ($("#sEl").value.trim()) body.elevenlabs_key = $("#sEl").value.trim();
    if ($("#sGm").value.trim()) body.gemini_key = $("#sGm").value.trim();
    const presenceWas = CFG.presence, clapWas = CFG.clap_sens;
    try {
      CFG = await api.post("/api/config", body); elevenFailUntil = 0; S.weather = null;
      $("#saveState").textContent = "Salvato ✔"; setTimeout(() => $("#saveState").textContent = "", 2500);
      keyPills(); refreshStatus(); showSetup(true);
      $("#sEl").value = ""; $("#sGm").value = "";
      refreshWeather().catch(() => {});
      if (devChanged.mic) restartMic().then(() => toast("Microfono: " + (CFG.mic_name || "predefinito di Windows")));
      if (devChanged.cam) { if (S.mode === "holodesk") { stopPreviews(); restartCamera(); } toast("Fotocamera: " + (CFG.camera_name || "predefinita di Windows")); }
      if (CFG.clap_sens !== clapWas) clapLoop();
      if (CFG.presence !== presenceWas) { if (CFG.presence === "no") { stopPresence(); markStatus("stCam", "", "disattivata"); } }
      return true;
    } catch (e) { $("#saveState").textContent = e.message; return false; }
  }
  async function verifyKey(which) {
    const out = $(which === "elevenlabs" ? "#elVerify" : "#gmVerify");
    out.className = "hint"; out.textContent = "Verifico…";
    if (!(await saveSettings())) { out.textContent = "Salvataggio non riuscito."; out.className = "hint err"; return; }
    try {
      const r = await api.post("/api/verify", { which });
      out.textContent = (r.ok ? "✔ " : "✖ ") + r.msg; out.className = "hint " + (r.ok ? "ok" : "err");
      const pill = $(which === "elevenlabs" ? "#elState" : "#gmState");
      pill.textContent = r.ok ? "FUNZIONA" : "ERRORE"; pill.className = "pill " + (r.ok ? "ok" : "err");
      if (r.ok && which === "elevenlabs") { $("#sVoice").dataset.loaded = ""; loadVoices(); }
      if (r.ok) blip(2200, 0.06, 0.1);
    } catch (e) { out.textContent = "✖ " + e.message; out.className = "hint err"; }
  }

  /* ======================= PIÙ MONITOR ======================= */
  function onPrimaryMsg(d) {
    if (d.t === "reminder") onReminder(d);
    else if (d.t === "alert") onSysAlert(d);
    else if (d.t === "hello") { bc({ t: "mode", m: S.mode }); bc({ t: "reply", s: $("#reply").textContent }); bc({ t: "convo", on: S.convo }); }
    else if (d.t === "wake") wake();
    else if (d.t === "cmd" && d.text) command(String(d.text).slice(0, 500));
    else if (d.t === "act" && d.act === "holodesk") enterHolodesk();
  }
  function onScreenMsg(d) {
    if (d.t === "mode") {
      const m = d.m === "holodesk" ? "dashboard" : d.m;
      if (m === "intro") { if (S.mode !== "intro") runIntro().catch(() => {}); }
      else { setMode(m); if (m === "dashboard") { refreshWeather().catch(() => {}); refreshSide("all"); } if (m === "standby") { showHeard(""); showReply(""); } }
    }
    else if (d.t === "heard") showHeard(d.s || "");
    else if (d.t === "reply") showReply(d.s || "");
    else if (d.t === "log") logLine(d.text, d.who);
    else if (d.t === "react") reactors(d.cls, d.on);
    else if (d.t === "convo") $("#convoBadge").hidden = !d.on;
    else if (d.t === "alert") showAlert({ icon: d.icon, title: d.title, text: d.text, warn: d.warn, sticky: 20000 });
    else if (d.t === "briefing") showBriefing(d.b);
    else if (d.t === "briefing-close") closeBriefing();
    else if (d.t === "quit") { window.close(); setTimeout(() => { document.body.innerHTML = ""; }, 300); }
  }

  /* ======================= AVVIO ======================= */
  function bindUI() {
    document.addEventListener("click", (e) => {
      const u = e.target.closest("[data-url]");
      if (u) { e.preventDefault(); api.post("/api/open", { url: u.dataset.url }).then(() => toast("Aperto nel browser")).catch(err => toast(err.message, true)); return; }
      const a = e.target.closest("[data-act]"); if (!a || a.closest("#dock")) return;
      const act = a.dataset.act;
      if (act === "holodesk") enterHolodesk();
      else if (act === "settings") openSettings();
      else if (act === "setup") openSettings(!CFG.has_elevenlabs ? "voce" : "ai");
      else if (act === "standby") goStandby(true);
      else if (act === "scan") scan("identify");
      else if (act === "briefing") { if (isPro()) command("briefing"); else upsell("briefing"); }
      else if (act === "close-settings") closeSettings();
    });
    $("#standby").addEventListener("click", () => wake());
    $$(".tabs button").forEach(b => b.addEventListener("click", () => {
      $$(".tabs button").forEach(x => x.classList.toggle("on", x === b));
      $$(".tab[data-tab]").forEach(t => t.classList.toggle("on", t.dataset.tab === b.dataset.tab));
      if (b.dataset.tab === "disp") previewDevices(); else stopPreviews();
    }));
    $("#sCam").addEventListener("change", previewDevices);
    $("#sMic").addEventListener("change", previewDevices);
    $("#saveSettings").addEventListener("click", saveSettings);
    $("#verifyEl").addEventListener("click", () => verifyKey("elevenlabs"));
    $("#verifyGm").addEventListener("click", () => verifyKey("gemini"));
    $("#dpCam").addEventListener("change", (e) => { e.target.dataset.touched = "1"; pickPreview(); });
    $("#dpMic").addEventListener("change", (e) => { e.target.dataset.touched = "1"; pickPreview(); });
    $("#dpGo").addEventListener("click", pickGo);
    $("#dpCancel").addEventListener("click", pickCancel);
    $("#dpCancelX").addEventListener("click", pickCancel);
    $("#srClose").addEventListener("click", closeScan);
    $("#srDone").addEventListener("click", closeScan);
    $("#srAgain").addEventListener("click", () => { const m = $("#scanMode").textContent; closeScan(); setTimeout(() => scan(Object.keys(SCAN_LABEL).find(k => SCAN_LABEL[k] === m) || "identify"), 300); });
    $("#bfClose").addEventListener("click", closeBriefing);
    $("#loadVoices").addEventListener("click", async () => { if ($("#sEl").value.trim()) await saveSettings(); $("#sVoice").dataset.loaded = ""; loadVoices(); });
    $("#testVoice").addEventListener("click", async () => { if (await saveSettings()) speak(`Buongiorno ${CFG.user_name || ""}, sono A.R.I.A.. Questa è la mia voce.`); });
    $("#ask").addEventListener("submit", (e) => { e.preventDefault(); const v = $("#askInput").value.trim(); if (v) { $("#askInput").value = ""; command(v); } });
    document.addEventListener("keydown", (e) => {
      S.lastActivity = Date.now();
      if (pick) { if (e.key === "Enter") { e.preventDefault(); pickGo(); } else if (e.key === "Escape") pickCancel(); return; }
      if (!$("#guide").hidden) return;
      if (!$("#upsell").hidden) { if (e.key === "Escape") $("#upsell").hidden = true; return; }
      if (SECONDARY) { if (S.mode === "standby" && (e.key === " " || e.key === "Enter")) { e.preventDefault(); wake(); } return; }
      if (e.target.closest("input, textarea, select")) { if (e.key === "Escape") e.target.blur(); return; }
      const k = e.key.toLowerCase();
      if (S.scanning) { if (k === "escape" || k === "enter") closeScan(); return; }
      if (!$("#briefing").hidden) { if (k === "escape" || k === "enter" || k === " ") { e.preventDefault(); closeBriefing(); } return; }
      if (S.mode === "standby") { if (k === " " || k === "enter") { e.preventDefault(); wake(); } return; }
      if (k === "escape") { if (!$("#settings").hidden) closeSettings(); else if (S.mouseMode) setMouseMode(false); else if (S.mode === "holodesk") { setScanner(false); setMode("dashboard"); } }
      else if (k === " ") { e.preventDefault(); listenNow(); }
      else if (k === "h") enterHolodesk();
      else if (k === "s") scan("identify");
      else if (k === "b") command("briefing");
      else if (k === "d") { setMouseMode(false); setScanner(false); setMode("dashboard"); }
      else if (k === "m") setMouseMode(!S.mouseMode);
    });
    ["pointermove", "pointerdown"].forEach(ev => window.addEventListener(ev, () => { S.lastActivity = Date.now(); }, { passive: true }));
  }

  async function init() {
    buildReactors(); buildDock(); bindUI(); bindMouse(); wave(); ticker();
    clock(); setInterval(clock, 1000); setInterval(stats, 2000);
    try { CFG = await api.get("/api/state"); } catch (_) { toast("Server di A.R.I.A. non raggiungibile", true); }
    $("#ver").textContent = "v" + (CFG.version || "1.0");
    applyEdition(); bindGuide();
    refreshStatus(); refreshSide("all"); setInterval(() => { if (S.mode === "dashboard") refreshSide("reminders"); }, 30000);
    if (SECONDARY) {
      document.title = `A.R.I.A. — monitor ${SCREEN}`;
      document.body.classList.add("secondary");
      document.body.appendChild(Object.assign(document.createElement("div"), { className: "mon-tag", textContent: "MONITOR " + SCREEN }));
      markStatus("stMic", "ok", "sul monitor principale"); markStatus("stCam", "ok", "sul monitor principale");
      busLoop("screens", onScreenMsg);
      setTimeout(() => toPrimary({ t: "hello" }), 800);
      window.ARIA = { S, CFG: () => CFG, setMode };
      return;
    }
    busLoop("primary", onPrimaryMsg);
    if (window.speechSynthesis) speechSynthesis.getVoices();
    // microfono e riconoscimento vocale partono subito: in standby aspettano «Aria», il doppio battito di mani o la presenza
    startMic(); startRecognition();
    if (CFG.setup_done !== "si") setTimeout(openGuide, 600); else setTimeout(startPresence, 1200);
    const unlock = () => { audio(); window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); };
    window.addEventListener("pointerdown", unlock); window.addEventListener("keydown", unlock);
    window.ARIA = { S, P, CFG: () => CFG, openGuide, isPro, wake, command, setMode, openPanel, closePanel, setMouseMode, updatePointer, endPointer, onHands, speak,
      scan, closeScan, setScanner, showBriefing, onReminder, onSysAlert, goStandby, PR, LIVE };
  }
  init();
})();
