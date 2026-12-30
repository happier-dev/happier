// Where work runs, as three slides. What you start, what a message starts and what a Workflow starts each rolls down its own slide, into
// your laptop, into a new box every time, or into the one box that stays. Press a slide and it swings to the next place.
import { STILL, TAU, bitmap, clamp, ease, isDark, lerp, run, set } from '../scene.js';

const KINDS = [['Sessions you start', 'Your own coding, on devbox', 'What you start'], ['Started by messages', 'From Bots and channels', 'What a message starts'], ['Started by Workflows', 'On a schedule, day and night', 'What a Workflow starts']];
const PLACES = [['Directly', 'With your own tools', 'runs straight on devbox, with your own tools.'], ['A new sandbox each time', 'Fresh, then removed once unused', 'gets a new sandbox each time, removed once it is unused.'], ['One kept sandbox', 'Installs and caches stay', 'goes to one kept sandbox, so installs and caches carry over.']];
const FIRST = [0, 2, 1], HUES = ['#e58a63', '#7c9cff', '#f2c14e'], WHO = ['claude', 'codex', 'antigravity'], EVERY = 2.7, ROLL = 1.5, TOP = 78, FLOOR = 372, R = 15;

export const html = `<div class="cu"><canvas aria-hidden="true"></canvas><div class="cu__k" role="group" aria-label="Where each kind of session runs">${KINDS.map(([name, more], k) => `<button type="button" style="--hue:${HUES[k]}" aria-label="${name}: ${PLACES[FIRST[k]][0]}. Press for the next place"><b>${name}</b><span>${more}</span></button>`).join('')}</div>
  <div class="cu__p">${PLACES.map(([name, more]) => `<p><b>${name}</b><span>${more}</span></p>`).join('')}</div><p class="cu__s" role="status">Press a slide to send that work somewhere else.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cu'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.cu__k button')], say = el.querySelector('.cu__s');
  const goes = [...FIRST], aim = [...FIRST]; let gap, x0, u, big, C, icons, balls = [], screen = [0, 0, 0, 0], boxes = [{ kind: 2, who: 1 }, { kind: 2, who: 0 }], belt = 2, kept = [0, 1, 2, 0].map((who) => ({ who, kind: 1, at: -9 })), n = 0, next = 0.3;
  const at = (i) => x0 + (i - 1) * gap;
  /** A point on slide k, v from 0 (the mouth) to 1 (its end over the place it leads to). */
  const slide = (k, v) => { const a = at(k), b = at(aim[k]), w = 1 - v, y1 = lerp(TOP, FLOOR - 100, 0.62), y2 = lerp(TOP, FLOOR - 100, 0.4), y = FLOOR - 104; return [w * w * w * a + 3 * w * w * v * a + 3 * w * v * v * b + v * v * v * b, w * w * w * TOP + 3 * w * w * v * y1 + 3 * w * v * v * y2 + v * v * v * y]; };
  const rect = (c, x, y, w, h, r, fill) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  function ball(c, x, y, kind, who, turn = 0, a = 1, r = R * big) { c.save(); c.globalAlpha *= a; c.translate(x, y); c.rotate(turn); c.fillStyle = HUES[kind]; c.beginPath(); c.arc(0, 0, r, 0, TAU); c.fill(); c.drawImage(icons[who], -r * 0.6, -r * 0.6, r * 1.2, r * 1.2); c.restore(); }
  /** A box seen from the front: its back and what lies in it, then its front; `shut` closes the lid. */
  function crate(c, x, w, h, shut, a, inside) {
    c.save(); c.globalAlpha *= a; const y = FLOOR - h; rect(c, x - w / 2, y, w, h, 6, C.back); inside(); rect(c, x - w / 2, FLOOR - h * 0.52, w, h * 0.52, 6, C.front); rect(c, x - w / 2, FLOOR - h * 0.52, w, 3, 0, C.edge);
    if (shut > 0) rect(c, x - w / 2 - 3, y - 4 + (1 - shut) * -26, w + 6, 10, 4, C.edge); if (shut >= 1) rect(c, x - w / 2, y + 4, w, h * 0.5, 0, C.front); c.restore();
  }
  function land(b) { const to = b.to; if (to === 0) screen = [...screen.slice(-4), b.kind]; else if (to === 1) { boxes = [...boxes.slice(-4), b]; b.at = b.t0 + ROLL; belt += 1; } else { kept.push({ who: b.who, kind: b.kind, at: b.t0 + ROLL }); if (kept.length > 7) kept.shift(); } }
  let shift = 2;
  const scene = {
    el, canvas, still: 5, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      u = phone ? 0.62 : 1; big = phone ? 0.8 : 1; x0 = w / 2; gap = Math.min(390, phone ? w / 3 : w / 3.3); C = isDark() ? { back: '#2a2722', front: '#4d463c', edge: '#6b6254', rail: '#24221f', body: '#4d463c', keys: '#2f2b26', screen: '#141210', belt: '#24221f' } : { back: '#b9b1a3', front: '#e2dacb', edge: '#c9bfac', rail: '#e4e2de', body: '#c4c8d2', keys: '#a3a8b5', screen: '#23252b', belt: '#dcdad5' };
      el.style.setProperty('--gap', `${gap}px`); icons = await Promise.all(WHO.map((id) => bitmap(id, 24 * dpr, '#1b1712')));
    },
    frame(c, t, dt) {
      for (let k = 0; k < 3; k++) aim[k] = STILL ? goes[k] : lerp(aim[k], goes[k], Math.min(1, dt * 5));
      if (!STILL && t > next) { next = t + EVERY / 3; const kind = n % 3; balls.push({ kind, who: Math.floor(n / 3 + kind) % 3, t0: t, to: goes[kind] }); n += 1; }
      // The slides: a broad track with an edge in the colour of what rolls on it.
      for (let k = 0; k < 3; k++) for (const [width, hue, a] of [[R * 2.5 * big, C.rail, 1], [R * 2.5 * big, HUES[k], 0.16]]) { c.globalAlpha = a; c.strokeStyle = hue; c.lineWidth = width; c.lineCap = 'butt'; c.beginPath(); for (let i = 0; i <= 26; i++) c.lineTo(...slide(k, i / 26)); c.stroke(); c.globalAlpha = 1; }
      for (let k = 0; k < 3; k++) { c.strokeStyle = HUES[k]; c.lineWidth = 2; for (const side of [-1, 1]) { c.globalAlpha = 0.75; c.beginPath(); for (let i = 0; i <= 26; i++) { const [ax, ay] = slide(k, Math.max(0, i / 26 - 0.01)), [bx, by] = slide(k, Math.min(1, i / 26 + 0.01)), d = Math.hypot(bx - ax, by - ay) || 1, [px, py] = slide(k, i / 26); c.lineTo(px - ((by - ay) / d) * side * R * 1.25 * big, py + ((bx - ax) / d) * side * R * 1.25 * big); } c.stroke(); } c.globalAlpha = 1; const [x, y] = [at(k), TOP]; rect(c, x - 32 * u, y - 14, 64 * u, 16, 6, HUES[k]); }
      const done = []; for (const b of balls) { const v = (t - b.t0) / ROLL; if (v >= 1 && !b.in) { b.in = true; land(b); } if (v > 1) { done.push(b); continue; } const [x, y] = slide(b.kind, v * v * 0.55 + v * 0.45); ball(c, x, y, b.kind, b.who, v * 7 * (goes[b.kind] >= b.kind ? 1 : -1)); }
      if (STILL) [0, 1, 2].forEach((k) => ball(c, ...slide(k, 0.55), k, k)); balls = balls.filter((b) => !done.includes(b));
      // Your laptop: what arrives becomes a line on its screen.
      const lx = at(0), lw = 176 * u, lh = 104 * u; rect(c, lx - lw / 2, FLOOR - lh - 10, lw, lh, 9, C.body); rect(c, lx - lw / 2 + 7, FLOOR - lh - 3, lw - 14, lh - 14, 4, C.screen); rect(c, lx - lw / 2 - 18 * u, FLOOR - 12, lw + 36 * u, 12, 6, C.keys); screen.forEach((kind, i) => rect(c, lx - lw / 2 + 22 * u, FLOOR - lh + (13 + i * 15) * u, [82, 116, 64, 100, 74][(i + n) % 5] * u, 6 * u, 3, HUES[kind]));
      // A new box each time: the full one is closed and moves on, an empty one takes its place.
      shift = STILL ? belt : lerp(shift, belt, Math.min(1, dt * 3.2)); const bx = at(1), step = 104 * u; rect(c, bx - Math.min(gap * 0.42, 170), FLOOR, Math.min(gap * 0.84, 340), 6, 3, C.belt);
      for (let i = belt - 2; i <= belt + 1; i++) { const x = bx + (shift - i) * step, a = clamp((big < 1 ? 1.15 : 1.7) - Math.abs(x - bx) / step), b = boxes[boxes.length - (belt - i)]; if (a > 0) crate(c, x, 78 * u, 70 * u, i < belt ? clamp((shift - i) * 1.6) : 0, a, () => { if (b && i < belt) ball(c, x, FLOOR - 32 * u, b.kind, b.who); }); }
      // The kept box: everybody works in the same one, and what they installed stays.
      const kx = at(2), kw = 176 * u; crate(c, kx, kw, 92 * u, 0, 1, () => kept.forEach((k, i) => { const drop = STILL ? 1 : ease((t - k.at) / 0.4), col = i % 4, row = Math.floor(i / 4); ball(c, kx + (col - 1.5 + (row ? 0.5 : 0)) * 36 * (big < 1 ? 0.66 : 1), FLOOR - (52 + row * 25) * (big < 1 ? 0.72 : 1) - (1 - drop) * 30 + (STILL ? 0 : Math.sin(t * 3 + i * 2) * 1.2), k.kind, k.who, 0, clamp(drop * 3)); })); [30, 46, 22].forEach((w, i) => rect(c, kx - kw / 2 + 14 * u + [0, 38, 92][i] * u, FLOOR - 20 * u, w * u, 6 * u, 3, C.edge));
      rect(c, lx - lw / 2 - 34 * u, FLOOR, lw + 68 * u, 6, 3, C.belt); rect(c, kx - kw / 2 - 30 * u, FLOOR, kw + 60 * u, 6, 3, C.belt);
    },
  };
  const turn = (k) => { goes[k] = (goes[k] + 1) % 3; balls.forEach((o) => { if (o.kind === k) o.to = goes[k]; }); keys[k].setAttribute('aria-label', `${KINDS[k][0]}: ${PLACES[goes[k]][0]}. Press for the next place`); set(say, `${KINDS[k][2]} ${PLACES[goes[k]][2]}`); scene.redraw(); };
  keys.forEach((b, k) => { b.onclick = () => turn(k); });
  // The slide itself can be pressed too: the one nearest to the pointer.
  canvas.onclick = (e) => { let best = 40, k = -1; for (let i = 0; i < 3; i++) for (let v = 0; v <= 1; v += 0.05) { const [x, y] = slide(i, v), d = Math.hypot(e.offsetX - x, e.offsetY - y); if (d < best) { best = d; k = i; } } if (k >= 0) turn(k); };
  return run(scene);
}
