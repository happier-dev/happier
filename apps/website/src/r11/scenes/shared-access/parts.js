// What the scenes about shared access have in common (this page, and one each on Providers, Secrets, Deployments and Databases): a stage as wide
// as the screen whose middle is x = 0, people and agents who can use their hands, things that are said, one row of controls and one line.
// CSS: .sa-* in styles/shared/shared-access.css; a unit of the drawing is `--u`.
import { reserveHTML } from '../../engines/reserve.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';
import { TREE_MARKS_URL } from '../../engines/tree-mark.js';

export { arm, arms, figure, isAgent } from '../../home/scenes/crew/parts.js';
export { person } from '../teams/people.js';

/** A stage `h` high, drawn from x -1300 to 1300 and from y `top` on. `words` lie over it: `quote`, or anything with `at(x, y)`. `behind` is a canvas. */
export const stage = (h, drawing, words = '', { top = 0, behind = '' } = {}) => `<div class="sa-s" style="--h:${h};--top:${top}">${behind}<svg class="sa-d" viewBox="-1300 ${top} 2600 ${h}" aria-hidden="true">${drawing}</svg>${words}</div>`;
export const at = (x, y) => `--x:${x};--y:${y}`;
/** Something said, the tip of its bubble at (x, y). `side`: 'l' or 'r' for a bubble that leans to that side of its tip. */
export const quote = (cls, x, y, text, side = '') => `<p class="sa-q ${cls}" style="${at(x, y)}"${side ? ` data-${side}` : ''}>${text}</p>`;
/** `on` is the one that is chosen; without it these are things to do, not choices. */
export const keys = (label, list, on) => `<div class="sa-k" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button"${on === undefined ? '' : ` aria-pressed="${i === on}"`}>${x}</button>`).join('')}</div>`;
/** The one line under a scene; `all` are the lines it can say, so the page never moves. */
export const line = (first, all = []) => `<p class="sa-say ed-reserve"><span aria-live="polite">${first}</span>${reserveHTML([first, ...all])}</p>`;

export const on = (node, name, yes) => { if (node.hasAttribute(name) !== !!yes) node.toggleAttribute(name, !!yes); };
export const say = (node, html) => { if (node.said !== html) { node.said = html; node.innerHTML = html; } };
/** An SVG transform, written only when it changed. */
export const put = (node, transform) => { if (node.put !== transform) { node.put = transform; node.setAttribute('transform', transform); } };
export const n1 = (v) => v.toFixed(1);
/** A logo, `s` wide, its middle at (x, y). */
export const logo = (id, x, y, s, ink) => `<svg x="${x - s / 2}" y="${y - s / 2}" width="${s}" height="${s}" fill="${ink}" color="${ink}"><use href="${TREE_MARKS_URL}#${id}"/></svg>`;
export const text = (x, y, t, { size = 16, anchor = 'middle', weight = 600, fill = '#2b2622' } = {}) => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="Inter, sans-serif">${t}</text>`;

/** Where the hands hang when nobody says otherwise. */
export const HANG = (id) => { const { dx, dy, long } = arms(id); return [[-dx - 8, dy + long * 0.93], [dx + 8, dy + long * 0.93]]; };
/** Somebody with their feet on (0, 0): `l` and `r` are where the hands are, in the figure's own size. `held` is in the right hand, `lheld` in the left. */
export function actor(id, { x = 0, y = 0, k = 1, legs = true, cls = '', l, r, held = '', lheld = '', wear = '', attrs = '' } = {}) {
  const a = arms(id), [hl, hr] = HANG(id), L = l || hl, R = r || hr;
  const one = (s, [hx, hy], h) => `<g class="sa-a__h" transform="translate(${hx} ${hy})">${h}</g><path class="sa-a__a" d="${arm(s * a.dx, a.dy, hx, hy, a.long, s)}" fill="none" stroke="${a.sleeve}" stroke-width="${a.w}" stroke-linecap="round"/><circle class="sa-a__p" cx="${hx}" cy="${hy}" r="${n1(a.w * 0.54)}" fill="${a.hand}"/>`;
  return `<g class="sa-a ${cls}" transform="translate(${x} ${y}) scale(${k})"${attrs}>${figure(id, { legs })}${wear}<g>${one(-1, L, lheld)}</g><g>${one(1, R, held)}</g></g>`;
}
/** The same somebody in the browser. `pose` says where they are and what their hands do; what it leaves out stays as it was. */
export function rig(node, id) {
  const a = arms(id), sides = [...node.children].slice(-2).map((g, i) => ({ s: i ? 1 : -1, arm: g.querySelector('.sa-a__a'), palm: g.querySelector('.sa-a__p'), held: g.querySelector('.sa-a__h') })), rest = HANG(id), now = { x: 0, y: 0, k: 1, turn: 0, flip: 1, l: rest[0], r: rest[1], bend: [-1, 1] };
  return { node, now, pose(to) {
    Object.assign(now, to); put(node, `translate(${n1(now.x)} ${n1(now.y)}) rotate(${n1(now.turn)}) scale(${(now.k * now.flip).toFixed(3)} ${now.k})`);
    sides.forEach((q, i) => { const [hx, hy] = i ? now.r : now.l, d = arm(q.s * a.dx, a.dy, hx, hy, a.long, now.bend[i]); if (q.d === d) return; q.d = d; q.arm.setAttribute('d', d); q.palm.setAttribute('cx', n1(hx)); q.palm.setAttribute('cy', n1(hy)); q.held.setAttribute('transform', `translate(${n1(hx)} ${n1(hy)})`); });
  } };
}
