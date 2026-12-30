// A ball is stuck in a tree. One agent throws a shoe, and the shoe stays up there, too. They go on until the ball is down, and
// "done" has to wait a little longer: nothing else may be left in the tree. You can throw something as well, which makes it later still.
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run, set } from '../scene.js';
import { bench, bubble, disc, figure, line, logos, mind, oval, robot, says, sign, thing, thrown } from './parts.js';

const SAY = [
  '<b>The goal:</b> get the ball down. That’s all anybody told them.',
  '<b>Try 1, a shoe.</b> Now there’s a shoe in the tree.', '<b>Try 2, a stick.</b> The ball wobbles. Closer.', '<b>Try 3, a boomerang.</b> It comes back. Good to know.',
  '<b>Try 4, a broom.</b> The ball is down!', '<b>Not done yet.</b> Something else is still up there.', '<b>Now it’s true.</b> Everybody can go home.',
];
const AT = [0, 1.5, 4.4, 7.9, 11.4, 13, 15.2], END = 19.5, YOURS = ['teddy', 'banana', 'umbrella', 'cushion'];
/** The crown: [x, y, size] from the foot of the trunk, back to front. */
const CROWN = [[-215, -235, 70], [218, -240, 76], [-150, -300, 96], [158, -305, 102], [-62, -372, 104], [66, -366, 110], [0, -285, 132], [-108, -222, 78], [112, -226, 84]];
const BALL = [-122, -308], SHOE = [-8, -372], SPOTS = [[62, -350], [140, -285], [-40, -262], [178, -340], [40, -245], [-175, -262], [108, -392]];

export const html = `<div class="gx gx-tree"><canvas aria-hidden="true"></canvas>${sign('Goal', [['The ball is down', '', 'ok'], ['Nothing else is up there', '', 'no']])}
  <div class="gx-f"><button type="button" class="gx-go">Throw something, too</button>${says(SAY[5], SAY)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-tree'), canvas = el.querySelector('canvas'), goals = [...el.querySelectorAll('.gx-sign li')], button = el.querySelector('button'), text = el.querySelector('.gx-say span');
  let W, H, k, G, cx, faces, maya, back, front, small, clock = STILL ? 0 : 0.5, said = -1, yours = [], count = 0;
  const at = ([x, y]) => [cx + x * k, G + y * k];
  const tell = (i) => { if (said !== i) { said = i; text.innerHTML = SAY[i]; } };
  button.onclick = () => { if (clock > 14.6) clock = 0; const kind = YOURS[count % YOURS.length], spot = SPOTS[count % SPOTS.length]; count++; yours.push({ kind, spot, age: STILL ? 9 : 0 }); if (yours.length > SPOTS.length) yours.shift(); scene.redraw(); };

  function paint(dpr) {
    const night = isDark(), sheet = () => { const s = document.createElement('canvas'); s.width = W * dpr; s.height = H * dpr; const c = s.getContext('2d'); c.scale(dpr, dpr); return [s, c]; };
    const leaf = night ? ['#1d4a38', '#24573f', '#2c6548'] : ['#3f8a55', '#4b9a5f', '#59a96b'], grass = night ? ['#16352b', '#1c4134'] : ['#a8d3a0', '#8fc48b'];
    let c; [back, c] = sheet();
    // The park, from one edge to the other: far trees, a lawn, a path.
    for (let i = 0; i < W / 92 + 1; i++) { const x = i * 92 + hash(i, 3) * 40, r = 24 + hash(i, 5) * 26; c.fillStyle = grass[0]; c.beginPath(); c.arc(x, G - 40 * k - r * 0.7, r, 0, TAU); c.fill(); c.fillRect(x - 3, G - 40 * k - r * 0.4, 6, r + 14); }
    c.fillStyle = grass[0]; c.beginPath(); c.moveTo(0, G - 26 * k); for (let x = 0; x < W + 40; x += 40) c.lineTo(x, G - (32 + Math.sin(x / 210) * 9) * k); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    c.fillStyle = grass[1]; c.beginPath(); c.moveTo(0, G - 6 * k); for (let x = 0; x < W + 40; x += 40) c.lineTo(x, G - (8 + Math.sin(x / 260 + 1) * 4) * k); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    oval(c, cx, G + 6 * k, 250 * k, 16 * k, night ? 'rgba(0,0,0,.28)' : 'rgba(30,70,40,.2)');
    // Trunk and branches, then the back of the crown.
    const wood = night ? '#4d3727' : '#7a5636'; c.fillStyle = wood; c.beginPath(); c.moveTo(cx - 44 * k, G + 6 * k); c.quadraticCurveTo(cx - 22 * k, G - 40 * k, cx - 24 * k, G - 190 * k); c.lineTo(cx + 24 * k, G - 190 * k); c.quadraticCurveTo(cx + 24 * k, G - 40 * k, cx + 50 * k, G + 6 * k); c.fill();
    for (const [a, b] of [[[-10, -150], [-128, -290]], [[10, -150], [128, -280]], [[0, -180], [-8, -350]]]) line(c, [at(a), at(b)], wood, 20 * k);
    CROWN.forEach(([x, y, r], i) => disc(c, ...at([x, y]), r * k, leaf[i < 4 ? 0 : i < 7 ? 1 : 2]));
    for (let i = 0; i < 90; i++) { const [x, y, r] = CROWN[i % 9], a = hash(i) * TAU, d = Math.sqrt(hash(i, 2)) * r * 0.86; c.save(); c.translate(...at([x + Math.cos(a) * d, y + Math.sin(a) * d])); c.rotate(hash(i, 4) * 3); oval(c, 0, 0, 8 * k, 4.2 * k, leaf[(i + 1) % 3]); c.restore(); }
    // A few leaves in front, so that what is stuck is really in the tree.
    [front, c] = sheet(); for (const [n, [x, y]] of [BALL, SHOE, ...SPOTS].entries()) for (let i = 0; i < 5; i++) { c.save(); c.translate(...at([x + (i - 2) * 11, y + 19 + hash(i, n) * 9])); c.rotate((hash(i + 9, n) - 0.5) * 1.6); oval(c, 0, 0, 13 * k, 7.5 * k, leaf[(i + n) % 2 + 1]); c.restore(); }
  }
  const scene = {
    el, canvas, still: 13.4, threshold: 0.25,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = Math.min((H - 40) / 500, small ? W / 470 : 1.1); G = H - 34 * k; cx = W / 2 + (small ? 20 * k : 0); [faces, maya] = await Promise.all([logos(46 * dpr), figure('maya', 86 * k * dpr)]); paint(dpr); if (STILL) clock = scene.still; },
    frame(c, t, dt) {
      if (!STILL) clock += dt * 1.25; if (clock > END) { clock = 0.5; yours = []; } yours.forEach((y) => { y.age += dt; });
      const u = clock, far = small ? 130 : 220, shake = (u > 1.45 && u < 2.2 ? Math.sin(u * 36) * 3.4 : u > 4 && u < 4.7 ? Math.sin(u * 34) * 3 : u > 14.1 && u < 15.1 ? Math.sin(u * 40) * 6 : 0) * k, gone = clamp((u - 14.5) / 0.75) ** 2;
      const step = AT.findLastIndex((q) => u >= q); tell(step); mind(goals[0], u >= 11.6 && 'ok'); mind(goals[1], u >= 15.2 ? 'ok' : u >= 12.9 && 'no');
      c.drawImage(back, 0, 0, W, H);
      // You, on a bench, with one shoe.
      if (!small) bench(c, Math.max(90 * k, cx - 520 * k), G + 4 * k, k, maya, ['#d8433b', '#f3efe4']);
      // What is stuck, and what has landed.
      const fall = (spot, n) => { const [x, y] = at(spot); return [x + Math.sin(n * 2.4) * 40 * k * gone, lerp(y, G - 2 * k, gone)]; };
      const flight = (from, to, high, a, b) => thrown(at(from), at(to), high * k, clamp((u - a) / (b - a)));
      c.save(); c.translate(shake, 0);
      if (u >= 0.6) { const p = clamp((u - 0.6) / 0.9), [x, y] = p < 1 ? flight([-262, -84], SHOE, 60, 0.6, 1.5) : fall(SHOE, 1); thing(c, 'shoe', x, y, k * 1.05, p < 1 ? u * 13 : -0.5 + gone * 6); }
      yours.forEach((it, i) => { const p = clamp(it.age / 0.8), [x, y] = p < 1 ? thrown([W * 0.5, H + 20], at(it.spot), 120 * k, p) : fall(it.spot, i + 2); thing(c, it.kind, x, y, k, p < 1 ? it.age * 9 : 0.3 - (i % 3) * 0.4 + gone * 5); });
      // The ball: up, wobbling, down, and rolling away from the tree.
      const f = clamp((u - 11.2) / 0.6), hop = clamp((u - 11.8) / 1.1), [ox, oy] = at(BALL), bally = f < 1 ? lerp(oy, G - 23 * k, f * f) : G - 23 * k - Math.abs(Math.sin(hop * Math.PI * 2)) * 60 * k * (1 - hop), ballx = ox - ease(hop) * 86 * k + (u > 4 && u < 11.2 ? Math.sin(u * 5) * 2.5 * k * Math.exp(-(u - 4)) * 3 : 0), spin = (f + hop) * -5;
      const drawBall = () => { c.save(); c.translate(ballx, bally); c.rotate(spin); disc(c, 0, 0, 27 * k, '#fff'); for (let i = 0; i < 3; i++) { c.fillStyle = ['#e4503c', '#2f6bd8', '#f4b942'][i]; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, 27 * k, i * 2.094, i * 2.094 + 1.05); c.fill(); } disc(c, 0, 0, 5 * k, '#fff'); c.restore(); };
      if (f < 1) drawBall(); c.restore(); if (gone < 0.2) c.drawImage(front, shake, 0, W, H);
      if (u > 3.4 && u < 6.2) { const p = clamp((u - 3.4) / 0.7), q = clamp((u - 4.1) / 0.6), [x, y] = p < 1 ? flight([far + 16, -90], [-96, -322], 40, 3.4, 4.1) : at([lerp(-96, -150, q), lerp(-322, -4, q * q)]); c.globalAlpha = 1 - clamp((u - 5.7) / 0.5); thing(c, 'stick', x, y, k, p < 1 ? u * 15 : 2 + q * 3); c.globalAlpha = 1; }
      if (u > 6.5 && u < 8.2) { const a = ((u - 6.5) / 1.4) * TAU, q = clamp((u - 6.5) / 1.4); if (q < 1) thing(c, 'boomerang', cx + ((small ? 190 : 330) - (1 - Math.cos(a)) * (small ? 170 : 245)) * k, G - (92 + Math.sin(a / 2) * 210 + Math.sin(a) * (small ? 20 : 60)) * k, k, u * 19); }
      if (f >= 1) drawBall();
      // The crew: three who throw, and then stand on each other's shoulders.
      const up = clamp((u - 9.2) / 0.5), tall = [clamp((u - 9.5) / 0.55), clamp((u - 10) / 0.55)], down = clamp((u - 12.3) / 0.5), s = 92 * k, floor = -78, hopTo = (from, x, lift, q) => [lerp(from, x, ease(q)), -lift * ease(q) - Math.sin(clamp(q) * Math.PI) * 60];
      const TX = -146, [ax, ay] = hopTo(-250, TX, -floor, tall[0] * (1 - down)), [dx, dy] = hopTo(far, TX, -floor * 2, tall[1] * (1 - down)), base = lerp(-330, TX, ease(up)), push = u > 13.8 && u < 15.2, lean = push ? Math.sin(u * 20) * 0.05 : 0;
      const arm = (when, len = 0.35) => (u > when - 0.35 && u < when + len ? 1 : 0), hands = (x, y, d, lift) => [[x - 30 * k, y - (lift ? 88 : 26) * k], [x + 30 * k * d, y - (lift ? 92 : 26) * k]];
      const queue = small ? [] : ['cursor', 'grok', 'claude', 'antigravity', 'opencode', 'codex', 'cursor', 'claude'], carry = ['umbrella', 'teddy', 'cushion', 'banana', 'stick', 'umbrella', 'teddy', 'cushion'];
      queue.forEach((id, i) => { const x = cx + (500 + i * 104) * k, hop2 = u > 15.2 ? Math.abs(Math.sin(u * 7 + i)) * 12 * k : 0; if (x > W + 50) return; const y = G + 4 * k - hop2; robot(c, id, x, y, s * 0.9, faces, { legs: true, arms: [[x - 30 * k, y - 60 * k], [x + 26 * k, y - 30 * k]] }); thing(c, carry[i], x - 32 * k, y - 74 * k, k * 0.86, -0.2); });
      const one = (id, x, y, when) => { const [px, py] = at([x, y]), lift = arm(when) || u > 15.2; robot(c, id, px, py - (u > 15.2 ? Math.abs(Math.sin(u * 8 + x)) * 14 * k : 0), s, faces, { legs: true, lean, arms: hands(px, py, 1, lift) }); };
      if (!(small && u < 9)) one('opencode', base, 0, 99); one('claude', ax, ay, 0.6); one('codex', dx, dy, 3.4); one('antigravity', small ? 190 : 330, 0, u > 7 ? 7.9 : 6.5);
      if (tall[1] > 0.9 && down < 0.2) { const poke = Math.sin(clamp((u - 10.7) / 0.5) * Math.PI) * 16, [px, py] = at([TX + 30, -262 - poke]); line(c, [[px, py + 60 * k], [px + 5 * k, py - 28 * k]], '#c58a4a', 5 * k); c.fillStyle = '#e8c25a'; c.beginPath(); c.moveTo(px - 4 * k, py - 26 * k); c.lineTo(px + 13 * k, py - 27 * k); c.lineTo(px + 22 * k, py - 58 * k); c.lineTo(px - 14 * k, py - 56 * k); c.fill(); }
      // Leaves come loose, and somebody is too early.
      for (let i = 0; i < 26; i++) { const from = i < 9 ? (u < 4 ? 1.45 : 4.1) : 14.2, q = (u - from - hash(i) * 0.4) / (1.3 + hash(i, 1)); if (q > 0 && q < 1) { const [x, y] = at([lerp(-190, 190, hash(i, 6)), lerp(-300, -4, q)]); c.save(); c.translate(x + Math.sin(q * 9 + i) * 14 * k, y); c.rotate(q * 6 + i); oval(c, 0, 0, 8 * k, 4 * k, isDark() ? '#3b7a58' : '#59a96b'); c.restore(); } }
      const [qx, qy] = at([lerp(-146, -250, ease(down)), -108]); bubble(c, 'Done!', qx, qy, (small ? 17 : 19) * k, ease((u - 12.2) / 0.3) * (1 - ease((u - 14) / 0.3)), { side: small ? 1 : -1 });
    },
  };
  return run(scene);
}
