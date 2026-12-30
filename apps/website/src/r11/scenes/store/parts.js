// What the Store and Your Home scenes share: a stage as wide as the screen, somebody or something standing at a place on it, and the row of things to
// press with the line under it. Styles: public/r11/styles/shared/stage.css.
import { reserveHTML } from '../../engines/reserve.js';
export { robot } from '../always-on/parts.js';
export { person, somebody } from '../teams/people.js';

/** A drawing inside a drawing: its left edge at x, its lower edge at y. */
export const put = (svg, x, y, w, h) => svg.replace('<svg ', `<svg x="${x}" y="${y - h}" width="${w}" height="${h}" `);
/** The stage: x runs from -1300 to 1300 with 0 in the middle, y from 0 to `h`. `over` is HTML in the same measure. */
export const stage = (cls, h, art, over = '') => `<div class="sg ${cls}" style="--h:${h}px"><div class="sg__w"><svg viewBox="-1300 0 2600 ${h}" aria-hidden="true">${art}</svg>${over}</div></div>`;
export const quote = (text, x, y, cls = '', on = false) => `<p class="sg-q ${cls}"${on ? ' data-on' : ''} style="left:${x}px;top:${y}px">${text}</p>`;
export const keys = (label, list, on = 0) => `<div class="sg-k" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${x}</button>`).join('')}</div>`;
export const say = (list, first = list[0]) => `<p class="sg-say ed-reserve"><span aria-live="polite">${first}</span>${reserveHTML(list)}</p>`;
export const words = (x, y, t, { size = 15, at = 'middle', weight = 500, fill = '#2b2622', cls = '' } = {}) => `<text${cls ? ` class="${cls}"` : ''} x="${x}" y="${y}" text-anchor="${at}" font-size="${size}" font-weight="${weight}" fill="${fill}">${t}</text>`;
/** Numbers from a to b, one for each step. */
export const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
export const move = (node, x, y, r = 0, s = 1) => node.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})${r ? ` rotate(${r.toFixed(1)})` : ''}${s === 1 ? '' : ` scale(${s.toFixed(3)})`}`);
/** Writes a line only when it is another one. */
export const tell = (node, html) => { if (node.told !== html) { node.told = html; node.innerHTML = html; } };
