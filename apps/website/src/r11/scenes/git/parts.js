// What the Git scenes share: a stage 2000 wide with its middle at x = 0, somebody who says something, a row of keys and one line that keeps its room.
import { reserveHTML } from '../../engines/reserve.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';

export { arm, arms, figure };
/** `words` lie over the drawing, each at --x, --y in its units. */
export const stage = (name, h, drawing, words = '') => `<div class="gi-s ${name}" style="--h:${h}"><svg viewBox="-1000 0 2000 ${h}" aria-hidden="true">${drawing}</svg>${words}</div>`;
export const at = (x, y) => `style="--x:${x};--y:${y}"`;
export const says = (text, x, y, cls = '') => `<p class="gi-q ${cls}" ${at(x, y)} aria-hidden="true">${text}</p>`;
/** Somebody with hanging arms, feet on 0,0. A number is somebody without a name. */
export const stand = (who, opt) => { const a = arms(who), side = (s) => `<path d="M${s * a.dx} ${a.dy}q${s * 9} ${a.long * 0.4} ${s * 5} ${a.long * 0.8}" fill="none" stroke="${a.sleeve}" stroke-width="${a.w}" stroke-linecap="round"/><circle cx="${s * (a.dx + 5)}" cy="${a.dy + a.long * 0.8}" r="${a.w * 0.55}" fill="${a.hand}"/>`; return figure(who, opt) + side(-1) + side(1); };
export const keys = (label, names, on = -1) => `<div class="gi-k" role="group" aria-label="${label}">${names.map((n, i) => `<button type="button"${on < 0 ? '' : ` aria-pressed="${i === on}"`}>${n}</button>`).join('')}</div>`;
export const line = (all, i = 0) => `<p class="gi-l ed-reserve"><span>${all[i]}</span>${reserveHTML(all)}</p>`;
/** Writes the line; once somebody has pressed something it is read out, too. */
export const tell = (node, html, aloud) => { if (aloud) node.setAttribute('aria-live', 'polite'); if (node.dataset.h !== html) { node.dataset.h = html; node.innerHTML = html; } };
/** A key that can't be pressed any more hands the keyboard on to the one that is next. */
export const pass = (from, to) => { if (document.activeElement === from) { from.disabled = false; to.focus(); from.disabled = true; } };
export const n = (v) => v.toFixed(1);
