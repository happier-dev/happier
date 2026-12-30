// A birch wood at night, from one edge of the screen to the other, and a woodpecker on every tree: tok tok tok. That is how you hear that
// somebody is getting on. One goes silent. The lead waits as long as you said, flies over once and has a look: the beak is stuck.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run } from '../scene.js';
import { MIX, PAINT, logos } from './crowd.js';

/** After how long the lead goes to look, in seconds of this scene. */
const WAIT = [
  { name: 'After ten minutes', s: 1.7, says: '<b>Silent for ten minutes.</b> Its lead hears it once, and goes to look.' },
  { name: 'After an hour', s: 4.6, says: '<b>Silent for an hour.</b> Then its lead goes to look.' },
  { name: 'Never', s: 99, says: '<b>Nobody goes to look.</b> The others get on with their work.' },
];
export const html = `<div class="sw-wp"><canvas aria-hidden="true"></canvas><p class="sw-wp__t" data-n="lead">Everything all right?</p><p class="sw-wp__t" data-n="stuck">Mmpf.</p>
  <div class="sw-wp__f"><div class="sw-k" role="group" aria-label="When should the lead go and look?">${WAIT.map((w, i) => `<button type="button" aria-pressed="${!i}">${w.name}</button>`).join('')}</div><p class="sw-say ed-reserve"><span role="status">${WAIT[0].says}</span>${reserveHTML(WAIT.map((w) => w.says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-wp'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.sw-say span'), [ask, reply] = el.querySelectorAll('.sw-wp__t');
  const QUIET = 1.2, FLY = 1.05; let W, H, k, marks, trees = [], choice = 0, from = 0, now = 0, stuck, lead, branch, moon = 0, far = [];
  const pick = (i) => { choice = i; press(keys, i); if (says.innerHTML !== WAIT[i].says) says.innerHTML = WAIT[i].says; };
  keys.forEach((b, i) => { b.onclick = () => { from = now; pick(i); scene.redraw(); }; });
  /** A woodpecker on the left side of its trunk, looking at it. (0, 0) is its foot on the bark; `hit` swings head and beak. */
  function bird(c, e, x, y, s, hit, big, body = 0) {
    c.save(); c.translate(x, y); c.scale(s, s); c.rotate(body); const coat = PAINT[e] === '#2b2926' ? '#3d3a38' : PAINT[e];
    c.fillStyle = '#17130f'; c.beginPath(); c.moveTo(-14, 16); c.lineTo(-4, 62); c.lineTo(4, 58); c.lineTo(4, 14); c.fill(); c.fillStyle = coat; c.beginPath(); c.ellipse(-15, -6, 20, 36, 0.2, 0, TAU); c.fill(); c.fillStyle = '#fff3e2'; c.beginPath(); c.ellipse(-3, -8, 9, 27, 0.16, 0, TAU); c.fill();
    c.strokeStyle = '#e8a13a'; c.lineWidth = 3.4; c.lineCap = 'round'; for (const q of [6, 16]) { c.beginPath(); c.moveTo(-6, q); c.lineTo(6, q - 3); c.stroke(); } c.drawImage(marks[e], -32, -22, 27, 27);
    c.translate(-10, -34); c.rotate(-0.34 + hit * 0.4); c.fillStyle = '#f2a93b'; c.beginPath(); c.moveTo(12, -12); c.lineTo(33 + hit * 3, -5); c.lineTo(12, -1); c.fill(); c.fillStyle = coat; c.beginPath(); c.arc(0, -8, 16, 0, TAU); c.fill(); c.fillStyle = '#e33b3b'; c.beginPath(); c.moveTo(12, -19); c.quadraticCurveTo(-4, big ? -46 : -36, big ? -32 : -24, big ? -26 : -18); c.quadraticCurveTo(-14, -16, -13, -6); c.quadraticCurveTo(-4, -22, 12, -19); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(5, -9, 5, 0, TAU); c.fill(); c.fillStyle = '#17130f'; c.beginPath(); c.arc(6.6, -9, 2.5, 0, TAU); c.fill(); c.restore();
  }
  /** The lead in the air: two wings, and the same red crest. */
  function flying(c, x, y, s, t, dir) { c.save(); c.translate(x, y); c.scale(dir * s, s); c.rotate(-0.12); const f = Math.sin(t * 17); c.fillStyle = '#b85a34'; c.beginPath(); c.moveTo(6, -4); c.quadraticCurveTo(-10, -48 * f - 6, -44, -58 * f); c.quadraticCurveTo(-34, -14 * f, -18, 2); c.fill(); c.fillStyle = '#17130f'; c.beginPath(); c.moveTo(-26, 0); c.lineTo(-62, 10); c.lineTo(-30, 10); c.fill(); c.fillStyle = PAINT.claude; c.beginPath(); c.ellipse(-4, 2, 34, 17, 0.06, 0, TAU); c.fill(); c.beginPath(); c.arc(32, -8, 15, 0, TAU); c.fill(); c.fillStyle = '#f2a93b'; c.beginPath(); c.moveTo(44, -13); c.lineTo(68, -5); c.lineTo(44, -2); c.fill(); c.fillStyle = '#e33b3b'; c.beginPath(); c.moveTo(42, -19); c.quadraticCurveTo(24, -42, 0, -25); c.quadraticCurveTo(14, -18, 20, -10); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(36, -9, 4.8, 0, TAU); c.fill(); c.fillStyle = '#17130f'; c.beginPath(); c.arc(37.6, -9, 2.4, 0, TAU); c.fill(); c.scale(dir, 1); c.drawImage(marks.claude, -6 * dir - 12, -10, 24, 24); c.fillStyle = '#dd7b52'; c.scale(dir, 1); c.beginPath(); c.moveTo(8, 2); c.quadraticCurveTo(-6, -52 * f, -30, -66 * f); c.quadraticCurveTo(-34, -20 * f, -20, 6); if (f < 0) c.fill(); c.restore(); }
  const put = (n, x, y, v) => { const w = n.offsetWidth / 2 + 10; n.style.opacity = v; n.style.transform = `translate(${clamp(x, w, W - w).toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`; };
  function trunk(c, t) {
    const { x, w, i } = t; c.fillStyle = '#e9e6dc'; c.fillRect(x, 0, w, H); c.fillStyle = 'rgba(40,52,70,.2)'; c.fillRect(x + w * 0.68, 0, w * 0.32, H); c.fillStyle = '#2b2a2c';
    for (let j = 0; j < 11; j++) { const y = ((j + hash(i, j)) / 11) * H, l = hash(i * 9 + j, 2), left = hash(j, i) > 0.5; c.beginPath(); c.ellipse(left ? x : x + w, y, w * (0.2 + l * 0.42), (2 + l * 4) * k, 0, 0, TAU); c.save(); c.clip(); c.fillRect(x, y - 9, w, 18); c.restore(); }
  }
  const scene = { el, canvas, still: 0, threshold: 0.35,
    async layout(w, h, phone, dpr) {
      W = w; H = h; k = phone ? 0.86 : clamp(W / 1640, 0.86, 1.14); marks = await logos(MIX, 60 * dpr, () => '#ffffff'); const gap = phone ? 124 : 206 * k, n = Math.ceil(W / gap) + 1, mid = Math.floor(n / 2), x0 = W / 2 - mid * gap;
      trees = Array.from({ length: n }, (_, i) => ({ i, x: x0 + i * gap + (hash(i, 31) - 0.5) * 34 * k, w: (46 + hash(i, 32) * 20) * k, y: H * (0.36 + hash(i, 33) * 0.4), e: MIX[(i * 5 + 1) % MIX.length], s: (0.98 + hash(i, 34) * 0.16) * k, beat: 1.5 + hash(i, 35) * 0.9, late: hash(i, 36) * 2 }));
      lead = trees[phone ? 0 : Math.max(1, mid - 3)]; stuck = trees[phone ? Math.min(n - 1, 2) : Math.min(n - 2, mid + 1)]; if (stuck.e === 'claude') stuck.e = 'codex'; stuck.y = H * 0.6; branch = { x: lead.x + lead.w + 46 * k, y: H * (phone ? 0.3 : 0.34) }; lead.y = H * 0.8;
      const m = trees[Math.min(n - 2, mid + (phone ? 0 : 3))]; moon = (m.x + m.w + trees[m.i + 1].x) / 2; far = Array.from({ length: Math.ceil(W / 58) }, (_, i) => [i * 58 + hash(i, 41) * 40, (9 + hash(i, 42) * 13) * k, hash(i, 43)]);
    },
    frame(c, t) {
      now = t; const wait = WAIT[choice].s, look = QUIET + wait, there = look + FLY, pull = there + 2.2, free = pull + 0.5, home = free + 1.3, end = home + FLY + 2.2; let u = STILL ? (choice === 2 ? 6 : there + 1.5) : t - from; if (!STILL && choice !== 2 && u > end) { from = t; u = 0; }
      c.fillStyle = '#f7e6ae'; c.beginPath(); c.arc(moon, H * 0.17, 34 * k, 0, TAU); c.fill(); for (const [x, w, s] of far) { if (Math.abs(x + w / 2 - moon) < 40 * k) continue; c.fillStyle = s > 0.5 ? '#2b5552' : '#23494a'; c.fillRect(x, 0, w, H); }
      c.fillStyle = '#0f2a2c'; for (let i = 0; i < W / 34; i++) { c.beginPath(); c.ellipse(i * 34, H, (24 + hash(i, 51) * 18) * k, (12 + hash(i, 52) * 24) * k, 0, 0, TAU); c.fill(); }
      trees.forEach((q) => trunk(c, q)); c.strokeStyle = '#d8d4c8'; c.lineWidth = 11 * k; c.lineCap = 'round'; c.beginPath(); c.moveTo(lead.x + lead.w - 4, branch.y + 24 * k); c.quadraticCurveTo(branch.x, branch.y + 10 * k, branch.x + 74 * k, branch.y + 4 * k); c.stroke();
      c.textAlign = 'center';
      for (const q of trees) {
        const it = q === stuck, silent = it && u > QUIET && u < free, on = !silent, p = (t + q.late) % q.beat, busy = on && p < q.beat * 0.62, hit = STILL ? (it ? 1 : q.i % 2) : silent ? 1 : busy ? Math.max(0, Math.sin(p * 30)) : 0, tug = it && u > pull - 0.5 && u < free ? Math.sin(u * 40) * 2.4 * k : 0, back = it && u >= free && u < free + 0.6 ? Math.sin(((u - free) / 0.6) * Math.PI) : 0;
        const px = q.x - 3 * k + tug - back * 26 * k; bird(c, q.e, px, q.y, q.s, hit, false, -back * 0.5); 
        // What you hear.
        if (!silent && !STILL) for (let j = 0; j < 3; j++) { const s = p - j * 0.21; if (s > 0 && s < 1.1) { const v = s / 1.1; c.globalAlpha = Math.min(1, (1 - v) * 1.7) * (j < q.beat * 0.62 / 0.21 ? 1 : 0); c.fillStyle = '#cfe5dc'; c.font = `500 ${(16.5 * k).toFixed(1)}px Inter, system-ui, sans-serif`; c.fillText('tok', q.x + q.w + (26 + j * 29) * k, q.y - (46 + v * 40 + j * 5) * k); } } else if (STILL && !it) { c.fillStyle = '#cfe5dc'; c.font = `500 ${15 * k}px Inter, system-ui, sans-serif`; c.fillText('tok tok', q.x + q.w + 34 * k, q.y - 56 * k); } c.globalAlpha = 1;
        if (busy && !STILL) for (let j = 0; j < 4; j++) { const s = (p * 3 + j * 0.25) % 1; c.fillStyle = '#e8c79a'; c.globalAlpha = 1 - s; c.fillRect(q.x - (4 + s * (16 + j * 7)) * k, q.y + (-46 + s * s * 60 + j * 3) * k, 4 * k, 2.6 * k); } c.globalAlpha = 1;
        if (silent) { const v = clamp((u - QUIET - 0.5) / 0.5); c.fillStyle = '#fff'; for (let j = 0; j < 3; j++) { c.globalAlpha = v * clamp((u - QUIET - 0.5 - j * 0.3) * 3) * (u > look + 0.3 ? 0.5 : 1); c.beginPath(); c.arc(q.x + q.w + (22 + j * 14) * k, q.y - 58 * k, 4 * k, 0, TAU); c.fill(); } c.globalAlpha = 1; }
      }
      // The lead: on its branch, over once, and back again.
      const post = [branch.x + 26 * k, branch.y - 22 * k], by = [stuck.x - 104 * k, stuck.y - 64 * k], out = clamp((u - look) / FLY), ret = clamp((u - home) / FLY), air = (out > 0 && out < 1) || (ret > 0 && ret < 1);
      const q = ease(out) - ease(ret), x = lerp(post[0], by[0], q), y = lerp(post[1], by[1], q) - Math.sin(clamp(q) * Math.PI) * 46 * k; if (air || (q >= 1 && !STILL)) flying(c, x, y + (q >= 1 ? Math.sin(t * 5) * 4 * k : 0) + (u > pull - 0.5 && u < free ? Math.sin(u * 40) * 2 : 0), 0.98 * k, t * (q >= 1 ? 0.9 : 1), ret > 0 ? -1 : 1);
      else if (STILL && q >= 1) flying(c, x, y, 0.98 * k, 0.05, 1); else { const doze = choice === 2 ? 0.5 : 0; bird(c, 'claude', post[0] + 8 * k, post[1] + 6 * k, 1.16 * k, 0.5 + (u > QUIET + 0.6 && !doze ? 0.3 : Math.sin(t * 0.8) * 0.12), true, 0.24); if (doze) { c.fillStyle = '#cfe5dc'; for (let j = 0; j < 3; j++) { const s = (t * 0.4 + j / 3) % 1; c.globalAlpha = 1 - s; c.font = `500 ${(13 + s * 9) * k}px Inter, system-ui, sans-serif`; c.fillText('z', post[0] + (26 + s * 30) * k, post[1] - (44 + s * 40) * k); } c.globalAlpha = 1; } }
      const talk = q >= 1 || STILL; put(ask, by[0] + 8 * k, by[1] - 48 * k, talk && choice !== 2 && u > there - 0.05 && u < pull - 0.4 ? 1 : 0); put(reply, stuck.x + stuck.w + 56 * k, stuck.y - 44 * k, u > there + 0.8 && u < pull + 0.1 && choice !== 2 ? 1 : 0);
    } };
  return run(scene);
}
