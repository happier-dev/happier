// Watching paint dry. The wall is the run, every stripe a job, and a sign on each says "Wet paint" until it isn't. In front sits everybody who has to see it.
// Send them out for some air: the wall goes on, and the tab at the bottom counts.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, ease, hash, lerp, run } from '../scene.js';
import { behind, box, cross, disc, keys, line, says, tell, tick, words } from './parts.js';

const HUES = ['#e9795a', '#f0a63c', '#e3c24a', '#6fae6a', '#3f9aa0', '#4a7fd0', '#8a6cc8', '#c9628f'];
const JOBS = [['Lint', 48], ['Types', 130], ['Build', 252], ['Unit tests', 182], ['API tests', 161], ['Chrome', 415], ['Safari', 451], ['Phone', 388], ['Links', 35], ['Images', 74]];
const HAIR = ['#3b2a20', '#c98b3f', '#1d1a1c', '#a63f2a', '#8d8a88', '#59382a'], CLOTH = ['#5b82f2', '#e07a6a', '#3f9b74', '#e8a13a', '#8d6bd1', '#5b6b7d', '#2f9aa8'];
const SAY = { stay: 'You could sit here. Many people do.', go: '<b>Everybody out.</b> The wall says it by itself, and so does the tab.' };
const ROUND = 12;
const clock = (s) => `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, '0')}s`;

export const html = `<div class="ci-pt"><canvas aria-hidden="true"></canvas>
  <p class="aui ci-tab">${icon('workflow', 17)}<b>Actions</b><span data-n>Running 4 · Failed 1</span></p>
  ${keys('Do you have to watch?', [['stay', 'Sit and watch'], ['go', 'Do something nice']], 'go')}${says(SAY.go, Object.values(SAY))}</div>`;

export function mount(host) {
  const el = host.querySelector('.ci-pt'), canvas = el.querySelector('canvas'), say = el.querySelector('.ci-say span'), tab = el.querySelector('[data-n]'), buttons = [...el.querySelectorAll('button')];
  let W, H, k, floor, stripes = [], seats = [], mode = 'stay', since = 0, auto = true, now = 0, chair = '#222', small;
  const set = (m) => { mode = m; since = now; buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === m))); tell(say, SAY[m]); };
  const scene = {
    el, canvas, still: 7.4, threshold: 0.35,
    layout(w, h, phone) {
      W = w; H = h; small = phone; k = phone ? 0.8 : clamp(W / 1500, 0.86, 1.05); floor = H - 74 * k; chair = getComputedStyle(el).getPropertyValue('--chair').trim();
      const n = Math.max(3, Math.round(W / ((phone ? 124 : 190) * k))), gap = W / n; stripes = Array.from({ length: n }, (_, i) => { const [name, took] = JOBS[i % JOBS.length]; return { x: gap * i, w: gap, name, took, hue: HUES[i % HUES.length], dry: 0.9 + ((i * 7) % n) * (7.6 / n), bad: i === Math.floor(n * 0.62) }; });
      const m = Math.floor(W / (128 * k)); seats = Array.from({ length: m }, (_, i) => ({ x: (W / m) * (i + 0.5), hair: HAIR[(i * 5) % 6], cloth: CLOTH[(i * 3) % 7], bald: i % 6 === 4, bun: i % 5 === 1, wait: hash(i, 7) * 0.9 }));
    },
    frame(c, t) {
      now = t; if (!STILL && auto) { if (mode === 'stay' && t - since > 3.2) set('go'); }
      const q = STILL ? 7.4 : t % ROUND, fresh = clamp((q - ROUND + 0.7) / 0.7); let running = 0, failed = 0;
      for (const s of stripes) {
        const dry = q > s.dry, wet = dry ? 1 - ease((q - s.dry) / 0.8) : 1, coat = Math.max(clamp(q / 0.55), 0), top = 0, bottom = lerp(0, floor, STILL ? 1 : ease(coat)); if (!dry) running += 1; else if (s.bad) failed += 1;
        box(c, s.x, top, s.w + 1, floor, 'rgba(255,255,255,.16)'); box(c, s.x, top, s.w + 1, bottom, s.hue); c.fillStyle = `rgba(0,0,0,${0.13 * wet})`; c.fillRect(s.x, top, s.w + 1, bottom);
        // Wet: it shines and runs a little. The bad one runs a lot.
        c.save(); c.beginPath(); c.rect(s.x, top, s.w, bottom); c.clip(); c.globalAlpha = wet * 0.32; for (const d of [0.16, 0.24]) { c.fillStyle = '#fff'; c.beginPath(); c.moveTo(s.x + s.w * d, 0); c.lineTo(s.x + s.w * (d + 0.045), 0); c.lineTo(s.x + s.w * (d + 0.02), bottom); c.lineTo(s.x + s.w * (d - 0.025), bottom); c.fill(); } c.globalAlpha = 1; c.restore();
        if (s.bad) { const run = ease((q - s.dry + 0.5) / 1.6); if (run > 0) for (const [dx, len, r] of [[0.2, 0.5, 7], [0.36, 0.9, 10], [0.55, 0.62, 8], [0.7, 1, 11], [0.84, 0.4, 6]]) { const x = s.x + s.w * dx, y0 = floor * 0.6, y = y0 + (floor - y0 - 8) * len * run; line(c, [[x, y0], [x, y]], 'rgba(70,24,14,.34)', r * k); disc(c, x, y, r * 0.72 * k, 'rgba(70,24,14,.4)'); } }
        // The sign, on its string.
        const sx = s.x + s.w / 2, sy = 104 * k, sw = Math.min(s.w - 14, 146 * k), swing = dry ? Math.sin((q - s.dry) * 7) * 0.2 * Math.exp(-(q - s.dry) * 1.8) : 0, turn = dry ? Math.abs(Math.cos(clamp((q - s.dry) / 0.32) * Math.PI)) : 1, after = q - s.dry > 0.16;
        c.save(); c.translate(sx, sy - 44 * k); c.rotate(swing); line(c, [[-sw * 0.3, 44 * k], [0, 0], [sw * 0.3, 44 * k]], 'rgba(255,255,255,.75)', 2); disc(c, 0, 0, 3.5, '#fff'); c.translate(0, 44 * k); c.scale(Math.max(0.06, turn), 1); box(c, -sw / 2, 0, sw, 72 * k, after ? (s.bad ? '#fbe0d8' : '#fffaf0') : '#ffe169', 9 * k);
        words(c, s.name, 0, 20 * k, 15.5 * k, '#241f1a', { weight: 600 }); const sub = after ? (s.bad ? 'Failed' : clock(s.took)) : 'Wet paint'; if (after) (s.bad ? cross : tick)(c, -sw * 0.29 - (small ? 7 : 0), 49 * k, (small ? 7.5 : 9) * k); words(c, sub, after ? sw * (small ? 0.12 : 0.08) : 0, 50 * k, 14 * k, after && s.bad ? '#a5291b' : '#4d463c', { weight: 500 }); c.restore();
      }
      tell(tab, `${running ? `Running ${running}` : ''}${running && failed ? ' · ' : ''}${failed ? `<em>Failed ${failed}</em>` : ''}`);
      if (fresh > 0) { c.globalAlpha = fresh; box(c, 0, 0, W, floor, chair); c.globalAlpha = 1; }
      // The floor, and everybody on their chair. Those who go, go one by one.
      box(c, 0, floor, W, H - floor, chair); box(c, 0, floor, W, 5, 'rgba(255,255,255,.16)');
      seats.forEach((s, i) => {
        const u = STILL ? 9 : t - since - s.wait, gone = mode === 'go' ? ease(u / 0.8) : 1 - ease(u / 0.7), y = H + 26 * k, way = s.x < W / 2 ? -1 : 1;
        if (gone < 1) { const lift = Math.sin(Math.min(1, gone * 1.6) * Math.PI / 2) * 26 * k, nod = i % 6 === 2 ? Math.sin(t * 1.1 + i) * 3 : Math.sin(t * 2 + i) * 1.2; c.globalAlpha = 1 - ease((gone - 0.55) / 0.45); behind(c, s, s.x + way * gone * gone * 220 * k, y - 34 * k - lift + nod * k, 112 * k); c.globalAlpha = 1; }
        for (const d of [-1, 1]) box(c, s.x + d * 40 * k - 4 * k, y - 78 * k, 8 * k, 80 * k, '#c8a06a', 4 * k); box(c, s.x - 44 * k, y - 76 * k, 88 * k, 34 * k, '#e0b87f', 7 * k); box(c, s.x - 44 * k, y - 76 * k, 88 * k, 5 * k, 'rgba(255,255,255,.35)', 3 * k);
        if (i % 4 === 3) { const px = s.x + 56 * k; box(c, px - 13 * k, y - 96 * k, 26 * k, 34 * k, '#d9402f', [3, 3, 7, 7]); for (const d of [-1, 0, 1]) { box(c, px + d * 8 * k - 1.5, y - 96 * k, 3, 34 * k, '#fff'); disc(c, px + d * 8 * k, y - 99 * k, 6 * k, '#fff3c9'); } }
      });
    },
  };
  buttons.forEach((b) => { b.onclick = () => { auto = false; set(b.dataset.k); scene.redraw(); }; });
  set(STILL ? 'go' : 'stay');
  return run(scene);
}
