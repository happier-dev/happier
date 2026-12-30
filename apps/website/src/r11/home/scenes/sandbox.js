// An elephant in a porcelain shop, and it means well. Nothing survives. Then you see the wall, and behind it your own shop: every cup in its
// place, only the lamp swings a little. One good plate comes through the hatch, and it is yours once you have looked at it.
import { head } from '../../scenes/markup.js';
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, lerp, run, set } from '../../scenes/scene.js';
import { box, disc, line, oval, poly, words, you } from '../../scenes/software-factory/parts.js';
import { TALL, china, elephant } from './sandbox/elephant.js';

const NAMES = ['Keep the good one', 'Give it a fresh copy'], KINDS = 6;
export const html = ({ id, more }) => `<canvas class="sc__c" aria-hidden="true"></canvas>${head({ id, more, h2: 'Let it break things. Not your&nbsp;things.', p: 'Agents work on a copy, and nothing comes back before you have read it.' })}
  <button type="button" class="ele">${NAMES[0]}</button>`;

export function mount(el) {
  const canvas = el.querySelector('canvas'), button = el.querySelector('.ele'), WALK = 3.1, HIT = 3.15, HATCH = 5, G = 1500;
  let W, H, k, small, ceil, floor, rows, size, half, plates, shards, mine, yours, face, who, back, fore, edge, ratio, spot, hatch, at = 0, kept = -1, held = false, swing = 0, skin, P;

  /** One of its shards is a slice of the piece: the same picture, cut from a point in its middle. */
  const cut = (kind, i) => ((hash(kind, i % 6) * 0.5 + i) * TAU) / 6.6;
  const slice = (c, kind, i) => { const a = i ? cut(kind, i) : cut(kind, 0) - 0.01, b = i < 5 ? cut(kind, i + 1) : cut(kind, 0) + TAU, m = -TALL[kind] / 2; c.beginPath(); c.moveTo(4, m + 5); for (const q of [a, (a + b) / 2, b]) c.lineTo(Math.cos(q) * 130, m + Math.sin(q) * 130); c.clip(); };
  const sprite = (dpr, draw) => { const t = document.createElement('canvas'); t.width = t.height = Math.ceil(100 * size * dpr); const c = t.getContext('2d'); c.scale(size * dpr, size * dpr); c.translate(50, 92); draw(c); return t; };
  const put = (c, im, x, y, turn = 0) => { const s = 100 * size; if (!turn) { c.drawImage(im, x - s / 2, y - 92 * size, s, s); return; } c.save(); c.translate(x, y - 30 * size); c.rotate(turn); c.drawImage(im, -s / 2, -62 * size, s, s); c.restore(); };

  function room(c, left, width) {
    box(c, left, ceil, width, floor - ceil, P.wall); c.fillStyle = P.stripe; for (let x = left + 22 * k; x < left + width; x += 88 * k) c.fillRect(x, ceil, 40 * k, floor - ceil); box(c, left, floor - 34 * k, width, 34 * k, P.skirt); box(c, left, floor, width, H - floor, P.floor); c.fillStyle = P.gap; for (let i = 0; i < width / (150 * k); i++) c.fillRect(left + i * 150 * k, floor + 24 * k, 110 * k, 3); box(c, left, floor, width, 5 * k, P.gap);
    rows.forEach((y) => { box(c, left, y, width, 13 * k, P.wood); box(c, left, y + 13 * k, width, 5 * k, P.edge); for (let x = left + 70 * k; x < left + width; x += 236 * k) poly(c, [[x, y + 18 * k], [x + 9 * k, y + 18 * k], [x + 9 * k, y + 44 * k]], P.edge); });
  }
  const lamp = (c, x, a, on = true) => { c.save(); c.translate(x, ceil); c.rotate(a); line(c, [[0, 0], [0, 58 * k]], P.edge, 3); if (on) { const g = c.createRadialGradient(0, 122 * k, 4, 0, 122 * k, 112 * k); g.addColorStop(0, 'rgba(255,232,160,.55)'); g.addColorStop(1, 'rgba(255,232,160,0)'); c.fillStyle = g; c.fillRect(-112 * k, 10 * k, 224 * k, 224 * k); } disc(c, 0, 84 * k, 9 * k, '#fff4cc'); c.fillStyle = '#2f7d78'; c.beginPath(); c.moveTo(-34 * k, 84 * k); c.quadraticCurveTo(-28 * k, 54 * k, 0, 54 * k); c.quadraticCurveTo(28 * k, 54 * k, 34 * k, 84 * k); c.fill(); c.restore(); };
  const sign = (c, text, x) => { const size_ = small ? 16 : 20; c.font = `600 ${size_}px Inter, sans-serif`; const w = c.measureText(text).width + 36, y = ceil + 6 * k; for (const d of [-1, 1]) line(c, [[x + d * w * 0.34, y - 6 * k], [x + d * w * 0.34, y + 16 * k]], P.edge, 3); box(c, x - w / 2, y + 14 * k, w, size_ + 20, P.board, 7); words(c, text, x, y + 14 * k + size_ / 2 + 11, size_, P.ink); };
  const reset = () => { at = 0; kept = -1; set(button, NAMES[0]); };

  const scene = {
    el, canvas, still: 9, threshold: 0.35,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; k = small ? 0.62 : clamp(W / 1700, 0.74, 1.08); const texts = el.querySelector('.sc__h'); ceil = texts.offsetTop + texts.offsetHeight + (small ? 34 : 40); floor = H - (small ? 96 : 104); half = 15 * k; const night = isDark();
      P = night ? { wall: '#7d3f36', stripe: 'rgba(255,220,200,.05)', skirt: '#5b2c28', floor: '#3a1d1f', gap: 'rgba(0,0,0,.2)', wood: '#b98155', edge: '#8a5637', board: '#f6e6cf', ink: '#4a2018', front: '#6a3a2c', brick: '#4a2426', beam: '#4d2a2c' } : { wall: '#ef9a7c', stripe: 'rgba(255,255,255,.13)', skirt: '#d77d61', floor: '#b75f4b', gap: 'rgba(80,20,10,.16)', wood: '#fbe7cd', edge: '#c98f68', board: '#fffaf0', ink: '#6b2a1c', front: '#d9a47c', brick: '#8d4134', beam: '#74332a' }; skin = night ? ['#8f94ab', '#747990', '#d9dbe6'] : ['#9298b0', '#777d97', '#e4e6ef'];
      const n = floor - ceil > 430 ? 3 : 2, gap = Math.min((small ? 186 : 150) * k, (floor - ceil - 120 * k) / n); rows = Array.from({ length: n }, (_, i) => floor - 120 * k - (n - 1 - i) * gap); size = Math.min(1.12 * k, (gap - 26 * k) / 80);
      plates = Array.from({ length: KINDS }, (_, i) => sprite(dpr, (c) => china(c, i))); shards = plates.map((_, i) => Array.from({ length: 6 }, (__, j) => sprite(dpr, (c) => { slice(c, i, j); china(c, i); }))); spot = sprite(dpr, (c) => { china(c, 0, '#d98a1e'); });
      const every = 82 * size, some = (left, width, salt) => rows.flatMap((y, r) => Array.from({ length: Math.floor((width - every * 0.4) / every) }, (_, i) => ({ x: left + every * (0.7 + i) + (r % 2 ? every * 0.2 : 0), y, r, kind: Math.floor(hash(i + r * 31, salt) * KINDS), n: i + r * 40 })));
      mine = some(0, W - half, 4).map((p) => ({ ...p, bits: Array.from({ length: 6 }, (_, j) => { const vy = -(60 + hash(p.n, j + 20) * 250) * k, low = floor + 4 + hash(p.n, j + 40) * (H - floor - 22), deep = 2 * G * k * (low - p.y + 30 * size), fall = (-vy + Math.sqrt(vy * vy + deep)) / (G * k); return { vx: Math.min((hash(p.n, j + 10) - 0.35) * 330 * k, (W - half - 34 * k - p.x) / fall), vy, spin: (hash(p.n, j + 30) - 0.5) * 16, low, back: low < floor + 34 * k, fall }; }) })); // nothing gets past the wall
      yours = some(W + half, W / 2, 4); hatch = { x: W, y: rows.at(-1) - 34 * k }; const hole = yours.filter((p) => p.r === n - 1).reduce((a, b) => (Math.abs(b.x - W - W * 0.17) < Math.abs(a.x - W - W * 0.17) ? b : a)); hole.hole = true; mine.hole = hole;
      [face, who] = [await bitmap('opencode', Math.round(60 * k * dpr * 2), '#fff4ea'), await you(Math.round(190 * k * dpr), 'priya')];
      const plate = (left, width, draw) => { const t = document.createElement('canvas'); t.width = Math.round(width * dpr); t.height = Math.round(H * dpr); const c = t.getContext('2d'); c.scale(dpr, dpr); c.translate(-left, 0); draw(c); return t; }; ratio = dpr;
      back = plate(0, W * 1.5 + half, (c) => { room(c, 0, W); room(c, W, W / 2 + half); yours.forEach((p) => !p.hole && put(c, plates[p.kind], p.x, p.y)); });
      edge = half + 6 * k; fore = plate(W - edge, 2 * edge, (c) => { box(c, W - half, ceil, 2 * half, floor - ceil + 40 * k, P.brick); c.fillStyle = 'rgba(255,230,210,.14)'; for (let y = ceil + 8 * k, r = 0; y < floor + 30 * k; y += 17 * k, r++) { c.fillRect(W - half + (r % 2 ? 3 : 15) * k, y, 12 * k, 12 * k); } c.clearRect(hatch.x - half - 1, hatch.y - 38 * k, 2 * half + 2, 76 * k); box(c, hatch.x - half - 5 * k, hatch.y - 46 * k, 2 * half + 10 * k, 9 * k, P.wood, 2); box(c, hatch.x - half - 5 * k, hatch.y + 36 * k, 2 * half + 10 * k, 9 * k, P.wood, 2); });
    },
    frame(c, t, dt) {
      const last = at; at = STILL ? HATCH + 3 : at + dt; if (!STILL && kept < 0 && at > HATCH + (held ? 60 : 6.5)) keep(); if (!STILL && kept >= 0 && at > kept + (held ? 60 : 5.5)) reset();
      const end = W - half - 246 * k * (small ? 0.94 : 1), u = clamp(at / WALK), x = lerp(-190 * k, end, u < 0.92 ? u / 0.92 * 0.97 : 0.97 + 0.03 * ease((u - 0.92) / 0.08)), pan = ease((at - 2.75) / 0.9) * W * 0.5, walking = u < 1 ? 1 : 0, s = 206 * k * (small ? 0.94 : 1), a = walking ? x / (30 * k) : 0;
      if (last < HIT && at >= HIT) swing = 1; const hit = at - HIT, sway = STILL ? 0.1 : hit > 0 ? 0.3 * Math.exp(-hit * 0.42) * Math.sin(hit * 5.2) : 0, shake = hit > 0 && hit < 0.4 && !STILL ? Math.sin(hit * 70) * 5 * k * (1 - hit / 0.4) : 0;
      c.save(); c.translate(-pan + shake * 0.4, 0); { const x = Math.round(pan * ratio); c.drawImage(back, x, 0, W * ratio, back.height, x / ratio, 0, W, H); } // only what is on the screen
      // The shop that is a copy: a piece falls when the elephant gets to it. The last one waits, and then it falls too.
      const lone = mine.findLast((p) => p.r === 0 && p.x < W - 330 * k) ?? mine[0], late = (p) => (p === lone ? 4.35 : ((p.x + 190 * k) / (end + 190 * k)) * WALK * 0.95 - [0.16, 0.05, 0][p.r] - 0.22 + hash(p.n, 2) * 0.14 + (p.x > end - 30 * k ? 0.06 * p.r : 0));
      lamp(c, W * (small ? 0.5 : 0.58), at > 1.75 ? 0.4 : 0, at < 1.75); sign(c, 'The copy', W * (small ? 0.72 : 0.71));
      const falling = [];
      for (const p of mine) { const v = at - late(p); if (v < 0) { const near = v > -0.25 && !STILL ? Math.sin(t * 50 + p.n) * 0.1 : p === lone && at > HIT ? Math.sin(t * 9) * 0.16 * clamp(at - HIT) : 0; put(c, plates[p.kind], p.x, p.y, near); } else falling.push([p, v]); }
      // Hundreds of shards: each knows when it lands, and is drawn with one transform.
      const q0 = 100 * size, m = c.getTransform(), drop = (first) => { for (const [p, v] of falling) for (let j = 0; j < 6; j++) { const b = p.bits[j]; if ((v >= b.fall && b.back) !== first) continue; const w = Math.min(v, b.fall), a = b.spin * w, x = p.x + b.vx * w, y = Math.min(b.low, p.y - 30 * size + b.vy * w + (G * k * w * w) / 2), n = Math.cos(a) * m.a, o = Math.sin(a) * m.a; c.setTransform(n, o, -o, n, x * m.a + m.e, y * m.a + m.f); c.drawImage(shards[p.kind][j], -q0 / 2, -62 * size, q0, q0); } c.setTransform(m); };
      drop(true);
      // Your shop: you, your tea, and a lamp that swings a little.
      lamp(c, W + half + W * (small ? 0.41 : 0.36), sway * 0.55); sign(c, 'Yours', W + half + W * (small ? 0.2 : 0.21));
      const q = 190 * k, px = W + half + W * (small ? 0.33 : 0.32), counter = floor - 84 * k; c.drawImage(kept >= 0 && at - kept > 1 && at - kept < 1.5 ? who.asleep : who.awake, px - q / 2, counter - q * 1.02, q, q * 1.1); box(c, px - 150 * k, counter, W, H, P.front); for (let i = 0; i < 9; i++) box(c, px - (134 - i * 124) * k, counter + 24 * k, 108 * k, floor - counter - 6 * k, P.stripe, 5); box(c, px - 160 * k, counter - 4 * k, W, 14 * k, P.wood, 4); c.fillStyle = P.stripe; put(c, plates[1], px + 88 * k, counter - 3 * k); if (!STILL) for (let i = 0; i < 2; i++) { const z = (t * 0.5 + i / 2) % 1; c.strokeStyle = `rgba(255,255,255,${0.5 * Math.sin(z * Math.PI)})`; c.lineWidth = 2.5; c.beginPath(); c.moveTo(px + (84 + i * 8) * k, counter - (46 + z * 26) * k); c.quadraticCurveTo(px + (90 + i * 8) * k, counter - (56 + z * 26) * k, px + (84 + i * 8) * k, counter - (66 + z * 26) * k); c.stroke(); }
      const hole = mine.hole, given = kept < 0 ? 0 : ease((at - kept) / 0.8); if (kept < 0 && at > HATCH - 0.4) { c.strokeStyle = 'rgba(255,255,255,.8)'; c.lineWidth = 2; c.setLineDash([5, 6]); c.beginPath(); c.arc(hole.x, hole.y - 31 * size, 29 * size, 0, TAU); c.stroke(); c.setLineDash([]); }
      // The elephant, after the shelves and before the wall. With what is left it reaches through the hatch.
      const sad = ease((at - 4.5) / 0.3) * (1 - ease((at - HATCH + 0.1) / 0.3)), reach = ease((at - HATCH + 0.1) / 0.6) * (1 - ease(given * 1.6)), U = s / 100, headX = x + 66 * U, headY = floor + 22 * k - 88 * U, wave = walking ? [52 + Math.sin(a * 0.9) * 8, -46 + Math.cos(a * 1.3) * 40] : [34, 52], aim = [(hatch.x + 44 * k - headX) / U, (hatch.y + 12 * k - headY) / U];
      c.save(); c.translate(shake, 0); oval(c, x - 10 * k, floor + 24 * k, s * 0.86, 13 * k, 'rgba(50,15,10,.24)'); if (reach < 0.02) c.save(), c.beginPath(), c.rect(-400, 0, W - half + 400, H), c.clip();
      const tip = elephant(c, x, floor + 22 * k, s, a, { trunk: [lerp(wave[0], aim[0], reach), lerp(wave[1], aim[1], reach)], ears: walking ? Math.sin(t * 13) * 0.6 : 0, sad, face, skin, step: walking }); if (reach < 0.02) c.restore();
      if (walking) { c.save(); c.translate(tip[0], tip[1]); c.rotate(Math.sin(a * 1.3) * 0.7 + 0.5); line(c, [[0, 14 * k], [0, -46 * k]], '#7a4a2a', 6 * k); for (let i = 0; i < 9; i++) oval(c, Math.sin(i * 2.4) * 13 * k, (-60 - (i % 3) * 13) * k, 12 * k, 10 * k, ['#fbd36b', '#f7c04a', '#ffe39a'][i % 3]); c.restore(); }
      else { c.save(); c.translate(headX - 4 * k, headY - 26 * U + sad * 7 * U); c.rotate(-0.22 + sad * 0.1); put(c, plates[1], 0, 0); c.restore(); }
      c.restore(); drop(false); c.drawImage(fore, W - edge + shake * 0.6, 0, 2 * edge, H); box(c, pan - 9, ceil - 16 * k, W + 18, 18 * k, P.beam);
      // The good plate: held out to you, and on your shelf when you have said yes.
      if (reach > 0.02 || kept >= 0) { const from = [tip[0], tip[1] + 22 * k], y = lerp(from[1], hole.y, given) - Math.sin(given * Math.PI) * 60 * k; put(c, spot, kept < 0 ? from[0] : lerp(hatch.x + 44 * k, hole.x, given), kept < 0 ? from[1] : lerp(hatch.y + 34 * k, hole.y, given) - Math.sin(given * Math.PI) * 50 * k, kept < 0 ? Math.sin(t * 3) * 0.05 : 0); if (given === 1 || kept < 0) for (let i = 0; i < 4; i++) { const z = clamp((at - (kept < 0 ? HATCH + 0.5 : kept + 0.8)) / 0.5), r = (38 + z * 14) * size, o = 1 - z, h = kept < 0 ? from : [hole.x, hole.y]; if (o > 0 && z > 0) { c.globalAlpha = o; const b = i * TAU / 4 + 0.6; line(c, [[h[0] + Math.cos(b) * r, h[1] - 31 * size + Math.sin(b) * r], [h[0] + Math.cos(b) * (r + 9), h[1] - 31 * size + Math.sin(b) * (r + 9)]], '#fff', 3); c.globalAlpha = 1; } } }
      c.restore(); button.style.opacity = STILL ? 1 : ease((at - HATCH) / 0.3); button.style.visibility = STILL || at > HATCH - 0.05 ? 'visible' : 'hidden';
    },
  };
  function keep() { kept = STILL ? HATCH : at; set(button, NAMES[1]); }
  button.onclick = () => { held = true; if (kept < 0) keep(); else if (STILL) { kept = -1; set(button, NAMES[0]); } else reset(); if (STILL) scene.redraw(); };
  return run(scene);
}
