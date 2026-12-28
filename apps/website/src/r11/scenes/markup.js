// The markup live scenes are written with. Pure: a page's HTML is rendered from it at build time, so it reads no browser state.
import { treeMark } from '../engines/tree-mark.js';

/** An agent's or service's logo, in its own colour when it has one (home-scenes.css). */
export const mark = (id) => `<i class="mk mk--${id}">${treeMark(id)}</i>`;
export const logo = treeMark;

/** A scene's words. `more` is its one quiet link; the scene's id comes from html.js, which also names the section after the heading. */
export const head = ({ id, h2, p = '', more = '', left = false, extra = '' }) => `<div class="sc__h${left ? ' sc__h--l' : ''}"><h2 id="${id}-h">${h2}</h2>${p ? `<p>${p}</p>` : ''}${more ? `<p class="sc__more">${more}</p>` : ''}${extra}</div>`;

export const cursor = (hue = 'claude') => `<svg width="22" height="24" viewBox="0 0 18 20" aria-hidden="true"><path d="M2 1.6 15.6 9.3 9.4 10.9 6.3 16.6z" fill="var(--${hue})" stroke="var(--bg)" stroke-width="1.4" stroke-linejoin="round"/></svg>`;

/** What else is true about a scene: two to four short facts, set apart from it and quieter (.sc-facts in scenes.css). Each is [title, text]. */
export const facts = (list) => `<ul class="sc-facts">${list.map(([title, text]) => `<li><b>${title}</b><span>${text}</span></li>`).join('')}</ul>`;
