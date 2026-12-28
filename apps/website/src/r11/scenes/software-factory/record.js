// One incident as a scratch in a record. Every time round the needle jumps at the same place, and the sound that runs across the whole
// screen breaks there. Ten stops stand round the record: at the fix the scratch gets smaller, after your release it is gone, and the
// record plays right through. The stops, their words and their buttons are the work loop's own (engines/work-loop.js).
import { mountWorkLoop, workLoopHTML } from '../../engines/work-loop.js';
import { STILL, TAU, lerp, run } from '../scene.js';
import { C, box, disc, line } from './parts.js';

export const html = `<div class="fy-r"><canvas aria-hidden="true"></canvas>${workLoopHTML({ id: 'loop' })}</div>`;
const TURN = 2.6, READ = 2.6, GATE = 5, DEEP = [1, 1, 0.8, 0.62, 0.62, 0.55, 0.55, 0.5, 0, 0], CLEAN = 8; // seconds a turn takes, how long a stop stays, how long one of yours waits, how deep the scratch is at each stop

export function mount(host) {
  const el = host.querySelector('.fy-r'), canvas = el.querySelector('canvas'), wl = el.querySelector('[data-wl]'), stops = [...wl.querySelectorAll('.wl-stop')], list = wl.querySelector('.wl-stops'); let W, H, k, small, R, x0, y0, dark, deep = 1, turn = 0, idle = 0, was = -1, wave = [], jump = 0, ink;
  mountWorkLoop(wl);
  /** The loop plays when one of its own buttons sends it on. These two have no face: one starts the round again, one goes to the next stop. */
  const again = document.createElement('span'); again.dataset.wlTo = 'alert'; again.hidden = true; const on = document.createElement('span'); on.dataset.wlNext = ''; on.hidden = true; wl.append(again, on); const send = (n) => n?.dispatchEvent(new MouseEvent('click', { bubbles: true })), start = () => send(again); let begun = STILL;
  stops.forEach((s) => s.addEventListener('click', (e) => { if (e.isTrusted) idle = -9; }));
  const scene = {
    el, canvas, still: 0.6, threshold: 0.3,
    layout(w, h) { W = w; H = h; small = w < 820; dark = document.documentElement.dataset.theme !== 'light'; const a = canvas.getBoundingClientRect(), r = list.getBoundingClientRect(); x0 = r.left - a.left + r.width / 2; y0 = r.top - a.top + r.height / 2; R = r.width * (small ? 0.34 : 0.35); k = R / 190; ink = dark ? '255,240,222' : '40,30,24'; wave = Array.from({ length: Math.ceil(W / 5) + 2 }, () => 0); },
    frame(c, t, dt) {
      if (!begun) { begun = true; start(); } const at = Math.max(0, stops.findIndex((s) => s.hasAttribute('data-at')));
      if (at !== was) { was = at; idle = Math.min(idle, 0); } idle += dt; const gate = stops[at].hasAttribute('data-gate'); if (!STILL && idle > (gate ? GATE : at === stops.length - 1 ? 5 : READ)) { if (at === stops.length - 1) start(); else send(on); idle = 0; }
      deep = lerp(deep, DEEP[at], Math.min(1, dt * 3 || 1)); const before = turn; turn = (turn + dt / TURN) % 1; const hit = before < 0.62 && turn >= 0.62; if (hit && deep > 0.05) jump = 1; jump = Math.max(0, jump - dt * 4);
      // The sound, from the record to both edges: smooth, but for the place where the needle jumps.
      const n = Math.floor(t * 70) - (scene.n ?? 0); scene.n = Math.floor(t * 70); for (let i = 0; i < Math.min(n, 60); i++) { wave.pop(); const p = scene.n - n + i; wave.unshift(jump > 0.05 ? (p % 2 ? -1 : 1) * deep * (0.4 + jump * 0.9) * -1 : Math.sin(p * 0.13) * 0.34 + Math.sin(p * 0.047) * 0.2); } if (STILL && !wave[9]) wave = wave.map((_, i) => (deep > 0.05 && i % 130 > 58 && i % 130 < 72 ? (i % 2 ? 1 : -1) * deep : Math.sin(i * 0.13) * 0.34 + Math.sin(i * 0.047) * 0.2));
      const amp = (small ? 22 : 34), from = R * 1.02; for (const side of [-1, 1]) { let red = false; c.lineWidth = 2.4; c.lineJoin = 'round'; c.beginPath(); for (let i = 0; i < wave.length; i++) { const x = x0 + side * (from + i * 5); if (x < -10 || x > W + 10) break; const v = wave[i], sharp = Math.abs(v) > 0.56; if (sharp !== red) { c.lineTo(x, y0 + v * amp); c.strokeStyle = red ? C.red : `rgba(${ink},.3)`; c.stroke(); c.beginPath(); red = sharp; } c.lineTo(x, y0 + v * amp); } c.strokeStyle = red ? C.red : `rgba(${ink},.3)`; c.stroke(); }
      // The record: grooves, a shine that stands still, the scratch that comes round.
      disc(c, x0, y0 + 8 * k, R * 1.06, dark ? 'rgba(0,0,0,.45)' : 'rgba(60,30,10,.16)'); disc(c, x0, y0, R * 1.05, dark ? '#3a332d' : '#cfc3b3'); disc(c, x0, y0, R, '#17161c'); c.lineWidth = 1; for (let r = R * 0.45; r < R * 0.97; r += 4.6 * k) { c.strokeStyle = `rgba(255,255,255,${0.05 + ((r * 7) % 5) * 0.008})`; c.beginPath(); c.arc(x0, y0, r, 0, TAU); c.stroke(); }
      for (const a of [-0.9, 2.24]) { c.fillStyle = 'rgba(255,255,255,.07)'; c.beginPath(); c.moveTo(x0, y0); c.arc(x0, y0, R * 0.98, a, a + 0.42); c.fill(); }
      const spin = turn * TAU; c.save(); c.translate(x0, y0); c.rotate(spin); if (deep > 0.02) { c.globalAlpha = Math.min(1, deep * 1.4); line(c, [[R * lerp(0.72, 0.46, deep), -5 * k], [R * 0.7, 5 * k], [R * 0.78, -4 * k], [R * lerp(0.8, 0.98, deep), 7 * k]], '#ff5b45', lerp(2, 5.5, deep) * k); c.globalAlpha = 1; }
      disc(c, 0, 0, R * 0.36, at >= CLEAN ? '#37a26c' : C.sun); c.strokeStyle = 'rgba(29,33,64,.24)'; c.lineWidth = 2 * k; c.beginPath(); c.arc(0, 0, R * 0.3, 0, TAU); c.stroke(); for (let i = 0; i < 3; i++) box(c, -R * 0.17, R * (0.1 + i * 0.05), R * (0.34 - i * 0.07), 3 * k, 'rgba(29,33,64,.4)', 2); disc(c, 0, 0, 6 * k, '#17161c'); c.restore();
      // The arm with its needle; it hops when the scratch comes by.
      const px = x0 + R * 1.02, py = y0 - R * 0.72, na = -0.62, hop = Math.sin(jump * Math.PI) * 13 * k * deep, nx = x0 + Math.cos(na) * R * 0.76, ny = y0 + Math.sin(na) * R * 0.76 - hop; disc(c, px, py, 21 * k, dark ? '#5b5148' : '#a89a87'); disc(c, px, py, 12 * k, '#e9e3da'); line(c, [[px, py], [px - 6 * k, lerp(py, ny, 0.5)], [nx + 9 * k, ny - 12 * k]], '#e9e3da', 6.5 * k); c.save(); c.translate(nx, ny); c.rotate(0.62); box(c, -7 * k, -20 * k, 15 * k, 30 * k, at >= CLEAN || jump < 0.05 ? '#e9795a' : C.red, 4 * k); c.restore();
      if (jump > 0.05 && deep > 0.05) for (let i = 0; i < 5; i++) { const a = na - 1.2 + i * 0.6, r0 = 24 * k, r1 = r0 + 16 * k * jump; line(c, [[nx + Math.cos(a) * r0, ny + Math.sin(a) * r0], [nx + Math.cos(a) * r1, ny + Math.sin(a) * r1]], '#ff5b45', 3 * k); }
    },
  };
  return run(scene);
}
