// What the Office files scenes share: the files themselves. Each is the icon everybody knows (a page with a folded corner and a coloured
// tile with its letter) that has a face, arms and shoes; what is written in it is drawn on its front. One row of things to press, too.
export { robot } from '../always-on/parts.js';

export const KIND = {
  w: { name: 'Word', letter: 'W', hue: '#2b66c9', deep: '#1c4690' },
  x: { name: 'Excel', letter: 'X', hue: '#1f8a4d', deep: '#136236' },
  p: { name: 'PowerPoint', letter: 'P', hue: '#d2562c', deep: '#9c3a1a' },
};
const EXTRA = {
  tuft: '<path d="M84 21c4-20 26-22 40-8 12-10 26-6 30 8-20-8-50-9-70 0z" fill="#7a4a26"/>',
  side: '<path d="M78 22c2-24 58-28 78 0-26-10-40-2-78 0z" fill="#2b2320"/>',
  bow: '<path d="M116 14l-22-13q-6 12 0 25zM124 14l22-13q6 12 0 25z" fill="#e2537c"/><circle cx="120" cy="14" r="7" fill="#b93360"/>',
  cap: '<path d="M80 24c0-30 72-30 74 0z" fill="#3a6ea8"/><path d="M146 20q34 0 38 12-22-4-40-4z" fill="#28507e"/>',
  curls: '<g fill="#a63f2a"><circle cx="88" cy="18" r="11"/><circle cx="104" cy="9" r="12"/><circle cx="122" cy="7" r="12"/><circle cx="140" cy="13" r="11"/></g>',
  bald: '<path d="M106 20q2-12 10-14M120 20q4-10 12-11" fill="none" stroke="#6b655d" stroke-width="3" stroke-linecap="round"/>',
  tash: '<path d="M106 88c8-8 18-7 25-1 7-6 17-7 25 1-8 7-18 7-25 2-7 5-17 5-25-2z" fill="#3b2a20"/>',
  glasses: '<g fill="none" stroke="#1f1c1a" stroke-width="3"><circle cx="112" cy="70" r="12"/><circle cx="150" cy="70" r="12"/><path d="M124 70h14"/></g>',
  shades: '<path d="M98 62h66v7c0 14-26 14-29 1h-8c-3 13-29 13-29-1z" fill="#1f1c1a"/>',
  plaster: '<g transform="rotate(-24 164 88)"><rect x="150" y="82" width="28" height="11" rx="5.5" fill="#efc095"/><path d="M160 82v11M168 82v11" stroke="#cf946a" stroke-width="2"/></g>',
};
/** A file, 230 by 340, its shoes on the bottom edge. `body` is drawn from x 36 to 196 and y 118 to 278. */
export const file = (k, body, extra = []) => {
  const { letter, hue, deep } = KIND[k];
  return `<svg class="of-f" viewBox="0 0 230 340" aria-hidden="true"><g class="of-f__l"><path d="M88 284v40" stroke="#3a3f50" stroke-width="13" stroke-linecap="round"/><path d="M66 336c0-14 30-15 32 0z" fill="${deep}"/></g><g class="of-f__l"><path d="M146 284v40" stroke="#3a3f50" stroke-width="13" stroke-linecap="round"/><path d="M136 336c2-15 32-14 32 0z" fill="${deep}"/></g>
    <path class="of-f__a" d="M22 176q-22 26-8 58" fill="none" stroke="${hue}" stroke-width="13" stroke-linecap="round"/><path class="of-f__a" d="M208 176q22 26 8 58" fill="none" stroke="${hue}" stroke-width="13" stroke-linecap="round"/>
    <path d="M34 20h134l44 44v216q0 14-14 14H34q-14 0-14-14V34q0-14 14-14z" fill="#fffdf8" stroke="#d8cfbf" stroke-width="2"/><path d="M168 20l44 44h-34q-10 0-10-10z" fill="#e4dccd"/>
    <g class="of-f__h">${extra.filter((x) => !['tash', 'glasses', 'shades', 'plaster'].includes(x)).map((x) => EXTRA[x]).join('')}</g><g class="of-f__t">${body}</g>
    <g class="of-f__e"><ellipse cx="112" cy="70" rx="5" ry="6.400" fill="#221d1b"/><ellipse cx="150" cy="70" rx="5" ry="6.400" fill="#221d1b"/></g><path class="of-f__s" d="M104 72l14-5M158 72l-14-5M104 66l14 1M158 66l-14 1" fill="none" stroke="#221d1b" stroke-width="3.4" stroke-linecap="round"/>
    <g fill="#f0a58f" opacity=".55"><ellipse cx="98" cy="86" rx="8" ry="5"/><ellipse cx="164" cy="86" rx="8" ry="5"/></g><path class="of-f__m of-f__m--so" d="M122 93q5-5 9 0t9 0" fill="none" stroke="#221d1b" stroke-width="3.2" stroke-linecap="round"/><path class="of-f__m of-f__m--ow" d="M119 90h24q2 0 1 5-3 9-13 9t-13-9q-1-5 1-5z" fill="#7a2230"/><path class="of-f__m of-f__m--ok" d="M118 89q13 14 26 0" fill="none" stroke="#221d1b" stroke-width="3.2" stroke-linecap="round"/>
    ${extra.filter((x) => ['tash', 'glasses', 'shades', 'plaster'].includes(x)).map((x) => EXTRA[x]).join('')}
    <rect x="2" y="38" width="70" height="70" rx="11" fill="${hue}"/><path d="M2 92h70v5q0 11-11 11H13q-11 0-11-11z" fill="${deep}" opacity=".45"/><text x="37" y="87" text-anchor="middle" font-size="43" font-weight="700" fill="#fff" font-family="Inter, sans-serif">${letter}</text></svg>`;
};
/** The same icon, small and still, beside words. */
export const tile = (k) => `<svg class="of-i" viewBox="0 0 34 36" aria-hidden="true"><path d="M9 1h15l9 9v22q0 3-3 3H12q-3 0-3-3z" fill="#fffdf8" stroke="${KIND[k].hue}" stroke-width="1.500"/><path d="M24 1l9 9h-9z" fill="${KIND[k].hue}" opacity=".35"/><rect x="0" y="10" width="19" height="19" rx="3.500" fill="${KIND[k].hue}"/><text x="9.500" y="24.500" text-anchor="middle" font-size="13.500" font-weight="700" fill="#fff" font-family="Inter, sans-serif">${KIND[k].letter}</text></svg>`;
export const words = (x, y, t, { size = 15, at = 'start', weight = 400, fill = '#2b2622', font = 'Inter, sans-serif', cls = '' } = {}) => `<text${cls ? ` class="${cls}"` : ''} x="${x}" y="${y}" text-anchor="${at}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="${font}">${t}</text>`;
/** Lines of a letter nobody has to read. */
export const lines = (y, ws, hue = '#d9d2c4') => ws.map((w, i) => `<path d="M38 ${y + i * 13}h${w}" stroke="${hue}" stroke-width="5" stroke-linecap="round"/>`).join('');
export const keys = (label, list, on = 0) => `<div class="of-k" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${x}</button>`).join('')}</div>`;
