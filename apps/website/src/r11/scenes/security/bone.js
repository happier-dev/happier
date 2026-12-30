// A dog that has buried its bone and no longer knows where. The lawn is full of holes, the neighbour would love to help, and never knew. Your
// key is like that: we never had it. A signed-in device, the key you saved or a password you set each show the way, and one of them is enough.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { balloon, guy, keys, line, put, range, reach, show, speak, stage, tell } from './parts.js';

const HOLES = [[-150, 262], [60, 326], [-60, 196], [170, 214], [-190, 350], [-330, 230], [340, 300], [-470, 320], [500, 226], [660, 330], [-640, 236], [-800, 330], [830, 232], [-980, 250], [1000, 330], [1140, 240], [-1140, 340]];
/** Where it is. Nobody but you was ever told. */
const SPOT = [118, 344];
const hole = '<ellipse rx="44" ry="13" fill="#2b1a12"/><path d="M-52 3C-46-14-20-12-14-2C-24 10-40 14-52 3z" fill="#7a4a2c"/><path d="M52 4C44-14 26-12 18-1C26 12 44 14 52 4z" fill="#6a3f25"/>';
const dog = `<g class="se-bon__bk"><path class="se-bon__ta" d="M-62-52C-84-62-92-84-84-98" fill="none" stroke="#e9d3b0" stroke-width="12" stroke-linecap="round"/><path d="M-50-30v34M-34-28v32" stroke="#d9bf96" stroke-width="13" stroke-linecap="round"/><path d="M-66-48C-66-74-34-76 0-74C34-74 52-66 50-44C48-24 20-22-10-22C-44-22-66-24-66-48z" fill="#e9d3b0"/><path d="M-46-74C-30-78-8-76 0-74C-2-54-20-46-34-50C-46-54-52-66-46-74z" fill="#a9683a"/></g><g class="se-bon__le"><path d="M30-34v38M44-34v38" stroke="#e9d3b0" stroke-width="13" stroke-linecap="round"/></g><g class="se-bon__he"><path d="M36-60L52-92L84-84L66-52z" fill="#e9d3b0"/><path d="M44-104C44-126 86-126 92-102L120-96C128-94 128-78 118-76L84-72C58-70 44-84 44-104z" fill="#e9d3b0"/><circle cx="121" cy="-91" r="7" fill="#26201d"/><circle cx="88" cy="-101" r="4" fill="#26201d"/><path d="M52-116C36-112 30-84 40-70C56-72 66-94 66-114z" fill="#a9683a"/><path d="M104-78q-8 5-16 2" fill="none" stroke="#26201d" stroke-width="3" stroke-linecap="round"/><path d="M52-68L76-58" stroke="#d8454a" stroke-width="8" stroke-linecap="round"/><g class="se-bon__bo" transform="translate(112 -72)">${'<path d="M-26-6h52v12h-52z" fill="#fffaf0"/><circle cx="-28" cy="-7" r="8" fill="#fffaf0"/><circle cx="-28" cy="7" r="8" fill="#fffaf0"/><circle cx="28" cy="-7" r="8" fill="#fffaf0"/><circle cx="28" cy="7" r="8" fill="#fffaf0"/>'}</g></g>`;
const SIGN = ['<rect x="-7" y="-13" width="14" height="25" rx="3.500" fill="#1f2a22"/><path d="M-2 8h4" stroke="#fff" stroke-width="2"/>', '<path d="M-11-9h22M-11-1h22M-11 7h13" stroke="#1f2a22" stroke-width="3.600" stroke-linecap="round"/>', '<g fill="#1f2a22"><circle cx="-9" cy="0" r="3.600"/><circle cy="0" r="3.600"/><circle cx="9" cy="0" r="3.600"/></g>'];
const flag = (i) => `<g class="se-bon__fl" data-i="${i}"><path d="M0 4v-96" stroke="#f4ead6" stroke-width="5" stroke-linecap="round"/><path d="M2-92h50l-9 19l9 19H2z" fill="${['#ffd35c', '#fff6e2', '#ff9f7a'][i]}"/><g transform="translate(23 -73)">${SIGN[i]}</g></g>`;

const HELP = 'I’d love to help.\nI never knew.';
const WAYS = ['Another signed-in device', 'The key you saved', 'A password you set'];
const SAY = [
  '<b>None of the three is left.</b> Then encrypted sessions stay shut: for you, for us and for everybody else.',
  '<b>A device that is still signed in</b> hands the key to the next one.',
  '<b>The secret key you wrote down</b> opens everything again. Save it today, somewhere that isn’t this device.',
  '<b>A password you set for your Account</b> opens your sessions, too. We only hold a wrapped key that we can’t open.',
  '<b>One is enough, two are better.</b> Lose one, and the other still knows the way.',
];

export const html = `<div class="se se-bon">${stage(488, `<g transform="translate(0 88)">${range(14, (i) => `<g transform="translate(${-1270 + i * 190} ${8 + (i % 3) * 5})"><circle r="46" class="se-bon__bu"/><circle cx="46" cy="14" r="36" class="se-bon__bu"/><circle cx="-44" cy="16" r="34" class="se-bon__bu"/></g>`)}
  <g class="se-bon__sa">${guy('sam', 190, -46, 116)}</g>${balloon('se-bon__nb', HELP, 1)}
  ${range(74, (i) => `<path d="M${-1500 + i * 41} 146V54l13-14l13 14v92z" fill="${i % 2 ? '#fdf6e8' : '#f1e7d2'}"/>`)}<path d="M-1500 74h3000v11h-3000zM-1500 118h3000v11h-3000z" fill="#e2d5ba"/>
  <path d="M-3000 142h6000v400h-6000z" class="se-bon__gr"/>${range(40, (i) => `<path transform="translate(${-1240 + ((i * 397) % 2480)} ${170 + ((i * 83) % 230)})" d="M-8 0l3-11l3 9l4-14l2 15l5-8l-1 9z" class="se-bon__tu"/>`)}
  ${HOLES.map(([x, y]) => `<g class="se-bon__ho" transform="translate(${x} ${y})">${hole}</g>`).join('')}<g class="se-bon__ho se-bon__hb" transform="translate(${SPOT.join(' ')})">${hole}</g>
  <g class="se-bon__fs" transform="translate(${SPOT[0] + 74} ${SPOT[1] - 4})">${range(3, flag)}</g>
  <g class="se-bon__di">${range(9, (i) => `<circle r="${3 + (i % 3) * 2}" fill="${i % 2 ? '#7a4a2c' : '#5d3820'}"/>`)}</g><g class="se-bon__do">${dog}</g></g>`)}
  <div class="se-keys" role="group" aria-label="What you have kept">${WAYS.map((w) => `<button type="button" aria-pressed="false">${w}</button>`).join('')}</div>${line(SAY)}</div>`;

export function mount(host) {
  const el = host.querySelector('.se-bon'), q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], buttons = all('.se-keys button'), say = q('.se-say span'), holes = all('.se-bon__ho:not(.se-bon__hb)'), found = q('.se-bon__hb'), flags = all('.se-bon__fl'), pup = q('.se-bon__do'), head = q('.se-bon__he'), legs = q('.se-bon__le'), tail = q('.se-bon__ta'), bone = q('.se-bon__bo'), dirt = q('.se-bon__di'), bits = [...dirt.children], talk = q('.se-bon__nb'), sam = q('.se-bon__sa'), row = q('.se-bon__fs');
  const kept = [false, false, false], up = [0, 0, 0]; let from = [-260, 250], to = 0, leg = 0, since = 0, held = false, auto = 0, dug = [], now = 0;
  const order = () => { const h = reach(el) - 70; return HOLES.map((_, i) => i).filter((i) => Math.abs(HOLES[i][0]) < h).slice(0, 9); };
  const has = () => kept.some(Boolean);
  const choose = () => { const n = kept.filter(Boolean).length; buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(kept[i]))); tell(say, SAY[n === 0 ? 0 : n > 1 ? 4 : kept.indexOf(true) + 1]); from = here; leg = now; to = 0; };
  let here = from;
  const api = timeline({ el, still: 0, frame(t, dt) {
    now = t; const list = order(), any = has(); if (!list.length) return;
    // By itself: lost for a while, then one of the three turns up, each in its turn.
    if (!STILL && !held && t - since > (any ? 5.4 : 5.2)) { since = t; if (any) { kept.fill(false); dug = []; } else { kept[auto % 3] = true; auto += 1; } choose(); }
    const goal = any ? SPOT : HOLES[list[to % list.length]], stand = [goal[0] - 78, goal[1] + 2], far = Math.hypot(stand[0] - from[0], stand[1] - from[1]), run = clamp(far / 620, 0.22, 0.8), u = STILL ? 9 : t - leg, k = ease(u / run), dig = u > run && (any ? u < run + 0.9 : true), done = any && u > run + 0.9;
    here = [lerp(from[0], stand[0], k), lerp(from[1], stand[1], k)];
    if (!any && u > run + 0.3 && !dug.includes(list[to % list.length])) dug.push(list[to % list.length]);
    if (!any && u > run + 0.62) { from = here; leg = t; to += 1; if (to >= list.length) { to = 0; dug = []; } }
    const left = stand[0] < from[0] - 4 && k < 1, beat = Math.sin(t * 24), hop = k < 1 ? Math.abs(Math.sin(t * 13)) * 12 : 0;
    put(pup, here[0], here[1] - hop, dig ? 9 : k < 1 ? Math.sin(t * 13) * 5 : 0, left ? -1.06 : 1.06, 1.06);
    head.setAttribute('transform', dig ? `translate(${(beat * 3).toFixed(1)} 26) rotate(26 60 -70)` : done ? `translate(0 ${(Math.sin(t * 5) * 2).toFixed(1)}) rotate(-7 60 -70)` : 'translate(0 0)'); legs.setAttribute('transform', dig ? `translate(${(12 + beat * 9).toFixed(1)} 2) rotate(${(-14 + beat * 14).toFixed(1)} 36 -34)` : ''); tail.setAttribute('transform', `rotate(${(Math.sin(t * (done ? 22 : 9)) * (done ? 26 : 10)).toFixed(1)} -62 -52)`);
    show(bone, done ? 1 : 0); put(dirt, goal[0], goal[1]); bits.forEach((b, i) => { const p = (t * 2.6 + i / 9) % 1; put(b, -20 - p * (56 + (i % 4) * 22), 2 - Math.sin(p * Math.PI) * (50 + (i % 3) * 26)); }); show(dirt, dig && !STILL ? 1 : 0);
    holes.forEach((h, i) => show(h, STILL ? (list.includes(i) ? 1 : 0) : dug.includes(i) || any && dug.includes(i) ? 1 : 0)); show(found, any && (dig || done) ? 1 : 0);
    flags.forEach((f, i) => { up[i] = STILL ? +kept[i] : clamp(up[i] + (kept[i] ? dt : -dt) / 0.3); const s = ease(up[i]); put(f, i * (reach(el) < 330 ? 22 : 34), (1 - s) * 46 + (i - 1) * -7, (1 - s) * 30, Math.max(0.01, s)); });
    const near = reach(el) < 330; put(sam, near ? -78 : 0, 0); put(row, SPOT[0] + (near ? 24 : 74), SPOT[1] - 4); put(talk, near ? 118 : 312, 2); speak(talk, HELP, near ? -1 : 1); show(talk, any ? 0 : ease((t - since - 1.2) / 0.3) || +STILL);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; kept[i] = !kept[i]; if (!has()) dug = []; choose(); if (STILL) api.redraw(); }; });
}
