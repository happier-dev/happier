// A pinball machine as wide as the screen. Something happens on GitHub, and the ball is in play: it rolls through the gate that checks its
// signature, hits the rule that waits for it, runs into your Action, and drops into the hole that lights up the Run. Press a target.
import { STILL, TAU, clamp, hash, lerp, run } from '../scene.js';
import { box, disc, faces, line, oval, poly, words } from '../cli-sdk/parts.js';

/** The four targets are the page's tabs: `steps` are [id, name]. */
export const html = (steps) => `<div class="xs xs-pin"><canvas aria-hidden="true"></canvas><div class="xs-pin__k" role="tablist" aria-label="From an event to a Workflow step">${steps.map(([id, name], i) => `<button type="button" role="tab" id="xe-t-${id}" aria-controls="xe-p-${id}" aria-selected="${!i}" tabindex="${i ? -1 : 0}" data-xet="${i}"${i ? '' : ' data-on'}>${name}</button>`).join('')}</div></div>`;
const HUE = ['#5fd0e8', '#ffcf5c', '#ff7a5c', '#6be39a'], STAY = 3;

/** `pick(i)` shows a target's panel; the scene calls it when the ball gets there by itself. */
export function mount(host, pick) {
  const el = host.querySelector('.xs-pin'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('[role="tab"]')];
  let W, H, k, small, art, T = [], start, ball, trip = null, at = -1, since = STILL ? 1 : 0, wait = 0.2, held = 0, score = 0, trail = [], flash = [0, 0, 0, 0];
  const names = ['github'];
  /** From one target to the next, over a cushion or two. */
  const legs = (to) => { const a = [ball.x, ball.y], b = T[to], up = to % 2 ? H - 30 * k : 26 * k, m = [lerp(a[0], b.x, 0.36), up], n = [lerp(a[0], b.x, 0.72), H - up]; return Math.abs(b.x - a[0]) < 40 ? [a, [b.x, b.y]] : [a, m, n, [b.x, b.y]]; };
  const shoot = (to, mine) => { const pts = legs(to), len = pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0); trip = { pts, len, gone: 0, to, v: Math.max(len / (mine ? 0.55 : 0.85), 900) }; };
  const land = (to) => { at = to; trip = null; since = 0; flash[to] = 1; score += [100, 500, 1000, 5000][to]; };
  keys.forEach((b, i) => b.addEventListener('click', () => { held = 5; if (STILL) { ball = { ...T[i] }; land(i); scene.redraw(); } else if (at !== i || trip) shoot(i, true); }));
  function bumper(c, i, t) {
    const p = T[i], r = p.r, f = flash[i], on = i === at, hue = HUE[i]; if (f > 0.05) { c.globalAlpha = f * 0.35; disc(c, p.x, p.y, r * (1.35 + (1 - f) * 0.5), hue); c.globalAlpha = 1; }
    if (i === 0) { for (const d of [-1, 1]) { box(c, p.x + d * r * 1.05 - 7 * k, p.y - r * 0.9, 14 * k, r * 1.8, '#e9e4f7', 6 * k); disc(c, p.x + d * r * 1.05, p.y - r * 0.9, 8 * k, hue); } c.save(); c.translate(p.x, p.y); c.scale(1, 1); c.fillStyle = on ? hue : '#3d2c70'; c.beginPath(); c.moveTo(0, -r * 0.8); c.lineTo(r * 0.66, -r * 0.5); c.quadraticCurveTo(r * 0.66, r * 0.42, 0, r * 0.85); c.quadraticCurveTo(-r * 0.66, r * 0.42, -r * 0.66, -r * 0.5); c.fill(); line(c, [[-r * 0.26, 0], [-r * 0.05, r * 0.22], [r * 0.3, -r * 0.2]], on ? '#12203a' : hue, 6 * k); c.restore(); return; }
    if (i === 3) { disc(c, p.x, p.y, r, '#120a2a'); c.strokeStyle = hue; c.lineWidth = 7 * k; c.beginPath(); c.arc(p.x, p.y, r, 0, TAU); c.stroke(); for (let q = 0; q < 14; q++) { const a = (q * TAU) / 14; disc(c, p.x + Math.cos(a) * r * 1.3, p.y + Math.sin(a) * r * 1.3, 4.5 * k, (on ? Math.floor(t * 9) + q : q) % 2 ? hue : '#3d2c70'); } return; }
    const kick = 1 + f * 0.1; disc(c, p.x + 4 * k, p.y + 7 * k, r * kick, 'rgba(0,0,0,.3)'); disc(c, p.x, p.y, r * kick, '#f3eefc'); disc(c, p.x, p.y, r * 0.8 * kick, on ? hue : '#4b3788'); for (let q = 0; q < 10; q++) { const a = (q * TAU) / 10 + t * 0.4; disc(c, p.x + Math.cos(a) * r * 0.9 * kick, p.y + Math.sin(a) * r * 0.9 * kick, 3.4 * k, hue); }
    const ink = on ? '#2a1550' : '#fff'; if (i === 1) { line(c, [[p.x - r * 0.34, p.y - r * 0.3], [p.x + r * 0.34, p.y - r * 0.3], [p.x, p.y + r * 0.08], [p.x - r * 0.34, p.y - r * 0.3]], ink, 5 * k); line(c, [[p.x, p.y + r * 0.08], [p.x, p.y + r * 0.42]], ink, 5 * k); } else words(c, 'run()', p.x, p.y + 1, r * 0.42, ink, { weight: 700, font: 'ui-monospace, Menlo, monospace' });
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.25,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; k = small ? 0.72 : clamp(W / 1500, 0.8, 1.06); art = await faces(names, 60 * dpr); const mid = W / 2, gap = small ? 0 : Math.min(340 * k, (W - 380 * k) / 4.1), r = (small ? 38 : 54) * k;
      start = small ? { x: 34, y: H - 40 } : { x: mid - gap * 1.98, y: H / 2 }; T = small ? [[0.36, 0.24], [0.74, 0.36], [0.34, 0.58], [0.72, 0.8]].map(([x, y]) => ({ x: W * x, y: H * y, r })) : [0, 1, 2, 3].map((i) => ({ x: mid + (i - 1.02) * gap * 1.08, y: H * [0.4, 0.56, 0.36, 0.52][i], r: r * [1, 1, 1.16, 1][i] }));
      if (!ball) ball = { ...start }; if (STILL) { ball = { ...T[0] }; at = 0; } keys.forEach((b, i) => { b.style.left = `${T[i].x.toFixed(0)}px`; b.style.top = `${(T[i].y + T[i].r + (small ? 24 : 34) * k).toFixed(0)}px`; });
    },
    frame(c, t, dt) {
      since += dt; held -= dt; flash = flash.map((f) => f * Math.exp(-dt * 2.6));
      if (!STILL) {
        if (!trip && since > (at < 0 ? wait : STAY) && held < 0) { if (at === 3) { at = -1; since = 0; wait = 0.7; ball = { ...start }; trail = []; } else shoot(at + 1, false); }
        if (trip) { trip.gone += trip.v * dt; let left = trip.gone, i = 0; const { pts } = trip; for (; i < pts.length - 1; i++) { const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); if (left < l) { ball.x = lerp(pts[i][0], pts[i + 1][0], left / l); ball.y = lerp(pts[i][1], pts[i + 1][1], left / l); break; } left -= l; } trail.push([ball.x, ball.y]); if (trail.length > 14) trail.shift(); if (i === pts.length - 1) { const to = trip.to; ball.x = T[to].x; ball.y = T[to].y; land(to); pick(to); } } else if (trail.length) trail.shift();
      }
      // The table: rails, painted stars, lamps in rows, the lane of the plunger and two flippers.
      for (let i = 0; i < 38; i++) { const x = hash(i, 1) * W, y = 34 * k + hash(i, 2) * (H - 68 * k); c.globalAlpha = 0.2; disc(c, x, y, 2 + hash(i, 3) * 3, '#c9b6ff'); c.globalAlpha = 1; }
      c.strokeStyle = 'rgba(160,130,255,.22)'; c.lineWidth = 16 * k; for (const r of [150, 260, 380]) { c.beginPath(); c.arc(W / 2, H + 30 * k, r * k, Math.PI, 0); c.stroke(); }
      for (const y of [0, H - 18 * k]) { box(c, 0, y, W, 18 * k, '#c0392b'); box(c, 0, y + (y ? 0 : 13 * k), W, 5 * k, '#f4b942'); } for (let x = (W / 2) % (54 * k); x < W; x += 54 * k) { const lit = (Math.floor(x / 54) + Math.floor(t * 4)) % 3 === 0; disc(c, x, 7 * k, 4 * k, lit ? '#fff0b8' : '#7c1d10'); disc(c, x, H - 7 * k, 4 * k, lit ? '#fff0b8' : '#7c1d10'); }
      for (const [x, y, flip] of [[(T[1].x + T[2].x) / 2 - 92 * k, H - 46 * k, 1], [(T[1].x + T[2].x) / 2 + 92 * k, H - 46 * k, -1]]) if (!small) { const lift = trip && trip.gone / trip.len < 0.3 ? -0.5 : 0.32; c.save(); c.translate(x, y); c.scale(flip, 1); c.rotate(lift); poly(c, [[0, -11 * k], [70 * k, -5 * k], [70 * k, 5 * k], [0, 11 * k]], '#f3eefc'); disc(c, 0, 0, 11 * k, '#f4b942'); disc(c, 70 * k, 0, 5 * k, '#f3eefc'); c.restore(); }
      if (T.length && !small) { c.setLineDash([3, 11]); c.strokeStyle = 'rgba(255,255,255,.28)'; c.lineWidth = 3; c.lineCap = 'round'; c.beginPath(); c.moveTo(start.x + 40 * k, start.y); for (const p of T) c.lineTo(p.x, p.y); c.stroke(); c.setLineDash([]); }
      // GitHub holds the plunger.
      if (!small) { const pull = at < 0 && !trip ? Math.min(1, since / Math.max(0.2, wait)) * 26 * k : 0; box(c, 0, start.y - 5 * k, start.x - 74 * k - pull, 10 * k, '#c9c3dc'); box(c, start.x - 76 * k - pull, start.y - 17 * k, 14 * k, 34 * k, '#f4b942', 4); disc(c, start.x - 128 * k - pull, start.y, 40 * k, '#f3eefc'); disc(c, start.x - 128 * k - pull, start.y, 34 * k, '#1a1c2e'); if (art.github) c.drawImage(art.github, start.x - 128 * k - pull - 21 * k, start.y - 21 * k, 42 * k, 42 * k); }
      T.forEach((_, i) => bumper(c, i, t));
      trail.forEach(([x, y], i) => { c.globalAlpha = (i / trail.length) * 0.35; disc(c, x, y, 13 * k * (i / trail.length), '#fff'); c.globalAlpha = 1; });
      const bx = at === 0 && !trip ? ball.x : ball.x, by = at >= 0 && !trip ? T[at].y - (at === 3 ? 0 : T[at].r + 15 * k) : ball.y; oval(c, bx + 3 * k, by + 6 * k, 14 * k, 12 * k, 'rgba(0,0,0,.35)'); disc(c, bx, by, 14 * k, '#cfd3df'); disc(c, bx - 1.5 * k, by - 2 * k, 11 * k, '#eef0f6'); disc(c, bx - 5 * k, by - 5 * k, 3.6 * k, '#fff');
      if (!small) { const s = String(score % 1000000).padStart(6, '0'), x = Math.min(W - 118 * k, (W + 1240) / 2 - 70); box(c, x - 92 * k, 34 * k, 184 * k, 46 * k, '#120a2a', 8 * k); words(c, s, x, 58 * k, 28 * k, '#ffb03a', { weight: 700, font: 'ui-monospace, Menlo, monospace' }); }
    },
  };
  return run(scene);
}
