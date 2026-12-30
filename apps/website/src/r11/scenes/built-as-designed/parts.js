// What the scenes of "Built as designed" share: a stage as wide as the screen whose middle is x = 0, things that are said, and one row of controls.
import { reserveHTML } from '../../engines/reserve.js';

export { person, sign } from '../teams/people.js';
export { COAT, robot } from '../always-on/parts.js';
/** A stage `h` high. `back` and `front` are drawn from x -1300 to 1300, `html` stands between them at the same places. */
export const stage = (h, back, html = '', front = '') => `<div class="bd-s" style="--h:${h}"><div class="bd-w">${draw(h, back, 'bd-v')}${html}${front ? draw(h, front, 'bd-v bd-v--f') : ''}</div></div>`;
const draw = (h, inner, cls) => `<svg class="${cls}" viewBox="-1300 0 2600 ${h}" aria-hidden="true">${inner}</svg>`;
/** Something that stands at (x, y), its feet in the middle below, `w` wide. */
export const put = (cls, x, y, w, inner) => `<i class="bd-p ${cls}" style="left:${x - w / 2}px;bottom:calc(var(--h) * 1px - ${y}px);width:${w}px">${inner}</i>`;
export const quote = (cls, x, y, text, right = false) => `<p class="bd-q ${cls}" style="${right ? `right:${-x}px` : `left:${x}px`};bottom:calc(var(--h) * 1px - ${y}px)"${right ? ' data-r' : ''}>${text}</p>`;
export const keys = (label, list, on = 0) => `<div class="bd-k" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${x}</button>`).join('')}</div>`;
/** The one line under a scene; `all` are the lines it can say, so the page never moves. */
export const line = (first, all = []) => `<p class="bd-say ed-reserve"><span aria-live="polite">${first}</span>${reserveHTML([first, ...all])}</p>`;
export const T = (x, y, t, { size = 14, at = 'start', weight = 400, fill = '#2b2622', font = 'Inter, sans-serif' } = {}) => `<text x="${x}" y="${y}" text-anchor="${at}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="${font}">${t}</text>`;
export const on = (node, name, yes) => { if (node.hasAttribute(name) !== yes) node.toggleAttribute(name, yes); };
export const say = (node, html) => { if (node.said !== html) { node.said = html; node.innerHTML = html; } };
