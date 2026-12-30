// What the scenes of CI and releases share: the people of the Teams page with arms, legs and a face that can move, something said out loud, and the
// buttons and the one line of words under a scene.
import { reserveHTML } from '../../engines/reserve.js';
import { TAU, clamp, hash } from '../scene.js';
import { C, box, line, oval, poly, words } from '../software-factory/parts.js';
import { person } from '../teams/people.js';

export * from '../software-factory/parts.js';

/** Buttons at a scene, each `[key, name]`. `on` is the pressed one; without it they are plain buttons. */
export const keys = (label, list, on) => `<div class="ci-keys" role="group" aria-label="${label}">${list.map(([key, name]) => `<button type="button" data-k="${key}"${on === undefined ? '' : ` aria-pressed="${key === on}"`}>${name}</button>`).join('')}</div>`;
/** The one line under a scene; `all` is everything it will ever say, so nothing moves when it changes. */
export const says = (first, all) => `<p class="ci-say ed-reserve"><span aria-live="polite">${first}</span>${reserveHTML(all)}</p>`;
export const tell = (node, html) => { if (node.said !== html) { node.said = html; node.innerHTML = html; } };

/** Somebody of the Teams page without a face, ready for `folk`: a name, or `[name, how they look]`. */
export async function cast(list, px) {
  return Object.fromEntries(await Promise.all(list.map(async (one) => {
    const [id, look] = [one, one].map((v, i) => (Array.isArray(v) ? v[i] : v)), svg = person(look).replace(/<g class="pp__e">.*?<\/g><path d="M54 66[^>]*\/>/, ''), im = new Image();
    im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('<svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(px)}" height="${Math.round(px * 1.1)}"`))}`;
    await im.decode().catch(() => {});
    return [id, { im, skin: svg.match(/rx="8" fill="(#\w+)"/)[1], cloth: svg.match(/z" fill="(#\w+)"\/>\s*<circle cx="37"/)[1] }];
  })));
}

/** A face, its middle between the eyes at (0, 0) of a head as the Teams page draws it. */
export function face(c, { eyes = 'open', mouth = 'smile', look = [0, 0] } = {}) {
  const ink = '#221d1b'; c.strokeStyle = c.fillStyle = ink; c.lineCap = 'round'; c.lineWidth = 2.3;
  for (const d of [-1, 1]) {
    const x = d * 8.5 + look[0], y = look[1]; c.beginPath();
    if (eyes === 'shut') { c.arc(x, y - 1, 3.6, 0.2, Math.PI - 0.2); c.stroke(); } else if (eyes === 'glad') { c.arc(x, y + 2, 3.8, Math.PI + 0.15, -0.15); c.stroke(); } else if (eyes === 'tight') { c.moveTo(x - d * 3.4, y - 3); c.lineTo(x + d * 2.4, y); c.lineTo(x - d * 3.4, y + 3); c.stroke(); } else if (eyes === 'wide') { c.fillStyle = '#fff'; c.arc(x, y, 5.2, 0, TAU); c.fill(); c.fillStyle = ink; c.beginPath(); c.arc(x + look[0] * 0.4, y + look[1] * 0.4, 2.5, 0, TAU); c.fill(); } else { c.arc(x, y, 2.7, 0, TAU); c.fill(); }
  }
  const x = look[0] * 0.8, y = 14 + look[1] * 0.6; c.lineWidth = 2.2; c.beginPath();
  if (mouth === 'smile') { c.arc(x, y - 3, 6.4, 0.45, Math.PI - 0.45); c.stroke(); } else if (mouth === 'flat') { c.moveTo(x - 5, y + 1); c.lineTo(x + 5, y + 1); c.stroke(); } else if (mouth === 'sad') { c.arc(x, y + 7, 6.4, Math.PI + 0.5, -0.5); c.stroke(); } else if (mouth === 'grin') { c.moveTo(x - 9, y - 3); c.quadraticCurveTo(x, y + 13, x + 9, y - 3); c.closePath(); c.fillStyle = '#7a2a22'; c.fill(); c.fillStyle = '#fff'; c.fillRect(x - 7, y - 3, 14, 3); } else if (mouth === 'talk') { c.ellipse(x, y + 1, 5.4, 4.4, 0, 0, TAU); c.fillStyle = '#7a2a22'; c.fill(); } else if (mouth === 'o') { c.ellipse(x, y + 2, 3.6, 5, 0, 0, TAU); c.fillStyle = '#7a2a22'; c.fill(); } else if (mouth === 'puff') { for (const d of [-1, 1]) oval(c, x + d * 11, y - 1, 6.5, 6, 'rgba(214,70,50,.42)'); c.beginPath(); c.arc(x, y + 1, 2, 0, TAU); c.fillStyle = ink; c.fill(); }
}

/** Somebody whole, `s` high, feet at (x, y). `arms` are two points in the figure's own units (120 wide, 236 high), or none. `legs: 0` cuts the figure at
 *  the waist for somebody behind or on something; `turn` leans it round its feet, `flip` mirrors it. */
export function folk(c, who, x, y, s, { arms = [[25, 154], [95, 154]], legs = 1, shoe = '#17161a', trousers = '#2c3242', turn = 0, flip = 0, head = 0, step = 0, ...rest } = {}) {
  const u = s / 236; c.save(); c.translate(x, y); if (turn) c.rotate(turn); c.scale(flip ? -u : u, u); c.translate(-60, legs ? -236 : -132);
  if (legs) for (const d of [-1, 1]) { const lift = Math.max(0, Math.sin(step) * d) * 12, fx = 60 + d * 13 + Math.sin(step) * d * 7; line(c, [[60 + d * 10.5, 128], [fx, 224 - lift]], trousers, 18); oval(c, fx + 2, 230 - lift, 11, 6, shoe); }
  const limb = ([hx, hy], i) => { const sx = i ? 89 : 31, sy = 106, long = Math.hypot(hx - sx, hy - sy), bend = Math.max(0, 62 - long) * 0.7, side = i ? 1 : -1; c.strokeStyle = who.cloth; c.lineWidth = 15; c.lineCap = 'round'; c.beginPath(); c.moveTo(sx, sy); c.quadraticCurveTo((sx + hx) / 2 + side * (6 + bend * 0.8), (sy + hy) / 2 + 6 + bend, hx, hy); c.stroke(); oval(c, hx, hy, 7.6, 7.6, who.skin); };
  if (head) { c.save(); c.beginPath(); c.rect(-20, 82, 160, 60); c.clip(); c.drawImage(who.im, 0, 0, 120, 132); c.restore(); c.save(); c.translate(60, 84); c.rotate(head); c.translate(-60, -84); c.beginPath(); c.rect(-20, -30, 160, 114); c.clip(); c.drawImage(who.im, 0, 0, 120, 132); c.translate(60, 53); face(c, rest); c.restore(); } else { c.drawImage(who.im, 0, 0, 120, 132); c.save(); c.translate(60, 53); face(c, rest); c.restore(); }
  if (arms) arms.forEach((h, i) => h && limb(h, i));
  c.restore();
}

/** Somebody from behind, only head and shoulders, for the row that sits in front: feet are not seen, (x, y) is where the shoulders end. */
export function behind(c, { hair, cloth, bun = 0, bald = 0 }, x, y, s) {
  const u = s / 100; c.save(); c.translate(x, y); c.scale(u, u); box(c, -34, -36, 68, 60, cloth, [22, 22, 0, 0]); box(c, -8, -46, 16, 16, '#d9a37c', 5); oval(c, 0, -66, 23, 25, bald ? '#d9a37c' : hair); if (bald) { c.save(); c.beginPath(); c.rect(-30, -66, 60, 40); c.clip(); oval(c, 0, -66, 23, 21, hair); c.restore(); } if (bun) oval(c, 0, -94, 10, 9, hair); if (!bald && !bun) oval(c, 0, -50, 19, 14, hair); c.restore();
}

/** Somebody says something: a paper bubble whose tail points at (x, y). `show` is 0 to 1; `side` is where it hangs, unless the picture ends there. */
export function bubble(c, text, x, y, size, show = 1, { side = 1, fill = C.paper, ink = C.ink } = {}) {
  if (show <= 0) return; const rows = [text].flat();
  const m = c.getTransform(), rim = 12 * m.a, edge = (px) => (px - m.e) / m.a - x; c.save(); c.translate(x, y); c.scale(show, show); c.font = `600 ${size}px Inter, sans-serif`;
  const w = Math.max(...rows.map((r) => c.measureText(r).width)) + size * 1.6, h = size * (0.9 + rows.length * 1.3), near = -size * 1.2, far = -w + size * 1.2, left = clamp(clamp(side > 0 ? near : far, edge(rim), edge(c.canvas.width - rim) - w), far, near);
  box(c, left, -h - size * 0.7, w, h, fill, size * 0.8); poly(c, [[-size * 0.42, -size * 0.85], [size * 0.5, -size * 0.85], [0, 0]], fill);
  rows.forEach((r, i) => words(c, r, left + w / 2, -h - size * 0.7 + size * (1.08 + i * 1.3), size, ink)); c.restore();
}
/** Bits of paper that fall after something went well. `v` is seconds since it did. */
export function confetti(c, v, W, y0, y1, k, n = 70) {
  if (v <= 0) return; for (let i = 0; i < n; i++) { const a = hash(i, 11), z = v * (0.34 + a * 0.3) - hash(i, 12) * 0.22; if (z < 0 || z > 1) continue; c.save(); c.translate(hash(i, 13) * W + Math.sin(v * 3 + i) * 16 * k, y0 + (y1 - y0) * z); c.rotate(v * 4 + i); c.globalAlpha = Math.min(1, (1 - z) * 5); box(c, -5 * k, -3 * k, 10 * k, 6 * k, ['#f4b942', '#e9795a', '#5b82f2', '#2fa394', '#fff'][i % 5], 1); c.restore(); }
}
/** Where a thing is on its way from a to b, thrown `high` above the straight line. */
export const thrown = ([ax, ay], [bx, by], high, k) => [ax + (bx - ax) * k, ay + (by - ay) * k - Math.sin(k * Math.PI) * high];
