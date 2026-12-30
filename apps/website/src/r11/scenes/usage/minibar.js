// A hotel room at night, agents alone in it, and a minibar with €40 for the evening. You choose what happens at forty: a message for you, a
// question to you, or the little fridge is shut. The bag that is already open is still eaten, so it is forty-three in the end.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, lerp, press, run, set } from '../scene.js';

const LIMIT = 40, FROM = 25, EVERY = 0.58;
/** What is taken, one after the other: [what, its price]. The one under way when the limit is reached is still eaten. */
const TAKEN = [['nuts', 4], ['choc', 3], ['cola', 5], ['chips', 3], ['choc', 3], ['nuts', 4], ['cola', 5], ['chips', 3], ['cola', 5], ['nuts', 4]];
const WAYS = [
  { id: 'tell', name: 'Tell me', says: '<b>€40: you get a message.</b> They go on, and you know about it.' },
  { id: 'ask', name: 'Ask me', says: '<b>€40: everybody waits for your answer.</b> Nothing is opened until then.' },
  { id: 'shut', name: 'Start nothing new', says: '<b>€40: nothing new.</b> The bag that was already open is still eaten.' },
];
const FIRST = '<b>You’re not there, and the minibar is.</b> It may cost €40 tonight.';
export const html = `<div class="us-mb"><div class="us-mb__v"><canvas aria-hidden="true"></canvas><p class="us-mb__n"><b>€${LIMIT + 3}</b><span>of €${LIMIT}</span></p><p class="us-mb__m" data-n="tell">Minibar: €40</p><p class="us-mb__m" data-n="ask">€40. Go on?</p></div>
  <div class="us-mb__f"><div class="us-keys" role="group" aria-label="What happens at the limit">${WAYS.map((w, i) => `<button type="button" aria-pressed="${i === 2}">${w.name}</button>`).join('')}</div><p class="mp-say ed-reserve"><span role="status">${WAYS[2].says}</span>${reserveHTML([FIRST, ...WAYS.map((w) => w.says)])}</p></div></div>`;

const PAINT = { claude: '#dd7b52', codex: '#3b3937', antigravity: '#4a72ee', opencode: '#8d877d', grok: '#4f7f73' };
export function mount(host) {
  const el = host.querySelector('.us-mb'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.mp-say > span'), sum = el.querySelector('.us-mb__n'), [money] = sum.children, [told, asked] = el.querySelectorAll('.us-mb__m');
  let W, H, k, C, marks = {}, way = 2, since = STILL ? 30 : 0, held = false, phone = false; const say = (t) => { if (says.innerHTML !== t) says.innerHTML = t; };
  const pick = (i) => { way = i; since = STILL ? 30 : 0; press(keys, i); };
  /** The moment the limit is reached, and what has been taken at `s`. */
  let n0 = 0, v = FROM; while (v < LIMIT) v += TAKEN[n0++][1]; const REACHED = n0 * EVERY + 0.35;
  const count = (s) => { const n = Math.max(0, Math.floor((s - 0.05) / EVERY) + 1), most = way === 0 ? TAKEN.length : way === 1 ? n0 : n0 + 1; return Math.min(n, most); }, total = (s) => { let t = FROM; for (let i = 0; i < count(s - 0.35); i++) t += TAKEN[i][1]; return t; };
  const oval = (c, x, y, rx, ry, f, a = 0) => { c.fillStyle = f; c.beginPath(); c.ellipse(x, y, rx, ry, a, 0, TAU); c.fill(); }, box = (c, x, y, w, h, f, r = 0) => { c.fillStyle = f; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); }, line = (c, w, col, ...p) => { c.strokeStyle = col; c.lineWidth = w; c.lineCap = c.lineJoin = 'round'; c.beginPath(); p.forEach(([x, y]) => c.lineTo(x, y)); c.stroke(); };
  function snack(c, kind, x, y, s, a = 0) { c.save(); c.translate(x, y); c.rotate(a); c.scale(s, s); if (kind === 'cola') { box(c, -6, -12, 12, 24, '#d8323c', 3); box(c, -6, -4, 12, 7, '#fff', 0); box(c, -5, -14, 10, 3, '#cfd4d8', 1); } else if (kind === 'choc') { box(c, -13, -6, 26, 12, '#5b2f86', 2); box(c, 4, -6, 9, 12, '#e8c04a', 2); } else { const f = kind === 'nuts' ? '#f0a930' : '#3f9b6b'; box(c, -10, -14, 20, 28, f, 3); box(c, -10, -14, 20, 4, '#ffffff66'); oval(c, 0, 2, 6, 7, '#fff3d6'); } c.restore(); }
  /** One of them, sitting or standing with its seat at (x, y). */
  function guest(c, e, x, y, s, { lift = 0, look = 0, chew = 0, robe = false, towel = false, legs = 'sit', arm = 0, wide = false }) {
    c.save(); c.translate(x, y - lift); c.scale(s, s); const coat = robe ? '#f4efe6' : PAINT[e]; if (legs === 'sit') { line(c, 11, '#33323a', [-9, -4], [-13, 15 + arm * 3], [-13, 25]); line(c, 11, '#33323a', [9, -4], [13, 14 - arm * 3], [13, 25]); } else if (legs === 'jump') { line(c, 11, '#33323a', [-9, -6], [-19, 6], [-11, 14]); line(c, 11, '#33323a', [9, -6], [19, 6], [11, 14]); } else { line(c, 11, '#33323a', [-8, -4], [-8, 27]); line(c, 11, '#33323a', [8, -4], [8, 27]); }
    if (legs === 'jump') { line(c, 9, coat, [-17, -30], [-32, -48], [-26, -64]); line(c, 9, coat, [17, -30], [32, -48], [26, -64]); } else { line(c, 9, coat, [-17, -28], [-27, -15], [-15, -8]); line(c, 9, coat, [17, -28], [28 + arm * 8, -20 - arm * 12], [22 + arm * 18, -8 - arm * 22]); }
    box(c, -21, -40, 42, 42, coat, 13); if (robe) { line(c, 2.4, '#d3cabb', [-7, -40], [0, -24], [7, -40]); line(c, 5, '#d3cabb', [-20, -12], [20, -12]); } if (marks[e]) c.drawImage(robe ? marks[`${e}2`] || marks[e] : marks[e], -10, robe ? -34 : -30, 20, 20);
    c.translate(0, -58); box(c, -21, -17, 42, 34, '#33323a', 13); box(c, -15, -11, 30, 22, '#17171c', 9); oval(c, -6 + look * 4, -2, wide ? 3.4 : 2.6, wide ? 4 : 3.2, '#bdf0ff'); oval(c, 6 + look * 4, -2, wide ? 3.4 : 2.6, wide ? 4 : 3.2, '#bdf0ff'); if (chew) oval(c, look * 4, 6, 3 + chew * 1.6, 1.4 + chew * 1.8, '#bdf0ff');
    if (towel) { c.fillStyle = '#f4efe6'; c.beginPath(); c.moveTo(-23, -12); c.quadraticCurveTo(-25, -40, 2, -42); c.quadraticCurveTo(27, -40, 23, -12); c.quadraticCurveTo(0, -20, -23, -12); c.fill(); oval(c, 4, -39, 11, 8, '#e5ddcf', 0.5); } c.restore();
  }
  const place = (n, x, y, o) => { const w = n.offsetWidth / 2 + 8; n.style.opacity = o; n.style.transform = `translate(${clamp(x, w, W - w).toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`; };
  const scene = { el, canvas, still: 0, threshold: 0.3,
    async layout(w, h, ph, dpr) { W = w; H = h; phone = ph; k = ph ? 0.74 : clamp(W / 1330, 0.92, 1.16); for (const e of Object.keys(PAINT)) { marks[e] = await bitmap(e, 40 * dpr, '#ffffff'); marks[`${e}2`] = await bitmap(e, 40 * dpr, PAINT[e]); }
      C = isDark() ? { wall: '#4b3350', band: '#543a5a', skirt: '#33233a', floor: '#7a3f45', rug: '#8d4c4f', wood: '#6b4630', edge: '#855b3e', sheet: '#e9dfd6', cover: '#2f6f73', cover2: '#3a8286', sky: '#141b3d', light: 'rgba(255, 205, 130, .2)' } : { wall: '#f1d9c0', band: '#f6e3cd', skirt: '#c99b72', floor: '#c4695f', rug: '#d17c6e', wood: '#9a6844', edge: '#b88157', sheet: '#ffffff', cover: '#3b8f93', cover2: '#4aa5a8', sky: '#26346b', light: 'rgba(255, 220, 150, .5)' }; },
    frame(c, t, dt) {
      if (!STILL) { since += dt; const len = way === 0 ? TAKEN.length * EVERY + 3.2 : REACHED + 4.8; if (since > len) { if (held) since = 0; else pick((way + 1) % 3); } }
      const s = since, hit = s > REACHED, n = count(s), after = s - REACHED, frozen = way === 1 && hit, shut = way === 2 && hit ? ease(after / 0.22) : 0, floor = H * 0.8;
      set(money, `€${total(s)}`); sum.toggleAttribute('data-over', total(s) >= LIMIT); say(hit ? WAYS[way].says : FIRST);
      c.fillStyle = C.wall; c.fillRect(0, 0, W, H); c.fillStyle = C.band; for (let x = -10; x < W; x += 62 * k) c.fillRect(x, 0, 31 * k, floor); box(c, 0, floor - 12 * k, W, 12 * k, C.skirt); c.fillStyle = C.floor; c.fillRect(0, floor, W, H);
      const fx = phone ? W * 0.7 : W * 0.63, bedW = phone ? W * 0.5 : W * 0.46, bx = phone ? -8 : W * 0.045, by = floor - 74 * k; oval(c, fx - 90 * k, floor + 42 * k, 260 * k, 26 * k, C.rug);
      // The window with the town, and the door to the corridor on the right.
      if (!phone) { const wx = W * 0.8, wy = H * 0.12, ww = 190 * k, wh = 150 * k; box(c, wx - 8 * k, wy - 8 * k, ww + 16 * k, wh + 16 * k, C.edge, 4); box(c, wx, wy, ww, wh, C.sky); oval(c, wx + ww * 0.76, wy + wh * 0.24, 13 * k, 13 * k, '#fbeec2'); for (let i = 0; i < 6; i++) { const h2 = (34 + hash(i, 3) * 62) * k; c.fillStyle = '#0c1027'; c.fillRect(wx + (i * ww) / 6, wy + wh - h2, ww / 6 - 2, h2); for (let j = 0; j < 5; j++) if (hash(i, j + 9) > 0.45) { c.fillStyle = '#ffd98a'; c.fillRect(wx + (i * ww) / 6 + (5 + (j % 2) * 11) * k, wy + wh - h2 + (8 + Math.floor(j / 2) * 13) * k, 5 * k, 6 * k); } } line(c, 5 * k, C.edge, [wx + ww / 2, wy], [wx + ww / 2, wy + wh]); }
      // The bed, as long as two.
      box(c, bx - 12 * k, by - 86 * k, 24 * k, 172 * k, C.wood, 6); box(c, bx, by + 14 * k, bedW, 58 * k, C.edge, 5); box(c, bx + 4 * k, by - 8 * k, bedW - 6 * k, 40 * k, C.sheet, 12); const bounce = STILL || frozen ? 0 : Math.abs(Math.sin(t * 4.4)); c.fillStyle = C.cover; c.beginPath(); c.roundRect(bx + 104 * k, by - 12 * k, bedW - 106 * k, 62 * k, 12); c.fill(); c.fillStyle = C.cover2; for (let x = bx + 124 * k; x < bx + bedW - 24 * k; x += 44 * k) c.fillRect(x, by - 12 * k, 13 * k, 62 * k); box(c, bx + 14 * k, by - 34 * k, 84 * k, 36 * k, C.sheet, 15); box(c, bx + 20 * k, by - 28 * k, 72 * k, 6 * k, 'rgba(90,60,60,.12)', 3);
      // The minibar: a small wooden cupboard with a fridge in it, open and lit, until it isn't.
      const fw = 132 * k, fh = 150 * k, fy = floor - fh + 8 * k; box(c, fx - fw / 2 - 12 * k, fy - 14 * k, fw + 24 * k, fh + 16 * k, C.wood, 5); box(c, fx - fw / 2 - 18 * k, fy - 24 * k, fw + 36 * k, 15 * k, C.edge, 4); if (shut < 1) { c.fillStyle = C.light; c.globalAlpha = 1 - shut; c.beginPath(); c.moveTo(fx - fw / 2, fy + 6 * k); c.lineTo(fx - fw * 1.9, floor + 66 * k); c.lineTo(fx + fw * 0.9, floor + 66 * k); c.lineTo(fx + fw / 2, fy + 6 * k); c.fill(); c.globalAlpha = 1; }
      box(c, fx - fw / 2, fy, fw, fh - 10 * k, '#eaf6f8', 5); for (const r of [0.36, 0.68]) box(c, fx - fw / 2 + 4 * k, fy + fh * r, fw - 8 * k, 4 * k, '#b9ced3'); const left = 12 - n; for (let i = 0; i < left; i++) snack(c, ['cola', 'nuts', 'choc', 'chips'][i % 4], fx - fw / 2 + (20 + (i % 4) * 31) * k, fy + (32 + Math.floor(i / 4) * 47) * k, 1.02 * k);
      // The door of it: open to the right, or flat in front.
      if (shut > 0.02) { const dw = fw * shut; box(c, fx + fw / 2 - dw, fy - 2, dw, fh - 8 * k, '#f7f4ee', 6); if (shut > 0.9) { box(c, fx - fw / 2 + 12 * k, fy + 46 * k, 7 * k, 44 * k, '#b9b2a6', 3); } } const open = 1 - shut; if (open > 0.02) { c.fillStyle = '#f7f4ee'; c.beginPath(); c.moveTo(fx + fw / 2, fy - 2); c.lineTo(fx + fw / 2 + 58 * k * open, fy + 14 * k * open); c.lineTo(fx + fw / 2 + 58 * k * open, fy + fh + 10 * k * open); c.lineTo(fx + fw / 2, fy + fh - 10 * k); c.fill(); }
      // Who is in the room, and where a snack goes.
      const chew = (i) => (STILL || frozen ? 0 : Math.max(0, Math.sin(t * 13 + i * 2))), look = frozen ? 0 : 1, team = phone ? [['codex', bx + 66 * k, by - 6 * k, 'sit'], ['claude', bx + 176 * k, by - 12 * k, 'jump'], ['antigravity', fx - fw * 0.5, floor + 44 * k, 'stand'], ['grok', fx + 4 * k, fy - 24 * k, 'sit']] : [['codex', bx + 78 * k, by - 6 * k, 'sit'], ['claude', bx + bedW * 0.47, by - 12 * k, 'jump'], ['opencode', bx + bedW * 0.78, by - 10 * k, 'sit'], ['antigravity', fx - fw * 0.94, floor + 26 * k, 'stand'], ['grok', fx + 6 * k, fy - 24 * k, 'sit']];
      const shot = (i) => { const to = team[(i * 2 + 1) % team.length]; return [to[1] + 20 * k, to[2] - 24 * k]; };
      team.forEach(([e, x, y, legs], i) => guest(c, e, x, y, 1.06 * k, { legs, lift: legs === 'jump' ? bounce * 58 * k : 0, look: frozen ? 0 : i === team.length - 1 ? -0.4 : look, wide: frozen, chew: n > 0 && !frozen ? chew(i) : 0, robe: e === 'codex', towel: e === 'codex', arm: e === 'antigravity' ? (frozen ? 0.4 : way === 2 && hit && !STILL ? 0.6 + Math.sin(t * 16) * 0.14 : 1) : legs === 'sit' && !STILL && !frozen ? Math.sin(t * 5 + i) * 0.5 : 0 }));
      for (let i = 0; i < n; i++) { const u = (s - i * EVERY - 0.05) / 0.5; if (u < 1 && !STILL) { const [tx, ty] = shot(i), q = ease(u); snack(c, TAKEN[i][0], lerp(fx, tx, q), lerp(fy + 40 * k, ty, q) - Math.sin(q * Math.PI) * 62 * k, 1.1 * k, q * 7); } }
      // What is left of it: wrappers on the floor, one for each.
      for (let i = 0; i < n + 5; i++) { const x = phone ? W * (0.06 + hash(i, 21) * 0.84) : bx + bedW * 0.12 + hash(i, 21) * (fx - bx + fw * 0.6), y = floor + (16 + hash(i, 22) * 44) * k; if (i >= 5 && s - (i - 5) * EVERY < 0.95) continue; c.save(); c.translate(x, y); c.rotate(hash(i, 23) * 6); c.globalAlpha = 0.95; box(c, -9 * k, -6 * k, 18 * k, 12 * k, ['#f0a930', '#5b2f86', '#d8323c', '#3f9b6b'][i % 4], 2); c.fillStyle = '#ffffff55'; c.fillRect(-9 * k, -6 * k, 5 * k, 12 * k); c.restore(); c.globalAlpha = 1; }
      place(sum, fx, fy - (phone ? 134 : 128) * k, 1); const mx = phone ? W * 0.3 : W * 0.86, my = phone ? H * 0.24 : H * 0.64; place(told, mx, my, way === 0 && hit ? clamp(after * 6) : 0); place(asked, mx, my, frozen ? clamp(after * 6) : 0);
    } };
  keys.forEach((b, i) => { b.onclick = () => { held = true; pick(i); scene.redraw(); }; });
  if (!STILL) pick(2); return run(scene);
}
