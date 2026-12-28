// A row of avocados on a board as wide as the screen. From outside they all look fine. Each is one run of a workflow that CI started, and
// only the knife says what it is like inside: good, brown, still hard, or with a question in it. Press one to cut it open.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, outExpo, run } from '../scene.js';
import { box, disc, line, oval, tell } from './parts.js';

const IS = {
  good: { say: '<code>"state": "succeeded"</code> CI goes green.', hue: '#2f9e64' },
  bad: { say: '<code>"state": "failed"</code> CI stays red.', hue: '#d9402f' },
  hard: { say: '<code>"observation": "paused"</code> Not done, so CI stays red.', hue: '#c98a1c' },
  ask: { say: '<code>"observation": "attention"</code> Somebody has to look, so CI stays red.', hue: '#c98a1c' },
};
const ORDER = ['good', 'bad', 'good', 'hard', 'good', 'ask', 'good', 'good', 'bad', 'good', 'good', 'hard', 'good', 'good', 'good'], EVERY = 1.35;
export const html = `<div class="cx cx-avo"><canvas aria-hidden="true"></canvas><div class="cx-avo__k" role="group" aria-label="Cut one open"></div>
  <p class="cx-say ed-reserve"><span aria-live="polite">${IS.good.say}</span>${reserveHTML(Object.values(IS).map((s) => s.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cx-avo'), canvas = el.querySelector('canvas'), rail = el.querySelector('.cx-avo__k'), text = el.querySelector('.cx-say span');
  let W, H, k, small, base, slots = [], since = EVERY - 0.9, target = -1, cut = 0, knife = { x: 0, y: 0 }, rolls = 1, queue = [], turn = 0;
  const mid = () => slots.length >> 1;
  /** From the middle outwards, so the first cut is where everybody looks. */
  const next = () => slots.map((s, i) => i).filter((i) => !slots[i].open).sort((a, b) => Math.abs(a - mid()) - Math.abs(b - mid()))[0];
  const strike = (i) => { if (i === undefined || slots[i].open) return; target = i; since = 0; };
  function open(i) { const s = slots[i]; s.open = 1; s.at = STILL ? 9 : 0; s.kind = ORDER[(cut + turn) % ORDER.length]; cut += 1; tell(text, IS[s.kind].say); rail.children[i].disabled = true; }
  function buttons() { rail.replaceChildren(...slots.map((s, i) => { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', `Cut run ${i + 1} open`); b.style.left = `${s.x.toFixed(0)}px`; b.style.width = `${(116 * k).toFixed(0)}px`; b.onclick = () => { if (STILL) { open(i); scene.redraw(); } else if (since > 0.4) { strike(i); since = 0.12; } else queue.push(i); }; return b; })); }
  const pear = (c, w = 1) => { c.beginPath(); c.moveTo(0, -128); c.bezierCurveTo(22 * w, -128, 24 * w, -98, 38 * w, -74); c.bezierCurveTo(56 * w, -44, 52 * w, 0, 0, 0); c.bezierCurveTo(-52 * w, 0, -56 * w, -44, -38 * w, -74); c.bezierCurveTo(-24 * w, -98, -22 * w, -128, 0, -128); };
  function half(c, s, side) {
    c.save(); c.scale(side, 1); pear(c, 0.94); c.fillStyle = '#35502b'; c.fill(); c.save(); c.translate(0, -5); c.scale(0.9, 0.92); pear(c, 0.94); const brown = s.kind === 'bad'; c.fillStyle = brown ? '#9a8a3e' : '#9cc05a'; c.fill(); c.translate(0, -8); c.scale(0.84, 0.86); pear(c, 0.94); c.fillStyle = brown ? '#b59b5a' : '#f1eeb0'; c.fill();
    if (brown) { c.clip(); for (const [x, y, a, b] of [[-14, -92, 20, 17], [26, -30, 18, 26], [-32, -26, 15, 20], [4, -8, 26, 11]]) oval(c, x, y, a, b, '#5f3f22'); for (const [x, y] of [[8, -76], [-22, -58], [30, -64]]) disc(c, x, y, 4, '#4c3019'); }
    c.restore();
    if (side < 0) { oval(c, 0, -42, 24, 26, brown ? '#7c5a30' : '#d8cd84'); oval(c, 2, -39, 19, 21, brown ? '#6a4a26' : '#c6b968'); } else { oval(c, 0, -42, 24, 26, '#6d4126'); oval(c, -7, -50, 8, 9, 'rgba(255,255,255,.2)'); if (s.kind === 'ask') { c.fillStyle = '#ffd873'; c.font = '700 34px Inter, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('?', 0, -40); } }
    c.restore();
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.35,
    layout(w, h, phone) {
      W = w; H = h; small = phone; k = small ? 0.7 : clamp(W / 1700, 0.8, 1); base = H - (small ? 62 : 74) * k; const n = Math.max(3, Math.floor(W / (small ? 118 : 198 * k))) | 1, gap = W / n;
      if (slots.length !== n) { slots = Array.from({ length: n }, (_, i) => ({ open: 0, at: 0, tilt: (hash(i, 4) - 0.5) * 0.2, wob: 0 })); cut = 0; }
      slots.forEach((s, i) => { s.x = gap * (i + 0.5); }); buttons(); knife = { x: W * 0.72, y: base - 210 * k };
      if (STILL) [mid(), mid() - 1, ...(small ? [] : [mid() + 1])].forEach((i) => { if (slots[i] && !slots[i].open) open(i); });
    },
    frame(c, t, dt) {
      since += dt; const s = slots[target];
      if (!STILL) {
        if (s && !s.open && since > 0.42) { open(target); }
        if (since > EVERY) { if (queue.length) strike(queue.shift()); else if (next() !== undefined) strike(next()); else if (since > EVERY + 1.4) { rolls = 0; turn += 4; slots.forEach((q, i) => { q.open = 0; q.at = 0; rail.children[i].disabled = false; }); cut = 0; target = -1; since = EVERY - 0.9; } }
        rolls = Math.min(1, rolls + dt * 1.3);
      }
      // The board.
      box(c, 0, base - 12 * k, W, H - base + 12 * k, '#c48a55'); box(c, 0, base - 12 * k, W, 5, '#dba570'); c.strokeStyle = 'rgba(110,60,20,.22)'; c.lineWidth = 2; for (let i = 0; i < 4; i++) { const y = base + (12 + i * 17) * k; c.beginPath(); for (let x = 0; x <= W + 30; x += 30) { const yy = y + Math.sin(x / 170 + i * 2) * 3; x ? c.lineTo(x, yy) : c.moveTo(x, yy); } c.stroke(); }
      slots.forEach((q, i) => {
        if (q.open) q.at += dt; const v = outExpo(q.at * 2.2), inn = (1 - ease(rolls * 1.7 - hash(i, 8) * 0.4)) * W * 0.9, near = !q.open && i === target ? clamp(since / 0.42) : 0;
        c.save(); c.translate(q.x + inn, base); c.scale(k, k); oval(c, 0, 1, q.open && q.kind !== 'hard' ? 84 : 46, 8, 'rgba(70,35,10,.24)');
        if (!q.open || q.kind === 'hard') {
          const jolt = q.open ? Math.sin(q.at * 34) * Math.exp(-q.at * 5) * 0.22 : near > 0.6 ? Math.sin(t * 50) * 0.02 : 0; c.rotate(q.tilt + jolt + inn / 60); pear(c); c.fillStyle = '#3e5c33'; c.fill(); c.save(); pear(c); c.clip(); oval(c, -34, -46, 30, 64, 'rgba(255,255,255,.09)'); c.fillStyle = 'rgba(20,34,14,.38)'; for (let d = 0; d < 26; d++) { c.beginPath(); c.arc((hash(d, i) - 0.5) * 92, -8 - hash(d, i + 40) * 112, 1.8 + hash(d, 2) * 1.6, 0, TAU); c.fill(); } c.restore(); box(c, -6, -135, 12, 12, '#7b5433', 4);
          c.save(); c.translate(12, -52); c.rotate(-0.2); oval(c, 0, 0, 21, 16, '#fffaf0'); oval(c, 0, 0, 17.5, 12.5, ['#5b82f2', '#e5794e', '#8f7fd6'][i % 3]); c.fillStyle = '#fff'; c.font = '700 12px Inter, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('CI', 0, 1); c.restore();
          if (q.open) { c.strokeStyle = '#ffd873'; c.lineWidth = 3; c.lineCap = 'round'; const z = clamp(q.at / 0.4); if (z < 1) for (let d = 0; d < 7; d++) { const a = -Math.PI * (0.15 + d * 0.117); c.beginPath(); c.moveTo(Math.cos(a) * (16 + z * 26), -126 + Math.sin(a) * (16 + z * 26)); c.lineTo(Math.cos(a) * (26 + z * 40), -126 + Math.sin(a) * (26 + z * 40)); c.stroke(); } }
        } else for (const side of [-1, 1]) { c.save(); c.translate(side * (20 + v * 24), 0); c.rotate(side * v * 0.13); half(c, q, side); c.restore(); }
        c.restore();
        if (q.open) { const z = clamp(q.at * 4 - 0.4), r = 17 * k * (1 + Math.sin(z * Math.PI) * 0.25) * z, x = q.x, y = base - 166 * k; disc(c, x, y, r, IS[q.kind].hue); const u = r / 17; if (q.kind === 'good') line(c, [[x - 7 * u, y + u], [x - 2 * u, y + 6 * u], [x + 8 * u, y - 5 * u]], '#fff', 4 * u); if (q.kind === 'bad') for (const d of [-1, 1]) line(c, [[x - 6 * u, y - d * 6 * u], [x + 6 * u, y + d * 6 * u]], '#fff', 4 * u); if (q.kind === 'hard') for (const d of [-1, 1]) line(c, [[x + d * 4 * u, y - 6 * u], [x + d * 4 * u, y + 6 * u]], '#fff', 4 * u); if (q.kind === 'ask' && u > 0.1) { c.fillStyle = '#fff'; c.font = `700 ${(21 * u).toFixed(1)}px Inter, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('?', x, y + 1.5 * u); } }
      });
      // The knife goes to the next one, drops, and lifts again; a hard one throws it back.
      if (s) { const up = base - 214 * k, down = base - (s.kind === 'hard' ? 118 : 40) * k, drop = clamp((since - 0.3) / 0.12), rise = ease((since - 0.5) / 0.4); knife.x += (s.x - knife.x) * Math.min(1, dt * 16); knife.y = up + (down - up) * (drop ** 2) * (1 - rise); }
      if (!STILL || s) { c.save(); c.translate(knife.x, knife.y); c.rotate(-0.05 + (s?.kind === 'hard' && since > 0.42 ? Math.sin(since * 30) * 0.16 * Math.exp(-(since - 0.42) * 5) : 0)); c.scale(k, k); c.fillStyle = '#dfe3ea'; c.beginPath(); c.moveTo(66, -34); c.lineTo(66, 8); c.lineTo(-60, 8); c.quadraticCurveTo(-112, 4, -126, -34); c.closePath(); c.fill(); c.fillStyle = '#b9c0cc'; c.beginPath(); c.moveTo(66, 0); c.lineTo(66, 8); c.lineTo(-60, 8); c.quadraticCurveTo(-84, 6, -100, -2); c.closePath(); c.fill(); box(c, 64, -36, 104, 25, '#2c2f3c', [4, 12, 12, 4]); for (const x of [86, 116, 146]) disc(c, x, -23.5, 3.4, '#8d93a3'); c.restore(); }
    },
  };
  return run(scene);
}
