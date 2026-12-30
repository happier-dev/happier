// What the scenes of Goals and experiments share: the robots with an agent's logo for a face (from the Software Factory), people drawn whole,
// something said out loud, and the line of words under a scene that keeps its room.
import { reserveHTML } from '../../engines/reserve.js';
import { TAU, ease } from '../scene.js';
import { C, box, line, poly, words } from '../software-factory/parts.js';
import { person } from '../teams/people.js';

export * from '../software-factory/parts.js';

/** The words under a scene; `all` is everything it will ever say, so nothing moves when it changes. */
export const says = (first, all) => `<p class="gx-say ed-reserve"><span aria-live="off">${first}</span>${reserveHTML(all)}</p>`;
/** Choices at a scene, one of them pressed. */
export const keys = (label, names, on = 0) => `<div class="gx-keys" role="group" aria-label="${label}">${names.map((n, i) => `<button type="button" aria-pressed="${i === on}">${n}</button>`).join('')}</div>`;

/** A person of the Teams page as a picture: whole (120 by 240) or the upper half (120 by 132). */
export function figure(who, px, opts = {}) {
  const im = new Image(), h = opts.full ? 2 : 1.1;
  im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(person(who, opts).replace('<svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(px)}" height="${Math.round(px * h)}"`))}`;
  return im.decode().then(() => im, () => im);
}

/** Somebody says something: a paper bubble whose tail points down to (x, y). `show` is 0 to 1. */
export function bubble(c, text, x, y, size, show = 1, { side = 1 } = {}) {
  if (show <= 0) return;
  c.save(); c.translate(x, y); c.scale(show, show); c.font = `600 ${size}px Inter, sans-serif`; const w = c.measureText(text).width + size * 1.5, h = size * 2.05, left = side > 0 ? -size * 1.1 : -w + size * 1.1;
  c.shadowColor = 'rgba(10,8,30,.22)'; c.shadowBlur = size; c.shadowOffsetY = size * 0.35; box(c, left, -h - size * 0.7, w, h, C.paper, size * 0.75); c.shadowColor = 'transparent';
  poly(c, [[-size * 0.42, -size * 0.85], [size * 0.5, -size * 0.85], [0, 0]], C.paper); words(c, text, left + w / 2, -h / 2 - size * 0.66, size, C.ink); c.restore();
}

/** Where a thing is on its way from a to b, thrown `high` above the straight line. */
export const thrown = ([ax, ay], [bx, by], high, k) => [ax + (bx - ax) * k, ay + (by - ay) * k - Math.sin(k * Math.PI) * high];

/** Things agents throw at a ball in a tree. */
export function thing(c, kind, x, y, s, turn = 0) {
  c.save(); c.translate(x, y); c.rotate(turn); c.scale(s, s);
  if (kind === 'shoe') { c.fillStyle = '#d8433b'; c.beginPath(); c.moveTo(-20, -12); c.lineTo(-4, -12); c.quadraticCurveTo(2, -1, 17, 0); c.quadraticCurveTo(24, 2, 23, 9); c.lineTo(-20, 9); c.fill(); box(c, -21, 7, 45, 5, '#fff', 2.5); line(c, [[-3, -7], [3, -10]], '#fff', 2.4); line(c, [[2, -3], [8, -6]], '#fff', 2.4); }
  if (kind === 'stick') { line(c, [[-30, 3], [-8, -2], [28, 1]], '#7a5232', 6); line(c, [[4, -1], [15, -13]], '#7a5232', 4.4); }
  if (kind === 'boomerang') { line(c, [[-19, 12], [0, -11], [21, 9]], '#7d2f16', 12); line(c, [[-19, 12], [0, -11], [21, 9]], '#eab04a', 7.5); }
  if (kind === 'banana') { c.strokeStyle = '#e9b820'; c.lineWidth = 9; c.lineCap = 'round'; c.beginPath(); c.arc(0, -9, 18, 0.45, 2.7); c.stroke(); line(c, [[-17, -1], [-20, -6]], '#6b4a1c', 5); }
  if (kind === 'teddy') { for (const d of [-1, 1]) { c.fillStyle = '#a8703f'; for (const [px, py, r] of [[9 * d, -21, 5], [13 * d, 2, 5.5], [9 * d, 16, 6.5]]) { c.beginPath(); c.arc(px, py, r, 0, TAU); c.fill(); } } c.fillStyle = '#b97e4a'; c.beginPath(); c.ellipse(0, 5, 12, 14, 0, 0, TAU); c.fill(); c.beginPath(); c.arc(0, -12, 11, 0, TAU); c.fill(); c.fillStyle = '#efd2a8'; c.beginPath(); c.ellipse(0, -8, 5, 4, 0, 0, TAU); c.fill(); c.fillStyle = '#2c1c10'; for (const [px, py] of [[-4, -14], [4, -14], [0, -9]]) { c.beginPath(); c.arc(px, py, 1.6, 0, TAU); c.fill(); } }
  if (kind === 'umbrella') { c.fillStyle = '#7a5bd0'; c.beginPath(); c.arc(0, 0, 27, Math.PI, 0); for (let i = 0; i < 3; i++) c.quadraticCurveTo(18 - i * 18, -9, 9 - i * 18, 0); c.fill(); line(c, [[0, -30], [0, 22]], '#3a2d63', 3.2); c.strokeStyle = '#3a2d63'; c.lineWidth = 3.2; c.beginPath(); c.arc(5, 22, 5, 0, Math.PI); c.stroke(); }
  if (kind === 'cushion') { c.fillStyle = '#2f9aa8'; c.beginPath(); c.moveTo(-20, -16); c.quadraticCurveTo(0, -11, 20, -16); c.quadraticCurveTo(15, 0, 20, 16); c.quadraticCurveTo(0, 11, -20, 16); c.quadraticCurveTo(-15, 0, -20, -16); c.fill(); }
  c.restore();
}

/** A park bench with somebody on it (`who` is the picture of an upper half), its feet at y. `shoes` are the two colours. */
export function bench(c, x, y, k, who, shoes = ['#d8433b', '#d8433b']) {
  for (const d of [-62, -46]) box(c, x - 78 * k, y + d * k, 156 * k, 10 * k, '#a8683c', 3);
  c.drawImage(who, x - 40 * k, y - 116 * k, 80 * k, 88 * k); box(c, x - 78 * k, y - 30 * k, 156 * k, 10 * k, '#8c5530', 3);
  for (const d of [-66, 60]) box(c, x + d * k, y - 22 * k, 7 * k, 26 * k, '#4a3a38', 2);
  for (const d of [-13, 13]) line(c, [[x + d * k, y - 26 * k], [x + d * k * 1.15, y]], '#2c3242', 13 * k);
  shoes.forEach((hue, i) => box(c, x + (i ? 7 : -27) * k, y - 3 * k, 20 * k, 10 * k, hue, 4 * k));
}
/** The goal beside a scene: its lines, each `[text, what stands behind it, state]` with state 'ok', 'no' or ''. */
export const sign = (title, lines) => `<div class="gx-sign"><p>${title}</p><ul>${lines.map(([text, note = '', s = '']) => `<li${s ? ` data-${s}` : ''}><i></i><span>${text}</span>${note ? `<em>${note}</em>` : ''}</li>`).join('')}</ul></div>`;
export const mind = (li, s) => { li.toggleAttribute('data-ok', s === 'ok'); li.toggleAttribute('data-no', s === 'no'); };
/** A second canvas for what doesn't move, painted once: [the canvas, its context]. */
export function sheet(w, h, dpr) { const s = document.createElement('canvas'); s.width = Math.max(1, Math.round(w * dpr)); s.height = Math.max(1, Math.round(h * dpr)); const c = s.getContext('2d'); c.scale(dpr, dpr); return [s, c]; }
/** A bubble that is only there between two moments. */
export const spoken = (c, text, x, y, size, t, from, to, opts) => bubble(c, text, x, y, size, ease((t - from) / 0.22) * (1 - ease((t - to) / 0.18)), opts);
