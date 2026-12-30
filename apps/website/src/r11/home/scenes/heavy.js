// A cat knows which computer does the work: it lies on the warm one. As long as ten agents run their tests on the laptop, it lies on the keyboard and
// nobody gets at the keys. Send the tests to another computer, and the cat looks up, feels that it has gone cold, and moves. The visitor says where the
// tests run; the cat goes there. (Edits stay in your folder, heavy commands run on other computers.)
import { head } from '../../scenes/markup.js';
import { TEN, at, bot, on } from '../../scenes/parallel-agents/parts.js';
import { LAPTOP, TOWER } from '../../scenes/parallel-agents/jet.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../../scenes/scene.js';

const DESK = 470, H = 560;
/** Where the cat can lie: the middle of the warm place, and how high it is over the desk. */
const SPOTS = [{ name: 'your laptop', x: -270, y: 28 }, { name: 'studio', x: 178, y: 226 }, { name: 'build-1', x: 470, y: 104 }];
const PLACES = [[-408, 262], [-318, 262], [-222, 262], [-132, 262], [-700, 0], [-620, 6], [-540, 0], [2, 0], [58, 6], [-782, 6]];
const put = (cls, x, y, w, inner, more = '') => `<i class="hhv__p ${cls}" style="left:${x - w / 2}px;bottom:${H - y}px;width:${w}px"${more}>${inner}</i>`;
const FUR = '#f3e6d0', PATCH = '#c98048', DARK = '#4a3b3a';
/** The cat, 200 by 130, its paws on the bottom edge: rolled up, or on its feet and walking to the right. */
const CAT = `<svg viewBox="0 0 200 130" aria-hidden="true"><g class="hhv-nap"><path d="M20 128C6 92 50 62 104 62s88 26 80 52q-4 14-24 14z" fill="${FUR}"/><path d="M78 66q34-10 62 4-8 28-34 26-24-4-28-30z" fill="${PATCH}"/><path d="M176 118q-60 16-124 4" fill="none" stroke="${DARK}" stroke-width="15" stroke-linecap="round"/><g class="hhv-nap__h"><path d="M14 84l-2-28 22 14h20l22-14-2 30q2 32-30 32T14 84z" fill="${FUR}"/><path d="M52 70l24-14-2 30q-14 2-22-16z" fill="${PATCH}"/><g class="hhv-shut"><path d="M24 92q7 6 13 0M52 92q7 6 13 0" fill="none" stroke="${DARK}" stroke-width="3.500" stroke-linecap="round"/></g><g class="hhv-look"><circle cx="31" cy="91" r="7" fill="#7fc08a"/><circle cx="58" cy="91" r="7" fill="#7fc08a"/><path d="M31 86v10M58 86v10" stroke="#1d1a22" stroke-width="3.500" stroke-linecap="round"/></g><path d="M41 100h7l-3.500 4z" fill="#e58a8a"/></g></g>
  <g class="hhv-go"><path class="hhv-tail" d="M34 72Q4 50 16 8" fill="none" stroke="${DARK}" stroke-width="13" stroke-linecap="round"/><path class="hhv-leg" d="M54 84v40" stroke="${PATCH}" stroke-width="15" stroke-linecap="round"/><path class="hhv-leg" d="M130 84v40" stroke="#d9cbb3" stroke-width="15" stroke-linecap="round"/><path d="M28 74q0-22 28-22h70q28 0 28 24 0 24-30 24H56q-28 0-28-26z" fill="${FUR}"/><path d="M60 52h44q-4 26-24 26T60 52z" fill="${PATCH}"/><path class="hhv-leg" d="M44 84v40" stroke="${FUR}" stroke-width="15" stroke-linecap="round"/><path class="hhv-leg" d="M142 84v40" stroke="${FUR}" stroke-width="15" stroke-linecap="round"/><path d="M132 44l-4-28 20 12h18l18-14 2 32q2 28-28 28t-26-30z" fill="${FUR}"/><path d="M164 28l20-14 2 32q-16 2-22-18z" fill="${PATCH}"/><circle cx="152" cy="48" r="5.500" fill="#7fc08a"/><circle cx="174" cy="48" r="5.500" fill="#7fc08a"/><path d="M152 45v6M174 45v6" stroke="#1d1a22" stroke-width="2.600" stroke-linecap="round"/><path d="M161 57h7l-3.500 4z" fill="#e58a8a"/></g></svg>`;
const FLAT = '<svg viewBox="0 0 230 110" aria-hidden="true"><path d="M14 104v6M216 104v6" stroke="#171a26" stroke-width="12"/><rect width="230" height="106" rx="12" fill="#394058"/><rect x="8" y="8" width="214" height="90" rx="7" fill="#2b3146"/>' + [52, 118].map((x) => `<g transform="translate(${x} 53) scale(.84)"><circle r="38" fill="#171a26"/><g class="jt-fan"><path d="M0 0C-6-20 8-34 20-30 18-16 10-6 0 0zM0 0c20-6 34 8 30 20C16 18 6 10 0 0zM0 0c6 20-8 34-20 30C-18 16-10 6 0 0zM0 0c-20 6-34-8-30-20C-16-18-6-10 0 0z" fill="#8fd0c2"/></g><circle r="7" fill="#cdd3de"/></g>`).join('') + '<text x="188" y="60" text-anchor="middle" font-size="16" font-weight="500" fill="#e8ecf5" font-family="Inter, sans-serif">build-1</text></svg>';
const HEAT = `<svg viewBox="0 0 160 60" aria-hidden="true">${[24, 80, 136].map((x, i) => `<path style="--i:${i}" d="M${x} 56q-14-13 0-26t0-26" fill="none" stroke="#ff8a5c" stroke-width="7" stroke-linecap="round"/>`).join('')}</svg>`;
const BACK = `<svg class="hhv__v" viewBox="-1300 0 2600 ${H}" aria-hidden="true"><path d="M-1300-200h2600v900h-2600z" fill="var(--wall)"/><g fill="var(--spot)">${Array.from({ length: 96 }, (_, i) => `<circle cx="${-1290 + (i % 24) * 110 + (Math.floor(i / 24) % 2) * 55}" cy="${40 + Math.floor(i / 24) * 96}" r="7"/>`).join('')}</g>
  <g transform="translate(800 60)"><path d="M-104 0h208v190h-208z" fill="#ffd9a0"/><path d="M-104 118q60-34 104-10t104-8v90h-208z" fill="#8fb58a"/><circle cx="44" cy="58" r="24" fill="#ff9a5c"/><path d="M-104 0h208v190h-208zM0 0v190M-104 92h208" fill="none" stroke="var(--frame)" stroke-width="12"/><path d="M-124 190h248v14h-248z" fill="var(--frame)"/></g>
  <g transform="translate(-880 ${DESK})"><path d="M-30-60h60l-8 60h-44z" fill="#c8794f"/><path d="M0-60Q-50-100-58-170q44 20 56 86 0-70 26-116 20 56-6 120 20-42 54-50-8 54-60 74z" fill="#4f8f5f"/></g><path d="M-1300 ${DESK}h2600v300h-2600z" fill="var(--desk)"/><path d="M-1300 ${DESK}h2600v9h-2600z" fill="var(--desk-2)"/></svg>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Ten agents. One&nbsp;cold&nbsp;laptop.', p: 'They work in your folder. Their tests and builds run on your other computers, on the code as it is this&nbsp;minute.' })}
  <div class="hhv"><div class="hhv__w" data-away>${BACK}${PLACES.slice(0, 4).map(([x, y], i) => put('hhv__a', x, DESK - y, 58, bot(TEN[i]))).join('')}${put('hhv__lap', -270, DESK + 8, 500, LAPTOP)}${put('hhv__tow', 178, DESK + 6, 126, TOWER('studio'))}${put('hhv__flat', 470, DESK + 6, 222, FLAT)}
    ${SPOTS.map((s) => put('hhv__heat', s.x, DESK - s.y - 106, 130, HEAT)).join('')}${PLACES.slice(4).map(([x, y], i) => put('hhv__a', x, DESK + y, 72, bot(TEN[i + 4]))).join('')}${put('hhv__cat', 0, DESK, 216, CAT)}<p class="hhv__q">prrrr</p></div></div>
  <div class="hhv__say"><p id="${id}-w">Where should the tests run?</p><div role="group" aria-labelledby="${id}-w">${['On your laptop', 'On studio', 'On build-1'].map((x, i) => `<button type="button" aria-pressed="${i === 1}">${x}</button>`).join('')}</div></div>`;

/** Seconds: it notices, it is on its feet, it walks to the edge, it jumps, it lies down. */
const NOTICE = 0.3, UP = 0.85, EDGE = 1.35, LAND = 1.95, DOWN = 2.35, NEXT = 5.2;
export function mount(el) {
  const world = el.querySelector('.hhv__w'), cat = el.querySelector('.hhv__cat'), tail = el.querySelector('.hhv-tail'), legs = [...el.querySelectorAll('.hhv-leg')], heats = [...el.querySelectorAll('.hhv__heat')], folk = [...el.querySelectorAll('.hhv__a')], fans = [...el.querySelectorAll('.jt-fan')], purr = el.querySelector('.hhv__q'), buttons = [...el.querySelectorAll('.hhv__say button')];
  let from = 0, to = 1, since = STILL ? 9 : 0.1, hold = 0, turn = 0, here = [SPOTS[1].x, SPOTS[1].y];
  const show = () => { press(buttons, to); heats.forEach((h, i) => on(h, 'data-on', i === to)); on(world, 'data-away', to !== 0); };
  const go = (n, mine) => { if (n === to) { hold = mine ? 6 : 0; return; } from = to; to = n; since = STILL ? 9 : 0; hold = mine ? 5 : 0; show(); scene.redraw(); };
  buttons.forEach((b, i) => { b.onclick = () => go(i, true); });
  function frame(t, dt) {
    if (!STILL) { since += dt; if (since > NEXT + hold) { go((to + 1) % 3); return; } } const v = since, a = SPOTS[from], b = SPOTS[to], s = Math.sign(b.x - a.x), edge = a.x + s * 74, land = b.x - s * 30;
    const walking = v > UP && v < DOWN, k = clamp((v - EDGE) / (LAND - EDGE)), x = v < EDGE ? lerp(a.x, edge, ease((v - UP) / (EDGE - UP))) : v < LAND ? lerp(edge, land, k) : lerp(land, b.x, ease((v - LAND) / (DOWN - LAND))), y = v < EDGE ? a.y : lerp(a.y, b.y, k) + Math.sin(k * Math.PI) * 84; here = [x, y];
    on(cat, 'data-go', walking); on(cat, 'data-look', v > NOTICE && v <= UP); const up = v > UP && v < UP + 0.28 ? Math.sin(((v - UP) / 0.28) * Math.PI) : 0, squash = v > LAND && v < LAND + 0.2 ? Math.sin(((v - LAND) / 0.2) * Math.PI) * 0.12 : 0, breath = walking ? 0 : Math.sin(t * 2.4) * 0.018;
    at(cat, `translate(${here[0].toFixed(1)}px, ${(-here[1]).toFixed(1)}px) scale(${(walking && s < 0 ? -1 : 1) * (1 + up * 0.12)}, ${(1 - up * 0.14 - squash + breath).toFixed(3)}) rotate(${(k > 0 && k < 1 ? (k - 0.5) * 34 : 0).toFixed(1)}deg)`);
    tail.style.transform = `rotate(${(Math.sin(t * 7) * 11).toFixed(1)}deg)`; legs.forEach((l, i) => { const jump = k > 0 && k < 1; l.style.transform = `rotate(${(jump ? (i % 2 ? -42 : 42) : Math.sin(t * 19 + (i % 2 ? Math.PI : 0) + (i > 1 ? 1.4 : 0)) * 22).toFixed(1)}deg)`; });
    // Ten who want to type: with a cat on the keys they lean and look, without it they hop at their work.
    const free = to !== 0 ? clamp((v - EDGE) * 3) : 1 - clamp((v - LAND) * 3); folk.forEach((n, i) => { at(n, `translateY(${(-Math.abs(Math.sin(t * 8 + i * 1.3)) * 7 * free).toFixed(1)}px) rotate(${(Math.sin(t * (free > 0.5 ? 5 : 1.6) + i * 2) * (free > 0.5 ? 3 : 7)).toFixed(1)}deg)`); });
    turn += dt * 420; fans.forEach((f, i) => { const mine = i < 2 ? 1 : 2; f.style.transform = `rotate(${(turn * (mine === to ? 1 : 0.06) * (i % 2 ? 1 : -1)).toFixed(1)}deg)`; });
    on(purr, 'data-on', STILL || v > DOWN + 0.3); at(purr, `translate(${(here[0] + 62).toFixed(0)}px, ${(DESK - H - here[1] - 112).toFixed(0)}px)`);
    // A phone looks at the place where the cat is.
    if (innerWidth < 820) world.style.setProperty('--cam', (-here[0] * 0.93).toFixed(1)); else if (world.style.getPropertyValue('--cam')) world.style.removeProperty('--cam');
  }
  const scene = timeline({ el: el.querySelector('.hhv'), frame }); show(); scene.redraw();
}
