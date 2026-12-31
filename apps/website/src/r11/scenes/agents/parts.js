// What the four chapters about adding agents, helpers and roles share: a row of keys, the one line under a scene, and an agent with any logo for a face.
import { reserveHTML } from '../../engines/reserve.js';

export const keys = (label, names, at) => `<div class="ag-k" role="group" aria-label="${label}">${names.map((n, i) => `<button type="button" aria-pressed="${i === at}">${n}</button>`).join('')}</div>`;
/** Every line it can show keeps its room, so nothing moves. */
export const line = (all, at) => `<p class="ag-s ed-reserve"><span>${all[at]}</span>${reserveHTML(all)}</p>`;
/** Writes that line; once somebody has pressed something it is read out, too. */
export const speak = (node, html, aloud) => { if (aloud) node.setAttribute('aria-live', 'polite'); if (node.dataset.h !== html) { node.dataset.h = html; node.innerHTML = html; } };

const DARK = '#2c2f45';
/** An agent, 175 tall, its feet on (0, 0). `face` is its logo as a drawing 26 wide at 37, 22.5. */
export const bot = (coat, face) => `<g transform="scale(1.4) translate(-50 -124)"><path d="M40 104v15M60 104v15" stroke="${DARK}" stroke-width="12" stroke-linecap="round"/><path d="M50 14V5" stroke="${DARK}" stroke-width="3"/><circle cx="50" cy="5" r="4.500" fill="${coat}"/><rect x="25" y="62" width="50" height="50" rx="14" fill="${coat}"/><rect x="43" y="56" width="14" height="9" fill="${DARK}"/><rect x="19" y="12" width="62" height="47" rx="15" fill="${coat}"/><rect x="25" y="17.500" width="50" height="36" rx="10" fill="#1a1c2e"/>${face}</g>`;
/** A short straight arm from the shoulder of an agent (175 tall) to its hand. */
export const reach = (sx, hx, hy, coat, extra = '') => `<path ${extra} d="M${sx} -74L${hx} ${hy}" stroke="${coat}" stroke-width="12.600" stroke-linecap="round"/><circle cx="${hx}" cy="${hy}" r="8.500" fill="${DARK}"/>`;
