// A herd of elephants, one for each week of signups. This week is the calf at the end: it isn't small, it is young. Look at all of them at
// the same age, and it is the biggest.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, press, run } from '../scene.js';

const WEEKS = ['This week', 'Last week', '2 weeks ago', '3 weeks ago', '4 weeks ago', '5 weeks ago', '6 weeks ago'], GROWN = [0.42, 1, 0.95, 0.97, 0.9, 0.92, 0.86], YOUNG = [0.42, 0.388, 0.372, 0.38, 0.352, 0.362, 0.338];
const SAYS = ['<b>1,284 signups so far.</b> Next to a whole week, any young one looks small.', '<b>1,284, up 3.2%</b> on the same days last week. At this age, it’s the biggest of them all.'];

export const html = `<div class="el"><canvas aria-hidden="true"></canvas><div class="el__k" role="group" aria-label="How the weeks are compared">${['Whole weeks', 'The same days'].map((n, i) => `<button type="button" aria-pressed="${!i}">${n}</button>`).join('')}</div><p class="el__s ed-reserve"><span aria-live="polite">${SAYS[0]}</span>${reserveHTML(SAYS)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.el'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.el__s span'); let W, H, P, base, k, n, gap, same = 0, mix = 0, due = 3, now = 0, back;
  /** One elephant, `s` high at the shoulder, walking to the left. (x, y) is the ground under it. */
  function elephant(c, x, y, s, t, i, calf) {
    const u = s / 100, a = t * (calf ? 4.6 : 2.6) + i * 1.7, hue = P.skin[i % 2], dark = P.skin[2], bob = Math.sin(a * 2) * 1.2; c.save(); c.translate(x, y); c.scale(u, u); c.lineCap = 'round'; c.lineJoin = 'round';
    const leg = (lx, ph, fill) => { const q = STILL ? 0 : Math.sin(a + ph) * 9; c.strokeStyle = fill; c.lineWidth = 23; c.beginPath(); c.moveTo(lx, -46 + bob); c.lineTo(lx + q, -11); c.stroke(); c.fillStyle = P.nail; for (let j = 0; j < 3; j++) { c.beginPath(); c.arc(lx + q - 8 + j * 7, -2.4, 2.8, Math.PI, 0); c.fill(); } }; leg(-34, 0.4, dark); leg(38, 3.4, dark);
    c.strokeStyle = dark; c.lineWidth = 4; c.beginPath(); c.moveTo(66, -72 + bob); c.quadraticCurveTo(80, -58, 74 + Math.sin(a) * 5, -36); c.stroke(); c.lineWidth = 8; c.beginPath(); c.moveTo(74 + Math.sin(a) * 5, -36); c.lineTo(74 + Math.sin(a) * 6, -30); c.stroke();
    leg(-20, 3.5, hue); leg(52, 0.5, hue); c.fillStyle = hue; c.beginPath(); c.moveTo(-46, -62 + bob); c.bezierCurveTo(-48, -112 + bob, 8, -114 + bob, 34, -106 + bob); c.bezierCurveTo(66, -98 + bob, 74, -76 + bob, 66, -46 + bob); c.bezierCurveTo(50, -26 + bob, -34, -26 + bob, -46, -62 + bob); c.fill();
    const nod = Math.sin(a + 0.6) * 2.4, hx = -66, hy = -84 + bob + nod, reach = calf ? 1 : 0; c.beginPath(); c.ellipse(hx, hy, 29, 27, 0, 0, TAU); c.fill(); c.strokeStyle = hue; c.lineWidth = 17; c.beginPath(); c.moveTo(hx - 18, hy + 8); if (reach) { c.bezierCurveTo(hx - 38, hy + 32, hx - 46, hy + 26, hx - 62, hy + 2 + Math.sin(a) * 3); c.stroke(); } else { c.lineWidth = 16; c.bezierCurveTo(hx - 34, hy + 26, hx - 26 + Math.sin(a) * 4, hy + 50, hx - 32 + Math.sin(a) * 6, hy + 68); c.stroke(); c.strokeStyle = '#fbf4e6'; c.lineWidth = 6; c.beginPath(); c.moveTo(hx - 12, hy + 18); c.quadraticCurveTo(hx - 20, hy + 34, hx - 36, hy + 32); c.stroke(); }
    c.fillStyle = dark; c.beginPath(); const flap = Math.sin(a * 0.5) * 4; c.moveTo(hx + 10, hy - 24); c.bezierCurveTo(hx + 46 + flap, hy - 38, hx + 52 + flap, hy + 16, hx + 24, hy + 34); c.bezierCurveTo(hx + 6, hy + 24, hx + 4, hy - 6, hx + 10, hy - 24); c.fill(); c.fillStyle = '#1c1712'; c.beginPath(); c.arc(hx - 11, hy - 2, calf ? 4.4 : 3, 0, TAU); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(hx - 12, hy - 3.4, 1.2, 0, TAU); c.fill(); c.restore();
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.2,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.72 : clamp(W / 1500, 0.86, 1.08); base = H - 78; n = phone ? 3 : clamp(Math.floor(W / 244), 4, 7); gap = (W - (phone ? 10 : 60)) / (n - 0.35);
      P = isDark() ? { skin: ['#8b8796', '#7c7889', '#625f70'], nail: '#c9c3cf', sun: '#e2743a', hill: '#351a25', hill2: '#432328', ground: '#4d2a20', ink: '#ffe9d2', soft: 'rgba(255,233,210,.72)', tree: '#170b10', ring: 'rgba(255,214,120,.9)' } : { skin: ['#9d9aab', '#8f8c9f', '#767387'], nail: '#e6e1ea', sun: '#ff9a4d', hill: '#f0a07a', hill2: '#e88f66', ground: '#d67d4f', ink: '#3b170c', soft: 'rgba(59,23,12,.94)', tree: '#b35a3e', ring: '#fff3c9' };
      back = document.createElement('canvas'); back.width = canvas.width; back.height = canvas.height; const c = back.getContext('2d'); c.scale(canvas.width / W, canvas.width / W); c.fillStyle = P.sun; c.beginPath(); c.arc(W * 0.3, base - 96 * k, 104 * k, 0, TAU); c.fill(); [[P.hill, 62, 0.003, 1], [P.hill2, 30, 0.005, 3]].forEach(([fill, up, f, a]) => { c.fillStyle = fill; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, base - up * k + Math.sin(x * f + a) * 13 * k); c.lineTo(W, H); c.fill(); });
      [0.09, 0.46, 0.71, 0.95].forEach((q, i) => { const x = q * W, s = (0.8 + hash(i, 4) * 0.5) * k, y = base - 40 * k; c.strokeStyle = P.tree; c.lineWidth = 7 * s; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + 4 * s, y - 50 * s, x - 14 * s, y - 88 * s); c.moveTo(x + 1 * s, y - 40 * s); c.quadraticCurveTo(x + 12 * s, y - 64 * s, x + 32 * s, y - 86 * s); c.stroke(); c.fillStyle = P.tree; [[-20, -94, 46], [30, -92, 38], [4, -104, 40]].forEach(([dx, dy, r]) => { c.beginPath(); c.ellipse(x + dx * s, y + dy * s, r * s, 11 * s, 0, 0, TAU); c.fill(); }); }); c.fillStyle = P.ground; c.fillRect(0, base - 6 * k, W, H); c.fillStyle = 'rgba(0,0,0,.08)'; for (let i = 0; i < W / 46; i++) c.fillRect(hash(i, 1) * W, base + 4 + hash(i, 2) * 60, 14 + hash(i, 3) * 26, 3);
    },
    frame(c, t, dt) {
      now = t; if (!STILL && t > due) { due = t + 5; choose(1 - same); } mix += (same - mix) * (STILL ? 1 : Math.min(1, dt * 4.5)); c.drawImage(back, 0, 0, W, H); const full = Math.min(156 * k, gap * 0.76), e = ease(mix);
      for (let i = n - 1; i >= 0; i--) { const x = W - (small() ? 62 : 92) * k - i * gap + (i ? 0 : -4), s = full * (GROWN[i] + (YOUNG[i] - GROWN[i]) * e), young = !i || mix > 0.6; c.fillStyle = 'rgba(0,0,0,.16)'; c.beginPath(); c.ellipse(x, base + 6 * k, s * 0.72, s * 0.07, 0, 0, TAU); c.fill(); elephant(c, x, base + 6 * k, s, STILL ? 0 : t, i, young); c.textAlign = 'center'; c.fillStyle = i ? P.soft : P.ink; c.font = `${i ? 400 : 500} ${small() ? 13 : 15}px Inter, system-ui, sans-serif`; c.fillText(WEEKS[i], x, base + 44 * k + (small() ? 6 : 0)); }
      // The line this week reaches: how the others measure up at the same age.
      if (mix > 0.02) { const y = base + 6 * k - full * YOUNG[0] * 1.14; c.globalAlpha = e; c.strokeStyle = P.ring; c.lineWidth = 2; c.setLineDash([7, 8]); c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); c.setLineDash([]); c.globalAlpha = 1; }
    },
  };
  const small = () => W < 820; const choose = (i) => { same = i; press(keys, i); says.innerHTML = SAYS[i]; };
  keys.forEach((b, i) => { b.onclick = () => { due = now + 1e6; choose(i); if (STILL) scene.redraw(); }; });
  return run(scene);
}
