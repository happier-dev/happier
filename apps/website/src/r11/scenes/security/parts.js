// What the Security scenes share: one wide drawing whose middle is x = 0, speech balloons, a row of things to press and the one line under it.
import { reserveHTML } from '../../engines/reserve.js';
import { person } from '../teams/people.js';

/** The message that travels through this page, and what the relay gets of it. */
export const WORDS = 'push the hotfix branch';
export const CIPHER = 'hQx2Vb9k4Tn1Rm7c';

/** A drawing 2400 wide and `h` high. The page's CSS scales it by --k and shows as much of it as the screen is wide. */
export const stage = (h, inner, { cls = '', before = '' } = {}) => `<div class="se-s ${cls}" style="--h:${h}">${before}<svg class="se-w" viewBox="-1200 0 2400 ${h}" aria-hidden="true">${inner}</svg></div>`;
/** How far the visible part reaches to each side of the middle, in units of the drawing. */
export const reach = (el) => el.clientWidth / 2 / (parseFloat(getComputedStyle(el).getPropertyValue('--k')) || 1);
export const put = (node, x, y, turn = 0, sx = 1, sy = sx) => node.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})${turn ? ` rotate(${turn.toFixed(1)})` : ''}${sx !== 1 || sy !== 1 ? ` scale(${sx.toFixed(3)} ${sy.toFixed(3)})` : ''}`);
export const show = (node, v) => { const o = v.toFixed(2); if (node.seen !== o) { node.seen = o; node.style.opacity = o; } };
export const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
/** Somebody from the Teams page, `w` wide with the head's top near (x, y). */
export const guy = (who, x, y, w, options = {}) => person(who, options).replace('<svg class="pp"', `<svg class="pp" x="${x}" y="${y}" width="${w}" height="${(w * (options.full ? 240 : 132)) / 120}"`);

const SIZE = 17;
/** What somebody says; the tip of the balloon is at 0, 0. `side` moves the balloon over its tip. */
export const words = (text, side = 0) => {
  const lines = text.split('\n'), w = Math.max(...lines.map((l) => l.length)) * SIZE * 0.53 + 36, h = lines.length * 23 + 19, x = -w / 2 + side * (w / 2 - 26);
  return `<path d="M-9 -15L0 0L11 -15z"/><rect x="${x.toFixed(0)}" y="${-h - 13}" width="${w.toFixed(0)}" height="${h}" rx="16"/>${lines.map((l, i) => `<text x="${(x + w / 2).toFixed(0)}" y="${-h - 13 + 28 + i * 23}">${l}</text>`).join('')}`;
};
export const balloon = (cls, text, side) => `<g class="se-b ${cls}">${words(text, side)}</g>`;
export const speak = (node, text, side) => { const is = `${text}|${side}`; if (node.said !== is) { node.said = is; node.innerHTML = words(text, side); } };

export const keys = (label, list, on = 0) => `<div class="se-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on || (Array.isArray(on) && on.includes(i))}">${text}</button>`).join('')}</div>`;
export const line = (list, on = 0) => `<p class="se-say ed-reserve"><span aria-live="polite">${list[on]}</span>${reserveHTML(list)}</p>`;
/** Write the one line under a scene, only when it changed. */
export const tell = (node, inner) => { if (node.said !== inner) { node.said = inner; node.innerHTML = inner; } };
