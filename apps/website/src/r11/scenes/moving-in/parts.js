// What the scenes of "Moving in" share: a stage 2000 units wide with its middle at x = 0, things that are said on it, one row of keys and one line.
import { reserveHTML } from '../../engines/reserve.js';

/** `back` is drawn first, `html` lies between it and `front`. `--u` in moving-in.css says how large a unit is, `--cam` where a phone looks. */
const draw = (h, inner, cls) => `<svg class="${cls}" viewBox="-1000 0 2000 ${h}" aria-hidden="true">${inner}</svg>`;
export const stage = (h, back, html = '', front = '') => `<div class="mi-s" style="--h:${h}"><div class="mi-w">${draw(h, back, 'mi-v')}${html}${front ? draw(h, front, 'mi-v mi-v--f') : ''}</div></div>`;
export const at = (x, y) => `--x:${x};--y:${y}`;
/** Something said; its tip is at (x, y). */
export const quote = (cls, x, y, text, on = false) => `<p class="mi-q ${cls}" style="${at(x, y)}"${on ? ' data-on' : ''}>${text}</p>`;
export const keys = (label, names, pressed = 0) => `<div class="mi-k" role="group" aria-label="${label}">${names.map((n, i) => `<button type="button" aria-pressed="${Array.isArray(pressed) ? pressed[i] : i === pressed}">${n}</button>`).join('')}</div>`;
/** The one line under a scene; every line it can say keeps its room. */
export const line = (all, i = 0) => `<p class="mi-say ed-reserve"><span>${all[i]}</span>${reserveHTML(all)}</p>`;
export const speak = (node, html, aloud) => { if (aloud) node.setAttribute('aria-live', 'polite'); if (node.said !== html) { node.said = html; node.innerHTML = html; } };
export const on = (node, name, yes) => { if (node.hasAttribute(name) !== !!yes) node.toggleAttribute(name, !!yes); };
export const put = (node, transform) => { if (node.was !== transform) { node.was = transform; node.setAttribute('transform', transform); } };
export const n = (v) => v.toFixed(1);
/** Words on a thing. */
export const T = (x, y, text, { size = 16, fill = '#2b2622', weight = 600, anchor = 'middle' } = {}) => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" fill="${fill}">${text}</text>`;
/** Happier itself, as the smiling mark, about 100 wide with its middle at 0, 0. */
export const MARK = '<path d="M-50-50a14 14 0 0 1 14-14h20v24q0 9 9 9H7q9 0 9-9v-24h20a14 14 0 0 1 14 14v86a14 14 0 0 1-14 14h-72a14 14 0 0 1-14-14z" fill="#f7f3ea"/><path d="M-28 8q28 28 56 0" fill="none" stroke="#1d1a17" stroke-width="8" stroke-linecap="round"/>';
