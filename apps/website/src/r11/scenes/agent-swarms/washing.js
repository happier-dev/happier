// A washing line between two houses, from one side of the screen to the other. One session pegs a question to it and pulls; the neighbour
// writes the answer on the back and sends it home. Neither of them leaves the window.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run, set } from '../scene.js';

const TALK = [
  ['About rounding', 'Are you changing any rounding in checkout?', 'No, only the labels. Carry on.'],
  ['About refunds', 'Do refunds in Swiss francs round to five cents?', 'Yes. The test for it is refund-chf.'],
];
const home = (side, e, name) => `<p class="sw-wl__h" data-side="${side}"><i>${mark(e)}</i><b>${name}</b></p>`;
export const html = `<div class="sw-wl"><div class="sw-wl__v"><canvas aria-hidden="true"></canvas>${home('a', 'claude', 'Checkout totals')}${home('b', 'codex', 'Settings on phones')}<p class="sw-wl__n" data-back><span>${TALK[0][1]}</span><b>${TALK[0][2]}</b></p></div>
  <div class="sw-k" role="group" aria-label="What to ask">${TALK.map((x, i) => `<button type="button" aria-pressed="${!i}">${x[0]}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-wl'), canvas = el.querySelector('canvas'), note = el.querySelector('.sw-wl__n'), [ask, answer] = note.children, heads = [...el.querySelectorAll('.sw-wl__h')], keys = [...el.querySelectorAll('.sw-k button')];
  let W, H, k, wall, x0, x1, top, n = 0, from = 0, now = 0, held = false; const T = { go: 1.4, there: 3.8, write: 5, home: 5.6, back: 8, end: 12 };
  const say = (i) => { n = i; press(keys, i); set(ask, TALK[i][1]); set(answer, TALK[i][2]); };
  keys.forEach((b, i) => { b.onclick = () => { held = true; from = now; say(i); note.setAttribute('aria-live', 'polite'); scene.redraw(); }; });
  const line = (u) => [lerp(x0, x1, u), top + Math.sin(u * Math.PI) * 26 * k];
  /** One house: a warm wall with a window, shutters and flowers. `dir` is the side the street is on. */
  function house(c, x, dir, paint, shade, shutter, t) {
    c.fillStyle = paint; c.fillRect(dir > 0 ? 0 : x, 0, dir > 0 ? x : W - x, H); c.fillStyle = shade; c.fillRect(dir > 0 ? x - 9 * k : x, 0, 9 * k, H); for (let i = 0; i < 34; i++) { c.globalAlpha = 0.5; const bx = hash(i, dir + 5) * (wall - 60), by = hash(i, dir + 9) * H; c.fillRect(dir > 0 ? bx : W - bx - 20, by, 18, 5); } c.globalAlpha = 1;
    const cx = x - dir * wall * 0.46, w = 96 * k, h = 118 * k, y = top - 44 * k; for (const s of [-1, 1]) { c.fillStyle = shutter; c.fillRect(cx + s * (w / 2 + 19 * k) - 17 * k, y, 34 * k, h); c.fillStyle = 'rgba(0,0,0,.14)'; for (let i = 0; i < 9; i++) c.fillRect(cx + s * (w / 2 + 19 * k) - 13 * k, y + 8 * k + i * 12 * k, 26 * k, 4 * k); }
    c.fillStyle = '#fdf6e8'; c.fillRect(cx - w / 2 - 5 * k, y - 5 * k, w + 10 * k, h + 10 * k); c.fillStyle = '#2b3644'; c.fillRect(cx - w / 2, y, w, h);
    // A laptop on the sill: the work goes on while the neighbours talk.
    c.fillStyle = '#4b5868'; c.fillRect(cx - 30 * k, y + h - 42 * k, 60 * k, 38 * k); c.fillStyle = '#17202b'; c.fillRect(cx - 26 * k, y + h - 38 * k, 52 * k, 30 * k); for (let i = 0; i < 4; i++) { const m = Math.floor(t * 1.6) + i; c.fillStyle = i === 3 ? '#7ee0a8' : '#93a5b8'; c.fillRect(cx - 21 * k, y + h - 33 * k + i * 6 * k, (12 + hash(m, dir) * 28) * k, 2.4 * k); }
    c.fillStyle = '#fdf6e8'; c.fillRect(cx - w / 2 - 12 * k, y + h + 3 * k, w + 24 * k, 9 * k); for (let i = 0; i < 7; i++) { const fx = cx - w / 2 + 8 * k + i * 13.4 * k, sway = Math.sin(t * 1.2 + i) * 1.4; c.fillStyle = '#3f9a5b'; c.beginPath(); c.arc(fx, y + h + 17 * k, 9 * k, 0, TAU); c.fill(); c.fillStyle = i % 2 ? '#ef5d6b' : '#ffd35c'; c.beginPath(); c.arc(fx + sway, y + h + 11 * k, 4.6 * k, 0, TAU); c.fill(); } return [cx, y];
  }
  /** What else hangs there: shirts, socks and towels. */
  function cloth(c, kind, x, y, hue, a) {
    c.save(); c.translate(x, y); c.rotate(a); c.scale(k, k); c.fillStyle = hue; c.beginPath(); if (kind === 0) { [[-22, 0], [-8, 0], [0, 5], [8, 0], [22, 0], [36, 18], [25, 27], [19, 20], [19, 60], [-19, 60], [-19, 20], [-25, 27], [-36, 18]].forEach((p, i) => (i ? c.lineTo(...p) : c.moveTo(...p))); } else if (kind === 1) c.rect(-24, 0, 48, 70); else { c.moveTo(-7, 0); c.lineTo(7, 0); c.lineTo(7, 24); c.lineTo(20, 32); c.lineTo(15, 41); c.lineTo(-7, 34); } c.fill();
    if (kind === 1) { c.fillStyle = 'rgba(255,255,255,.55)'; c.fillRect(-24, 12, 48, 5); c.fillRect(-24, 52, 48, 5); } c.fillStyle = '#c08a4e'; for (const s of kind === 2 ? [0] : [-16, 16]) c.fillRect(s - 2, -8, 4, 13); c.restore();
  }
  const HUES = ['#ef5d6b', '#ffd35c', '#ffffff', '#4a72ee', '#ff8a5c', '#38a366'];
  const scene = { el, canvas, still: 9, threshold: 0.35,
    layout(w, h, phone) { W = w; H = h; k = phone ? 0.72 : clamp(W / 1500, 0.82, 1.05); wall = phone ? 92 : Math.max(236 * k, (W - 1320) / 2 + 210 * k); x0 = wall; x1 = W - wall; top = phone ? 86 : 96 * k; },
    frame(c, t) {
      now = t; let u = STILL ? scene.still : t - from; if (!STILL && u > T.end) { from = t; u = 0; if (!held) say(1 - n); }
      c.fillStyle = '#8fcdea'; c.fillRect(0, 0, W, H); c.fillStyle = 'rgba(255,255,255,.72)'; for (let i = 0; i < 4; i++) { const x = ((hash(i, 3) * W + t * 6) % (W + 240)) - 120, y = 34 + hash(i, 4) * H * 0.62; for (const [dx, dy, r] of [[-30, 4, 16], [0, -4, 24], [30, 5, 18]]) { c.beginPath(); c.ellipse(x + dx, y + dy, r * 1.4, r * 0.8, 0, 0, TAU); c.fill(); } }
      const L = house(c, x0, 1, '#e08a5c', '#c06f45', '#2f7f74', t), R = house(c, x1, -1, '#ecc266', '#cfa147', '#3f66b5', t);
      // The low line with the washing, and the one above it for the post.
      const low = (q) => [lerp(x0, x1, q), top + 128 * k + Math.sin(q * Math.PI) * 30 * k]; c.strokeStyle = 'rgba(50,60,75,.7)'; c.lineWidth = 1.6; for (const f of [line, low]) { c.beginPath(); for (let i = 0; i <= 40; i++) c.lineTo(...f(i / 40)); c.stroke(); }
      const many = Math.max(3, Math.floor((x1 - x0) / (118 * k))); for (let i = 0; i < many; i++) { const [x, y] = low((i + 0.5) / many); cloth(c, [0, 1, 2, 0, 2, 1][(i * 5) % 6], x, y, HUES[(i * 7 + 1) % 6], Math.sin(t * 1.3 + i * 1.4) * 0.07); }
      c.fillStyle = '#5a4634'; for (const x of [x0, x1]) for (const y of [top, top + 128 * k]) { c.beginPath(); c.arc(x, y, 6 * k, 0, TAU); c.fill(); }
      const edge = (note.offsetWidth / 2 + 14) / (x1 - x0), there = ease((u - T.go) / (T.there - T.go)), back = ease((u - T.home) / (T.back - T.home)), q = lerp(edge, 1 - edge, there - back), [x, y] = line(clamp(q, 0, 1)), turn = clamp((u - T.write) / 0.5), wide = Math.abs(Math.cos(turn * Math.PI)), moving = (there > 0 && there < 1) || (back > 0 && back < 1);
      note.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translateX(-50%) rotate(${(Math.sin(t * (moving ? 5 : 1.4)) * (moving ? 2.4 : 0.9)).toFixed(2)}deg) scaleX(${STILL ? 1 : wide.toFixed(3)})`; note.style.opacity = STILL ? 1 : clamp(u / 0.4) * clamp((T.end - u) / 0.4); note.toggleAttribute('data-back', turn > 0.5);
      heads.forEach((h, i) => { const [cx, cy] = i ? R : L, nod = STILL ? 0 : Math.sin(t * 1.7 + i * 2) * 2, look = (i ? there > 0.9 && u < T.home : u < T.go || back > 0.9) ? (i ? -7 : 7) * k : 0; h.style.transform = `translate(${(cx + look).toFixed(1)}px, ${(cy + 38 * k + nod).toFixed(1)}px) translate(-50%, -50%)`; });
    } };
  return run(scene);
}
