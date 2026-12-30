// What every story draws with: people and agents that look the same in all of them, and words that stand at a place in the world.
export { person, somebody, sign, INK } from '../teams/people.js';
export { robot, COAT } from '../always-on/parts.js';

/** A whole drawing (`<svg …>`) set down in the world: its left edge at x, its top at y, `w` wide. Move the `<g>` around it, not the drawing. */
export const put = (svg, x, y, w, cls = '') => { const [, , vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number); return `<g${cls ? ` class="${cls}"` : ''}>${svg.replace('<svg ', `<svg x="${x}" y="${y}" width="${w}" height="${((w * vh) / vw).toFixed(1)}" `)}</g>`; };

/** Something said, standing on the point x, y of the world and always at reading size. When it shows is the story's CSS. */
export const say = (cls, x, y, html, tag = 'p') => `<${tag} class="st-say ${cls}" data-xy="${x} ${y}" aria-hidden="true">${html}</${tag}>`;

/** A choice at a place in the world. Pressing it writes name=value on the stage, pressing again takes it back; the story's CSS shows what follows.
 *  `label` says to a screen reader what pressed means. */
export const choice = (cls, x, y, set, label, html) => `<button type="button" class="st-pick ${cls}" data-xy="${x} ${y}" data-set="${set}" aria-pressed="false" aria-label="${label}">${html}</button>`;
