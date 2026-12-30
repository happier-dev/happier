// New trousers, the price tag still on them. In front of the mirror they look fine; so an agent does in them what people do. It survives
// the dance and the run for the bus, and then it sits down. Mended, the same four moves again. The rail holds the pairs your customers get.
import { head } from '../../scenes/markup.js';
import { STILL, bitmap, clamp, ease, ink, isDark, lerp, run, set } from '../../scenes/scene.js';
import { box, cross, disc, line, oval, poly, tick, words } from '../../scenes/software-factory/parts.js';

const MOVES = ['Arms up', 'Dance a little', 'Run for the bus', 'Sit down'], LONG = [0.9, 1.35, 1.15, 1.4], RIP = 3, COAT = '#9fb3a6', JOINT = '#2c2f45', CLOTH = '#4a78d8', FOLD = '#3a62b8', PATCH = '#f4b942', SHOE = '#c0452f';
const SAY = ['It looks fine. Now move.', 'Only the mirror saw it.', 'Mended. The same moves again.', 'All four pass. They run again with every change.'];
export const html = ({ id, more }) => `${head({ id, more, h2: 'Somebody tries it before your customers&nbsp;do.', p: 'Agents use your app the way people do, and keep every move as a test.' })}
  <div class="tro"><canvas class="sc__c" aria-hidden="true"></canvas><p class="tro__s">${SAY[1]}</p></div>
  <div class="tro__k" role="group" aria-label="What the agent does in them">${MOVES.map((m, i) => `<button type="button" data-r="${i === RIP ? 'no' : 'ok'}">${m}</button>`).join('')}</div>`;

/** What the body does in a move, `v` seconds in: `y` how far it goes down, `l` and `r` the feet and knees, `a` and `b` the hands. */
function pose(move, v, len) {
  const u = clamp(v / len), p = { y: 0, x: 0, lean: 0, feet: [[-15, 0], [15, 0]], out: 0, hands: [[-37, 40], [37, 40]] }, e = Math.sin(Math.PI * clamp(u * 1.08)) ** 0.5;
  if (move === 0) { const q = ease(v / 0.25) * (1 - ease((v - len + 0.25) / 0.25)); p.hands = [[lerp(-37, -30, q), lerp(40, -76, q)], [lerp(37, 30, q), lerp(40, -76, q)]]; p.y = -4 * q; }
  if (move === 1) { const s = Math.sin(v * 10.5); p.x = s * 9 * e; p.lean = s * 0.09 * e; p.y = (3 + Math.abs(s) * 5) * e; p.feet = [[-19, 13 * Math.max(0, s) * e], [19, 13 * Math.max(0, -s) * e]]; p.hands = [[-41, lerp(40, 4 - s * 30, e)], [41, lerp(40, 4 + s * 30, e)]]; }
  if (move === 2) { const s = Math.sin(v * 21); p.y = -5 * Math.abs(s) * e; p.lean = 0.1 * e; p.feet = [[-13, 27 * Math.max(0, s) * e], [13, 27 * Math.max(0, -s) * e]]; p.hands = [[-34, 24 - s * 20 * e], [34, 24 + s * 20 * e]]; }
  if (move === 3) { const q = ease(v / 0.34) * (1 - ease((v - len + 0.32) / 0.32)); p.y = 33 * q; p.out = 24 * q; p.feet = [[-15 - 7 * q, 0], [15 + 7 * q, 0]]; p.hands = [[lerp(-37, -33, q), lerp(40, 34, q)], [lerp(37, 33, q), lerp(40, 34, q)]]; }
  return p;
}

export function mount(el) {
  const box_ = el.querySelector('.tro'), canvas = el.querySelector('canvas'), say = el.querySelector('.tro__s'), keys = [...el.querySelectorAll('.tro__k button')];
  let W, H, k, small, floor, me, glass, rail, face, step = STILL ? RIP : -1, at = STILL ? 0.6 : 0, mended = false, torn = STILL, fix = 0, alone = -1, tag = 0, turn = 0;
  const mark = (i, r) => { if (keys[i].dataset.r !== r) keys[i].dataset.r = r; };
  const start = () => { step = -1; at = 0; mended = torn = false; fix = 0; keys.forEach((_, i) => mark(i, '')); };

  /** The agent in its trousers, 100 to the shoulder of its aerial. `back` is what the mirror sees. */
  function figure(c, x, y, s, p, back) {
    const u = s / 150, hip = -60 + p.y; c.save(); c.translate(x + p.x * u, y); c.scale(u, u);
    for (const d of [0, 1]) { const [fx, up] = p.feet[d], side = d ? 1 : -1; c.lineCap = c.lineJoin = 'round'; box(c, fx - 12 + side * 3, -11 - up, 24, 11, SHOE, [7, 7, 3, 3]); c.strokeStyle = CLOTH; c.lineWidth = 25; c.beginPath(); c.moveTo(side * 12, hip); c.quadraticCurveTo(side * (17 + p.out * 1.5 + up * 0.35), lerp(hip, -14 - up, 0.45), fx, -19 - up); c.stroke(); line(c, [[fx - 11, -13 - up], [fx + 11, -13 - up]], '#fff4dc', 4); }
    box(c, -27, hip - 18, 54, 34, CLOTH, [6, 6, 16, 16]); line(c, [[0, hip + 13], [0, hip + 3]], FOLD, 2.5);
    if (back) { for (const d of [-1, 1]) box(c, d * 13 - 8, hip - 8, 16, 15, FOLD, 3);
      if (torn && !mended) { c.fillStyle = '#fff'; c.beginPath(); const w = 13 + p.y * 0.16; c.moveTo(0, hip - 15); for (const [a, b] of [[w * 0.8, -6], [w * 0.55, -1], [w * 1.1, 6], [w * 0.6, 13], [0, 20], [-w * 0.7, 13], [-w * 1.05, 5], [-w * 0.5, 0], [-w * 0.85, -7]]) c.lineTo(a, hip + b); c.fill(); c.save(); c.clip(); for (let i = 0; i < 16; i++) disc(c, -15 + (i % 4) * 9 + (i > 7 ? 0 : 4), hip - 11 + Math.floor(i / 4) * 9, 2.7, '#e0523f'); c.restore(); }
      if (mended) { const q = 1 + 0.35 * Math.sin(Math.PI * clamp(fix * 2)); c.save(); c.translate(0, hip + 2); c.scale(q, q); c.fillStyle = PATCH; c.beginPath(); c.moveTo(0, 13); c.bezierCurveTo(-22, -2, -12, -16, 0, -6); c.bezierCurveTo(12, -16, 22, -2, 0, 13); c.fill(); c.setLineDash([3, 3]); c.strokeStyle = '#7a4a10'; c.lineWidth = 1.4; c.stroke(); c.setLineDash([]); c.restore(); }
    } else { disc(c, 0, hip - 11, 3, '#f4d58a'); for (const d of [-1, 1]) line(c, [[d * 22, hip - 5], [d * 14, hip + 3]], FOLD, 2.4); }
    // The price tag: it swings, because nobody has bought them yet.
    if (!back) { c.save(); c.translate(24, hip - 12); c.rotate(-0.25 + tag); line(c, [[0, 0], [0, 15]], '#c9bfa9', 1.4); box(c, -9, 13, 18, 23, '#c9bfa9', 4); box(c, -8, 14, 16, 21, '#fffaf0', 3); disc(c, 0, 18, 1.6, '#c9bfa9'); line(c, [[-4, 25], [4, 25]], '#e0523f', 2); line(c, [[-4, 30], [2, 30]], '#c9bfa9', 1.6); c.restore(); }
    c.translate(0, hip - 12); c.rotate(p.lean); box(c, -25, -44, 50, 48, COAT, [15, 15, 6, 6]); line(c, [[-14, 3], [-14, -14]], FOLD, 5); line(c, [[14, 3], [14, -14]], FOLD, 5); if (back) line(c, [[-14, -14], [14, -42]], FOLD, 5), line(c, [[14, -14], [-14, -42]], FOLD, 5); else line(c, [[-14, -14], [-14, -42]], FOLD, 5), line(c, [[14, -14], [14, -42]], FOLD, 5);
    for (const d of [0, 1]) { const side = d ? 1 : -1, [hx, hy] = p.hands[d], sx = side * 23, sy = -34; c.strokeStyle = COAT; c.lineWidth = 9.5; c.beginPath(); c.moveTo(sx, sy); c.quadraticCurveTo((sx + hx) / 2 + side * 10, Math.max(sy, hy - 40) + (hy < 0 ? -4 : 8), hx, hy - 40); c.stroke(); disc(c, hx, hy - 40, 7, JOINT); }
    box(c, -7, -50, 14, 9, JOINT); line(c, [[0, -94], [0, -101]], JOINT, 3); disc(c, 0, -104, 4.4, COAT); c.save(); c.translate(back ? 0 : turn * 4, 0); box(c, -31, -96, 62, 48, COAT, 15); if (back) for (let i = 0; i < 3; i++) line(c, [[-11, -82 + i * 9], [11, -82 + i * 9]], 'rgba(20,16,40,.22)', 3); else { box(c, -25.5 + turn * 3, -90.5, 51, 37, '#1a1c2e', 10); if (face) c.drawImage(face, -13 + turn * 6, -85.5, 26, 26); } c.restore(); c.restore();
  }
  const trousers = (c, x, y, s, sway, odd) => { const u = s / 100; c.save(); c.translate(x, y); c.rotate(sway); c.scale(u, u); c.strokeStyle = ink(0.45); c.lineWidth = 3; c.beginPath(); c.arc(0, -8, 7, 2.6, 7.4); c.stroke(); line(c, [[0, 0], [0, 7]], ink(0.45), 3); const hue = odd ? '#6f97ea' : CLOTH; box(c, -21, 6, 42, 26, hue, 5); poly(c, [[-21, 26], [21, 26], [23, 92], [4, 92], [0, 42], [-4, 92], [-23, 92]], hue); line(c, [[-20, 90], [-7, 90]], '#fff4dc', 4); line(c, [[7, 90], [20, 90]], '#fff4dc', 4); line(c, [[0, 40], [0, 28]], FOLD, 2.5); if (mended && fix > 0.6) { c.fillStyle = PATCH; c.translate(0, 26); c.scale(0.7, 0.7); c.beginPath(); c.moveTo(0, 13); c.bezierCurveTo(-22, -2, -12, -16, 0, -6); c.bezierCurveTo(12, -16, 22, -2, 0, 13); c.fill(); } c.restore(); };

  const scene = {
    el: box_, canvas, still: 0, threshold: 0.4,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? 0.86 : clamp(W / 1500, 0.9, 1.12); floor = H - 74; const mid = W / 2 + (small ? 0 : 120 * k); me = mid - (small ? 62 : 96) * k; glass = { x: mid + (small ? 92 : 128) * k, w: (small ? 132 : 172) * k, h: 296 * k }; rail = { x: mid - 480 * k, w: 270 * k }; face = await bitmap('cursor', Math.round(60 * k * dpr), '#dfeae2'); },
    frame(c, t, dt) {
      if (!STILL) at += dt; const move = alone >= 0 ? alone : step, len = LONG[Math.min(3, Math.max(0, move))], quick = mended && alone < 0 ? 1.25 : 1, v = at * quick;
      // One round: look, four moves, the rip on the last one, a needle, and the same four again.
      if (!STILL) {
        if (move === RIP && !mended && !torn && v > 0.3) { torn = true; mark(RIP, 'no'); }
        if (torn && !mended && move === RIP) { if (at > 3.1) { mended = true; fix = 0; at = 0; if (alone < 0) step = 0; else alone = -1, step = 0; keys.forEach((_, i) => mark(i, '')); } }
        else if (alone >= 0) { if (v > len) { mark(alone, 'ok'); alone = -1; step = mended ? 4 : -1; at = mended ? 0 : -2.5; } }
        else if (step < 0) { if (at > 0.6) { step = 0; at = 0; } }
        else if (step < 4 && v > len) { mark(step, 'ok'); step++; at = 0; }
        else if (step === 4 && at > 5) start();
        if (mended) fix += dt;
      }
      const oops = torn && !mended ? clamp((at - 0.3) / 0.16) : 0, held = oops ? Math.min(v, 0.62) : v, now = alone >= 0 ? alone : step, p = now >= 0 && now < 4 ? pose(now, held, LONG[now]) : pose(-1, 0, 1), breath = STILL || (now >= 0 && now < 4) ? 0 : Math.sin(t * 2.4) * 1.2;
      p.y += breath; if (oops) { const up = ease((at - 1.7) / 0.4); p.y *= 1 - up; p.out *= 1 - up; p.hands = [[lerp(p.hands[0][0], -12, up), lerp(p.hands[0][1], 44, up)], [lerp(p.hands[1][0], 12, up), lerp(p.hands[1][1], 44, up)]]; }
      turn += ((oops && at > 0.9 ? 1 : now < 0 || now === 4 ? Math.sin(t * 0.9) * 0.6 : 0) - turn) * Math.min(1, dt * 8); tag += ((now === 1 || now === 2 ? Math.sin(t * 13) * 0.5 : Math.sin(t * 2) * 0.06) - tag) * Math.min(1, dt * 9 + (STILL ? 1 : 0));
      set(say, SAY[step === 4 ? 3 : mended ? 2 : torn && (STILL || at > 1) ? 1 : 0]);
      line(c, [[0, floor], [W, floor]], ink(0.14), 1.5); const s = 232 * k, night = isDark();
      if (!small) { for (const d of [0, 1]) line(c, [[rail.x + d * rail.w, floor], [rail.x + d * rail.w, floor - 250 * k]], ink(0.34), 5 * k); line(c, [[rail.x - 16 * k, floor - 250 * k], [rail.x + rail.w + 16 * k, floor - 250 * k]], ink(0.34), 5 * k); for (let i = 0; i < 5; i++) trousers(c, rail.x + (0.14 + i * 0.18) * rail.w, floor - 234 * k, 128 * k, STILL ? 0 : Math.sin(t * 1.1 + i) * 0.015, i % 2); }
      // The mirror stands behind it, and shows the other side.
      const g = glass, top = floor - g.h; oval(c, g.x, floor, g.w * 0.6, 7 * k, ink(0.09)); for (const d of [-1, 1]) line(c, [[g.x + d * g.w * 0.36, floor - 24 * k], [g.x + d * g.w * 0.5, floor]], '#9b6a3c', 8 * k); box(c, g.x - g.w / 2 - 9 * k, top - 9 * k, g.w + 18 * k, g.h - 8 * k, '#b98450', g.w * 0.5); c.save(); c.beginPath(); c.roundRect(g.x - g.w / 2, top, g.w, g.h - 26 * k, g.w * 0.46); c.clip(); c.fillStyle = night ? '#3b4a5c' : '#dbe8f1'; c.fillRect(g.x - g.w, top, g.w * 2, g.h); figure(c, g.x, floor - 40 * k, s * 0.86, p, true); c.globalAlpha = night ? 0.1 : 0.42; poly(c, [[g.x - g.w * 0.5, top + g.h * 0.5], [g.x + g.w * 0.1, top], [g.x + g.w * 0.3, top], [g.x - g.w * 0.5, top + g.h * 0.72]], '#fff'); c.restore();
      oval(c, me, floor + 2, 62 * k, 8 * k, ink(0.12)); figure(c, me, floor, s, p, false);
      if (oops && at < 1.9) { const q = ease((at - 0.3) / 0.12), o = 1 - ease((at - 1.55) / 0.3); c.save(); c.globalAlpha = o; c.translate(small ? W / 2 + 40 * k : g.x + g.w * 0.5 + 92 * k, small ? top - 34 * k : floor - 132 * k); c.rotate(-0.12); c.scale(q, q); words(c, 'RRRIP', 0, 0, 38 * k, night ? '#ff8a73' : '#c33d2b', { weight: 700 }); c.restore(); }
      if (step === 4 && alone < 0) tick(c, g.x + g.w * 0.5, top + 18 * k, 19 * k * ease(at / 0.25), '#2f9e64'); else if (oops && at > 1) cross(c, g.x + g.w * 0.5, top + 18 * k, 19 * k * ease((at - 1) / 0.25), '#d8483b');
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { if (STILL) { alone = i; torn = i === RIP; at = torn ? 0.6 : LONG[i] * 0.45; scene.redraw(); return; } if (!mended) torn = false; alone = i; at = 0; mark(i, ''); }; });
  if (!STILL) start();
  return run(scene);
}
