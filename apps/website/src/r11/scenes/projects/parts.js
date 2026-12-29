// What the Projects scenes share: figures that can walk, sit and dance, speech, a wide stage, and one row of things to press.
import { person, sign } from '../teams/people.js';

/** Somebody 120 wide and 240 tall, feet on the bottom edge. Legs, arms and head are groups of their own (.pj-l, .pj-a, .pj-h), so a scene can
 *  move them. `on` is drawn over the shirt, `hat` over the hair, `hold` in the right hand (which hangs at 94, 152). */
export function figure(who, { on = '', hat = '', hold = '', legs = '#2c3242' } = {}) {
  const body = person(who), cloth = body.match(/<path d="M26 134[^>]*fill="([^"]+)"/)[1], skin = body.match(/<rect x="52" y="68"[^>]*fill="([^"]+)"/)[1], inner = body.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const leg = (x, n) => `<g class="pj-l pj-l--${n}" style="transform-origin:${x}px 152px"><path d="M${x} 150v78" stroke="${legs}" stroke-width="18" stroke-linecap="round"/><path d="M${x - 10} 238c0-11 20-11 20 0z" fill="#17161a"/></g>`;
  const arm = (x, d, n, more = '') => `<g class="pj-a pj-a--${n}" style="transform-origin:${x}px 102px"><path d="M${x} 104q${d * 7} 22 ${d * 5} 44" fill="none" stroke="${cloth}" stroke-width="14.5" stroke-linecap="round"/><circle cx="${x + d * 5}" cy="150" r="7.5" fill="${skin}"/>${more}</g>`;
  return `<svg class="pj-p" viewBox="0 0 120 240" aria-hidden="true">${leg(50, 1)}${leg(71, 2)}${arm(33, -1, 1)}<path d="M27 100c0-14 13-20 25-20h16c12 0 25 6 25 20v50c0 12-66 12-66 0z" fill="${cloth}"/>${on}${arm(88, 1, 2, hold)}
    <g class="pj-h" style="transform-origin:60px 82px"><svg x="-10" y="-20" width="140" height="106" viewBox="-10 -20 140 106">${inner}</svg>${hat}</g></svg>`;
}
/** An agent's logo, `s` wide, with its top left corner at x, y of the drawing around it. */
export const badge = (id, x, y, s, ink) => sign(id, x, y, s, ink);

/** What somebody says. `x`, `y` is where the tail points, in the stage's own units; `side` is where the words go from there. */
export const says = (text, x, y, { side = 'r', cls = '' } = {}) => `<p class="pj-b pj-b--${side} ${cls}" style="--x:${x}px;--y:${y}px"><span>${text}</span></p>`;

/** A stage as wide as the screen. Everything on it is placed from the middle; the drawing behind it is 2600 wide. */
export const stage = (cls, inner) => `<div class="pj-s ${cls}"><div class="pj-w">${inner}</div></div>`;
export const wide = (cls, h, inner) => `<svg class="pj-bg ${cls}" viewBox="-1300 0 2600 ${h}" width="2600" height="${h}" aria-hidden="true">${inner}</svg>`;

export const keys = (label, list, on = 0) => `<div class="pj-k" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${x}</button>`).join('')}</div>`;
/** Swings a figure's limbs as somebody who walks: `t` is where in the step, `k` how far. */
export function walk(node, t, k = 1) {
  const [l1, l2, a1, a2] = ['.pj-l--1', '.pj-l--2', '.pj-a--1', '.pj-a--2'].map((s) => (node[s] ||= node.querySelector(s))), s = Math.sin(t);
  l1.style.transform = `rotate(${(s * 26 * k).toFixed(1)}deg)`; l2.style.transform = `rotate(${(-s * 26 * k).toFixed(1)}deg)`; a1.style.transform = `rotate(${(-s * 34 * k).toFixed(1)}deg)`; a2.style.transform = `rotate(${(s * 22 * k).toFixed(1)}deg)`;
}
