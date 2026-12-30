// At the garage. You make the noise the car makes, and the car is quiet, as it always is when somebody listens. Or the failed job goes along as it was: the
// job, its log, the marked lines and the commit land in the hands of whoever repairs it.
import { STILL, TAU, clamp, ease, outExpo, run } from '../scene.js';
import { C, box, bubble, cast, disc, folk, keys, line, logos, oval, robot, says, tell, thrown, words } from './parts.js';

const SAY = { tell: '“It’s red. It goes krrrk.” You know how this ends.', fix: '<b>Fix in a session.</b> The draft holds everything that failed. You read it, and you press Send.' };
const TALK = [['It goes krrrk.', 'The radio?'], ['More like tock-tock-krrrk.', 'The seat belt?'], ['KRRRK. With a wobble.', 'Can you do it again?']], SAYS = 2.3;
const GIVE = ['The failed job', 'Its log', 'The marked lines', 'The commit'];
export const html = `<div class="ci-me"><canvas aria-hidden="true"></canvas>${keys('How the agent hears about it', [['tell', 'Explain it yourself'], ['fix', 'Fix in a session']], 'fix')}${says(SAY.fix, Object.values(SAY))}</div>`;

export function mount(host) {
  const el = host.querySelector('.ci-me'), canvas = el.querySelector('canvas'), say = el.querySelector('.ci-say span'), buttons = [...el.querySelectorAll('button')];
  let W, H, k, y0, mx, small, crew = {}, art = {}, ink = {}, mode = 'tell', since = 0, auto = true, now = 0;
  const set = (m) => { mode = m; since = now; buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === m))); tell(say, SAY[m]); };
  function car(c, x, s, hue, { hood = 0, jolt = 0 } = {}) {
    c.save(); c.translate(x, y0 + 18 * k); c.scale(s, s); oval(c, 0, 0, 168, 10, 'rgba(0,0,0,.2)'); c.translate(0, jolt); c.fillStyle = hue; c.beginPath(); c.moveTo(-158, -22); c.lineTo(-156, -58); c.quadraticCurveTo(-150, -76, -78, -80); c.lineTo(-42, -122); c.quadraticCurveTo(-34, -130, -20, -130); c.lineTo(62, -130); c.quadraticCurveTo(76, -130, 86, -118); c.lineTo(112, -82); c.lineTo(148, -76); c.quadraticCurveTo(160, -72, 160, -56); c.lineTo(160, -22); c.closePath(); c.fill();
    c.fillStyle = '#d6ecf2'; c.beginPath(); c.moveTo(-58, -82); c.lineTo(-30, -115); c.lineTo(12, -115); c.lineTo(12, -82); c.closePath(); c.fill(); c.beginPath(); c.moveTo(22, -82); c.lineTo(22, -115); c.lineTo(62, -115); c.lineTo(88, -82); c.closePath(); c.fill(); box(c, -158, -34, 318, 9, 'rgba(0,0,0,.14)'); box(c, 26, -66, 22, 5, 'rgba(0,0,0,.3)', 3); disc(c, -147, -56, 8, '#fff3c0'); box(c, 150, -62, 9, 14, '#d9402f', 3);
    for (const d of [-96, 98]) { disc(c, d, -18, 25, '#20222b'); disc(c, d, -18, 11, '#b9c0cc'); }
    if (hood) { box(c, -140, -88, 62, 14, '#3a3d49', 3); disc(c, -124, -90, 8, '#8d93a3'); box(c, -108, -98, 20, 16, '#5d6272', 3); c.save(); c.translate(-76, -80); c.rotate(1.02 * hood); box(c, -84, -7, 86, 9, hue, 5); c.restore(); }
    c.restore();
  }
  const scene = {
    el, canvas, still: 5, threshold: 0.35,
    async layout(w, h, phone) {
      W = w; H = h; small = phone; k = phone ? 0.72 : clamp(W / 1500, 0.86, 1.05); y0 = H - 66 * k; mx = phone ? 178 + 262 * k : W / 2 + 150 * k; [crew, art] = await Promise.all([cast(['jonas'], 260 * k), logos(70, [])]);
      const css = getComputedStyle(el); ink = Object.fromEntries(['board', 'floor', 'tool'].map((n) => [n, css.getPropertyValue(`--${n}`).trim()]));
    },
    frame(c, t) {
      now = t; if (!STILL && auto) { const u = t - since; if (mode === 'tell' && u > (since ? SAYS * 3 : 3.4)) set('fix'); else if (mode === 'fix' && u > 8.6) set('tell'); }
      const u = STILL ? 6 : t - since, fix = mode === 'fix', done = fix && u > 3.3, i = Math.floor(u / SAYS) % TALK.length, v = u % SAYS;
      // The wall with the tools, and two others who are at work already.
      box(c, 0, 44 * k, W, 128 * k, ink.board); for (let j = 0; j < W / (92 * k); j++) { const x = 46 * k + j * 92 * k, y = 66 * k; disc(c, x, y, 3.4 * k, ink.floor); if (j % 4 === 0) { line(c, [[x, y + 10 * k], [x, y + 74 * k]], ink.tool, 9 * k); c.strokeStyle = ink.tool; c.lineWidth = 8 * k; c.beginPath(); c.arc(x, y + 2 * k, 10 * k, 2.2, 7.2); c.stroke(); } else if (j % 4 === 1) { line(c, [[x, y + 8 * k], [x, y + 74 * k]], ink.tool, 7 * k); box(c, x - 19 * k, y - 3 * k, 38 * k, 17 * k, ink.tool, 4 * k); } else if (j % 4 === 2) { c.strokeStyle = ink.tool; c.lineWidth = 7 * k; c.beginPath(); c.arc(x, y + 33 * k, 26 * k, 0, TAU); c.stroke(); } else { line(c, [[x, y + 32 * k], [x, y + 74 * k]], ink.tool, 4.5 * k); box(c, x - 6 * k, y, 12 * k, 34 * k, ink.tool, 5 * k); } }
      box(c, 0, y0, W, H - y0, ink.floor);
      if (!small) for (const [x, hue, who] of [[mx + 480 * k, '#5b82f2', 'codex'], [mx - 760 * k, '#3f9b74', 'antigravity'], [mx + 860 * k, '#e8a13a', 'opencode'], [mx - 1130 * k, '#c9628f', 'cursor']]) { car(c, x, 0.96 * k, hue, { jolt: Math.sin(t * 9 + x) > 0.96 ? -2 : 0 }); for (const d of [-9, 11]) { box(c, x + (d - 6) * k, y0 + 6 * k, 12 * k, 22 * k, '#2c2f45', 3); box(c, x + (d - 9) * k + Math.sin(t * 2 + x + d) * 1.5, y0 + 24 * k, 18 * k, 8 * k, '#15161a', 4); } }
      // Your car: quiet while you explain, loud when it goes along by itself.
      const loud = fix && u < 2.2; car(c, mx, 1.12 * k, '#e0523f', { hood: 1, jolt: loud ? Math.sin(t * 46) * 2.2 : 0 }); const ex = mx - 122 * k, ey = y0 - 92 * k;
      if (loud) for (let j = 0; j < 3; j++) { const z = (u * 1.4 + j / 3) % 1; c.strokeStyle = `rgba(255,255,255,${(1 - z) * 0.8})`; c.lineWidth = 4 * k; c.beginPath(); c.arc(ex, ey, (24 + z * 70) * k, -2.5, -0.7); c.stroke(); }
      const bx = mx - 262 * k, by = y0 + 24 * k, nod = !fix && v > 1.2 ? Math.sin(v * 9) * 0.03 : 0, reach = done ? [bx + 74 * k, by - 88 * k] : [bx + 64 * k, by - 58 * k]; robot(c, 'claude', bx, by, 168 * k, art, { legs: true, lean: nod, arms: [[bx - 52 * k, by - (fix ? 62 : 30) * k], reach] }); c.fillStyle = '#2f57a8'; c.beginPath(); c.arc(bx, by - 158 * k, 42 * k, Math.PI, 0); c.fill(); box(c, bx - 12 * k, by - 164 * k, 74 * k, 10 * k, '#234487', 5 * k); if (done) { line(c, [reach, [reach[0] + 22 * k, reach[1] - 34 * k]], '#b9c0cc', 9 * k); }
      // What goes along, one after the other.
      const px = small ? 62 : mx - 520 * k, wave = !fix && v < 1.1 ? Math.sin(t * 24) * 12 : 0;
      if (fix) GIVE.forEach((name, j) => { const z = clamp((u - 0.5 - j * 0.42) / 0.7); if (z <= 0) return; const [x, y] = thrown([ex, ey], [bx - (small ? 20 : 112) * k, by - (206 + (small ? 66 : 0) + (3 - j) * 40) * k], 84 * k, ease(z)); c.font = `600 ${15 * k}px Inter, sans-serif`; const w = c.measureText(name).width + 26 * k; c.save(); c.translate(x, y); c.rotate((1 - z) * 5); c.scale(0.3 + z * 0.7, 0.3 + z * 0.7); box(c, -w / 2, -16 * k, w, 32 * k, j === 2 ? '#fbe0d8' : C.paper, 7 * k); words(c, name, 0, 1, 15 * k, C.ink); c.restore(); });
      folk(c, crew.jonas, px, y0 + 34 * k, 236 * k, fix ? { eyes: done ? 'glad' : 'open', look: [3, 0], mouth: 'smile', arms: [[26, 150], [100, 98]] } : { mouth: v < 1.1 ? (Math.sin(t * 22) > 0 ? 'o' : 'talk') : 'flat', eyes: v < 1.1 ? 'tight' : 'wide', look: [4, 0], turn: v < 1.1 ? Math.sin(t * 24) * 0.025 : 0, arms: [[12 - wave * 0.6, 84 + wave], [108 + wave * 0.6, 84 - wave]] }); if (fix) { const hx = px + 40 * k, hy = y0 + 34 * k - 138 * k; box(c, hx - 11 * k, hy - 16 * k, 22 * k, 26 * k, '#fff', [3, 3, 8, 8]); }
      const fs = small ? 14 : 18 * k; if (!fix) { bubble(c, TALK[i][0], px + 14 * k, y0 - (small ? 262 : 212) * k, fs, outExpo(v * 3.4) * (1 - ease((v - 2.05) / 0.2)), { side: 1 }); bubble(c, TALK[i][1], bx + 24 * k, by - 206 * k, fs, outExpo((v - 1) * 3.4) * (1 - ease((v - 2.05) / 0.2)), { side: 1 }); } else bubble(c, 'A comma. Got it.', bx + 34 * k, by - 206 * k, fs, outExpo((u - 3.3) * 2.6) * (STILL ? 1 : 1 - ease((u - 8.2) / 0.3)), { side: 1 });
    },
  };
  buttons.forEach((b) => { b.onclick = () => { auto = false; set(b.dataset.k); scene.redraw(); }; });
  if (STILL) set('fix'); else set('tell');
  return run(scene);
}
