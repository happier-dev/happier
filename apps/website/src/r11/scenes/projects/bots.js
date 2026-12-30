// Agents for the Projects scenes: a small robot with its maker's mark for a face, and arms a scene can lift.
import { AGENTS, arm, arms, figure } from '../../home/scenes/crew/parts.js';

/** Feet on the bottom edge. `--up` on the element (0 to 1) lifts both arms. */
export const bot = (id, cls = '', more = '') => { const { dx, dy, w, long, sleeve } = arms(id), side = (d) => `<g class="pj-bot__a" style="transform-origin:${d * dx}px ${dy}px"><path d="${arm(d * dx, dy, d * (dx + 13), dy + 46, long, -d)}" fill="none" stroke="${sleeve}" stroke-width="${w}" stroke-linecap="round"/></g>`;
  return `<div class="pj-bot ${cls}" data-id="${id}"><svg viewBox="-60 -180 120 184" aria-hidden="true">${figure(id)}${side(-1)}${side(1)}${more}</svg></div>`; };
/** Lifts the arms of a robot: 0 hangs, 1 is straight up. */
export function lift(node, up) { const [l, r] = (node.pjArms ||= [...node.querySelectorAll('.pj-bot__a')]); l.style.transform = `rotate(${(up * 148).toFixed(1)}deg)`; r.style.transform = `rotate(${(-up * 148).toFixed(1)}deg)`; }
export const tint = (id) => AGENTS[id][0];
