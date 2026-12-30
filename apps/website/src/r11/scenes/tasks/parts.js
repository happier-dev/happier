// What the scenes of Plans and tasks share: people and agents of the Teams page as figures, one row of things to press, one thing to press at
// the scene, and the line of words under it that keeps its room.
import { TREE_MARKS_URL } from '../../engines/tree-mark.js';
import { reserveHTML } from '../../engines/reserve.js';
import { INK, agent, person } from '../teams/people.js';

/** The line under a scene; `all` is everything it will ever say, so nothing below it moves. */
export const say = (first, all = [first]) => `<p class="tk-say ed-reserve"><span>${first}</span>${reserveHTML(all)}</p>`;
/** Write a line only when it changed. */
export const tell = (node, html) => { if (node.told !== html) { node.told = html; node.innerHTML = html; } };
export const keys = (label, names, on = 0) => `<div class="tk-keys" role="group" aria-label="${label}">${names.map((n, i) => `<button type="button" aria-pressed="${i === on}">${n}</button>`).join('')}</div>`;
export const go = (text, all = [text]) => `<button type="button" class="tk-go"><span class="ed-reserve"><span>${text}</span>${reserveHTML(all)}</span></button>`;

/** A logo inside a drawing. */
export const sign = (id, x, y, size, ink) => `<svg x="${x}" y="${y}" width="${size}" height="${size}" fill="${ink}" color="${ink}"><use href="${TREE_MARKS_URL}#${id}"/></svg>`;
/** What is inside a figure's drawing, to stand in a larger one. */
export const inner = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const LEGS = '<path d="M50 132v92M71 132v92" stroke="#26241f" stroke-width="15" stroke-linecap="round"/><path d="M39 236c0-10 21-10 21 0zM61 236c0-10 21-10 21 0z" fill="#17161a"/>';
/** Somebody drawn whole, 120 by 240: a person by name, or an agent or service whose logo is its face. */
export const whole = (id) => (PEOPLE_IDS.has(id) ? inner(person(id, { full: true })) : inner(robot(id, true)));
const PEOPLE_IDS = new Set(['maya', 'jules', 'ben', 'sam', 'priya', 'ana', 'jonas', 'alex']);
export const isPerson = (id) => PEOPLE_IDS.has(id);
const FACE = { github: '#f2efe9', linear: '#8f9bff', jira: '#4c9aff', gitlab: '#fc6d26' };
function robot(id, full) {
  const ink = INK[id] || FACE[id] || '#f2efe9';
  return agent('claude', { full: true }).replaceAll(INK.claude, ink).replace(/<use href="[^"]*"\/>/, `<use href="${TREE_MARKS_URL}#${id}"/>`).replace('<path d="M32 134v-28', `${full ? LEGS : ''}<path d="M32 134v-28`);
}
/** Only a head, for a hole somebody looks through: its middle is at 0, 0 and it is about 2 wide when scaled by `s`. */
export const head = (id, s) => `<g transform="scale(${s}) translate(-60 -52)">${isPerson(id) ? inner(person(id)).replace(/<path d="M26 134[^>]*>/, '') : inner(robot(id, false))}</g>`;
/** Something said out loud; its tail is below, on the left or on the right. */
export const bubble = (text, side = 'l') => `<span class="tk-b" data-side="${side}">${text}</span>`;
