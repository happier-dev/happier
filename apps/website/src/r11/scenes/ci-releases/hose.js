// The oldest joke in the cinema. No water comes, so somebody looks into the hose. Every bed the hose passes is a step of the job, with its little sign. Happier goes
// straight to the one where it went wrong, with the line that says why. The dog gets up.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, run } from '../scene.js';
import { box, cast, cross, disc, folk, keys, line, oval, says, tell, tick, words } from './parts.js';

const SAY = { dry: 'Four thousand lines of log, and somewhere in there is the reason.', found: '<b>Run unit tests</b> is open, at the line that failed. The steps before it stay closed.', wet: 'One comma. That was all.' };
const STEPS = ['Set up job', 'Checkout', 'Install', 'Build', 'Run unit tests', 'Upload'];
/** Seconds: the look goes along the hose, it is there, the dog gets up, the water arrives, the round is over. */
const LOOK = 1.1, THERE = 2.1, UP = 5.4, SPLASH = 6.3, ROUND = 9.6;
export const html = `<div class="ci-ho"><canvas aria-hidden="true"></canvas>
  <pre class="ci-log" aria-label="The failed step in the job’s log"><span><i>4212</i>prices.test.ts › a loaf costs the same everywhere</span><span data-bad><i>4213</i>Error: expect(received).toBe(expected)</span><span><i>4214</i>Expected: "4.50"</span><span><i>4215</i>Received: "4<b>,</b>50"</span></pre>
  ${keys('The log', [['go', 'Show me what failed']])}<p class="ci-say ed-reserve"><span aria-live="polite">${SAY.found}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ci-ho'), canvas = el.querySelector('canvas'), log = el.querySelector('.ci-log'), say = el.querySelector('.ci-say span'), button = el.querySelector('button');
  let W, H, k, y0, path = [], length = 0, kink = 0, crew = {}, ink = {}, base = 0, nozzle = [0, 0], marks = [], now = 0;
  /** The point at length `s` along the hose, with its direction. */
  const at = (s) => { const q = clamp(s, 0, length); let i = 1; while (i < path.length - 1 && path[i][2] < q) i += 1; const [ax, ay, al] = path[i - 1], [bx, by, bl] = path[i], f = (q - al) / (bl - al || 1); return [lerp(ax, bx, f), lerp(ay, by, f), Math.atan2(by - ay, bx - ax)]; };
  function dog(c, x, y, s, up, t) {
    const hue = '#c98a4b', dark = '#8a5a2d'; c.save(); c.translate(x, y); c.scale(s, s);
    if (up < 0.5) { const b = Math.sin(t * 1.8) * 1.6; oval(c, 0, -17 - b / 2, 50, 20 + b, hue); oval(c, 14, -20, 17, 13, '#e7c79b'); c.strokeStyle = hue; c.lineWidth = 8; c.lineCap = 'round'; c.beginPath(); c.moveTo(44, -14); c.quadraticCurveTo(66, -10, 62, 0); c.stroke(); oval(c, -45, -14, 23, 16, hue); oval(c, -62, -8, 12, 8.5, '#e7c79b'); disc(c, -71, -11, 4.4, '#2a1c14'); oval(c, -33, -13, 8, 15, dark); c.strokeStyle = '#2a1c14'; c.lineWidth = 2.4; c.beginPath(); c.arc(-51, -17, 4, 0.2, Math.PI - 0.2); c.stroke(); const z = (t * 0.45) % 1; c.globalAlpha = 1 - z; words(c, 'z', -56 - z * 14, -44 - z * 34, 18 + z * 10, '#fff', { weight: 700 }); c.globalAlpha = 1; } else { const w = Math.sin(t * 16) * 8; for (const d of [-26, -14, 22, 33]) line(c, [[d, -24], [d + (d < 0 ? -2 : 2), -2]], d === -14 || d === 22 ? dark : hue, 10); oval(c, 2, -38, 42, 18, hue); c.strokeStyle = hue; c.lineWidth = 8; c.lineCap = 'round'; c.beginPath(); c.moveTo(40, -44); c.quadraticCurveTo(58, -56, 58 + w, -72); c.stroke(); oval(c, -44, -58, 21, 19, hue); oval(c, -60, -52, 13, 9, '#e7c79b'); disc(c, -70, -56, 4.6, '#2a1c14'); oval(c, -31, -54, 8, 16, dark); disc(c, -51, -62, 3, '#2a1c14'); }
    c.restore();
  }
  const scene = {
    el, canvas, still: 3.6, threshold: 0.35,
    async layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.78 : clamp(W / 1500, 0.86, 1.05); y0 = H - 118 * k; crew = await cast(['jonas'], 260 * k); const css = getComputedStyle(el); ink = Object.fromEntries(['soil', 'bed', 'leaf', 'hill'].map((n) => [n, css.getPropertyValue(`--${n}`).trim()]));
      // The hose: from the left edge, in waves, to somebody at the right.
      const end = phone ? W - 128 * k : W * 0.5 + Math.min(W * 0.37, 660 * k), pts = []; for (let i = 0; i <= 260; i++) { const f = i / 260, x = f * end, calm = clamp((1 - f) * 7), wave = Math.sin(f * (phone ? 9 : 17)) * 26 * k * calm; pts.push([x, y0 + 34 * k + wave]); }
      const [ex] = pts.at(-1); nozzle = [ex + 18 * k, y0 - 96 * k]; for (let i = 1; i <= 24; i++) { const f = i / 24; pts.push([ex + 18 * k * f + Math.sin(f * Math.PI) * 20 * k, y0 + 34 * k - (130 * k) * ease(f)]); }
      let l = 0; path = pts.map(([x, y], i) => { if (i) l += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]); return [x, y, l]; }); length = l;
      const share = [0.05, 0.19, 0.33, 0.47, 0.62, 0.78], names = phone ? ['Build', 'Run unit tests', 'Upload'] : STEPS; marks = names.map((name, i) => ({ name, s: length * (phone ? [0.09, 0.4, 0.7][i] : share[i]), i, bad: name === 'Run unit tests', after: name === 'Upload' })); kink = marks.find((m) => m.bad).s;
      const [kx] = at(kink); log.style.left = `${phone ? W / 2 : clamp(kx, 300, W - 560)}px`;
    },
    frame(c, t) {
      now = t - base; if (!STILL && now > ROUND) { base = t; now = 0; } const q = STILL ? 3.6 : now, up = q > UP ? 1 : 0, flow = up ? clamp((q - UP - 0.15) / (SPLASH - UP - 0.15)) : 0, wet = q > SPLASH;
      el.toggleAttribute('data-found', q > THERE && q < ROUND - 0.4); tell(say, q < THERE ? SAY.dry : wet ? SAY.wet : SAY.found);
      // The allotment: hills, beds with something growing in every one of them.
      c.fillStyle = ink.hill; for (let i = -1; i < 7; i++) { c.beginPath(); c.ellipse((i + 0.5) * W / 5 + 40, y0 + 10 * k, W / 6.5, (76 + hash(i, 2) * 46) * k, 0, Math.PI, 0); c.fill(); }
      box(c, 0, y0, W, H - y0, ink.soil); const step = 74 * k; for (let i = 0; i < W / step + 1; i++) { const x = i * step + hash(i, 4) * 20 * k, kind = (i * 7) % 5, s = k * (0.85 + hash(i, 5) * 0.35), sway = Math.sin(t * 1.3 + i) * 2; if (Math.abs(x - nozzle[0]) < 90 * k) continue; oval(c, x, y0 + 4 * k, 30 * s, 8 * s, ink.bed);
        if (kind === 0) { oval(c, x, y0 - 12 * s, 19 * s, 16 * s, ink.leaf); oval(c, x - 5 * s, y0 - 14 * s, 11 * s, 10 * s, 'rgba(255,255,255,.18)'); } else if (kind === 1) { line(c, [[x, y0 + 2], [x + sway, y0 - 62 * s]], '#8a6a3c', 4 * s); for (let j = 0; j < 4; j++) { oval(c, x + (j % 2 ? 11 : -11) * s + sway * 0.6, y0 - (18 + j * 12) * s, 10 * s, 5 * s, ink.leaf); if (j % 2) disc(c, x - 8 * s, y0 - (20 + j * 11) * s, 6 * s, '#e0523f'); } } else if (kind === 2) for (const d of [-1, 0, 1]) line(c, [[x + d * 5 * s, y0 + 2], [x + d * 13 * s + sway, y0 - (30 + (d ? 0 : 10)) * s]], ink.leaf, 6 * s); else if (kind === 3) { line(c, [[x, y0 + 2], [x + sway, y0 - 70 * s]], ink.leaf, 5 * s); for (let j = 0; j < 9; j++) { const a = (j / 9) * TAU; oval(c, x + sway + Math.cos(a) * 14 * s, y0 - 76 * s + Math.sin(a) * 14 * s, 7 * s, 7 * s, '#f4b942'); } disc(c, x + sway, y0 - 76 * s, 9 * s, '#6b4226'); } else { oval(c, x, y0 - 8 * s, 22 * s, 14 * s, '#e58a35'); oval(c, x, y0 - 8 * s, 10 * s, 14 * s, '#f2a04a'); line(c, [[x, y0 - 20 * s], [x + 4 * s, y0 - 29 * s]], ink.leaf, 5 * s); }
      }
      // The hose. Water stands in it up to the kink as slow swellings; behind the kink it is flat and empty.
      const [kx, ky] = at(kink), full = up ? kink + (length - kink) * flow : kink, tube = (from, to, wide, hue) => { const n = Math.max(2, Math.ceil((to - from) / 9)); line(c, Array.from({ length: n + 1 }, (_, i) => at(from + ((to - from) * i) / n)), hue, wide); };
      c.save(); c.translate(0, 6 * k); tube(0, length * 0.93, 17 * k, 'rgba(30,20,10,.2)'); c.restore(); tube(0, length, 12 * k, '#2c8f5d'); if (full > 0) tube(0, full, 17 * k, '#34a86d'); for (let i = 0; i < 9; i++) { const s = ((t * 95 * k + (i * kink) / 9) % kink); const [x, y] = at(s), near = clamp((kink - s) / 60); disc(c, x, y, (11 + 3 * near) * k, '#34a86d'); } tube(0, full, 4 * k, '#7fd8a6');
      if (!up) { const p = 1 + Math.sin(t * 7) * 0.08; oval(c, kx - 26 * k, ky, 17 * k * p, 17 * k * p, '#34a86d'); line(c, [[kx - 12 * k, ky - 2 * k], [kx + 2 * k, ky - 14 * k], [kx + 14 * k, ky]], '#2c8f5d', 13 * k); }
      dog(c, kx + (up ? -(q - UP) * 150 * k * clamp((q - UP - 1.2) * 2) : 0), ky + 13 * k, 1.12 * k, up, t);
      // The little signs at every bed.
      const eye = lerp(0, kink, ease((q - LOOK + 0.2) / (THERE - LOOK)));
      for (const m of marks) { const [x, y] = at(m.s), seen = q > LOOK - 0.2 && (m.bad ? q > THERE - 0.1 : !m.after && eye > m.s), sy = H - 26 * k; c.font = `600 ${15 * k}px Inter, sans-serif`; const w = c.measureText(m.name).width + 48 * k, late = m.after && wet, on = seen || late; line(c, [[x, y + 14 * k], [x, sy]], '#a98456', 6 * k); box(c, x - w / 2, sy - 18 * k, w, 34 * k, m.bad && on && !wet ? '#fbe0d8' : '#fff6e4', 7 * k); const cx = x - w / 2 + 18 * k; if (on) (m.bad && !wet ? cross : tick)(c, cx, sy - 1 * k, 9 * k); else { c.strokeStyle = '#a99e8c'; c.lineWidth = 2.4 * k; c.beginPath(); c.arc(cx, sy - 1 * k, 7 * k, 0, TAU); c.stroke(); } words(c, m.name, cx + 15 * k, sy, 15 * k, '#2b2620', { align: 'left' }); }
      // Whoever holds it: a shake, a look inside, and then the water.
      const shake = q < UP && q % 2.6 > 1.7 ? Math.sin(t * 40) * 4 * k : 0, hit = wet && q < SPLASH + 2.4, px = nozzle[0] + 44 * k, s = 236 * k, hx = nozzle[0] + shake, hy = nozzle[1] - 8 * k; folk(c, crew.jonas, px, y0 + 62 * k, s, { flip: 1, turn: hit ? 0.1 : -0.05, head: hit ? -0.1 : 0.16, eyes: hit ? 'tight' : 'wide', mouth: hit ? 'o' : wet ? 'grin' : 'flat', look: hit ? [0, 0] : [4, 3], arms: [[22, 120], [104, 96]] });
      line(c, [[hx - 2 * k, hy + 26 * k], [hx + 4 * k, hy - 6 * k]], '#e0a92f', 15 * k); disc(c, hx + 4 * k, hy - 8 * k, 9 * k, '#b98212'); oval(c, hx - 2 * k, hy + 10 * k, 9 * k, 8 * k, crew.jonas.skin);
      if (hit) { const v = q - SPLASH; for (let i = 0; i < 46; i++) { const a = -1.5 + (hash(i, 1) - 0.35) * 1.5, sp = (170 + hash(i, 2) * 260) * k, z = ((v * 1.5 + hash(i, 3)) % 1), x = hx + 6 * k + Math.cos(a) * sp * z, y = hy - 12 * k + Math.sin(a) * sp * z + 330 * k * z * z; c.globalAlpha = clamp((SPLASH + 2.4 - q) * 3) * (1 - z * 0.5); disc(c, x, y, (3 + hash(i, 4) * 5) * k, i % 3 ? '#8fd4ff' : '#d8f1ff'); } c.globalAlpha = 1; }
      if (hit || (wet && q < ROUND)) { const v = q - SPLASH, x = px - 6 * k + v * 60 * k, y = y0 + 62 * k - s - 6 * k - (v < 1.6 ? Math.sin(clamp(v / 1.6) * Math.PI) * 60 * k : -(v - 1.6) * 90 * k), a = v * 3; c.save(); c.translate(x, Math.min(y, y0 + 40 * k)); c.rotate(Math.min(a, 6.28)); oval(c, 0, 0, 34 * k, 8 * k, '#e3c07a'); oval(c, 0, -8 * k, 19 * k, 14 * k, '#eecf8d'); box(c, -19 * k, -8 * k, 38 * k, 6 * k, '#c0563f'); c.restore(); } else { const x = px - 5 * k, y = y0 + 62 * k - s + 14 * k; c.save(); c.translate(x, y); c.rotate(-0.16); oval(c, 0, 0, 36 * k, 8 * k, '#e3c07a'); oval(c, 0, -8 * k, 20 * k, 14 * k, '#eecf8d'); box(c, -20 * k, -8 * k, 40 * k, 6 * k, '#c0563f'); c.restore(); }
    },
  };
  button.onclick = () => { if (STILL) return; base += now - (LOOK - 0.1); };
  return run(scene);
}
