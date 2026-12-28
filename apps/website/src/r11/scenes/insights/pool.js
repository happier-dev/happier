// The way to an order as an inflatable obstacle course over a pool, as wide as the screen. Everybody who looked at the prices sets off;
// most of them fall in, and you see at which jump. The runners fall as often as the numbers say.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, isDark, press, run } from '../scene.js';
import { box, dot, figure, line, oval, someone } from './folk.js';

const SPAN = {
  '24 hours': { n: [941, 203, 39], was: [902, 41], between: ['1m 38s', '3m 12s'], whole: '4m 55s', every: 0.42 },
  '7 days': { n: [6422, 1438, 296], was: [6105, 254], between: ['1m 42s', '3m 06s'], whole: '4m 48s', every: 0.27 },
  '30 days': { n: [27310, 6118, 1229], was: [25980, 1117], between: ['1m 45s', '3m 01s'], whole: '4m 46s', every: 0.19 },
};
const STEPS = ['visited /pricing', 'signup_completed', 'checkout_completed'], KEYS = Object.keys(SPAN), START = '7 days', fmt = (n) => n.toLocaleString('en-US'), pct = (a, b) => ((a / b) * 100).toFixed(1);
const lost = (s, i) => `<b>${(100 - (s.n[i + 1] / s.n[i]) * 100).toFixed(1)}%</b> fall in here<small>The others need ${s.between[i]}</small>`;
const end = (s) => { const k = pct(s.n[2], s.n[0]), d = (k - pct(s.was[1], s.was[0])).toFixed(1); return `<b>${k}% get all the way,</b> in ${s.whole} (median). ${d < 0 ? '−' : '+'}${Math.abs(d)} pts on the period before.`; };

export const html = `<div class="po"><div class="po__p"><canvas aria-hidden="true"></canvas><ol>${STEPS.map((name, i) => `<li><b>${fmt(SPAN[START].n[i])}</b><span>${name}</span></li>`).join('')}</ol><div class="po__l">${[0, 1].map((i) => `<p>${lost(SPAN[START], i)}</p>`).join('')}</div></div>
  <div class="po__k" role="group" aria-label="Time window">${KEYS.map((k) => `<button type="button" aria-pressed="${k === START}">${k}</button>`).join('')}</div><p class="po__s ed-reserve"><span aria-live="polite">${end(SPAN[START])}</span>${reserveHTML(KEYS.map((k) => end(SPAN[k])))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.po'), canvas = el.querySelector('canvas'), counts = [...el.querySelectorAll('ol b')], falls = [...el.querySelectorAll('.po__l p')], says = el.querySelector('.po__s span'), keys = [...el.querySelectorAll('.po__k button')];
  let W, H, P, k, deck, sea, A, B0, B1, C0, balls, runners = [], drops = [], bits = [], born = 0, due = -9, span = SPAN[START], hammer = 0;
  const splash = (x) => { for (let i = 0; i < 12; i++) drops.push({ x: x + (hash(i, x) - 0.5) * 16, y: sea + 4 * k, vx: (hash(i, x + 1) - 0.5) * 190 * k, vy: -(90 + hash(i, x + 2) * 190) * k, r: (1.6 + hash(i, x + 3) * 3) * k }); };
  const hop = (p, x, y, high, time) => { p.a = 'hop'; p.from = [p.x, p.y]; p.to = [x, y]; p.high = high; p.time = time; p.k = 0; };
  const fall = (p) => { p.a = 'fall'; p.vy = -70 * k; p.vx = (hash(p.n, 9) - 0.4) * 90 * k; };
  function begin() { const p = { ...someone(born++), x: -30, y: deck, a: 'run', leg: 0 }; p.one = hash(p.n, 21) < span.n[1] / span.n[0]; p.two = hash(p.n, 22) < span.n[2] / span.n[1]; p.trip = Math.floor(hash(p.n, 23) * balls.length); p.hit = 0.25 + hash(p.n, 24) * 0.55; runners.push(p); return p; }
  function act(p, dt, t) {
    const v = 165 * k * p.pace;
    if (p.a === 'run') { p.x += v * dt; if (p.leg === 0 && p.x > A - 8 * k) hop(p, balls[0].x, balls[0].y, 40 * k, 0.42); else if (p.leg === 1 && p.x > B1) { p.leg = 2; } else if (p.leg === 2) { const q = (p.x - B1) / (C0 - B1); if (!p.two && q > p.hit) { hammer = t; fall(p); p.vx = 130 * k; } else if (q >= 1) { p.leg = 3; p.won = true; for (let i = 0; i < 26; i++) bits.push({ x: p.x + 60 * k, y: deck - 90 * k, vx: (hash(i, p.n) - 0.5) * 240 * k, vy: -(60 + hash(i, p.n + 1) * 200) * k, c: i % 5, s: i }); } } return; }
    if (p.a === 'hop') { p.k = Math.min(1, p.k + dt / p.time); const [x0, y0] = p.from, [x1, y1] = p.to; p.x = x0 + (x1 - x0) * p.k; p.y = y0 + (y1 - y0) * p.k - Math.sin(p.k * Math.PI) * p.high; if (p.k < 1) return; const i = p.on ?? 0; if (i < balls.length) { balls[i].dip = 1; if (!p.one && i === p.trip) { fall(p); return; } p.on = i + 1; if (p.on < balls.length) hop(p, balls[p.on].x, balls[p.on].y, 34 * k, 0.4); else hop(p, B0 + 16 * k, deck, 40 * k, 0.44); } else { p.a = 'run'; p.leg = 1; p.y = deck; } return; }
    if (p.a === 'fall') { p.vy += 620 * k * dt; p.x += p.vx * dt; p.y += p.vy * dt; if (p.y > sea + 30 * k) { splash(p.x); p.a = 'swim'; p.k = 0; } return; }
    p.k += dt; p.x -= 26 * k * dt; p.y = Math.min(sea + 74 * k + hash(p.n, 30) * (H - sea - 120 * k), p.y + 30 * k * dt); if (p.k > 7) p.gone = true;
  }
  const go = (dt, t) => { if (t > due) { due = t + span.every * (0.7 + hash(born, 40) * 0.6); begin(); } runners.forEach((p) => act(p, dt, t)); runners = runners.filter((p) => !p.gone && p.x < W + 50); };
  const lump = (c, x, y, w, h, one, two) => { box(c, x, y, w, h, one, 15 * k); const n = Math.max(1, Math.round(w / (46 * k))); for (let i = 0; i < n; i += 2) box(c, x + (w / n) * i, y, w / n, h, two, 15 * k); box(c, x + 8 * k, y + 5 * k, w - 16 * k, 6 * k, 'rgba(255,255,255,.4)', 3 * k); };
  const scene = {
    el, canvas, still: 5, threshold: 0.2,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.66 : clamp(W / 1500, 0.84, 1.12); deck = phone ? 196 : 206; sea = deck + 42 * k; const at = phone ? [0.19, 0.5, 0.63, 0.86] : [0.19, 0.46, 0.6, 0.83]; [A, B0, B1, C0] = at.map((q) => q * W);
      const n = phone ? 2 : 3, r = phone ? 25 : Math.min(44 * k, ((B0 - A) / n) * 0.33); balls = Array.from({ length: n }, (_, i) => ({ x: A + (B0 - A) * ((i + 0.5) / n), r, dip: 0 })); balls.forEach((b) => { b.y = sea - b.r * 1.25; });
      P = isDark() ? { sky: '#0b242f', sea: '#0a4250', wave: 'rgba(255,255,255,.2)', a: ['#e9a52f', '#f4c65b'], b: ['#d8503d', '#ef7a5f'], c: ['#3a9a68', '#63bd8b'], ball: '#dc4a3a', leg: '#26323c' } : { sky: '#c9eef2', sea: '#35b3c9', wave: 'rgba(255,255,255,.42)', a: ['#f2ab2c', '#ffd069'], b: ['#e2543f', '#ff8a6c'], c: ['#35a06b', '#70cc98'], ball: '#e84c3a', leg: '#31404c' };
      if (STILL) { runners = Array.from({ length: 14 }, (_, i) => ({ ...someone(i), x: i < 4 ? 30 + i * A * 0.2 : i === 4 ? balls[0].x : i === 5 ? balls[1].x : i < 12 ? A + hash(i, 1) * (B0 - A) : i === 12 ? B0 + 40 * k : C0 + 60 * k, y: i < 4 || i > 11 ? deck : i < 6 ? balls[i - 4].y : sea + (50 + hash(i, 2) * 70) * k, a: i > 5 && i < 12 ? 'swim' : 'run', k: 1, won: i === 13 })); }
    },
    frame(c, t, dt) {
      if (!STILL) { if (!born) { for (let past = -6; past < 0; past += 0.04) go(0.04, past); drops = []; bits = []; } go(dt, t); }
      box(c, 0, 0, W, H, P.sky);
      // Flags, the far ropes, then who runs, then the water in front of the balls.
      for (let i = 0; i < 1; i++) { const [x0, x1] = [A, B0]; line(c, [[x0, deck - 96 * k], [x0, deck]], '#fff', 4 * k); line(c, [[x1, deck - 96 * k], [x1, deck]], '#fff', 4 * k); const n = Math.round((x1 - x0) / (26 * k)); for (let j = 0; j < n; j++) { const q = (j + 0.5) / n, y = deck - 94 * k + Math.sin(q * Math.PI) * 22 * k, x = x0 + (x1 - x0) * q; c.fillStyle = [P.a[1], P.b[1], '#fff', P.c[1]][j % 4]; c.beginPath(); c.moveTo(x - 7 * k, y); c.lineTo(x + 7 * k, y); c.lineTo(x + Math.sin(t * 3 + j) * 2, y + 14 * k); c.fill(); } }
      const swing = Math.sin(t * 1.7) * 0.75, hx = B1 + (C0 - B1) * 0.5, hy = deck - 128 * k, len = 96 * k, mx = hx + Math.sin(swing) * (C0 - B1) * 0.42, my = hy + Math.cos(swing) * len; line(c, [[hx, hy], [mx, my]], '#fff', 5 * k); const punch = clamp(1 - (t - hammer) * 3); dot(c, mx, my, (22 + punch * 5) * k, P.a[0]); dot(c, mx - 7 * k, my - 7 * k, 5 * k, 'rgba(255,255,255,.55)'); line(c, [[B1, deck], [B1, hy], [C0, hy], [C0, deck]], '#fff', 6 * k);
      balls.forEach((b) => { b.dip = Math.max(0, b.dip - dt * 3.2); b.y = sea - b.r * 1.25 + Math.sin(b.dip * Math.PI) * 13 * k + Math.sin(t * 1.6 + b.x) * 2; dot(c, b.x, b.y + b.r, b.r, P.ball); oval(c, b.x - b.r * 0.35, b.y + b.r * 0.55, b.r * 0.26, b.r * 0.15, 'rgba(255,255,255,.5)', -0.6); });
      lump(c, B1 - 14 * k, deck + 2 * k, C0 - B1 + 28 * k, 17 * k, '#fff', '#dff3f6'); lump(c, -30, deck, A + 30, 52 * k, ...P.a); lump(c, B0, deck, B1 - B0, 52 * k, ...P.b); lump(c, C0, deck, W - C0 + 30, 52 * k, ...P.c);
      runners.forEach((p) => { if (p.a === 'swim') return; const size = 0.86 * k; if (p.a === 'fall') { c.save(); c.translate(p.x, p.y - 24 * k); c.rotate((p.y - deck) * 0.02); figure(c, p, 0, 24 * k, size, t, { arms: 'up', leg: P.leg }); c.restore(); } else figure(c, p, p.x, p.y, size, t, { walk: !STILL && p.a === 'run', arms: p.a === 'hop' || p.won ? 'up' : '', leg: P.leg }); });
      c.fillStyle = P.sea; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 12; x += 12) c.lineTo(x, sea + 3 * k + Math.sin(x * 0.022 + t * 1.5) * 3.4 * k); c.lineTo(W, H); c.fill();
      for (let r = 0; r < 5; r++) { c.strokeStyle = P.wave; c.lineWidth = 2; c.lineCap = 'round'; for (let x = (r * 87) % 190; x < W; x += 190) { const y = sea + (26 + r * 34) * k, q = x + Math.sin(t * 0.6 + r) * 14; c.beginPath(); c.moveTo(q, y); c.quadraticCurveTo(q + 9, y - 6, q + 18, y); c.quadraticCurveTo(q + 27, y + 6, q + 36, y); c.stroke(); } }
      runners.forEach((p) => { if (p.a !== 'swim') return; const y = p.y + Math.sin(t * 2.4 + p.n) * 2 * k, s = 0.95 * k; c.globalAlpha = clamp((7 - p.k) / 1.2) * ease(p.k * 4); oval(c, p.x, y + 1 * s, 15 * s, 6 * s, p.n % 2 ? '#fff' : P.a[1]); dot(c, p.x, y - 9 * s, 6.8 * s, p.skin); c.fillStyle = p.hair; c.beginPath(); c.arc(p.x, y - 10 * s, 7 * s, Math.PI, 0); c.fill(); dot(c, p.x - 2.6 * s, y - 8 * s, 0.95 * s, '#2b211d'); dot(c, p.x + 1.4 * s, y - 8 * s, 0.95 * s, '#2b211d'); c.lineWidth = 4 * s; c.strokeStyle = p.skin; c.beginPath(); c.ellipse(p.x, y + 1 * s, 13 * s, 5 * s, 0, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke(); }); c.globalAlpha = 1;
      drops = drops.filter((d) => { d.vy += 620 * k * dt; d.x += d.vx * dt; d.y += d.vy * dt; dot(c, d.x, d.y, d.r, '#fff'); return d.y < sea + 16 * k; }); bits = bits.filter((b) => { b.vy += 260 * k * dt; b.vx *= 0.985; b.x += b.vx * dt; b.y += b.vy * dt; c.save(); c.translate(b.x, b.y); c.rotate(t * 5 + b.s); box(c, -4 * k, -2.5 * k, 8 * k, 5 * k, ['#fff', P.a[1], P.b[1], P.c[1], '#fff'][b.c]); c.restore(); return b.y < deck + 40 * k; });
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { press(keys, i); span = SPAN[KEYS[i]]; counts.forEach((n, j) => { n.textContent = fmt(span.n[j]); }); falls.forEach((n, j) => { n.innerHTML = lost(span, j); }); says.innerHTML = end(span); }; });
  return run(scene);
}
