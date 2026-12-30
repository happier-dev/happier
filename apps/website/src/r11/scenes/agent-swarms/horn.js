// An alphorn as wide as the screen. Six agents made one part each, and every part toots by itself. Then one breath goes through all six, as a
// bulge you can follow, and gets out between the fourth and the fifth: three centimetres. Mended, it goes through again, and the cows look up.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run, set } from '../scene.js';
import { PAINT, logos } from './crowd.js';

const TEAM = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'grok'], SHELL = { claude: '#dd7b52', codex: '#3d3a38', antigravity: '#4a72ee', opencode: '#a69d8f', cursor: '#7b6a9c', grok: '#4f7f73' }, GAP = 4;
const SAYS = {
  parts: '<b>Six parts, and each one toots.</b> Everybody says: mine is fine.', blow: '<b>Now one breath through all six.</b>', gap: '<b>It gets out between the fourth and the fifth.</b> You see which two, and by how much.',
  mend: '<b>One of the two is made to fit.</b> The others keep what they have shown.', toot: '<b>All six, in one go.</b> Even the cows have noticed.',
};
const KEY = { parts: 'Blow through all six', blow: 'Blow through all six', gap: 'Have it repaired', mend: 'Have it repaired', toot: 'Take it apart again' };
export const html = `<div class="sw-hn"><div class="sw-hn__v"><canvas aria-hidden="true"></canvas>${TEAM.map(() => '<i class="sw-hn__t" aria-hidden="true">✓</i>').join('')}<p class="sw-hn__g" data-n="gap">3 cm too wide</p><p class="sw-hn__w" data-n="pff" aria-hidden="true">pffffft</p><p class="sw-hn__w" data-n="toot" aria-hidden="true">TOOOOOT</p></div>
  <div class="sw-hn__f"><div class="sw-k"><button type="button" class="sw-go">${KEY.gap}</button></div><p class="sw-say ed-reserve"><span role="status">${SAYS.gap}</span>${reserveHTML(Object.values(SAYS))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-hn'), canvas = el.querySelector('canvas'), key = el.querySelector('button'), says = el.querySelector('.sw-say span'), ticks = [...el.querySelectorAll('.sw-hn__t')], [gapTag, pff, toot] = ['gap', 'pff', 'toot'].map((n) => el.querySelector(`[data-n="${n}"]`));
  let W, H, k, C, marks, phase = STILL ? 'gap' : 'parts', since = STILL ? 1 : 0, held = false, mended = false, X0, X1;
  const go = (p) => { phase = p; since = 0; set(key, KEY[p]); if (says.innerHTML !== SAYS[p]) says.innerHTML = SAYS[p]; if (p === 'parts') mended = false; if (p === 'mend') mended = true; };
  // The breath: where it is, 0 at the lips, 6 at the bell.
  const SPEED = 3.4, at = () => (phase === 'blow' ? (mended ? since * SPEED : Math.min(GAP, since * SPEED)) : phase === 'toot' ? 7 : -1);
  /** The middle of the tube at u (0 to 6), and how thick it is there. It lies almost flat and turns up at the end. */
  const mid = (u) => { const q = u / 6, up = clamp((q - 0.86) / 0.14); return { x: lerp(X0, X1, q) - up * up * 34 * k, y: H * 0.79 + Math.sin(q * 3) * 7 * k - up ** 1.7 * 118 * k, r: (8.5 + q * 21 + clamp((q - 0.955) / 0.045) ** 2 * 26) * k }; };
  const oval = (c, x, y, rx, ry, f, a = 0) => { c.fillStyle = f; c.beginPath(); c.ellipse(x, y, rx, ry, a, 0, TAU); c.fill(); }, box = (c, x, y, w, h, f, r = 0) => { c.fillStyle = f; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); }, line = (c, w, col, ...p) => { c.strokeStyle = col; c.lineWidth = w; c.lineCap = c.lineJoin = 'round'; c.beginPath(); p.forEach(([x, y]) => c.lineTo(x, y)); c.stroke(); };
  /** A maker behind its part, seen from the chest up. `puff` blows up the cheeks, `hat` is how far its hat has flown. */
  function maker(c, e, x, y, s, { puff = 0, look = 0, hat = 0, ears = 0 }) {
    c.save(); c.translate(x, y); c.scale(s, s); box(c, -22, -18, 44, 50, PAINT[e], 15); c.drawImage(marks[e], -12, -9, 24, 24); if (ears) { line(c, 8, PAINT[e], [-18, -8], [-30, -26], [-22, -42]); line(c, 8, PAINT[e], [18, -8], [30, -26], [22, -42]); }
    c.save(); c.translate(0, -37); box(c, -21 - puff * 6, -18, 42 + puff * 12, 34, '#33323a', 14); box(c, -15 - puff * 3, -12, 30 + puff * 6, 22, '#17171c', 9); const b = ears ? 1 : 2.9; oval(c, -6 + look * 4, -2, 2.6, b + 0.4, '#bdf0ff'); oval(c, 6 + look * 4, -2, 2.6, b + 0.4, '#bdf0ff');
    c.translate(hat * 46, -hat * 88 + hat * hat * 40); c.rotate(hat * 2.6); c.fillStyle = '#4f7a3f'; c.beginPath(); c.moveTo(-15, -17); c.quadraticCurveTo(-12, -36, 1, -34); c.quadraticCurveTo(13, -35, 15, -17); c.fill(); box(c, -23, -20, 46, 5.5, '#3d6131', 3); line(c, 3, '#e8574a', [11, -21], [17, -38]); c.restore(); c.restore();
  }
  /** A cow on the meadow. `up` lifts the head from the grass. */
  function cow(c, x, y, s, dir, up, spots, t) {
    c.save(); c.translate(x, y); c.scale(s * dir, s); for (const f of [-26, -16, 18, 28]) box(c, f - 3, -18, 7, 20, '#efe6da', 2); box(c, -34, -48, 70, 34, '#fff8ee', 15); for (const [a, b, q] of spots) oval(c, a, b, q, q * 0.72, '#8a4b2a'); line(c, 3, '#efe6da', [-33, -40], [-43, -22 + Math.sin(t * 2 + x) * 2]); oval(c, -6, -14, 9, 5, '#f2aeb0');
    const hx = lerp(50, 52, up), hy = lerp(-10, -58, up); line(c, 15, '#fff8ee', [28, -38], [hx - 6, hy + 2]); c.translate(hx, hy); c.rotate(lerp(0.75, 0.05, up)); line(c, 3, '#d9c7a4', [-6, -9], [-10, -19]); line(c, 3, '#d9c7a4', [4, -10], [7, -20]); oval(c, -14, -5, 8, 4, '#8a4b2a', 0.4); box(c, -9, -10, 27, 20, '#fff8ee', 9); box(c, 9, -5, 15, 15, '#f2aeb0', 7); oval(c, 19, 1, 1.4, 2, '#8a4b2a'); oval(c, 2, -3, up > 0.5 ? 3 : 2, up > 0.5 ? 3.4 : 1, '#241a14'); c.restore(); c.save(); c.translate(x, y); c.scale(s * dir, s); oval(c, lerp(34, 40, up), -26, 4.5, 5, '#e8b53a'); c.restore();
  }
  const place = (n, x, y, v) => { const w = n.offsetWidth / 2 + 8; n.style.opacity = v; n.style.transform = `translate(${clamp(x, w, W - w).toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`; };
  const scene = { el, canvas, still: 0, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; k = phone ? 0.6 : clamp(W / 1440, 0.82, 1.12); X0 = phone ? 34 : Math.max(120 * k, W * 0.09); X1 = W - (phone ? 12 : Math.max(52 * k, W * 0.05)); marks = await logos(TEAM, 48 * dpr, () => '#ffffff');
      C = isDark() ? { sky: ['#25305f', '#8b5a7e', '#f0a07a'], far: '#5d5b86', snow: '#f3c3b4', near: '#2f5145', grass: ['#2b6a47', '#20543a'], shade: 'rgba(10, 24, 20, .35)' } : { sky: ['#8fd0ee', '#cdeaf0', '#fdf3dc'], far: '#8fa9c4', snow: '#ffffff', near: '#6fae84', grass: ['#7cc46a', '#5fae57'], shade: 'rgba(30, 70, 30, .25)' }; },
    frame(c, t, dt) {
      if (!STILL) { since += dt; if (phase === 'parts' && since > 1.45) go('blow'); else if (phase === 'blow' && since * SPEED > (mended ? 6.2 : GAP + 0.15)) go(mended ? 'toot' : 'gap'); else if (phase === 'mend' && since > 1) go('blow'); else if (!held && phase === 'gap' && since > 3.6) go('mend'); else if (!held && phase === 'toot' && since > 4.4) go('parts'); }
      const g = c.createLinearGradient(0, 0, 0, H * 0.6); C.sky.forEach((v, i) => g.addColorStop(i / 2, v)); c.fillStyle = g; c.fillRect(0, 0, W, H);
      for (let i = 0; i < 8; i++) { const x = ((i + 0.3) / 7.4) * W, h = (92 + hash(i, 3) * 92) * k, b = H * 0.57, w = (165 + hash(i, 4) * 60) * k; c.fillStyle = C.far; c.beginPath(); c.moveTo(x - w, b); c.lineTo(x, b - h); c.lineTo(x + w, b); c.fill(); c.fillStyle = C.snow; c.beginPath(); c.moveTo(x, b - h); c.lineTo(x + w * 0.3, b - h * 0.7); c.lineTo(x + w * 0.1, b - h * 0.76); c.lineTo(x - w * 0.05, b - h * 0.64); c.lineTo(x - w * 0.16, b - h * 0.78); c.lineTo(x - w * 0.29, b - h * 0.71); c.fill(); }
      const hill = (y, f, a, b, h) => { c.fillStyle = f; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 24; x += 24) c.lineTo(x, y - Math.sin((x / k) * a + b) * h * k); c.lineTo(W, H); c.fill(); }; hill(H * 0.5, C.near, 0.006, 1, 14); hill(H * 0.6, C.grass[0], 0.0032, 2.4, 13); hill(H * 0.88, C.grass[1], 0.0024, 0.4, 7);
      const heard = phase === 'toot' ? ease((since - 0.15) / 0.35) : 0, herd = W < 700 ? [[0.215, 0.62, 0.52, 1], [0.525, 0.56, 0.44, -1]] : [[0.185, 0.64, 0.6, 1], [0.375, 0.615, 0.5, -1], [0.515, 0.645, 0.62, 1], [0.667, 0.61, 0.5, -1]]; herd.forEach(([x, y, s, d], i) => cow(c, x * W, y * H, s * k * 1.25, d, clamp(heard * 1.3 - i * 0.1), [[-16 + i * 5, -38, 12], [14 - i * 3, -28, 9], [24, -42, 6]], t));
      // The makers stand behind their parts; the first one blows.
      const p = at(), out = phase === 'gap' ? since : -1, blows = phase === 'blow' || phase === 'toot', M = (i) => mid(i + 0.5);
      TEAM.forEach((e, i) => { if (!i) return; const m = M(i), own = phase === 'parts' ? Math.sin(clamp((since - i * 0.2) / 0.25) * Math.PI) : 0, bell = i === 5 ? 0.62 : 0; maker(c, e, m.x - bell * 60 * k, m.y - m.r - 17 * k - own * 5 * k, 1.02 * k, { look: phase === 'gap' ? Math.sign(3.5 - i) : phase === 'blow' ? clamp(p - i, -1, 1) : 0, hat: i === GAP && out > 0 ? clamp(out / 1.1) : 0, ears: phase === 'toot' && i > 3 && since < 3.4 ? 1 : 0 }); });
      const first = mid(0); maker(c, 'claude', first.x - 30 * k, first.y + 8 * k, 1.12 * k, { puff: blows ? 1 : phase === 'gap' ? Math.max(0, 1 - since * 1.4) : 0, look: 1 });
      oval(c, W * 0.52, H * 0.885, W * 0.44, 9 * k, C.shade);
      // The tube, part by part. The fifth is a little too wide until it is mended.
      const wide = (mended ? 1 - ease(phase === 'mend' ? since / 0.6 : 1) : 1) * 12 * k;
      TEAM.forEach((e, i) => {
        const top = [], low = [], lift = phase === 'parts' ? Math.sin(clamp((since - i * 0.2) / 0.25) * Math.PI) : 0; for (let j = 0; j <= 14; j++) { const u = i + j / 14, a = mid(u), b = mid(u + 0.02), n = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2, swell = p >= 0 && p < 6.6 ? Math.exp(-(((u - p) / 0.17) ** 2)) * 15 * k : 0, r = a.r + swell + (i === GAP ? wide * (1 - (j / 14) * 0.5) : 0) + lift * 4 * k; top.push([a.x - Math.cos(n) * r, a.y - Math.sin(n) * r]); low.push([a.x + Math.cos(n) * r, a.y + Math.sin(n) * r]); }
        c.fillStyle = SHELL[e]; c.beginPath(); top.forEach((q) => c.lineTo(...q)); [...low].reverse().forEach((q) => c.lineTo(...q)); c.fill(); c.save(); c.clip(); c.strokeStyle = 'rgba(255,255,255,.26)'; c.lineWidth = 5 * k; c.beginPath(); top.forEach(([x, y], j) => c.lineTo(x, y + mid(i + j / 14).r * 0.42)); c.stroke(); c.restore();
        const ring = (q, w, wide = 0) => { const a = [lerp(top[q][0], low[q][0], -0.06 - wide), lerp(top[q][1], low[q][1], -0.06 - wide)], b = [lerp(top[q][0], low[q][0], 1.06 + wide), lerp(top[q][1], low[q][1], 1.06 + wide)]; line(c, w, '#f1dcb2', a, b); }; if (i) ring(0, 5 * k); if (i === 5) { const a = top[14], b = low[14], m = mid(6); oval(c, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.hypot(a[0] - b[0], a[1] - b[1]) / 2, 9 * k, '#3a2414', Math.atan2(b[1] - a[1], b[0] - a[0])); }
      });
      const J = mid(GAP); if (phase === 'gap' || (phase === 'mend' && since < 0.3)) { const r = J.r + 12 * k; c.fillStyle = '#1c120b'; c.beginPath(); c.moveTo(J.x - 2, J.y - r); c.lineTo(J.x + 5 * k, J.y - r); c.lineTo(J.x + 5 * k, J.y + r); c.lineTo(J.x - 2, J.y + r); c.fill(); }
      if (phase === 'gap') for (let i = 0; i < 26; i++) { const q = STILL ? hash(i, 5) : (since * 1.25 + hash(i, 5)) % 1, a = -Math.PI / 2 + (hash(i, 6) - 0.5) * 1.1, d = q * (118 + hash(i, 7) * 60) * k, v = Math.max(0, 1 - q) * (STILL ? 1 : clamp(1.6 - since * 0.32, 0.35, 1)); c.globalAlpha = v * 0.8; oval(c, J.x + Math.cos(a) * d + 2 * k, J.y - J.r + Math.sin(a) * d, (5 + q * 17) * k, (5 + q * 14) * k, '#ffffff'); } c.globalAlpha = 1;
      if (phase === 'mend') for (let i = 0; i < 8; i++) { const q = clamp(since / 0.7), a = (i / 8) * TAU; c.globalAlpha = 1 - q; line(c, 3 * k, '#ffe08a', [J.x + Math.cos(a) * (26 + q * 34) * k, J.y + Math.sin(a) * (26 + q * 34) * k], [J.x + Math.cos(a) * (34 + q * 46) * k, J.y + Math.sin(a) * (34 + q * 46) * k]); } c.globalAlpha = 1;
      const E = mid(6); if (phase === 'toot') for (let i = 0; i < 4; i++) { const q = (since * 0.8 + i / 4) % 1; if (since > 3.6) break; c.globalAlpha = (1 - q) * 0.75; c.strokeStyle = '#fff'; c.lineWidth = 5 * k; c.beginPath(); c.arc(E.x - 6 * k, E.y, (46 + q * 190) * k, Math.PI * 1.08, Math.PI * 1.62); c.stroke(); } c.globalAlpha = 1;
      ticks.forEach((n, i) => { const m = i ? M(i) : { ...first, x: first.x - 30 * k, y: first.y + 8 * k, r: 10 * k }, on = phase === 'parts' ? clamp((since - i * 0.2 - 0.1) * 6) : 1; place(n, m.x - (i === 5 ? 37 * k : 0), m.y - m.r - (i ? 112 : 90) * k, on); });
      place(gapTag, J.x, J.y + J.r + 56 * k, phase === 'gap' ? clamp(since * 4) : 0); place(pff, J.x - 70 * k, J.y - 132 * k - (STILL ? 0 : Math.sin(t * 30) * 1.5), phase === 'gap' && (STILL || since < 2.6) ? 1 : 0); place(toot, E.x - 270 * k, E.y - 66 * k + (STILL ? 0 : Math.sin(t * 34) * 1.6), phase === 'toot' && since < 3.4 ? 1 : 0);
    } };
  key.onclick = () => { held = true; go(phase === 'gap' ? 'mend' : phase === 'toot' ? 'parts' : phase === 'parts' ? 'blow' : phase); if (STILL) { if (phase === 'mend') { go('toot'); since = 1.5; mended = true; } else if (phase === 'parts') { go('gap'); since = 1; mended = false; } } scene.redraw(); };
  if (!STILL) go('parts'); return run(scene);
}
