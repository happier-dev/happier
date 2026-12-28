// A flock from above. Every bird is an agent, in the colours of its maker: one in front, a lead at the tip of every wing of crews, and
// all of them turn when the first one turns. It follows your pointer. The bigger the job, the bigger the flock.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, ink, isDark, lerp, press, run } from '../scene.js';
import { MIX, hues, logos } from './crowd.js';

/** 1, then 2 x (1 + 6) more, then 12 x (1 + 16): gather() places them. */
const JOBS = [
  { name: 'Fix a typo', says: '<b>One agent.</b> A small job stays small.' },
  { name: 'Ship the new checkout', says: '<b>15 agents.</b> One lead and two crews.' },
  { name: 'Move 240 screens', says: '<b>205 agents.</b> One lead, twelve crews, each with a lead of its own.' },
];
const BIG = JOBS.length - 1, PLAY = [1.2, 3.8];

export const html = `<div class="sw-fl"><canvas aria-hidden="true"></canvas><p class="sw-fl__n"><b>Your lead</b>The one you talk to</p>
  <div class="sw-fl__f"><div class="sw-k" role="group" aria-label="How big is the job?">${JOBS.map((j, i) => `<button type="button" aria-pressed="${i === BIG}">${j.name}</button>`).join('')}</div><p class="sw-say ed-reserve"><span>${JOBS[BIG].says}</span>${reserveHTML(JOBS.map((j) => j.says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-fl'), canvas = el.querySelector('canvas'), label = el.querySelector('.sw-fl__n'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.sw-say span');
  const birds = [], sprites = new Map(), past = new Float32Array(600); let W, H, k, mid, hue, marks, dots = 1, job = STILL ? BIG : 0, held = false, head = 0, step = 0, aim = null, lead = { x: 0, y: 0 };
  /** The flock is a wedge of wedges: crew leads on two long arms, each with two short arms of its own. Geese don't count: one arm is longer. */
  function gather() {
    birds.length = 0; const add = (dx, dy, size, from, n) => birds.push({ dx, dy, size, from, e: n ? MIX[Math.floor(hash(n, 4) * MIX.length)] : 'claude', s: hash(n, 5), in: STILL ? 1 : 0 });
    add(0, 0, 38, 0, 0); let up = 0, down = 0;
    for (let i = 0; i < 12; i++) {
      const high = i % 2 === 0 || i > 8, far = high ? ++up : ++down, first = i < 2 ? 1 : 2; const x = 74 - far * 212, y = high ? -(30 + far * 41) : 30 + far * 43, spread = far < 3 ? 8.4 : 11.2; add(x, y, 27, first, i + 1);
      for (let j = 0; j < 16; j++) { const arm = j % 2 ? 1 : -1, back = Math.floor(j / 2) + 1; add(x - 8 - back * 23, y + arm * (3 + back * spread), 17.5, i < 2 && j < 6 ? 1 : 2, 20 + i * 20 + j); }
    }
  }
  const go = (i) => { job = i; press(keys, i); if (says.innerHTML !== JOBS[i].says) says.innerHTML = JOBS[i].says; };
  /** One bird from above, flying to the right: narrow wings that beat, a head, a forked tail, and its maker's mark on its back. */
  function draw(c, b, x, y, beat) {
    const s = b.size * k, f = 0.92 + 0.2 * beat, lag = 0.1 * beat;
    c.fillStyle = hue(b.e); c.beginPath();
    for (const w of [-f, f]) { c.moveTo(x + s * 0.36, y); c.quadraticCurveTo(x + s * 0.42, y + s * 0.5 * w, x + s * (0.3 - lag), y + s * 0.72 * w); c.quadraticCurveTo(x - s * 0.02, y + s * 1.12 * w, x - s * (0.62 + lag), y + s * 1.36 * w); c.quadraticCurveTo(x - s * 0.2, y + s * 0.84 * w, x - s * 0.16, y + s * 0.62 * w); c.quadraticCurveTo(x - s * 0.18, y + s * 0.4 * w, x - s * 0.34, y); }
    c.moveTo(x - s * 0.5, y); c.lineTo(x - s * 1.12, y - s * 0.26); c.lineTo(x - s * 0.92, y); c.lineTo(x - s * 1.12, y + s * 0.26); c.fill();
    c.beginPath(); c.ellipse(x - s * 0.04, y, s * 0.66, s * 0.35, 0, 0, 7); c.ellipse(x + s * 0.6, y, s * 0.24, s * 0.2, 0, 0, 7); c.fill(); c.beginPath(); c.moveTo(x + s * 0.78, y - s * 0.09); c.lineTo(x + s * 1.02, y); c.lineTo(x + s * 0.78, y + s * 0.09); c.fill();
    const m = s * 0.6; c.drawImage(marks[b.e], x - s * 0.04 - m / 2, y - m / 2, m, m);
  }
  /** Every wing position of every kind of bird is drawn once. */
  function bird(c, b, x, y, t) {
    const n = Math.round((Math.sin(t * (b.size > 20 ? 5.5 : 7.5) + b.s * 6 - b.dx * 0.012) + 1) * 5), key = `${b.e}|${b.size}|${n}`, r = Math.ceil(b.size * k * 1.6);
    if (!sprites.has(key)) { const s = document.createElement('canvas'); s.width = s.height = r * 2 * dots; const to = s.getContext('2d'); to.scale(dots, dots); draw(to, b, r, r, n / 5 - 1); sprites.set(key, s); }
    c.drawImage(sprites.get(key), x - r, y - r, r * 2, r * 2);
  }
  gather();
  const scene = { el, canvas, still: 4, threshold: 0.1,
    async layout(w, h, phone, dpr) { sprites.clear(); dots = dpr; W = w; H = h; k = phone ? 0.6 : clamp(W / 1700, 0.78, 1.04); hue = hues(el); mid = phone ? H * 0.56 : H - 148; lead = { x: W * (phone ? 0.74 : 0.7), y: mid }; marks = await logos(MIX, 54 * dpr, (e) => (isDark() && e !== 'antigravity' ? '#1a1613' : '#ffffff')); past.fill(lead.y); },
    frame(c, t, dt) {
      if (!STILL && !held) { const i = t < PLAY[0] ? 0 : t < PLAY[1] ? 1 : BIG; if (i !== job) go(i); }
      const home = [W * (W < 820 ? 0.74 : 0.7) + Math.sin(t * 0.31) * 26, mid + Math.sin(t * 0.62) * 18], to = aim && !STILL ? aim : home, near = 1 - Math.exp(-dt * 1.5);
      lead.x = lerp(lead.x, clamp(to[0], W * 0.42, W * 0.86), near); lead.y = lerp(lead.y, clamp(to[1], mid - 90, mid + 70), near);
      for (step += dt; step >= 1 / 60; step -= 1 / 60) { head = (head + 1) % 600; past[head] = lead.y; }
      c.strokeStyle = ink(0.09); c.lineWidth = 1; for (let i = 0; i < 16; i++) { const speed = 130 + hash(i, 1) * 150, long = 50 + hash(i, 2) * 130, x = W + long - ((t * speed + hash(i, 3) * (W + 400)) % (W + long + 200)), y = hash(i, 4) * H; c.beginPath(); c.moveTo(x, y); c.lineTo(x + long, y); c.stroke(); }
      for (let i = birds.length - 1; i >= 0; i--) {
        const b = birds[i], on = b.from <= job; b.in = STILL ? +on : clamp(b.in + (on ? dt / (1.3 + b.s * 0.5 - b.dx / 2400) : -dt / 0.9)); if (!b.in) continue;
        // A bird turns when the wind of the one in front reaches it.
        const dx = b.dx * k, was = past[(head - Math.min(590, Math.round(-dx / 7)) + 600) % 600], away = (1 - ease(b.in)) * (W * 0.62), x = lead.x + dx - away + Math.sin(t * 1.1 + b.s * 40) * 2.4, y = was + b.dy * k + Math.sin(t * 1.4 + b.s * 30) * 2.4 + (1 - ease(b.in)) * (b.s - 0.5) * H * 0.5;
        if (x < -30) continue; bird(c, b, x, y, t);
      }
      label.style.transform = W < 820 ? `translate(${lead.x.toFixed(1)}px, ${(lead.y + 40).toFixed(1)}px) translateX(-50%)` : `translate(${(lead.x + 52 * k).toFixed(1)}px, ${lead.y.toFixed(1)}px) translateY(-50%)`;
    } };
  el.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); if (e.clientY < r.bottom) aim = [e.clientX - r.left, e.clientY - r.top]; else aim = null; });
  el.addEventListener('pointerleave', () => { aim = null; });
  keys.forEach((key, i) => { key.onclick = () => { held = true; says.setAttribute('aria-live', 'polite'); go(i); scene.redraw(); }; });
  return run(scene);
}
