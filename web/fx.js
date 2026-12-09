/* A.R.I.A. — effetti di sfondo: campo olografico con particelle, costellazioni e onde d'energia. */
(() => {
  "use strict";
  const cv = document.getElementById("fx");
  if (!cv) return;
  const g = cv.getContext("2d");
  let W = 0, H = 0, DPR = 1, parts = [], pulses = [], last = 0, intensity = 1, level = 0;
  const N = () => Math.round(Math.min(110, (W * H) / 26000));

  function resize() {
    DPR = Math.min(2, window.devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = W * DPR; cv.height = H * DPR; cv.style.width = W + "px"; cv.style.height = H + "px";
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    while (parts.length < N()) parts.push(spawn(true));
    parts.length = N();
  }
  function spawn(any) {
    return { x: Math.random() * W, y: any ? Math.random() * H : H + 10, vx: (Math.random() - 0.5) * 0.12, vy: -(0.08 + Math.random() * 0.25),
      r: 0.6 + Math.random() * 1.6, a: 0.15 + Math.random() * 0.55, tw: Math.random() * Math.PI * 2 };
  }
  function frame(t) {
    requestAnimationFrame(frame);
    if (document.hidden || document.body.classList.contains("mode-holodesk")) return;
    if (t - last < 33) return;          // ~30 fps: leggero sulla CPU
    const dt = Math.min(3, (t - last) / 16.7); last = t;
    const mode = document.body.className;
    intensity += ((/mode-standby/.test(mode) ? 0.35 : 1) - intensity) * 0.05;
    g.clearRect(0, 0, W, H);
    // bagliore centrale che respira con la voce
    const cx = W / 2, cy = H * 0.46, R = Math.min(W, H) * (0.42 + level * 0.12);
    const grd = g.createRadialGradient(cx, cy, 0, cx, cy, R);
    grd.addColorStop(0, `rgba(47,228,255,${0.05 * intensity + level * 0.08})`); grd.addColorStop(1, "rgba(47,228,255,0)");
    g.fillStyle = grd; g.fillRect(0, 0, W, H);
    // onde d'energia (impulsi)
    pulses = pulses.filter(p => p.r < p.max);
    for (const p of pulses) {
      p.r += p.v * dt; const a = (1 - p.r / p.max) * p.a;
      g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.strokeStyle = `rgba(${p.c},${a})`; g.lineWidth = p.w; g.stroke();
    }
    // particelle e costellazioni
    for (const p of parts) {
      p.x += p.vx * dt; p.y += p.vy * dt * (1 + level * 2); p.tw += 0.03 * dt;
      if (p.y < -10 || p.x < -10 || p.x > W + 10) Object.assign(p, spawn(false));
    }
    g.lineWidth = 0.6;
    for (let i = 0; i < parts.length; i++) {
      const a = parts[i];
      for (let j = i + 1; j < parts.length; j++) {
        const b = parts[j], dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 120 * 120) { g.strokeStyle = `rgba(47,228,255,${(1 - Math.sqrt(d2) / 120) * 0.13 * intensity})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
      }
    }
    for (const p of parts) {
      const a = p.a * (0.6 + 0.4 * Math.sin(p.tw)) * intensity;
      g.fillStyle = `rgba(150,240,255,${a})`; g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill();
    }
  }
  window.FX = {
    pulse(color = "47,228,255", opts = {}) {
      const cx = opts.x ?? W / 2, cy = opts.y ?? H * 0.46;
      for (let i = 0; i < (opts.n || 2); i++) pulses.push({ x: cx, y: cy, r: 40 + i * 30, max: Math.hypot(W, H) * 0.6, v: 9 + i * 2, a: opts.a || 0.35, w: opts.w || 2, c: color });
    },
    set level(v) { level = Math.max(0, Math.min(1, v)); },
  };
  addEventListener("resize", resize); resize(); requestAnimationFrame(frame);
})();
