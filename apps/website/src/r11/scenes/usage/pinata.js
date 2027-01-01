// A piñata at a garden party. You have put your tokens in all month; now it bursts, and what they bought lies on the grass in three heaps, each with
// what one of them cost: merged pull requests, branches that shipped, commits (UsageOutcomesWidget "What it bought"). And one odd sock: work nobody kept.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { FACE, box, line, oval, robot } from '../agent-swarms/robots.js';

const HEAPS = ['Merged pull requests', 'Branches shipped', 'Commits'];
/** What a period bought: [its button, merged and each, branches and their median, commits and each, what is said]. */
const PERIODS = [
  ['December', 41, '9.40', 36, '7.10', 312, '1.23', '<b>$385 in December, at API prices.</b> And one odd sock: work that wasn’t kept.'],
  ['The busiest week', 14, '8.20', 12, '6.90', 108, '1.06', '<b>$115 in the week from December 7.</b> Your agents were never busier.'],
  ['Only the shop', 22, '7.50', 19, '6.30', 151, '1.09', '<b>$165 for the shop.</b> The other projects are left out.'],
];
const label = (p, i) => (i === 1 ? `median $${p[4]} a branch` : `$${p[i ? 6 : 2]} each`), count = (p, i) => p[1 + i * 2];
export const html = `<div class="us-pi"><canvas aria-hidden="true"></canvas><div class="us-pi__h">${HEAPS.map((h, i) => `<p class="us-pi__n"><b>${count(PERIODS[0], i)}</b><span>${h}</span><small>${label(PERIODS[0], i)}</small></p>`).join('')}</div>
  <div class="us-keys" role="group" aria-label="What to look at">${PERIODS.map(([name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div>
  <p class="mp-say ed-reserve"><span aria-live="polite">${PERIODS[0][7]}</span>${reserveHTML(PERIODS.map((p) => p[7]))}</p></div>`;

const HIT = 0.55, WRAP = ['#ff5f7e', '#ffd257', '#3fb8a8', '#6f92f5', '#ff9b6a'], WAIT = 6.4;
export function mount(host) {
  const el = host.querySelector('.us-pi'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.us-keys button')], notes = [...el.querySelectorAll('.us-pi__n')], say = el.querySelector('.mp-say span');
  let W, H, u, hu, reach, faces = {}, at = 0, t0 = STILL ? -9 : 0, now = 0, items = [], mine = false;
  function pick(i) { at = i; press(keys, i); t0 = now; say.innerHTML = PERIODS[i][7]; notes.forEach((n, k) => { n.children[0].textContent = count(PERIODS[i], k); n.children[2].textContent = label(PERIODS[i], k); }); if (W) { fill(); if (STILL) scene.redraw(); } }
  keys.forEach((k, i) => { k.onclick = () => { mine = true; pick(i); }; });
  /** Where everything ends up: a heap is a triangle of rows, a little untidy. */
  function fill() {
    items = [0, 1, 2].flatMap((kind) => { const n = count(PERIODS[at], kind), dx = [30, 28, 12.6][kind] * hu, dy = [19, 21, 8.6][kind] * hu, base = Math.min(n, Math.ceil((Math.sqrt(8 * n + 1) - 1) / 2) + [1, 1, 3][kind]), out = []; let left = n, row = 0; while (left > 0) { const m = Math.min(left, Math.max(1, base - row)); for (let i = 0; i < m; i++) out.push({ kind, x: W / 2 + (kind - 1) * reach + (i - (m - 1) / 2) * dx + (hash(i + row * 31, kind) - 0.5) * 6 * hu, y: H - 24 * u - row * dy + (hash(i, row + 5) - 0.5) * 4 * hu, turn: hash(i + row * 17, 3) * TAU, tone: Math.floor(hash(i + row * 57, 7 + kind) * 5), late: hash(i + row * 13, 11 + kind) * 0.75, row }); left -= m; row++; } return out; });
    items.push({ kind: 3, x: W / 2 + reach * 0.52, y: H - 22 * u, turn: 0.5, tone: 0, late: 0.95, row: 0 });
  }
  function thing(c, o, x, y, a) {
    c.save(); c.translate(x, y); c.rotate(a); c.scale(hu * 1.25, hu * 1.25); const k = WRAP[o.tone];
    if (o.kind === 0) { c.fillStyle = k; c.beginPath(); c.moveTo(-17, -8); c.lineTo(-8, 0); c.lineTo(-17, 8); c.fill(); c.beginPath(); c.moveTo(17, -8); c.lineTo(8, 0); c.lineTo(17, 8); c.fill(); oval(c, 0, 0, 11, 8.5, k); c.strokeStyle = 'rgba(255,255,255,.75)'; c.lineWidth = 2.6; c.beginPath(); c.moveTo(-4, -7); c.quadraticCurveTo(0, 0, -4, 7); c.moveTo(4, -7); c.quadraticCurveTo(8, 0, 4, 7); c.stroke(); }
    else if (o.kind === 1) { line(c, 3, '#fff8ec', [0, 0], [0, 24]); oval(c, 0, -2, 10.5, 10.5, k); c.strokeStyle = 'rgba(255,255,255,.8)'; c.lineWidth = 2.4; c.beginPath(); c.arc(0, -2, 5.6, 0.4, 5); c.stroke(); }
    else if (o.kind === 2) oval(c, 0, 0, 5.2, 5.2, k); else { c.fillStyle = '#7d8fb8'; c.beginPath(); c.roundRect(-9, -26, 17, 33, 5); c.roundRect(-9, -2, 34, 16, 8); c.fill(); c.fillStyle = '#e8edf8'; c.fillRect(-9, -26, 17, 5); c.fillRect(-9, -14, 17, 4); oval(c, 19, 6, 6, 7, '#e8edf8'); } c.restore();
  }
  /** The star, whole or in two halves that hang from the rope. */
  function star(c, x, y, r, open) {
    for (const side of [-1, 1]) { c.save(); c.translate(x, y - r); c.rotate(side * open * -0.75); c.translate(0, r); c.beginPath(); c.rect(side < 0 ? -r * 2.2 : 0, -r * 2.2, r * 2.2, r * 4.4); c.clip();
      for (let i = 0; i < 6; i++) { const a = -Math.PI / 2 + (i * TAU) / 6; c.save(); c.rotate(a); c.fillStyle = WRAP[i % 5]; c.beginPath(); c.moveTo(r * 0.5, -r * 0.42); c.lineTo(r * 1.5, 0); c.lineTo(r * 0.5, r * 0.42); c.fill(); c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = r * 0.055; for (const q of [0.72, 0.95, 1.18]) { const h = 0.42 * (1.5 - q); c.beginPath(); c.moveTo(r * q, -r * h); c.lineTo(r * q, r * h); c.stroke(); } line(c, r * 0.05, WRAP[(i + 2) % 5], [r * 1.5, 0], [r * 1.72, r * 0.09]); line(c, r * 0.05, WRAP[(i + 3) % 5], [r * 1.5, 0], [r * 1.74, -r * 0.07]); c.restore(); }
      oval(c, 0, 0, r * 0.72, r * 0.72, open > 0.02 ? '#7a2f4f' : '#ff5f7e'); if (open < 0.02) for (const [k, q] of [[1, 0.56], [2, 0.38], [3, 0.2]]) oval(c, 0, 0, r * q, r * q, WRAP[k]); c.restore(); }
  }
  const scene = { el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; u = phone ? 0.66 : clamp(W / 1300, 0.9, 1.15); hu = phone ? 0.4 : u; reach = Math.min(377, W * 0.31); await Promise.all(Object.keys(FACE).map(async (id) => { faces[id] = await bitmap(id, Math.round(44 * u * dpr), FACE[id]); })); fill(); },
    frame(c, t, dt) {
      if (!STILL) now += dt; const s = STILL ? 9 : now - t0, open = STILL ? 1 : clamp((s - HIT) / 0.22), dark = isDark(), lawn = H * 0.62;
      const g = c.createLinearGradient(0, 0, 0, lawn); g.addColorStop(0, dark ? '#1f2f52' : '#9bdcea'); g.addColorStop(1, dark ? '#50638f' : '#e2f6ee'); c.fillStyle = g; c.fillRect(0, 0, W, lawn); c.fillStyle = dark ? '#28503f' : '#79c07a'; for (let x = -30; x < W + 60; x += 74 * u) oval(c, x, lawn + 4, 58 * u, (30 + hash(x, 2) * 26) * u, c.fillStyle); c.fillStyle = dark ? '#356b4c' : '#96d483'; c.fillRect(0, lawn, W, H - lawn); c.fillStyle = dark ? '#3d7857' : '#a6de92'; for (let i = 0; i * 120 * u < W; i++) c.fillRect(i * 120 * u, lawn, 60 * u, H);
      for (let i = 0; i * 46 * u < W + 46; i++) { const x = i * 46 * u, y = 12 + Math.sin(((x % (460 * u)) / (460 * u)) * Math.PI) * 26 * u; c.fillStyle = WRAP[i % 5]; c.beginPath(); c.moveTo(x, y); c.lineTo(x + 30 * u, y + 2); c.lineTo(x + 15 * u, y + 27 * u); c.fill(); }
      // The guests stand behind the heaps and can't believe it.
      const crew = ['codex', 'antigravity', 'claude', 'cursor', 'opencode', 'grok', 'codex', 'claude', 'antigravity', 'opencode'], step = 112 * u; const n = Math.ceil(W / step / 2); for (let i = -n; i <= n; i++) { const x = W / 2 + i * step, id = crew[(i + 40) % crew.length]; if (Math.abs(x - W / 2) < 60 * u || i === -2) continue; const joy = open * (STILL ? 0.6 : Math.abs(Math.sin(now * 7 + i))) * clamp(4.6 - s + (STILL ? 9 : 0)); robot(c, id, faces[id], x, lawn + 46 * u - joy * 13 * u, 0.86 * u, { arms: open > 0.4 ? [[-35, -92], [35, -92]] : [[-30, -36], [30, -36]] }); }
      const cx = W / 2 + (STILL ? 0 : Math.sin(now * 2.1) * 13 * u * (1 - open * 0.6) + (s > HIT && s < HIT + 0.5 ? Math.sin((s - HIT) * 26) * 13 * u : 0)), cy = H * 0.3, r = 58 * u; line(c, 3 * u, '#8a5a3a', [W / 2, 0], [cx, cy - r]);
      // One with a scarf over its face and a stick. It hits every time, nobody knows how.
      const hx = W / 2 - 2.2 * step, swing = STILL ? 0.6 : s < HIT ? ease(s / HIT) : 1 - ease((s - HIT) / 0.5) * 0.7, hand = [34, -62 - swing * 34]; robot(c, 'claude', faces.claude, hx + 34 * u, lawn + 58 * u, 0.96 * u, { arms: [[-26, -40], hand], lean: swing * 0.1, hat: (k) => { box(k, -38, -104, 76, 16, '#fff4dc', 5); line(k, 7, '#fff4dc', [-36, -96], [-52, -84]); line(k, 7, '#fff4dc', [-36, -97], [-54, -99]); } }); const ax = hx + (34 + hand[0]) * u, ay = lawn + (58 + hand[1]) * u, an = lerp(-1.9, -0.72, swing); line(c, 8 * u, '#ffd257', [ax, ay], [ax + Math.cos(an) * 96 * u, ay + Math.sin(an) * 96 * u]); line(c, 3 * u, '#ff5f7e', [ax + Math.cos(an) * 26 * u, ay + Math.sin(an) * 26 * u], [ax + Math.cos(an) * 78 * u, ay + Math.sin(an) * 78 * u]);
      const fly = 1.05; let drawn = 0; for (const o of items) { const v = STILL ? 1 : clamp((s - HIT - o.late) / fly); if (v <= 0) continue; if (v >= 1) drawn++; const x = lerp(cx, o.x, ease(v) * 0.5 + v * 0.5), y = lerp(cy, o.y, v * v) - Math.sin(v * Math.PI) * 74 * u * (0.5 + hash(o.x) * 0.9); thing(c, o, x, y, o.turn + (1 - v) * 7); }
      star(c, cx, cy, r, open);
      if (!STILL && !mine && s > WAIT) pick((at + 1) % 3);
    } };
  return run(scene);
}
