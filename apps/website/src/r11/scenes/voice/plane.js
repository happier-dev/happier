// A small plane tows Voice's answer across the sky, and the answer goes on and on. Somebody on the hill has heard enough and says so: the
// banner falls off, and the plane comes back at once with what they wanted.
import { STILL, TAU, clamp, ease, hash, run, set } from '../scene.js';
import { keys, person } from './parts.js';

const LONG = 'Good question. So, the short version is that the relay retry is nearly there, although there is one small thing about how the waits add up, and to explain that I should go back to Monday, when Codex first tried it without a cap, which sounded fine, until…';
const CUTS = [{ ask: 'Shorter, please.', say: 'Two tests still fail.' }, { ask: 'Which ones?', say: 'Two events at once, and a slow network.' }, { ask: 'Stop.', say: 'OK.' }];
/** Seconds: how long it may go on before somebody else says it, how long the short answer stays. */
const PATIENCE = 11, STAY = 6.5;

export const html = `<div class="vpl"><canvas aria-hidden="true"></canvas><p class="v-hide">Voice: “${LONG}” You: “${CUTS[0].ask}” Voice: “${CUTS[0].say}”</p>
  <div class="vpl__g"><svg viewBox="0 0 1600 200" preserveAspectRatio="none" aria-hidden="true"><path d="M0 92Q260 20 560 74T1080 60Q1360 6 1600 78V200H0z" fill="var(--hill)"/><path d="M0 128Q300 70 700 108T1240 100Q1440 84 1600 122V200H0z" fill="var(--hill-2)"/></svg>
    <div class="vpl__me"><p aria-hidden="true">“${CUTS[0].ask}”</p>${person('#f2c14e')}</div>${keys('Talk over it', CUTS.map((x) => `“${x.ask}”`), -1)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.vpl'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')], shout = el.querySelector('.vpl__me p');
  let W = 0, H = 0, size = 30, font = '', wide = new Map(), plane = null, falling = [], state = 'long', since = 0, now = 0, pick = STILL ? -1 : 0, clouds = [], cloud, rope;
  const w = (c, ch) => { if (!wide.has(ch)) { c.font = font; wide.set(ch, c.measureText(ch).width); } return wide.get(ch); };
  const length = (c, text) => [...text].reduce((n, ch) => n + w(c, ch), 0) + size * 2.2;
  /** The cloth behind the plane: a waving strip with its words on it. x is its front edge. */
  function banner(c, text, x, y, t, alive = 1) {
    const h = size * 1.95, len = length(c, text), at = (d) => y + Math.sin(d / 74 - t * 4.2) * (3 + Math.min(9, d / 60)) * alive, tilt = (d) => Math.cos(d / 74 - t * 4.2) * (3 + Math.min(9, d / 60)) / 74 * alive, from = Math.max(0, -x - 40), to = Math.min(len, W - x + 40); if (to <= from) return;
    c.fillStyle = '#fffdf7'; c.beginPath(); for (let d = from; d <= to + 11; d += 12) { const q = Math.min(d, to); c[d === from ? 'moveTo' : 'lineTo'](x + q, at(q) - h / 2); } if (to === len) { c.lineTo(x + len + 20, at(len) - h * 0.36); c.lineTo(x + len + 2, at(len)); c.lineTo(x + len + 20, at(len) + h * 0.36); } for (let d = to; d >= from - 11; d -= 12) { const q = Math.max(d, from); c.lineTo(x + q, at(q) + h / 2); } c.closePath(); c.fill();
    c.fillStyle = 'rgba(31,63,104,.07)'; for (let d = from; d < to; d += 6) { const v = tilt(d); if (v > 0) { c.globalAlpha = Math.min(1, v * 9); c.fillRect(x + d, at(d) - h / 2, 6.5, h); } } c.globalAlpha = 1;
    c.fillStyle = '#1c2f4a'; c.font = font; c.textAlign = 'center'; c.textBaseline = 'middle'; let d = size * 1.1;
    for (const ch of text) { const g = w(c, ch), m = d + g / 2; if (ch !== ' ' && x + m > -40 && x + m < W + 40) { c.save(); c.translate(x + m, at(m) + size * 0.04); c.rotate(tilt(m)); c.fillText(ch, 0, 0); c.restore(); } d += g; }
  }
  function aeroplane(c, x, y, t, lean) {
    c.save(); c.translate(x, y); c.rotate(lean); const k = size / 30; c.scale(k, k);
    c.fillStyle = '#b8331f'; c.beginPath(); c.moveTo(86, -8); c.lineTo(112, -40); c.lineTo(124, -40); c.lineTo(118, -4); c.closePath(); c.fill();
    c.fillStyle = '#e04a30'; c.beginPath(); c.moveTo(-8, 0); c.bezierCurveTo(-8, -20, 10, -24, 34, -22); c.bezierCurveTo(64, -20, 96, -12, 122, -4); c.bezierCurveTo(126, 0, 122, 4, 116, 5); c.bezierCurveTo(84, 16, 44, 24, 12, 20); c.bezierCurveTo(-2, 18, -8, 12, -8, 0); c.fill();
    c.fillStyle = '#fff3d8'; c.fillRect(-9, -9, 7, 18); c.fillStyle = '#1c2f4a'; c.beginPath(); c.moveTo(34, -22); c.quadraticCurveTo(40, -38, 54, -36); c.quadraticCurveTo(64, -34, 66, -19); c.closePath(); c.fill(); c.fillStyle = 'rgba(255,255,255,.4)'; c.beginPath(); c.moveTo(39, -24); c.quadraticCurveTo(43, -34, 50, -34); c.lineTo(48, -23); c.fill();
    c.fillStyle = '#f0674d'; c.beginPath(); c.roundRect(18, -2, 62, 9, 5); c.fill(); c.strokeStyle = '#7f2415'; c.lineWidth = 3; c.beginPath(); c.moveTo(28, 18); c.lineTo(22, 32); c.moveTo(48, 19); c.lineTo(44, 32); c.stroke(); c.fillStyle = '#23262e'; c.beginPath(); c.arc(21, 35, 7, 0, TAU); c.arc(44, 35, 7, 0, TAU); c.fill();
    c.fillStyle = 'rgba(28,47,74,.22)'; c.beginPath(); c.ellipse(-12, 0, 3, 30 * (0.75 + 0.25 * Math.sin(t * 60)), 0, 0, TAU); c.fill(); c.restore();
  }
  const tow = 172, sky = () => H - (W < 820 ? 128 : 172), next = (s) => { state = s; since = now; };
  const cut = (c, i) => { pick = i; set(shout, `“${CUTS[i].ask}”`); el.dataset.said = ''; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); if (plane && c) falling.push({ text: state === 'long' ? LONG : CUTS[plane.pick ?? 0].say, x: plane.x + tow * (size / 30), y: sky(), age: 0 }); next('turn'); };
  const enter = (c, s) => { plane = { x: W + 40, pick }; next(s); if (s === 'long') { delete el.dataset.said; buttons.forEach((b) => b.setAttribute('aria-pressed', 'false')); } };
  let ctx = null;
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    layout(width, height, phone) { const v = getComputedStyle(el), [r, g, b, a] = v.getPropertyValue('--cloud').split(','); cloud = (k) => `rgba(${r},${g},${b},${k * (a ?? 1)})`; rope = v.getPropertyValue('--rope').trim(); W = width; H = height; size = phone ? 18 : clamp(W / 56, 24, 32); font = `500 ${size}px ${getComputedStyle(el).fontFamily}`; wide = new Map(); clouds = Array.from({ length: phone ? 5 : 9 }, (_, i) => ({ x: hash(i, 3) * (W + 300), y: H * (0.08 + (0.84 * ((i * 5) % 9)) / 9), s: (phone ? 0.4 : 0.55) + hash(i, 7) * (phone ? 0.4 : 0.7) })); if (!plane) plane = { x: phone ? W * 0.12 : W * 0.72, pick: 0 }; },
    frame(c, t, dt) {
      ctx = c; now = t; const u = t - since, k = size / 30, bob = Math.sin(t * 1.7) * 7, pace = W < 820 ? 92 : 150;
      for (const q of clouds) { q.x = (q.x + dt * 34 * q.s) % (W + 300); c.fillStyle = cloud(0.26 + 0.24 * q.s); const x = q.x - 180; c.beginPath(); c.roundRect(x, q.y, 160 * q.s, 34 * q.s, 17 * q.s); c.moveTo(x + 80 * q.s, q.y + 4 * q.s); c.arc(x + 54 * q.s, q.y + 4 * q.s, 26 * q.s, 0, TAU); c.moveTo(x + 130 * q.s, q.y); c.arc(x + 97 * q.s, q.y, 33 * q.s, 0, TAU); c.fill(); }
      let y = sky() + bob, lean = Math.sin(t * 1.7 + 1) * 0.03, text = LONG;
      if (STILL) { text = pick < 0 ? LONG : CUTS[pick].say; plane.x = Math.max(24, state === 'long' ? W * 0.06 : (W - length(c, text) - tow * k) / 2); }
      else if (state === 'long') { plane.x -= pace * dt; if (u > PATIENCE) cut(c, 0); }
      else if (state === 'turn') { const v = u / 1.5; plane.x -= pace * (1 + v * 9) * dt; y -= 210 * ease(v) * k; lean += 0.32 * ease(v * 2); text = ''; if (u > 1.5) enter(c, 'short'); }
      else { text = CUTS[pick].say; const home = Math.max(20, (W - length(c, text) - tow * k) / 2); if (u < STAY) plane.x += (home - plane.x) * (1 - Math.exp(-dt * 2.4)); else { plane.x -= pace * (1 + (u - STAY) * 3) * dt; if (plane.x + tow * k + length(c, text) < -60) enter(c, 'long'); } }
      if (state === 'long' && !STILL && plane.x < -W * 3) enter(c, 'long');
      falling = falling.filter((f) => { f.age += dt; f.y += (40 + f.age * 210) * dt; c.globalAlpha = clamp(1.8 - f.age); banner(c, f.text, f.x + f.age * 30, f.y, t * 1.6, 1.8); c.globalAlpha = 1; return f.age < 1.8; });
      if (text) { c.strokeStyle = rope; c.lineWidth = 1.6; const x1 = plane.x + tow * k; c.beginPath(); c.moveTo(plane.x + 118 * k, y); c.lineTo(x1, y - size * 0.9); c.moveTo(plane.x + 118 * k, y); c.lineTo(x1, y + size * 0.9); c.stroke(); banner(c, text, x1, y, t); }
      aeroplane(c, plane.x, y, t, lean);
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { if (STILL) { pick = i; state = 'short'; set(shout, `“${CUTS[i].ask}”`); el.dataset.said = ''; buttons.forEach((x, n) => x.setAttribute('aria-pressed', String(n === i))); scene.redraw(); } else cut(ctx, i); }; });
  return run(scene);
}
