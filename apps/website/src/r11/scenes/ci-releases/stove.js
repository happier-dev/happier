// Sunday morning. Every job of the run is a pan on one long stove, with a pancake in it. One burns. "Re-run failed jobs" makes that one again and the last pan
// that had to wait for it; "Re-run all jobs" throws eleven good pancakes into the air. The burnt one sticks to the wall for a while.
import { STILL, TAU, clamp, ease, hash, lerp, outExpo, run } from '../scene.js';
import { box, bubble, cross, keys, line, logos, oval, robot, says, tell, thrown, tick, words } from './parts.js';

const SAY = {
  cook: 'Every job has its own pan, and all of them cook at once.',
  burnt: '<b>Unit tests failed.</b> Deploy waits for it.',
  failed: '<b>Re-run failed jobs.</b> The good ones stay. The burnt one and what waited for it go again.',
  all: '<b>Re-run all jobs.</b> You can do that, too. All of them go again.',
};
const LEFT = ['Lint', 'Types', 'Build', 'Links', 'Images'], RIGHT = ['Chrome', 'Safari', 'Phone', 'Search'];
/** Seconds: the middle one is burnt, somebody decides, the round is over. */
const BURNT = 1.3, DECIDE = 3.1, ROUND = 9.4;

export const html = `<div class="ci-st"><canvas aria-hidden="true"></canvas>${keys('What runs again', [['failed', 'Re-run failed jobs'], ['all', 'Re-run all jobs']], 'failed')}${says(SAY.failed, Object.values(SAY))}</div>`;

export function mount(host) {
  const el = host.querySelector('.ci-st'), canvas = el.querySelector('canvas'), say = el.querySelector('.ci-say span'), buttons = [...el.querySelectorAll('button')];
  let W, H, k, top, pans = [], mid = 0, mode = '', at = 0, now = 0, art = {}, ink = {};
  const press = (m) => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === m)));
  const choose = (m) => { if (now < BURNT || mode) { now = scene.t0 = BURNT; } mode = m; at = now; press(m); };
  /** One pan: `heat` 0 is batter, 1 is golden, 2 is coal; `up` is how high it flies (0 to 1), `gone` is one that left. */
  function pan(c, p, { heat, up = 0, spin = 0, size = 1, flame }) {
    const y = top - 15 * k; if (flame) for (let i = -3; i <= 3; i++) { const h = (9 + 5 * Math.sin(now * 13 + i * 1.7 + p.x)) * k; c.fillStyle = i % 2 ? '#6fb4ff' : '#3f8df5'; c.beginPath(); c.ellipse(p.x + i * 13 * k, y + 20 * k, 5 * k, h, 0, 0, TAU); c.fill(); }
    line(c, [[p.x + 54 * k, y + 5 * k], [p.x + 92 * k, y - 5 * k]], '#20222b', 10 * k); box(c, p.x - 62 * k, y - 1 * k, 124 * k, 17 * k, '#2d303b', [0, 0, 30 * k, 30 * k]); oval(c, p.x, y, 64 * k, 14 * k, '#454957'); oval(c, p.x, y + 1.5 * k, 57 * k, 11 * k, '#23252e');
    if (size > 0) { const [r1, g1, b1] = heat < 1 ? [lerp(250, 233, heat), lerp(228, 168, heat), lerp(170, 78, heat)] : [lerp(233, 44, heat - 1), lerp(168, 32, heat - 1), lerp(78, 30, heat - 1)], hue = `rgb(${r1 | 0},${g1 | 0},${b1 | 0})`, cy = y - 3 * k - up * 132 * k, ry = up > 0 ? (9 + 36 * Math.abs(Math.sin(spin))) * k : 9 * k, rx = 50 * k * size; oval(c, p.x, cy + 5 * k, rx, ry * size, heat > 1.5 ? '#1c1615' : '#c98a3d'); oval(c, p.x, cy, rx, ry * size, hue); if (heat > 0.8 && heat < 1.4) oval(c, p.x, cy, rx * 0.78, ry * 0.74 * size, 'rgba(170,96,28,.3)'); }
  }
  /** The plate under a pan: the job's name and how it stands. */
  function plate(c, p, state) {
    const w = p.w, x = p.x - w / 2, y = top + 27 * k; box(c, x, y, w, 34 * k, state === 'no' ? '#fbe0d8' : '#fff6e4', 9 * k); const cx = x + 18 * k, cy = y + 17 * k;
    if (state === 'ok') tick(c, cx, cy, 8.5 * k); else if (state === 'no') cross(c, cx, cy, 8.5 * k); else { c.strokeStyle = state === 'wait' ? '#a99e8c' : '#c98a1c'; c.lineWidth = 2.6 * k; c.beginPath(); c.arc(cx, cy, 7 * k, state === 'wait' ? 0 : now * 5, (state === 'wait' ? TAU : now * 5 + 4.4)); c.stroke(); }
    words(c, p.name, x + 33 * k, cy + 1, 14.5 * k, '#2b2620', { align: 'left', weight: 550 });
  }
  const scene = {
    el, canvas, still: 7.6, threshold: 0.35,
    async layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.78 : clamp(W / 1500, 0.86, 1); top = H - 92 * k; art = await logos(60, []); const css = getComputedStyle(el); ink = Object.fromEntries(['stove', 'tile', 'joint', 'plate'].map((q) => [q, css.getPropertyValue(`--${q}`).trim()]));
      const n = Math.max(3, Math.floor(W / ((phone ? 158 : 172) * k))) | 1, gap = W / n; mid = phone ? 1 : n >> 1; const c = canvas.getContext('2d'); c.font = `550 ${14.5 * k}px Inter, sans-serif`;
      pans = Array.from({ length: n }, (_, i) => { const name = i === mid ? 'Unit tests' : i === n - 1 ? 'Deploy' : i < mid ? LEFT[(mid - 1 - i) % LEFT.length] : RIGHT[(i - mid - 1) % RIGHT.length]; return { x: gap * (i + 0.5), name, w: c.measureText(name).width + 46 * k, done: 0.55 + hash(i, 3) * 1.5, again: 1.7 + hash(i, 9) * 1.3, last: i === n - 1 }; });
    },
    frame(c, t) {
      if (scene.t0 === undefined) scene.t0 = 0; if (scene.lastT !== undefined && !STILL) now += Math.max(0, t - scene.lastT); else if (STILL) now = scene.still; scene.lastT = t;
      if (STILL && !mode) { mode = 'failed'; at = 3.9; } else if (!mode && now > DECIDE) { mode = 'failed'; at = now; press('failed'); }
      const u = mode ? now - at : -1; if (!STILL && u > ROUND - DECIDE + (mode === 'all' ? 0.6 : 0)) { mode = ''; now = 0; }
      tell(say, mode ? SAY[mode] : now > BURNT ? SAY.burnt : SAY.cook);
      const p0 = pans[mid], [wx, wy] = [W < 820 ? W - 44 : p0.x + 250 * k, W < 820 ? 128 * k : 96 * k];
      // The tiles, and in front of them the stove, both as wide as the screen.
      let bot = 0; const edge = 34 * k, tile = 46 * k; box(c, 0, edge, W, top - edge, ink.tile); c.fillStyle = ink.joint; for (let y = edge; y < top; y += tile) c.fillRect(0, y, W, 2); for (let x = W / 2 % tile; x < W; x += tile) c.fillRect(x, edge, 2, top - edge); box(c, 0, edge - 9 * k, W, 10 * k, ink.joint);
      // The burnt one leaves, sticks to the wall, and slides down behind the stove.
      const leave = clamp((u - 0.75) / 0.5);
      if (mode === 'failed' && leave >= 1) { const s = u - 1.25, y = wy + (s < 1 ? 0 : (s - 1) ** 1.7 * 13 * k); c.save(); c.globalAlpha = 0.28; box(c, wx - 17 * k, wy, 34 * k, Math.max(0, y - wy), '#7a4a26', 17 * k); c.restore(); if (y < top) { oval(c, wx + 3 * k, y + 3 * k, 40 * k, 37 * k, 'rgba(30,14,8,.22)'); oval(c, wx, y, 40 * k, 37 * k, '#2c201e'); oval(c, wx - 8 * k, y - 9 * k, 15 * k, 12 * k, '#43312c'); } }
      // Whoever makes it again comes up behind the pan.
      if (mode === 'failed') { bot = ease(u / 0.5) * (1 - ease((u - 5) / 0.5)); const rx = p0.x - 92 * k, ry = top + 16 * k + (1 - bot) * 160 * k, pour = u > 1.35 && u < 2.05, hand = u < 1.2 ? [p0.x - 26 * k, top - (22 + 60 * Math.sin(leave * Math.PI)) * k] : pour ? [p0.x - 12 * k, top - 74 * k] : [p0.x - 44 * k, top - 26 * k]; if (bot > 0) { robot(c, 'claude', rx, ry, 148 * k, art, { arms: [[rx - 48 * k, ry - 22 * k], bot > 0.9 ? hand : [rx + 40 * k, ry - 30 * k]] }); c.fillStyle = '#fff'; c.beginPath(); c.ellipse(rx, ry - 164 * k, 36 * k, 20 * k, 0, 0, TAU); c.fill(); box(c, rx - 25 * k, ry - 166 * k, 50 * k, 27 * k, '#fff', 4 * k); box(c, rx - 25 * k, ry - 146 * k, 50 * k, 4 * k, '#d9d2c4'); if (bot > 0.9) { if (pour) { box(c, p0.x - 22 * k, top - 82 * k, 28 * k, 20 * k, '#aab3c4', [2, 2, 9, 9]); line(c, [[p0.x + 3 * k, top - 68 * k], [p0.x + 6 * k, top - 20 * k]], '#fae4aa', 7 * k); } else line(c, [hand, [hand[0] + 34 * k, hand[1] + 8 * k]], '#aab3c4', 8 * k); } } }
      box(c, 0, top - 27 * k, W, 32 * k, ink.plate); box(c, 0, top + 4 * k, W, H - top, ink.stove); box(c, 0, top + 4 * k, W, 5 * k, 'rgba(0,0,0,.16)'); box(c, 0, top + 74 * k, W, 6 * k, 'rgba(255,255,255,.2)');
      pans.forEach((p, i) => {
        let heat = 0, size = 1, up = 0, spin = 0, state = 'run', flame = true; const cook = (s, end, off = 0) => { heat = clamp(s / end); if (s >= end) { heat = 1; state = 'ok'; flame = false; } const q = (s + off) % 1.05; if (s > 0.15 && s < end && q < 0.72) { up = Math.sin((q / 0.72) * Math.PI) * 0.8; spin = (q / 0.72) * TAU; } };
        const again = mode === 'all' ? u - 0.75 : 0;
        if (mode === 'all') { if (u < 0.7) { const q = clamp((u - hash(i, 5) * 0.25) / 0.45); up = q * 3.4; spin = q * 9; heat = i === mid ? 2 : p.last ? 0 : 1; if (p.last) size = 0; state = i === mid ? 'no' : p.last ? 'wait' : 'ok'; flame = false; } else if (p.last) { const s = u - 4.3; if (s > 0) cook(s, 1.1); else { size = 0; state = 'wait'; flame = false; } } else { size = ease(again / 0.3); cook(again, p.again, hash(i, 2)); } }
        else if (p.last) { const s = mode === 'failed' ? u - 3.7 : -1; if (s > 0) { size = ease(s / 0.25); cook(s, 1.15); } else { size = 0; state = 'wait'; flame = false; } }
        else if (i === mid) { if (mode === 'failed' && u > 0.75) { const s = u - 1.45; if (s > 0) { size = ease(s / 0.5); cook(s - 0.3, 1.9); } else { size = 0; flame = false; } } else { heat = clamp(now / BURNT) * 2; state = now > BURNT ? 'no' : 'run'; flame = now < BURNT + 0.4; } }
        else { cook(now, p.done, hash(i, 2)); if (now < 0.3) size = ease(now / 0.3); }
        pan(c, p, { heat, up, spin, size, flame }); plate(c, p, state);
        if (i === mid && heat > 1.2) for (let q = 0; q < 6; q++) { const r = (now * 0.5 + q / 6) % 1; c.globalAlpha = (1 - r) * 0.42 * clamp(heat - 1); oval(c, p.x + Math.sin(r * 5 + q) * 16 * k, top - (24 + r * 170) * k, (13 + r * 28) * k, (12 + r * 24) * k, '#7f7a7c'); c.globalAlpha = 1; }
      });
      if (mode === 'failed' && leave > 0 && leave < 1) { const [x, y] = thrown([p0.x, top - 20 * k], [wx, wy], 60 * k, leave); oval(c, x, y, 42 * k, lerp(11, 37, leave) * k * (0.55 + 0.45 * Math.abs(Math.cos(leave * 9))), '#2c201e'); }
      if (mode === 'failed') bubble(c, 'Same batter. Less heat.', p0.x - 66 * k, top - 158 * k, 16 * k, outExpo((u - 1.4) * 2) * (1 - ease((u - 4.6) / 0.3)), { side: W < 820 ? 1 : -1 });
    },
  };
  buttons.forEach((b) => { b.onclick = () => { if (STILL) { mode = b.dataset.k; at = scene.still - (mode === 'all' ? 2.4 : 3.7); press(mode); scene.redraw(); } else choose(b.dataset.k); }; });
  return run(scene);
}
