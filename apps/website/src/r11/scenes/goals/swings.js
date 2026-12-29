// Saying "go on" forty times is pushing a child on a swing. Without a goal every agent slows down and calls for you, and you run from one to the
// next. With a goal they swing by themselves, higher each time, until their feet ring the bell. Then they stop.
import { STILL, TAU, clamp, ease, press, run } from '../scene.js';
import { bench, box, bubble, disc, figure, keys, line, logos, oval, robot, says, tick } from './parts.js';

const SAY = ['<b>No goal.</b> Every one stops and waits for the next “go on”. From you.', '<b>One goal each.</b> They swing by themselves, until the bell rings.'];
const IDS = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'grok', 'claude'], ASKS = ['Again!', 'Go on?', 'And now?', 'Next?', 'Again!'], REACH = [0.98, 0.9, 1.02, 0.94, 0.86, 1, 0.92], PUSH = 6.4, END = 17;
export const html = `<div class="gx gx-swings"><canvas aria-hidden="true"></canvas><div class="gx-f">${keys('What the agents have', ['Without a goal', 'With a goal'], 1)}${says(SAY[1], SAY)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-swings'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span');
  let W, H, k, G, top, L, small, faces, maya, seat, xs = [], amp = [], rung = [], goal = STILL, clock = STILL ? 8 : 0, held = false, phase = 0, at = 0, to = 0, run0 = 0;
  const start = (next) => { goal = next; clock = 0; press(buttons, next ? 1 : 0); text.innerHTML = SAY[next ? 1 : 0]; if (next) { rung = xs.map(() => 0); amp = amp.map((a) => Math.max(a, 0.14)); } };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; start(!!i); if (STILL) { amp = xs.map((_, n) => (i ? REACH[n] : 0.05)); scene.redraw(); } }; });
  const scene = {
    el, canvas, still: 8, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; k = Math.min(H / 460, small ? 0.78 : 1.12); G = H - 30 * k; top = 34 * k; L = 268 * k; const left = (small ? 118 : 372) * k, room = W - left - (small ? 60 : 290) * k, n = Math.max(2, Math.floor(room / (300 * k)) + 1), gap = small ? 222 * k : room / (n - 1);
      xs = Array.from({ length: n }, (_, i) => left + i * gap); if (amp.length !== n) { amp = xs.map((_, i) => 0.36 - (i % 4) * 0.07); rung = xs.map(() => 0); if (STILL) { amp = xs.map((_, i) => REACH[i]); phase = 1; } }
      [faces, maya, seat] = await Promise.all([logos(46 * dpr), figure('maya', 84 * k * dpr, { full: true, arm: 'hold' }), figure('maya', 86 * k * dpr)]); if (!clock && !STILL) start(false); else press(buttons, goal ? 1 : 0);
    },
    frame(c, t, dt) {
      clock += dt; phase += dt * 2.35; if (!STILL && !held && clock > (goal ? END - PUSH : PUSH)) start(!goal);
      const swing = STILL ? 1 : Math.sin(phase);
      // Sand under the swings, and one long beam from edge to edge.
      c.fillStyle = 'rgba(120,60,20,.2)'; c.fillRect(0, G - 4 * k, W, H); xs.forEach((x) => oval(c, x, G + 4 * k, 92 * k, 9 * k, 'rgba(80,36,10,.2)'));
      const posts = [xs[0] - 150 * k, ...xs.slice(1).map((x, i) => (i % 2 ? (x + xs[i]) / 2 : null)), xs.at(-1) + 212 * k].filter((x) => x !== null); if (!small) for (const x of posts) for (const d of [-1, 1]) line(c, [[x, top], [x + d * 42 * k, G]], '#8e3f2f', 11 * k); line(c, [[-20, top], [W + 20, top]], '#a84c38', 15 * k);
      // Who needs a push? You run to the slowest.
      if (!goal && !STILL) { run0 += dt; const x = xs[to] - 92 * k, near = Math.abs(at - x) < 8 * k; if (near && swing < -0.35) { amp[to] = 0.4; let low = 0; amp.forEach((a, i) => { if (i !== to && (low === to || a < amp[low])) low = i; }); to = low; } else at += Math.sign(x - at) * Math.min(Math.abs(x - at), 620 * k * dt); }
      xs.forEach((x, i) => {
        if (!STILL) { if (!goal) amp[i] *= Math.exp(-dt * 0.42); else if (rung[i]) { rung[i] += dt; amp[i] = Math.max(0.09, amp[i] * Math.exp(-dt * 0.9)); } else { amp[i] += dt * (0.17 + (i % 3) * 0.022); if (amp[i] >= REACH[i] && swing > 0.96) rung[i] = 0.01; } }
        const a = amp[i] * swing, sx = Math.sin(a), cx = Math.cos(a), bx = x + (Math.sin(REACH[i]) * L + 52 * k), by = top + Math.cos(REACH[i]) * L - 26 * k, ring = rung[i] && rung[i] < 1.6 ? Math.sin(rung[i] * 26) * 0.45 * (1 - rung[i] / 1.6) : 0;
        // The bell: where the finish is.
        if (goal || STILL) { c.save(); c.translate(bx, top); line(c, [[0, 0], [0, by - top - 12 * k]], '#6b3a2a', 2.4 * k); c.translate(0, by - top - 12 * k); c.rotate(ring); c.fillStyle = '#e8a91f'; c.beginPath(); c.moveTo(-6 * k, 0); c.quadraticCurveTo(-11 * k, 14 * k, -17 * k, 24 * k); c.lineTo(17 * k, 24 * k); c.quadraticCurveTo(11 * k, 14 * k, 6 * k, 0); c.fill(); disc(c, 0, 27 * k, 4.5 * k, '#a66f0a'); c.restore(); if (rung[i] && rung[i] < 1) for (let r = 0; r < 6; r++) { const q = (r / 6) * TAU, d = (30 + rung[i] * 22) * k; line(c, [[bx + Math.cos(q) * d, by + Math.sin(q) * d], [bx + Math.cos(q) * (d + 9 * k), by + Math.sin(q) * (d + 9 * k)]], '#e8a91f', 3 * k); } if (rung[i] > 0.4 || STILL) tick(c, bx, by - 30 * k, 12 * k); }
        // The swing hangs from the beam and turns round it, with whoever sits on it.
        for (const d of [-30, 30]) line(c, [[x + d * k, top], [x + L * sx + d * k * cx, top + L * cx - d * k * sx]], '#8a6a5c', 3 * k); c.save(); c.translate(x, top); c.rotate(-a); const kick = goal || STILL ? clamp(0.5 + swing * 0.9) : 0.12; for (const d of [-9, 11]) line(c, [[d * k, L + 2 * k], [(d + 16 + kick * 22) * k, L + (22 - kick * 14) * k]], '#2c2f45', 9 * k); robot(c, IDS[i % IDS.length], 0, L + 3 * k, 88 * k, faces, { arms: [[-29 * k, L - 54 * k], [29 * k, L - 54 * k]] }); box(c, -40 * k, L, 80 * k, 9 * k, '#7a3a2a', 3 * k); c.restore();
        if (!goal && !STILL) bubble(c, ASKS[i % ASKS.length], x + 6 * k, top + L - 108 * k, (small ? 15 : 17) * k, ease((0.17 - amp[i]) / 0.05));
      });
      if (goal || STILL) { if (!small) bench(c, 112 * k, G + 6 * k, k, seat); at = 60 * k; } else { const moving = Math.abs(at - (xs[to] - 92 * k)) > 8 * k, left = xs[to] - 92 * k < at; c.save(); c.translate(at, G + 8 * k - (moving ? Math.abs(Math.sin(run0 * 15)) * 9 * k : 0)); if (left && moving) c.scale(-1, 1); c.rotate(moving ? 0.12 : 0); c.drawImage(maya, -42 * k, -168 * k, 84 * k, 168 * k); c.restore(); }
    },
  };
  return run(scene);
}
