// Two in the morning in a furniture shop, seen from the ceiling. Fourteen robot vacuum cleaners go their rounds, the same rounds as every night, and nobody
// is there: no agent, no person. One has found a sock and stands in front of it with its red light on. The cat has a ride. Fourteen is the size of the
// suite Nightly on this page. A visitor drops a sock where they like, and whoever finds it stops there and says so.
import { STILL, clamp, hash, isDark, lerp, run } from '../scene.js';
import { box, disc, keysHTML, line, oval, patience, plate, sayHTML, speak, tick, words } from '../providers/parts.js';

const N = 14, ROUND = 5.2, SOCK = 8, PR = [1, 2, 5, 9, 12];
const SAY = ['<b>Nightly, at two.</b> 14 tests go the same rounds, and nobody is up.', '<b>A pull request came in.</b> Only the 5 tests that cover what changed go their rounds.', '<b>Your CI asks for it.</b> All 14 run before the release goes out.'];
const END = (bad, all) => (bad ? `<b>${all - bad} passed, ${bad === 1 ? 'one' : bad} stopped.</b> ${bad === 1 ? 'It' : 'Each'} stands exactly where something was in the way.` : `<b>All ${all} passed.</b> Nobody had to watch.`);
export const html = `<div class="at-v"><canvas></canvas><p class="at-v__n" aria-hidden="true"><b>02:00</b><span>Nobody there</span></p>${keysHTML('What starts the tests', ['Every night', 'On a pull request', 'From your CI'], 0, 'at-keys')}${sayHTML([...SAY, END(1, 14), END(0, 14)], 0, 'at-say')}<button type="button" class="at-no at-v__drop">Drop a sock</button></div>`;

export function mount(host) {
  const el = host.querySelector('.at-v'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.at-keys button')], drop = el.querySelector('.at-v__drop'), text = el.querySelector('.at-say span'), [clockText, note] = [...el.querySelector('.at-v__n').children], quiet = patience(14);
  let W, H, k, small, back, dust, D, dpr = 1, cells = [], mode = 0, clock = 0, socks = [], spoken = false, scene;
  /** The round of one cleaner: up and down its own piece of floor, and back to its dock. */
  function plan() {
    const row = small ? [3, 3, 3, 3, 2] : [7, 7], h = H / row.length; cells = [];
    row.forEach((m, r) => { for (let i = 0; i < m; i++) { const w = W / m, x = i * w, y = r * h, id = cells.length, a = 24 * k, lanes = small ? 4 : 5, pts = [[x + a, y + h - a]]; for (let l = 0; l <= lanes; l++) { const px = lerp(x + a, x + w - a, l / lanes), up = l % 2 === 0; pts.push([px, up ? y + a : y + h - a]); if (l < lanes) pts.push([lerp(x + a, x + w - a, (l + 1) / lanes), up ? y + a : y + h - a]); } pts.push([x + a, y + h - a]); const len = pts.slice(1).map((p, j) => Math.hypot(p[0] - pts[j][0], p[1] - pts[j][1])); cells.push({ id, x, y, w, h, pts, len, wide: ((w - 2 * a) / lanes) * 1.12, sum: len.reduce((s, v) => s + v, 0), pace: 0.86 + hash(id, 3) * 0.28, late: hash(id, 7) * 0.45, at: 0 }); } });
  }
  const where = (c, u) => { let d = clamp(u) * c.sum; for (let i = 0; i < c.len.length; i++) { if (d <= c.len[i] || i === c.len.length - 1) { const [a, b] = [c.pts[i], c.pts[i + 1]], v = c.len[i] ? clamp(d / c.len[i]) : 1; return [lerp(a[0], b[0], v), lerp(a[1], b[1], v), Math.atan2(b[1] - a[1], b[0] - a[0])]; } d -= c.len[i]; } return [...c.pts[0], 0]; };
  /** The first place on its round where a sock lies in the way. */
  const block = (c) => { let u = 2; for (const s of socks) if (s.x >= c.x && s.x < c.x + c.w && s.y >= c.y && s.y < c.y + c.h) { let best = 1, far = 1e9; for (let i = 0; i <= 160; i++) { const [x, y] = where(c, i / 160), d = Math.hypot(x - s.x, y - s.y); if (d < far - 1) { far = d; best = i / 160; } } if (far < 40 * k) { const p = where(c, best); s.x = p[0]; s.y = p[1]; u = Math.min(u, Math.max(0, best - (44 * k) / c.sum)); } } return u; };
  const goes = (c) => mode !== 1 || PR.includes(c.id);
  const settle = () => cells.forEach((c) => { c.stop = goes(c) ? block(c) : 2; });
  const lay = (id, u) => { const c = cells[id], [x, y] = where(c, u); socks.push({ x, y, hue: ['#e0523f', '#f4b942', '#5fc0b0', '#e98fb0'][socks.length % 4], turn: hash(socks.length, 5) * 6 }); };
  function sweep() { const c = dust.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.globalCompositeOperation = 'source-over'; c.clearRect(0, 0, W, H); c.fillStyle = isDark() ? 'rgba(8,10,30,.56)' : 'rgba(14,18,48,.52)'; c.fillRect(0, 0, W, H); for (let i = 0; i < (W * H) / 900; i++) { c.fillStyle = `rgba(255,255,255,${(0.05 + hash(i, 4) * 0.1).toFixed(2)})`; c.fillRect(hash(i, 1) * W, hash(i, 2) * H, 2, 2); } c.globalCompositeOperation = 'destination-out'; cells.forEach((q) => { q.at = 0; q.last = where(q, 0); }); }
  function start(m, keep = false) { mode = m; clock = 0; spoken = false; if (!keep) { socks = []; if (cells.length) lay(m === 1 ? 5 : SOCK, m === 2 ? 0.31 : 0.52); if (m === 2) socks = []; } keys.forEach((b, i) => b.setAttribute('aria-pressed', String(i === m))); clockText.textContent = ['02:00', '14:20', '17:05'][m]; note.textContent = ['Nobody there', 'Everybody is busy', 'Release day'][m]; speak(text, SAY[m]); if (cells.length) { sweep(); settle(); } }
  keys.forEach((b, i) => { b.onclick = () => { start(i); quiet.wait(text); if (STILL) finish(); scene.redraw(); }; });
  /** A sock on the floor. A cleaner that has been there already finds it on the next round. */
  function sock(x, y) { socks.push({ x, y, hue: ['#e0523f', '#f4b942', '#5fc0b0', '#e98fb0'][socks.length % 4], turn: hash(socks.length, 5) * 6 }); if (socks.length > 6) socks.shift(); const was = cells.map((c) => c.at), over = clock > ROUND * 1.3; settle(); if (over || STILL) { start(mode, true); if (STILL) finish(); } else cells.forEach((c, i) => { if (c.stop < was[i] - 0.02) c.stop = 2; }); quiet.wait(text); scene.redraw(); }
  canvas.addEventListener('click', (e) => { const r = canvas.getBoundingClientRect(); sock(e.clientX - r.left, e.clientY - r.top); });
  drop.onclick = () => { const free = cells.filter((c) => goes(c) && c.stop > 1), c = free[Math.floor(hash(socks.length + clock, 9) * free.length)] ?? cells[0]; const u = clamp(c.at + 0.25, 0.1, 0.9), [x, y] = where(c, u); sock(x, y); };
  const finish = () => { clock = ROUND * 1.6; const c = dust.getContext('2d'); cells.forEach((q) => { if (goes(q)) for (let i = 0; i <= 200; i++) clean(c, q, (Math.min(q.stop, 1) * i) / 200); }); speak(text, END(cells.filter((q) => goes(q) && q.stop <= 1).length, mode === 1 ? 5 : N)); };
  const clean = (c, q, u) => { const p = where(q, u); c.lineWidth = q.wide; c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = '#000'; c.beginPath(); c.moveTo(q.last[0], q.last[1]); c.lineTo(p[0], p[1]); c.stroke(); q.last = p; q.at = u; };

  /** What stands in the shop, from above. */
  const THINGS = [bed, sofa, table, bath, rug, chairs, sofa, table, chairs, bed, plant, rug, sofa, bath];
  function bed(c, u) { box(c, -46 * u, -58 * u, 92 * u, 112 * u, '#7b4b33', 6 * u); box(c, -41 * u, -40 * u, 82 * u, 90 * u, '#5f86d6', 8 * u); for (const d of [-21, 21]) box(c, (d - 17) * u, -52 * u, 34 * u, 24 * u, '#fffaf0', 7 * u); box(c, -41 * u, -18 * u, 82 * u, 9 * u, '#fffaf0', 3 * u); }
  function sofa(c, u) { box(c, -62 * u, -30 * u, 124 * u, 60 * u, '#c9574a', 15 * u); box(c, -48 * u, -14 * u, 47 * u, 40 * u, '#e07a68', 8 * u); box(c, 1 * u, -14 * u, 47 * u, 40 * u, '#e07a68', 8 * u); box(c, -40 * u, -10 * u, 22 * u, 20 * u, '#f4b942', 5 * u); }
  function table(c, u) { for (const [x, y] of [[-58, 0], [58, 0], [0, -48], [0, 48]]) box(c, (x - 14) * u, (y - 14) * u, 28 * u, 28 * u, '#3f8f82', 8 * u); disc(c, 0, 0, 42 * u, '#d79a5b'); disc(c, 0, 0, 34 * u, '#e2ab6d'); disc(c, -12 * u, 6 * u, 8 * u, '#fffaf0'); disc(c, 12 * u, -8 * u, 6 * u, '#e0523f'); }
  function bath(c, u) { box(c, -58 * u, -32 * u, 116 * u, 64 * u, '#f3f5f8', 30 * u); box(c, -49 * u, -24 * u, 98 * u, 48 * u, '#8fcbe0', 23 * u); disc(c, 24 * u, -4 * u, 9 * u, '#ffd34d'); box(c, 30 * u, -7 * u, 9 * u, 5 * u, '#e8893b', 2 * u); }
  function rug(c, u) { box(c, -60 * u, -42 * u, 120 * u, 84 * u, '#a5487a', 8 * u); box(c, -50 * u, -32 * u, 100 * u, 64 * u, '#e9b04a', 5 * u); box(c, -40 * u, -22 * u, 80 * u, 44 * u, '#a5487a', 4 * u); }
  function chairs(c, u) { for (const [x, h] of [[-34, '#e9b04a'], [34, '#6d7fe0']]) { box(c, (x - 26) * u, -26 * u, 52 * u, 52 * u, h, 14 * u); box(c, (x - 18) * u, -12 * u, 36 * u, 34 * u, 'rgba(255,255,255,.28)', 8 * u); } }
  function plant(c, u) { disc(c, 0, 0, 24 * u, '#c86b45'); for (let i = 0; i < 9; i++) { c.save(); c.rotate((i / 9) * 6.283); oval(c, 26 * u, 0, 26 * u, 10 * u, i % 2 ? '#4f9b62' : '#3a8450'); c.restore(); } }
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#a07350' : '#cf9a68'); for (let y = 0, r = 0; y < H; y += 26 * k, r++) { c.fillStyle = 'rgba(70,34,14,.18)'; c.fillRect(0, y, W, 1.4); for (let x = ((r * 97) % 170) * k; x < W; x += 170 * k) c.fillRect(x, y, 1.4, 26 * k); }
    cells.forEach((q) => box(c, q.x + 5 * k, q.y + q.h - 49 * k, 44 * k, 44 * k, 'rgba(24,20,40,.34)', 9 * k));
  }
  function things(c) { cells.forEach((q) => { const u = Math.min(q.w / 236, q.h / 220) * 0.92; c.save(); c.translate(q.x + q.w / 2, q.y + q.h / 2 - 2 * k); c.fillStyle = 'rgba(10,8,30,.24)'; c.beginPath(); c.ellipse(5 * u, 8 * u, 66 * u, 54 * u, 0, 0, 7); c.fill(); THINGS[q.id](c, u); c.restore(); }); }
  function cat(c, x, y, r, t) { c.save(); c.translate(x, y); oval(c, 0, r * 0.18, r * 0.62, r * 0.74, '#e8944a'); for (const d of [-0.1, 0.18, 0.46]) line(c, [[-r * 0.34, r * d], [r * 0.34, r * d]], '#b9682a', r * 0.1); c.strokeStyle = '#e8944a'; c.lineWidth = r * 0.22; c.lineCap = 'round'; c.beginPath(); c.moveTo(0, r * 0.8); c.quadraticCurveTo(r * (0.7 + Math.sin(t * 2) * 0.2), r * 1.3, r * 0.9, r * (0.6 + Math.sin(t * 2) * 0.16)); c.stroke(); for (const d of [-1, 1]) { c.fillStyle = '#e8944a'; c.beginPath(); c.moveTo(d * r * 0.46, -r * 0.5); c.lineTo(d * r * 0.44, -r * 1.06); c.lineTo(d * r * 0.06, -r * 0.8); c.fill(); } disc(c, 0, -r * 0.5, r * 0.45, '#e8944a'); for (const d of [-1, 1]) disc(c, d * r * 0.17, -r * 0.6, r * 0.07, '#2a1a12'); disc(c, 0, -r * 0.45, r * 0.06, '#e98fb0'); c.restore(); }
  function cleaner(c, q, t) {
    const [x, y, a] = where(q, q.at), r = 25 * k, on = goes(q), done = on && q.at >= 1, stuck = on && q.stop <= 1 && q.at >= q.stop - 0.001; disc(c, x + 2 * k, y + 4 * k, r, 'rgba(10,8,30,.34)');
    if (on && !done && !stuck) { c.save(); c.translate(x, y); c.rotate(a); c.fillStyle = 'rgba(255,240,190,.3)'; c.beginPath(); c.moveTo(r * 0.7, 0); c.lineTo(r * 3.1, -r * 1.2); c.lineTo(r * 3.1, r * 1.2); c.fill(); c.rotate(t * 13); for (let i = 0; i < 3; i++) { c.rotate(2.094); line(c, [[r * 0.8, 0], [r * 1.22, r * 0.12]], 'rgba(255,255,255,.6)', 1.6 * k); } c.restore(); }
    disc(c, x, y, r, '#f6f4ee'); disc(c, x, y, r * 0.8, '#d9dbe4'); const light = stuck ? '#ff4a3a' : done ? '#2f9e64' : on ? '#ffd257' : '#9aa0b4'; if (stuck) { const pulse = (t * 1.4) % 1; c.strokeStyle = `rgba(255,74,58,${(1 - pulse).toFixed(2)})`; c.lineWidth = 3 * k; c.beginPath(); c.arc(x, y, r * (1 + pulse * 1.1), 0, 7); c.stroke(); }
    if (q.id === (small ? 7 : 4) && on) cat(c, x, y, r * 0.98, t); else if (done) tick(c, x, y, r * 0.62); else disc(c, x, y, r * 0.3, light);
    if (stuck) { const s = (small ? 13.5 : 16), label = 'There’s a sock.', w = (c.font = `600 ${s}px Inter, sans-serif`, c.measureText(label).width + 24), top = y - r - s * 2.5 < 6, bx = top ? (x + r + w + 18 > W ? x - r - w - 10 : x + r + 10) : clamp(x - w / 2, 8, W - w - 8), by = top ? y - s : y - r - s * 2.5; box(c, bx, by, w, s * 2, '#fffaf0', 11); words(c, label, bx + w / 2, by + s * 1.04, s, '#241a14'); }
  }
  scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, d) { W = w; H = h; small = phone; dpr = d; k = small ? 0.72 : clamp(W / 1700, 0.7, 1.08); await document.fonts.ready; plan(); back = plate(W, H, dpr, build); D = plate(W, H, dpr, things); dust = document.createElement('canvas'); dust.width = Math.round(W * dpr); dust.height = Math.round(H * dpr); start(mode); if (STILL) finish(); },
    frame(c, t, dt) {
      if (!STILL) clock += dt; const calm = quiet.over(dt), brush = dust.getContext('2d'); c.drawImage(back, 0, 0, W, H);
      if (!STILL) cells.forEach((q) => { if (!goes(q) || q.at >= Math.min(1, q.stop)) return; clean(brush, q, Math.min(1, q.stop, ((clock - q.late) / ROUND) * q.pace)); });
      c.drawImage(dust, 0, 0, W, H); c.drawImage(D, 0, 0, W, H);
      socks.forEach((s) => { c.save(); c.translate(s.x, s.y); c.rotate(s.turn); c.scale(k, k); line(c, [[-3, -16], [-3, 5], [13, 12]], '#fffaf0', 15); line(c, [[-3, -16], [-3, 5], [13, 12]], s.hue, 11); line(c, [[-8, -13], [2, -13]], '#fffaf0', 4); c.restore(); });
      cells.forEach((q) => cleaner(c, q, t));
      if (!spoken && !STILL && cells.every((q) => !goes(q) || q.at >= Math.min(1, q.stop) - 0.001)) { spoken = true; speak(text, END(cells.filter((q) => goes(q) && q.stop <= 1).length, mode === 1 ? 5 : N)); clock = ROUND * 1.4; }
      if (spoken && calm && clock > ROUND * 1.4 + 4.5) start((mode + 1) % 3);
    },
  };
  return run(scene);
}
