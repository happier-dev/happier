// Treasure hunters on a beach have found six dinosaurs. That is what they say. Behind the table two others look at each find again, and write down what it is: a
// fork, a chicken bone, and yes, twice a dinosaur. Where the two don't agree, you look yourself. A find is a finding, the two are the Double-check, and
// "Share the findings" lets each of them take half.
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { camera, figure, keys, limbs, line, lit, n, put, reach, says, stage, tell } from './stage.js';

const H = 556, T = 356, NAMES = ['Each checks everything', 'Share the findings'], X = [-535, -321, -107, 107, 321, 535];
/** The find, drawn with its foot on 0, 0, and what each of the two says it is. */
const FINDS = [
  [`<path d="M-3 0v-70M-16-70v-34M-3-70v-34M10-70v-34M-16-72q13 14 26 0" fill="none" stroke="#aab4c0" stroke-width="7" stroke-linecap="round"/>`, 'A fork.', 'A fork.'],
  [`<path d="M-58 0c-14-50 20-104 62-104 42 0 66 30 58 62-6 26-38 34-54 16-10-14 2-32 18-28" fill="none" stroke="#c9b08a" stroke-width="22" stroke-linecap="round"/><path d="M-60-22l22-4M-56-50l22 6M-40-78l16 14M-8-94l4 20M24-88l-8 18M48-66l-20 8" stroke="#8f7550" stroke-width="4"/>`, 'A dinosaur!', 'A dinosaur!'],
  [`<path d="M-40-16L38-62" stroke="#fff6e4" stroke-width="15"/><g fill="#fff6e4"><circle cx="-48" cy="-22" r="12"/><circle cx="-42" cy="-8" r="12"/><circle cx="36" cy="-72" r="12"/><circle cx="48" cy="-60" r="12"/></g>`, 'Chicken.', 'Chicken.'],
  [`<ellipse cy="-46" rx="38" ry="47" fill="#d9c7a8"/><g fill="#a98f68"><circle cx="-14" cy="-60" r="6"/><circle cx="10" cy="-72" r="5"/><circle cx="16" cy="-40" r="7"/><circle cx="-8" cy="-26" r="5"/></g>`, 'An egg!', 'A stone.'],
  [`<path d="M-34-104h44v62q44 2 50 26V0h-94z" fill="#6b4a35"/><path d="M-36 0h98v-10h-98z" fill="#3a2a20"/><path d="M-10-88h20M-10-72h20M-10-56h20" stroke="#e9d9b8" stroke-width="4"/>`, 'A boot.', 'A boot.'],
  [`<path d="M-26 0q-10-70 10-112 34 30 40 112z" fill="#f4ead6"/><path d="M-26 0q-10-70 10-112-2 60 4 112z" fill="#d8c7a4"/><path d="M-32-6h64V8h-64z" fill="#9a7a52"/>`, 'A dinosaur!', 'A dinosaur!'],
];
const DIFFER = 3, SAYS = ['<b>Two dinosaurs, and about the fourth they differ.</b> That one you look at yourself.', '<b>Each takes half of them.</b> Six finds, one look at each.'];
const WHO = [['claude', '#e5794e'], ['antigravity', '#6f92f5']];
const checker = ([id], i) => `<g class="fo-c" transform="translate(${i ? 535 : -535} ${T + 26})"><g><g>${figure(id, { legs: false })}</g>${limbs(id, 'fo-a')}<g class="fo-l"><circle r="25" fill="#cfe6f2" fill-opacity=".55" stroke="#5a3b28" stroke-width="7"/><path d="M17 19l24 26" stroke="#5a3b28" stroke-width="10" stroke-linecap="round"/></g></g></g>`;

export const html = `<div class="fo">${stage('fo__s', H, `<path d="M-1000 190H1000V${H}H-1000z" fill="var(--sand)"/><path d="M-1000 186q60-16 120 0t120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0 120 0v26H-1000z" fill="var(--foam)"/><path d="M-1000 120H1000v66q-60 14-120 0t-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0-120 0z" fill="var(--water)"/><path d="M620 0h380v250q-150 6-210-30-90-40-100-110-40-40-70-110z" fill="var(--cliff)"/><path d="M700 40q150 30 300 10M740 120q120 26 260 14M800 196q90 20 200 10" stroke="var(--layer)" stroke-width="12" fill="none"/>
    <g transform="translate(-300 250) scale(.62)">${figure('opencode')}<path d="M30-74l54 30" stroke="#cdbf9f" stroke-width="12.600" stroke-linecap="round"/><path d="M84-90v150" stroke="#8a5a3a" stroke-width="9"/><path d="M66 54h36v34q-18 16-36 0z" fill="#aab4c0"/></g><g transform="translate(-200 262) scale(.62)">${figure('cursor')}<path d="M-30-74q-34-30-28-66M30-74q34-30 28-66" fill="none" stroke="#7d8494" stroke-width="12.600" stroke-linecap="round"/></g>
    <g>${WHO.map(checker).join('')}<path d="M-670 ${T}H670v20H-670z" fill="#c98a52"/><path d="M-650 ${T + 20}H650v64H-650z" fill="var(--cloth)"/><path d="M-630 ${T + 84}v90M630 ${T + 84}v90" stroke="#8a5a3a" stroke-width="16"/>
      ${FINDS.map(([art, one, two], i) => `<g transform="translate(${X[i]} ${T})"><g class="fo-f">${art}</g><g transform="translate(0 46)"><path d="M-62-17H62v34H-62z" fill="#fff6e4"/><text y="7" text-anchor="middle" font-size="19" font-weight="600" fill="#2b2118">Dinosaur!</text></g>${[one, two].map((w, k) => `<g class="fo__m" data-who="${k}" transform="translate(0 ${104 + k * 40})"><g><rect x="${-w.length * 5.6 - 24}" y="-17" width="${w.length * 11.2 + 48}" height="34" rx="11" fill="${/!/.test(w) ? '#2f8f63' : '#fff6e4'}"/><circle cx="${-w.length * 5.6 - 6}" r="6.500" fill="${WHO[k][1]}"/><text x="8" y="7" text-anchor="middle" font-size="19" font-weight="600" fill="${/!/.test(w) ? '#fff' : '#2b2118'}">${w}</text></g></g>`).join('')}</g>`).join('')}
      <path class="fo-d" d="M${X[DIFFER] - 104} ${T - 112}q104-54 208 0V${T + 172}q-104 24-208 0z" fill="none" stroke="#ffd34d" stroke-width="7" stroke-dasharray="4 15" stroke-linecap="round"/></g>`,
  `${says('Six dinosaurs!', -190, 140, 'fo-q')}`)}
  ${keys('Who checks what', NAMES)}${line(SAYS)}</div>`;

const EACH = 0.62, START = 0.25;
export function mount(host) {
  const el = host.querySelector('.fo'), q = (s) => el.querySelector(s), checkers = [...el.querySelectorAll('.fo-c')], inner = checkers.map((c) => c.firstElementChild), hands = [...el.querySelectorAll('.fo-a')].map((g) => [...g.children]), lenses = [...el.querySelectorAll('.fo-l')], finds = [...el.querySelectorAll('.fo-f')], marks = [...el.querySelectorAll('.fo__m')], ring = q('.fo-d'), shout = q('.fo-q'), text = q('.rs-l > span'), buttons = [...el.querySelectorAll('.rs-k button')];
  let share = false, t = STILL ? 99 : 0, held = false, scene; const look = camera(el);
  const choose = (i) => { share = i === 1; t = STILL ? 99 : 0; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); tell(text, SAYS[i], held); };
  /** The finds one of them looks at, in order: all, one from each end; or half each. */
  const way = (k) => (share ? (k ? [5, 4, 3] : [0, 1, 2]) : k ? [5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5]);
  const frame = (now, dt) => {
    t += dt; const long = START + (share ? 3 : 6) * EACH; if (!held && !STILL && t > long + 4) choose(share ? 0 : 1);
    let focus = 0;
    checkers.forEach((c, k) => {
      const list = way(k), v = clamp((t - START) / EACH, 0, list.length - 0.001), i = Math.floor(v), f = v - i, from = X[list[Math.max(0, i - 1)]], x = i ? lerp(from, X[list[i]], ease(f / 0.38)) : X[list[0]], busy = t < long, side = k ? 34 : -34; if (!k) focus = x;
      put(c, `translate(${n(x + side)} ${n(T + 26)})`); put(inner[k], `translate(0 ${n(busy && f < 0.38 && i ? -Math.abs(Math.sin(f * 16)) * 9 : 0)}) rotate(${n(busy ? (k ? -5 : 5) : Math.sin(now * 1.5 + k) * 2)})`);
      const lx = -side * 0.9, ly = busy ? -78 + Math.sin(now * 5) * 4 : -30; reach(hands[k], WHO[k][0], k ? [lx, ly] : [-40, -30], k ? [40, -30] : [lx, ly]); put(lenses[k], `translate(${n(lx - (k ? 22 : 18))} ${n(ly - 24)})`);
      marks.forEach((m) => { if (+m.dataset.who === k) { const at = list.indexOf(Math.floor(marks.indexOf(m) / 2)); lit(m, at >= 0 && t > START + (at + 0.62) * EACH); } });
    });
    finds.forEach((g, i) => { const near = checkers.some((_, k) => { const l = way(k), v = (t - START) / EACH, j = Math.floor(v); return l[j] === i && v - j > 0.38; }); put(g, near ? `translate(0 ${n(-4 - Math.abs(Math.sin(now * 9)) * 5)}) rotate(${n(Math.sin(now * 11) * 2.5)})` : ''); });
    const over = t > long; ring.style.opacity = over && !share ? n(0.65 + Math.sin(now * 4) * 0.35) : 0; lit(shout, t < 1.7);
    look(!over ? focus : share ? Math.sin(t - long) * 326 : X[DIFFER], dt);
  };
  scene = timeline({ el, frame });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; choose(i); scene.redraw(); }; }); choose(0); scene.redraw();
}
