// A session somebody else may look at, as an aquarium as wide as the screen: the messages swim, the visitors stand in front of the glass,
// and none of them can put a hand in. Each visit counts. When all of them are used, or you take the link back, the lights go out.
import { STILL, TAU, clamp, ease, hash, lerp, run, set } from '../scene.js';
import { box, dot } from '../monitoring/paint.js';

const SAID = [['Maya', 'Make checkout retry with backoff'], ['Claude Code', 'Capped at three attempts'], ['Jules', 'Also cover the 502'], ['Claude Code', 'Good catch. It retries too'], ['Claude Code', 'All checkout tests pass']];
const START = 12, MOST = 50, T = { count: 26, dark: 7 };
const OPEN = 'Look around. Nothing can be touched.', USED = 'All 50 visits are used. The link is closed.', GONE = 'You took the link back. Nobody gets in.';

export const html = `<div class="aq"><canvas aria-hidden="true"></canvas>${SAID.map(([who, text], i) => `<p class="aq__m" data-n="${i}"${who === 'Claude Code' ? ' data-agent' : ''}><b>${who}</b>${text}</p>`).join('')}
  <div class="aq__s"><p><b>Fix checkout retries</b><span>Read-only link · 7 days</span></p><p class="aq__n"><b>${START}</b><span>of ${MOST} visits</span></p><p class="aq__t" aria-live="polite">${OPEN}</p></div>
  <button type="button" class="aq__k">Take the link back</button></div>`;

export function mount(host) {
  const el = host.querySelector('.aq'), canvas = el.querySelector('canvas'), notes = [...el.querySelectorAll('.aq__m')], count = el.querySelector('.aq__n b'), tell = el.querySelector('.aq__t'), key = el.querySelector('.aq__k');
  let W, H, floor, small, light = 1, base = START, off = false, clock = STILL ? 8 : 0;
  const weed = (c, x, h, hue, t, w) => { c.strokeStyle = hue; c.lineWidth = w; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, floor + 4); for (let k = 1; k <= 6; k++) c.lineTo(x + Math.sin(t * 0.9 + k * 0.8 + x) * k * 3.2, floor - (h * k) / 6); c.stroke(); };
  function fish(c, x, y, s, dir, hue, t) { c.save(); c.translate(x, y); c.scale(dir * s, s); const wag = Math.sin(t * 7 + x * 0.05) * 5; c.fillStyle = hue; c.beginPath(); c.ellipse(0, 0, 17, 9, 0, 0, TAU); c.fill(); c.beginPath(); c.moveTo(-13, 0); c.lineTo(-28, -9 + wag); c.lineTo(-24, wag); c.lineTo(-28, 9 + wag); c.fill(); dot(c, 9, -2, 1.9, '#07222c'); c.restore(); }
  /** Somebody seen from behind, looking up at the glass. */
  function guest(c, x, h, n, t) { const y = H - h, sway = Math.sin(t * 0.8 + n * 2) * 2, r = h * 0.17; c.fillStyle = '#04161d'; c.beginPath(); c.arc(x + sway, y + r, r, 0, TAU); c.fill(); if (n % 3 === 1) dot(c, x + sway, y - r * 0.35, r * 0.5, '#04161d'); if (n % 4 === 2) box(c, x + sway - r * 1.12, y + r * 0.5, r * 2.24, r * 1.9, '#04161d', r); box(c, x - h * 0.29, y + r * 2.1, h * 0.58, h, '#04161d', h * 0.18); c.strokeStyle = `rgba(150,225,235,${0.3 * light})`; c.lineWidth = 1.6; c.beginPath(); c.arc(x + sway, y + r, r - 0.8, Math.PI * 1.08, Math.PI * 1.92); c.stroke(); }
  const scene = {
    el, canvas, still: 8, threshold: 0.25,
    layout(w, h, phone) {
      W = w; H = h; floor = H - (phone ? 118 : 138); small = Array.from({ length: phone ? 14 : 34 }, (_, i) => ({ y: 60 + hash(i, 1) * (floor - 130), v: (22 + hash(i, 2) * 34) * (hash(i, 3) > 0.5 ? 1 : -1), at: hash(i, 4) * (W + 200), s: 0.5 + hash(i, 5) * 0.7, hue: ['#f6b04a', '#f07f5f', '#7fd8d0', '#f3e3a0', '#9ab8ff'][i % 5] }));
    },
    frame(c, t, dt) {
      clock += dt; if (!off && clock > T.count + T.dark) { clock = 0; base = START; }
      const closed = off || clock > T.count, used = Math.min(MOST, base + Math.floor((clock / T.count) * (MOST - base + 1)));
      light = STILL ? (closed ? 0 : 1) : clamp(light + (closed ? -1 : 1) * dt * 1.6); el.style.setProperty('--light', light.toFixed(2)); el.toggleAttribute('data-shut', closed);
      if (!off) set(count, String(used)); set(tell, off ? GONE : closed ? USED : OPEN);
      const g = c.createLinearGradient(0, 0, 0, floor); g.addColorStop(0, `rgba(66,196,205,${0.95 * light})`); g.addColorStop(0.5, `rgba(20,126,150,${0.95 * light})`); g.addColorStop(1, `rgba(8,72,98,${0.95 * light})`); box(c, 0, 0, W, floor + 20, '#06242f'); c.fillStyle = g; c.fillRect(0, 0, W, floor + 20);
      // Light from above.
      for (let i = 0; i < 9; i++) { const x = ((i + 0.5) / 9) * W + Math.sin(t * 0.25 + i) * 40, a = (0.05 + 0.05 * Math.sin(t * 0.6 + i * 1.7)) * light; c.fillStyle = `rgba(220,255,250,${Math.max(0, a)})`; c.beginPath(); c.moveTo(x - 26, 0); c.lineTo(x + 40, 0); c.lineTo(x + 210, floor); c.lineTo(x + 40, floor); c.fill(); }
      for (let i = 0; i < Math.ceil(W / 38); i++) if (hash(i, 9) > 0.42) weed(c, i * 38 + hash(i, 6) * 26, 40 + hash(i, 7) * (floor * 0.34), ['#1d7f6a', '#2f9b72', '#146a6c', '#b2566a'][i % 4], t, 5 + hash(i, 8) * 6);
      for (let i = 0; i < W / 60; i++) dot(c, i * 60 + hash(i, 11) * 40, floor + 10, 12 + hash(i, 12) * 22, ['#0b4a5b', '#0d5a66', '#0a3f50'][i % 3]);
      for (const f of small) { const span = W + 200, x = (((f.at + f.v * t) % span) + span) % span - 100; fish(c, x, f.y + Math.sin(t * 0.8 + f.at) * 9, f.s, Math.sign(f.v), f.hue, t); }
      for (let i = 0; i < 22; i++) { const k = (t * 0.09 + hash(i, 14)) % 1, x = Math.round(hash(i, 15) * 6) * (W / 6) + Math.sin(t * 2 + i) * 6 + hash(i, 16) * 18; c.strokeStyle = `rgba(230,255,255,${0.4 * light})`; c.lineWidth = 1.4; c.beginPath(); c.arc(x, floor * (1 - k), 2 + hash(i, 17) * 4, 0, TAU); c.stroke(); }
      // In the dark the glass goes black; then the ones in front of it.
      if (light < 1) box(c, 0, 0, W, floor + 34, `rgba(4,20,27,${0.86 * (1 - light)})`);
      box(c, 0, floor + 18, W, H, '#0a2833'); box(c, 0, floor + 18, W, 5, '#174a5a');
      const room = Math.max(5, Math.floor(W / 128)), gone = ease(1 - light);
      for (let i = 0; i < room; i++) { const h = (W < 820 ? 104 : 126) * (0.78 + hash(i, 21) * 0.34), side = i < room / 2 ? -1 : 1, home = ((i + 0.5 + (hash(i, 22) - 0.5) * 0.5) / room) * W, wait = STILL ? 1 : clamp((Math.min(clock, 6) - hash(i, 23) * 4) / 1.6); guest(c, lerp(home, side < 0 ? -90 : W + 90, Math.max(gone, 1 - ease(wait))), h, i, t); }
      // The messages: three lanes, each with one speed and one direction, so they never swim into each other.
      notes.forEach((node, i) => { const lane = i % 3, dir = lane === 1 ? -1 : 1, span = W + 420, start = [0.62, 0.86, 0.3, 0.12, 0.36][i], x = (((start * span + dir * t * (17 + lane * 3)) % span) + span) % span - 330, y = floor * (W < 820 ? [0.4, 0.57, 0.74, 0.4, 0.57][i] : [0.46, 0.64, 0.8, 0.46, 0.64][i]); node.dataset.dir = dir; node.style.transform = `translate(${x.toFixed(1)}px, ${(y + Math.sin(t * 0.9 + i * 2) * 7).toFixed(1)}px)`; });
    },
  };
  key.onclick = () => { off = !off; clock = 0; key.textContent = off ? 'Make a new link' : 'Take the link back'; base = 0; if (STILL) scene.redraw(); };
  run(scene);
}
