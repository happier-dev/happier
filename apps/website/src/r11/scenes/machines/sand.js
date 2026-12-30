// The sandbox taken at its word: a wooden box in the sand with a copy of your files in it. An agent breaks them and they fall apart into
// sand, while your own files stand beside the box. Take a fresh box, or bring the two good changes back.
import { STILL, bitmap, clamp, ease, hash, lerp, press, run, set } from '../scene.js';

const NAMES = ['redirect.ts', 'login.spec.ts', 'package.json', 'schema.sql', 'routes.ts', 'README.md'], CHANGED = [0, 1], COLS = 14, ROWS = 17;
const INK = '#2a1c0b', PAPER = '#fffaf0', LINE = '#c9b48f', TINTS = ['#d9683c', '#2f7d5a', '#c79a1f', '#3a66b8', '#8a4fa0', '#5a4a36'], WOOD = ['#8a5a2b', '#a87238', '#6f4620'], DUNE = '#d9b06c', DEEP = '#c4974f';
/** Your folder, the sandbox, and how long each part plays before the next one starts. */
const PARTS = {
  copy: { len: 4.6, next: 'mess', mine: ['Your folder', '6 files on maya-mbp'], box: ['A fresh sandbox', 'With a copy of your 6 files'] },
  mess: { len: 6.6, next: 'fresh', mine: ['Your folder', '6 files, exactly as they were'], box: ['Everything in here is broken', 'The agent went too far. No harm done'] },
  fresh: { len: 5.2, next: 'back', mine: ['Your folder', '6 files, exactly as they were'], box: ['Another fresh sandbox', 'This time the tests pass'] },
  back: { len: 8, next: 'copy', mine: ['Your folder', '2 changes you have read, in place'], box: ['2 files changed', 'The rest of it can go'] },
};
/** One file as grains: paper with a folded corner, a coloured title and lines of text. */
const grainOf = (x, y, i) => (x > COLS - 1 - 4 + y && y < 4 ? null : y >= 3 && y < 5 && x > 1 && x < 8 ? TINTS[i] : y > 6 && y % 2 === 0 && y < ROWS - 2 && x > 1 && x < 6 + ((i * 5 + y * 3) % 7) ? LINE : PAPER);

export const html = `<div class="sb"><canvas aria-hidden="true"></canvas><p class="sb__l sb__l--a"><b>${PARTS.back.mine[0]}</b><span>${PARTS.back.mine[1]}</span></p><p class="sb__l sb__l--b" aria-live="polite"><b>${PARTS.back.box[0]}</b><span>${PARTS.back.box[1]}</span></p>
  <div class="sb__k" role="group" aria-label="What happens in the sandbox"><button type="button" aria-pressed="false">Break everything</button><button type="button" aria-pressed="false">Take a fresh one</button><button type="button" aria-pressed="true">Bring 2 changes back</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sb'), canvas = el.querySelector('canvas'), mine = el.querySelector('.sb__l--a').children, inside = el.querySelector('.sb__l--b').children, buttons = [...el.querySelectorAll('.sb__k button')];
  let W, H, small, g, gm, box, home, slots, tiles, grains, icon, floor, part = STILL ? 'back' : 'copy', at = 0, now = 0, held = false, shown = '';
  const start = (id) => { part = id; at = now; };
  const scene = {
    el, canvas, still: 7,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; floor = small ? 318 : 276; const out = Math.min(1200, W - (small ? 40 : 2 * Math.max(24, W * 0.05))) / 2, x0 = W / 2, wide = small ? W - 40 : Math.min(660, W * 0.58); g = small ? 2.6 : wide / 150; gm = small ? 2.6 : Math.min(3.6, W / 420);
      box = { x: small ? 20 : x0 + out - wide, w: wide, h: small ? 104 : 176 }; const gap = (box.w - 40 - 6 * COLS * g) / 5, mineGap = small ? (W - 60 - 6 * COLS * gm) / 5 : 0;
      slots = NAMES.map((_, i) => [box.x + 20 + i * (COLS * g + gap), floor - ROWS * g - 10]);
      home = NAMES.map((_, i) => (small ? [30 + i * (COLS * gm + mineGap), 50] : [x0 - out + (i % 3) * COLS * gm * 1.95, floor - ROWS * gm * 2 - 74 + Math.floor(i / 3) * (ROWS * gm + 38)]));
      tiles = NAMES.map((_, i) => { const t = document.createElement('canvas'), s = Math.ceil(g * dpr); t.width = COLS * s; t.height = ROWS * s; const c = t.getContext('2d'); for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) { const hue = grainOf(x, y, i); if (hue) { c.fillStyle = hue; c.fillRect(x * s, y * s, s, s); } } return t; });
      // Every grain knows where it lies when its file has fallen apart: the heap is filled column by column, so nothing overlaps.
      const columns = Math.floor((box.w - 28) / g), level = new Array(columns).fill(0); grains = [];
      for (let y = ROWS - 1; y >= 0; y--) for (let i = 0; i < 6; i++) for (let x = 0; x < COLS; x++) { const hue = grainOf(x, y, i); if (!hue) continue; const n = grains.length, wanted = (slots[i][0] - box.x - 14) / g + x + (hash(n, 1) + hash(n, 2) - 1) * 24; let col = clamp(Math.round(wanted), 0, columns - 1); for (let k = 0; k < 6; k++) { const l = Math.max(0, col - 1), r = Math.min(columns - 1, col + 1); if (level[l] < level[col]) col = l; else if (level[r] < level[col]) col = r; else break; } grains.push({ i, hue, x: slots[i][0] + x * g, y: slots[i][1] + y * g, tx: box.x + 14 + col * g, ty: floor - 10 - (level[col] + 1) * g, wait: (ROWS - y) * 0.035 + hash(n, 3) * 0.25, throw: (hash(n, 4) - 0.5) * 60 }); level[col] += 1; }
      grains.sort((a, b) => (a.hue < b.hue ? -1 : a.hue > b.hue ? 1 : 0)); icon = await bitmap('claude', 34 * dpr, '#c65c34');
    },
    frame(c, t) {
      now = t; if (!STILL && t - at > PARTS[part].len) { if (held) { if (t - at > 14) held = false; } else start(PARTS[part].next); } const v = STILL ? 7 : t - at, tile = (i, x, y, s, a = 1) => { c.globalAlpha = a; c.drawImage(tiles[i], x, y, COLS * s, ROWS * s); c.globalAlpha = 1; };
      const label = part; if (shown !== label) { shown = label; [...mine].forEach((n, k) => set(n, PARTS[part].mine[k])); [...inside].forEach((n, k) => set(n, PARTS[part].box[k])); press(buttons, ['mess', 'fresh', 'back'].indexOf(part)); }
      // The ground, as wide as the screen, with a few ripples.
      c.fillStyle = DUNE; c.beginPath(); c.moveTo(0, floor); for (let x = 0; x <= W + 24; x += 24) c.lineTo(x, floor + Math.sin(x * 0.006) * 5 + Math.sin(x * 0.017 + 1) * 2); c.lineTo(W, H); c.lineTo(0, H); c.fill();
      c.strokeStyle = DEEP; c.globalAlpha = 0.45; c.lineWidth = 1.5; for (let i = 0; i < 26; i++) { const x = hash(i, 1) * W, y = floor + 100 + hash(i, 2) * (H - floor - 110), l = 24 + hash(i, 3) * 70; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + l / 2, y - 6, x + l, y); c.stroke(); } c.globalAlpha = 1;
      const back = part === 'back' ? v : -1;
      home.forEach(([x, y], i) => { const lands = CHANGED.includes(i) && back > 1.9 + i * 0.35; tile(i, x, y, gm); if (lands) { const k = ease((back - 1.9 - i * 0.35) / 0.4); c.strokeStyle = '#2f7d5a'; c.lineWidth = 2.5; c.globalAlpha = k; c.beginPath(); c.roundRect(x - 5, y - 5, COLS * gm + 10, ROWS * gm + 10, 6); c.stroke(); c.globalAlpha = 1; } if (W > 1100) { c.fillStyle = INK; c.globalAlpha = 0.72; c.font = '500 12.5px Inter, sans-serif'; c.fillText(NAMES[i], x, y + ROWS * gm + 21); c.globalAlpha = 1; } });
      // The back wall of the box, what is in it, and then its front.
      c.fillStyle = '#c99a55'; c.fillRect(box.x, floor - box.h, box.w, box.h); c.fillStyle = 'rgba(42,28,11,.13)'; c.fillRect(box.x, floor - box.h, box.w, 10); c.save(); c.beginPath(); c.rect(box.x + 6, -200, box.w - 12, floor + 192); c.clip();
      const falling = part === 'mess', sweep = part === 'fresh' ? ease(v / 0.9) : 0;
      if (falling || (part === 'fresh' && sweep < 1)) { let hue = ''; for (const p of grains) { const u = falling ? clamp((v - 1.1 - p.i * 0.42 - p.wait) / 0.62) : 1; if (u <= 0) continue; if (p.hue !== hue) c.fillStyle = hue = p.hue; c.fillRect(lerp(p.x, p.tx, u) + p.throw * Math.sin(Math.PI * u) + sweep * box.w * 1.3 * (0.7 + p.wait), lerp(p.y, p.ty, u * u) - sweep * 40 * p.wait, g + 0.3, g + 0.3); } }
      slots.forEach(([x, y], i) => {
        if (falling) { const from = v - 1.1 - i * 0.42; if (from < 0.86) { c.save(); c.beginPath(); c.rect(x - 4, y - 40, COLS * g + 8, ROWS * g + 40 - clamp((from - 0.0) / 0.6) * ROWS * g); c.clip(); tile(i, x + (from > -0.3 && from < 0.3 ? Math.sin(t * 60) * 1.5 : 0), y, g); c.restore(); } return; }
        const late = part === 'fresh' ? 0.8 : 0.3, u = part === 'back' ? 1 : outBack(clamp((v - late - i * 0.13) / 0.6)); if (u <= 0) return; if (CHANGED.includes(i) && back > 0.7 + i * 0.35) return; tile(i, x, y - (1 - u) * (box.h + 90), g);
        if (CHANGED.includes(i) && (part === 'back' || (part === 'fresh' && v > 3))) { c.strokeStyle = '#2f7d5a'; c.lineWidth = 2.5; c.beginPath(); c.roundRect(x - 5, y - 5, COLS * g + 10, ROWS * g + 10, 6); c.stroke(); }
      });
      c.restore(); const [side, front, dark] = WOOD; c.fillStyle = side; c.fillRect(box.x - 10, floor - box.h - 6, 14, box.h + 6); c.fillRect(box.x + box.w - 4, floor - box.h - 6, 14, box.h + 6); c.fillStyle = front; c.fillRect(box.x - 10, floor - 16, box.w + 20, 26); c.fillStyle = dark; c.fillRect(box.x - 10, floor + 8, box.w + 20, 4);
      // The changes you have read go over the wall to your folder.
      if (part === 'back') CHANGED.forEach((i) => { const u = ease((back - 0.7 - i * 0.35) / 1.2); if (back < 0.7 + i * 0.35 || u >= 1) return; const [x, y] = slots[i], [hx, hy] = home[i], s = lerp(g, gm, u); tile(i, lerp(x, hx, u), lerp(y, hy, u) - Math.sin(Math.PI * u) * (small ? 30 : 120), s); });
      // The agent hops from file to file; when everything lies in ruins it sits on top of it.
      const work = part === 'mess' ? (v - 0.9) / 0.42 : v * 0.7, n = part === 'mess' ? Math.min(5, Math.floor(Math.max(0, work))) : Math.floor(work) % 6, k = part === 'mess' && work > 6 ? 1 : ease((work % 1) * 2.4), next = part === 'mess' ? Math.min(5, n + 1) : (n + 1) % 6, a = slots[n], b = slots[next], size = small ? 24 : 32, down = part === 'mess' ? clamp((v - 1.1 - 5 * 0.42 - 0.3) / 0.5) * ROWS * g * 0.55 : 0;
      if (!(part === 'back' && !STILL && v < 0)) c.drawImage(icon, lerp(a[0], b[0], k) + (COLS * g - size) / 2, lerp(a[1], b[1], k) - size - 6 - Math.sin(Math.PI * k) * 26 + down, size, size);
    },
  };
  const outBack = (u) => (u <= 0 ? 0 : 1 + 2.1 * (u - 1) ** 3 + 1.1 * (u - 1) ** 2);
  buttons.forEach((b, i) => { b.onclick = () => { held = true; start(['mess', 'fresh', 'back'][i]); if (STILL) scene.redraw(); }; });
  return run(scene);
}
