// One old tree, and every leaf on it is a session. Set a rule, and the leaves it is about turn yellow while nothing falls: that is the dry
// run. Clean up, and the wind takes them. What you pinned hangs on a clothes peg and stays, however old it is.
import { STILL, TAU, clamp, ease, hash, lerp, press, run } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { keys } from './parts.js';

const COUNT = 520, H = 430;
/** The crown: lumps of leaves round the ends of the branches, [x, y, r] from the foot of the trunk. */
const LUMPS = [[-232, -196, 78], [-142, -274, 84], [-20, -318, 90], [112, -288, 86], [222, -212, 82], [-88, -196, 74], [60, -206, 78], [160, -164, 52], [-176, -148, 48]];
const LEAVES = Array.from({ length: COUNT }, (_, i) => { const [cx, cy, r] = LUMPS[i % LUMPS.length], a = hash(i, 1) * TAU, d = Math.sqrt(hash(i, 2)) * r; return { x: cx + Math.cos(a) * d, y: cy + Math.sin(a) * d * 0.82, size: 12 + hash(i, 3) * 8, turn: hash(i, 4) * TAU, tone: Math.floor(hash(i, 5) * 4), old: hash(i, 6) < 0.34, pin: i % 47 === 11, late: hash(i, 7), land: hash(i, 8), side: hash(i, 9) }; });
LEAVES.forEach((l) => { if (l.pin) l.old = true; });
const GO = LEAVES.filter((l) => l.old && !l.pin).length, PINS = LEAVES.filter((l) => l.pin).length;
const STEPS = [
  { name: 'Keep everything', say: '<b>Nothing is ever deleted,</b> unless you say so. That is how a Home starts.' },
  { name: 'Dry run', say: `<b>Would delete ${GO} of ${COUNT}.</b> Inactive for 90 days. Nothing has gone.` },
  { name: 'Clean up', say: `<b>${GO} gone, ${PINS} old ones still there,</b> because you pinned them.` },
];
export const html = `<div class="sh sh-tree"><div class="sh-tree__s"><canvas aria-hidden="true"></canvas></div>
  ${keys('How long your Home keeps sessions', STEPS.map((s) => s.name), 1)}<p class="sh-say ed-reserve"><span aria-live="polite">${STEPS[1].say}</span>${reserveHTML(STEPS.map((s) => s.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sh-tree'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('.sh-keys button')], told = el.querySelector('.sh-say span'); let step = 1, since = STILL ? -99 : 0, now = 0, held = false, wide = 0, tall = 0, k = 1, ink = {};
  const go = (i, t = now) => { step = i; since = STILL ? -99 : t; press(buttons, i); if (told.innerHTML !== STEPS[i].say) told.innerHTML = STEPS[i].say; };
  const trunk = (c) => { c.fillStyle = ink.bark; c.beginPath(); c.moveTo(-34, 4); c.bezierCurveTo(-18, -40, -20, -90, -22, -128); c.lineTo(20, -128); c.bezierCurveTo(18, -90, 20, -40, 40, 4); c.fill(); c.strokeStyle = ink.bark; c.lineCap = 'round'; for (const [x, y, w] of [[-222, -196, 13], [-130, -268, 15], [-14, -306, 17], [110, -276, 15], [214, -204, 13]]) { c.lineWidth = w; c.beginPath(); c.moveTo(x * 0.05, -122); c.quadraticCurveTo(x * 0.24, -178, x, y); c.stroke(); } };
  /** Leaves of one colour are one path, so a full tree is eight fills. */
  const leaf = (c, x, y, size, turn) => { const ax = Math.cos(turn) * size, ay = Math.sin(turn) * size; c.moveTo(x - ax, y - ay); c.quadraticCurveTo(x + ay * 0.74, y - ax * 0.74, x + ax, y + ay); c.quadraticCurveTo(x - ay * 0.74, y + ax * 0.74, x - ax, y - ay); };
  const scene = {
    el, canvas, still: 0,
    layout(w, h) { wide = w; tall = h; k = Math.min(h / H, (w - 24) / 620, 1.16); const css = getComputedStyle(el), read = (n) => css.getPropertyValue(n).trim(); ink = { bark: read('--bark'), green: [1, 2, 3, 4].map((n) => read(`--g${n}`)), dry: ['#f2b52f', '#e8922e', '#f6cf57', '#d9702c'], peg: '#f3d9ac' }; },
    frame(c, t) {
      now = t; const u = t - since; if (!STILL && !held && u > [2.6, 3.4, 5.4][step]) go((step + 1) % 3, t);
      const back = step === 0 ? clamp(u / 1.1) : 1, floor = tall - 26 * k; c.translate(wide / 2, floor); c.scale(k, k); trunk(c);
      const wind = step === 2 && !STILL ? Math.sin(clamp(u / 2.6) * Math.PI) : 0, half = wide / 2 / k, piles = new Map(), pegs = [];
      for (const [i, l] of LEAVES.entries()) {
        const goes = l.old && !l.pin, sway = STILL ? 0 : Math.sin(t * 1.7 + l.x * 0.02) * 2 + wind * (9 + Math.sin(t * 9 + i) * 5), green = ink.green[l.tone], yellow = ink.dry[i % 4];
        let x = l.x + sway, y = l.y, turn = l.turn + sway * 0.03, fill = green, size = l.size;
        if (l.old) { const dry = step === 0 ? 1 - back : step === 1 ? (STILL ? 1 : clamp((u - 0.25 - l.late * 0.9) / 0.35)) : 1; if (dry > 0.5) fill = yellow; if (step === 0 && goes) size *= u < 0.01 ? 1 : back; }
        // Falling: a swing from side to side, drifting with the wind, until it lies in the grass from edge to edge.
        if (goes && step === 2) { const q = STILL ? 1 : clamp((u - 0.15 - l.late * 1.5) / 1.7), end = (l.land - 0.34) * half * 1.5, f = ease(q); x = lerp(l.x + sway, end, f) + Math.sin(q * 9 + i) * 26 * (1 - q) * q * 3; y = lerp(l.y, 4 + l.side * 15, q * q * 0.4 + q * 0.6); turn += q * 7; }
        if (!piles.has(fill)) piles.set(fill, []); piles.get(fill).push([x, y, size, turn]); if (l.pin) pegs.push([x, y]);
      }
      for (const [fill, list] of piles) { c.fillStyle = fill; c.beginPath(); for (const [x, y, size, turn] of list) leaf(c, x, y, size, turn); c.fill(); }
      for (const [x, y] of pegs) { c.save(); c.translate(x, y - 7); c.rotate(-0.2); c.fillStyle = ink.peg; c.fillRect(-4, -13, 8, 25); c.fillStyle = '#9b7a4a'; c.fillRect(-5, -3, 10, 3); c.restore(); }
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  return run(scene);
}
