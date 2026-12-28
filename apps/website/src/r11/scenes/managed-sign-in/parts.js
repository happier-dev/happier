// What the Company sign-in scenes share: people from the Teams page, their heads for a small drawing, and a row of things to press.
import { person } from '../teams/people.js';

/** Only somebody's head, inside another drawing. */
export const headOf = (who, x, y, w) => person(who).replace('<svg class="pp" viewBox="0 0 120 132" aria-hidden="true">', `<svg class="mi-head" x="${x}" y="${y}" width="${w}" height="${(w * 0.72).toFixed(1)}" viewBox="15 0 90 65" preserveAspectRatio="xMidYMin meet">`);

/** One quiet row of things to press; the pressed one is what the scene shows. */
export const keys = (label, list, on = 0) => `<div class="mi-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
