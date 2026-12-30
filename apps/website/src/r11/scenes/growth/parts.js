// What the Growth scenes share: somebody standing in a drawing, the eight networks as you know them, and one quiet row of things to press.
import { reserveHTML } from '../../engines/reserve.js';
import { MARKS } from '../../engines/marks-r11.js';
import { SOCIAL } from '../../engines/works-with.js';
import { agent, person } from '../teams/people.js';

export { reserveHTML };
/** A person or an agent inside a drawing: `h` is how tall, (x, y) is where the feet are. */
const put = (svg, x, y, h, box) => svg.replace('<svg class="', `<svg x="${(x - (h * 120) / box / 2).toFixed(1)}" y="${(y - h).toFixed(1)}" width="${((h * 120) / box).toFixed(1)}" height="${h}" class="`);
export const stands = (who, x, y, h, o = {}) => put(person(who, { full: true, ...o }), x, y, h, 240);
export const bust = (who, x, y, h) => put(person(who), x, y, h, 132);
/** The agent, in a light coat so that it is seen on every ground. */
export const helper = (id, x, y, h) => put(agent(id).replaceAll('#3b3833', '#f1ebdf').replace('#2a2825', '#cfc6b4').replace('#6b655d', '#cfc6b4'), x, y, h, 132);
/** The logo of a coffee roaster called Northwind, whose site every scene on this page is about. */
export const NORTH = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><circle r="10" fill="#fff"/><path d="M-4 5v-10l8 10v-10" fill="none" stroke="#2a4a3c" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></g>`;

/** The networks the plugin posts to, each on its own tile. */
export const NETS = SOCIAL.map(({ id, name }) => ({ id, name }));
export const glyph = (id) => `<svg viewBox="${MARKS[id].viewBox}" fill="currentColor" aria-hidden="true">${MARKS[id].markup}</svg>`;
export const net = (id) => `<i class="gnet gnet--${id}">${glyph(id)}</i>`;

export const keys = (label, list, on = 0) => `<div class="g-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
/** The one line under a scene. It keeps the room of its longest wording. */
export const told = (first, all) => `<p class="g-told ed-reserve"><span aria-live="polite">${first}</span>${reserveHTML(all)}</p>`;
