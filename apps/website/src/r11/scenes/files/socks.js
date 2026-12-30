// A mountain of socks: a long day of changes, all mixed up. One press, and what belongs together lies together, in three baskets with a
// commit message each. The grey ones nobody touches. The second press opens the pull request.
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, run, set, isDark } from '../scene.js';
import { box, disc, line, oval } from '../software-factory/parts.js';

const COMMITS = [{ msg: 'fix: closing time on Sundays', files: '3 files', hue: '#d9372c', two: '#fff1dc' }, { msg: 'feat: photos of every cake', files: '4 files', hue: '#2f66c4', two: '#ffd66e' }, { msg: 'style: rounder buttons', files: '2 files', hue: '#2f8a5c', two: '#d8f0df' }];
const SAY = { pile: '<b>Nine changes, one heap.</b> Who would review that?', sorted: '<b>Three clean commits.</b> Each has a message, and you can still move a line.', pr: '<b>Pull request #214 is open.</b> No terminal was involved.' }, GO = { pile: 'Split into commits', sorted: 'Open pull request', pr: 'Make a new mess' };
export const html = `<div class="sk" data-at="pile"><canvas aria-hidden="true"></canvas><ol>${COMMITS.map((m) => `<li style="--c:${m.hue}"><b>${m.msg}</b><span>${m.files}</span></li>`).join('')}</ol><p class="sk__p">${mark('github')}<span><b>Sundays, photos and rounder buttons</b><small>#214 · 3 commits · ready for review</small></span></p><button type="button" class="fl-go ed-reserve"><span>${GO.pile}</span>${reserveHTML(Object.values(GO))}</button><p class="fl-say ed-reserve"><span aria-live="polite">${SAY.pile}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sk'), canvas = el.querySelector('canvas'), go = el.querySelector('.fl-go'), text = el.querySelector('.fl-say > span'), cards = [...el.querySelectorAll('li')], NEXT = { pile: 'sorted', sorted: 'pr', pr: 'pile' };
  let W, H, k, spots = [], socks = [], grey = [], at = 'pile', since = 1.2, /* the sorting begins when you arrive */ hold = 0, v = 0;
  const to = (s, mine) => { at = s; since = 0; hold = mine ? 6 : 0; el.dataset.at = s; set(go.firstElementChild, GO[s]); text.innerHTML = SAY[s]; if (STILL) v = s === 'pile' ? 0 : 1; scene.redraw(); };
  go.onclick = () => to(NEXT[at], true);
  /** A sock with its toe to the right, about 60 high. */
  function sock(c, x, y, a, u, hue, two, kind) { c.save(); c.translate(x, y); c.rotate(a); c.scale(u, u); c.beginPath(); c.moveTo(-13, -31); c.lineTo(13, -31); c.lineTo(13, 4); c.quadraticCurveTo(14, 9, 22, 12); c.quadraticCurveTo(38, 18, 34, 27); c.quadraticCurveTo(30, 34, 16, 32); c.lineTo(-2, 27); c.quadraticCurveTo(-14, 22, -13, 6); c.closePath(); c.fillStyle = hue; c.fill(); c.save(); c.clip(); if (kind === 0) for (let i = 0; i < 4; i++) box(c, -20, -18 + i * 13, 60, 6, two); else if (kind === 1) for (let i = 0; i < 12; i++) disc(c, -9 + (i % 3) * 10 + (i > 8 ? 12 : 0), -15 + Math.floor(i / 3) * 12, 3.2, two); else if (kind === 2) for (let i = -3; i < 5; i++) line(c, [[-20 + i * 12, 40], [10 + i * 12, -34]], two, 4); box(c, -14, -32, 28, 9, two ?? 'rgba(255,255,255,.18)'); c.restore(); c.strokeStyle = 'rgba(40,24,10,.16)'; c.lineWidth = 1.5; c.stroke(); c.restore(); }
  const scene = {
    el, canvas, still: 1, threshold: 0.25,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.68 : clamp(W / 1700, 0.86, 1.02); const a = canvas.getBoundingClientRect(), floor = H - 30 * k; spots = cards.map((n, i) => { const r = n.getBoundingClientRect(); return phone ? W * (0.18 + i * 0.32) : r.left - a.left + r.width / 2; });
      // Rows of six, five, four, two and one, each sock lying as it fell.
      const ROWS = [6, 5, 4, 2, 1], heap = (q, i) => { let r = 0, n = i; while (n >= ROWS[r]) n -= ROWS[r++]; return [W / 2 + (n - (ROWS[r] - 1) / 2 + (hash(q, 1) - 0.5) * 0.4) * 54 * k, floor - (24 + r * 37 + hash(q, 2) * 9) * k, (hash(q, 3) - 0.5) * 3]; }; socks = []; [3, 4, 2].forEach((pairs, g) => { for (let p = 0; p < pairs * 2; p++) { const q = g * 20 + p, order = (socks.length * 7) % 18, [x, y, r] = heap(q, order), col = Math.floor(p / 2) - (pairs - 1) / 2; socks.push({ g, x, y, r, tx: spots[g] + (col * 32 + (p % 2 ? 9 : -5)) * k, ty: floor - (72 + (p % 2) * 5) * k, d: hash(q, 8) * 0.35, z: order }); } }); socks.sort((m, n) => m.z - n.z);
      grey = Array.from({ length: Math.ceil(W / (15 * k)) }, (_, i) => { const x = (i + hash(i)) * 15 * k, far = Math.abs(x - W / 2) / (W / 2), high = clamp((far - (phone ? 0.75 : 0.5)) / 0.5) * 150 * k; return { x, y: floor - 8 * k - hash(i, 4) * high, a: (hash(i, 5) - 0.5) * 3, hue: [['#d8bd83', '#5c4b2c'], ['#cdb075', '#534325'], ['#e2cb97', '#675535']][i % 3], keep: far > (phone ? 0.8 : 0.56) }; }).filter((g) => g.keep).sort((m, n) => m.y - n.y);
    },
    frame(c, t, dt) {
      since += dt; if (!STILL && since > { pile: 1.5, sorted: 3.2, pr: 3.6 }[at] + hold) to(NEXT[at], false); const goal = at === 'pile' ? 0 : 1; if (!STILL) v = clamp(v + Math.sign(goal - v) * dt * 0.95); const floor = H - 30 * k;
      const night = isDark(); box(c, 0, floor, W, H - floor, night ? '#5e4522' : '#b98a3c'); if (night) { const lamp = c.createRadialGradient(W / 2, floor - 60 * k, 10, W / 2, floor - 60 * k, Math.min(floor - 62 * k, 260 * k)); lamp.addColorStop(0, 'rgba(255,214,130,.17)'); lamp.addColorStop(1, 'rgba(255,214,130,0)'); c.fillStyle = lamp; c.fillRect(0, 0, W, floor); } oval(c, W / 2, floor + 2 * k, 250 * k, 12 * k, 'rgba(90,60,10,.18)'); grey.forEach((g) => sock(c, g.x, g.y, g.a, k * 0.92, g.hue[night ? 1 : 0], undefined, 3));
      const basket = (g, front) => { const x = spots[g], w = 164 * k, h = 62 * k, rise = ease(clamp(v * 2.4)), y = floor + (1 - rise) * 90 * k; if (rise <= 0) return; if (!front) { oval(c, x, y - h, w / 2, 13 * k, '#8a5a24'); return; } c.fillStyle = '#d39a4e'; c.beginPath(); c.moveTo(x - w / 2, y - h); c.quadraticCurveTo(x, y - h + 24 * k, x + w / 2, y - h); c.lineTo(x + w * 0.4, y); c.lineTo(x - w * 0.4, y); c.fill(); for (let r = 0; r < 3; r++) for (let q = -3; q <= 3; q++) box(c, x + (q * 20 + (r % 2) * 9 - 6) * k, y - (42 - r * 15) * k, 12 * k, 7 * k, '#a86f2c', 3); };
      c.save(); c.beginPath(); c.rect(0, 0, W, floor + 6); c.clip(); COMMITS.forEach((_, g) => basket(g, false)); socks.forEach((s) => { const u = ease(clamp((v - 0.18 - s.d * 0.5) / 0.6)), x = s.x + (s.tx - s.x) * u, y = s.y + (s.ty - s.y) * u - Math.sin(u * Math.PI) * 150 * k, m = COMMITS[s.g]; sock(c, x, y, s.r * (1 - u) + (u > 0 && u < 1 ? Math.sin(u * 9) * 0.6 : 0) + Math.sin(t * 2 + s.z) * 0.01, k * (1.34 - 0.34 * u), m.hue, m.two, s.g); }); COMMITS.forEach((_, g) => basket(g, true)); c.restore();
    },
  };
  return run(scene);
}
