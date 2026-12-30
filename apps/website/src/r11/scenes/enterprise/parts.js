// What the company page's scenes share: an agent that can stand and walk, one row of things to press, and the line under a scene.
import { reserveHTML } from '../../engines/reserve.js';
import { INK, agent, sign } from '../teams/people.js';

const LEGS = '<g class="en-legs"><path d="M50 132v92M71 132v92" stroke="#2a2825" stroke-width="14" stroke-linecap="round"/><path d="M39 236c0-10 21-10 21 0zM61 236c0-10 21-10 21 0z" fill="#17161a"/></g>';
const CURSOR = '#f2efe9';
/** An agent on its own two legs; `on` is drawn over its body (a name sticker, a box). */
export const walker = (id, on = '') => {
  const body = INK[id] ? agent(id, { full: true }) : agent('claude', { full: true }).replace(sign('claude', 45, 37, 30), sign(id, 45, 37, 30, CURSOR)).replaceAll(INK.claude, CURSOR);
  return body.replace('<path d="M32 134', `${LEGS}<path d="M32 134`).replace(/<\/svg>$/, `${on}</svg>`);
};
/** An agent with two arms; `up` is the one it hands things on with. */
export const robot = (id, { up = false, on = '' } = {}) => walker(id, `<path d="M33 104c-11 14-13 28-10 42${up ? 'M87 104c16-5 21-25 19-44' : 'M87 104c11 14 13 28 10 42'}" fill="none" stroke="#4a463f" stroke-width="11" stroke-linecap="round"/>${on}`);
/** Something drawn onto a finished figure: a hat, a tie, what is in the hand. */
export const wear = (svg, on) => svg.replace(/<\/svg>$/, `${on}</svg>`);
/** What is inside a figure's drawing, to place it in a larger one. */
export const inner = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

export const keys = (label, list, on = 0) => `<div class="en-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
export const go = (text, all = [text]) => `<button type="button" class="en-go"><span class="ed-reserve"><span>${text}</span>${reserveHTML(all)}</span></button>`;
/** The line under a scene keeps the height of its longest text. */
export const say = (first, all) => `<p class="en-say ed-reserve"><span aria-live="polite">${first}</span>${reserveHTML(all)}</p>`;
/** Write a line only when it changed. */
export const tell = (node, html) => { if (node.innerHTML !== html) node.innerHTML = html; };
