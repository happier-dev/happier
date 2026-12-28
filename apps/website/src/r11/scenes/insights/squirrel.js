// Autumn, and a squirrel that keeps everything it finds. Acorns are what your visitors did; they go into its own tree, which is a small
// database on your machine. When there are more, there is a barn beside it that is yours too. And who likes it better sends them up to the
// cloud. Choose, and it runs there.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, hash, isDark, press, run } from '../scene.js';
import { box, dot, line, oval, shape } from './folk.js';

const PLACES = [
  ['In its own tree', '<b>SQLite, on your collector machine.</b> There from the start, with nothing to install.'],
  ['In the barn', '<b>ClickHouse, one node you run yourself.</b> For millions of events, with the same views.'],
  ['In the cloud', '<b>Happier Cloud, when you opt in.</b> For supported Environments, without a collector to run.'],
];

export const html = `<div class="sq"><canvas aria-hidden="true"></canvas><div class="sq__k" role="group" aria-label="Where the events are kept">${PLACES.map(([name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div><p class="sq__s ed-reserve"><span aria-live="polite">${PLACES[0][1]}</span>${reserveHTML(PLACES.map((p) => p[1]))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sq'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.sq__s span');
  let W, H, P, k, base, spots, back, small, kind = 0, nuts = [], falling = [], due = 0, born = 0, fly = [], full = [0.45, 0, 0], team = [], leaves = [], basket = 0;
  const acorn = (c, x, y, s, turn = 0) => { c.save(); c.translate(x, y); c.rotate(turn); oval(c, 0, 1.5 * s, 4.6 * s, 6 * s, '#c98a3c'); oval(c, -1.4 * s, 1 * s, 1.1 * s, 3 * s, 'rgba(255,255,255,.35)'); c.fillStyle = '#6d4524'; c.beginPath(); c.ellipse(0, -2.4 * s, 5.4 * s, 3.8 * s, 0, Math.PI, 0); c.fill(); line(c, [[0, -6 * s], [0.6 * s, -8.4 * s]], '#6d4524', 1.6 * s); c.restore(); };
  function squirrel(c, q, t) {
    const s = 1.25 * k * q.size, run2 = q.moves ? Math.sin(t * 15 + q.n) : 0, lift = q.moves ? Math.abs(Math.sin(t * 7.5 + q.n)) * 9 * s : 0; c.save(); c.translate(q.x, q.y - lift); c.scale(q.dir, 1); c.rotate(q.climb ? -Math.PI / 2 * q.dir * q.dir : run2 * 0.09);
    const w = run2 * 4, tail = (m, fill) => { c.fillStyle = fill; c.beginPath(); c.moveTo(-9 * s, -8 * s); c.bezierCurveTo((-34 - m) * s, (2 + m) * s, (-46 - m) * s, (-34 + w) * s, (-30 - m * 0.4) * s, (-50 - m + w) * s); c.bezierCurveTo((-22 + m) * s, (-58 - m + w) * s, (-6 + m) * s, (-52 + w) * s, (-9 + m) * s, (-42 + w) * s); c.bezierCurveTo((-16 + m) * s, (-40 + w) * s, (-20 + m) * s, (-34 + w) * s, (-16 + m) * s, -18 * s); c.closePath(); c.fill(); }; tail(3, P.fur2); tail(-3, P.fur3);
    line(c, [[-8 * s, -5 * s], [(-10 - run2 * 6) * s, 0]], P.fur, 4.6 * s); line(c, [[8 * s, -6 * s], [(10 + run2 * 6) * s, 0]], P.fur, 4 * s); oval(c, -1 * s, -11 * s, 14 * s, 8.6 * s, P.fur, -0.12); oval(c, 3 * s, -7.6 * s, 8 * s, 4 * s, P.belly); oval(c, 14 * s, -20 * s, 8 * s, 7 * s, P.fur); shape(c, [[8 * s, -25 * s], [8.6 * s, -34 * s], [13 * s, -26 * s]], P.fur); oval(c, 17.5 * s, -17 * s, (4.4 + (q.load ? 2.6 : 0)) * s, (3.6 + (q.load ? 2 : 0)) * s, P.belly); dot(c, 16 * s, -22 * s, 1.5 * s, '#1c130d'); dot(c, 22 * s, -19.4 * s, 1.5 * s, '#1c130d'); if (q.load) acorn(c, 23 * s, -14 * s, 0.9 * s, 1.2); c.restore();
  }
  function build() {
    back = document.createElement('canvas'); back.width = canvas.width; back.height = canvas.height; const c = back.getContext('2d'); c.scale(canvas.width / W, canvas.width / W);
    const hill = (y, a, f, fill) => { c.fillStyle = fill; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, y + Math.sin(x * f + a) * 16 * k); c.lineTo(W, H); c.fill(); }; hill(base - 46 * k, 1, 0.0034, P.far); for (let i = 0; i < W / 70; i++) { const x = (i + hash(i, 1)) * 70, s = (0.7 + hash(i, 2) * 0.7) * k; box(c, x - 3 * s, base - 88 * s, 6 * s, 70 * s, P.trunk2); oval(c, x, base - 104 * s, 25 * s, 34 * s, P.tops2[i % 3]); } hill(base - 6 * k, 3, 0.006, P.ground2); box(c, 0, base, W, H - base, P.ground);
    // The oak, with the hole it all goes into.
    const [ox] = spots[0]; c.fillStyle = P.trunk; c.beginPath(); c.moveTo(ox - 48 * k, base + 8); c.quadraticCurveTo(ox - 27 * k, base - 30 * k, ox - 29 * k, base - 176 * k); c.lineTo(ox + 29 * k, base - 176 * k); c.quadraticCurveTo(ox + 27 * k, base - 30 * k, ox + 50 * k, base + 8); c.fill(); line(c, [[ox + 16 * k, base - 136 * k], [ox + 86 * k, base - 182 * k]], P.trunk, 15 * k); line(c, [[ox - 16 * k, base - 146 * k], [ox - 84 * k, base - 196 * k]], P.trunk, 15 * k); for (let i = 0; i < 46; i++) { const r = Math.sqrt(hash(i, 31)), q = hash(i, 32) * TAU, up = -Math.sin(q) * r; dot(c, ox + Math.cos(q) * r * 104 * k, base + (-222 + Math.sin(q) * r * 58) * k, (20 + hash(i, 33) * 16) * k, P.tops[up > 0.25 ? 1 : up < -0.3 ? 2 : i % 3]); } for (let i = 0; i < 9; i++) acorn(c, ox + (hash(i, 41) - 0.5) * 190 * k, base + (-216 + hash(i, 42) * 46) * k, 1.05 * k, 0); oval(c, ox, base - 78 * k, 21 * k, 27 * k, P.hole);
    // The barn
    const [bx] = spots[1]; box(c, bx - 74 * k, base - 92 * k, 148 * k, 98 * k, P.barn); shape(c, [[bx - 84 * k, base - 90 * k], [bx - 52 * k, base - 136 * k], [bx, base - 158 * k], [bx + 52 * k, base - 136 * k], [bx + 84 * k, base - 90 * k]], P.roof); shape(c, [[bx - 66 * k, base - 90 * k], [bx - 42 * k, base - 126 * k], [bx, base - 144 * k], [bx + 42 * k, base - 126 * k], [bx + 66 * k, base - 90 * k]], P.barn); box(c, bx - 34 * k, base - 72 * k, 68 * k, 78 * k, P.hole, 2); line(c, [[bx - 34 * k, base - 72 * k], [bx + 34 * k, base - 72 * k]], '#fff3dc', 5 * k); line(c, [[bx - 35 * k, base - 72 * k], [bx - 35 * k, base + 4]], '#fff3dc', 5 * k); line(c, [[bx + 35 * k, base - 72 * k], [bx + 35 * k, base + 4]], '#fff3dc', 5 * k); [[-56, 0], [44, 0]].forEach(([x]) => { box(c, bx + x * k, base - 60 * k, 13 * k, 22 * k, '#fff3dc', 1); });
  }
  function heap(c, x, y, w, amount) { const n = Math.round(amount * 26); for (let i = 0; i < n; i++) { const row = i < 9 ? 0 : i < 16 ? 1 : i < 22 ? 2 : 3, at = [0, 9, 16, 22][row], many = [9, 7, 6, 4][row]; acorn(c, x + ((i - at + 0.5) / many - 0.5) * w * (1 - row * 0.16), y - row * 9 * k, 1.05 * k, (hash(i, 3) - 0.5) * 1.6); } }
  const door = () => [[spots[0][0], base - 64 * k], [spots[1][0], base - 20 * k], [spots[2][0], base - 26 * k]][kind];
  function work(q, t, dt) {
    q.moves = false; if (!q.goal) { if (q.load) q.goal = 'home'; else { const free = nuts.filter((n) => !n.taken).sort((a, b) => Math.abs(a.x - q.x) - Math.abs(b.x - q.x))[0]; if (free) { free.taken = true; q.nut = free; q.goal = 'nut'; } else return; } }
    const aim = q.goal === 'nut' ? q.nut.x : door()[0] - q.dir * (kind === 0 ? 34 : 24) * k, d = aim - q.x; if (Math.abs(d) > 5) { q.dir = Math.sign(d); q.moves = true; q.x += Math.sign(d) * Math.min(Math.abs(d), 330 * k * dt); return; }
    if (q.goal === 'nut') { nuts = nuts.filter((n) => n !== q.nut); q.load += 1; q.goal = q.load < (kind === 1 ? 2 : 3) && nuts.some((n) => !n.taken) ? null : 'home'; if (!q.goal) { const more = nuts.filter((n) => !n.taken).sort((a, b) => Math.abs(a.x - q.x) - Math.abs(b.x - q.x))[0]; more.taken = true; q.nut = more; q.goal = 'nut'; } return; }
    for (let i = 0; i < q.load; i++) fly.push({ x: q.x, y: q.y - 20 * k, k: -i * 0.18, kind, to: door() }); q.load = 0; q.goal = null; q.nut = null;
  }
  const scene = {
    el, canvas, still: 3, threshold: 0.2,
    layout(w, h, phone) {
      W = w; H = h; small = phone; k = phone ? 0.72 : clamp(W / 1450, 0.88, 1.1); base = H - 62; spots = (phone ? [0.2, 0.56, 0.87] : [0.24, 0.56, 0.82]).map((q) => [q * W, base]);
      P = isDark() ? { far: '#3f2c1a', ground: '#4c3118', ground2: '#583a1d', trunk: '#2f1f14', trunk2: '#2d1f14', tops: ['#b5501f', '#c76a22', '#a3431c'], tops2: ['#6e3b1a', '#7c4a1c', '#5e3318'], hole: '#140c07', barn: '#8e2f24', roof: '#54362a', fur: '#c4632b', fur2: '#a84f20', fur3: '#dd8448', belly: '#f5dfc0', cloud: '#cfc7ba', basket: '#a87439' } : { far: '#ecc584', ground: '#d99a4a', ground2: '#e3ab5f', trunk: '#6b4328', trunk2: '#a5713f', tops: ['#e06a28', '#ee8b2f', '#d2551f'], tops2: ['#efa94e', '#e8943c', '#f3bb63'], hole: '#2d1a10', barn: '#c2402f', roof: '#7a4a37', fur: '#b8541f', fur2: '#9c4418', fur3: '#d9793a', belly: '#fbe9cf', cloud: '#ffffff', basket: '#b97f3e' };
      build(); if (!nuts.length) for (let i = 0; i < 9; i++) nuts.push({ x: (0.05 + hash(i, 4) * 0.9) * W, r: hash(i, 5) * 3, n: born++ }); team = [0, 1, 2].map((n) => team[n] || { n: n * 2.1, x: W * (0.36 + n * 0.2), dir: 1, load: n ? 0 : 1, goal: null, size: 1 - n * 0.12 }); team.forEach((q, i) => { q.y = base + (12 + i * 9) * k; });
      if (!leaves.length) leaves = Array.from({ length: 16 }, (_, i) => ({ x: hash(i, 6), y: hash(i, 7), n: i }));
    },
    frame(c, t, dt) {
      c.drawImage(back, 0, 0, W, H); full[kind] = Math.max(full[kind], 0.2); c.save(); c.beginPath(); c.ellipse(spots[0][0], base - 78 * k, 21 * k, 27 * k, 0, 0, TAU); c.clip(); heap(c, spots[0][0], base - 57 * k, 42 * k, full[0]); c.restore(); heap(c, spots[1][0], base + 1, 60 * k, full[1]);
      // The cloud has a basket on a rope.
      const [cx] = spots[2], cy = base - 218 * k + Math.sin(t * 0.8) * 5; if (basket > 0) basket = Math.max(0, basket - dt / 2.4); const up = basket > 0 ? Math.sin(basket * Math.PI) : 0, by = base - 8 * k - up * 150 * k; line(c, [[cx, cy + 14 * k], [cx, by - 34 * k]], P.trunk, 2); [[-46, 6, 26], [-16, -10, 36], [22, -6, 32], [50, 8, 22]].forEach(([x, y, r]) => dot(c, cx + x * k, cy + y * k, r * k, P.cloud)); box(c, cx - 66 * k, cy + 4 * k, 132 * k, 27 * k, P.cloud, 14 * k); line(c, [[cx - 18 * k, by - 20 * k], [cx, by - 34 * k], [cx + 18 * k, by - 20 * k]], P.trunk, 2); heap(c, cx, by - 17 * k, 30 * k, Math.min(0.55, full[2])); shape(c, [[cx - 22 * k, by - 20 * k], [cx + 22 * k, by - 20 * k], [cx + 17 * k, by + 4 * k], [cx - 17 * k, by + 4 * k]], P.basket);
      if (!STILL) { if (t > due && nuts.length + falling.length < (small ? 8 : 15)) { due = t + (kind === 1 ? 0.24 : 0.55); falling.push({ x: (0.04 + hash(born, 4) * 0.92) * W, y: -10, v: 60, n: born++ }); } falling = falling.filter((n) => { n.v += 640 * dt; n.y += n.v * dt; if (n.y > base + 8 * k) { if (!n.up) { n.up = true; n.v = -130; n.y = base + 8 * k; return true; } nuts.push({ x: n.x, r: hash(n.n, 5) * 3, n: n.n }); return false; } return true; }); team.forEach((q, i) => { if (i && kind !== 1) { q.goal = null; if (q.nut) q.nut.taken = false; q.nut = null; const home = spots[1][0] + (i === 1 ? -110 : 116) * k; q.moves = Math.abs(home - q.x) > 6; if (q.moves) { q.dir = Math.sign(home - q.x); q.x += q.dir * 260 * k * dt; } return; } work(q, t, dt); }); }
      nuts.forEach((n) => acorn(c, n.x, base + (8 + (n.n % 3) * 9) * k, 1.15 * k, n.r)); falling.forEach((n) => acorn(c, n.x, n.y, 1.15 * k, n.y * 0.03)); team.forEach((q, i) => { if (i === 0 || kind === 1 || !small) squirrel(c, q, t); });
      fly = fly.filter((n) => { n.k += dt * 2.6; if (n.k < 0) return true; const q = clamp(n.k); acorn(c, n.x + (n.to[0] - n.x) * q, n.y + (n.to[1] - n.y) * q - Math.sin(q * Math.PI) * 34 * k, 1.15 * k, q * 7); if (n.k < 1) return true; full[n.kind] = full[n.kind] >= 1 ? (n.kind ? 0.7 : 0.8) : Math.min(1, full[n.kind] + 0.045); if (n.kind === 2) { full[2] = Math.min(0.5, full[2] + 0.04); if (!basket) basket = 1; } return false; }); if (basket > 0 && basket < 0.5) full[2] = Math.max(0, full[2] - dt * 0.5);
      leaves.forEach((l) => { const y = ((l.y + t * 0.05 * (0.7 + hash(l.n, 8))) % 1) * (base + 10), x = (l.x * W + Math.sin(t * 0.9 + l.n) * 26 + t * 7) % W; oval(c, x, y, 5.5 * k, 2.8 * k, P.tops[l.n % 3], Math.sin(t * 1.3 + l.n * 2) * 1.2); });
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { press(keys, i); kind = i; says.innerHTML = PLACES[i][1]; team.forEach((q) => { if (q.goal === 'home') q.goal = null; }); if (STILL) { full = [0, 0, 0]; full[i] = 0.7; scene.redraw(); } }; });
  return run(scene);
}
