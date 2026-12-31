// What the scenes of "Agents that ask" share: a stage 2000 wide with its middle at x = 0, somebody who says something, one row of keys and one line that keeps
// its room. People and agents are the crew's (home/scenes/crew/parts.js). CSS: .ac-* in styles/features/agent-communication.css.
import { reserveHTML } from '../../engines/reserve.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';
import { sign } from '../teams/people.js';

export { arm, arms, figure, sign };
export const n = (v) => v.toFixed(1);
/** `words` lie over the drawing, each at --x, --y in its units. */
export const stage = (name, h, drawing, words = '') => `<div class="ac-s ${name}" style="--h:${h}"><svg viewBox="-1000 0 2000 ${h}" aria-hidden="true">${drawing}</svg>${words}</div>`;
/** Something said; (x, y) is the tip of the bubble, `cls` 'ac-r' puts it to the left of the tip. */
export const says = (text, x, y, cls = '') => `<p class="ac-q ${cls}" style="--x:${x};--y:${y}" aria-hidden="true">${text}</p>`;
export const keys = (label, names, at = -1) => `<div class="ac-k" role="group" aria-label="${label}">${names.map((t, i) => `<button type="button"${at < 0 ? '' : ` aria-pressed="${i === at}"`}>${t}</button>`).join('')}</div>`;
export const line = (all, i = 0) => `<p class="ac-l ed-reserve"><span>${all[i]}</span>${reserveHTML(all)}</p>`;
/** Writes the line; once somebody has pressed something it is read out, too. */
export const tell = (node, html, aloud) => { if (aloud) node.setAttribute('aria-live', 'polite'); if (node.dataset.h !== html) { node.dataset.h = html; node.innerHTML = html; } };
export const on = (node, name, yes) => { if (node.hasAttribute(name) !== !!yes) node.toggleAttribute(name, !!yes); };
export const move = (node, transform) => { if (node.at !== transform) { node.at = transform; node.setAttribute('transform', transform); } };

/** The two arms of somebody whose feet are on (x, y): one group a hand, first the left one as you see it. */
export const limbs = (who, x, y, cls) => { const a = arms(who); return `<g class="${cls}" fill="none" stroke-width="${a.w}" stroke-linecap="round">${[-1, 1].map((s) => { const [hx, hy] = rest(who, x, y, s); return `<g><path d="${arm(x + s * a.dx, y + a.dy, hx, hy, a.long, -s)}" stroke="${a.sleeve}"/><circle cx="${n(hx)}" cy="${n(hy)}" r="${n(a.w * 0.55)}" fill="${a.hand}"/></g>`; }).join('')}</g>`; };
/** Where a hand hangs when it has nothing to do. */
export const rest = (who, x, y, s) => { const a = arms(who); return [x + s * (a.dx + 8), y + a.dy + a.long * 0.85]; };
/** Moves one arm of `who`: side -1 or 1, a hand at hx, hy. The elbow always points away from the body. */
export const reach = (node, who, x, y, s, hx, hy) => { const a = arms(who); node.firstChild.setAttribute('d', arm(x + s * a.dx, y + a.dy, hx, hy, a.long, hy < y + a.dy ? s : -s)); node.lastChild.setAttribute('cx', n(hx)); node.lastChild.setAttribute('cy', n(hy)); };
export const round = (x, y, w, h, r) => `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1-${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1-${r}-${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r}-${r}z`;
export const shadow = (x, y, rx) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${n(rx * 0.12)}" fill="#000" opacity=".16"/>`;
