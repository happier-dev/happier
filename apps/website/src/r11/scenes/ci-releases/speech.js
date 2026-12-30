// The wedding speech. At home, in pyjamas, the guests are a bear with a napkin on its head, a cactus with a bow tie, a lamp and a cat, and that is where the wrong name
// comes out. Or you go straight to the hall, and everybody hears it.
import { STILL, clamp, ease, hash, outExpo, run } from '../scene.js';
import { box, bubble, cast, confetti, disc, folk, keys, line, oval, poly, says, tell } from './parts.js';

const SAY = { home: '<b>Run locally.</b> Same job, same step, and nobody there who minds.', hall: 'Then you push, and it goes well in front of everybody.', oops: '<b>Straight to the hall.</b> Everybody heard it.' };
const WRONG = '… to Anna and her wonderful Tom!', RIGHT = '… to Anna and her wonderful Tim!';
/** Seconds at home: the slip, the cat, once more, off to the hall, the round is over. In the hall: the slip, and time to leave. */
const SLIP = 0.3, CAT = 1.35, AGAIN = 3.3, HALL = 5.2, ROUND = 9.6, LEAVE = 5.4;
const GUESTS = [['maya'], ['ben'], ['priya'], ['sam'], ['ana'], ['jules'], ['alex']];
export const html = `<div class="ci-sp"><canvas aria-hidden="true"></canvas><p class="ci-where" aria-live="off">MacBook Pro</p>
  ${keys('Where you try it first', [['push', 'Push straight away'], ['local', 'Run it at home first']], 'local')}${says(SAY.home, Object.values(SAY))}</div>`;

export function mount(host) {
  const el = host.querySelector('.ci-sp'), canvas = el.querySelector('canvas'), say = el.querySelector('.ci-say span'), where = el.querySelector('.ci-where'), buttons = [...el.querySelectorAll('button')];
  let W, H, k, y0, mx, crew = {}, ink = {}, seats = [], mode = 'local', since = 0, now = 0, small;
  const set = (m) => { mode = m; since = now; buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === m))); };
  /** Who sits there at home. */
  function thing(c, kind, x, y, s, { hear = 0, t = 0, side = 1 } = {}) {
    c.save(); c.translate(x, y); c.scale(s, s); const eyes = (ex, ey, r = 3, gap = 9) => { for (const d of [-1, 1]) { if (hear) { disc(c, ex + d * gap, ey, r * 2, '#fff'); } disc(c, ex + d * gap + (hear ? side * 1.6 : 0), ey, r, '#221813'); } };
    if (kind === 'bear') { for (const d of [-1, 1]) { disc(c, d * 26, -98, 12, '#9c683c'); oval(c, d * 30, -8, 16, 12, '#9c683c'); oval(c, d * 36, -42, 11, 18, '#9c683c'); } oval(c, 0, -34, 36, 36, '#b57c49'); disc(c, 0, -80, 31, '#b57c49'); oval(c, 0, -72, 14, 11, '#e9caa0'); oval(c, 0, -77, 5, 4, '#2c1c10'); eyes(0, -87); c.fillStyle = '#fff'; c.beginPath(); c.moveTo(-30, -96); c.quadraticCurveTo(0, -126, 30, -96); c.lineTo(46, -40); c.quadraticCurveTo(34, -64, 30, -92); c.quadraticCurveTo(0, -108, -30, -92); c.quadraticCurveTo(-34, -64, -46, -40); c.fill(); disc(c, -8, -108, 5, '#f7b7c4'); disc(c, 4, -111, 6, '#f29aae'); }
    if (kind === 'cactus') { box(c, -27, -34, 54, 34, '#c8633f', [4, 4, 12, 12]); box(c, -31, -42, 62, 11, '#d9764f', 4); box(c, -19, -122, 38, 84, '#4d9a55', 19); line(c, [[-20, -70], [-36, -70], [-36, -92]], '#4d9a55', 13); line(c, [[20, -58], [36, -58], [36, -84]], '#4d9a55', 13); eyes(0, -96, 2.8, 7); poly(c, [[-15, -76], [0, -69], [-15, -62]], '#d8433b'); poly(c, [[15, -76], [0, -69], [15, -62]], '#d8433b'); disc(c, 0, -69, 4, '#a82c25'); }
    if (kind === 'lamp') { oval(c, 0, -3, 24, 6, '#3b3644'); line(c, [[0, -4], [0, -128]], '#3b3644', 5); c.fillStyle = 'rgba(255,226,140,.2)'; c.beginPath(); c.moveTo(-34, -128); c.lineTo(34, -128); c.lineTo(76, 0); c.lineTo(-76, 0); c.fill(); poly(c, [[-22, -176], [22, -176], [38, -126], [-38, -126]], '#ffdf8f'); eyes(0, -148, 3, 9); }
    if (kind === 'cat') { const up = hear ? 5 : 0; c.strokeStyle = '#4b4a57'; c.lineWidth = 9; c.lineCap = 'round'; c.beginPath(); c.moveTo(24, -8); c.quadraticCurveTo(58, -6, 50 + Math.sin(t * 2.2) * 6, -40); c.stroke(); oval(c, 0, -26, 25, 28, '#4b4a57'); oval(c, 0, -22, 13, 20, '#f3efe6'); for (const d of [-1, 1]) poly(c, [[d * 6, -80], [d * 23, -90 - up], [d * 22, -66]], '#4b4a57'); disc(c, 0, -64, 23, '#4b4a57'); oval(c, 0, -56, 11, 8, '#f3efe6'); for (const d of [-1, 1]) { oval(c, d * 9, -67, 5.4, hear ? 6 : 4, '#f1c94b'); oval(c, d * 9, -67, 1.8, hear ? 4.6 : 3.4, '#1d1a1c'); } oval(c, 0, -60, 3, 2.2, '#e08d8d'); }
    if (kind === 'penguin') { oval(c, 0, -46, 34, 48, '#2b3350'); oval(c, 0, -38, 23, 36, '#fdf7ea'); for (const d of [-1, 1]) { oval(c, d * 34, -46, 8, 26, '#2b3350'); oval(c, d * 13, -1, 12, 5, '#f4a93a'); } eyes(0, -72, 3, 9); poly(c, [[-7, -64], [7, -64], [0, -54]], '#f4a93a'); }
    if (kind === 'hoover') { oval(c, -6, -20, 40, 20, '#d8433b'); disc(c, -30, -5, 9, '#2c2f3c'); disc(c, 20, -5, 9, '#2c2f3c'); c.strokeStyle = '#2c2f3c'; c.lineWidth = 7; c.lineCap = 'round'; c.beginPath(); c.moveTo(28, -22); c.bezierCurveTo(70, -30, 26, -120, 54, -112); c.stroke(); eyes(-10, -24, 3, 8); }
    if (kind === 'pillow') { c.fillStyle = '#5b82f2'; c.beginPath(); c.moveTo(-40, -80); c.quadraticCurveTo(0, -68, 40, -80); c.quadraticCurveTo(28, -40, 40, 0); c.quadraticCurveTo(0, -10, -40, 0); c.quadraticCurveTo(-28, -40, -40, -80); c.fill(); eyes(0, -46); }
    c.restore();
  }
  const scene = {
    el, canvas, still: 2.2, threshold: 0.35,
    async layout(w, h, phone) {
      W = w; H = h; small = phone; k = phone ? 0.72 : clamp(W / 1500, 0.86, 1.05); y0 = H - 74 * k; mx = phone ? W * 0.3 : W / 2 - 40 * k; const css = getComputedStyle(el); ink = Object.fromEntries(['room', 'rug', 'floor', 'wallpaper', 'hall', 'drape', 'stage'].map((n) => [n, css.getPropertyValue(`--${n}`).trim()]));
      const him = { hair: 'swoop', tint: 0, skin: 4 }; crew = await cast([['him', { ...him, cloth: '#a9cbea' }], ['suit', { ...him, cloth: '#2b3350' }], ['bride', { hair: 'long', tint: 3, skin: 0, cloth: '#ffffff' }], ['groom', { hair: 'short', tint: 1, skin: 2, cloth: '#3a4568' }], ...GUESTS.map(([g]) => g)], 240 * k);
      const step = (phone ? 88 : 132) * k, home = ['cat', 'lamp', 'penguin', 'hoover', 'pillow']; seats = []; const right = mx + (phone ? 118 : 196) * k; for (let i = 0; right + i * step < W + 40 * k; i++) seats.push({ x: right + i * step, side: -1, home: i === 0 ? 'bear' : i === 1 ? 'cactus' : home[(i - 2) % home.length], who: i === 0 ? 'bride' : i === 1 ? 'groom' : GUESTS[(i * 3) % 7][0], i });
      for (let i = 0; mx - (190 + i * 132) * k > -40 * k; i++) seats.push({ x: mx - (190 + i * 132) * k, side: 1, home: home[(i * 2 + 3) % home.length], who: GUESTS[(i * 2 + 1) % 7][0], i: i + 20 }); if (phone) seats = seats.filter((s) => s.side < 0);
    },
    frame(c, t) {
      now = t; let u = STILL ? (mode === 'local' ? 2.2 : 1.9) : t - since; if (!STILL && u > (mode === 'local' ? ROUND : LEAVE)) { set('local'); u = 0; }
      const local = mode === 'local', hall = local ? u > HALL : true, s0 = local ? (hall ? u - HALL : u) : u, sw = local ? clamp((u - HALL + 0.25) / 0.5) : 1, slip = local ? u > CAT && u < AGAIN : u > CAT, good = local && hall && s0 > 1.1;
      tell(say, local ? (hall ? SAY.hall : SAY.home) : SAY.oops); tell(where, hall ? 'GitHub' : 'MacBook Pro');
      // The living room, and behind it the hall that opens like a curtain.
      const room = () => { box(c, 0, 0, W, y0, ink.room); c.fillStyle = ink.wallpaper; for (let i = 0; i < W / (74 * k); i++) c.fillRect(i * 74 * k + 20 * k, 0, 14 * k, y0); box(c, 0, y0 - 14 * k, W, 14 * k, '#f2e3d0'); box(c, 0, y0, W, H - y0, ink.floor); oval(c, mx, y0 + 38 * k, 230 * k, 24 * k, ink.rug); };
      const ball = () => { box(c, 0, 0, W, y0, ink.hall); for (let i = 0; i < W / (300 * k) + 1; i++) { const x = i * 300 * k + 40 * k; c.fillStyle = ink.drape; c.beginPath(); c.moveTo(x - 40 * k, 0); c.quadraticCurveTo(x + 110 * k, 120 * k, x + 260 * k, 0); c.fill(); disc(c, x + 110 * k, 74 * k, 6 * k, '#ffe08a'); for (const d of [-60, 60]) disc(c, x + 110 * k + d * k, 58 * k, 5 * k, '#ffe08a'); } box(c, 0, y0, W, H - y0, ink.stage); };
      if (sw < 1) room(); if (sw > 0) { c.save(); c.beginPath(); c.rect(W / 2 - (W / 2) * ease(sw), 0, W * ease(sw), H); c.clip(); ball(); c.restore(); }
      for (const s of seats) {
        const inHall = Math.abs(s.x - W / 2) < (W / 2) * ease(sw) || sw >= 1, y = y0 + 20 * k; if (!inHall) { thing(c, s.home, s.x, y + (s.home === 'lamp' ? 0 : 6 * k), k * (s.home === 'lamp' ? 1.05 : 0.98), { hear: slip, t, side: s.side }); continue; }
        const star = s.who === 'bride' || s.who === 'groom', clap = good && Math.sin(t * 17 + s.i * 2) * 7, hop = good ? Math.abs(Math.sin(t * 6 + s.i)) * 8 * k : 0, h = (star ? 220 : 196 + hash(s.i, 3) * 22) * k; folk(c, crew[s.who], s.x, y + 14 * k - hop, h, slip ? { eyes: 'wide', mouth: s.who === 'groom' ? 'flat' : 'o', look: [s.side * 3.4, -1], arms: s.who === 'bride' ? [[36, 60], [84, 60]] : undefined } : good ? { eyes: 'glad', mouth: 'grin', arms: [[50 - clap, 96], [70 + clap, 96]] } : { look: [s.side * 3.4, -1], arms: star ? [[48, 124], [72, 124]] : undefined });
        if (s.who === 'bride') { c.save(); c.translate(s.x, y + 14 * k - hop - h); c.scale(h / 236, h / 236); c.fillStyle = 'rgba(255,255,255,.62)'; c.beginPath(); c.moveTo(-26, 20); c.quadraticCurveTo(0, -4, 26, 20); c.lineTo(48, 120); c.lineTo(28, 120); c.quadraticCurveTo(30, 50, 22, 26); c.quadraticCurveTo(0, 6, -22, 26); c.quadraticCurveTo(-30, 50, -28, 120); c.lineTo(-48, 120); c.fill(); c.restore(); } if (s.who === 'groom') { const gy = y + 14 * k - hop - h + h * (84 / 236); poly(c, [[s.x - 12 * k, gy - 6 * k], [s.x, gy], [s.x - 12 * k, gy + 6 * k]], '#d8433b'); poly(c, [[s.x + 12 * k, gy - 6 * k], [s.x, gy], [s.x + 12 * k, gy + 6 * k]], '#d8433b'); }
      }
      // The speaker, with the paper.
      const suit = Math.abs(mx - W / 2) < (W / 2) * ease(sw) || sw >= 1, talk = (s0 > SLIP && s0 < CAT) || (!hall && u > AGAIN && u < AGAIN + 1) , py = y0 + 40 * k, s = 246 * k, oops = slip && !local; folk(c, suit ? crew.suit : crew.him, mx, py, s, { trousers: suit ? '#232a44' : '#a9cbea', shoe: suit ? '#17161a' : '#f2a7b8', arms: oops ? [[34, 58], [88, 118]] : [[20, 92 + Math.sin(t * 5) * (talk ? 8 : 1)], [88, 118]], eyes: oops ? 'wide' : slip ? 'wide' : good ? 'glad' : 'open', mouth: talk ? (Math.sin(t * 20) > 0 ? 'talk' : 'smile') : oops ? 'sad' : slip ? 'flat' : good ? 'grin' : 'smile', look: slip ? [3, 0] : [2, 0] });
      const u0 = s / 236; if (!suit) { for (let i = 0; i < 4; i++) box(c, mx + (-26 + i * 15) * u0, py - (150 - Math.abs(i - 1.5) * 2) * u0, 4 * u0, 46 * u0, 'rgba(255,255,255,.75)'); for (const d of [-1, 1]) { const fx = mx + d * 14 * u0; oval(c, fx - 5 * u0, py - 16 * u0, 3.4 * u0, 10 * u0, '#f2a7b8'); oval(c, fx + 6 * u0, py - 16 * u0, 3.4 * u0, 10 * u0, '#f2a7b8'); } } c.save(); c.translate(mx + 30 * u0, py - 122 * u0); c.rotate(-0.1); box(c, -13 * u0, -22 * u0, 34 * u0, 42 * u0, '#fff', 2); for (let i = 0; i < 4; i++) box(c, -8 * u0, (-15 + i * 8) * u0, (i === 3 ? 13 : 23) * u0, 2.6 * u0, i === 2 && slip ? '#d9402f' : '#b7b2a8'); c.restore(); oval(c, mx + 24 * u0, py - 112 * u0, 7.4 * u0, 7.4 * u0, crew.him.skin);
      const fs = small ? 14 : 19 * k, tip = [mx + 26 * u0, py - s - 4 * k], show = (from, to) => outExpo((u - from) * 3) * (STILL ? 1 : 1 - ease((u - to) / 0.2)); if (u < AGAIN || !local) bubble(c, WRONG, ...tip, fs, show(SLIP, local ? AGAIN - 0.3 : LEAVE)); else if (!hall) bubble(c, RIGHT, ...tip, fs, show(AGAIN, HALL - 0.3)); else bubble(c, RIGHT, ...tip, fs, show(HALL + 0.45, ROUND - 0.3));
      if (slip) { const [a, b] = local ? [seats.find((q) => q.home === 'cactus') || seats[0], 'Tim.'] : [seats.find((q) => q.who === 'groom') || seats[1], 'Tom?']; bubble(c, b, a.x + (small ? 0 : 8 * k), y0 - (local ? 116 : 196) * k, fs, outExpo((u - CAT - 0.25) * 3), { side: small ? -1 : 1, fill: '#fbe0d8' }); }
      if (good) confetti(c, s0 - 1.1, W, 0, y0, k);
    },
  };
  buttons.forEach((b) => { b.onclick = () => { set(b.dataset.k); scene.redraw(); }; });
  return run(scene);
}
