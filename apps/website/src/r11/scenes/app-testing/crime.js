// The scene of the crime. A button lies on the floor in chalk, a numbered marker stands at every step that led there, and across the whole
// screen runs the tape everybody knows from such places, only that it says what matters here. Press a marker to see what happened.
import { STILL, clamp, ease, lerp, run } from '../scene.js';
import { box, disc, line, logos, oval, patience, plate, poly, robot, sayHTML, speak, words } from '../providers/parts.js';
import { card } from './parts.js';

const STEPS = [['0:15', 'Chose march.csv.', 'The file has 42 rows.'], ['1:01', '42 rows were added.', 'So far, everything is right.'], ['1:44', 'Imported march.csv again.', 'As somebody does who isn’t sure it worked.'], ['2:18', 'Expected: still 42 rows.', 'Got: 84. Every row was added a second time.'], ['2:26', 'Reloaded the page.', 'They are still there, so it isn’t only the screen.']], FIRST = 3;
const says = ([at, what, more]) => `<b>${at} ${what}</b> ${more}`;
export const html = `<div class="at-c"><canvas aria-hidden="true"></canvas><div role="group" aria-label="What happened, step by step">${STEPS.map((s, i) => `<button type="button" aria-pressed="${i === FIRST}" aria-label="Step ${i + 1}, ${s[0]}"><span>${s[0]}</span></button>`).join('')}</div>${sayHTML(STEPS.map(says), FIRST, 'at-say')}</div>`;

export function mount(host) {
  const el = host.querySelector('.at-c'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('p span'), quiet = patience(8);
  let W, H, k, wide = 1, small, back, faces, spots = [], at = FIRST, since = 1, flash = 9, cx, cy;
  const go = (i) => { at = i; since = 0; flash = 0; keys.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i))); speak(text, says(STEPS[i])); };
  keys.forEach((b, i) => { b.onclick = () => { go(i); quiet.wait(text); scene.redraw(); }; });
  function build(c) {
    box(c, 0, 0, W, H, '#332d58'); const wall = 96 * k; box(c, 0, 0, W, wall, '#241f42'); box(c, 0, wall - 10 * k, W, 10 * k, '#4a427a'); c.strokeStyle = 'rgba(255,255,255,.055)'; c.lineWidth = 2; for (let i = -12; i <= 12; i++) { c.beginPath(); c.moveTo(cx + i * 90 * k, wall); c.lineTo(cx + i * 230 * k, H); c.stroke(); } for (const y of [0.12, 0.3, 0.54, 0.84]) { c.beginPath(); c.moveTo(0, lerp(wall, H, y)); c.lineTo(W, lerp(wall, H, y)); c.stroke(); }
    // A pool of light over the outline.
    const g = c.createRadialGradient(cx, cy, 20, cx, cy, (small ? 230 : 520) * k); g.addColorStop(0, 'rgba(255,240,200,.3)'); g.addColorStop(1, 'rgba(255,240,200,0)'); c.fillStyle = g; c.save(); c.translate(0, cy * 0.42); c.scale(1, 0.58); c.fillRect(0, 0, W, H * 2); c.restore();
    // The victim, in chalk: a button with arms and legs.
    c.save(); c.translate(cx, cy); c.scale(k * (small ? 0.8 : 1.12), k * (small ? 0.62 : 0.84)); c.rotate(-0.07); c.strokeStyle = '#fffaf0'; c.lineWidth = 8; c.lineCap = c.lineJoin = 'round'; c.beginPath(); c.moveTo(-104, -46); c.lineTo(-24, -46); c.lineTo(-44, -96); c.quadraticCurveTo(-46, -124, -20, -118); c.quadraticCurveTo(4, -110, 8, -46); c.lineTo(104, -46); c.quadraticCurveTo(128, -46, 128, -24); c.lineTo(188, -54); c.quadraticCurveTo(212, -58, 206, -34); c.lineTo(128, 10); c.lineTo(128, 24); c.quadraticCurveTo(128, 46, 104, 46); c.lineTo(78, 46); c.lineTo(112, 104); c.quadraticCurveTo(116, 128, 90, 120); c.lineTo(38, 46); c.lineTo(-30, 46); c.lineTo(-54, 112); c.quadraticCurveTo(-70, 130, -86, 110); c.lineTo(-74, 46); c.lineTo(-104, 46); c.quadraticCurveTo(-128, 46, -128, 24); c.lineTo(-128, 14); c.lineTo(-196, 40); c.quadraticCurveTo(-218, 36, -206, 16); c.lineTo(-128, -24); c.quadraticCurveTo(-128, -46, -104, -46); c.closePath(); c.stroke(); c.globalAlpha = 0.85; words(c, 'Import', 0, 2, 52, '#fffaf0', { weight: 600 }); c.restore();
    // Two copies of the same file: the evidence.
    const f = (x, y, a) => { c.save(); c.translate(x, y); c.rotate(a); c.scale(k, k * 0.8); box(c, -30, -38, 60, 76, '#fffaf0', 5); for (let r = 0; r < 5; r++) for (let q = 0; q < 3; q++) box(c, -23 + q * 16, -10 + r * 9, 13, 5, '#b9c3d6', 1); words(c, 'march.csv', 0, -25, 11, '#2a2d3a', { weight: 700 }); c.restore(); }; if (W > 1000) { f(cx + 300 * k, cy + 74 * k, 0.18); f(cx + 366 * k, cy + 92 * k, 0.34); }
  }
  /** The tape: yellow, black at its edges, from side to side. It sags and shivers a little. */
  function tape(c, y0, y1, h, t, n) {
    const words1 = 'DO NOT MERGE', sag = (x) => lerp(y0, y1, x / W) + Math.sin((x / W) * Math.PI) * 24 * k + Math.sin(t * 1.3 + x / 300 + n) * 2 * k; c.beginPath(); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, sag(x)); for (let x = W + 20; x >= 0; x -= 20) c.lineTo(x, sag(x) + h); c.closePath(); c.fillStyle = '#ffce3a'; c.fill(); c.fillStyle = 'rgba(120,70,0,.18)'; const step = 268 * k;
    for (let x = -60 * k + n * 90 * k; x < W + step; x += step) { const s = Math.atan2(sag(x + 20) - sag(x - 20), 40); c.save(); c.translate(x, sag(x) + h / 2); c.rotate(s); c.font = `800 ${h * 0.56}px Inter`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#1c1720'; c.fillText(words1, 0, 1); poly(c, [[118 * k, -h * 0.28], [132 * k, -h * 0.28], [122 * k, h * 0.28], [108 * k, h * 0.28]], '#1c1720'); poly(c, [[140 * k, -h * 0.28], [154 * k, -h * 0.28], [144 * k, h * 0.28], [130 * k, h * 0.28]], '#1c1720'); c.restore(); }
  }
  const scene = {
    el, canvas, still: 2, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 820; k = small ? 0.7 : clamp(W / 1700, 0.76, 1.02); cx = W / 2; wide = Math.min(1, (W / 2 - 46) / (560 * k)); cy = H * (small ? 0.5 : 0.5); faces = await logos(50 * dpr); back = plate(W, H, dpr, build);
      spots = small ? [[0.14, 0.7], [0.34, 0.8], [0.56, 0.76], [0.77, 0.8], [0.9, 0.62]].map(([a, b]) => [W * a, H * b]) : [[-560, 76], [-330, 104], [-86, 142], [190, 146], [520, 118]].map(([a, b]) => [cx + a * k * wide, cy + b * k]);
      keys.forEach((b, i) => { const [x, y] = spots[i]; Object.assign(b.style, { left: `${x - 34}px`, top: `${y - 70 * k}px`, width: '68px', height: `${70 * k + 30}px` }); });
    },
    frame(c, t, dt) {
      since += dt; flash += dt; const calm = quiet.over(dt); if (!STILL && calm && since > 2.7) go((at + 1) % 5); c.drawImage(back, 0, 0, W, H); tape(c, 40 * k, 74 * k, 34 * k, t, 0);
      const s = (small ? 104 : 158) * k, l = small ? 40 : Math.max(62 * k, cx - 700 * k), r = small ? W - 44 : Math.min(W - 60 * k, cx + 640 * k), gy = cy + (small ? -10 : 6) * k, [mx, my] = spots[at];
      // One writes down, one takes the pictures.
      const coat = (x, y) => { poly(c, [[x - s * 0.27, y - s * 0.44], [x + s * 0.27, y - s * 0.44], [x + s * 0.32, y - s * 0.06], [x - s * 0.32, y - s * 0.06]], 'rgba(255,250,240,.94)'); line(c, [[x, y - s * 0.44], [x, y - s * 0.08]], '#cfc7b4', 2); }; robot(c, 'claude', l, gy, s, faces, { legs: true, lean: Math.sin(t * 2) * 0.02, arms: [[l - s * 0.1, gy - s * 0.3], [l + s * 0.38, gy - s * (0.34 + 0.03 * Math.sin(t * 12))]] }); coat(l, gy); box(c, l + s * 0.12, gy - s * 0.42, s * 0.24, s * 0.3, '#ffd873', 3); for (let q = 0; q < 3; q++) line(c, [[l + s * 0.16, gy - s * (0.35 - q * 0.07)], [l + s * 0.31, gy - s * (0.35 - q * 0.07)]], '#8a6a1a', 2);
      robot(c, 'codex', r, gy, s, faces, { legs: true, lean: -0.05, arms: [[r - s * 0.42, gy - s * 0.5], [r - s * 0.2, gy - s * 0.46]] }); coat(r, gy); box(c, r - s * 0.62, gy - s * 0.66, s * 0.36, s * 0.25, '#1c1b26', 6); disc(c, r - s * 0.6, gy - s * 0.53, s * 0.1, '#6f7ba0'); disc(c, r - s * 0.6, gy - s * 0.53, s * 0.055, '#c8d6f5'); box(c, r - s * 0.44, gy - s * 0.73, s * 0.12, s * 0.08, '#fffaf0', 2);
      if (flash < 0.42 && !STILL) { const f = 1 - flash / 0.42; c.fillStyle = `rgba(255,255,255,${(f * 0.2).toFixed(3)})`; c.fillRect(0, 0, W, H); poly(c, [[r - s * 0.38, gy - s * 0.69], [mx - 60 * k, my - 60 * k], [mx + 60 * k, my + 10 * k]], `rgba(255,255,240,${(f * 0.6).toFixed(3)})`); }
      // The markers, one for each step.
      spots.forEach(([x, y], i) => { const on = i === at, hop = on ? Math.abs(Math.sin(clamp(since / 0.4) * Math.PI)) * 12 * k : 0, u = (small ? 0.94 : 1.1) * k * (on ? 1.12 : 1); oval(c, x, y + 1, 30 * u, 6 * u, 'rgba(0,0,0,.28)'); poly(c, [[x + 8 * u, y - 58 * u - hop], [x + 22 * u, y - 56 * u - hop], [x + 36 * u, y - hop], [x + 24 * u, y - hop]], '#b9861a'); poly(c, [[x - 15 * u, y - 58 * u - hop], [x + 15 * u, y - 58 * u - hop], [x + 27 * u, y - hop], [x - 27 * u, y - hop]], on ? '#ffe27a' : '#ffce3a'); words(c, String(i + 1), x, y - 27 * u - hop, 33 * u, '#1c1720', { weight: 800 }); });
      if (at === 3 || at === 1) { const p = STILL ? 1 : ease((since - 0.25) / 0.3); if (p > 0.05) { c.globalAlpha = p; card(c, at === 3 ? '84 rows' : '42 rows', mx, my - (112 + p * 8) * k, 24 * k, { fill: at === 3 ? '#e0523f' : '#2f9e64', ink: '#fff', round: 9 }); c.globalAlpha = 1; } }
      tape(c, H - 66 * k, H - 44 * k, 34 * k, t + 2, 1);
    },
  };
  return run(scene);
}
