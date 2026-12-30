// What the scenes of Model providers, Usage and App testing share: the pencils and robots of the Software Factory, a car, a line under a scene that
// keeps its room, and logos as pictures.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, bitmap } from '../scene.js';
import { C, box, disc, line, poly, robot } from '../software-factory/parts.js';

export { C, NAMES, PAINT, box, cross, disc, line, logos, oval, poly, robot, tick, words, you } from '../software-factory/parts.js';

/** The one line under a scene. Everything it can say keeps its room, so nothing moves. */
export const sayHTML = (all, at = 0, cls = 'mp-say') => `<p class="${cls} ed-reserve"><span>${all[at]}</span>${reserveHTML(all)}</p>`;
export const speak = (node, html) => { if (node.dataset.h !== html) { node.dataset.h = html; node.innerHTML = html; } };
/** One pressed button out of a few. */
export const keysHTML = (label, names, at = 0, cls = 'mp-keys') => `<div class="${cls}" role="group" aria-label="${label}">${names.map((n, i) => `<button type="button" aria-pressed="${i === at}">${n}</button>`).join('')}</div>`;
/** Logos in one colour, by name. */
export const signs = async (ids, px, fill) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await bitmap(id, Math.round(px), typeof fill === 'string' ? fill : fill[id])])));
/** A picture in the middle of a square, never stretched. */
export const put = (c, im, x, y, s) => { if (!im?.width) return; const r = im.width / im.height, w = r > 1 ? s : s * r, h = r > 1 ? s / r : s; c.drawImage(im, x - w / 2, y - h / 2, w, h); };
/** Something that is drawn once and then only copied. */
export const plate = (W, H, dpr, draw) => { const back = document.createElement('canvas'); back.width = Math.round(W * dpr); back.height = Math.round(H * dpr); const c = back.getContext('2d'); c.scale(dpr, dpr); draw(c); return back; };
/** What plays by itself waits a while after somebody has pressed something; from then on its line is read out, too. */
export const patience = (seconds = 7) => { let left = 0; return { wait: (line) => { line?.setAttribute('aria-live', 'polite'); left = STILL ? 0 : seconds; }, over: (dt) => { left -= dt; return left <= 0; } }; };

const COATS = { claude: '#d4623a', codex: '#f4f0e6', antigravity: '#4b73de', opencode: '#b99e71', cursor: '#7f9f8d', grok: '#8d84b8' };
/** An open car that drives to the right, its agent at the wheel. x is its middle, y the road. */
export function car(c, id, x, y, s, faces, { roll = 0, tip = 0 } = {}) {
  const u = s / 100, coat = COATS[id]; c.save(); c.translate(x, y); c.scale(u, u); c.rotate(tip);
  robot(c, id, -6, -24, 78, faces, { arms: [[14, -52], [22, -50]] });
  line(c, [[22, -44], [32, -66]], 'rgba(210,232,245,.9)', 5); line(c, [[14, -44], [22, -55]], '#1a1c2e', 4);
  c.fillStyle = coat; c.beginPath(); c.moveTo(-74, -16); c.lineTo(-74, -34); c.quadraticCurveTo(-72, -47, -56, -47); c.lineTo(-38, -44); c.lineTo(20, -44); c.quadraticCurveTo(54, -43, 68, -34); c.quadraticCurveTo(76, -29, 76, -16); c.quadraticCurveTo(76, -10, 70, -10); c.lineTo(-68, -10); c.quadraticCurveTo(-74, -10, -74, -16); c.fill();
  c.fillStyle = 'rgba(20,16,40,.16)'; c.fillRect(-74, -19, 150, 5); box(c, 66, -31, 9, 9, '#ffe9a6', 4); box(c, -75, -38, 6, 10, C.red, 3); disc(c, -56, -34, 5, 'rgba(20,16,40,.3)');
  for (const d of [-44, 46]) { disc(c, d, -11, 15, '#20222f'); disc(c, d, -11, 7, '#c9cfe2'); c.save(); c.translate(d, -11); c.rotate(roll); box(c, -1.2, -7, 2.4, 14, '#7b84a8'); c.restore(); }
  c.restore();
}
/** Where the tank of that car is. */
export const tank = (x, y, s) => [x - 0.56 * s, y - 0.34 * s];
export { poly as shape };
