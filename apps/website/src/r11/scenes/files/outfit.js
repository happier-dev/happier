// A fitting room. An agent has put a whole outfit on Maya, one change at a time, and every piece is a change in a file. Keep what suits
// you, discard what doesn't: it flies back to the basket, and Undo brings it back on.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, isDark, run } from '../scene.js';
import { person } from '../teams/people.js';
import { box, disc, line, logos, oval, robot } from '../software-factory/parts.js';
import { badge, picture } from './parts.js';

const PIECES = [
  { id: 'hat', line: 12, cut: "hat: <i k>null</i>,", add: ["hat: <i f>feathers</i>(<i n>3</i>),"], says: 'the feather hat' },
  { id: 'glasses', line: 13, cut: "glasses: <i s>'plain'</i>,", add: ["glasses: <i s>'stars'</i>,"], says: 'the star glasses' },
  { id: 'scarf', line: 14, cut: "scarf: <i n>1</i>,", add: ["scarf: <i n>4</i>, <i c>// metres</i>"], says: 'the long scarf' },
  { id: 'cape', line: 15, cut: "coat: <i s>'beige'</i>,", add: ["coat: <i f>cape</i>(<i s>'superhero'</i>),"], says: 'the cape' },
  { id: 'boots', line: 16, cut: "shoes: <i s>'white'</i>,", add: ["shoes: <i s>'wellies'</i>,"], says: 'the wellies' },
];
const hunk = (p) => `<li><s>${p.line - 1}</s><span>  size: <i s>'M'</i>,</span></li><li data-k="cut"><s>${p.line}</s><span>- ${p.cut}</span></li>${p.add.map((a) => `<li data-k="add"><s>${p.line}</s><span>+ ${a}</span></li>`).join('')}<li><s>${p.line + 1}</s><span>}</span></li>`;
const SAY = { start: '<b>It’s already on you.</b> Go through it, one change at a time.', keep: (p) => `<b>Kept</b> ${p.says}. It stays kept, even when lines move.`, gone: (p) => `<b>Discarded</b> ${p.says}. Undo puts it back on.`, undo: (p) => `<b>Back on:</b> ${p.says}. Look again.`, done: '<b>All five reviewed.</b> That’s your look, and your commit.' };
const ALL_SAY = [SAY.start, SAY.done, ...PIECES.flatMap((p) => [SAY.keep(p), SAY.gone(p), SAY.undo(p)])];
const doneText = (n) => `${n} of 5 reviewed`;
export const html = `<div class="ot"><canvas aria-hidden="true"></canvas><div class="ot__c"><p>${badge('outfit.ts')}<b>outfit.ts</b><em>This turn</em></p><ol>${hunk(PIECES[0])}</ol><div><span data-n>${doneText(0)}</span><button type="button" data-a="undo" disabled>Undo</button><button type="button" data-a="gone">Discard</button><button type="button" data-a="keep">Keep</button></div></div><p class="fl-say ed-reserve"><span aria-live="polite">${SAY.start}</span>${reserveHTML(ALL_SAY)}</p></div>`;

const star = (c, x, y, r, fill) => { c.fillStyle = fill; c.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, q = i % 2 ? r * 0.5 : r; c[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * q, y + Math.sin(a) * q); } c.closePath(); c.fill(); };
/** Each piece in the figure's own units (a figure is 120 by 240). */
const DRAW = {
  hat(c, t) { for (const [i, hue] of [[-1, '#e5794e'], [0, '#5b82f2'], [1, '#2fa394']]) { c.save(); c.translate(60 + i * 9, 12); c.rotate(i * 0.42 + Math.sin(t * 2 + i) * 0.05); oval(c, 0, -30, 8.5, 32, hue); line(c, [[0, 0], [0, -56]], 'rgba(255,255,255,.6)', 1.6); c.restore(); } box(c, 38, 4, 44, 22, '#3a2452', 8); box(c, 38, 18, 44, 7, '#f4b942'); oval(c, 60, 27, 37, 6.5, '#4c3168'); },
  glasses(c) { for (const x of [48, 72]) star(c, x, 53, 13.5, '#ff5d8f'); for (const x of [48, 72]) disc(c, x, 53.5, 5.4, '#3a1230'); line(c, [[56, 52], [64, 52]], '#ff5d8f', 3); },
  scarf(c, t) { const w = Math.sin(t * 1.8) * 3; for (const [pts, n] of [[[[72, 88], [84, 130], [80 + w, 190], [104 + w, 228], [158, 233]], 1], [[[60, 90], [60, 90]], 0]]) if (n) { c.lineCap = 'round'; c.lineJoin = 'round'; for (const [hue, wd, dash] of [['#d9372c', 15, []], ['#fff4e2', 15, [7, 9]]]) { c.strokeStyle = hue; c.lineWidth = wd; c.setLineDash(dash); c.lineCap = dash.length ? 'butt' : 'round'; c.beginPath(); c.moveTo(...pts[0]); c.bezierCurveTo(...pts[1], ...pts[2], ...pts[3]); c.quadraticCurveTo(126, 238, ...pts[4]); c.stroke(); } c.setLineDash([]); } box(c, 38, 77, 45, 17, '#d9372c', 8); for (const x of [44, 56, 68]) box(c, x, 77, 6, 17, '#fff4e2'); },
  cape(c, t) { const w = Math.sin(t * 1.6) * 4; c.fillStyle = '#c4263a'; c.beginPath(); c.moveTo(34, 86); c.lineTo(86, 86); c.quadraticCurveTo(112, 160, 116 + w, 218); c.quadraticCurveTo(88, 208, 60 + w, 220); c.quadraticCurveTo(30, 208, 4 + w, 218); c.quadraticCurveTo(10, 160, 34, 86); c.fill(); },
  boots(c) { for (const [x, s, hue] of [[48.5, -1, '#f4c022'], [73, 1, '#f9cf45']]) { box(c, x - 10, 188, 20, 44, hue, 5); box(c, x - 11, 185, 22, 8, '#c98d0c', 4); c.fillStyle = hue; c.beginPath(); c.roundRect(x - 10 + (s < 0 ? -11 : 0), 221, 31, 17, [9, 9, 3, 3]); c.fill(); box(c, x - 10 + (s < 0 ? -11 : 0), 235, 31, 5, '#8a5a08', 2); } },
};
export function mount(host) {
  const el = host.querySelector('.ot'), canvas = el.querySelector('canvas'), list = el.querySelector('ol'), count = el.querySelector('[data-n]'), text = el.querySelector('.fl-say > span'), keys = Object.fromEntries([...el.querySelectorAll('[data-a]')].map((b) => [b.dataset.a, b]));
  let W, H, k, small, maya, faces, at = 0, did = PIECES.map(() => null), off = PIECES.map(() => 0), since = 0, hold = 0, act = 0, last = -1;
  const PLAY = ['gone', 'keep', 'keep', 'gone', 'undo', 'keep', 'keep', 'over'];
  const show = () => { const p = PIECES[Math.min(at, 4)]; list.innerHTML = hunk(p); count.textContent = doneText(did.filter(Boolean).length); keys.undo.disabled = last < 0; keys.keep.disabled = keys.gone.disabled = at > 4; };
  function decide(what) {
    since = 0; if (what === 'over') { did = did.map(() => null); at = 0; last = -1; text.innerHTML = SAY.start; } else if (what === 'undo') { if (last < 0) return; at = last; did[at] = null; last = at - 1; text.innerHTML = SAY.undo(PIECES[at]); } else { if (at > 4) return; did[at] = what; last = at; text.innerHTML = at === 4 ? SAY.done : SAY[what](PIECES[at]); at += 1; }
    show(); if (STILL) { off = did.map((d) => (d === 'gone' ? 1 : 0)); scene.redraw(); }
  }
  for (const [a, b] of Object.entries(keys)) b.onclick = () => { hold = 14; decide(a); if (b.disabled) keys[at > 4 ? 'undo' : 'keep'].focus({ preventScroll: true }); };
  const scene = {
    el, canvas, still: 1, threshold: 0.25,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = phone ? 0.78 : clamp(W / 1700, 0.86, 1); maya ??= await picture(person('maya', { full: true }), 200 * dpr, 400 * dpr); faces ??= await logos(50 * dpr, []); },
    frame(c, t, dt) {
      since += dt; hold = Math.max(0, hold - dt); if (!STILL && !hold && since > (act === 0 && at === 0 ? 1.4 : 1.9)) { if (at > 4) { act = 0; if (since > 3) decide('over'); } else { const a = PLAY[act % PLAY.length]; act += 1; decide(a === 'over' ? 'keep' : a); } }
      off = off.map((v, i) => { const g = did[i] === 'gone' ? 1 : 0; return STILL ? g : clamp(v + Math.sign(g - v) * dt * 1.9); });
      const floor = H - 44 * k, x = small ? W * 0.56 : W / 2 - 190 * k, mh = 344 * k, u = mh / 240, fx = x - 60 * u, fy = floor - mh;
      // Curtains from edge to edge, one of them open, with a mirror behind and a rug in front.
      const night = isDark(); box(c, 0, floor - 6 * k, W, H, night ? '#261233' : '#3d2150'); const open = [x - 150 * k, x + 150 * k]; for (let cx = -30; cx < W + 40; cx += 34 * k) { const mid = cx + 17 * k; if (mid > open[0] && mid < open[1]) continue; const sw = Math.sin(t * 0.7 + cx * 0.02) * 2; c.fillStyle = Math.round(cx / (34 * k)) % 2 ? (night ? '#5a3172' : '#8b4fa8') : night ? '#4f2a66' : '#7b4297'; c.beginPath(); c.roundRect(cx + sw * 0.3, 16 * k, 35 * k, floor - 26 * k, [0, 0, 9 * k, 9 * k]); c.fill(); disc(c, mid, 13 * k, 6 * k, '#e9c46a'); } box(c, 0, 5 * k, W, 8 * k, '#e9c46a', 3);
      box(c, x - 138 * k, 24 * k, 276 * k, floor - 34 * k, '#e9c46a', 130 * k); box(c, x - 126 * k, 36 * k, 252 * k, floor - 46 * k, '#d9e6f2', 120 * k); c.fillStyle = 'rgba(255,255,255,.5)'; c.beginPath(); c.moveTo(x - 90 * k, 210 * k); c.lineTo(x - 10 * k, 60 * k); c.lineTo(x + 20 * k, 60 * k); c.lineTo(x - 60 * k, 210 * k); c.fill(); oval(c, x, floor + 6 * k, 170 * k, 17 * k, '#e5794e'); oval(c, x, floor + 5 * k, 140 * k, 12 * k, '#f4b38f');
      // The basket for what goes back, and Claude, who chose all this.
      const bx = x - (small ? 128 : 330) * k, by = floor + 6 * k, piece = (i) => { const v = ease(off[i]); if (v >= 1) return; c.save(); const dx = (bx - x) * v, dy = v * (mh * 0.62) - Math.sin(v * Math.PI) * 190 * k; c.translate(fx + dx, fy + dy); c.scale(u, u); if (v > 0) { c.translate(60, 120); c.rotate(-v * 2.2); c.scale(1 - v * 0.55, 1 - v * 0.55); c.translate(-60, -120); } if (did[i] === null && i === at && !STILL) { const p = 1 + Math.sin(t * 6) * 0.018; c.translate(60, 90); c.scale(p, p); c.translate(-60, -90); } DRAW[PIECES[i].id](c, t); c.restore(); };
      piece(3); if (maya) c.drawImage(maya, fx, fy, 120 * u, mh); piece(4); piece(2); piece(1); piece(0);
      box(c, bx - 58 * k, by - 74 * k, 116 * k, 74 * k, '#c98b4a', [8, 8, 16 * k, 16 * k]); for (let r = 0; r < 3; r++) for (let q = 0; q < 6; q++) box(c, bx + (-52 + q * 18 + (r % 2) * 8) * k, by - (62 - r * 21) * k, 12 * k, 9 * k, '#a86b30', 3); box(c, bx - 64 * k, by - 82 * k, 128 * k, 14 * k, '#e0a765', 7 * k); const inside = off.filter((v) => v > 0.94).length; for (let i = 0; i < inside; i++) star(c, bx + (i * 34 - 17) * k, by - 88 * k, 13 * k, ['#ff5d8f', '#f4c022'][i % 2]);
      if (!small) { const rx = x - 210 * k, sad = did.includes('gone') && since < 1.2; robot(c, 'claude', rx, floor + 10 * k, 176 * k, faces, { legs: true, lean: sad ? -0.07 : 0.03 * Math.sin(t * 1.4), arms: at < 5 && !sad ? [[rx - 44 * k, floor - 34 * k], [rx + 74 * k, floor - 106 * k]] : null }); }
      if (last >= 0 && did[last] === 'keep' && since < 0.8 && !STILL) for (let i = 0; i < 9; i++) { const a = (i / 9) * TAU, r = (120 + since * 90) * k; c.globalAlpha = 1 - since / 0.8; star(c, x + Math.cos(a) * r, fy + mh * 0.42 + Math.sin(a) * r, 8 * k, '#ffd66e'); c.globalAlpha = 1; }
    },
  };
  show(); return run(scene);
}
