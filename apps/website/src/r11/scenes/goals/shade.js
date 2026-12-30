// A goal, an experiment and a hill climb, as three towels on one beach. One is "all of me in the shade": yes or no. One tries three things and keeps
// the best. One moves the best a little further each time, and back when it was too far. The number is how much of you is in the shade.
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { box, cross, disc, figure, line, logos, oval, poly, robot, tick, words } from './parts.js';

const THREE = [
  { name: 'Goal', what: 'When is it finished?', how: 'Something is true or it isn’t. The agent goes on until it is.', say: 'Keep going until all of me is in the shade.' },
  { name: 'Experiment', what: 'Which way is best?', how: 'Several ways are tried. Each one is measured, and the best one stays.', say: 'Try a hat, a windbreak and a parasol. Keep what gives the most shade.' },
  { name: 'Hill climb', what: 'How good can it get?', how: 'Experiments in a row. Each begins at the best one so far, and a step down is taken back.', say: 'Take the parasol and keep improving it until I say it’s fine.' },
];
/** Where the parasol stands on each move (0 is right), and what the third one reads there. */
const GOAL = [150, -96, 74, 0], CLIMB = [{ d: 104, v: 42 }, { d: 74, v: 59 }, { d: 44, v: 76 }, { d: -88, v: 51 }, { d: 44, v: 76, back: true }, { d: 0, v: 100 }], WAYS = [{ v: 15, d: 0 }, { v: 40, d: 0 }, { v: 76, d: 44 }], MOVE = 0.95, LOOP = MOVE * 6 + 3.2;

export const html = `<div class="gx gx-shade"><canvas aria-hidden="true"></canvas><ol class="gx-three">${THREE.map((x, i) => `<li${i ? '' : ' data-on'}><h3>${x.name}</h3><p><b>${x.what}</b> ${x.how}</p><p class="gx-three__say">“${x.say}”</p></li>`).join('')}</ol>
  <div class="gx-f"><button type="button" class="gx-go">Move the sun</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-shade'), canvas = el.querySelector('canvas'), list = el.querySelector('.gx-three'), items = [...list.children], button = el.querySelector('button');
  let W, H, k, G, small, faces, people, xs = [], u = STILL ? LOOP - 1 : 0.35, sun = 0, from = 0, one = 2, seen = 0;
  button.onclick = () => { from = sun; sun = sun ? 0 : 1; seen = 0; u = STILL ? LOOP - 1 : 0; scene.redraw(); };
  /** A parasol whose foot is at (x, G). Its shade falls to the side away from the sun. */
  const parasol = (c, x, hue, lift = 0) => { const y = G - lift; line(c, [[x, y + 6 * k], [x, y - 176 * k]], '#b98a5a', 6 * k); for (let i = 0; i < 6; i++) { c.fillStyle = i % 2 ? '#fff6e6' : hue; c.beginPath(); c.moveTo(x, y - 188 * k); const a = lerp(-1, 1, i / 6), b = lerp(-1, 1, (i + 1) / 6), w = 104 * k; c.quadraticCurveTo(x + a * w * 0.72, y - 184 * k, x + a * w, y - 128 * k); c.quadraticCurveTo(x + ((a + b) / 2) * w, y - 138 * k, x + b * w, y - 128 * k); c.quadraticCurveTo(x + b * w * 0.72, y - 184 * k, x, y - 188 * k); c.fill(); } disc(c, x, y - 190 * k, 5 * k, '#b98a5a'); };
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; const r = canvas.getBoundingClientRect(); xs = small ? [W / 2, W / 2, W / 2] : items.map((li) => { const q = li.getBoundingClientRect(); return q.left - r.left + q.width / 2; });
      k = small ? Math.min(1, W / 390) : clamp((xs[1] - xs[0]) / 400, 0.72, 1.08); G = H - 74 * k; [faces, ...people] = await Promise.all([logos(46 * dpr), ...['maya', 'ben', 'ana'].map((who) => figure(who, 60 * k * dpr))]);
    },
    frame(c, t, dt) {
      if (!STILL) { u += dt; seen += dt; if (u > LOOP) { u = 0; if (small) one = (one + 1) % 3; } }
      const night = isDark(), sq = STILL ? sun : lerp(from, sun, ease(seen / 0.9)), sx = lerp(W * 0.07, W * 0.93, sq), sy = (small ? 128 : 92) * k + Math.sin(sq * Math.PI) * -30 * k, off = lerp(64, -64, sq) * k;
      // The sky belongs to the page; the sea and the sand go from edge to edge.
      const sea = night ? '#1b4a63' : '#8fd0e0', sand = night ? '#5a4a33' : '#f3dfb4', sand2 = night ? '#665339' : '#ecd4a2'; c.fillStyle = night ? 'rgba(244,185,66,.13)' : 'rgba(255,214,120,.4)'; c.beginPath(); c.arc(sx, sy, 78 * k, 0, TAU); c.fill(); disc(c, sx, sy, 38 * k, '#f7c04a');
      c.fillStyle = sea; c.fillRect(0, G - 104 * k, W, 60 * k); for (let i = 0; i < 26; i++) { const x = ((hash(i) * W + t * (8 + hash(i, 1) * 10)) % (W + 90)) - 45; c.fillStyle = 'rgba(255,255,255,.34)'; c.fillRect(x, G - (98 - hash(i, 2) * 44) * k, (24 + hash(i, 3) * 40) * k, 2.4 * k); }
      c.fillStyle = sand; c.beginPath(); c.moveTo(0, H); c.lineTo(0, G - 48 * k); for (let x = 0; x <= W + 60; x += 60) c.lineTo(x, G - (50 + Math.sin(x / 130 + t * 0.7) * 4) * k); c.lineTo(W, H); c.fill(); for (let i = 0; i < 60; i++) oval(c, hash(i, 6) * W, G - 30 * k + hash(i, 7) * (H - G + 30 * k), (3 + hash(i, 8) * 9) * k, 2 * k, sand2);
      for (let n = 0; n < 3; n++) if (!small || n === one) towel(c, n, xs[n], off, t);
      if (small) items.forEach((li, i) => li.toggleAttribute('data-on', i === one));
    },
  };
  function towel(c, n, x, off, t) {
    const i = Math.floor(u / MOVE), q = ease(((u / MOVE) % 1) / 0.42), at = (list2, j) => list2[clamp(j, 0, list2.length - 1)], hue = ['#e0523f', '#2fa394', '#e8a53a'][n], mix = isDark() ? 'rgba(12,10,40,.42)' : 'rgba(60,44,90,.3)';
    // Where the parasol is, where it goes, and how much of you is out of the sun.
    let d, value, thing = 2, done; if (n === 0) { d = lerp(at(GOAL, i - 1), at(GOAL, i), q); done = u > MOVE * 3.45; } else if (n === 1) { const step = Math.min(3, Math.floor(u / (MOVE * 1.25))); thing = Math.min(2, step); d = WAYS[thing].d; value = WAYS[thing].v; done = step === 3 || u > MOVE * 3.2; } else { d = lerp(at(CLIMB, i - 1).d, at(CLIMB, i).d, q); value = at(CLIMB, q < 0.6 ? i - 1 : i).v; done = u > MOVE * 5.5; }
    const L = 112 * k, shadeAt = x + d * k, half = [22, 48, 118][thing] * k, y = G + 6 * k;
    // The towel and you on it, first in the sun.
    poly(c, [[x - L - 22 * k, y + 22 * k], [x + L + 10 * k, y + 22 * k], [x + L + 34 * k, y - 12 * k], [x - L + 4 * k, y - 12 * k]], ['#4a7fd6', '#e07a6a', '#7a6fb5'][n]); for (let s = 0; s < 4; s++) { const a = -L + 26 * k + s * 58 * k; poly(c, [[x + a - 12 * k, y + 22 * k], [x + a, y + 22 * k], [x + a + 25 * k, y - 12 * k], [x + a + 13 * k, y - 12 * k]], 'rgba(255,255,255,.5)'); }
    const skin = ['#e0a87e', '#8a5636', '#f0c19c'][n], cloth = ['#e8a13a', '#4a7fd6', '#2f9aa8'][n]; line(c, [[x + 28 * k, y - 8 * k], [x + 74 * k, y - 26 * k], [x + 104 * k, y - 4 * k]], skin, 15 * k); line(c, [[x + 24 * k, y - 4 * k], [x + 102 * k, y - 2 * k]], skin, 15 * k); line(c, [[x - 46 * k, y - 11 * k], [x + 18 * k, y - 8 * k]], cloth, 30 * k); line(c, [[x - 42 * k, y - 4 * k], [x - 4 * k, y + 4 * k]], skin, 11 * k);
    c.save(); c.translate(x - 80 * k, y - 16 * k); c.rotate(-Math.PI / 2 + 0.24); c.beginPath(); c.rect(-32 * k, -34 * k, 64 * k, 50 * k); c.clip(); c.drawImage(people[n], -31 * k, -30 * k, 62 * k, 68 * k); c.restore(); box(c, x - 92 * k, y - 36 * k, 9 * k, 22 * k, '#20222e', 3 * k);
    // The shade over it, and what is still in the sun shines.
    c.save(); c.beginPath(); c.moveTo(shadeAt - half, y + 26 * k); c.lineTo(shadeAt + half, y + 26 * k); if (thing === 2) { c.lineTo(shadeAt + half - off, G - 128 * k); c.lineTo(shadeAt - half - off, G - 128 * k); } else { c.lineTo(shadeAt + half, y - 46 * k); c.lineTo(shadeAt - half, y - 46 * k); } c.closePath(); if (thing === 2) { const g = c.createLinearGradient(0, y + 26 * k, 0, G - 140 * k); g.addColorStop(0, mix); g.addColorStop(0.2, mix); g.addColorStop(0.24, isDark() ? 'rgba(12,10,40,.2)' : 'rgba(60,44,90,.1)'); g.addColorStop(0.9, 'rgba(60,44,90,0)'); c.fillStyle = g; } else c.fillStyle = mix; c.fill(); c.restore();
    const px = shadeAt - off, pusher = ['claude', 'codex', 'opencode'][n], walking = q > 0 && q < 1 && !done && n !== 1;
    if (thing === 2) parasol(c, px, hue, walking ? 9 * k : 0);
    if (thing === 0) { oval(c, x - 80 * k, y - 44 * k, 42 * k, 9 * k, '#e2c27c'); oval(c, x - 80 * k, y - 51 * k, 20 * k, 14 * k, '#eccf8d'); box(c, x - 100 * k, y - 50 * k, 40 * k, 5 * k, hue, 2); }
    if (thing === 1) { for (let s = 0; s < 4; s++) { box(c, x + (-60 + s * 30) * k, y - 82 * k, 30 * k, 62 * k, s % 2 ? '#fff6e6' : hue); line(c, [[x + (-60 + s * 30) * k, y - 90 * k], [x + (-60 + s * 30) * k, y - 8 * k]], '#b98a5a', 4 * k); } line(c, [[x + 60 * k, y - 90 * k], [x + 60 * k, y - 8 * k]], '#b98a5a', 4 * k); }
    // An agent holds it, or waits with the other two.
    const side = off > 0 ? -1 : 1, rx = n === 1 ? x + 172 * k * -side * (thing === 2 ? -1 : 1) : px + side * 44 * k, ry = G - 4 * k; robot(c, pusher, rx, ry - (walking ? Math.abs(Math.sin(t * 16)) * 5 * k : 0), 88 * k, faces, { legs: true, lean: walking ? 0.06 : 0, arms: n === 1 ? [[rx - 28 * k, ry - (done ? 92 : 44) * k], [rx + 28 * k, ry - (done ? 92 : 44) * k]] : [[rx - (side > 0 ? 40 : 26) * k, ry - 58 * k], [rx + (side > 0 ? 26 : 40) * k, ry - 58 * k]] });
    // What it reads: yes or no for the goal, a number for the other two.
    if (small) words(c, THREE[n].name, x, 18 * k, 24 * k, isDark() ? '#fff' : '#26221c', { weight: 500 }); const by = (small ? 62 : 30) * k, inkOn = isDark() ? '#fff' : '#26221c', dim = isDark() ? 'rgba(255,255,255,.62)' : 'rgba(38,34,28,.6)';
    if (n === 0) { const yes = done; (yes ? tick : cross)(c, x - 58 * k, by, 13 * k); words(c, yes ? 'In the shade' : i % 2 ? 'My feet!' : 'My nose!', x - 36 * k, by + 1, 21 * k, inkOn, { align: 'left' }); }
    else if (n === 1) WAYS.forEach((w, j) => { const show = done || j <= thing, best = done && j === 2, bx = x + (j - 1) * 96 * k; words(c, show ? `${w.v}%` : '·', bx, by, (best ? 25 : 20) * k, best || (!done && j === thing) ? inkOn : dim); words(c, ['Hat', 'Windbreak', 'Parasol'][j], bx, by + 24 * k, 13.5 * k, dim, { weight: 500 }); if (best) flag(c, bx + 34 * k, by + 8 * k, hue); });
    else { const now = Math.min(CLIMB.length - 1, q < 0.6 ? i - 1 : i); CLIMB.forEach((s, j) => { if (s.back || (j > now && !done)) return; const col = j > 3 ? j - 1 : j, bx = x + (-128 + col * 64) * k, ty = by + 34 * k - s.v * 0.42 * k, bad = j === 3; words(c, `${s.v}%`, bx, ty - 2 * k, (j === now || (done && j === 5) ? 22 : 17) * k, bad ? (isDark() ? '#f0a29b' : '#b3261e') : j === now || (done && j === 5) ? inkOn : dim); if (bad) line(c, [[bx - 20 * k, ty + 1 * k], [bx + 20 * k, ty - 5 * k]], isDark() ? '#f0a29b' : '#b3261e', 2.4 * k); else box(c, bx - 26 * k, ty + 13 * k, 52 * k, 3 * k, done && j === 5 ? '#2f9e64' : dim, 1.5); }); words(c, 'of me in the shade', x, by + 40 * k, 13.5 * k, dim, { weight: 500 }); if (done) flag(c, x + 166 * k, by, hue); }
  }
  const flag = (c, x, y, hue) => { line(c, [[x, y + 14 * k], [x, y - 16 * k]], '#b98a5a', 3 * k); poly(c, [[x, y - 17 * k], [x + 19 * k, y - 10 * k], [x, y - 3 * k]], hue); };

  return run(scene);
}
