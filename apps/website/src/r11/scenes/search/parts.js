// What the Search scenes share: the app's own search field and result row, its Find bar, and a row of things to press.
import { icon, mark } from '../../engines/aui.js';

const glyph = (g, size = 16) => (g.startsWith('m:') ? mark(g.slice(2), size) : icon(g, size));
const key = (text) => `<kbd>${text}</kbd>`;
/** The field on top of Search, with what has been typed and the key that opens it. */
export const field = ({ typed = '', chip = '', hint = '⌘K' } = {}) => `<div class="aui se-q">${icon('search', 18)}<span class="se-q__t"><span data-typed>${typed}</span><i class="se-q__c"></i></span>${chip ? `<span class="se-q__k">${chip}</span>` : ''}${hint ? key(hint) : ''}</div>`;
/** One result, as Search lists it: what it is, its words with the match marked, and where it lives. */
export const hit = ({ g, title, sub, meta = '' }) => `<span class="se-r">${glyph(g, 17)}<span><b>${title}</b><small>${sub}</small></span>${meta ? `<em>${meta}</em>` : ''}</span>`;
/** The Find bar, the same one in a chat, a file, a review and a terminal. */
export const find = (word, count, buttons = false) => { const step = (name, d) => (buttons ? `<button type="button" aria-label="${name}">` : '<span>') + `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>` + (buttons ? '</button>' : '</span>'); return `<div class="aui se-f">${icon('search', 15)}<b data-word>${word}</b><small class="tnum" data-count>${count}</small>${step('Previous match', 'm6 15 6-6 6 6')}${step('Next match', 'm6 9 6 6 6-6')}</div>`; };
/** One quiet row of things to press; the pressed one is what the scene shows. */
export const keys = (label, list, on = 0) => `<div class="se-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
