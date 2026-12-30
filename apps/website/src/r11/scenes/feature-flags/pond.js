// A frozen village pond. Somebody has to step on it first, and that is you. Then ten in a hundred, then half the village, then everybody.
// There are a hundred people here, and whoever is on the ice stays on it when more come. One dog didn't wait for anybody.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { box, line, oval, shape } from './paint.js';

const STEPS = [
  { name: 'Nobody', n: 0, says: '<b>It’s in your app, switched off.</b> Everybody still gets what they know.' },
  { name: 'You', n: 1, says: '<b>You look at it first,</b> on the real page. Nobody else sees it.' },
  { name: '10 in 100', n: 10, says: '<b>Ten in a hundred.</b> The other ninety don’t notice a thing.' },
  { name: '50 in 100', n: 50, says: '<b>Half of them.</b> The first ten are still among them.' },
  { name: 'Everybody', n: 100, says: '<b>Everybody.</b> One press, and they’re all back on the shore.' },
], AT = [0, 0.7, 3.4, 6.6, 9.6], LAP = 15, CROSS = 1.7;

export const html = `<div class="pd"><canvas aria-hidden="true"></canvas><b class="pd__you" aria-hidden="true">You</b>
  <div class="pd__f"><div class="pd__k" role="group" aria-label="Who gets it">${STEPS.map((s, i) => `<button type="button" aria-pressed="${i === 2}">${s.name}</button>`).join('')}</div><p class="ed-reserve"><span aria-live="polite">${STEPS[2].says}</span>${reserveHTML(STEPS.map((s) => s.says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pd'), canvas = el.querySelector('canvas'), you = el.querySelector('.pd__you'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.pd__f p span');
  let W, H, k, ice, P, folk = [], step = STILL ? 2 : 0, held = false, start = 0, now = 0;
  const go = (i) => { if (i === step) return; step = i; press(keys, i); says.innerHTML = STEPS[i].says; };
  /** Where somebody skates at time t: rounds of their own over the ice. */
  const glide = (p, t) => { const a = p.a + t * p.speed, r = p.r * (1 + 0.1 * Math.sin(t * 0.37 + p.i)); return [ice.x + Math.cos(a) * ice.rx * r, ice.y + Math.sin(a) * ice.ry * r, Math.sin(a) * p.speed > 0 ? -1 : 1]; };
  function person(c, p, x, y, dir, skating, t) {
    const s = k * p.tall * lerp(0.74, 1.12, clamp((y - (ice.y - ice.ry)) / (ice.ry * 2))), push = skating ? Math.sin(t * 3.4 + p.i * 1.7) : 0, sway = push * 0.1 + (skating ? dir * 0.12 : 0), coat = p.i ? P.coats[Math.floor(hash(p.i, 3) * P.coats.length)] : '#d8402f';
    if (skating) { c.globalAlpha = P.mirror; oval(c, x, y + 15 * s, 7 * s, 16 * s, coat); c.globalAlpha = 1; } else oval(c, x, y + 1, 9 * s, 2.6 * s, 'rgba(30,50,70,.16)');
    c.save(); c.translate(x, y); c.rotate(sway); c.scale(dir * s, s);
    line(c, [[-2, -15], [-3 - push * 8, -7], [-4 - push * 13, -1 - Math.max(0, push) * 5]], P.leg, 4); line(c, [[3, -15], [4 + push * 4, -7], [4 + push * 5, -1]], P.leg, 4); if (skating) line(c, [[-1 + push * 5, 0.6], [10 + push * 5, 0.6]], P.blade, 1.5);
    if (skating) line(c, [[-5, -39], [-14 - Math.abs(push) * 4, -38 + Math.sin(t * 6 + p.i) * 2]], p.scarf, 3.6);
    box(c, -8.5, -41, 17, 28, coat, 7); if (skating) { line(c, [[-5, -34], [-13, -27 + push * 4]], coat, 4.6); line(c, [[5, -34], [13, -28 - push * 5]], coat, 4.6); } else { const rub = Math.sin(t * 7 + p.i) * 1.2 * (hash(p.i, 8) > 0.6 ? 1 : 0); line(c, [[-6, -33], [1 + rub, -26]], coat, 4.6); line(c, [[6, -33], [1 - rub, -25]], coat, 4.6); }
    box(c, -6, -43, 12, 5, p.scarf, 2.4); oval(c, 0, -49, 6.6, 6.8, P.skin[p.i % 3]); c.fillStyle = p.cap; c.beginPath(); c.arc(0, -50.5, 7.2, Math.PI, TAU); c.fill(); box(c, -8, -52, 16, 3.6, p.cap, 1.8); oval(c, 0, -58.5, 2.6, 2.6, '#fff'); c.restore(); return y - 66 * s;
  }
  const dog = (c, x, y, s, dir, t) => { c.save(); c.translate(x, y); c.scale(dir * s, s); c.rotate(Math.sin(t * 2.1) * 0.16); for (const [a, b] of [[-9, -17], [-5, 0], [7, 5], [10, 19]]) line(c, [[a, -9], [b, -1]], '#8a5a34', 3); oval(c, 0, -13, 14, 6.6, '#a87043'); line(c, [[-12, -15], [-20, -22 + Math.sin(t * 13) * 3]], '#a87043', 3.4); oval(c, 15, -20, 6.6, 5.8, '#a87043'); oval(c, 20.5, -18.5, 3.6, 2.8, '#c99468'); oval(c, 23.4, -19.4, 1.4, 1.3, '#2a1a12'); shape(c, [[11, -24], [8, -14], [14.5, -19]], '#6f4526'); oval(c, 16.4, -21.6, 1.1, 1.1, '#2a1a12'); c.restore(); };
  function village(c) {
    const y = ice.y - ice.ry - 54 * k; c.fillStyle = P.hill; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 30; x += 30) c.lineTo(x, y - 14 * k - Math.sin(x * 0.0031 + 0.6) * 26 * k - Math.sin(x * 0.009) * 8 * k); c.lineTo(W, H); c.fill();
    for (let i = 0; i < W / 62; i++) { const x = (i + hash(i, 1)) * 62, s = (16 + hash(i, 2) * 20) * k, by = y + 12 * k; for (let j = 0; j < 3; j++) shape(c, [[x - s * (0.62 - j * 0.14), by - j * s * 0.62], [x, by - s - j * s * 0.62], [x + s * (0.62 - j * 0.14), by - j * s * 0.62]], P.fir); }
    const houses = W < 820 ? 4 : 9; for (let i = 0; i < houses; i++) { const x = W * ((i + 0.5) / houses) + (hash(i, 6) - 0.5) * 60, w = (44 + hash(i, 7) * 26) * k, h = (28 + hash(i, 8) * 12) * k, by = y + 22 * k; box(c, x - w / 2, by - h, w, h, P.house[i % 3]); shape(c, [[x - w / 2 - 6 * k, by - h], [x, by - h - 25 * k], [x + w / 2 + 6 * k, by - h]], P.snow); for (const q of [-0.24, 0.24]) box(c, x + q * w - 4 * k, by - h * 0.7, 8 * k, 9 * k, P.lit, 1); }
    if (W > 700) { const x = W * 0.5 - 6 * k, by = y + 24 * k; box(c, x - 11 * k, by - 66 * k, 22 * k, 66 * k, P.house[1]); shape(c, [[x - 15 * k, by - 66 * k], [x, by - 112 * k], [x + 15 * k, by - 66 * k]], P.snow); oval(c, x, by - 52 * k, 5 * k, 5 * k, P.lit); }
  }
  const scene = {
    el, canvas, still: 40, threshold: 0.25,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.66 : clamp(W / 1500, 0.84, 1.08); ice = { x: W / 2, y: H * (phone ? 0.63 : 0.6), rx: W * (phone ? 0.5 : 0.43), ry: H * (phone ? 0.235 : 0.27) };
      P = isDark() ? { hill: '#21364d', fir: '#142a3a', house: ['#5b4a4c', '#6b5546', '#4c4a5e'], snow: '#9db8cf', lit: '#ffcf7a', bank: '#8fabc4', bank2: '#7a97b2', rim: '#6f8ea9', ice: '#3b6c8c', shine: 'rgba(255,255,255,.13)', leg: '#1d2836', blade: '#dfe9f2', mirror: 0.16, coats: ['#d8824a', '#5b86c4', '#e0b04c', '#6ba883', '#a873a6', '#d9d2c5', '#c7565f'], skin: ['#e8b98f', '#b77d54', '#f0cda9'] }
        : { hill: '#e6f0f6', fir: '#6f9486', house: ['#d99a7c', '#e6b98c', '#b9a3bd'], snow: '#ffffff', lit: '#ffdf8f', bank: '#ffffff', bank2: '#eef5f9', rim: '#c5dae7', ice: '#a9d1e6', shine: 'rgba(255,255,255,.55)', leg: '#33435a', blade: '#5e7489', mirror: 0.13, coats: ['#d2703a', '#3f74b5', '#dca02f', '#4f9470', '#955d98', '#7d8797', '#bd4650'], skin: ['#e8b98f', '#a86c43', '#f0cda9'] };
      const caps = ['#c8412f', '#2f5f9d', '#e2ab39', '#4c8a62', '#f4efe6'];
      folk = Array.from({ length: 100 }, (_, i) => {
        // They wait along the far shore and round both ends of it, never in front of the ice.
        const u = i ? ((i * 37) % 99) / 98 : 0.5, row = i % 3, a = Math.PI * lerp(phone ? 1.02 : 1.0, phone ? 1.98 : 2.0, u), out = 1.05 + row * (phone ? 0.075 : 0.06) + hash(i, 4) * 0.02;
        return { i, home: [ice.x + Math.cos(a) * ice.rx * (out + (phone ? -0.04 : 0.02)), ice.y + Math.sin(a) * ice.ry * (out + 0.16)], a: hash(i, 5) * TAU, r: i ? 0.24 + hash(i, 6) * 0.62 : 0.42, speed: (hash(i, 7) > 0.5 ? 1 : -1) * (0.22 + hash(i, 9) * 0.2), tall: 0.8 + hash(i, 10) * 0.3, scarf: caps[(i * 3) % 5], cap: i ? caps[(i * 7 + 1) % 5] : '#f3c65a', in: STILL ? +(i < STEPS[step].n) : 0 };
      });
    },
    frame(c, t, dt) {
      now = t; if (!STILL && !held) { const u = t - start; if (u > LAP) { start = t; go(0); } else go(AT.findLastIndex((a) => u >= a)); } const n = STEPS[step].n; village(c);
      c.fillStyle = P.bank2; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 30; x += 30) c.lineTo(x, ice.y - ice.ry - 36 * k - Math.sin(x * 0.005 + 2) * 8 * k); c.lineTo(W, H); c.fill();
      oval(c, ice.x, ice.y + 4 * k, ice.rx * 1.05, ice.ry * 1.13, P.bank); oval(c, ice.x, ice.y, ice.rx * 1.012, ice.ry * 1.03, P.rim); oval(c, ice.x, ice.y + 5 * k, ice.rx, ice.ry, P.ice); c.save(); c.beginPath(); c.ellipse(ice.x, ice.y + 5 * k, ice.rx, ice.ry, 0, 0, TAU); c.clip();
      for (let i = 0; i < 9; i++) { const x = ice.x + (hash(i, 21) - 0.5) * ice.rx * 1.8, y = ice.y + (hash(i, 22) - 0.5) * ice.ry * 1.6, w = (70 + hash(i, 23) * 150) * k; shape(c, [[x, y], [x + w, y - 5 * k], [x + w * 0.9, y], [x + w * 0.1, y + 5 * k]], P.shine); } c.lineWidth = 1.2; c.strokeStyle = P.shine; for (let i = 0; i < 7; i++) { c.beginPath(); c.ellipse(ice.x + (hash(i, 31) - 0.5) * ice.rx, ice.y + (hash(i, 32) - 0.5) * ice.ry * 0.7, ice.rx * (0.12 + hash(i, 33) * 0.2), ice.ry * (0.16 + hash(i, 34) * 0.24), 0, hash(i, 35) * 6, hash(i, 35) * 6 + 3.6); c.stroke(); } c.restore();
      const put = folk.map((p) => {
        if (!STILL) p.in = clamp(p.in + (p.i < n ? 1 : -1) * dt / (CROSS * (0.8 + hash(p.i, 12) * 0.9)) * (p.i < n || p.in < 1 || hash(p.i, 13) < 0.92 ? 1 : 0.4)); const u = ease(p.in), [gx, gy, dir] = glide(p, t), x = lerp(p.home[0], gx, u), y = lerp(p.home[1], gy, u); return { p, x, y, dir: u > 0.5 ? dir : Math.sign(ice.x - p.home[0]) || 1, on: u > 0.45 };
      }), dx = glide({ a: 2, r: 0.7, speed: -0.17, i: 200 }, t); put.push({ y: dx[1], dog: dx }); put.sort((a, b) => a.y - b.y);
      for (const q of put) { if (q.dog) { dog(c, dx[0], dx[1], k * 0.95, dx[2], STILL ? 0 : t); continue; } const top = person(c, q.p, q.x, q.y, q.dir, q.on, t); if (!q.p.i) you.style.transform = `translate(${q.x.toFixed(1)}px, ${(top - 4).toFixed(1)}px) translate(-50%, -100%)`; }
    },
  };
  if (!STILL) { step = -1; go(0); }
  keys.forEach((b, i) => { b.onclick = () => { held = true; go(i); if (STILL) scene.layout(W, H, W < 820); scene.redraw(); }; });
  return run(scene);
}
