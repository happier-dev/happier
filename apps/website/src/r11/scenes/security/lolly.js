// Pairing, as an ice lolly on a promenade full of gulls. The code is frozen into it. Hand it to your own phone and it is used up; leave it in the
// sun and there is a stick left, which is worth nothing. Look away, and a gull is faster: whoever has the live code first gets in, and the
// scene shows that too.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { guy, keys, line, put, range, reach, show, stage, tell } from './parts.js';

/** A pattern that looks like a code and is none. */
const cell = (x, y) => (x < 3 && y < 3) || (x > 5 && y < 3) || (x < 3 && y > 5) ? !((x === 1 || x === 7) && (y === 1 || y === 7)) || false : ((x * 7 + y * 13 + x * y * 3) % 5) < 2;
const code = range(81, (i) => { const x = i % 9, y = (i / 9) | 0; return cell(x, y) ? `<rect x="${-27 + x * 6}" y="${-86 + y * 6}" width="6.4" height="6.4"/>` : ''; });
const lolly = `<path d="M-6-4h12v46a6 6 0 0 1-12 0z" fill="#e3bd86"/><g class="se-lol__i"><path d="M-40 0v-74a40 40 0 0 1 80 0V0a8 8 0 0 1-8 8h-64a8 8 0 0 1-8-8z" fill="#ff7f9d"/><path d="M-40-52v-22a40 40 0 0 1 80 0v22z" fill="#ffa9bd"/><rect x="-33" y="-92" width="66" height="66" rx="6" fill="#fff4ec"/><g fill="#5c1a30">${code}</g><path d="M-30-104a32 32 0 0 1 14-12" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none" opacity=".8"/></g><g class="se-lol__d" fill="#ff7f9d"><path d="M-24 4q-5 14 0 18q5-4 0-18z"/><path d="M18 4q-6 18 0 23q6-5 0-23z"/></g>`;
const gull = '<path d="M-10 26v16M8 26v16" stroke="#e89a2f" stroke-width="4" stroke-linecap="round"/><path d="M-16 42h12M2 42h12" stroke="#e89a2f" stroke-width="4" stroke-linecap="round"/><path d="M-62 4C-40-14 6-20 26-6C36 12 20 30-6 30C-30 30-46 18-62 4z" fill="#fff"/><path d="M-70 0C-40-16-6-14 8 0C-8 18-36 18-70 0z" fill="#9aa9b8"/><path d="M-70 0l22-7l-6 13z" fill="#2c3038"/><g class="se-lol__h"><path d="M4 0C2-20 6-34 20-36C36-36 38-20 30 2z" fill="#fff"/><circle cx="24" cy="-24" r="5" fill="#fff" stroke="#c9b277" stroke-width="1.6"/><circle class="se-lol__e" cx="25" cy="-24" r="2.4" fill="#1b1c20"/><path d="M34-24L58-15C52-8 40-10 33-13z" fill="#f2b233"/></g>';
const phone = `<g class="se-lol__l"><path d="M-20 60v34M20 60v34" stroke="#23252c" stroke-width="9" stroke-linecap="round"/><path d="M-26 96h16M14 96h16" stroke="#23252c" stroke-width="9" stroke-linecap="round"/></g><rect x="-52" y="-120" width="104" height="188" rx="20" fill="#17161a"/><rect x="-45" y="-113" width="90" height="174" rx="14" fill="#f7f4ee"/><circle cx="-18" cy="-62" r="6.5" fill="#1d1c20"/><circle cx="18" cy="-62" r="6.500" fill="#1d1c20"/><g class="se-lol__mo"><path d="M-22-38h44c0 34-44 34-44 0z" fill="#7a1f35"/><path d="M-12-20c4-10 20-10 24 0c-6 9-18 9-24 0z" fill="#ff8ba3"/></g><path class="se-lol__sm" d="M-20-34q20 22 40 0" fill="none" stroke="#1d1c20" stroke-width="5" stroke-linecap="round"/><g class="se-lol__in"><rect x="-37" y="2" width="74" height="42" rx="11" fill="#dff3e6"/><path d="M-12 23l8 9l17-18" fill="none" stroke="#1f8a54" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g>`;

const SAY = {
  hold: '<b>The code is good for two minutes,</b> unless your Home sets another time. Everybody here has seen it.',
  give: '<b>Your own phone was first.</b> It is signed in, and the code is used up.',
  melt: '<b>Time is up.</b> A code that has run out opens nothing, whoever picks it up.',
  lost: '<b>The gull was faster.</b> Whoever has the live code first gets in, so show it to your own device and nobody else.',
};
const NAMES = ['Hand it over', 'Wait two minutes', 'Look away'], MODES = ['give', 'melt', 'lost'];
const SPOT = [-1130, -930, -770, -560, -400, 330, 470, 640, 800, 1010, 1150];

export const html = `<div class="se se-lol">${stage(440, `<circle cx="560" cy="92" r="62" fill="#ffe08a"/>
  <path d="M-3000 196h6000v110h-6000z" class="se-lol__se"/><g class="se-lol__w">${range(24, (i) => `<path d="M${-1300 + i * 112} ${222 + ((i * 29) % 60)}q14-9 28 0t28 0" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".5"/>`)}</g>
  <path d="M-3000 300h6000v160h-6000z" class="se-lol__f"/><path d="M-3000 300h6000v9h-6000z" fill="#000" opacity=".12"/>
  ${range(25, (i) => `<path d="M${-1500 + i * 120} 214v96" class="se-lol__r"/>`)}<path d="M-3000 214h6000M-3000 262h6000" class="se-lol__r"/>
  ${SPOT.map((x) => `<g class="se-lol__g" data-x="${x}">${gull}</g>`).join('')}
  <g class="se-lol__m">${guy('maya', -75, 0, 150, { full: true }).replace(/<path d="M90 106c7[^>]*><circle cx="95"[^>]*>/, '')}<path d="M38 134C62 156 90 150 100 128" fill="none" stroke="#e8a13a" stroke-width="19" stroke-linecap="round"/></g>
  <ellipse class="se-lol__pu" cx="0" cy="0" rx="58" ry="9" fill="#ff9db4"/>
  <g class="se-lol__x">${gull}</g><g class="se-lol__p">${phone}</g><g class="se-lol__o">${lolly}</g><circle class="se-lol__ha" r="10.5" fill="#e0a87e"/><g class="se-lol__t"><rect x="-32" y="-17" width="64" height="31" rx="10" fill="#fffaf0"/><text y="5">2:00</text></g>`)}
  ${keys('What you do with the pairing code', NAMES, -1)}${line(Object.values(SAY))}</div>`;

/** Seconds of each ending, from the press. */
const LEN = { give: 5.2, melt: 6.4, lost: 6 };

export function mount(host) {
  const el = host.querySelector('.se-lol'), q = (s) => el.querySelector(s), buttons = [...el.querySelectorAll('.se-keys button')], say = q('.se-say span'), gulls = [...el.querySelectorAll('.se-lol__g')], heads = gulls.map((g) => g.querySelector('.se-lol__h')), man = q('.se-lol__m'), eyes = man.querySelector('.pp__e'), it = q('.se-lol__o'), ice = q('.se-lol__i'), drops = q('.se-lol__d'), pool = q('.se-lol__pu'), kid = q('.se-lol__p'), mouth = q('.se-lol__mo'), smile = q('.se-lol__sm'), inside = q('.se-lol__in'), clock = q('.se-lol__t'), hand = q('.se-lol__ha'), thief = q('.se-lol__x');
  let mode = 'hold', since = 0, base = 0, now = 0, held = false, next = 0;
  const go = (m) => { base = melted; mode = m; since = now; press(buttons, MODES.indexOf(m)); tell(say, SAY.hold); };
  let melted = 0.06;
  const api = timeline({ el, still: 0, frame(t) {
    now = t; const half = Math.min(reach(el), 1000), near = half < 330, mx = near ? -half + 60 : -210, px = near ? half - 66 : 262, hx = mx + 103, hy = 160, u = t - since;
    if (!STILL && mode === 'hold' && !held && u > 3.4) { go(MODES[next]); next = (next + 1) % 3; }
    if (mode !== 'hold' && u > LEN[mode] && !STILL) { mode = 'hold'; since = t; base = 0.06; held = false; press(buttons, -1); tell(say, SAY.hold); }
    const v = STILL ? LEN[mode] ?? 0 : t - since;
    melted = mode === 'hold' ? clamp(0.06 + v * 0.05, 0, 0.3) : mode === 'melt' ? clamp(base + v * 0.34) : base;
    const given = mode === 'give' ? ease((v - 0.2) / 0.6) : 0, eaten = mode === 'give' ? ease((v - 0.9) / 1.1) : 0, taken = mode === 'lost' ? ease((v - 0.5) / 0.55) : 0, off = mode === 'lost' ? ease((v - 1.05) / 1.5) : 0, stick = mode === 'melt' ? ease((v - 3.5) / 1) : 0;
    if (mode === 'give' && v > 1.6) tell(say, SAY.give); if (mode === 'melt' && v > 2.2) tell(say, SAY.melt); if (mode === 'lost' && v > 1) tell(say, SAY.lost);
    // The thief sits on the rail between them, edges closer, and only ever moves for the lolly or for its stick.
    const big = near ? 0.92 : 1.15, home = -half - 170, rest = [lerp(near ? 66 : 128, near ? 52 : 84, clamp(v / 3)), 172 - Math.abs(Math.sin(t * 5)) * (mode === 'hold' ? 5 : 0)], prey = [hx + 78 * big, 84];
    const tx = mode === 'lost' ? (off > 0 ? lerp(prey[0], home, off) : lerp(rest[0], prey[0], taken)) : mode === 'melt' && v > 2.6 ? lerp(rest[0], hx + 62, ease((v - 2.6) / 0.6)) : rest[0], ty = mode === 'lost' ? (off > 0 ? lerp(prey[1], -110, off) : lerp(rest[1], prey[1], taken)) : rest[1];
    put(thief, tx, ty, off ? 10 : 0, -big, big);
    let lx = lerp(hx, px - 30, given), ly = lerp(hy, 276, given) - Math.sin(given * Math.PI) * 26; if (off > 0) { lx = tx - 62 * big; ly = ty + 74; }
    if (stick) { lx = lerp(hx, tx - 60, stick); ly = lerp(hy, ty + 14, stick); }
    put(it, lx, ly, off ? -18 : stick * -80); ice.setAttribute('transform', `translate(0 8) scale(${(1 - eaten * 0.1).toFixed(3)} ${Math.max(0.001, 1 - melted - eaten * (1 - melted)).toFixed(3)}) translate(0 -8)`); show(it, eaten > 0.98 ? 0 : 1);
    const run = (t * 0.9) % 1; put(drops, 0, run * 70); show(drops, melted < 0.97 && !given && !off ? 1 - run : 0); put(hand, mx + 102, 188); put(pool, hx, 370, 0, 0.12 + melted * 1.1); show(pool, 1);
    const left = Math.round(120 * (1 - melted)); clock.lastElementChild.textContent = melted >= 0.985 ? '0:00' : `${(left / 60) | 0}:${String(left % 60).padStart(2, '0')}`; put(clock, hx, 24 + melted * 100); show(clock, given || off || stick ? 0 : 1);
    put(man, mx, 64); eyes.setAttribute('transform', `translate(${mode === 'lost' && v < 2.4 ? -5 : 4} 1)`);
    put(kid, px, 262 + (given ? 0 : -Math.abs(Math.sin(t * 4)) * 5)); show(mouth, eaten < 0.96 ? 1 : 0); show(smile, eaten < 0.96 ? 0 : 1); show(inside, eaten > 0.96 ? 1 : 0);
    gulls.forEach((g, i) => { const x = near ? SPOT[i] * 0.36 + (SPOT[i] > 0 ? 40 : -40) : SPOT[i], hop = Math.max(0, Math.sin(t * 1.7 + i * 2.4) - 0.86) * 60; put(g, x, 178 - hop, 0, x > lx ? -1 : 1, 1); heads[i].setAttribute('transform', `rotate(${(Math.sin(t * 1.2 + i) * 5 + (off || stick ? -8 : 0)).toFixed(1)} 16 0)`); });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(MODES[i]); if (STILL) { tell(say, SAY[MODES[i]]); api.redraw(); } }; });
}
