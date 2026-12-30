// A log jam. A hundred logs come down the river, and one lies across; on it sits a beaver with the one question everything waits for. You answer
// it, it turns its log, and the rest comes down and builds the shop. The logs that are through are the shop already: that is how far we are.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, lerp, press, set, timeline } from '../../scenes/scene.js';
import { arm, arms, figure } from './crew/parts.js';

/** A hundred tasks: done, waiting, and the one that everything waits for. */
export const DONE = 62, WAIT = 37;
export const NAMES = ['Rye & Co.', 'Loaf Story', 'The Crumb'];
const WOOD = ['#b9793f', '#a8683a', '#c98d4e', '#96592f'], LOG = 124, THICK = 25;
/** Where the waiting logs lie: packed against the one that lies across, wilder the further back they are. */
const LOGS = Array.from({ length: WAIT }, (_, i) => { const lane = (i * 3) % 7, column = Math.floor(i / 7); return { lane, x: -96 - column * 132 - hash(i, 1) * 34 - Math.abs(lane - 3) * -9, y: 148 + lane * 31 + (hash(i, 2) - 0.5) * 12, turn: (hash(i, 3) - 0.5) * (12 + column * 5), size: 0.86 + hash(i, 4) * 0.26, wood: i % 4, off: hash(i, 5) }; }).sort((a, b) => b.x - a.x);
const log = (wood, long = LOG) => `<rect x="${-long / 2}" y="${-THICK / 2}" width="${long}" height="${THICK}" rx="${THICK / 2}" fill="${WOOD[wood]}"/><path d="M${-long / 2 + 22}-3h${long * 0.36}M${-long / 2 + 50} 5h${long * 0.3}" stroke="#000" stroke-opacity=".16" stroke-width="3" stroke-linecap="round"/><ellipse cx="${long / 2 - 9}" cy="0" rx="8.500" ry="${THICK / 2 - 0.5}" fill="#f0cf9c"/><ellipse cx="${long / 2 - 9}" cy="0" rx="4" ry="6" fill="none" stroke="#c4955c" stroke-width="2"/>`;

/** The shop, built from below: what each pair of the last logs becomes. 0,0 is the middle of its floor. */
const WIDE = 290, row = (i, wood = i % 4) => `<g transform="translate(0 ${-13 - i * 23})">${log(wood, WIDE)}</g>`;
const SHOP = { base: `${[0, 1, 2, 3, 4].map((i) => row(i)).join('')}`, later: [row(5), row(6), row(7), '<path d="M-44 0v-118q0-6 6-6h76q6 0 6 6V0z" fill="#2f6f6a"/><rect x="-26" y="-104" width="52" height="44" rx="4" fill="#ffe3a1"/><circle cx="30" cy="-46" r="4.500" fill="#ffe3a1"/>', '<rect x="-124" y="-116" width="58" height="52" rx="5" fill="#ffe3a1" stroke="#7a4526" stroke-width="6"/>', '<rect x="66" y="-116" width="58" height="52" rx="5" fill="#ffe3a1" stroke="#7a4526" stroke-width="6"/>', ...[0, 1, 2, 3].map((i) => `<g transform="translate(0 ${-196 - i * 23})">${log((i + 1) % 4, WIDE + 40 - i * 62)}</g>`), '<path d="M70-300h30v52H70z" fill="#a5513c"/><path d="M65-306h40v12H65z" fill="#8a3f2e"/>', '<path d="M-150-128h300l12 24q-14 12-27 0-13 12-27 0-14 12-27 0-14 12-27 0-13 12-27 0-14 12-27 0-13 12-27 0-14 12-27 0-13 12-27 0-14 12-27 0-13 12-28 0-13 12-27 0z" fill="#ee6c4d"/>'] };
const BEAVER = `<g class="nlj__b"><path d="M-28 4C-66 0-84 16-90 30q30 16 66-6z" fill="#5a3a28"/><path d="M-80 26l20-12M-68 30l22-14M-54 30l20-14" stroke="#7a523a" stroke-width="3"/><path d="M-34 14C-40-44 38-46 34 14z" fill="#8d5c3a"/><path d="M-18 14c-2-34 38-34 36 0z" fill="#c79565"/><g class="nlj__h"><circle cx="-22" cy="-70" r="9" fill="#8d5c3a"/><circle cx="26" cy="-70" r="9" fill="#8d5c3a"/><path d="M-34-48c0-32 72-32 72 0 0 26-20 32-36 32s-36-6-36-32z" fill="#8d5c3a"/><ellipse cx="2" cy="-36" rx="22" ry="15" fill="#c79565"/><path d="M-6-47q8-5 16 0-1 9-8 10-7-1-8-10z" fill="#2a1a14"/><path d="M-5-29h14v11q-7 4-14 0z" fill="#fff"/><path d="M2-29v12" stroke="#c9b9a0" stroke-width="1.500"/><circle cx="-15" cy="-54" r="4.500" fill="#1d1a1c"/><circle cx="19" cy="-54" r="4.500" fill="#1d1a1c"/></g>
  <path d="M-26-8q-10 14 4 18M28-8q12-10 16-22" fill="none" stroke="#7a4d30" stroke-width="11" stroke-linecap="round"/></g>`;
/** The one that lies across, and who sits on it. It turns with the river once it has its answer. */
const KEY = `<g class="nlj__key"><g class="nlj__across">${log(2, 268)}</g></g>`;
const WAITING = [['claude', 288, 86, 0.62], ['priya', -300, 96, 0.52], ['codex', -404, 100, 0.6], ['jonas', 196, 90, 0.54]];
const reed = (x, y, k) => `<path transform="translate(${x} ${y}) scale(${k})" d="M0 0q-4-40-18-62M4 0q2-50 4-78M9 0q6-34 22-54" fill="none" stroke="var(--reed)" stroke-width="6" stroke-linecap="round"/><path transform="translate(${x} ${y}) scale(${k})" d="M8-74v-22" stroke="#8a5a34" stroke-width="10" stroke-linecap="round"/>`;
const wave = (i) => `<path class="nlj__w" d="M-26 0q13-9 26 0t26 0" data-x="${(hash(i, 7) * 2200 - 1100).toFixed(0)}" data-y="${(142 + hash(i, 8) * 226).toFixed(0)}"/>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'A hundred things to do. One&nbsp;holds&nbsp;up&nbsp;the&nbsp;rest.', p: 'See what’s done, what can start and what everybody is waiting for. People and agents work from the same&nbsp;plan.' })}
  <div class="nlj"><svg viewBox="-1000 0 2000 560" aria-hidden="true"><path d="M-1000 104Q-600 84-200 108T500 98t500 8v300H-1000z" fill="var(--bank)"/><path d="M-1000 124Q-600 106-200 130T500 118t500 8V372Q600 398 200 380T-560 388t-440-8z" fill="var(--water)"/><g fill="none" stroke="var(--foam)" stroke-width="5" stroke-linecap="round">${Array.from({ length: 34 }, (_, i) => wave(i)).join('')}</g>
    ${WAITING.map(([who, x, y, k]) => `<g class="nlj__man" transform="translate(${x} ${y}) scale(${k})">${figure(who)}<path fill="none" stroke="${arms(who).sleeve}" stroke-width="${arms(who).w}" stroke-linecap="round"/></g>`).join('')}
    <g class="nlj__logs">${LOGS.map((l) => `<g transform="translate(${l.x.toFixed(0)} ${l.y.toFixed(0)}) rotate(${l.turn.toFixed(0)}) scale(${l.size.toFixed(2)})">${log(l.wood)}</g>`).join('')}</g>${KEY}
    <path d="M-1000 372Q-560 396-120 376T560 384t440-14V600H-1000z" fill="var(--bank)"/>${reed(-560, 392, 1)}${reed(-880, 396, 1.2)}${reed(-150, 390, 0.8)}${reed(700, 392, 1.1)}<g transform="translate(424 436)"><ellipse cx="0" cy="2" rx="190" ry="14" fill="#000" opacity=".16"/>${SHOP.base}${SHOP.later.map((x) => `<g class="nlj__part">${x}</g>`).join('')}<g class="nlj__sign"><rect x="-92" y="-190" width="184" height="42" rx="8" fill="#fffaf0"/><text y="-162">${NAMES[0]}</text></g></g><g class="nlj__seat">${BEAVER}</g></svg>
    <p class="nlj__ask">What’s the shop called?</p></div>
  <div class="nlj__say"><p><b>100</b> done. The shop can open.</p><div role="group" aria-label="What’s the shop called?">${NAMES.map((x, i) => `<button type="button" aria-pressed="${!i}">${x}</button>`).join('')}</div></div>`;

/** Seconds: the beaver has its answer, its log turns, everything has come down. */
const T = { answer: 2.5, flow: 0.5, last: 5.4, end: 8.2 };
export function mount(el) {
  const q = (s) => el.querySelector(s), stage = q('.nlj'), drawing = stage.firstElementChild, logs = [...q('.nlj__logs').children], waves = [...el.querySelectorAll('.nlj__w')].map((g) => ({ g, x: +g.dataset.x, y: +g.dataset.y })), parts = [...el.querySelectorAll('.nlj__part')], sign = q('.nlj__sign'), name = sign.querySelector('text'), key = q('.nlj__key'), seat = q('.nlj__seat'), headOf = q('.nlj__h'), men = [...el.querySelectorAll('.nlj__man')].map((g, i) => ({ who: WAITING[i][0], arm: g.lastElementChild, i })), ask = q('.nlj__ask'), total = q('.nlj__say b'), text = q('.nlj__say p').lastChild, keys = [...el.querySelectorAll('.nlj__say button')], n = (v) => v.toFixed(1);
  let wide = innerWidth, cam = null, began = 0, answered = STILL ? -20 : null, choice = 0, rounds = 0, scene; addEventListener('resize', () => { wide = innerWidth; });
  const answer = (i, t) => { choice = i; answered = t; press(keys, i); set(name, NAMES[i]); };
  const reach = (i) => T.flow + (i / WAIT) * (T.last - 1.5) + 0.9;
  function frame(t, dt) {
    const here = t - began; if (!STILL && answered === null) { if (here > T.answer) answer(rounds % NAMES.length, t); else if (keys.some((b) => b.getAttribute('aria-pressed') === 'true')) press(keys, -1); }
    const u = answered === null ? -1 : t - answered; if (!STILL && u > T.end) { began = t; answered = null; rounds++; frame(t, dt); return; }
    // Behind the one that lies across they push and grind; new ones come in at once when it starts again.
    let through = 0; const push = STILL ? 0 : Math.sin(t * 5) * 2.4, arrive = STILL ? 1 : clamp(here / 1.1);
    LOGS.forEach((l, i) => {
      const jam = l.x - (1 - ease(clamp(arrive * 1.5 - l.off * 0.4))) * (460 + l.off * 300), go = u - T.flow - (i / WAIT) * (T.last - 1.5), p = clamp(go / 0.9), g = logs[i];
      if (go >= 0.9) through++; if (p >= 1) { g.style.display = 'none'; return; } g.style.display = '';
      // Down the river, and with a last jump onto the shop.
      const swim = ease(p / 0.72), jump = clamp((p - 0.66) / 0.34), x = lerp(lerp(jam + push * (1 + l.off), 330, swim), 424, jump), y = lerp(l.y + Math.sin(t * 2.6 + i) * 2.6, 300, swim * 0.7) + jump * 60 - Math.sin(jump * Math.PI) * 150, turn = lerp(l.turn + Math.sin(t * 3 + i * 2) * 1.6, 0, swim);
      g.setAttribute('transform', `translate(${n(x)} ${n(y)}) rotate(${n(turn)}) scale(${n(l.size * (1 - jump * 0.3))})`);
    });
    const free = ease(u / 0.55), away = clamp((u - 0.35) / 2.1), kx = lerp(-24, 760, away ** 1.5) + (free ? 0 : push), ky = 254 + Math.sin(t * 2.4) * 2 + away * 40; key.setAttribute('transform', `translate(${n(kx)} ${n(ky)}) rotate(${n(lerp(84, 4, free))})`); key.style.opacity = seat.style.opacity = u > 2.4 || STILL ? 0 : 1;
    seat.setAttribute('transform', `translate(${n(kx + 8)} ${n(ky - 14 - (1 - free) * 40 - Math.abs(Math.sin(u * 9)) * 6 * (free && away < 1 ? 1 : 0))}) scale(1.15)`); headOf.setAttribute('transform', `rotate(${n(u < 0 ? Math.sin(t * 2.2) * 7 : -6)} 0 -20)`);
    parts.forEach((g, i) => { const at = u - lerp(reach(0), T.last + 0.1, (i + 1) / parts.length), k = STILL ? 1 : clamp(at / 0.22); g.style.opacity = k > 0 ? 1 : 0; g.setAttribute('transform', `translate(0 ${n((1 - ease(k)) * -34)})`); }); const hung = u > T.last + 0.35; sign.style.opacity = hung || STILL ? 1 : 0; sign.setAttribute('transform', `rotate(${n(hung && !STILL ? Math.sin((u - T.last) * 9) * 7 * clamp(1.4 - (u - T.last - 0.3)) : 0)} 0 -190)`);
    men.forEach(({ who, arm: path, i }) => { const { dx, dy, long } = arms(who), up = u > T.flow ? 1 : 0, tap = Math.abs(Math.sin(t * 6 + i)) * 8; path.setAttribute('d', up ? `${arm(-dx, dy, -dx - 26 - tap, dy - long * 0.8, long, 1)}${arm(dx, dy, dx + 26 + tap, dy - long * 0.8, long, -1)}` : `${arm(-dx, dy, 18, dy + 26, long, -1)}${arm(dx, dy, -14, dy + 34 - tap * 0.6, long, 1)}`); });
    waves.forEach(({ g, x, y }, i) => { const v = 26 + (i % 5) * 9 + (u > 0 && u < T.last ? 90 : 0); g.setAttribute('transform', `translate(${n(((x + 1100 + t * v) % 2200) - 1100)} ${y})`); });
    // A phone shows the jam first, and then goes along with the river to the shop.
    const aim = wide < 820 ? (u > 1.1 ? -404 : 60) : 0; cam = cam === null || !dt ? aim : lerp(cam, aim, 1 - Math.exp(-dt * 2.6)); drawing.style.transform = aim || Math.abs(cam) > 0.5 ? `translateX(${(cam / 20).toFixed(3)}%)` : '';
    ask.style.opacity = u < 0.25 && arrive > 0.35 && !STILL ? 1 : 0;
    const done = STILL ? 100 : u > 2.4 ? DONE + through + 1 : DONE + through; set(total, String(done)); const rest = done === 100 ? ' done. The shop can open.' : u < 0 ? ` done. ${WAIT} are waiting for one answer.` : ' done, and it keeps coming.'; if (text.data !== rest) text.data = rest;
  }
  scene = timeline({ el: stage, frame });
  keys.forEach((b, i) => { b.onclick = () => { if (STILL) { answer(i, -20); scene.redraw(); return; } if (answered !== null && scene.t - answered > 0.4) began = scene.t - 1.2; answer(i, scene.t); scene.redraw(); }; });
}
