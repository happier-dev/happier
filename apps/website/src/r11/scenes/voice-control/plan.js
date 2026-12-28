// The bakery as a blueprint, and two pens. You circle where the second oven should stand, and Happier answers on the same drawing: what is in the
// way, how much room is left, and where it would fit. Press or circle any place in the room.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, press, run, typed } from '../scene.js';
import { keys, paintVoice } from '../voice/parts.js';
import { bar } from '../voice/shell.js';

/** The room is 1000 by 440. `at` is where the oven would stand; `marks` are what Happier draws, one after another. */
const SPOTS = [
  { name: 'By the back door', at: [168, 330], say: 'Not here. The back door opens right into it. There’s room at the wall on the right.', marks: [['arc', 70, 368, 104, -1.57, 0], ['no', 168, 330], ['arrow', 262, 300, 846, 262, 'Fits']] },
  { name: 'Under the window', at: [430, 92], say: 'It fits, but only 40 cm stay free in front of the table. Nobody gets past.', marks: [['size', 430, 138, 430, 186, '40 cm'], ['no', 430, 92]] },
  { name: 'In the middle', at: [640, 236], say: 'There’s no chimney there. The old one runs up this wall.', marks: [['arrow', 690, 214, 872, 126, 'Chimney'], ['ring', 906, 108]] },
  { name: 'At the wall', at: [900, 262], say: 'Yes. You have 1.40 m, and the chimney is right above it.', marks: [['size', 940, 200, 940, 326, '1.40 m'], ['yes', 900, 262]] },
];
const ASK = 'Does the second oven fit here?', T = { ring: 0.2, say: 1.1, mark: 1, each: 0.65, end: 7.4 };

export const html = `<div class="vpn"><canvas aria-hidden="true"></canvas>${bar(ASK, `<p class="vx-bar__a ed-reserve"><span aria-live="polite">${SPOTS[0].say}</span>${reserveHTML(SPOTS.map((s) => s.say))}</p>`)}</div>
  ${keys('Where should the oven go?', SPOTS.map((s) => s.name))}`;

export function mount(host) {
  const el = host.querySelector('.vpn'), canvas = el.querySelector('canvas'), says = el.querySelector('.vx-bar__a span'), asks = [...host.querySelectorAll('.v-keys button')];
  let W, H, k = 1, ox = 0, oy = 0, on = 0, start = 0, now = 0, pen = null, own = null, mine = '', yours = ''; paintVoice(el);
  const go = (i, pts = null) => { on = i; start = now - (pts ? 0.75 : 0); own = pts; press(asks, i); };
  const path = (c, pts, q = 1) => { const n = Math.max(2, Math.round(pts.length * q)); if (q <= 0) return; c.beginPath(); pts.slice(0, n).forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y)); c.stroke(); };
  const ring = (x, y, rx, ry) => Array.from({ length: 48 }, (_, i) => { const q = i / 47, a = -2.3 + q * TAU * 1.08, d = 1 + 0.06 * Math.sin(a * 2 + x) + 0.08 * (q - 0.5); return [x + Math.cos(a) * rx * d, y + Math.sin(a) * ry * d]; });
  function room(c) {
    c.strokeStyle = 'rgba(255,255,255,.1)'; c.lineWidth = 1 / k; c.beginPath(); const x0 = -ox / k, x1 = (W - ox) / k, y0 = -oy / k, y1 = (H - oy) / k; for (let x = Math.ceil(x0 / 40) * 40; x < x1; x += 40) { c.moveTo(x, y0); c.lineTo(x, y1); } for (let y = Math.ceil(y0 / 40) * 40; y < y1; y += 40) { c.moveTo(x0, y); c.lineTo(x1, y); } c.stroke();
    c.strokeStyle = '#fff'; c.lineWidth = 7; c.lineJoin = 'miter'; c.lineCap = 'butt'; c.beginPath(); c.moveTo(60, 264); c.lineTo(60, 40); c.lineTo(330, 40); c.moveTo(530, 40); c.lineTo(960, 40); c.lineTo(960, 400); c.lineTo(560, 400); c.moveTo(440, 400); c.lineTo(60, 400); c.lineTo(60, 368); c.stroke();
    c.lineWidth = 1.8; c.strokeRect(330, 36, 200, 8); c.beginPath(); c.moveTo(60, 368); c.lineTo(164, 368); c.moveTo(60, 264); c.arc(60, 368, 104, -Math.PI / 2, 0); c.stroke(); c.beginPath(); c.moveTo(440, 400); c.lineTo(440, 340); c.moveTo(560, 400); c.lineTo(560, 340); c.stroke();
    c.strokeRect(300, 186, 260, 78); c.strokeRect(700, 326, 200, 46); c.strokeRect(880, 82, 52, 52); c.beginPath(); c.moveTo(880, 82); c.lineTo(932, 134); c.moveTo(932, 82); c.lineTo(880, 134); c.stroke(); c.strokeRect(84, 62, 118, 74); c.beginPath(); c.arc(113, 99, 17, 0, TAU); c.moveTo(190, 99); c.arc(173, 99, 17, 0, TAU); c.stroke();
    c.strokeRect(620, 62, 170, 54); for (let i = 1; i < 5; i++) { c.beginPath(); c.moveTo(620 + i * 34, 62); c.lineTo(620 + i * 34, 116); c.stroke(); }
    c.fillStyle = 'rgba(255,255,255,.86)'; c.font = `500 ${Math.max(14, 11.5 / k)}px Inter, sans-serif`; c.textAlign = 'center'; for (const [t, x, y] of [['Table', 430, 230], ['Counter', 800, 354], ['Oven', 143, 158], ['Window', 430, 26], ['Shelves', 705, 137], ['Back door', 128, 252], ['Shop', 500, 386]]) c.fillText(t, x, y);
  }
  function mark(c, [kind, x, y, a, b, label], q) {
    if (q <= 0) return; c.strokeStyle = c.fillStyle = yours; c.lineWidth = 5 / Math.sqrt(k); c.lineCap = c.lineJoin = 'round'; const text = (t, tx, ty) => { if (q < 0.9) return; c.font = `600 ${Math.max(19, 15 / k)}px Inter, sans-serif`; const w = c.measureText(t).width; c.beginPath(); c.roundRect(tx - w / 2 - 11, ty - 17, w + 22, 34, 9); c.fill(); c.fillStyle = '#12305c'; c.fillText(t, tx, ty + 7); c.fillStyle = yours; };
    if (kind === 'arc') { c.beginPath(); c.arc(x, y, a, b, b + 1.57 * q); c.stroke(); c.globalAlpha = 0.22 * q; c.beginPath(); c.moveTo(x, y); c.arc(x, y, a, -1.57, 0); c.fill(); c.globalAlpha = 1; }
    if (kind === 'no') { path(c, [[x - 24, y - 24], [x + 24, y + 24]], 1); if (q > 0.5) path(c, [[x + 24, y - 24], [x - 24, y + 24]], 1); }
    if (kind === 'yes') { path(c, [[x - 24, y + 2], [x - 6, y + 21], [x + 28, y - 22]], q); }
    if (kind === 'ring') path(c, ring(x, y, 50, 46), q);
    if (kind === 'arrow') { const pts = Array.from({ length: 30 }, (_, i) => { const t = i / 29; return [x + (a - x) * t, y + (b - y) * t - Math.sin(Math.PI * t) * 46]; }); path(c, pts, q); if (q === 1) { const [ex, ey] = pts[29], [px, py] = pts[26], d = Math.atan2(ey - py, ex - px); path(c, [[ex - Math.cos(d - 0.55) * 22, ey - Math.sin(d - 0.55) * 22], [ex, ey], [ex - Math.cos(d + 0.55) * 22, ey - Math.sin(d + 0.55) * 22]]); } text(label, (x + a) / 2, (y + b) / 2 - 46); }
    if (kind === 'size') { path(c, [[x, y], [x, y + (b - y) * q]]); path(c, [[x - 12, y], [x + 12, y]]); if (q === 1) path(c, [[x - 12, b], [x + 12, b]]); text(label, x + (x > 800 ? -62 : 62), (y + b) / 2); }
  }
  const scene = {
    el, canvas, still: 6, threshold: 0.35,
    layout(w, h, phone) { W = w; H = h; k = phone ? Math.min(w / 640, 0.68) : Math.min((w - 80) / 1000, (h - 130) / 440, 1.12); ox = (w - 1000 * k) / 2; oy = phone ? 16 : 14; const v = getComputedStyle(el); mine = v.getPropertyValue('--pen').trim(); yours = v.getPropertyValue('--pen-2').trim(); },
    frame(c, t) {
      now = t; const u = STILL ? T.end - 0.5 : t - start; if (!STILL && !pen && u > T.end) { go((on + 1) % SPOTS.length); return; } const s = SPOTS[on], phone = W < 820;
      if (phone) ox += ((Math.min(10, Math.max(W - 1000 * k - 10, W / 2 - (s.at[0] + (s.marks.some((m) => m[0] === 'arrow') ? (on === 2 ? 110 : 0) : 0)) * k))) - ox) * (STILL ? 1 : 0.12);
      c.save(); c.translate(ox, oy); c.scale(k, k); room(c); const [x, y] = s.at;
      c.setLineDash([9, 7]); c.strokeStyle = '#fff'; c.lineWidth = 2.4; c.globalAlpha = clamp((u - T.ring - 0.5) * 3); c.fillStyle = 'rgba(255,255,255,.14)'; c.beginPath(); c.roundRect(x - 44, y - 38, 88, 76, 6); c.fill(); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
      c.strokeStyle = mine; c.lineWidth = 6 / Math.sqrt(k); c.lineCap = c.lineJoin = 'round'; if (pen) path(c, pen); else path(c, own || ring(x, y, 74, 64), own ? 1 : clamp((u - T.ring) / 0.55));
      if (!pen) s.marks.forEach((m, i) => mark(c, m, clamp((u - T.mark - i * T.each) / 0.45))); c.restore();
      typed(says, s.say, STILL ? 1 : pen ? 0 : (u - T.say) / 1);
    },
  };
  const spot = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left - ox) / k, (e.clientY - r.top - oy) / k]; }, nearest = ([x, y]) => SPOTS.map((s, i) => [Math.hypot(s.at[0] - x, s.at[1] - y), i]).sort((a, b) => a[0] - b[0])[0][1];
  canvas.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch' || e.button) return; pen = [spot(e)]; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (pen) { pen.push(spot(e)); if (STILL) scene.redraw(); } });
  canvas.addEventListener('pointerup', () => { if (!pen) return; const xs = pen.map((p) => p[0]), ys = pen.map((p) => p[1]), far = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); const i = nearest([(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]), pts = far > 24 ? pen : null; pen = null; go(i, pts); scene.redraw(); });
  canvas.addEventListener('pointercancel', () => { pen = null; }); canvas.addEventListener('click', (e) => { if (e.pointerType === 'touch') { go(nearest(spot(e))); scene.redraw(); } });
  asks.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
  return run(scene);
}
