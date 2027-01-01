// Three escalators from one side of the screen to the other, full of agents, and beside them the red button everybody has wanted to press since they were four. Close the
// gate: nobody else gets on, and whoever is on it gets to the top. Press the button: all of them stand where they are, and go on from there later.
// (Pause new work · Stop all · Go on with all.)
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { at, bot, keys, kind, line, moved, on, put, quote, say, stage } from './parts.js';

/** Three beside each other, each a little higher behind the one in front of it. */
const LANES = [0, 1, 2], STEP = 45, N = 36, LONG = STEP * N, SLOPE = 0.18, X0 = -700, Y0 = 566, RISE = (LONG - 150) * SLOPE, WAITING = 5;
/** A place on the stairs: flat at the foot and at the head, the slope between. */
const spot = (lane, d) => [X0 + lane * 34 + d, Y0 - lane * 104 - clamp(d - 60, 0, LONG - 150) * SLOPE];
const stands = (lane, d, back = 0) => { const [x, y] = spot(lane, d); return `transform:translate(${(x - back).toFixed(1)}px, ${(y - 620).toFixed(1)}px)`; };
const SAYS = ['<b>All of them at work.</b> Whoever is done makes room for the next.', '<b>New work is paused.</b> Everybody completes the piece they are on.', '<b>All stopped.</b> What they made is kept, and they can go on from here.'];
const way2 = (k, up) => { const x = X0 + k * 34, y = Y0 - k * 104 - up; return `M-1500 ${y}H${x + 60}L${x + LONG - 90} ${y - RISE}H1500`; };
const BACK = `<path d="M-1500-80h3000v720h-3000z" fill="var(--wall)"/>${Array.from({ length: 13 }, (_, i) => `<path d="M${-1290 + i * 216} -60h150v230h-150z" fill="var(--pane)"/>`).join('')}<path d="M-1500 186h3000v9h-3000z" fill="var(--beam)"/>${[-1010, -580, -150, 280].map((x) => `<g transform="translate(${x} 22)"><path d="M0-90v30" stroke="var(--beam)" stroke-width="5"/><path d="M-58-60h116l20 34H-78z" fill="var(--beam)"/><path d="M-66-26h132v7H-66z" fill="#ffe9a8"/></g>`).join('')}`;
/** The lanes lie behind each other: the last one is drawn first, and each covers what is under the next. */
const lane = (k) => `<div class="es__lane" data-k="${k}"><svg class="pa-v" viewBox="-1300 0 2600 620" aria-hidden="true"><path d="${way2(k, 0)}V700H-1500z" fill="var(--l${k})"/><path d="${way2(k, 0)}" fill="none" stroke="var(--edge)" stroke-width="7"/></svg>${Array.from({ length: WAITING }, (_, i) => moved(put('es__a es__w', 0, 0, 60, bot(kind(i * 7 + k * 3 + 40)), ` data-lane="${k}" data-i="${i}"`), stands(k, 0, 62 + i * 46))).join('')}${Array.from({ length: N }, (_, i) => moved(put('es__a', 0, 0, 60, bot(kind(i * 3 + k * 5)), ` data-lane="${k}" data-i="${i}"`), stands(k, i * STEP))).join('')}<svg class="pa-v es__rail" viewBox="-1300 0 2600 620" aria-hidden="true"><path d="${way2(k, 15).replace('M-1500', `M${X0 + k * 34 - 10}`).replace('H1500', `H${X0 + k * 34 + LONG - 20}`)}" fill="none" stroke="var(--glass)" stroke-width="30"/><path d="${way2(k, 32).replace('M-1500', `M${X0 + k * 34 - 10}`).replace('H1500', `H${X0 + k * 34 + LONG - 20}`)}" fill="none" stroke="#20242f" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><g class="es-gate" transform="translate(${X0 + k * 34 - 26} ${Y0 - k * 104 - 34})"><path d="M0 38V-10" stroke="#20242f" stroke-width="11" stroke-linecap="round"/><path class="es-arm" d="M0-2h58" stroke="#ffd45a" stroke-width="11" stroke-linecap="round"/></g></svg></div>`;

export const html = `<div class="es" data-way="0">${stage(620, BACK, `${[2, 1, 0].map(lane).join('')}
    <button type="button" class="es__b" aria-label="Stop all of them"><svg viewBox="0 0 150 210" aria-hidden="true"><path d="M44 96h62l10 114H34z" fill="#4a5168"/><rect x="8" y="8" width="134" height="104" rx="20" fill="#ffd45a"/><circle cx="75" cy="60" r="40" fill="#8f1d14"/><circle class="es-red" cx="75" cy="53" r="38" fill="#e2392b"/><ellipse class="es-red" cx="64" cy="39" rx="15" ry="8" fill="rgba(255, 255, 255, .5)"/></svg></button>
    ${quote('es__q', 40, 232, 'Hey!')}${quote('es__q', -752, 262, 'Can we get on?')}${quote('es__q', 420, 172, 'Nearly there.')}`)}
  ${keys('What you want them to do', ['At work', 'Pause new work', 'Stop all'])}${line(SAYS[0], SAYS)}</div>`;

const LEN = [2.6, 5.4, 3.2];
export function mount(host) {
  const el = host.querySelector('.es'), all = (s) => [...el.querySelectorAll(s)], waiting = all('.es__w'), folk = all('.es__a:not(.es__w)').map((g) => ({ g, k: +g.dataset.lane, d: +g.dataset.i * STEP, here: true })), quotes = all('.es__q'), buttons = all('.pa-k button'), red = el.querySelector('.es__b'), text = el.querySelector('.pa-say > span');
  let way = 0, since = 0, hold = 0, speed = STILL ? 0 : 1, jolt = 0;
  const show = () => { el.dataset.way = way; press(buttons, way); say(text, SAYS[way]); red.setAttribute('aria-label', way === 2 ? 'Go on with all' : 'Stop all of them'); };
  const go = (n, mine) => { if (n === 2 && way !== 2) jolt = 1; if (n === 0) folk.forEach((a) => { a.here = true; }); way = n; since = 0; hold = mine ? 5 : 0; show(); if (STILL) { folk.forEach((a) => { a.here = way !== 1 || a.d > LONG * 0.45; }); frame(0, 0); } };
  buttons.forEach((b, i) => { b.onclick = () => go(i, true); }); red.onclick = () => go(way === 2 ? 0 : 2, true);
  function frame(t, dt) {
    since += dt; if (!STILL && since > LEN[way] + hold) go((way + 1) % 3); speed = STILL ? 0 : way === 2 ? 0 : speed + (1 - speed) * (1 - Math.exp(-dt * 5)); jolt *= Math.exp(-dt * 3.4);
    folk.forEach(({ g, ...a }, i) => {
      const it = folk[i]; it.d += dt * 118 * speed; if (it.d >= LONG) { it.d -= LONG; it.here = way !== 1; }
      const [x, y] = spot(a.k, it.d), edge = clamp(it.d / 26) * clamp((LONG - it.d) / 40), lean = jolt > 0.02 ? Math.cos((1 - jolt) * 16) * 26 * jolt : Math.sin(t * 1.3 + i) * 1.6;
      const seen = it.here ? edge.toFixed(1) : 0; if (it.seen !== seen) { it.seen = seen; g.style.opacity = seen; } at(g, `translate(${x.toFixed(1)}px, ${(y - 620 + (way === 2 ? 0 : Math.sin(t * 5 + hash(i) * 6) * 1.2)).toFixed(1)}px) rotate(${lean.toFixed(1)}deg)`);
    });
    waiting.forEach((g, i) => { const [x, y] = spot(+g.dataset.lane, 0); at(g, `translate(${(x - 62 - (i % WAITING) * 46).toFixed(1)}px, ${(y - 620 - (way === 1 ? Math.abs(Math.sin(t * 6 + i)) * 4 : 0)).toFixed(1)}px) rotate(${(Math.sin(t * 1.4 + i) * 2).toFixed(1)}deg)`); });
    const q = STILL ? [way === 2, way === 1, 0] : [way === 2 && since < 1.8, way === 1 && since > 0.6 && since < 3, way === 1 && since > 2.2 && since < 5]; quotes.forEach((g, i) => on(g, 'data-on', q[i]));
  }
  show(); frame(0, 0); timeline({ el, frame });
}
