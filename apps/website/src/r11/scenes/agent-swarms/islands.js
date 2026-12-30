// Two islands. Your crew lives on one, a teammate's crew on the other, under her own flag. She lets the bridge down and you are neighbours,
// or she pulls it up and a small boat brings you what she wants you to have.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run } from '../scene.js';
import { MIX, PAINT, logos } from './crowd.js';

const WAYS = [
  { name: 'She joins you', says: '<b>The bridge is down.</b> Her crew is in your tree, and your lead can follow it and send it messages.' },
  { name: 'She keeps it private', says: '<b>The bridge is up.</b> You get the report and the pull request she chose to post, nothing else.' },
];
const YOURS = ['claude', 'codex', 'antigravity', 'claude', 'opencode', 'codex', 'claude', 'antigravity', 'cursor', 'codex', 'claude'], HERS = ['codex', 'claude', 'antigravity', 'claude', 'grok', 'codex', 'claude'];
export const html = `<div class="sw-is"><canvas aria-hidden="true"></canvas><p class="sw-is__n"><b>You</b><span>Your account pays</span></p><p class="sw-is__n"><b>Sarah</b><span>Her account pays</span></p><p class="sw-is__n" data-boat><b>Her report and<br>pull request</b></p>
  <div class="sw-is__f"><div class="sw-k" role="group" aria-label="How Sarah helps">${WAYS.map((w, i) => `<button type="button" aria-pressed="${!i}">${w.name}</button>`).join('')}</div><p class="sw-say ed-reserve"><span>${WAYS[0].says}</span>${reserveHTML(WAYS.map((w) => w.says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-is'), canvas = el.querySelector('canvas'), [you, sarah, parcel] = el.querySelectorAll('.sw-is__n'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.sw-say span');
  let W, H, k, tall, marks, sea, A, B, way = 0, held = false, u = 0, since = -9, now = 0;
  const go = (i) => { if (i === way) return; way = i; since = now; press(keys, i); says.innerHTML = WAYS[i].says; if (STILL) { u = way; scene.redraw(); } };
  const oval = (c, x, y, rx, ry, fill) => { c.fillStyle = fill; c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, TAU); c.fill(); };
  function palm(c, x, y, s, t) {
    const lean = Math.sin(t * 0.8 + x) * 2.5 * s; c.strokeStyle = '#8a5d36'; c.lineWidth = 6 * s; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + 9 * s, y - 34 * s, x + 4 * s + lean, y - 66 * s); c.stroke(); const cx = x + 4 * s + lean, cy = y - 66 * s;
    for (let i = 0; i < 6; i++) { const a = -Math.PI * 0.98 + (i / 5) * Math.PI * 0.96, ex = cx + Math.cos(a) * 38 * s, ey = cy + Math.sin(a) * 18 * s + 13 * s; c.fillStyle = i % 2 ? '#2f8f57' : '#38a366'; c.beginPath(); c.moveTo(cx, cy); c.quadraticCurveTo((cx + ex) / 2, cy + Math.sin(a) * 34 * s - 7 * s, ex, ey); c.quadraticCurveTo((cx + ex) / 2, cy + Math.sin(a) * 18 * s + 3 * s, cx, cy); c.fill(); }
  }
  const land = (c, I) => { oval(c, I.x, I.y + 20 * k, I.rx + 17 * k, I.ry + 13 * k, 'rgba(255,255,255,.2)'); oval(c, I.x, I.y + 13 * k, I.rx, I.ry, '#c99a5c'); oval(c, I.x, I.y, I.rx, I.ry, '#f3d9a0'); oval(c, I.x, I.y - 4 * k, I.rx * 0.84, I.ry * 0.74, '#7cc47f'); };
  const disc = (c, x, y, r, fill) => { oval(c, x, y + r * 0.95, r * 0.85, r * 0.3, 'rgba(30,60,50,.28)'); oval(c, x, y, r, r, fill); };
  /** Everybody on an island, back row first, their owner in the middle under the flag. `veil` is how much of the fog has come in. */
  function people(c, I, team, owner, tint, veil, t) {
    const all = team.map((e, i) => { const a = (i / team.length) * TAU + 0.35; return { e, i, x: I.x + Math.cos(a) * I.rx * 0.68, y: I.y - 9 * k + Math.sin(a) * I.ry * 0.58 }; }).sort((p, q) => p.y - q.y), row = (list) => list.forEach((p) => { const hop = STILL ? 0 : Math.abs(Math.sin(t * 2 + p.i * 1.7)) * 2.6; c.globalAlpha = 1 - veil; disc(c, p.x, p.y - hop, 16 * k, '#fffaf0'); c.drawImage(marks[p.e], p.x - 9.5 * k, p.y - hop - 9.5 * k, 19 * k, 19 * k); c.globalAlpha = 1; });
    row(all.filter((p) => p.y < I.y - 9 * k)); const px = I.x + 25 * k, py = I.y - 4 * k; c.strokeStyle = '#6b4a2b'; c.lineWidth = 3 * k; c.beginPath(); c.moveTo(px, py); c.lineTo(px, py - 92 * k); c.stroke();
    c.fillStyle = tint; c.beginPath(); c.moveTo(px, py - 92 * k); for (let i = 0; i <= 8; i++) c.lineTo(px + i * 6 * k, py - 92 * k + Math.sin(t * 3.4 - i * 0.7) * 2.6 * k * (i / 8)); for (let i = 8; i >= 0; i--) c.lineTo(px + i * 6 * k, py - 64 * k + Math.sin(t * 3.4 - i * 0.7) * 2.6 * k * (i / 8)); c.fill();
    disc(c, I.x, I.y - 12 * k, 23 * k, tint); c.fillStyle = '#fff'; c.font = `600 ${15 * k}px Inter, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(owner, I.x, I.y - 11 * k); row(all.filter((p) => p.y >= I.y - 9 * k));
  }
  /** Two halves of a wooden bridge; `up` lifts both. */
  function bridge(c, a, b, up) {
    const angle = up * 1.2, mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], half = Math.hypot(mid[0] - a[0], mid[1] - a[1]), wide = 17 * k;
    for (const [p, dir] of [[a, 1], [b, -1]]) {
      const reach = Math.cos(angle) * half, high = Math.sin(angle) * half, at = (q, side) => (tall ? [p[0] + side * wide, p[1] + dir * reach * q - high * q * 0.55] : [p[0] + dir * reach * q, p[1] + side * wide * 0.62 - high * q]);
      for (let i = 0; i < 7; i++) { const q0 = i / 7, q1 = (i + 0.84) / 7; c.fillStyle = i % 2 ? '#b98048' : '#c98e54'; c.beginPath(); [[q0, -1], [q1, -1], [q1, 1], [q0, 1]].forEach(([q, s], n) => { const v = at(q, s); if (n) c.lineTo(...v); else c.moveTo(...v); }); c.fill(); }
      c.strokeStyle = '#7d5530'; c.lineWidth = 2.4 * k; for (const s of [-1, 1]) { c.beginPath(); c.moveTo(...at(0, s)); c.lineTo(...at(0.98, s)); c.stroke(); }
    }
  }
  const scene = { el, canvas, still: 4, threshold: 0.35,
    async layout(w, h, phone, dpr) {
      W = w; H = h; tall = phone; k = phone ? 0.86 : Math.min(clamp(W / 1500, 0.84, 1.08), (W - 60) / 1150); marks = await logos(MIX, 40 * dpr, (e) => PAINT[e]);
      A = tall ? { x: W / 2, y: H * 0.27, rx: W * 0.42, ry: 92 } : { x: W / 2 - 290 * k, y: H * 0.54, rx: 256 * k, ry: 104 * k }; B = tall ? { x: W / 2, y: H * 0.76, rx: W * 0.36, ry: 78 } : { x: W / 2 + 330 * k, y: H * 0.54, rx: 186 * k, ry: 86 * k };
      sea = document.createElement('canvas'); sea.width = W * dpr; sea.height = H * dpr; const c = sea.getContext('2d'); c.scale(dpr, dpr); c.fillStyle = '#1f8f96'; c.fillRect(0, 0, W, H); c.fillStyle = 'rgba(255,255,255,.07)'; for (const I of [A, B]) for (const s of [1.5, 1.28]) { c.beginPath(); c.ellipse(I.x, I.y + 14 * k, I.rx * s, I.ry * s, 0, 0, TAU); c.fill(); }
      // The rest of the team, further out.
      if (!tall) for (const side of [-1, 1]) for (let i = 0; i < 3; i++) { const I = { x: W / 2 + side * (700 + i * 250) * k, y: H * (i % 2 ? 0.24 : 0.72), rx: 82 * k, ry: 32 * k }; if (I.x < -90 || I.x > W + 90) continue; c.globalAlpha = 0.62; land(c, I); palm(c, I.x - 26 * k, I.y - 4, 0.75 * k, i); for (let n = 0; n < 4; n++) { const e = MIX[(i * 4 + n + (side > 0 ? 3 : 0)) % MIX.length], x = I.x + (n - 0.8) * 24 * k, y = I.y + (n % 2 ? 5 : -5) * k; oval(c, x, y, 10 * k, 10 * k, '#fffaf0'); c.drawImage(marks[e], x - 6 * k, y - 6 * k, 12 * k, 12 * k); } c.globalAlpha = 1; }
    },
    frame(c, t, dt) {
      now = t; if (!STILL && !held) go(t % 18 > 9 ? 1 : 0); u = STILL ? way : clamp(u + (way ? dt : -dt) / 1.2); const m = ease(u);
      c.drawImage(sea, 0, 0, W, H); c.strokeStyle = 'rgba(255,255,255,.3)'; c.lineWidth = 1.6; c.beginPath(); for (let i = 0; i < W / 26; i++) { const x = ((hash(i, 1) * (W + 80) + t * 7) % (W + 80)) - 40, y = hash(i, 2) * H, l = 9 + hash(i, 3) * 12; if (Math.hypot((x - A.x) / (A.rx * 1.12), (y - A.y) / (A.ry * 1.3)) < 1 || Math.hypot((x - B.x) / (B.rx * 1.14), (y - B.y) / (B.ry * 1.3)) < 1) continue; c.moveTo(x, y); c.quadraticCurveTo(x + l / 2, y - 4, x + l, y); c.quadraticCurveTo(x + l * 1.5, y + 4, x + l * 2, y); } c.stroke();
      const a = tall ? [W / 2, A.y + A.ry - 8] : [A.x + A.rx - 14 * k, A.y - 2], b = tall ? [W / 2, B.y - B.ry + 6] : [B.x - B.rx + 14 * k, B.y - 2]; land(c, A); land(c, B); bridge(c, a, b, m);
      palm(c, A.x - A.rx * 0.74, A.y - A.ry * 0.26, k, t); palm(c, A.x - A.rx * 0.32, A.y - A.ry * 0.62, 0.86 * k, t); palm(c, B.x + B.rx * 0.76, B.y - B.ry * 0.24, 0.95 * k, t); people(c, A, YOURS, 'You', '#c8543a', 0, t); people(c, B, HERS, 'S', '#3c62c9', m, t);
      // Word goes over the bridge both ways, or fog hides her side and one boat comes across.
      if (m < 0.05) for (let i = 0; i < 4; i++) { const q = (t * 0.32 + i / 4) % 1, w = i % 2 ? 1 - q : q, x = lerp(a[0], b[0], w) + (tall ? (i % 2 ? 6 : -6) : 0), y = lerp(a[1], b[1], w) + (tall ? 0 : i % 2 ? 5 : -5) - 4; c.fillStyle = i % 2 ? '#3c62c9' : '#c8543a'; c.fillRect(x - 7 * k, y - 5 * k, 14 * k, 10 * k); c.strokeStyle = '#fff'; c.lineWidth = 1.4; c.beginPath(); c.moveTo(x - 6 * k, y - 4 * k); c.lineTo(x, y + 1); c.lineTo(x + 6 * k, y - 4 * k); c.stroke(); }
      if (m > 0) for (let i = 0; i < 12; i++) { c.globalAlpha = m * 0.78; const q = i / 12, x = B.x + (q - 0.5) * B.rx * 1.7 + Math.sin(t * 0.5 + i) * 8, y = B.y - 2 + (hash(i, 9) - 0.5) * B.ry * 1.3; oval(c, x, y, (36 + hash(i, 10) * 22) * k, (17 + hash(i, 11) * 9) * k, '#eaf4f3'); } c.globalAlpha = 1;
      const p = STILL ? way : way ? ease((t - since - 1.3) / 2.6) : 0, from = tall ? [W * 0.76, B.y - B.ry - 2] : [B.x - B.rx - 8 * k, B.y + B.ry * 0.95], to = tall ? [W * 0.72, A.y + A.ry + 26] : [A.x + A.rx * 0.9, A.y + A.ry * 1.06], bx = lerp(from[0], to[0], p), by = lerp(from[1], to[1], p) + Math.sin(t * 2) * 1.8, on = p > 0 ? clamp(p * 5) * m : 0;
      if (on) { c.globalAlpha = on; c.fillStyle = 'rgba(255,255,255,.35)'; c.beginPath(); c.ellipse(bx, by + 13 * k, 34 * k, 5 * k, 0, 0, TAU); c.fill(); c.fillStyle = '#8a4f2c'; c.beginPath(); c.moveTo(bx - 28 * k, by); c.lineTo(bx + 28 * k, by); c.lineTo(bx + 19 * k, by + 14 * k); c.lineTo(bx - 19 * k, by + 14 * k); c.fill(); c.fillStyle = '#fff'; c.fillRect(bx - 11 * k, by - 21 * k, 22 * k, 21 * k); c.strokeStyle = '#2f9a66'; c.lineWidth = 2.8 * k; c.lineCap = 'round'; c.beginPath(); c.moveTo(bx - 5 * k, by - 11 * k); c.lineTo(bx - 1.5 * k, by - 7 * k); c.lineTo(bx + 5.5 * k, by - 15 * k); c.stroke(); c.globalAlpha = 1; }
      const tag = (n, x, y, o = 1) => { n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, 0)`; n.style.opacity = o; }; tag(you, tall ? W * 0.79 : A.x, tall ? 16 : A.y + A.ry + 28 * k); tag(sarah, B.x + (tall ? 0 : 20 * k), B.y + B.ry + (tall ? 18 : 28) * k); tag(parcel, tall ? bx - 84 : bx + 10 * k, tall ? by - 16 : by + 22 * k, p > 0.7 ? m : 0);
    } };
  keys.forEach((key, i) => { key.onclick = () => { held = true; says.setAttribute('aria-live', 'polite'); go(i); }; });
  return run(scene);
}
