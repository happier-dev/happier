// The pad in the stationery shop, the one everybody tries the pens on. Hello hello, a loop, half a signature. Each pen is a kind of thing in the Store
// and writes the way that thing works: a theme changes colour, a workflow leaves steps behind, a widget leaves bars. Take one and scribble.
import { STILL, TAU, clamp, hash, isDark, run } from '../scene.js';
import { range, tell } from './parts.js';

const PENS = [
  { id: 'theme', name: 'Theme', hue: '#e8577e', line: '<b>A theme you try on.</b> The whole app wears it on this device, and nothing is saved until you keep it.' },
  { id: 'workflow', name: 'Workflow', hue: '#3f76e0', line: '<b>A workflow you read first.</b> Every step of the version you would get is there to look at.' },
  { id: 'widget', name: 'Widget', hue: '#2f9e64', line: '<b>A widget with your own numbers in it.</b> You see that before you add it.' },
  { id: 'design', name: 'Design', hue: '#e0862a', line: '<b>A design with its pictures.</b> Press one, and it fills your screen, in the app and on the web.' },
  { id: 'prompt', name: 'Prompt', hue: '#7a5fd0', line: '<b>A prompt, word for word.</b> What you read is what you get.' },
];
const WORDS = 'Read it twice. Then say what is missing, kindly, and what you would leave out. ', H = 430;
/** What people left on the pad before you, 2600 wide around the middle. */
const loops = (x, y, n, w, h) => `M${x} ${y}${range(n, () => `c${w * 1.5}-${h * 0.3} ${w * 0.7}-${h * 1.3} 0-${h}-${w * 0.7} ${h * 0.3}-${w * 0.2} ${h} ${w} ${h}`).join('')}`;
const heart = (x, y, s) => `M${x} ${y}c-${8 * s}-${14 * s}-${26 * s}-${2 * s} 0 ${18 * s} ${26 * s}-${20 * s} ${8 * s}-${32 * s} 0-${18 * s}`;
const smile = (x, y) => `M${x - 24} ${y}a24 24 0 1 0 48 0 24 24 0 1 0-48 0M${x - 8} ${y - 7}v5M${x + 8} ${y - 7}v5M${x - 11} ${y + 6}q11 12 22 0`;
const OLD = [
  [loops(-1240, 130, 11, 22, 34), '#3f76e0', 3], [loops(-690, 86, 7, 26, 40), '#22242c', 2.5], [loops(420, 110, 12, 20, 30), '#c23b57', 3], [loops(930, 200, 13, 22, 36), '#3f76e0', 2.5],
  ['M-1180 250q30-60 44-20t30-16 26 22 40-34 34 40 60-24', '#22242c', 3.5], [heart(-860, 268, 1.7), '#d5435f', 4], [smile(-560, 236), '#2f9e64', 3.5], ['M560 250l22-62 22 62-56-40h68z', '#e0862a', 3.5], [smile(1140, 90), '#e0862a', 3], [heart(320, 226, 1.1), '#d5435f', 3],
  ['M-400 90c30-40 70 20 34 34s-70-30-30-60 100 0 90 50-90 60-124 20', '#7a5fd0', 3], ['M760 262h150l-24-18M910 262l-24 18', '#22242c', 3], ['M1010 300l12 14 28-36M-1040 330l12 14 28-36M-990 330l12 14 28-36', '#2f9e64', 4.5],
];
const TESTS = [[-930, 196, 'hello hello', '#22242c', 30, -4], [660, 172, 'test', '#7a5fd0', 34, 3], [-430, 246, 'is this blue?', '#3f76e0', 26, -2], [760, 108, 'Greta was here', '#c23b57', 24, -3], [-1130, 60, 'oh, nice', '#e0862a', 26, 2], [1060, 262, 'HELLO', '#22242c', 34, -5]];
const pad = `<svg class="pn__old" viewBox="-1300 0 2600 ${H}" aria-hidden="true">${range(13, (i) => `<path d="M-2600 ${22 + i * 34}h5200" stroke="var(--rule)" stroke-width="1.500"/>`).join('')}<g fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="var(--old)">${OLD.map(([d, c, w]) => `<path d="${d}" stroke="${c}" stroke-width="${w}"/>`).join('')}</g><g opacity="var(--old)">${TESTS.map(([x, y, t, c, s, a]) => `<text x="${x}" y="${y}" font-size="${s}" fill="${c}" transform="rotate(${a} ${x} ${y})">${t}</text>`).join('')}</g></svg>`;
const pen = ({ id, name, hue }, i) => `<li><button type="button" aria-pressed="${!i}" data-p="${id}"><svg viewBox="0 0 60 200" aria-hidden="true"><path d="M30 2q6 0 7 10l5 26H18l5-26q1-10 7-10z" fill="${id === 'theme' ? 'url(#pn-rain)' : hue}"/><path d="M14 38h32v14H14z" fill="#d9dce3"/><path d="M12 52h36v170H12z" fill="${id === 'theme' ? 'url(#pn-rain)' : hue}"/><path d="M19 58v160" stroke="#fff" stroke-width="5" opacity=".35"/></svg><span>${name}</span></button></li>`;

export const html = `<div class="pn"><div class="pn__pad">${pad}<canvas role="img" aria-label="A pad to scribble on"></canvas><p class="pn__go" aria-hidden="true">Your turn. Scribble here.</p></div>
  <svg width="0" height="0" class="pn__d" aria-hidden="true"><linearGradient id="pn-rain" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8577e"/><stop offset=".3" stop-color="#f0a52e"/><stop offset=".55" stop-color="#2f9e64"/><stop offset=".8" stop-color="#3f76e0"/><stop offset="1" stop-color="#7a5fd0"/></linearGradient></svg>
  <ul class="pn__p" aria-label="Pens">${PENS.map(pen).join('')}</ul></div>
  <p class="sg-say ed-reserve"><span aria-live="polite">${PENS[0].line}</span>${PENS.map((p) => `<span class="ed-ghost" aria-hidden="true">${p.line}</span>`).join('')}</p>
  <p class="pn__n"><button type="button" class="pn__x">A fresh page</button></p>`;

export function mount(host) {
  const el = host.querySelector('.pn'), wall = el.querySelector('.pn__pad'), canvas = el.querySelector('canvas'), text = host.querySelector('.sg-say span'), buttons = [...el.querySelectorAll('.pn__p button')], ink = document.createElement('canvas'), g = ink.getContext('2d');
  let W = 0, h = 0, now = PENS[0], stroke = null, drawn = false, auto = 0, wait = 0.15, told = 0, dpr = 1;
  const pick = (p) => { now = p; buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.p === p.id))); tell(text, p.line); };
  /** One more bit of the line from the last point to here, in the pen's own way. `s.len` is how long the line is so far. */
  function mark(s, x, y) {
    const dx = x - s.x, dy = y - s.y, d = Math.hypot(dx, dy); if (d < 2) return; const from = s.len, a = Math.atan2(dy, dx); s.len += d; const dark = isDark();
    const every = (gap, f) => { for (let k = Math.ceil((from + 0.001) / gap); k * gap <= s.len; k++) { const v = (k * gap - from) / d; f(s.x + dx * v, s.y + dy * v, k); } };
    const line = (width, style) => { g.strokeStyle = style; g.lineWidth = width; g.lineCap = 'round'; g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(x, y); g.stroke(); };
    if (s.pen === 'theme') line(13, `hsl(${(330 + s.len * 0.55) % 360} ${dark ? 78 : 72}% ${dark ? 66 : 54}%)`);
    else if (s.pen === 'workflow') { line(4, dark ? '#7fa6f5' : '#3f76e0'); every(74, (px, py, k) => { g.fillStyle = dark ? '#7fa6f5' : '#3f76e0'; g.beginPath(); g.arc(px, py, 15, 0, TAU); g.fill(); g.fillStyle = dark ? '#10182c' : '#fff'; g.font = '600 16px Inter, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(((k - 1) % 9) + 1), px, py + 1); }); }
    else if (s.pen === 'widget') every(13, (px, py, k) => { const v = 12 + hash(k, s.seed) * 38; g.fillStyle = k % 7 === 3 ? (dark ? '#f3c065' : '#e0a030') : dark ? '#6fd09b' : '#2f9e64'; g.beginPath(); g.roundRect(px - 4, py - v + 14, 8, v, 3); g.fill(); });
    else if (s.pen === 'design') every(46, (px, py, k) => { g.save(); g.translate(px, py); g.rotate(a + k); g.fillStyle = ['#e0862a', '#e8577e', '#3f76e0', '#2f9e64'][k % 4]; const r = 12 + hash(k, s.seed) * 9; g.beginPath(); if (k % 3 === 0) g.arc(0, 0, r, 0, TAU); else if (k % 3 === 1) g.roundRect(-r, -r, r * 2, r * 2, 4); else { g.moveTo(0, -r * 1.2); g.lineTo(r * 1.1, r * 0.8); g.lineTo(-r * 1.1, r * 0.8); g.closePath(); } g.fill(); g.restore(); });
    else every(12.5, (px, py, k) => { const c = WORDS[(k - 1) % WORDS.length]; if (c === ' ') return; g.save(); g.translate(px, py); g.rotate(a); g.fillStyle = dark ? '#b8a6f5' : '#6a4fc4'; g.font = '600 22px Inter, sans-serif'; g.textAlign = 'center'; g.fillText(c, 0, 0); g.restore(); });
    s.x = x; s.y = y;
  }
  const start = (x, y, seed = Math.random() * 99) => ({ pen: now.id, x, y, len: 0, seed });
  const clear = () => g.clearRect(0, 0, W, h);
  /** Somebody tries this pen: big loops from left to right, the way everybody does. */
  const tryIt = (v, row) => { const wide = Math.min(W * 0.62, 860), turns = Math.max(3, Math.round(wide / 122)), k = v * turns * TAU, x0 = (W - wide) / 2; return [x0 + wide * v + Math.sin(k) * Math.min(74, wide * 0.17), h * (0.36 + row * 0.26) - Math.cos(k) * 46 * (0.7 + 0.3 * Math.sin(v * 9)) ]; };
  const whole = (row) => { const s = start(...tryIt(0, row), row); for (let i = 1; i <= 240; i++) mark(s, ...tryIt(i / 240, row)); };
  buttons.forEach((b, i) => { b.onclick = () => { drawn = true; pick(PENS[i]); clear(); if (STILL) { whole(0.5); scene.redraw(); } else { auto = 1e-6; stroke = null; told = 0.5; } }; });
  host.querySelector('.pn__x').onclick = () => { drawn = true; auto = 0; stroke = null; clear(); scene.redraw(); };
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('pointerdown', (e) => { if (!drawn) clear(); drawn = true; auto = 0; stroke = start(...at(e)); try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ } wall.dataset.own = ''; });
  canvas.addEventListener('pointermove', (e) => { if (!stroke || !e.buttons) return; (e.getCoalescedEvents?.() || [e]).forEach((x) => mark(stroke, ...at(x))); if (STILL) scene.redraw(); });
  ['pointerup', 'pointercancel'].forEach((t) => canvas.addEventListener(t, () => { stroke = null; }));
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    layout(w, hh, phone, r) { if (w === W && hh === h && r === dpr && drawn) return; W = w; h = hh; dpr = r; ink.width = Math.round(w * r); ink.height = Math.round(hh * r); g.setTransform(r, 0, 0, r, 0, 0); auto = 0; wait = 0.1; if (STILL) whole(0.5); },
    frame(c, t, dt) {
      if (auto) { const was = auto; auto = Math.min(1, auto + dt / 1.5); stroke ||= start(...tryIt(0, told), told); for (let v = was; v < auto; v += 0.004) mark(stroke, ...tryIt(v, told)); if (auto === 1) { auto = 0; stroke = null; wait = 0.7; } }
      else if (!drawn && !STILL) { wait -= dt; if (wait <= 0) { const n = (el.turn = (el.turn ?? -1) + 1); if (n && n % 2 === 0) clear(); pick(PENS[n % PENS.length]); told = n % 2; auto = 1e-6; } }
      c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(ink, 0, 0); if (auto && stroke) { c.setTransform(dpr, 0, 0, dpr, 0, 0); c.save(); c.translate(stroke.x, stroke.y); c.rotate(-0.55 + Math.sin(t * 20) * 0.04); c.fillStyle = now.hue; c.beginPath(); c.moveTo(0, 0); c.lineTo(9, 26); c.lineTo(-9, 26); c.fill(); c.fillStyle = '#d9dce3'; c.fillRect(-11, 26, 22, 10); c.fillStyle = now.hue; c.fillRect(-13, 36, 26, 120); c.fillStyle = 'rgba(255,255,255,.35)'; c.fillRect(-8, 40, 5, 112); c.restore(); }
      wall.style.setProperty('--go', clamp(drawn && 'own' in wall.dataset ? 0 : 1));
    },
  };
  run(scene);
}
