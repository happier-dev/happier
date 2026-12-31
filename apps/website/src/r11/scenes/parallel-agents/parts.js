// What the scenes of "Parallel agents" share: a stage as wide as the screen whose middle is x = 0, agents as small robots, computers with a face,
// things that are said, one row of controls and one line. CSS: .pa-* in styles/features/parallel-agents.css.
import { reserveHTML } from '../../engines/reserve.js';
import { sign } from '../teams/people.js';

/** The coat and the logo's colour on the dark face. The same ten everywhere on this page. */
const LOOK = { claude: ['#e5794e', '#f09a72'], codex: ['#e9e4d8', '#f6f3ec'], antigravity: ['#6f92f5', '#9db6ff'], opencode: ['#cdbf9f', '#f6f3ec'], cursor: ['#8fb8a4', '#f6f3ec'], grok: ['#b7a6d8', '#f6f3ec'] };
export const TEN = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'codex', 'claude', 'grok', 'antigravity', 'claude'];
export const coat = (id) => LOOK[id][0];
/** Only the head, 100 by 74, its chin on the bottom edge. */
const HEAD = (id) => `<path d="M50 22V9" stroke="#2c2f45" stroke-width="3.500"/><circle cx="50" cy="8" r="5.500" fill="${coat(id)}"/><rect x="13" y="18" width="74" height="55" rx="18" fill="${coat(id)}"/><rect x="20" y="24.500" width="60" height="42" rx="12" fill="#1a1c2e"/>`;
export const head = (id, more = '') => `<svg class="pa-h" viewBox="0 0 100 74" aria-hidden="true">${HEAD(id)}<g class="pa-h__s">${sign(id, 35, 30.5, 30, LOOK[id][1])}</g>${more}</svg>`;
/** The whole agent, 100 by 130, its feet on the bottom edge. */
export const bot = (id, more = '') => `<svg class="pa-r" viewBox="0 0 100 130" aria-hidden="true"><path class="pa-r__l" d="M40 104v18" stroke="#2c2f45" stroke-width="12" stroke-linecap="round"/><path class="pa-r__l pa-r__l--2" d="M60 104v18" stroke="#2c2f45" stroke-width="12" stroke-linecap="round"/><path d="M50 14V5" stroke="#2c2f45" stroke-width="3"/><circle cx="50" cy="5" r="4.500" fill="${coat(id)}"/><rect x="25" y="62" width="50" height="50" rx="14" fill="${coat(id)}"/><rect x="43" y="56" width="14" height="9" fill="#2c2f45"/><rect x="19" y="12" width="62" height="47" rx="15" fill="${coat(id)}"/><rect x="25" y="17.500" width="50" height="36" rx="10" fill="#1a1c2e"/>${sign(id, 37, 22.5, 26, LOOK[id][1])}<g class="pa-r__a"><path d="M27 72q-12 8-10 22" fill="none" stroke="${coat(id)}" stroke-width="9" stroke-linecap="round"/><circle cx="17" cy="95" r="6" fill="#2c2f45"/></g><g class="pa-r__a pa-r__a--2"><path d="M73 72q12 8 10 22" fill="none" stroke="${coat(id)}" stroke-width="9" stroke-linecap="round"/><circle cx="83" cy="95" r="6" fill="#2c2f45"/></g>${more}</svg>`;

/** Hundreds of them: each maker's agent is drawn once (SYMBOLS, in the opening) and used again. A crowd is one picture that is painted once and only leans,
 *  so two hundred cost no more than one. `spots` are [x, feet, width, agent]; x and feet are measured in the stage. */
const KINDS = Object.keys(LOOK);
export const SYMBOLS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${KINDS.map((id) => `<symbol id="pa-one-${id}" viewBox="0 0 100 130" overflow="visible">${bot(id).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</symbol>`).join('')}</defs></svg>`;
export const kind = (n) => TEN[(n * 7 + Math.floor(n / 10) * 3) % 10];
export const many = (spots) => spots.map(([x, y, w, id]) => `<use href="#pa-one-${id}" x="${(x - w / 2).toFixed(1)}" y="${(y - w * 1.3).toFixed(1)}" width="${w}" height="${(w * 1.3).toFixed(1)}"/>`).join('');

/** A stage `h` high. `back` and `front` are drawn from x -1300 to 1300, `html` stands between them at the same places. */
const draw = (h, inner, cls) => `<svg class="${cls}" viewBox="-1300 0 2600 ${h}" aria-hidden="true">${inner}</svg>`;
export const stage = (h, back, html = '', front = '') => `<div class="pa-s" style="--h:${h}"><div class="pa-w">${draw(h, back, 'pa-v')}${html}${front ? draw(h, front, 'pa-v pa-v--f') : ''}</div></div>`;
/** Something that stands at (x, y), its feet in the middle below, `w` wide. */
export const put = (cls, x, y, w, inner, more = '') => `<i class="pa-p ${cls}" style="left:${x - w / 2}px;bottom:calc(var(--h) * 1px - ${y}px);width:${w}px"${more}>${inner}</i>`;
/** The same thing, already moved to where it stands without a script. */
export const moved = (html, css) => html.replace('style="', `style="${css};`);
/** Something said at (x, y), the tip of the bubble. */
export const quote = (cls, x, y, text, right = false) => `<p class="pa-q ${cls}" style="${right ? `right:${-x}px` : `left:${x}px`};bottom:calc(var(--h) * 1px - ${y}px)"${right ? ' data-r' : ''}>${text}</p>`;
export const keys = (label, list, at = 0) => `<div class="pa-k" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === at}">${x}</button>`).join('')}</div>`;
/** The one line under a scene; `all` are the lines it can say, so the page never moves. */
export const line = (first, all = []) => `<p class="pa-say ed-reserve"><span aria-live="polite">${first}</span>${reserveHTML([first, ...all])}</p>`;
export const T = (x, y, t, { size = 15, at = 'middle', weight = 500, fill = '#2b2622', font = 'Inter, sans-serif' } = {}) => `<text x="${x}" y="${y}" text-anchor="${at}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="${font}">${t}</text>`;
export const on = (node, name, yes) => { if (node.hasAttribute(name) !== !!yes) node.toggleAttribute(name, !!yes); };
export const say = (node, html) => { if (node.said !== html) { node.said = html; node.innerHTML = html; } };
export const at = (node, transform) => { if (node.put !== transform) { node.put = transform; node.style.transform = transform; } };
