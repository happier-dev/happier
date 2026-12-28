// The goal as a box with room for 24 chocolate coins, a row for each currency. Nothing happens before you start it. One arm goes first, then
// the crew reaches in from both edges of the screen. Two coins don't match and go back; the lid closes on 24, and you accept it.
// There is one button, and it always does the thing that is yours to do.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, lerp, run } from '../scene.js';
import { C, PAINT, box, disc, line, logos, oval, poly, tick, words } from './parts.js';

const COLS = 8, ROWS = [['EUR', '€'], ['CHF', 'Fr'], ['USD', '$']], ALL = COLS * ROWS.length, PILOT = [2, 11], WRONG = [12, 14], CREW = ['claude', 'codex', 'antigravity', 'opencode'];
const T = { ask: 1.5, reach: 0.36, back: 0.28, look: 2.4 };
/** The steps of the job: the button, and what the line under the box says. `n` is how many match. */
const STEPS = {
  plan: ['Start', () => '<b>0 of 24 match.</b> Nothing runs until you start it.'],
  pilot: ['Hold', (n) => `<b>${n} of 24 match.</b> One worker goes first.`],
  crew: ['Hold', (n) => `<b>${n} of 24 match.</b> It holds, so the crew does the rest.`],
  held: ['Continue', () => '<b>On hold.</b> Nothing new starts until you continue.'],
  wrong: ['Send back', () => '<b>22 of 24 match.</b> Two are a cent off.'],
  again: ['Hold', (n) => `<b>${n} of 24 match.</b> The same worker does them again.`],
  done: ['Accept', () => '<b>24 of 24 match.</b> The proof is in the box.'],
  yours: ['Accepted', () => '<b>Accepted.</b> Merging it is your next decision.'],
};
const LINES = Object.values(STEPS).map(([, f]) => f(22));
export const html = `<div class="fy-x"><canvas aria-hidden="true"></canvas><button type="button" class="fy-go"><span class="ed-reserve"><span>${STEPS.wrong[0]}</span>${reserveHTML(Object.values(STEPS).map(([b]) => b))}</span></button><p class="fy-say ed-reserve"><span aria-live="polite">${STEPS.wrong[1]()}</span>${reserveHTML(LINES)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.fy-x'), canvas = el.querySelector('canvas'), button = el.querySelector('button'), label = button.querySelector('.ed-reserve > span'), text = el.querySelector('p span');
  let W, H, k, p, x0, y0, faces, small, phase = 'plan', since = 0, before = '', coins, jobs = [], arms, dark;
  const fresh = () => { coins = Array.from({ length: ALL }, () => ({ on: 0, bad: 0, pop: 1 })); jobs = []; }, count = () => coins.filter((a) => a.on && !a.bad).length;
  const slot = (i) => [x0 + (i % COLS + 0.5) * p, y0 + (Math.floor(i / COLS) + 0.5) * p];
  const go = (next) => { phase = next; since = 0; if (next === 'pilot') jobs = PILOT.map((i) => ({ i, arm: 0 })); if (next === 'crew') jobs = coins.map((a, i) => ({ i, arm: (i % COLS < COLS / 2 ? 0 : 1) + (i < COLS || (i < 2 * COLS && i % 2) ? 0 : 2) })).filter(({ i }) => !coins[i].on).sort((a, b) => hash(a.i, 5) - hash(b.i, 5)); if (next === 'wrong') WRONG.forEach((i) => { coins[i].bad = 1; }); if (next === 'again') jobs = WRONG.flatMap((i) => [{ i, take: true, arm: 1 }, { i, arm: 1 }]); if (next === 'plan') fresh(); };
  const act = () => { if (phase === 'plan') go('pilot'); else if (['pilot', 'crew', 'again'].includes(phase)) { before = phase; phase = 'held'; since = 0; } else if (phase === 'held') { phase = before; since = 0; } else if (phase === 'wrong') go('again'); else if (phase === 'done') go('yours'); };
  /** Without movement a press shows where the step ends. */
  const finish = () => { const put = (list) => list.forEach((i) => { coins[i].on = 1; coins[i].bad = 0; }); if (phase === 'pilot' || phase === 'crew') { put(coins.map((_, i) => i)); go('wrong'); } if (phase === 'again') { put(WRONG); go('done'); } jobs = []; };
  button.onclick = () => { act(); if (STILL) finish(); scene.redraw(); };
  function coin(c, x, y, r, i, { bad = 0, squash = 1 } = {}) { const [, sign] = ROWS[Math.floor(i / COLS)]; c.save(); c.translate(x, y); c.scale(squash, 1); disc(c, 0, 1.5 * k, r, 'rgba(60,20,20,.35)'); disc(c, 0, 0, r, bad ? '#8f8a93' : '#d99a26'); disc(c, 0, -1, r * 0.9, bad ? '#b7b2bb' : '#f7c548'); c.strokeStyle = bad ? '#8f8a93' : '#d99a26'; c.lineWidth = 1.6 * k; c.beginPath(); c.arc(0, -1, r * 0.7, 0, 7); c.stroke(); words(c, sign, 0, -0.5, r * 0.84, bad ? '#5c5763' : '#8a5710', { weight: 700 }); if (bad) line(c, [[-r * 0.1, -r], [r * 0.16, -r * 0.4], [-r * 0.12, 0.1 * r], [r * 0.12, r * 0.86]], '#d3402f', 2.6 * k); c.restore(); }
  /** An arm from the edge of the screen to (x, y): two beams, a joint with the agent's logo, and a grip. */
  function arm(c, a, x, y, hold) { const bx = a.side < 0 ? -30 : W + 30, by = a.y, mx = lerp(bx, x, 0.52), my = lerp(by, y, 0.5) + a.bend * (small ? 26 : 62) * k, hue = PAINT[a.id], w = (small ? 11 : 17) * k; line(c, [[bx, by + 5 * k], [mx, my + 5 * k], [x, y + 5 * k]], 'rgba(0,0,0,.16)', w); line(c, [[bx, by], [mx, my]], hue, w * 1.25); line(c, [[mx, my], [x, y]], hue, w); line(c, [[lerp(mx, x, 0.12), lerp(my, y, 0.12)], [lerp(mx, x, 0.8), lerp(my, y, 0.8)]], 'rgba(255,255,255,.3)', 2.4 * k); if (hold !== undefined) coin(c, x, y, p * 0.4, hold.i, { bad: hold.bad }); const r = (small ? 17 : 27) * k; disc(c, mx, my, r, '#1a1c2e'); if (faces[a.id]) c.drawImage(faces[a.id], mx - r * 0.58, my - r * 0.58, r * 1.16, r * 1.16); const s = Math.sign(x - mx) || 1; for (const d of [-1, 1]) line(c, [[x - s * p * 0.46, y + d * 5 * k], [x - s * p * 0.2, y + d * p * 0.44], [x + s * p * 0.12, y + d * p * 0.42]], '#1a1c2e', 5 * k); }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.72 : clamp(W / 1700, 0.86, 1.05); p = small ? Math.min(41, (W - 96) / COLS) : 62 * k; x0 = W / 2 - (p * COLS) / 2 + (small ? 12 : 0); y0 = H / 2 - (p * ROWS.length) / 2 + (small ? 0 : 14 * k); dark = document.documentElement.dataset.theme !== 'light'; faces = await logos(60 * dpr); arms = CREW.map((id, i) => ({ id, side: i % 2 ? 1 : -1, y: H * [0.26, 0.22, 0.78, 0.74][i], bend: i < 2 ? -1 : 1, job: null, t: 0 })); if (!coins) { fresh(); if (STILL) { coins.forEach((a) => { a.on = 1; }); go('wrong'); } } },
    frame(c, t, dt) {
      since += dt; const held = phase === 'held', busy = arms.some((a) => a.job);
      if (!STILL) {
        if (phase === 'plan' && since > T.ask) go('pilot'); else if (phase === 'pilot' && !jobs.length && !busy && since > 0.4) { if (since > 2.2) go('crew'); } else if (phase === 'crew' && !jobs.length && !busy) go('wrong'); else if (phase === 'wrong' && since > T.look) go('again'); else if (phase === 'again' && !jobs.length && !busy) go('done'); else if (phase === 'done' && since > T.look + 1) go('yours'); else if (phase === 'yours' && since > 3.2) go('plan'); else if (held && since > 7) act();
      }
      // Every arm takes the next job that is its own, or anybody's. On hold it finishes the one in its grip.
      arms.forEach((a, i) => { if (a.job) { a.t += dt; const { job } = a; if (!job.done && a.t >= T.reach) { job.done = true; const q = coins[job.i]; if (job.take) { q.on = 0; q.bad = 0; } else { q.on = 1; q.pop = 0; } } if (a.t >= T.reach + T.back) a.job = null; } if (!a.job && !held && jobs.length) { const n = jobs.findIndex((j) => j.arm === undefined || j.arm === i); if (n >= 0) { a.job = jobs.splice(n, 1)[0]; a.t = 0; } } });
      const w = p * COLS, h = p * ROWS.length, pad = 17 * k, out = phase === 'yours' ? ease((since - 2.3) / 0.8) : phase === 'plan' ? ease(since / 0.5) - 1 : 0, shift = out * (W / 2 + w); if (!small) oval(c, W / 2 + shift, y0 + h + 44 * k, w * 0.66, 22 * k, dark ? 'rgba(0,0,0,.4)' : 'rgba(60,30,30,.12)');
      c.save(); c.translate(shift, 0); const l = x0 - pad - (small ? 26 : 50 * k), bw = w + pad * 2 + (small ? 26 : 50 * k); box(c, l, y0 - pad + 10 * k, bw, h + pad * 2 + 16 * k, '#7e2440', 18 * k); box(c, l, y0 - pad, bw, h + pad * 2, '#c23f63', 18 * k); box(c, l + 7 * k, y0 - pad + 7 * k, bw - 14 * k, h + pad * 2 - 14 * k, '#8f2a49', 13 * k);
      ROWS.forEach(([name], r) => words(c, name, x0 - (small ? 17 : 31 * k), y0 + (r + 0.5) * p, small ? 11 : 15 * k, '#ffdfe6', { weight: 600 }));
      coins.forEach((a, i) => { const [x, y] = slot(i); disc(c, x, y, p * 0.43, '#5f1a30'); a.pop = Math.min(1, a.pop + dt / 0.25); if (a.on) coin(c, x, y, p * 0.4 * (1 + Math.sin(a.pop * Math.PI) * 0.14), i, { bad: a.bad }); });
      // The lid: it leans behind the box, and comes down when everything matches.
      const shut = phase === 'done' ? ease((since - 0.5) / 0.5) : phase === 'yours' ? 1 : 0; if (shut > 0) { c.save(); c.globalAlpha = Math.min(1, shut * 2); c.translate(0, -(1 - shut) * 150 * k); box(c, l - 5 * k, y0 - pad - 5 * k, bw + 10 * k, h + pad * 2 + 13 * k, '#d9557a', 20 * k); box(c, l - 5 * k, y0 + h + pad - 6 * k, bw + 10 * k, 14 * k, '#b33a5b', [0, 0, 20 * k, 20 * k]); const mx = l + bw / 2, my = y0 + h / 2; if (phase === 'yours') { const tie = ease(since / 0.4), rw = 26 * k; c.globalAlpha = tie; box(c, mx - rw / 2, y0 - pad - 5 * k, rw, h + pad * 2 + 13 * k, C.sun); box(c, l - 5 * k, my - rw / 2, bw + 10 * k, rw, C.sun); for (const d of [-1, 1]) { c.fillStyle = '#ffd37a'; c.beginPath(); c.moveTo(mx, my); c.bezierCurveTo(mx + d * 30 * k, my - 62 * k * tie, mx + d * 92 * k, my - 34 * k * tie, mx, my); c.fill(); poly(c, [[mx, my], [mx + d * 46 * k, my + 34 * k], [mx + d * 26 * k, my + 44 * k]], '#e0a02e'); } disc(c, mx, my, 12 * k, '#e0a02e'); } else { words(c, small ? 'All 24 carts match' : 'All 24 currency carts match the ledger', mx, my - 12 * k, (small ? 20 : 25) * k, '#fff', { weight: 500 }); tick(c, mx, my + 26 * k, 14 * k, '#2f9e64'); } c.restore(); }
      c.restore();
      arms.forEach((a, i) => { const { job } = a, home = [a.side < 0 ? (small ? -20 : W * 0.1) : small ? W + 20 : W * 0.9, a.y + (a.bend < 0 ? 26 : -10) * k + Math.sin(t * 1.4 + i) * 4 * k]; if (small && !job) return; let x, y, grip; if (job) { const [sx, sy] = slot(job.i), inward = a.t < T.reach, u = inward ? ease(a.t / T.reach) : 1 - ease((a.t - T.reach) / T.back); const edge = [a.side < 0 ? -40 : W + 40, a.y]; const from = inward || job.take ? edge : home; x = lerp(from[0], sx + a.side * p * 0.1, u); y = lerp(from[1], sy, u); if (inward !== !!job.take) grip = { i: job.i, bad: job.take ? 1 : 0 }; } else [x, y] = home; arm(c, a, x, y, grip); });
      const n = count(), now = STEPS[phase][1](n); if (text.dataset.v !== now) { text.dataset.v = now; text.innerHTML = now; } if (label.textContent !== STEPS[phase][0]) label.textContent = STEPS[phase][0]; button.disabled = phase === 'yours'; button.toggleAttribute('data-call', ['plan', 'wrong', 'done', 'held'].includes(phase));
    },
  };
  return run(scene);
}
