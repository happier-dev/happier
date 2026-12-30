// The app as a computer shows it, for the scenes of Voice and Voice control: the window with its rail, its list and one page, the bar you talk
// to over any program, and the pointer that is not yours. Drawn from the real captures (media/voice-control). Rules: styles/shared/voice-app.css.
import { icon } from '../../engines/aui.js';
import { voice } from './parts.js';

const LOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="6" fill="currentColor"/><path d="M7.5 11c.4 6 8.6 6 9 0" fill="none" stroke="var(--vx-side)" stroke-width="2.4" stroke-linecap="round"/></svg>';
const RAIL = ['chat', 'bell', 'folder', 'workflow', 'activity', 'server', 'more'];
/** One line of the list beside a page. The one you are on has `on`. */
const line = ([g, name, note], on) => `<li${on ? ' data-on' : ''}>${icon(g, 15)}<span>${name}</span>${note ? `<small>${note}</small>` : ''}</li>`;
/** A window of the app: `tab` [glyph, name], `list` its title, `items` [glyph, name, note], `on` the open one, `page` what is on it. */
export const app = ({ tab: [g, name], list, items, on = 0, rail = 0, page, side = '', attrs = '' }) => `<div class="vx" ${attrs}>
  <div class="vx__top">${LOGO}<span>${icon('chevR', 14)}</span><b>${icon(g, 14)}${name}</b></div>
  <ul class="vx__rail" aria-hidden="true">${RAIL.map((r, i) => `<li${i === rail ? ' data-on' : ''}>${icon(r, 15)}</li>`).join('')}</ul>
  <div class="vx__list" aria-hidden="true"><p>${list}</p><ul>${items.map((it, i) => line(it, i === on)).join('')}</ul></div>
  <div class="vx__page">${page}</div>${side}</div>`;
/** The bar you talk to: what you said below, what Voice says or asks above it. */
export const bar = (said, body = '', attrs = '') => `<div class="vx-bar" ${attrs}>${body}<p class="vx-bar__you">${voice(26)}<span>${said}</span></p></div>`;
/** Happier's own pointer, with its name on it. */
export const pointer = (name = 'Happier') => `<span class="vx-me" aria-hidden="true"><svg width="20" height="22" viewBox="0 0 18 20"><path d="M2 1.6 15.6 9.3 9.4 10.9 6.3 16.6z" fill="var(--vx-me)" stroke="var(--vx-edge)" stroke-width="1.4" stroke-linejoin="round"/></svg><em>${name}</em></span>`;
/** The bar at the top of a Mac's screen. */
export const menubar = (program, menus, clock = 'Mon 09:41') => `<p class="vx-mac" aria-hidden="true"><b>${program}</b>${menus.map((m) => `<span>${m}</span>`).join('')}<time>${clock}</time></p>`;
export { icon };
