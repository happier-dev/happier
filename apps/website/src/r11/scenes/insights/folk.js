// The visitors on the Insights page, for the scenes drawn on a canvas: somebody seen from the side, 60 high at size 1, with a walk,
// a hair and a coat of their own. And the few shapes everything else there is made of.
import { TAU, hash } from '../scene.js';

export const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); if (r) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); c.fill(); };
export const dot = (c, x, y, r, fill) => { c.fillStyle = fill; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
export const oval = (c, x, y, w, h, fill, turn = 0) => { c.fillStyle = fill; c.beginPath(); c.ellipse(x, y, w, h, turn, 0, TAU); c.fill(); };
export const shape = (c, points, fill) => { c.fillStyle = fill; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.closePath(); c.fill(); };
export const line = (c, points, stroke, width) => { c.strokeStyle = stroke; c.lineWidth = width; c.lineCap = c.lineJoin = 'round'; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.stroke(); };
export const words = (c, text, x, y, px, fill, { weight = 500, align = 'center', mono = false } = {}) => { c.fillStyle = fill; c.font = `${weight} ${px}px ${mono ? 'ui-monospace, "JetBrains Mono", monospace' : 'Inter, system-ui, sans-serif'}`; c.textAlign = align; c.fillText(text, x, y); };

export const SKIN = ['#f0c8a6', '#dda27a', '#b77d54', '#8a5636', '#f3d6bc'], HAIR = ['#2c211b', '#6b4326', '#c0904e', '#94452c', '#8d8883', '#3d3033'], COATS = ['#d8634a', '#3f7fc4', '#e2a63a', '#4b9a78', '#8a6cc4', '#d98aa0', '#3a9aa5', '#7a8494', '#b7793f'];
/** Who number n is: always the same person. */
export const someone = (n) => ({ n, skin: SKIN[Math.floor(hash(n, 1) * 5)], hair: HAIR[Math.floor(hash(n, 2) * 6)], coat: COATS[Math.floor(hash(n, 3) * 9)], cut: Math.floor(hash(n, 4) * 5), tall: 0.86 + hash(n, 5) * 0.26, pace: 0.8 + hash(n, 6) * 0.45 });

/** `walk` swings the legs, `dir` is where they look, `bag` hangs from the hand, `arms` can be 'up' or 'out'. (x, y) is the ground under them. */
export function figure(c, p, x, y, size, t, { walk = false, dir = 1, bag = '', arms = '', leg = '#4b4f5c', sad = false } = {}) {
  const s = size * p.tall, beat = t * 10 * p.pace + p.n, step = walk ? Math.sin(beat) * 5 * s : 0, up = walk ? Math.abs(Math.cos(beat)) * 2 * s : Math.sin(t * 1.5 + p.n) * 0.5 * s, top = y - up;
  line(c, [[x - 2.4 * s, y - 18 * s], [x - 2.8 * s - step, y]], leg, 4.4 * s); line(c, [[x + 2.4 * s, y - 18 * s], [x + 2.8 * s + step, y]], leg, 4.4 * s);
  if (p.cut === 1) { c.fillStyle = p.hair; c.beginPath(); c.roundRect(x - 7.4 * s, top - 57 * s, 14.8 * s, 19 * s, [7 * s, 7 * s, 4 * s, 4 * s]); c.fill(); }
  box(c, x - 8 * s, top - 43 * s, 16 * s, 28 * s, p.coat, 7 * s);
  if (arms === 'up') { line(c, [[x - 7 * s, top - 37 * s], [x - 14 * s, top - 54 * s]], p.coat, 4.6 * s); line(c, [[x + 7 * s, top - 37 * s], [x + 14 * s, top - 54 * s]], p.coat, 4.6 * s); } else if (arms === 'out') line(c, [[x, top - 36 * s], [x + dir * 15 * s, top - 34 * s]], p.coat, 4.6 * s);
  else if (bag) line(c, [[x + dir * 4 * s, top - 36 * s], [x + dir * 9 * s, top - 23 * s]], 'rgba(0,0,0,.18)', 4.4 * s); else line(c, [[x + dir * 2 * s, top - 36 * s], [x + dir * 2 * s - step * 0.7, top - 22 * s]], 'rgba(0,0,0,.18)', 4.2 * s);
  if (bag) { const bx = x + dir * 9 * s; c.lineWidth = 1.3 * s; c.strokeStyle = 'rgba(0,0,0,.4)'; c.beginPath(); c.arc(bx, top - 20 * s, 3.2 * s, Math.PI, 0); c.stroke(); box(c, bx - 6 * s, top - 20 * s, 12 * s, 13 * s, bag, 1.5 * s); }
  const hy = top - 51 * s; dot(c, x, hy, 6.8 * s, p.skin); dot(c, x + dir * 2.7 * s, hy + 0.4 * s, 0.95 * s, '#2b211d');
  if (sad) { c.lineWidth = 1.1 * s; c.strokeStyle = '#2b211d'; c.beginPath(); c.arc(x + dir * 3 * s, hy + 5 * s, 1.9 * s, Math.PI * 1.15, Math.PI * 1.85); c.stroke(); }
  c.fillStyle = p.hair; c.beginPath(); c.arc(x, hy - 0.8 * s, 7.1 * s, dir > 0 ? Math.PI * 0.86 : Math.PI * 1.02, dir > 0 ? Math.PI * 1.98 : Math.PI * 2.14); c.fill();
  if (p.cut === 2) dot(c, x - dir * 2 * s, hy - 8.4 * s, 3.4 * s, p.hair); if (p.cut === 3) { box(c, x - 7.6 * s, hy - 7.4 * s, 15.2 * s, 4.6 * s, p.coat, 2 * s); oval(c, x, hy - 7.4 * s, 6.6 * s, 3.8 * s, p.coat); }
}

/** Pictures of what is drawn over and over: a crowd of hundreds costs one drawImage each instead of ten shapes. `draw(c)` works in a box of
 *  w by h with (ox, oy) as its origin; the same key is drawn once. */
export function stamps(scale) {
  const kept = new Map();
  return (c, key, x, y, [w, h, ox, oy], draw) => {
    let cv = kept.get(key); if (!cv) { cv = document.createElement('canvas'); cv.width = Math.ceil(w * scale); cv.height = Math.ceil(h * scale); const q = cv.getContext('2d'); q.scale(scale, scale); q.translate(ox, oy); draw(q); kept.set(key, cv); }
    c.drawImage(cv, x - ox, y - oy, w, h);
  };
}
const LOOKS = 72, STEPS = 8;
/** `figure` from such a picture: one of 72 looks, eight steps in a walk. For crowds. */
export function crowdFigure(put, c, p, x, y, size, t, opts) {
  const look = p.n % LOOKS, beat = Math.floor((((t * 10 * p.pace + p.n) / TAU) % 1) * STEPS), step = opts.walk ? beat : STEPS, who = someone(look), s = size;
  put(c, `${look}|${step}|${opts.dir}|${opts.bag || ''}|${opts.sad ? 1 : 0}`, x, opts.walk ? y : y + Math.sin(t * 1.5 + p.n) * 0.5 * s, [44 * s, 76 * s, 22 * s, 73 * s], (q) => figure(q, { ...who, pace: 1, n: 0 }, 0, 0, size, opts.walk ? (step / STEPS) * (TAU / 10) : 0, opts));
}
