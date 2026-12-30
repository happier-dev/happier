// The hill climb. It is foggy, and nobody can see where the top is: only whether the last step went up. Up stays, and the flag moves there. Down goes
// back, and a note stays so that nobody tries it twice. Then it stands on a top, the fog lifts, and it was a molehill. It leaves the flag there,
// begins somewhere else, and gets past it. You can let it go by itself, or take every step yourself.
import { STILL, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { bench, box, cross, disc, figure, line, logos, oval, poly, robot, says, sheet, spoken, words } from './parts.js';

/** Every try: where it stands on the hill, and how long the app takes to start. Up is faster. */
const TRIES = [
  { x: 0.08, v: 4.8, say: '<b>The app takes 4.8 seconds to start.</b> Fog everywhere. It can only feel one step.' },
  { x: 0.145, v: 4.1, up: 1, say: '<b>Load the photos later: 4.1 seconds.</b> Up. It stays here.' }, { x: 0.205, v: 3.6, up: 1, say: '<b>Two fonts instead of six: 3.6 seconds.</b> Up again.' }, { x: 0.265, v: 3.4, up: 1, say: '<b>A smaller logo: 3.4 seconds.</b> Higher than ever. Is this the top?' },
  { x: 0.325, v: 3.8, no: 'One big file', say: '<b>One big file: 3.8 seconds.</b> Down. Back to the flag, and a note stays.' }, { x: 0.235, v: 3.5, no: 'Everything at once', say: '<b>Load everything at once: 3.5 seconds.</b> Down. Back again.' }, { x: 0.305, v: 3.6, no: 'No animation', say: '<b>No animation: 3.6 seconds.</b> Down. Three in a row, and it’s stuck.' },
  { x: 0.5, v: 4, lift: 1, say: '<b>A small top.</b> The flag stays on it, and it begins somewhere else: draw the first screen in advance.' },
  { x: 0.565, v: 3, up: 1, say: '<b>Only the first screen: 3.0 seconds.</b> Higher than the old flag. The flag comes along.' }, { x: 0.625, v: 2.3, up: 1, say: '<b>Fetch the rest behind it: 2.3 seconds.</b> Up.' }, { x: 0.685, v: 1.7, up: 1, say: '<b>Keep yesterday’s list: 1.7 seconds.</b> Good enough, so it stops and asks. You say: go on.' },
  { x: 0.735, v: 1.1, up: 1, end: 1, say: '<b>1.1 instead of 4.8 seconds.</b> Eleven tries, seven of them helped. Somebody was here before.' },
];
const ENOUGH = 2, LAST = TRIES.length - 1, STUCK = 7, high = (v) => (5.15 - v) / 4.05, PAUSE = [0.75, 0.75, 0.75, 1.15, 0.8, 0.7, 1.1, 2.7, 1.2, 1, 1.2, 5.5], WALK = 0.5;
export const html = `<div class="gx gx-climb"><canvas aria-hidden="true"></canvas><div class="gx-f"><button type="button" class="gx-go">Next step</button>${says(TRIES[LAST].say, TRIES.map((x) => x.say))}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-climb'), canvas = el.querySelector('canvas'), button = el.querySelector('button'), text = el.querySelector('.gx-say span');
  let W, H, k, G, top, small, faces, old, back, fog, fc, n = STILL ? LAST : 0, u = STILL ? 9 : 0.5, held = false, clear = STILL ? 1 : 0, zoom = 1;
  const tell = () => { text.innerHTML = TRIES[n].say; };
  const next = () => { n = n >= LAST ? 0 : n + 1; u = STILL ? 9 : 0; if (!n) clear = STILL ? 1 : 0; tell(); };
  button.onclick = () => { held = true; if (STILL || u > 0.12) next(); scene.redraw(); };
  /** The ground at x (0 to 1): through every try, a valley between the two hills, and down again on the far side. */
  const KNOTS = [[-0.06, 0.02], [0.02, 0.05], ...TRIES.slice(0, 4).map((q) => [q.x, high(q.v)]), [0.305, high(3.6)], [0.325, high(3.8)], [0.41, 0.09], [0.45, 0.13], ...TRIES.slice(7).map((q) => [q.x, high(q.v)]), [0.81, 0.99], [0.905, 0.975], [0.95, 0.74], [1.06, 0.5]];
  const land = (x) => { const i = Math.max(1, KNOTS.findIndex((q) => q[0] >= x)), [a, ha] = KNOTS[i - 1], [b, hb] = KNOTS[i], q = clamp((x - a) / (b - a)); return lerp(ha, hb, q * 0.55 + ease(q) * 0.45); };
  const X = (x) => (small ? (x - 0.5) * W * 1.24 + W * 0.49 : x * W), Y = (h) => lerp(G, top, h), foot = (x) => [X(x), Y(land(x))];

  function paint(dpr) {
    const night = isDark(); let c; [back, c] = sheet(W, H, dpr); const rock = night ? '#4b4a6e' : '#8d8bb0', rock2 = night ? '#5b5a80' : '#a3a1c2', grass = night ? '#2f5d52' : '#6aa98c', far = night ? '#35335a' : '#c6c1dc';
    c.fillStyle = far; c.beginPath(); c.moveTo(0, H); for (let i = 0; i <= 14; i++) c.lineTo((i / 14) * W, Y(i % 2 ? 0.42 + hash(i, 4) * 0.34 : 0.14 + hash(i, 5) * 0.14)); c.lineTo(W, H); c.fill();
    const shape = () => { c.beginPath(); c.moveTo(-10, H); for (let i = 0; i <= 160; i++) { const x = lerp(-0.14, 1.14, i / 160); c.lineTo(X(x), Y(land(clamp(x, -0.05, 1.05)))); } c.lineTo(W + 10, H); c.closePath(); };
    shape(); c.fillStyle = rock; c.fill(); c.save(); shape(); c.clip(); for (let i = 0; i < 60; i++) { const x = hash(i) * 1.1, h = land(clamp(x)) * hash(i, 2); poly(c, [[X(x), Y(h)], [X(x + 0.02), Y(h - 0.05)], [X(x - 0.014), Y(h - 0.075)]], rock2); } const g = c.createLinearGradient(0, Y(0.62), 0, Y(0.3)); g.addColorStop(0, night ? 'rgba(47,93,82,0)' : 'rgba(106,169,140,0)'); g.addColorStop(1, grass); c.fillStyle = g; c.fillRect(0, Y(0.62), W, H);
    // Snow where it is highest.
    c.fillStyle = '#fff'; c.beginPath(); c.moveTo(X(0.655), Y(1.1)); for (let i = 0; i <= 12; i++) { const x = lerp(0.655, 0.96, i / 12); c.lineTo(X(x), Y(0.8 - (i % 2) * 0.075)); } c.lineTo(X(0.96), Y(1.1)); c.fill(); c.restore();
    for (let i = 0; i < 26; i++) { const x = hash(i, 11), h = land(x); if (h > 0.4) continue; const [px, py] = foot(x), s = (17 + hash(i, 12) * 15) * k; line(c, [[px, py], [px, py - s * 0.6]], '#6b4a36', 4 * k); for (const d of [0, 1]) poly(c, [[px - s * (0.5 - d * 0.12), py - s * (0.35 + d * 0.5)], [px, py - s * (1.2 + d * 0.45)], [px + s * (0.5 - d * 0.12), py - s * (0.35 + d * 0.5)]], night ? '#24493f' : '#4a8a6d'); }
    [fog, fc] = sheet(W, H, 0.5);
  }
  const dachshund = (c, x, y) => { c.save(); c.translate(x, y); c.scale(k * 0.8, k * 0.8); for (const d of [-44, -34, 34, 44]) line(c, [[d, -10], [d, 0]], '#7a4526', 6); box(c, -56, -26, 112, 19, '#9a5a33', 10); disc(c, 60, -30, 12, '#9a5a33'); box(c, 60, -31, 24, 10, '#9a5a33', 5); disc(c, 84, -28, 3, '#231714'); oval(c, 54, -26, 6, 12, '#6e3c20'); line(c, [[-56, -20], [-70, -30]], '#9a5a33', 5); c.restore(); };
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? 0.72 : clamp(W / 1450, 0.8, 1.1); G = H - 26 * k; top = 158 * k; zoom = small ? 1.24 : 1; [faces, ...old] = await Promise.all([logos(44 * dpr), figure('jules', 70 * k * dpr), figure('jonas', 70 * k * dpr)]); paint(dpr); tell(); },
    frame(c, t, dt) {
      if (!STILL) { u += dt; if (!held && u > WALK + PAUSE[n]) next(); } const q = TRIES[n], night = isDark(), before = TRIES.slice(0, n).filter((x) => !x.no).at(-1) || TRIES[0], walk = STILL ? 1 : ease(u / (q.lift ? 1.7 : WALK)), wait = q.lift ? 0.9 : 0;
      // A step down is only a step: it goes there, and comes back to the flag.
      const back2 = q.no && !STILL ? ease((u - WALK - 0.28) / 0.3) : 0, go = q.lift && !STILL ? ease((u - wait) / 1.7) : walk, x = lerp(lerp(before.x, q.x, go), before.x, back2), [px, py] = foot(x), moving = (go > 0 && go < 1) || (back2 > 0 && back2 < 1), done = walk >= 1;
      const flagTry = [...TRIES.slice(0, n), ...(q.up && u > WALK ? [q] : [])].filter((x2) => !x2.no && !x2.lift).reduce((a, b) => (b.v <= a.v ? b : a), TRIES[0]);
      const want = n === LAST && done ? 1 : n >= STUCK ? 0.62 : 0; if (!STILL) clear += (want - clear) * Math.min(1, dt * 1.7);
      c.drawImage(back, 0, 0, W, H);
      // On the real top: a bench, a thermos and a long dog.
      const at = small ? 0.832 : 0.805, [tx, ty] = foot(at); c.save(); c.translate(tx, ty + 3 * k); bench(c, 0, 0, k * 0.78, old[1], ['#3a4a5e', '#3a4a5e']); c.drawImage(old[0], -58 * k, -90 * k, 62 * k, 68 * k); box(c, 45 * k, -54 * k, 11 * k, 26 * k, '#2fa394', 3 * k); box(c, 46 * k, -60 * k, 9 * k, 7 * k, '#fff', 2 * k); c.restore(); dachshund(c, tx + 104 * k, Y(land(at + (104 * k) / W / zoom)) + 2 * k);
      // Notes for what went down, and the flag at the best one so far.
      TRIES.forEach((p, i) => { if (!p.no || i > n || (i === n && u < WALK + 0.2)) return; const [ax, ay] = foot(p.x); cross(c, ax, ay - 9 * k, 9 * k); });
      { const [fx, fy] = foot(flagTry.x + (flagTry === TRIES[LAST] ? -0.036 : 0.018)), b = Math.sin(t * 2.6) * 3 * k, up = q.up && !STILL ? ease((u - WALK) / 0.3) : 1, h = 92 * k * up; line(c, [[fx, fy], [fx, fy - h]], '#fff8ea', 4 * k); poly(c, [[fx, fy - h], [fx + 46 * k, fy - h + (13 + b * 0.4) * k], [fx, fy - h + 27 * k]], '#f4b942'); }
      const lift = moving ? Math.abs(Math.sin(t * 15)) * 6 * k : 0, cheer = q.up && u > WALK && u < WALK + 0.55 ? Math.sin(((u - WALK) / 0.55) * Math.PI) * 15 * k : 0, y = py - lift - cheer; robot(c, 'claude', px, y + 3 * k, 88 * k, faces, { legs: true, lean: moving ? (q.x > before.x === !back2 ? 0.1 : -0.1) : 0, arms: [[px - 29 * k, y - 40 * k], [px + (cheer ? 26 : 34) * k, y - (cheer ? 92 : 54) * k]] }); { box(c, px - 38 * k, y - 48 * k, 17 * k, 30 * k, '#7d4a2c', 5 * k); disc(c, px + 36 * k, y - 52 * k, 6 * k, '#ffd98a'); }
      // The fog. Around its lamp it is thin, elsewhere there is nothing to be seen until it lifts.
      const mist = night ? [34, 32, 58] : [222, 217, 234], r = (small ? 96 : 124) * k; fc.setTransform(0.5, 0, 0, 0.5, 0, 0); fc.globalCompositeOperation = 'source-over'; fc.clearRect(0, 0, W, H); fc.fillStyle = `rgb(${mist})`; fc.globalAlpha = 1; fc.fillRect(0, 0, W, H); fc.globalAlpha = 0.5; for (let i = 0; i < 15; i++) { const fx = ((hash(i) * W * 1.4 + t * (9 + hash(i, 1) * 16)) % (W * 1.4)) - W * 0.2, fy = Y(hash(i, 2) * 1.05); fc.fillStyle = night ? 'rgb(58,55,90)' : 'rgb(240,237,247)'; fc.beginPath(); fc.ellipse(fx, fy, (120 + hash(i, 3) * 150) * k, (22 + hash(i, 4) * 26) * k, 0, 0, 7); fc.fill(); } fc.globalAlpha = 1; fc.globalCompositeOperation = 'destination-out'; const hole = fc.createRadialGradient(px, py - 42 * k, r * 0.35, px, py - 42 * k, r * 1.5); hole.addColorStop(0, 'rgba(0,0,0,1)'); hole.addColorStop(0.45, 'rgba(0,0,0,.86)'); hole.addColorStop(1, 'rgba(0,0,0,0)'); fc.fillStyle = hole; fc.fillRect(0, 0, W, H); if (flagTry !== q) { const [fx, fy] = foot(flagTry.x), g2 = fc.createRadialGradient(fx + 16 * k, fy - 70 * k, 8 * k, fx + 16 * k, fy - 70 * k, 74 * k); g2.addColorStop(0, 'rgba(0,0,0,.85)'); g2.addColorStop(1, 'rgba(0,0,0,0)'); fc.fillStyle = g2; fc.fillRect(0, 0, W, H); }
      c.globalAlpha = 1 - clear; c.drawImage(fog, 0, 0, W, H); c.globalAlpha = 1;
      // Good enough is a height, and it is known from the start.
      const ey = Y(high(ENOUGH)), inkOn = night ? '#fff' : '#2a2547'; c.setLineDash([7 * k, 7 * k]); line(c, [[0, ey], [W, ey]], night ? 'rgba(255,255,255,.5)' : 'rgba(42,37,71,.5)', 2 * k); c.setLineDash([]); words(c, 'Good enough: under 2 seconds', 18 * k + (small ? 0 : W * 0.02), ey - 16 * k, (small ? 17 : 17) * k, inkOn, { align: 'left', weight: 500 });
      if (!moving && !q.end) { words(c, `${q.no && back2 >= 1 ? before.v.toFixed(1) : q.v.toFixed(1)} s`, px, y - 126 * k, 23 * k, inkOn); }
      const say = (small ? 21 : 19) * k, edge = px > W * 0.6 ? -1 : 1; if (n === 3) spoken(c, 'The top!', px + 8 * k, y - 146 * k, say, u, WALK + 0.1, 9, { side: edge }); if (q.lift && u < wait + 0.6) spoken(c, 'Oh.', px + 8 * k, y - 146 * k, say, u, 0.35, wait + 0.25, { side: edge }); if (q.end) spoken(c, 'Coffee?', tx - 24 * k, ty - 94 * k, say, u, 1, 99, { side: small ? -1 : -1 });
    },
  };
  return run(scene);
}
