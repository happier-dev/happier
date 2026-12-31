// What the scenes of "App map" share: a stage 2000 wide with its middle at x = 0, somebody who says something, one row of keys and one line that keeps its room.
// On a phone and a small tablet a stage shows only a part, so a scene says where to look (`look`). CSS: .am-* in styles/features/app-map.css.
import { reserveHTML } from '../../engines/reserve.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';
import { limbs, move, n, on, reach, rest, round, shadow, tell } from '../agent-communication/parts.js';

export { arm, arms, figure, limbs, move, n, on, reach, rest, round, shadow, tell };
/** `words` lie over the drawing, each at --x, --y in its units. */
export const stage = (name, h, drawing, words = '') => `<div class="am-s ${name}" style="--h:${h}"><div class="am-p"><svg viewBox="-1000 0 2000 ${h}" aria-hidden="true">${drawing}</svg>${words}</div></div>`;
/** Something said; (x, y) is the tip of the bubble, 'am-r' puts it to the left of the tip. */
export const says = (text, x, y, cls = '') => `<p class="am-q ${cls}" style="--x:${x};--y:${y}" aria-hidden="true">${text}</p>`;
export const keys = (label, names, at = -1) => `<div class="am-k" role="group" aria-label="${label}">${names.map((t, i) => `<button type="button"${at < 0 ? '' : ` aria-pressed="${i === at}"`}>${t}</button>`).join('')}</div>`;
export const line = (all, i = 0) => `<p class="am-l ed-reserve"><span>${all[i]}</span>${reserveHTML(all)}</p>`;
/** What a phone looks at: the x that stands in its middle, never past the drawing's ends. */
export const look = (stageEl, x) => { const u = stageEl.clientHeight / +stageEl.style.getPropertyValue('--h') || 0.5, half = Math.min(1000, stageEl.clientWidth / 2 / u || 390); const v = `${Math.round(Math.max(-1000 + half, Math.min(1000 - half, x)))}`; if (stageEl.dataset.look !== v) { stageEl.dataset.look = v; stageEl.style.setProperty('--look', v); } };
/** Moves something that is said to another place. */
export const say = (node, x, y) => { node.style.setProperty('--x', x.toFixed(0)); node.style.setProperty('--y', y.toFixed(0)); };
