// Thirty days of one number, drawn by a snail. As long as everything is as usual it stays in its bed; on Tuesday it leaves, and a bell
// rings. Choose how wide the bed is and you see how often you would have been told, before you switch anything on.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, hash, isDark, press, run } from '../scene.js';

const DAYS = 31, BED = [1.36, 0.66, 0.29], NAMES = ['Calm', 'Normal', 'Sensitive'], TUESDAY = 25, SWEEP = 3.2, REST = 6;
/** How far each day is from usual: small things all the time, a little hiccup twice, and the drop that counts. */
const PATH = Array.from({ length: DAYS }, (_, i) => (hash(i, 14) - 0.5) * 0.34 + (i === 8 ? -0.42 : i === 17 ? 0.4 : 0) + (i >= TUESDAY ? Math.min(1, 0.72 + (i - TUESDAY) * 0.09) : 0));
const out = (b) => PATH.reduce((days, v, i) => (Math.abs(v) > BED[b] && !(i && Math.abs(PATH[i - 1]) > BED[b]) ? [...days, i] : days), []);
const SAYS = ['<b>Not once</b> in the last 30 days. Calm tells you less often.', '<b>Once in the last 30 days,</b> on Tuesday, when checkout conversion fell to 3.6%.', '<b>Three times,</b> and two of them were nothing. Then Normal is right for you.'];

export const html = `<div class="sn"><canvas aria-hidden="true"></canvas><div class="sn__k" role="group" aria-label="How soon you want to be told">${NAMES.map((n, i) => `<button type="button" aria-pressed="${i === 1}">${n}</button>`).join('')}</div><p class="sn__s ed-reserve"><span aria-live="polite">${SAYS[1]}</span>${reserveHTML(SAYS)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sn'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.sn__s span'); let W, H, P, k, mid, amp, x0, step, bed = 1, wide = BED[1], from = 0, now = 0, back;
  const at = (d) => { const i = clamp(Math.floor(d), 0, DAYS - 2), q = clamp(d - i), e = q * q * (3 - 2 * q); return [x0 + d * step, mid + (PATH[i] + (PATH[i + 1] - PATH[i]) * e) * amp]; };
  function snail(c, x, y, turn, t) {
    c.save(); c.translate(x, y); c.rotate(turn); const s = 1.05 * k, pull = Math.sin(t * 5) * 2; c.fillStyle = P.body; c.beginPath(); c.moveTo(-34 * s, 3 * s); c.quadraticCurveTo(-20 * s, -9 * s, 0, -9 * s); c.quadraticCurveTo(20 * s, -9 * s, 25 * s, -22 * s); c.bezierCurveTo(29 * s, -33 * s, 45 * s, -28 * s, (43 + pull * 0.4) * s, -13 * s); c.quadraticCurveTo((42 + pull * 0.4) * s, 3 * s, 26 * s, 4 * s); c.closePath(); c.fill();
    c.strokeStyle = P.body; c.lineWidth = 3.4 * s; c.lineCap = 'round'; [[34, 41], [39, 51]].forEach(([a, b], i) => { const w = Math.sin(t * 2.2 + i) * 3; c.beginPath(); c.moveTo(a * s, -24 * s); c.lineTo((b + w) * s, -43 * s); c.stroke(); c.fillStyle = '#fff'; c.beginPath(); c.arc((b + w) * s, -45 * s, 4.6 * s, 0, TAU); c.fill(); c.fillStyle = '#1d1512'; c.beginPath(); c.arc((b + w + 1.4) * s, -45 * s, 2.3 * s, 0, TAU); c.fill(); }); c.strokeStyle = '#5d2f28'; c.lineWidth = 2 * s; c.beginPath(); c.arc(37 * s, -13 * s, 4.6 * s, 0.2, 1.7); c.stroke();
    c.fillStyle = P.shell[0]; c.beginPath(); c.arc(-6 * s, -24 * s, 22 * s, 0, TAU); c.fill(); c.strokeStyle = P.shell[1]; c.lineWidth = 5 * s; c.beginPath(); for (let a = 0; a < 11; a += 0.25) { const r = (19 - a * 1.65) * s; c.lineTo(-6 * s + Math.cos(a + 1.2) * r, -24 * s + Math.sin(a + 1.2) * r); } c.stroke(); c.restore();
  }
  function bell(c, x, y, ring, t) { const q = ring > 0 ? Math.sin(t * 34) * 0.4 * ring : 0; c.strokeStyle = P.post; c.lineWidth = 5 * k; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, y); c.lineTo(x, y - 62 * k); c.lineTo(x + 22 * k, y - 62 * k); c.stroke(); c.save(); c.translate(x + 22 * k, y - 60 * k); c.rotate(q); c.fillStyle = '#f4b933'; c.beginPath(); c.moveTo(-4 * k, 0); c.bezierCurveTo(-15 * k, 4 * k, -10 * k, 20 * k, -17 * k, 27 * k); c.lineTo(17 * k, 27 * k); c.bezierCurveTo(10 * k, 20 * k, 15 * k, 4 * k, 4 * k, 0); c.fill(); c.fillStyle = '#c98a1e'; c.fillRect(-18 * k, 25 * k, 36 * k, 4 * k); c.beginPath(); c.arc(-q * 9 * k, 32 * k, 4.4 * k, 0, TAU); c.fill(); c.restore(); if (ring > 0.1) { c.strokeStyle = P.ring; c.lineWidth = 3 * k; [1, 2].forEach((r) => { c.globalAlpha = ring / r; [-1, 1].forEach((d) => { c.beginPath(); c.arc(x + 22 * k, y - 44 * k, (20 + r * 10) * k, d > 0 ? -0.5 : Math.PI - 0.5, d > 0 ? 0.5 : Math.PI + 0.5); c.stroke(); }); }); c.globalAlpha = 1; } }
  const flower = (c, x, y, s, i) => { c.strokeStyle = P.stem; c.lineWidth = 2.4 * s; c.beginPath(); c.moveTo(x, y); c.lineTo(x + 1, y - 15 * s); c.stroke(); const hue = ['#ffffff', '#ffd45e', '#ff8fa0', '#c9a7ff'][i % 4]; c.fillStyle = hue; for (let j = 0; j < 5; j++) { const a = (j / 5) * TAU + i; c.beginPath(); c.arc(x + 1 + Math.cos(a) * 4.6 * s, y - 18 * s + Math.sin(a) * 4.6 * s, 3.5 * s, 0, TAU); c.fill(); } c.fillStyle = i % 4 === 1 ? '#c9682a' : '#f5b93a'; c.beginPath(); c.arc(x + 1, y - 18 * s, 2.9 * s, 0, TAU); c.fill(); };
  const scene = {
    el, canvas, still: SWEEP + 1, threshold: 0.2,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.76 : clamp(W / 1450, 0.9, 1.1); mid = H * 0.44; amp = (phone ? 84 : 98) * k; x0 = -20; step = (W - (phone ? 46 : 120) - x0) / (DAYS - 1);
      P = isDark() ? { soil: '#4b3020', soil2: '#5a3b28', stone: ['#8c8a83', '#75736d', '#9b988f'], blade: '#245236', trail: 'rgba(232,244,255,.86)', glow: 'rgba(190,220,255,.2)', body: '#d9a77c', shell: ['#c9593c', '#f0a26e'], post: '#c9a477', ring: '#ffe08a', stem: '#5ea56b', leaf: ['#5fae62', '#7cc476'], ink: '#fff' } : { soil: '#a8754b', soil2: '#bb875a', stone: ['#e3dfd6', '#cdc8bd', '#f1eee6'], blade: '#56a05e', trail: 'rgba(255,255,255,.94)', glow: 'rgba(255,255,255,.34)', body: '#f0c39a', shell: ['#d8593a', '#ffb27a'], post: '#6d4a2c', ring: '#fff3b8', stem: '#2f7a42', leaf: ['#4d9a52', '#6fb96c'], ink: '#0f3018' };
      back = document.createElement('canvas'); back.width = canvas.width; back.height = canvas.height; const c = back.getContext('2d'); c.scale(canvas.width / W, canvas.width / W); c.strokeStyle = P.blade; c.lineWidth = 2.4; c.lineCap = 'round'; for (let i = 0; i < (W * H) / 2600; i++) { const x = hash(i, 1) * W, y = hash(i, 2) * H; c.beginPath(); c.moveTo(x, y); c.lineTo(x - 3, y - 8); c.moveTo(x + 3, y); c.lineTo(x + 5, y - 9); c.stroke(); }
      for (let i = 0; i < W / 44; i++) flower(c, hash(i, 6) * W, i % 2 ? 42 + hash(i, 7) * 22 * k : H - 14 - hash(i, 7) * 60 * k, (0.9 + hash(i, 8) * 0.5) * k, i);
    },
    frame(c, t, dt) {
      now = t; const u = (t - from) % (SWEEP + REST), day = STILL ? DAYS - 1 : clamp(u / SWEEP) * (DAYS - 1); wide += (BED[bed] - wide) * (STILL ? 1 : Math.min(1, dt * 8)); const half = wide * amp; c.drawImage(back, 0, 0, W, H);
      const edge = (side, x) => mid + side * half + Math.sin(x * 0.012 + side) * 3; c.fillStyle = P.soil; c.beginPath(); for (let x = -10; x <= W + 20; x += 20) c.lineTo(x, edge(-1, x)); for (let x = W + 20; x >= -10; x -= 20) c.lineTo(x, edge(1, x)); c.fill(); c.fillStyle = P.soil2; for (let i = 0; i < W / 16; i++) { const y = (hash(i, 22) - 0.5) * 1.7 * half; c.beginPath(); c.ellipse(hash(i, 21) * W, mid + y, 7, 2.4, 0, 0, TAU); c.fill(); }
      [-1, 1].forEach((side) => { for (let i = 0, x = 4; x < W + 20; i++) { const r = (8 + hash(i, 30 + side) * 5) * k; c.fillStyle = P.stone[i % 3]; c.beginPath(); c.ellipse(x, edge(side, x), r, r * 0.68, 0, 0, TAU); c.fill(); x += r * 1.9; } });
      out(bed).forEach((d) => { const [bx, by] = at(d), low = by > mid, since = STILL ? 0 : u - (d / (DAYS - 1)) * SWEEP; bell(c, bx - 11 * k, low ? by + 86 * k : by - 26 * k, since > 0 && since < 1.6 ? 1 - since / 1.6 : 0, t); });
      c.lineJoin = c.lineCap = 'round'; const trail = () => { c.beginPath(); for (let d = 0; d <= day; d += 0.2) c.lineTo(...at(d)); c.lineTo(...at(day)); c.stroke(); }; c.strokeStyle = P.glow; c.lineWidth = 15 * k; trail(); c.strokeStyle = P.trail; c.lineWidth = 6 * k; trail();
      const [x, y] = at(day), [px, py] = at(Math.max(0, day - 0.4)); snail(c, x, y, clamp(Math.atan2(y - py, x - px || 1), -0.5, 0.5), STILL ? 0 : t);
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { bed = i; press(keys, i); says.innerHTML = SAYS[i]; if (STILL) scene.redraw(); else if ((now - from) % (SWEEP + REST) > SWEEP) from = now; }; });
  return run(scene);
}
