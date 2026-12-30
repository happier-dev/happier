// Walruses asleep in a heap. When one turns over, everybody who leans on it turns over, too: that is what a formula does. Press a price and it
// rolls onto its other side with a new number; the total rolls after it, then the deposit on the next sheet. The sums are real.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, timeline } from '../scene.js';

const euro = (v) => `€${Number.isInteger(v) ? v : v.toFixed(2)}`;
/** Four prices with another one on their other side; what is made of them; and two that have nothing to do with it. */
const PRICES = [['Bread', 48, 52, -455], ['Cakes', 96, 88, -222], ['Coffee', 24, 30, 11], ['Delivery', 91, 19, 244]];
const REST = [['Logo', 'Rye', -900, 262, 210], ['Closed on', 'Sunday', -1140, 262, 210]];
let n = 0;
/** A walrus on its back, 240 by 140. Its belly shows two lines: what it is, and the number. */
const walrus = (name, value, big) => { n += 1; const text = (y) => `<g transform="translate(0 ${y})"><ellipse cx="142" cy="84" rx="74" ry="42" fill="#d9a988"/><text x="142" y="72" text-anchor="middle" font-size="${big ? 13 : 16}" font-weight="500" fill="#5a3022">${name}</text><text class="wl-v" x="142" y="103" text-anchor="middle" font-size="${big ? 31 : 30}" font-weight="700" fill="#33180f">${value}</text></g>`;
  return `<svg viewBox="0 0 240 140" aria-hidden="true"><g class="wl-b"><path d="M206 98c14-22 34-28 33-14-1 9-10 10-10 16s11 6 10 14c-2 13-24 6-34-6z" fill="#8a5440"/><path d="M50 58C76 24 196 14 216 78c10 34-12 54-52 54H64c-34 0-44-36-14-74z" fill="#a4664c"/><clipPath id="wl-c${n}"><path d="M50 58C76 24 196 14 216 78c10 34-12 54-52 54H64c-34 0-44-36-14-74z"/></clipPath><g clip-path="url(#wl-c${n})"><g class="wl-t">${text(0)}${text(126)}<path d="M60 146q80-16 150 0" fill="none" stroke="#8a5440" stroke-width="5"/></g></g></g>
  <path class="wl-fl" d="M86 118c4 18 28 22 32 12 2-8-12-20-24-22z" fill="#8a5440"/><g class="wl-h"><circle cx="46" cy="82" r="38" fill="#b0725a"/><path d="M27 100l-5 32q9 2 12-4l5-26zM52 102l5 28q8-2 8-9l-4-22z" fill="#fff7e4"/><ellipse cx="32" cy="96" rx="17" ry="14" fill="#dcb196"/><ellipse cx="57" cy="96" rx="17" ry="14" fill="#dcb196"/><ellipse cx="44" cy="84" rx="9" ry="6" fill="#4a261b"/><path d="M24 94h.1M30 100h.1M36 94h.1M53 94h.1M59 100h.1M65 94h.1" stroke="#7a4a38" stroke-width="3.500" stroke-linecap="round"/><g class="wl-z"><path d="M22 70q7 6 13 0M54 70q7 6 13 0" fill="none" stroke="#4a261b" stroke-width="3.500" stroke-linecap="round"/></g><g class="wl-o"><circle cx="29" cy="69" r="6" fill="#fff"/><circle cx="29" cy="70" r="3.200" fill="#2a130c"/><circle cx="61" cy="69" r="6" fill="#fff"/><circle cx="61" cy="70" r="3.200" fill="#2a130c"/><path d="M20 58l14 5M70 58l-14 5" stroke="#4a261b" stroke-width="4" stroke-linecap="round"/></g></g></svg>`; };
const sum = (at) => PRICES.reduce((s, p, i) => s + p[1 + at[i]], 0);
const line = (i, at, was) => `<b>${PRICES[i][0]} is ${euro(PRICES[i][1 + at[i]])}.</b> The total is now ${euro(sum(at))}. It was ${euro(was)}.`;
const NOW = [0, 0, 0, 1], floe = (x, y, w, d) => `<path d="M${x} ${y}h${w}l-26 ${d}q-${w / 4} 16-${w / 2 - 26} 8t-${w / 2 - 26}-8z" fill="var(--ice-2)"/><path d="M${x + 14} ${y - 20}h${w - 28}l14 20h-${w}z" fill="var(--ice)"/>`;
const SEA = `<svg class="wl-bg" viewBox="-1300 0 2600 480" aria-hidden="true"><path d="M-1300 160l130-70 90 44 150-90 170 104 110-42 120 54h340l150-86 120 60 160-96 190 118 100-46 140 50v20z" fill="var(--berg)"/><path d="M-1300 176h2600v304h-2600z" fill="var(--sea)"/><path d="M-1100 236h70M-700 210h110M-230 204h60M320 208h90M900 232h120M1140 330h80M-560 452h80M480 456h110M-1240 420h60" stroke="var(--foam)" stroke-width="5" stroke-linecap="round"/>${floe(-1240, 396, 560, 30)}${floe(-560, 416, 1090, 36)}${floe(572, 396, 640, 30)}
  <g transform="translate(618 236)"><path d="M0 146V0" stroke="#8a5f41" stroke-width="7" stroke-linecap="round"/><path d="M3 2h92l-14 19 14 19H3z" fill="#1f8a4d"/><text x="42" y="28" text-anchor="middle" font-size="17" font-weight="600" fill="#fff">Sheet 2</text></g></svg>`;
const at = (x, bottom, w, cls, inner) => `<i class="wl__w ${cls}" style="left:${x}px;top:${bottom - w * (140 / 240)}px;width:${w}px">${inner}</i>`;

export const html = `<div class="wl"><div class="wl__s"><div class="wl__i">${SEA}${REST.map(([a, b, x, y, w]) => at(x, y + 126, w, '', walrus(a, b))).join('')}
    ${at(-206, 366, 430, 'wl__w--sum', walrus('Total', euro(sum(NOW)), true))}${PRICES.map((p, i) => at(p[3] - 6, 414, 236, 'wl__w--p', walrus(p[0], euro(p[1 + NOW[i]])))).join('')}${at(690, 390, 240, 'wl__w--half', walrus('Half now', euro(sum(NOW) / 2)))}
    <p class="wl__q">Hrrmpf.</p>${PRICES.map((p) => `<button type="button" style="left:${p[3]}px;top:284px" aria-label="Change ${p[0]}"></button>`).join('')}</div></div>
  <p class="of-say ed-reserve"><span aria-live="polite">${line(3, NOW, 259)}</span>${reserveHTML([line(3, NOW, 1259)])}</p></div>`;

/** Seconds: how long one turns, and how long until the next one notices. */
const ROLL = 0.75, LATER = [0, 0.5, 1.15];
export function mount(host) {
  const el = host.querySelector('.wl'), all = [...el.querySelectorAll('.wl__w')], pick = (s) => all.filter((x) => x.classList.contains(s)), order = [...pick('wl__w--p'), ...pick('wl__w--sum'), ...pick('wl__w--half')], quote = el.querySelector('.wl__q'), text = el.querySelector('.of-say > span'), buttons = [...el.querySelectorAll('button')];
  const parts = all.map((x) => ({ x, belly: x.querySelector('.wl-t'), head: x.querySelector('.wl-h'), v: x.querySelectorAll('.wl-v') })), six = order.map((x) => parts[all.indexOf(x)]);
  const state = [0, 0, 0, 0]; let since = 99, i = 3, wait = 0.5, turn = 0, moving = [];
  const say = (p, k, v) => { p.v[k].textContent = v; };
  const values = () => [...PRICES.map((p, k) => euro(p[1 + state[k]])), euro(sum(state)), euro(sum(state) / 2)];
  const settle = () => { values().forEach((v, k) => { say(six[k], 0, v); say(six[k], 1, v); six[k].belly.removeAttribute('transform'); six[k].x.removeAttribute('data-up'); }); moving = []; };
  const roll = (k, mine) => {
    settle(); const was = sum(state); state[k] = 1 - state[k]; i = k; since = 0; wait = mine ? 6 : 4.2; moving = [k, 4, 5]; const now = values(); moving.forEach((m) => say(six[m], 1, now[m])); text.innerHTML = line(k, state, was); quote.style.left = `${PRICES[k][3] + 10}px`; if (STILL) { settle(); since = 99; }
  };
  if (STILL) state[3] = 1; settle();
  buttons.forEach((b, k) => { b.onclick = () => roll(k, true); });
  timeline({ el, frame(t, dt) {
    if (STILL) return; since += dt; wait -= dt; if (wait <= 0) { roll([3, 1, 3, 0, 1, 0][turn % 6], false); turn += 1; }
    parts.forEach((p, k) => { p.x.style.transform = `scale(${(1 + Math.sin(t * 1.5 + k * 1.3) * 0.006).toFixed(4)}, ${(1 + Math.sin(t * 1.5 + k * 1.3) * 0.018).toFixed(4)})`; });
    moving.forEach((m, k) => {
      const p = six[m], u = clamp((since - LATER[k]) / ROLL), v = ease(u); p.belly.setAttribute('transform', `translate(0 ${(-126 * v).toFixed(1)})`); p.x.toggleAttribute('data-up', since > LATER[k] - 0.1 && since < LATER[k] + ROLL + 0.5);
      if (u > 0 && u < 1) { const w = Math.sin(u * Math.PI); p.x.style.transform = `translate(${(Math.sin(u * TURN) * 9).toFixed(1)}px, ${(-w * 13).toFixed(1)}px) scale(1, ${(1 - w * 0.07).toFixed(3)})`; p.head.setAttribute('transform', `rotate(${(-w * 16).toFixed(1)} 46 90)`); } else p.head.removeAttribute('transform');
    });
    quote.toggleAttribute('data-on', since > 0.1 && since < 1.7);
  } });
}
const TURN = Math.PI * 2;
