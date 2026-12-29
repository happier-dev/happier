// Hopscotch, in chalk, on a playground as wide as the screen. The fix hops from square to square, and nobody draws a square before it is true. After
// "Reviewed" there is only asphalt, so it stands on one leg and wobbles until somebody draws "Merged". That somebody is you. A library has a shorter
// line, and a report that wasn't a bug only gets its answer.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { box, disc, line, logos, plate, robot, words } from '../providers/parts.js';
import { keys } from './parts.js';

const REVIEWED = { two: ['Codex', 'Sam'], name: 'Reviewed' }, CLOSED = { name: 'Issue closed', end: true };
const LINES = [
  { name: 'A web shop', steps: [REVIEWED, { name: 'Merged', sub: 'by you', yours: true }, { name: 'Deployed', sub: 'Production' }, CLOSED], say: ['<b>Reviewed.</b> The next square is yours to draw.', '<b>All the way.</b> The fix is live and the issue is closed.', '<b>Merged is your yes.</b> Nobody asks you a second time.'] },
  { name: 'A library', steps: [REVIEWED, { name: 'Merged', sub: 'by you', yours: true }, CLOSED], say: ['<b>Reviewed.</b> The next square is yours to draw.', '<b>Done.</b> There is nothing to deploy here, so nothing says so.'] },
  { name: 'Not a bug', steps: [{ name: 'Answered', sub: 'with the reason' }, CLOSED], say: ['<b>An answer</b> is a result, too.', '<b>No fix, no merge.</b> The reason went back, and the issue is closed.'] },
];
/** Seconds: to draw a square, to hop, to stand, how long it waits for you, how long the end stays. */
const DRAW = 0.5, HOP = 0.5, STAND = 0.35, WAIT = 3.6, END = 4.2;

export const html = `<div class="hs"><canvas aria-hidden="true"></canvas><button type="button" class="hs__m">Merge</button>
  ${keys('What kind of work', LINES.map((l) => l.name))}<p class="is-say ed-reserve"><span aria-live="polite">${LINES[0].say[1]}</span>${reserveHTML(LINES.flatMap((l) => l.say))}</p><ol class="hs__l">${LINES[0].steps.map((s) => `<li>${s.name}</li>`).join('')}</ol></div>`;

export function mount(host) {
  const el = host.querySelector('.hs'), canvas = el.querySelector('canvas'), merge = el.querySelector('.hs__m'), buttons = [...el.querySelectorAll('.is-keys button')], say = el.querySelector('.is-say span'), list = el.querySelector('.hs__l');
  let W, H, k, phone, back, faces, top, cell, x0, way = 0, step = 0, at = 0, now = 0, cam = 0;
  // `step` is the square it is on its way to; `at` is when that began.
  const L = () => LINES[way].steps, ready = () => !L()[step]?.yours;
  const go = (i, t = now) => { way = i; step = STILL ? L().length : 0; at = t; press(buttons, i); list.replaceChildren(...L().map((s) => { const li = document.createElement('li'); li.textContent = s.name; return li; })); };
  let asked = 0, held = false; buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; }); merge.onclick = () => { asked = now; at = now; merge.blur(); };
  const mid = (i) => x0 + (i + 1) * cell;
  /** Chalk: every line twice, a little off, and rough. */
  function chalk(c, pts, k1 = 1, hue = '255,252,244', wide = 5.5) { let all = 0; for (let i = 1; i < pts.length; i++) all += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); let left = all * k1; const out = [pts[0]]; for (let i = 1; i < pts.length && left > 0; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]), q = Math.min(1, left / d); out.push([lerp(pts[i - 1][0], pts[i][0], q), lerp(pts[i - 1][1], pts[i][1], q)]); left -= d; } if (out.length < 2) return null; line(c, out, `rgba(${hue},.86)`, wide * k); c.lineCap = 'butt'; const rub = isDark() ? 'rgba(38,43,61,.7)' : 'rgba(63,74,99,.7)'; c.strokeStyle = rub; for (const [gap, off, thin] of [[5, 1.7, 0.42], [11, -1.6, 0.34], [17, 0, 0.5]]) { c.setLineDash([2.4 * k, gap * k]); c.lineWidth = wide * thin * k; c.beginPath(); out.forEach(([x, y], i) => (i ? c.lineTo(x, y + off * k) : c.moveTo(x, y + off * k))); c.stroke(); } c.setLineDash([]); return out.at(-1); }
  const slab = (x, z0, z1, w) => { const y = (z) => top - z * 132 * k, lean = (z) => z * 34 * k; return [[x - w / 2 + lean(z0), y(z0)], [x + w / 2 + lean(z0), y(z0)], [x + w / 2 + lean(z1), y(z1)], [x - w / 2 + lean(z1), y(z1)], [x - w / 2 + lean(z0), y(z0)]]; };
  function square(c, s, i, q) {
    if (q <= 0) return; const x = mid(i), w = cell * 0.9; let tip;
    if (s.two) s.two.forEach((n, j) => { const e = chalk(c, slab(x, j ? 0.53 : 0, j ? 1.06 : 0.53, w), clamp(q * 2 - j)); if (e) tip = e; if (q > 0.9) words(c, n, x + (j ? 27 : 9) * k, top - (j ? 105 : 35) * k, 21 * k, 'rgba(255,252,244,.82)', { weight: 500 }); });
    else if (s.end) { const pts = [], cy = top - 66 * k; for (let j = 0; j <= 26; j++) { const a = Math.PI * 0.5 + (j / 26) * Math.PI * 2; pts.push([x + 16 * k + Math.cos(a) * w * 0.52, cy - Math.sin(a) * -74 * k]); } tip = chalk(c, pts, q, '255,221,120'); }
    else tip = chalk(c, slab(x, 0.18, 0.88, w), q, s.yours ? '255,221,120' : undefined);
    const show = clamp((q - 0.55) / 0.35); c.globalAlpha = show; words(c, s.name, x + 2 * k, top + 34 * k, 27 * k, '#fffaf0', { weight: 600 }); if (s.sub) words(c, s.sub, x + 2 * k, top + 60 * k, 17 * k, 'rgba(255,250,240,.86)', { weight: 500 }); c.globalAlpha = 1;
    if (tip && q < 1) { c.save(); c.translate(tip[0], tip[1]); c.rotate(-0.7); box(c, -4 * k, -40 * k, 10 * k, 38 * k, s.yours || s.end ? '#ffdd78' : '#fffaf0', 4 * k); c.restore(); }
  }
  /** The playground, once: a fence, trees, asphalt with its cracks and what other children have drawn. */
  function yard(c) {
    const night = isDark(), sky = c.createLinearGradient(0, 0, 0, H * 0.5); sky.addColorStop(0, night ? '#1f2747' : '#ffd9b3'); sky.addColorStop(1, night ? '#46406b' : '#ffeccd'); c.fillStyle = sky; c.fillRect(0, 0, W, H); const g = H * 0.3;
    for (let x = -30; x < W + 80; x += 150 * k) { const s = (54 + hash(x, 2) * 34) * k; disc(c, x + hash(x) * 60, g - s * 0.35, s, night ? '#2f5148' : '#8dbd86'); disc(c, x + 62 * k, g - s * 0.1, s * 0.8, night ? '#294a43' : '#7cb07a'); } for (let x = 0; x < W; x += 26 * k) line(c, [[x, g - 44 * k], [x, g + 6 * k]], night ? '#8d86a8' : '#fffaf0', 5 * k); for (const d of [34, 8]) line(c, [[0, g - d * k], [W, g - d * k]], night ? '#8d86a8' : '#fffaf0', 5 * k);
    box(c, 0, g + 4 * k, W, H, night ? '#262b3d' : '#3f4a63'); box(c, 0, g + 4 * k, W, 11 * k, night ? '#5b607a' : '#c9cbd2'); for (let i = 0; i < W * 0.5; i++) { c.fillStyle = `rgba(255,255,255,${0.03 + hash(i, 3) * 0.07})`; c.fillRect(hash(i) * W, g + 18 * k + hash(i, 1) * (H - g), 2, 2); }
    const scrawl = (pts, hue) => chalk(c, pts, 1, hue, 3.6), sun = [W * 0.045 + 14 * k, g + 70 * k], ring = (x, y, r) => Array.from({ length: 19 }, (_, j) => [x + Math.cos(j / 3) * r, y + Math.sin(j / 3) * r * 0.62]);
    if (!phone) { scrawl(ring(sun[0], sun[1], 27 * k), '255,221,120'); for (let j = 0; j < 9; j++) { const a = (j / 9) * TAU; scrawl([[sun[0] + Math.cos(a) * 37 * k, sun[1] + Math.sin(a) * 23 * k], [sun[0] + Math.cos(a) * 54 * k, sun[1] + Math.sin(a) * 34 * k]], '255,221,120'); } const x = W * 0.945, y = H - 60 * k; for (const d of [-14, 14]) { scrawl([[x + d * k, y - 40 * k], [x + (d - 8) * k, y + 30 * k]], '160,214,255'); scrawl([[x - 44 * k, y + (d * 0.8 - 4) * k], [x + 42 * k, y + (d * 0.8 - 4) * k]], '160,214,255'); } scrawl(ring(x - 30 * k, y - 28 * k, 9 * k), '255,170,170'); scrawl(ring(x, y - 4 * k, 9 * k), '255,170,170'); scrawl(ring(x + 24 * k, y + 20 * k, 9 * k), '255,170,170'); }
  }
  const scene = {
    el, canvas, still: 3, threshold: 0.35,
    async layout(w, h, small, dpr) { W = w; H = h; phone = small; k = small ? 0.8 : clamp(w / 1500, 0.8, 1.1); top = H - (small ? 116 : 116 * k); cell = (small ? 176 : 222) * k; faces = await logos(64 * dpr); back = plate(W, H, dpr, yard); if (STILL) go(way); },
    frame(c, t, dt) {
      now = t; const steps = L(); let u = t - at; x0 = phone ? W * 0.3 : W / 2 - ((steps.length + 0.9) / 2) * cell;
      if (!STILL) { const wait = step < steps.length && !ready() && asked < at; if (wait && u > WAIT) { asked = at = t; u = 0; } if (step < steps.length && !wait && u > DRAW + HOP + STAND) { step++; at = t; asked = 0; u = 0; } if (step >= steps.length && u > END) { go(held ? way : (way + 1) % LINES.length); u = 0; } }
      const waits = !STILL && step < steps.length && !ready() && asked < at, q = STILL ? 1 : waits ? 0 : clamp(u / DRAW), hop = STILL ? 0 : waits ? 0 : clamp((u - DRAW) / HOP), here = step - 1, x = step >= steps.length ? mid(steps.length - 1) : lerp(mid(here), mid(step), ease(hop)), goalCam = phone ? Math.max(0, x - W * 0.34) : 0; cam = STILL ? goalCam : lerp(cam, goalCam, clamp(dt * 6)); if (!phone) cam = 0;
      c.drawImage(back, 0, 0, W, H); c.save(); c.translate(-cam, 0);
      // Where it starts: the issue itself, a stone with its number.
      const sx = mid(-1); chalk(c, slab(sx, 0.18, 0.88, cell * 0.72), 1, '255,170,170'); words(c, '#903', sx + 2 * k, top + 34 * k, 27 * k, '#ffc2b5', { weight: 600 }); words(c, 'Checkout stays off', sx + 2 * k, top + 60 * k, 17 * k, 'rgba(255,214,204,.95)', { weight: 500 });
      steps.forEach((s, i) => square(c, s, i, i < step ? 1 : i === step ? q : 0));
      const size = (phone ? 104 : 118) * k, done = step >= steps.length, one = waits ? ease(u / 0.25) : 0, sway = one * (Math.sin(t * 5.2) * 0.11 + Math.sin(t * 8.7) * 0.05), lift = Math.sin(Math.PI * hop) * 58 * k + (done ? Math.abs(Math.sin(u * 7)) * 16 * k * clamp(1.9 - u) : 0), feet = top - 64 * k, rx = x + 16 * k, arm = done ? 1.12 : one ? 0.72 : hop > 0 && hop < 1 ? 0.8 : 0.2;
      c.fillStyle = 'rgba(10,12,24,.35)'; c.beginPath(); c.ellipse(rx, feet + 3 * k, (30 - lift * 0.14) * k, 7 * k, 0, 0, TAU); c.fill();
      c.save(); c.translate(rx, feet - lift); c.rotate(sway); const single = one > 0.5 || (hop > 0 && hop < 1); line(c, [[-size * 0.1, -size * 0.2], single ? [-size * 0.24, -size * 0.13] : [-size * 0.11, -2]], '#1a1d2e', size * 0.11); if (single) line(c, [[-size * 0.24, -size * 0.13], [-size * 0.36, -size * 0.2]], '#1a1d2e', size * 0.11); line(c, [[size * 0.1, -size * 0.2], [size * 0.08, -2]], '#1a1d2e', size * 0.11); const f = Math.sin(t * 9) * one * size * 0.13; robot(c, 'claude', 0, -size * 0.13, size, faces, { arms: [[-size * 0.52, -size * arm + f], [size * 0.52, -size * arm - f]] }); c.restore(); c.restore();
      const mx = mid(step) - cam; merge.toggleAttribute('data-on', waits); merge.style.left = `${clamp(mx + 8 * k, 70, W - 70).toFixed(1)}px`; merge.style.top = `${(top - 66 * k).toFixed(1)}px`; merge.tabIndex = waits ? 0 : -1;
      const text = LINES[way].say[step >= steps.length || (step === steps.length - 1 && q >= 1) ? 1 : LINES[way].say[2] && (step > 1 || asked >= at && asked) ? 2 : 0]; if (say.innerHTML !== text) say.innerHTML = text;
    },
  };
  return run(scene);
}
