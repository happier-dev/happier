// A market street from edge to edge. The stalls are the kinds of thing the Store has; between them stands yours, put together from boards,
// with a sign you painted. Choose what you open: a stall of your own among the others, or a kind of thing nobody sold before.
import { STILL, clamp, ease, hash, run } from '../scene.js';
import { box, disc, faces, line, oval, poly, robot, words } from '../cli-sdk/parts.js';

export const html = (ways) => `<div class="xs xs-mkt"><canvas aria-hidden="true"></canvas><div class="xs-row" role="tablist" aria-label="Two ways to publish">${ways.map(([id, name], i) => `<button type="button" role="tab" class="xs-go xs-go--2" id="xu-t-${id}" aria-controls="xu-${id}" aria-selected="${!i}" tabindex="${i ? -1 : 0}" data-xut="${i}"${i ? '' : ' data-on'}>${name}</button>`).join('')}</div></div>`;
const KINDS = ['Skills', 'Plugins', 'MCP servers', 'Agents', 'Apps', 'Design systems', 'Bot templates', 'Starters', 'Providers', 'Software'];
const AWNING = ['#d9402f', '#2f6bb0', '#3f8f5a', '#7a5aa0', '#d98f3d', '#2f8f8a'], MINE = [{ sign: 'Acme release skills', note: '12 skills', hue: '#f4b942' }, { sign: 'Release trains', note: 'a new kind', hue: '#ff8f6b' }];
const VISIT = ['claude', 'codex', 'opencode', 'antigravity', 'cursor', 'github', 'gitlab'];

export function mount(host) {
  const el = host.querySelector('.xs-mkt'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('[role="tab"]')];
  let W, H, k, small, art, floor, w, stalls = [], walkers = [], way = 0, since = STILL ? 9 : 0;
  function goods(c, kind, x, y, s) {
    c.save(); c.translate(x, y); c.scale(s, s);
    if (kind === 'mine0') { box(c, -52, -50, 42, 50, '#fff6e4', 6); box(c, -52, -30, 42, 30, '#ffe266', [0, 0, 6, 6]); disc(c, -31, -30, 9, '#f4c02e'); for (let i = 0; i < 3; i++) { poly(c, [[2 + i * 20, -26], [17 + i * 20, -26], [14 + i * 20, 0], [5 + i * 20, 0]], '#fff6e4'); poly(c, [[3 + i * 20, -17], [16 + i * 20, -17], [14 + i * 20, 0], [5 + i * 20, 0]], '#ffe266'); } }
    else if (kind === 'mine1') { box(c, -58, -30, 34, 24, '#3f8f5a', 4); box(c, -34, -44, 14, 16, '#3f8f5a', 3); box(c, -54, -42, 8, 14, '#2b2f45', 2); for (const q of [-18, 20]) box(c, q, -26, 34, 20, ['#e5794e', '#5b82f2'][+(q > 0)], 4); for (const q of [-50, -34, -10, 6, 28, 44]) disc(c, q, -5, 6, '#2b2f45'); line(c, [[-60, 1], [58, 1]], '#8a8577', 3); }
    else { const n = Math.floor(hash(kind, 3) * 4); for (let i = 0; i < 5; i++) { const gx = -46 + i * 23, hue = ['#e5794e', '#5b82f2', '#f4c84f', '#5fae7a', '#a48be0'][(i + kind) % 5]; if (n === 0) box(c, gx - 9, -20 - (i % 2) * 7, 18, 20 + (i % 2) * 7, hue, 3); else if (n === 1) disc(c, gx, -10, 10, hue); else if (n === 2) poly(c, [[gx - 10, 0], [gx, -24], [gx + 10, 0]], hue); else { box(c, gx - 10, -14, 20, 14, hue, 3); box(c, gx - 7, -26, 14, 12, hue, 3); } } }
    c.restore();
  }
  function stall(c, x, name, hue, kind, scale = 1, note = '') {
    const s = scale * k, hw = (w / 2) * scale, top = floor - 196 * s; for (const d of [-1, 1]) box(c, x + d * (hw - 12 * s) - 5 * s, top + 20 * s, 10 * s, 176 * s, '#7a4f33'); box(c, x - hw + 10 * s, floor - 68 * s, 2 * hw - 20 * s, 68 * s, '#a06a3c', 4); for (let i = 1; i < 5; i++) c.fillRect(x - hw + 10 * s + ((2 * hw - 20 * s) * i) / 5, floor - 68 * s, 2, 68 * s); box(c, x - hw + 4 * s, floor - 76 * s, 2 * hw - 8 * s, 11 * s, '#c48a55', 3); goods(c, kind, x, floor - 76 * s, s * 0.95);
    const n = 8, cw = (2 * hw) / n; for (let i = 0; i < n; i++) { c.fillStyle = i % 2 ? '#fff6e4' : hue; const a = x - hw + i * cw; c.beginPath(); c.moveTo(a + (n / 2 - i) * 1.6 * s, top - 8 * s); c.lineTo(a + cw + (n / 2 - i - 1) * 1.6 * s, top - 8 * s); c.lineTo(a + cw, top + 34 * s); c.arc(a + cw / 2, top + 34 * s, cw / 2, 0, Math.PI); c.fill(); }
    const mine = typeof kind === 'string', size = (mine ? 19 : 16) * s; c.font = `600 ${size}px Inter, sans-serif`; const sw = c.measureText(name).width + 28 * s; c.save(); c.translate(x, top - (mine ? 46 : 30) * s); if (mine) c.rotate(-0.025); box(c, -sw / 2, -17 * s, sw, (note ? 48 : 34) * s, mine ? '#fff6e4' : '#2b2f45', 6 * s); words(c, name, 0, 1 * s, size, mine ? '#3a2412' : '#fff6e4', { weight: 600 }); if (note) words(c, note, 0, 20 * s, 13 * s, '#7a5a34'); c.restore();
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.25,
    async layout(cw, h, phone, dpr) { W = cw; H = h; small = phone; k = small ? 0.86 : clamp(W / 1500, 0.8, 1.04); floor = H - 74 * k; w = 178; w *= k; art = await faces(VISIT, 56 * dpr); const gap = w + 26 * k; stalls = []; for (let i = 1; W / 2 + i * gap + 26 * k - w < W; i++) for (const d of [-1, 1]) { const n = (i - 1) * 2 + (d > 0 ? 1 : 0); stalls.push({ x: W / 2 + d * (i * gap + 30 * k), name: KINDS[n % KINDS.length], hue: AWNING[n % 6], n }); } walkers = Array.from({ length: small ? 5 : Math.round(W / 130) }, (_, i) => ({ id: VISIT[i % 7], x: hash(i, 3) * W, v: (hash(i, 4) > 0.5 ? 1 : -1) * (24 + hash(i, 5) * 30), row: i % 3, queue: i < (small ? 3 : 5) ? i : -1 })); },
    frame(c, t, dt) {
      const now = keys.findIndex((b) => b.getAttribute('aria-selected') === 'true'); if (now !== way) { way = now; since = STILL ? 9 : 0; } since += dt;
      // Roofs behind, bunting, the pavement.
      for (let i = -1; i < W / (150 * k) + 1; i++) { const x = i * 150 * k, h = (150 + hash(i, 2) * 90) * k, hue = ['rgba(255,255,255,.08)', 'rgba(255,255,255,.12)', 'rgba(255,255,255,.06)'][((i % 3) + 3) % 3]; box(c, x, floor - h - 90 * k, 146 * k, h + 90 * k, hue); poly(c, [[x - 6 * k, floor - h - 90 * k], [x + 73 * k, floor - h - 134 * k], [x + 152 * k, floor - h - 90 * k]], hue); for (const q of [30, 88]) box(c, x + q * k, floor - h - 66 * k, 28 * k, 34 * k, 'rgba(255,220,140,.35)', 3); }
      c.strokeStyle = 'rgba(255,255,255,.5)'; c.lineWidth = 2; const sag = (x) => 20 * k + Math.sin(((x % (320 * k)) / (320 * k)) * Math.PI) * 30 * k; c.beginPath(); for (let x = 0; x <= W; x += 10) c.lineTo(x, sag(x)); c.stroke(); for (let x = 12, i = 0; x < W; x += 34 * k, i++) poly(c, [[x, sag(x)], [x + 20 * k, sag(x + 20 * k)], [x + 10 * k, sag(x + 10 * k) + 24 * k]], AWNING[i % 6]);
      box(c, 0, floor, W, H - floor, '#8a8172'); box(c, 0, floor, W, 5 * k, '#a59b8a'); c.fillStyle = 'rgba(0,0,0,.12)'; for (let y = floor + 26 * k; y < H; y += 24 * k) c.fillRect(0, y, W, 2);
      stalls.forEach((s) => stall(c, s.x, s.name, s.hue, s.n)); const v = ease(since / 0.5), me = MINE[way], pop = 1 + Math.sin(clamp(since / 0.5) * Math.PI) * 0.08; c.save(); c.translate(W / 2, floor); c.scale(0.75 + 0.25 * v * pop, v * pop); c.translate(-W / 2, -floor); robot(c, 'antigravity', W / 2 + 34 * k, floor - 92 * k, 92 * k, art, { eyes: since > 0.5 && since < 2 ? 'glad' : '', arms: [[W / 2 + 2 * k, floor - 112 * k], [W / 2 + 76 * k, floor - 164 * k + Math.sin(t * 6) * 7 * k]] }); stall(c, W / 2, me.sign, me.hue, `mine${way}`, 1.16, me.note); c.restore();
      const people = walkers.map((p) => { if (p.queue >= 0) return { ...p, x: W / 2 - (74 + p.queue * 56) * k + (1 - clamp(since / 1.2 - p.queue * 0.12)) * -130 * k, y: floor + (34 + (p.queue % 2) * 9) * k, go: since < 1.2 + p.queue * 0.15 }; if (!STILL) { p.x += p.v * dt; if (p.x > W + 60) p.x = -50; if (p.x < -60) p.x = W + 50; } return { ...p, y: floor + (24 + p.row * 17) * k, go: true }; }); people.sort((a, b) => a.y - b.y).forEach((p, i) => { oval(c, p.x, p.y + 2, 24 * k, 5 * k, 'rgba(0,0,0,.22)'); robot(c, p.id, p.x, p.y, 78 * k, art, { step: p.go && !STILL ? t * 9 + i : 0, eyes: p.queue === 0 && since > 1.4 ? 'glad' : '' }); });
    },
  };
  keys.forEach((b) => { b.addEventListener('click', () => scene.redraw()); b.addEventListener('keydown', () => setTimeout(() => scene.redraw())); });
  return run(scene);
}
