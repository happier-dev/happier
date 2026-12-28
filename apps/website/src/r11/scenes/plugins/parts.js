// What several scenes of the Plugins page share: a logo of any service Happier knows, a row of keys, and a line that keeps its room.
import { icon, mark as flat } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';

/** A service's logo as a flat shape in the colour of the text around it; `i:lock` is one of the app's own signs. */
export const sign = (id, size = 22) => `<i class="pl-m">${id.startsWith('i:') ? icon(id.slice(2), size) : flat(id, size)}</i>`;
/** One choice out of a few. `at` is the pressed one. */
export const keys = (label, names, at) => `<div class="pl-k" role="group" aria-label="${label}">${names.map((n, i) => `<button type="button" aria-pressed="${i === at}">${n}</button>`).join('')}</div>`;
/** The one line under a scene. Every line it can show keeps its room, so nothing moves. */
export const line = (all, at) => `<p class="pl-s ed-reserve"><span>${all[at]}</span>${reserveHTML(all)}</p>`;
/** Writes that line; once somebody has pressed something it is read out too. */
export const speak = (node, html, aloud) => { if (aloud) node.setAttribute('aria-live', 'polite'); if (node.dataset.h !== html) { node.dataset.h = html; node.innerHTML = html; } };
