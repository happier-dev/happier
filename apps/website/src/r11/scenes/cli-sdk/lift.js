// The lobby of a lift, and robots who press the button again and again, as everybody does. It counts every press and comes once, to the
// floor you named. The button is real: press it as often as you like.
import { STILL, clamp, ease, hash, lerp, run } from '../scene.js';
import { box, disc, faces, line, oval, robot, tell, words } from './parts.js';

const FLOORS = ['studio-mac', 'build-01', 'windows-pc'], CROWD = ['github', 'codex', 'gitlab', 'docker', 'opencode', 'cursor', 'github', 'antigravity', 'docker', 'codex', 'gitlab', 'opencode'];
const said = (n, came) => `<b>Sent ${n} ${n === 1 ? 'time' : 'times'}${came ? ', ran once' : ''}.</b> The same run id is the same run.`;
export const html = `<div class="cx cx-lift"><canvas aria-hidden="true"></canvas><button type="button" class="cx-call"><span>Press again</span></button>
  <p class="cx-say"><span>${said(10, true)}</span></p></div>`;
const COMES = 3, STAYS = 3.2;

export function mount(host) {
  const el = host.querySelector('.cx-lift'), canvas = el.querySelector('canvas'), call = el.querySelector('.cx-call'), text = el.querySelector('.cx-say span');
  let W, H, k, small, art, floor, L, T, t0 = STILL ? COMES + 1.2 : 0, n = STILL ? 10 : 0, last = -9, next = 0.35, crowd = [], waves = [], stay = 0, spot = 1;
  const hit = (mine) => { n += 1; last = t0; waves.push(0); if (mine && t0 > COMES) stay = Math.min(4, stay + 0.7); tell(text, said(n, t0 > COMES)); };
  call.onclick = () => { hit(true); scene.redraw(); };
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; k = small ? 0.72 : clamp(W / 1500, 0.8, 1); floor = H - 52 * k; art = await faces([...new Set(CROWD), 'claude'], 60 * dpr); L = { x: small ? W * 0.62 : W / 2, w: 236 * k, h: 262 * k }; T = floor - L.h; const px = L.x - L.w / 2 - 74 * k; call.style.left = `${px.toFixed(0)}px`; call.style.top = `${(floor - 126 * k).toFixed(0)}px`;
      crowd = []; for (let i = 0, x = px - 86 * k; x > -40; i++, x -= (74 + hash(i, 2) * 22) * k) crowd.push({ x, id: CROWD[i % CROWD.length], n: i, left: true }); for (let i = 0, x = L.x + L.w / 2 + 92 * k; x < W + 40; i++, x += (78 + hash(i, 5) * 26) * k) crowd.push({ x, id: CROWD[(i + 5) % CROWD.length], n: i + 20 });
    },
    frame(c, t, dt) {
      if (!STILL) { t0 += dt; if (t0 > next && t0 < COMES + STAYS) { if (n < 30) hit(false); next = t0 + (t0 < COMES ? 0.27 : 0.62); } if (t0 > COMES + STAYS + stay + 0.7) { t0 = 0; n = 0; next = 0.35; last = -9; stay = 0; spot = (spot + 1) % 3; } }
      const open = clamp((t0 - COMES) * 2.6) * (1 - clamp((t0 - COMES - STAYS - stay) * 2.6)), brass = '#d9a94a', deep = '#a97a28', x = L.x;
      box(c, 0, floor, W, H - floor, '#7a4a30'); box(c, 0, floor, W, 5 * k, '#96613f'); box(c, 0, floor - 26 * k, W, 26 * k, 'rgba(0,0,0,.2)'); c.fillStyle = 'rgba(255,255,255,.05)'; for (let q = (W / 2) % (190 * k); q < W; q += 190 * k) c.fillRect(q - 70 * k, 20 * k, 140 * k, floor - 70 * k);
      // The dial over the doors: which computer it is at.
      const run1 = ease(t0 / COMES), pos = t0 < COMES ? lerp((spot + 1) % 3, spot, run1) + Math.sin(run1 * Math.PI) * 0.4 * (spot - 1) : spot, dy = T - 20 * k; c.fillStyle = brass; c.beginPath(); c.arc(x, dy, 82 * k, Math.PI, 0); c.fill(); c.fillStyle = '#2b1c14'; c.beginPath(); c.arc(x, dy, 74 * k, Math.PI, 0); c.fill();
      FLOORS.forEach((_, i) => { const a = Math.PI * (1.2 + i * 0.3); disc(c, x + Math.cos(a) * 58 * k, dy + Math.sin(a) * 58 * k, 5.5 * k, i === spot && open > 0.1 ? '#ffd873' : '#7a5a34'); }); const a = Math.PI * (1.2 + clamp(pos, -0.2, 2.2) * 0.3); line(c, [[x, dy - 4 * k], [x + Math.cos(a) * 44 * k, dy - 4 * k + Math.sin(a) * 44 * k]], '#ffd873', 4 * k); disc(c, x, dy - 4 * k, 6 * k, brass);
      box(c, x - L.w / 2 - 18 * k, T - 18 * k, L.w + 36 * k, L.h + 18 * k, brass, 5 * k); box(c, x - L.w / 2, T, L.w, L.h, '#ffeec2');
      // Inside: the one run, at work on the computer you named.
      words(c, FLOORS[spot], x, T + 28 * k, 17 * k, '#3a2412', { weight: 600 }); box(c, x - 84 * k, floor - 62 * k, 168 * k, 9 * k, '#8b5a33', 3); for (const s of [-1, 1]) box(c, x + s * 70 * k - 5 * k, floor - 54 * k, 10 * k, 54 * k, '#6d4327'); robot(c, 'claude', x, floor - 34 * k, 118 * k, art, { eyes: open > 0.7 && t0 < COMES + 1 && !STILL ? 'glad' : '', arms: [[x - 30 * k, floor - 70 * k + Math.sin(t * 14) * 3 * k], [x + 30 * k, floor - 70 * k - Math.sin(t * 14) * 3 * k]] }); box(c, x - 48 * k, floor - 92 * k, 96 * k, 30 * k, '#c9ccd6', [6 * k, 6 * k, 0, 0]); disc(c, x, floor - 77 * k, 4 * k, '#8a8e9c'); box(c, x - 60 * k, floor - 64 * k, 120 * k, 5 * k, '#a9adba', 2);
      for (const s of [-1, 1]) { const w = (L.w / 2) * (1 - open * 0.92), l = s < 0 ? x - L.w / 2 : x + L.w / 2 - w; box(c, l, T, w, L.h, s < 0 ? '#c99639' : '#d2a044'); if (w > 20 * k) { box(c, l + w * 0.14, T + 16 * k, w * 0.72, L.h - 32 * k, deep, 4 * k); box(c, l + w * 0.2, T + 22 * k, w * 0.6, L.h - 44 * k, '#c99639', 3 * k); for (let q = 0; q < 3; q++) line(c, [[l + w * 0.5, T + (52 + q * 62) * k], [l + w * 0.5, T + (86 + q * 62) * k]], '#e9c06a', 4 * k); } }
      // The plate with the button, and the rings of every press.
      const px = L.x - L.w / 2 - 74 * k, py = floor - 126 * k; box(c, px - 40 * k, py - 46 * k, 80 * k, 108 * k, brass, 9 * k); box(c, px - 35 * k, py - 41 * k, 70 * k, 98 * k, '#c08e33', 7 * k); words(c, `×${n}`, px, py - 80 * k, 30 * k, '#ffd873', { weight: 700 });
      waves = waves.map((v) => v + dt * 2.4).filter((v) => v < 1); waves.forEach((v) => { c.globalAlpha = 1 - v; c.strokeStyle = '#ffd873'; c.lineWidth = 4 * k; c.beginPath(); c.arc(px, py + 8 * k, (30 + v * 40) * k, 0, 7); c.stroke(); }); c.globalAlpha = 1; const down = t0 - last < 0.11; call.toggleAttribute('data-hit', down); call.toggleAttribute('data-lit', n > 0);
      crowd.forEach((r) => { const first = r.left && !r.n, happy = open > 0.5, hop = happy ? Math.abs(Math.sin(t * 5 + r.n)) * 7 * k : r.n % 4 === 1 ? Math.abs(Math.sin(t * 3.4 + r.n)) * 3 * k : 0, y = floor + (10 + (r.n % 3) * 7) * k; oval(c, r.x, y + 2, 26 * k, 5 * k, 'rgba(0,0,0,.25)'); const reach = first ? [px - (down ? 12 : 26) * k, py + (down ? 8 : 4) * k] : null; robot(c, r.id, r.x, y - hop, (small ? 104 : 96) * k, art, { eyes: happy && r.n % 2 ? 'glad' : '', arms: reach ? [[r.x - 26 * k, y - 30 * k], reach] : null }); });
    },
  };
  return run(scene);
}
