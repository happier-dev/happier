// A cable railway: you on the mountain, your lead half way, the crews in the valley. Cabins with a brief go down, cabins with finished
// work come up, all day.
import { STILL, TAU, clamp, hash, isDark, lerp, run } from '../scene.js';
import { PAINT, logos } from './crowd.js';

const DOWN = ['The goal, and its part of it', 'The computer, folder and branch', 'What to check before it’s done', 'When to stop and ask'];
const UP = ['What changed, with the pull request', 'The checks and what they showed', 'A question it couldn’t settle', 'One report instead of ten'];
/** How far the rope up runs above the rope down. */
const gap = 74, CREW = ['claude', 'codex', 'antigravity', 'opencode'], STOPS = ['You', 'Your lead', 'The crews'];
const list = (name, items) => `<div><h3>${name}</h3><ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul></div>`;
export const html = `<div class="sw-cb"><canvas aria-hidden="true"></canvas>${STOPS.map((s) => `<b class="sw-cb__s">${s}</b>`).join('')}<div class="sw-cb__l">${list('Down goes a brief', DOWN)}${list('Up comes the result', UP)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-cb'), canvas = el.querySelector('canvas'), stops = [...el.querySelectorAll('.sw-cb__s')], tags = [...el.querySelectorAll('li')]; let W, H, k, tall, at, marks, land, dark;
  /** The rope: from stop to stop, hanging a little in between. `s` runs from you (0) to the crews (1). */
  const rope = (s) => { const i = s < 0.5 ? 0 : 1, u = (s - i * 0.5) * 2, [a, b] = [at[i], at[i + 1]]; return [lerp(a[0], b[0], u), lerp(a[1], b[1], u) + Math.sin(u * Math.PI) * (tall ? 14 : 24)]; };
  function hut(c, x, y, w, h, wall, roof) { c.fillStyle = wall; c.fillRect(x - w / 2, y - h, w, h); c.fillStyle = roof; c.beginPath(); c.moveTo(x - w / 2 - 7, y - h); c.lineTo(x, y - h - w * 0.42); c.lineTo(x + w / 2 + 7, y - h); c.fill(); }
  function scenery(dpr) {
    land = document.createElement('canvas'); land.width = W * dpr; land.height = H * dpr; const c = land.getContext('2d'); c.scale(dpr, dpr); const tones = dark ? ['#1b2440', '#22304d', '#2a3d5a'] : ['#c4d5e8', '#a9c3d9', '#8fb3c4'];
    const ridge = (f, fill) => { c.fillStyle = fill; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 8; x += 8) c.lineTo(x, f(x)); c.lineTo(W, H); c.fill(); };
    ridge((x) => H * 0.36 + Math.sin(x * 0.0052 + 1) * H * 0.13 + Math.abs(((x * 0.0061) % 2) - 1) * H * 0.2, tones[0]); ridge((x) => H * 0.55 + Math.sin(x * 0.0043 + 3) * H * 0.09 + Math.abs(((x * 0.0083 + 0.6) % 2) - 1) * H * 0.14, tones[1]);
    // The slope in front carries the three stops.
    const m = tall ? 0.3 : k, slope = (x) => { const p = [[0, at[0][1] + 34 * k], [at[0][0] + 60 * m, at[0][1] + 44 * k], [at[1][0] - 190 * m, at[1][1] + 104 * k], [at[1][0] + 70 * m, at[1][1] + 78 * k], [at[2][0] - 210 * m, at[2][1] + 92 * k], [W + 20, at[2][1] + 70 * k]]; let i = 0; while (i < p.length - 2 && x > p[i + 1][0]) i++; const u = clamp((x - p[i][0]) / (p[i + 1][0] - p[i][0])), v = u * u * (3 - 2 * u); return lerp(p[i][1], p[i + 1][1], v) + Math.sin(x * 0.021) * 3; };
    ridge(slope, tones[2]); c.fillStyle = dark ? '#203049' : '#7ea5b6'; for (let i = 0; i < W / 9; i++) { const x = hash(i, 2) * W; if (Math.min(...at.map((p) => Math.abs(p[0] - x))) < 112 * k) continue; const y = slope(x) + 4 + hash(i, 3) ** 1.6 * H * 0.42, h = 14 + hash(i, 4) * 16; c.beginPath(); c.moveTo(x - h * 0.3, y); c.lineTo(x, y - h); c.lineTo(x + h * 0.3, y); c.fill(); }
    const wall = dark ? '#e9dcc6' : '#fffaf0', roof = '#b9533a', lit = '#ffd27a'; const [a, b, d] = at;
    for (const [p, tint] of [[a, roof], [b, '#3f6fb0']]) { const x = p[0] - 52 * k, y = slope(x) + 6; hut(c, x, y, 60 * k, 32 * k, wall, tint); c.fillStyle = lit; for (const s of [-1, 1]) c.fillRect(x + s * 14 * k - 5 * k, y - 22 * k, 10 * k, 10 * k); }
    for (let i = 0; i < (tall ? 5 : 15); i++) { const x = d[0] + (i - (tall ? 1.4 : 4.4)) * 35 * k, y = slope(x) + 10 + (i % 3) * 15, w = (26 + (i % 3) * 5) * k; hut(c, x, y, w, 20 * k, wall, [roof, '#3f6fb0', '#8a6f4e'][i % 3]); c.fillStyle = lit; c.fillRect(x - 4 * k, y - 13 * k, 8 * k, 8 * k); }
    c.strokeStyle = dark ? '#8f9bb3' : '#5a6b80'; c.lineWidth = 4; for (const p of at) { c.beginPath(); c.moveTo(p[0], slope(p[0]) + 4); c.lineTo(p[0], p[1] - gap * k - 6); for (const y of [p[1], p[1] - gap * k]) { c.moveTo(p[0] - 13 * k, y); c.lineTo(p[0] + 13 * k, y); } c.stroke(); }
  }
  const scene = { el, canvas, still: 6, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      W = w; H = h; tall = phone; dark = isDark(); k = phone ? 0.78 : clamp(W / 1500, 0.84, 1.06); const side = Math.max(phone ? 76 : 96, (W - 1240) / 2 + 60); at = [[side, H * 0.27], [W * 0.5, H * 0.49], [W - side - (phone ? 26 : 60), H * 0.73]];
      marks = await logos(CREW, 40 * dpr, (e) => PAINT[e]); scenery(dpr); stops.forEach((n, i) => { n.style.transform = `translate(${(at[i][0] + (i > 1 ? (phone ? 22 : 66) : -52) * k).toFixed(0)}px, ${(at[i][1] + (i ? (i > 1 ? (phone ? 146 : 34) : 122) : 82) * k).toFixed(0)}px) translate(-50%, -50%)`; });
    },
    frame(c, t) {
      c.drawImage(land, 0, 0, W, H); const wire = dark ? 'rgba(220,228,245,.6)' : 'rgba(40,54,76,.55)'; c.strokeStyle = wire; c.lineWidth = 1.4; for (const off of [0, -gap * k]) { c.beginPath(); for (let i = 0; i <= 60; i++) { const [x, y] = rope(i / 60); if (i) c.lineTo(x, y + off); else c.moveTo(x, y + off); } c.stroke(); }
      for (let n = 0; n < 8; n++) {
        const up = n >= 4, i = n % 4, p = (t * 0.026 + i / 4 + (up ? 0.115 : 0)) % 1, s = up ? 1 - p : p, [x, y0] = rope(s), y = y0 - (up ? gap * k : 0), w = 46 * k, h = 38 * k, sway = STILL ? 0 : Math.sin(t * 1.3 + n) * 0.045, e = CREW[(i + (up ? 1 : 0)) % 4], o = clamp(s * 24) * clamp((1 - s) * 24);
        c.save(); c.globalAlpha = o; c.translate(x, y); c.rotate(sway); c.strokeStyle = wire; c.lineWidth = 2.4; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, 13 * k); c.stroke(); const top = 13 * k;
        c.fillStyle = up ? '#35a86f' : '#e8a33d'; c.beginPath(); c.roundRect(-w / 2, top, w, h, 9 * k); c.fill(); c.fillStyle = '#fffaf0'; c.beginPath(); c.roundRect(-w / 2 + 5 * k, top + 6 * k, w - 10 * k, h - 14 * k, 5 * k); c.fill(); c.drawImage(marks[e], -10 * k, top + 8.5 * k, 20 * k, 20 * k); c.restore();
        const tag = tags[n]; if (!tall) { tag.style.transform = `translate(${(x + (up ? 34 : -8)).toFixed(1)}px, ${(y + (up ? -13 : 60 * k)).toFixed(1)}px) translate(-50%, ${up ? '-100%' : '0'})`; tag.style.opacity = (o * (up ? 1 : clamp((Math.abs(x - at[1][0] + 52 * k) - 76) / 36))).toFixed(2); } else if (tag.style.transform) { tag.style.transform = ''; tag.style.opacity = ''; }
      }
      c.globalAlpha = 1; if (dark) { c.fillStyle = '#fff'; for (let i = 0; i < 40; i++) { c.globalAlpha = 0.25 + 0.3 * Math.sin(t * 0.9 + i * 2); if (c.globalAlpha > 0) c.fillRect(hash(i, 21) * W, hash(i, 22) * H * 0.26, 1.6, 1.6); } c.globalAlpha = 1; } else { c.fillStyle = '#fff8e2'; c.beginPath(); c.arc(W * 0.78, H * 0.16, 26, 0, TAU); c.fill(); }
    } };
  return run(scene);
}
