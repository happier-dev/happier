// Siesta in a southern town, and twelve people at their windows who can't sleep. Everybody shouts something else, but it is one trumpet, one dog
// and one moped. An agent listens first, so three go out, and the shutters close in groups. Somebody only wanted to know when bin day is.
// The other button sends an agent for every shout: five of them meet at the same trumpet.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { box, disc, line, logos, oval, plate, poly, robot, words } from '../providers/parts.js';
import { person, somebody } from '../teams/people.js';
import { keys } from './parts.js';

/** [what somebody shouts, where the issue is from, what it is really about] */
const SHOUTS = [['Same song, all day!', 'github', 0], ['Whose dog is that?', 'linear', 1], ['My ceiling hums!', 'sentry', 0], ['I can smell petrol!', 'github', 2], ['The baby was asleep!', 'linear', 0], ['It hates that pigeon!', 'github', 1], ['He’s flat, too!', 'github', 0], ['Since eleven!', 'sentry', 1], ['When is bin day?', 'github', 3], ['Woof. All day. Woof.', 'jira', 1], ['Make it stop!', 'linear', 0], ['That engine…', 'github', 2]];
const HUE = ['#ffd35c', '#8fd0f5', '#ffa58a', '#ffffff'], WHO = ['codex', 'antigravity', 'opencode'], CROWD = ['codex', 'antigravity', 'opencode', 'cursor', 'grok', 'claude'];
const WAYS = [{ name: 'Let an agent organise it', say: '<b>12 issues, 3 agents, 1 answer.</b> Those about the same thing went together.' }, { name: 'A session each', say: '<b>12 issues, 12 agents.</b> Five of them met at the same trumpet.' }];
/** Seconds: everybody has shouted, it is sorted, they walk, the trumpet, the dog and the moped are quiet, bin day is answered. */
const HEARD = 1.1, SORT = 1.5, WALK = 2.3, QUIET = [3.7, 4.5, 5.2, 5.8], LAP = 11;

export const html = `<div class="si"><canvas aria-hidden="true"></canvas><ul class="si__l">${SHOUTS.map(([t]) => `<li>${t}</li>`).join('')}</ul><p class="si__b" aria-hidden="true">Three things. Not twelve.</p>
  ${keys('What happens with twelve issues', WAYS.map((w) => w.name))}<p class="is-say ed-reserve"><span aria-live="polite">${WAYS[0].say}</span>${reserveHTML(WAYS.map((w) => w.say))}</p></div>`;

const picture = async (svg, w, h) => { const im = new Image(); im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('<svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"`))}`; await im.decode().catch(() => {}); return im; };

export function mount(host) {
  const el = host.querySelector('.si'), canvas = el.querySelector('canvas'), talk = el.querySelector('.si__b'), buttons = [...el.querySelectorAll('.is-keys button')], say = el.querySelector('.is-say span');
  let W, H, k, phone, back, faces, folk = [], player, wins = [], shut = [], street, spots, way = 0, from = 0, now = 0, held = false;
  const go = (i, t = now) => { way = i; from = t; press(buttons, i); say.innerHTML = WAYS[i].say; };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });

  /** The street of houses, once: walls, roofs, doors and the holes for the windows. */
  function town(c, cols, cell, floors, floorH) {
    const night = isDark(), dim = (a, b) => (night ? b : a); box(c, 0, 0, W, H, dim('#a9dbe8', '#22355c'));
    const walls = night ? ['#8f5a3c', '#9a7440', '#7c4b4b', '#5f7060', '#93694f', '#6a5a7c', '#8d6a3e', '#7a4a3c'] : ['#f0a878', '#f5cd84', '#efb4ab', '#c5d6b4', '#f7dcc0', '#cfc2df', '#f3c77a', '#eb9c80'];
    for (let i = 0; i < cols; i++) {
      const x = i * cell, up = (12 + hash(i, 3) * 30) * k; box(c, x, up + 22 * k, cell + 1, street, walls[i % 8]); box(c, x, up, cell + 1, 24 * k, dim('#c9603f', '#6b3226')); for (let q = x; q < x + cell - 4; q += 17 * k) { c.fillStyle = dim('#dd7850', '#7d3d2d'); c.beginPath(); c.arc(q + 8.5 * k, up + 21 * k, 8.5 * k, 0, Math.PI); c.fill(); }
      c.fillStyle = 'rgba(60,20,30,.1)'; c.fillRect(x + cell - 5, up + 24 * k, 5, street); c.fillRect(x, up + 30 * k, cell, 9 * k);
      for (let q = 0; q < 5; q++) { const a = x + hash(i, q + 9) * cell * 0.8 + 8, b = up + 60 * k + hash(q, i + 4) * (street - 120 * k); box(c, a, b, 24 * k, 8 * k, 'rgba(120,50,30,.1)', 2); }
    }
    box(c, 0, street, W, H - street, dim('#e7c9a0', '#5c4a4c')); box(c, 0, street, W, 7 * k, dim('#f6e4c6', '#7b6464')); for (let r = 0; r < 5; r++) for (let x = (r % 2) * -30 * k; x < W; x += 62 * k) box(c, x + hash(r, x) * 8, street + (20 + r * 21) * k, 42 * k, 9 * k, 'rgba(120,70,40,.1)', 5);
  }
  /** One window. q is how far the shutters are closed. */
  function pane(c, w, i, q, t) {
    const a = w.w, b = w.h, paint = ['#2f7f78', '#3d68a8', '#4c8a4f', '#a8483c'][w.col % 4], thin = Math.cos(q * Math.PI);
    box(c, w.x - a / 2 - 6 * k, w.y - 6 * k, a + 12 * k, b + 12 * k, 'rgba(255,250,240,.85)', 3); c.save(); c.beginPath(); c.rect(w.x - a / 2, w.y, a, b); c.clip(); box(c, w.x - a / 2, w.y, a, b, '#40293a');
    if (i !== null && q < 0.98) { const s = a * 1.02, bob = Math.sin(t * 5 + i * 1.7) * 2.4 * k * (1 - q), up = ease((t - from - i * 0.07 + (STILL ? 9 : 0)) / 0.3); if (folk[i]) c.drawImage(folk[i], w.x - s / 2, w.y + b - s * 1.02 + (1 - up) * 20 * k + bob, s, s * 1.1); } c.restore();
    for (const d of [-1, 1]) { const edge = w.x + d * a / 2, wide = (a / 2) * -thin, x0 = d < 0 ? edge : edge - wide, l = Math.min(x0, x0 + wide), r = Math.abs(wide); if (r > 1) { box(c, l, w.y - 2, r, b + 4, paint, 2); for (let y = 10 * k; y < b - 6 * k; y += 11 * k) { c.fillStyle = 'rgba(0,0,0,.17)'; c.fillRect(l + r * 0.14, w.y + y, r * 0.72, 4 * k); } } }
    box(c, w.x - a / 2 - 10 * k, w.y + b + 3 * k, a + 20 * k, 8 * k, '#fff4e0', 2); if (w.pot) { box(c, w.x - a * 0.4, w.y + b - 9 * k, a * 0.8, 15 * k, '#b4532f', 3); for (let j = 0; j < 7; j++) { disc(c, w.x - a * 0.34 + j * a * 0.113, w.y + b - (12 + (j % 2) * 5) * k, 6 * k, '#4c8a4f'); disc(c, w.x - a * 0.34 + j * a * 0.113, w.y + b - (15 + (j % 3) * 4) * k, 3.4 * k, j % 2 ? '#ff6f6f' : '#ffd35c'); } }
    if (q > 0.98) { const z = (t * 0.45 + w.x * 0.01) % 1; words(c, 'z', w.x + a * 0.3 + z * 10 * k, w.y - z * 26 * k, (12 + z * 9) * k, `rgba(60,34,50,${(isDark() ? 0 : 0.75) * (1 - z)})`, { weight: 700 }); if (isDark()) words(c, 'z', w.x + a * 0.3 + z * 10 * k, w.y - z * 26 * k, (12 + z * 9) * k, `rgba(255,244,224,${1 - z})`, { weight: 700 }); }
  }
  /** What somebody shouts, with the logo of the place the issue is in. */
  function shout(c, w, i, u, q) {
    const [text, id, about] = SHOUTS[i], pop = clamp((u - i * 0.07) / 0.22) * (1 - clamp(q * 3)); if (pop <= 0) return; const tint = way === 0 && u > SORT + about * 0.16, size = 14.5 * Math.max(k, 0.92); c.font = `600 ${size}px Inter, sans-serif`;
    const wide = phone ? 34 : c.measureText(text).width + 40, high = 32, y = w.y - 15 * k - high, x = clamp(w.x, wide / 2 + 6, W - wide / 2 - 6); c.save(); c.translate(x, y + high); c.scale(pop, pop); c.translate(0, -high); box(c, -wide / 2, 0, wide, high, tint ? HUE[about] : '#fffaf0', 11); poly(c, [[-7, high - 1], [7, high - 1], [w.x - x, high + 9]], tint ? HUE[about] : '#fffaf0'); c.drawImage(faces[id], -wide / 2 + 9, 8, 16, 16); if (!phone) words(c, text, -wide / 2 + 31, high / 2 + 0.5, size, '#2a1d24', { align: 'left' }); c.restore();
  }
  /** The musician: he only stops when there is a cork in it. */
  function trumpet(c, x, y, s, loud, t) {
    const w = 78 * s, h = w * 2, blow = loud ? Math.sin(t * 9) * 1.6 * s : 0; oval(c, x, y, 34 * s, 6 * s, 'rgba(70,30,30,.2)'); c.drawImage(player, x - w / 2, y - h, w, h); c.save(); c.translate(x + 6 * s, y - h * 0.725 + blow); c.rotate(-0.1);
    line(c, [[0, 0], [62 * s, 0]], '#e2a52b', 5 * s); c.strokeStyle = '#e2a52b'; c.lineWidth = 4 * s; c.beginPath(); c.roundRect(16 * s, 0, 34 * s, 14 * s, 7 * s); c.stroke(); for (let i = 0; i < 3; i++) line(c, [[(24 + i * 8) * s, -8 * s], [(24 + i * 8) * s, 10 * s]], '#c98a18', 3.4 * s); c.fillStyle = '#f2bd45'; c.beginPath(); c.moveTo(60 * s, -3 * s); c.quadraticCurveTo(78 * s, -4 * s, 88 * s, -17 * s); c.lineTo(88 * s, 17 * s); c.quadraticCurveTo(78 * s, 4 * s, 60 * s, 3 * s); c.fill(); if (!loud) box(c, 80 * s, -11 * s, 22 * s, 22 * s, '#c08a55', 5 * s); c.restore();
    if (loud) for (let i = 0; i < 5; i++) { const q = (t * 0.55 + i / 5) % 1, nx = x + (100 + q * 110) * s, ny = y - h * 0.76 - (q * 74 + Math.sin(q * 9 + i) * 10) * s; c.globalAlpha = 1 - q; oval(c, nx, ny, 7 * s, 5.4 * s, '#3a2130'); line(c, [[nx + 6 * s, ny], [nx + 6 * s, ny - 23 * s], [nx + 15 * s, ny - 18 * s]], '#3a2130', 2.8 * s); c.globalAlpha = 1; }
  }
  function dog(c, x, y, s, loud, t) {
    const bark = loud ? Math.max(0, Math.sin(t * 11)) : 0; c.save(); c.translate(x, y - bark * 7 * s); c.scale(s, s); oval(c, 0, bark * 7, 40, 6, 'rgba(70,30,30,.2)'); const tail = Math.sin(t * (loud ? 14 : 5)) * 9; line(c, [[-32, -34], [-50, -52 + tail]], '#6b4128', 9);
    for (const q of [-27, -15, 15, 26]) line(c, [[q, -20], [q, -2]], '#6b4128', 9); c.fillStyle = '#7d4d30'; c.beginPath(); c.roundRect(-38, -46, 72, 30, 15); c.fill(); poly(c, [[18, -44], [36, -26], [44, -62], [22, -66]], '#7d4d30'); c.save(); c.translate(36, -64); c.rotate(-0.16 - bark * 0.24); c.fillStyle = '#7d4d30'; c.beginPath(); c.roundRect(-18, -17, 34, 30, 13); c.fill(); box(c, 6, -7, 28, 11, '#8f5c3c', 6); if (bark > 0.1) { c.save(); c.translate(7, 5); c.rotate(bark * 0.5); box(c, 0, 0, 23, 7, '#8f5c3c', 4); c.restore(); poly(c, [[8, 4], [31, 3], [27, 5 + bark * 10]], '#c9434f'); } disc(c, 33, -6, 4.4, '#2a1720'); disc(c, 2, -6, 2.8, '#2a1720'); c.fillStyle = '#573320'; c.beginPath(); c.ellipse(-11, 0, 7, 14, 0.2, 0, TAU); c.fill(); if (!loud) { line(c, [[8, 8], [34, 8]], '#fffaf0', 6); for (const [a, b] of [[7, 5], [7, 11], [35, 5], [35, 11]]) disc(c, a, b, 4.4, '#fffaf0'); } c.restore(); box(c, 19, -53, 25, 6, '#e0523f', 3); c.restore();
    if (loud) for (let i = 0; i < 3; i++) { const a = -0.5 + i * 0.32; line(c, [[x + (78 + Math.cos(a) * 8) * s, y + (-66 + Math.sin(a) * 26) * s], [x + (78 + Math.cos(a) * (18 + bark * 10)) * s, y + (-66 + Math.sin(a) * 48) * s]], '#3a2130', 3 * s); }
  }
  function moped(c, x, y, s, loud, t) {
    const j = loud ? Math.sin(t * 60) * 1.3 : 0; oval(c, x, y, 58 * s, 6 * s, 'rgba(70,30,30,.2)'); c.save(); c.translate(x, y + j * s); c.scale(s, s); for (const q of [-38, 40]) { disc(c, q, -14, 14, '#2b2230'); disc(c, q, -14, 6, '#e9e2d6'); } c.fillStyle = '#5fb7a6'; c.beginPath(); c.moveTo(-60, -18); c.quadraticCurveTo(-60, -50, -34, -52); c.lineTo(-6, -50); c.quadraticCurveTo(-2, -20, 8, -16); c.lineTo(24, -16); c.lineTo(28, -70); c.lineTo(36, -72); c.quadraticCurveTo(44, -40, 40, -24); c.quadraticCurveTo(54, -30, 56, -16); c.lineTo(24, -8); c.lineTo(-20, -8); c.quadraticCurveTo(-24, -26, -38, -26); c.quadraticCurveTo(-54, -26, -54, -12); c.fill(); box(c, -48, -61, 46, 11, '#5b3226', 6); line(c, [[20, -76], [38, -74]], '#2b2230', 5); disc(c, 40, -66, 6.5, '#fff1b8'); line(c, [[-28, -9], [-64, -7]], '#8f8a94', 6); c.restore();
    if (loud) for (let i = 0; i < 5; i++) { const q = (t * 0.7 + i / 5) % 1; c.globalAlpha = (1 - q) * 0.75; disc(c, x - (68 + q * 62) * s, y - (8 + q * 30) * s, (6 + q * 13) * s, '#8b7b86'); c.globalAlpha = 1; }
  }
  const scene = {
    el, canvas, still: 8, threshold: 0.3,
    async layout(w, h, small, dpr) {
      W = w; H = h; phone = small; k = small ? 0.72 : clamp(w / 1500, 0.84, 1.06); street = H - (small ? 128 : 150 * k); const cols = small ? 3 : w > 1650 ? 8 : 6, floors = small ? 4 : 2, cell = W / cols, floorH = (street - 50 * k) / floors, a = small ? 50 : 84 * k, b = small ? 60 : 106 * k;
      const all = Array.from({ length: cols * floors }, (_, i) => ({ col: i % cols, x: (i % cols + 0.5) * cell, y: 50 * k + Math.floor(i / cols) * floorH + floorH - b - (small ? 22 : 34 * k), w: a, h: b, pot: hash(i, 2) > 0.45 })), sleepy = cols === 8 ? [2, 5, 9, 14] : []; wins = all.filter((_, i) => !sleepy.includes(i)); shut = all.filter((_, i) => sleepy.includes(i));
      faces = await logos(48 * dpr, ['github', 'linear', 'sentry', 'jira']); folk = await Promise.all(SHOUTS.map((_, i) => picture(person(somebody(i * 3 + 1)), Math.round(a * dpr), Math.round(a * 1.1 * dpr)))); player = await picture(person({ hair: 'short', tint: 5, skin: 4, cloth: '#f4f0e6', extra: 'beard' }, { full: true, arm: 'hold' }), Math.round(80 * dpr), Math.round(160 * dpr));
      back = plate(W, H, dpr, (c) => town(c, cols, cell, floors, floorH)); spots = (small ? [0.13, 0.5, 0.85] : [0.16, 0.55, 0.86]).map((q) => q * W);
    },
    frame(c, t) {
      if (!STILL && t - from > LAP) go(held ? way : 0, t); now = t; const u = STILL ? 8 : t - from, y = H - (phone ? 26 : 34 * k), s = phone ? 0.62 : k * 0.98, r = (phone ? 62 : 96) * (phone ? 1 : k), many = way === 1, over = many ? [5.2, 5.6, 6, 6.6] : QUIET, loud = (i) => u < over[i] || STILL && many;
      c.drawImage(back, 0, 0, W, H); const order = [0, 0, 0, 0]; const qs = SHOUTS.map(([, , about]) => ease((u - over[about] - 0.15 - order[about]++ * 0.13) / 0.34)); shut.forEach((w) => pane(c, w, null, 1, t)); wins.forEach((w, i) => pane(c, w, i, qs[i], t));
      trumpet(c, spots[0], y, s, loud(0), t); dog(c, spots[1], y, s, loud(1), t);
      const leadX = W * (phone ? 0.34 : 0.375), reach = [104, 74, -78].map((d) => d * s), walk = (a, b, q) => { const m = clamp(q); return [lerp(a, b, ease(m)), m > 0 && m < 1 ? Math.abs(Math.sin(q * 16)) * 5 * k : 0]; };
      if (!many) {
        WHO.forEach((id, i) => { const [x, hop] = walk(leadX + (i - 1) * 26 * k, spots[i] + (phone && i === 2 ? 0 : reach[i] + (i < 2 ? r * 0.36 : -r * 0.36)), (u - WALK) / 1.25), out = clamp((u - WALK + 0.35) / 0.3); if (out <= 0) return; const near = u > WALK + 1.2 && u < over[i] + 0.5, hx = spots[i] + reach[i] * 0.92, hy = y - [150, 62, 60][i] * s; robot(c, id, x, y + 6 * k + (1 - out) * 10 - hop, r * 0.94, faces, { legs: true, arms: near ? [[hx, hy], [hx, hy]].slice(0, 2) : null }); });
        const nod = u > HEARD && u < WALK ? Math.sin(t * 7) * 0.05 : 0; robot(c, 'claude', leadX, y + 14 * k, r * 1.12, faces, { legs: true, lean: nod, arms: [[leadX - r * 0.1, y - r * 0.24], [leadX + r * 0.24, y - r * 0.26]] }); c.save(); c.translate(leadX + r * 0.06, y - r * 0.2); c.rotate(-0.08); box(c, -r * 0.19, -r * 0.24, r * 0.38, r * 0.44, '#fffaf0', 3); box(c, -r * 0.08, -r * 0.28, r * 0.16, r * 0.08, '#8a6a4a', 2); for (let i = 0; i < 4; i++) if (u > SORT + i * 0.16) box(c, -r * 0.13, -r * (0.15 - i * 0.075), r * 0.26, r * 0.045, i === 3 ? '#cfc6b8' : HUE[i], 2); c.restore();
      } else {
        // Everybody gets one, so everybody goes.
        const seen = [0, 0, 0, 0]; SHOUTS.forEach(([, , about], i) => { const n = seen[about]++, dir = about === 2 ? -1 : 1, goal = about === 3 ? W * (phone ? 0.66 : 0.71) : spots[about] + reach[about] + dir * (r * 0.3 + n * r * (phone ? 0.3 : 0.52)), [x, hop] = walk(i % 2 ? W + 60 : -60, goal, (u - 1.1 - i * 0.09) / 1.7), sway = u > 3.4 && loud(Math.min(about, 2)) ? Math.sin(t * 8 + i) * 0.06 : 0; robot(c, CROWD[i % 6], x, y + (6 + (n % 2) * 9) * k - hop, r * 0.84, faces, { legs: true, lean: sway, arms: u > 3 ? [[x - r * 0.42, y - r * (0.5 + 0.3 * hash(i))], [x + r * 0.42, y - r * (0.5 + 0.3 * hash(i, 4))]] : null }); if (u > 3.4 && about === 0 && n > 0 && !STILL && Math.sin(t * 3 + n) > 0) words(c, '?', x, y - r * 1.08, 22 * k, '#7a2c1c', { weight: 700 }); });
      }
      moped(c, spots[2], y, s, loud(2), t); wins.forEach((w, i) => shout(c, w, i, u, qs[i]));
      const line2 = many ? 0 : u > over[3] - 0.2 && u < over[3] + 1.6 ? 2 : u > SORT - 0.2 && u < WALK + 1.5 ? 1 : 0; talk.style.opacity = line2 ? 1 : 0; if (line2) { const text = line2 === 1 ? 'Three things. Not twelve.' : 'Bin day is Thursday.'; if (talk.textContent !== text) talk.textContent = text; talk.style.transform = `translate(${(phone ? W * 0.64 : leadX).toFixed(1)}px, ${(y - r * 1.16).toFixed(1)}px) translate(-50%, -100%)`; }
    },
  };
  return run(scene);
}
