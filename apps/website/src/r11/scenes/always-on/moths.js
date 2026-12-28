// Moths come to the light that is on. Leave your own lamp burning, or let the street lamp do it: the same moths fly round either one, and each
// has the logo of what it brings on its wings. Switch as often as you like.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, bitmap, clamp, hash, press, run, set } from '../scene.js';
import { FROM, keys } from './parts.js';

const SAY = ['<b>vps-ams</b> listens for @fathom_ops_bot. The bot token stays on it.', '<b>Happier Cloud</b> listens for @fathom_ops_bot and wakes the machine it answers on.'];
const KINDS = ['telegram', 'slack', 'github', 'linear', 'webhook', 'monitor', 'schedule'], WING = { telegram: '#5cc3f5', slack: '#e8a7c8', github: '#e6e2da', linear: '#a3abf5', webhook: '#8fd6a5', monitor: '#f2a093', schedule: '#f6cf78' };
export const html = `<div class="mo" data-on="own"><canvas aria-hidden="true"></canvas><p class="mo__o"><b>vps-ams</b>your own machine</p><p class="mo__c"><b>Happier Cloud</b>on all night</p></div>
  <div class="mo-k">${keys('Where it listens', ['Your own always-on machine', 'Let Happier Cloud run it'])}<p class="ao-t ed-reserve"><span aria-live="polite">${SAY[0]}</span>${reserveHTML(SAY)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mo'), canvas = el.querySelector('canvas'), buttons = [...host.querySelectorAll('.mo-k button')], told = host.querySelector('.mo-k .ao-t span');
  let W, H, k, lamps, faces, moths, at = 0, since = 0, held = false; const glow = [1, 0];
  const pick = (i) => { at = i; since = 0; el.dataset.on = i ? 'cloud' : 'own'; press(buttons, i); if (told.dataset.i !== String(i)) { told.dataset.i = i; told.innerHTML = SAY[i]; } };
  const box = (c, x, y, w, h, f, r = 0) => { c.fillStyle = f; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  const shine = (c, x, y, r, a) => { if (a < 0.02) return; const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(255,224,150,${0.62 * a})`); g.addColorStop(0.3, `rgba(255,205,120,${0.24 * a})`); g.addColorStop(1, 'rgba(255,200,110,0)'); c.fillStyle = g; c.fillRect(x - r, y - r, 2 * r, 2 * r); };
  const scene = {
    el, canvas, still: 2, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      W = w; H = h; k = phone ? 0.68 : clamp(W / 1700, 0.86, 1.08); const mid = W / 2, gap = Math.min(W * 0.255, 430); lamps = phone ? [[W * 0.29, H - 222], [W * 0.76, H - 318]] : [[mid - gap, H - 226], [mid + gap, H - 344]];
      faces = Object.fromEntries(await Promise.all(KINDS.filter((id) => !FROM[id].d).map(async (id) => [id, await bitmap(id, Math.round(26 * dpr), '#1d1a2c')])));
      const n = phone ? 16 : 30; if (!moths || moths.length !== n) moths = Array.from({ length: n }, (_, i) => ({ id: KINDS[i % KINDS.length], x: lamps[at][0], y: lamps[at][1], r: 84 + hash(i, 1) ** 0.7 * 220, sp: (0.5 + hash(i, 2) * 0.8) * (i % 2 ? 1 : -1), a: hash(i, 3) * TAU, late: hash(i, 4) * 1.1, s: 0.72 + hash(i, 5) * 0.5, from: at }));
    },
    frame(c, t, dt) {
      since += dt; if (!STILL && !held && since > 4.6) pick(1 - at); for (const i of [0, 1]) glow[i] = STILL ? +(i === at) : glow[i] + ((i === at ? 1 : 0.04) - glow[i]) * clamp(dt * 7);
      c.fillStyle = '#fff'; for (let i = 0; i < W / 20; i++) { c.globalAlpha = 0.25 + 0.4 * Math.abs(Math.sin(t * 0.6 + i)); c.fillRect(hash(i, 11) * W, hash(i, 12) * H * 0.75, 1.8, 1.8); } c.globalAlpha = 1;
      const [own, street] = lamps, floor = H - 34 * k;
      c.fillStyle = 'rgba(255,255,255,.045)'; c.beginPath(); c.moveTo(0, floor); for (let x = 0; x <= W; x += 40) c.lineTo(x, floor - (70 + 46 * Math.sin(x / 210) + 22 * Math.sin(x / 77)) * k); c.lineTo(W + 40, floor - 60 * k); c.lineTo(W + 40, floor); c.fill();
      // Your house, with its lamp at the door.
      const hx = own[0] - 96 * k, hw = Math.max(330 * k, hx + 40); box(c, hx - hw, floor - 252 * k, hw, 252 * k, '#4a3357'); c.fillStyle = '#6d4668'; c.beginPath(); c.moveTo(hx + 34 * k, floor - 246 * k); c.lineTo(hx - 70 * k, floor - 336 * k); c.lineTo(hx - hw, floor - 336 * k); c.lineTo(hx - hw, floor - 246 * k); c.fill();
      box(c, hx - 92 * k, floor - 158 * k, 66 * k, 158 * k, '#2c1d38', 4); box(c, hx - 208 * k, floor - 176 * k, 78 * k, 78 * k, '#2c1d38', 4); box(c, hx - 200 * k, floor - 168 * k, 62 * k, 62 * k, glow[0] > 0.5 ? '#ffd98a' : '#3a2a4a', 2); c.fillStyle = '#2c1d38'; c.fillRect(hx - 171 * k, floor - 168 * k, 4 * k, 62 * k);
      // On the sill of that window: the small computer that stays on.
      box(c, hx - 192 * k, floor - 122 * k, 46 * k, 15 * k, '#d9dde6', 4 * k); c.fillStyle = glow[0] > 0.5 ? '#37b36c' : '#8b94a6'; c.beginPath(); c.arc(hx - 154 * k, floor - 114 * k, 2.6 * k, 0, TAU); c.fill();
      c.strokeStyle = '#8b7a96'; c.lineWidth = 5 * k; c.beginPath(); c.moveTo(hx, own[1] - 32 * k); c.quadraticCurveTo(own[0] - 4 * k, own[1] - 62 * k, own[0], own[1] - 24 * k); c.stroke(); shine(c, own[0], own[1], 330 * k, glow[0]);
      c.fillStyle = '#8b7a96'; c.beginPath(); c.moveTo(own[0] - 23 * k, own[1] - 10 * k); c.lineTo(own[0] - 9 * k, own[1] - 27 * k); c.lineTo(own[0] + 9 * k, own[1] - 27 * k); c.lineTo(own[0] + 23 * k, own[1] - 10 * k); c.fill(); c.fillStyle = glow[0] > 0.3 ? '#fff3cf' : '#6a5c78'; c.beginPath(); c.arc(own[0], own[1], 15 * k, 0, TAU); c.fill();
      // The street lamp.
      const px = street[0] + 74 * k; box(c, px - 5 * k, street[1] - 34 * k, 10 * k, floor - street[1] + 34 * k, '#75809e'); box(c, px - 15 * k, floor - 26 * k, 30 * k, 26 * k, '#75809e', 4); c.strokeStyle = '#75809e'; c.lineWidth = 8 * k; c.beginPath(); c.moveTo(px, street[1] - 24 * k); c.quadraticCurveTo(px - 4 * k, street[1] - 62 * k, street[0], street[1] - 30 * k); c.stroke();
      if (glow[1] > 0.05) { const g = c.createLinearGradient(0, street[1], 0, floor); g.addColorStop(0, `rgba(255,226,150,${0.34 * glow[1]})`); g.addColorStop(1, `rgba(255,226,150,${0.05 * glow[1]})`); c.fillStyle = g; c.beginPath(); c.moveTo(street[0] - 26 * k, street[1]); c.lineTo(street[0] + 26 * k, street[1]); c.lineTo(street[0] + 250 * k, floor); c.lineTo(street[0] - 250 * k, floor); c.fill(); } shine(c, street[0], street[1], 360 * k, glow[1]);
      c.fillStyle = '#75809e'; c.beginPath(); c.ellipse(street[0], street[1] - 12 * k, 40 * k, 20 * k, 0, Math.PI, 0); c.fill(); c.fillStyle = glow[1] > 0.3 ? '#fff3cf' : '#4c5678'; c.beginPath(); c.ellipse(street[0], street[1] - 12 * k, 30 * k, 13 * k, 0, 0, Math.PI); c.fill();
      box(c, 0, floor, W, H - floor, '#141236');
      // The moths: after a switch each leaves in its own moment, over the roofs, to the other light.
      moths.forEach((m, i) => {
        const go = STILL ? 1 : clamp(since / 0.4 - m.late), l = lamps[go ? at : 1 - at]; m.a += dt * m.sp; const tx = l[0] + Math.cos(m.a) * m.r * k * (1 + 0.2 * Math.sin(t * 1.3 + i)), ty = l[1] + Math.sin(m.a * 1.3 + i) * m.r * k * 0.62 + 10 * k, v = STILL ? 1 : clamp(dt * (1.7 + hash(i, 6) * 1.6)); const ox = m.x; m.x += (tx - m.x) * v; m.y += (Math.min(ty, floor - 20 * k) - m.y) * v + Math.sin(t * 9 + i * 2) * 0.7; if (Math.abs(m.x - W / 2) < 340 * k) m.y += (Math.max(m.y, H - 372) - m.y) * clamp(dt * 9 + (STILL ? 1 : 0)); // nobody flies through the words
        const flap = 0.42 + 0.58 * Math.abs(Math.sin(t * (9 + hash(i, 7) * 5) + i)), s = 21 * m.s * k, tilt = clamp((m.x - ox) * 0.06, -0.7, 0.7); c.save(); c.translate(m.x, m.y); c.rotate(tilt);
        for (const d of [-1, 1]) { c.save(); c.scale(d * flap, 1); c.fillStyle = WING[m.id]; c.beginPath(); c.moveTo(0, -s * 0.2); c.bezierCurveTo(s * 0.5, -s * 1.5, s * 1.9, -s * 1.1, s * 1.6, -s * 0.1); c.bezierCurveTo(s * 1.5, s * 0.3, s * 1.3, s * 0.9, s * 0.8, s * 0.9); c.bezierCurveTo(s * 0.3, s * 0.9, 0, s * 0.4, 0, s * 0.2); c.fill(); if (faces[m.id]) { c.scale(d, 1); c.drawImage(faces[m.id], d > 0 ? s * 0.5 : -s * 1.3, -s * 0.72, s * 0.8, s * 0.8); } else { c.fillStyle = 'rgba(29,26,44,.8)'; c.beginPath(); c.arc(s * 0.92, -s * 0.34, s * 0.27, 0, TAU); c.fill(); } c.restore(); }
        box(c, -s * 0.14, -s * 0.55, s * 0.28, s * 1.2, '#2a2440', s * 0.14); c.strokeStyle = '#2a2440'; c.lineWidth = 1.4; c.beginPath(); c.moveTo(0, -s * 0.5); c.quadraticCurveTo(-s * 0.2, -s, -s * 0.5, -s); c.moveTo(0, -s * 0.5); c.quadraticCurveTo(s * 0.2, -s, s * 0.5, -s); c.stroke(); c.restore();
      });
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i); scene.redraw(); }; });
  return run(scene);
}
