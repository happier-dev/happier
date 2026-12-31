// What the drawn Reviews scenes share: a stage 2000 wide with its middle at x = 0, somebody who says something, a row of keys and one line that keeps its room.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, lerp } from '../scene.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';

export { arm, arms, figure };
/** `words` lie over the drawing, each at --x, --y in its units. */
export const stage = (name, h, drawing, words = '') => `<div class="rs-s ${name}" style="--h:${h}"><div class="rs-w"><svg viewBox="-1000 0 2000 ${h}" aria-hidden="true">${drawing}</svg>${words}</div></div>`;
export const says = (text, x, y, cls = '') => `<p class="rs-q ${cls}" style="--x:${x};--y:${y}" aria-hidden="true">${text}</p>`;
export const keys = (label, names, on = 0) => `<div class="rs-k" role="group" aria-label="${label}">${names.map((name, i) => `<button type="button" aria-pressed="${i === on}">${name}</button>`).join('')}</div>`;
export const line = (all, i = 0) => `<p class="rs-l ed-reserve"><span>${all[i]}</span>${reserveHTML(all)}</p>`;
/** Writes the line; once somebody has pressed something it is read out, too. */
export const tell = (node, html, aloud) => { if (aloud) node.setAttribute('aria-live', 'polite'); if (node.said !== html) { node.said = html; node.innerHTML = html; } };
/** Somebody with hanging arms, feet on 0,0. */
export const stand = (id, opt) => { const a = arms(id), side = (s) => `<path d="M${s * a.dx} ${a.dy}q${s * 9} ${a.long * 0.4} ${s * 5} ${a.long * 0.8}" fill="none" stroke="${a.sleeve}" stroke-width="${a.w}" stroke-linecap="round"/><circle cx="${s * (a.dx + 5)}" cy="${a.dy + a.long * 0.8}" r="${a.w * 0.55}" fill="${a.hand}"/>`; return figure(id, opt) + side(-1) + side(1); };
/** Somebody's two arms as paths, moved with `reach`. */
export const limbs = (id, cls) => { const a = arms(id); return `<g class="${cls}" fill="none" stroke="${a.sleeve}" stroke-width="${a.w}" stroke-linecap="round"><path/><path/></g>`; };
export const reach = (paths, id, [lx, ly], [rx, ry]) => { const a = arms(id); paths[0].setAttribute('d', arm(-a.dx, a.dy, lx, ly, a.long, -1)); paths[1].setAttribute('d', arm(a.dx, a.dy, rx, ry, a.long, 1)); };
/** Everything important lies within 640 of the middle. Where the screen shows less of it, the picture moves to `aim`, and no further than that edge. */
export function camera(el) {
  const world = el.querySelector('.rs-w'); let at = null;
  return (aim, dt) => {
    const half = innerWidth / 2 / (innerWidth < 820 ? 0.62 : Math.max(1, innerWidth / 2000)), room = Math.max(0, 640 - half), to = clamp(aim, -room, room);
    at = STILL || at === null || !room ? to : lerp(at, to, 1 - Math.exp(-dt * 6)); const move = Math.abs(at) < 0.05 ? '' : `translateX(calc(${n(-at)} * var(--u)))`; if (world.was !== move) { world.was = move; world.style.transform = move; }
  };
}
export const n = (v) => v.toFixed(1);
export const put = (node, transform) => { if (node.was !== transform) { node.was = transform; node.setAttribute('transform', transform); } };
export const lit = (node, yes) => { if (node.hasAttribute('data-on') !== !!yes) node.toggleAttribute('data-on', !!yes); };
