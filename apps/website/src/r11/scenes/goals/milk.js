// "Get some milk." Everybody brings some: one a thimble, one the cow, one the tanker. "2 litres, under three euros, before eight" brings two litres.
// A wish leaves room, a number doesn't, and each number says where it is read: on the label, on the receipt, on the clock.
import { STILL, TAU, clamp, ease, hash, isDark, lerp, press, run, set } from '../scene.js';
import { box, disc, figure, keys, line, logos, mind, oval, poly, robot, says, sheet, sign, spoken } from './parts.js';

const SAY = ['<b>“Get some milk.”</b> They all did. Nobody did anything wrong.', '<b>“2 litres, under €3, before 8.”</b> Now there’s only one way to be right.'];
const IDS = ['opencode', 'claude', 'codex'], LOOP = 6.4;
export const html = `<div class="gx gx-milk"><canvas aria-hidden="true"></canvas>${sign('What you asked for', [['2 litres', 'on the label', 'ok'], ['Under €3', 'on the receipt', 'ok'], ['Before 8:00', 'on the clock', 'ok']])}<div class="gx-f">${keys('What you ask for', ['“Get some milk.”', '“2 litres, under €3, before 8.”'], 1)}${says(SAY[1], SAY)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-milk'), canvas = el.querySelector('canvas'), card = el.querySelector('.gx-sign'), lines = [...card.querySelectorAll('li')], buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span');
  const READ = [['How much?', 'didn’t say'], ['For how much?', 'didn’t say'], ['By when?', 'didn’t say']], EXACT = [['2 litres', 'on the label'], ['Under €3', 'on the receipt'], ['Before 8:00', 'on the clock']];
  let W, H, k, G, small, faces, you, back, exact = STILL ? 1 : 0, u = STILL ? 5 : 0, held = false;
  const show = () => { press(buttons, exact); text.innerHTML = SAY[exact]; lines.forEach((li, i) => { const [a, b] = (exact ? EXACT : READ)[i]; set(li.querySelector('span'), a); set(li.querySelector('em'), b); mind(li, ''); }); };
  const go = (i) => { exact = i; u = STILL ? 5 : 0; show(); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });

  function paint(dpr) {
    const night = isDark(); let c; [back, c] = sheet(W, H, dpr); const hill = night ? ['#1d3b33', '#24483d'] : ['#d6ead0', '#c0dfb8'], road = night ? '#3a3a44' : '#e3ddd2';
    // Morning in a street: hedges and little houses to both edges, a path, and your front door.
    c.fillStyle = hill[0]; for (let i = 0; i < W / 150 + 1; i++) { const x = i * 150 + hash(i, 2) * 40; if (Math.abs(x - doorX()) < 190 * k) continue; const h = (96 + hash(i, 4) * 50) * k, w = 104 * k; box(c, x, G - 26 * k - h, w, h, hill[0]); poly(c, [[x - 10 * k, G - 26 * k - h], [x + w / 2, G - 26 * k - h - 46 * k], [x + w + 10 * k, G - 26 * k - h]], hill[0]); }
    c.fillStyle = hill[1]; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 30; x += 30) c.lineTo(x, G - (38 + Math.abs(Math.sin(x / 34)) * 13) * k); c.lineTo(W, H); c.fill(); c.fillStyle = road; c.fillRect(0, G - 6 * k, W, H);
    const x = doorX(), w = 268 * k, h = 300 * k; box(c, x - w / 2, G - h, w, h, night ? '#8a4b3a' : '#e9a184'); poly(c, [[x - w / 2 - 22 * k, G - h + 2], [x, G - h - 96 * k], [x + w / 2 + 22 * k, G - h + 2]], night ? '#4d2a24' : '#9c4f3b'); for (let r = 0; r < 6; r++) for (let q = 0; q < 5; q++) if (hash(r, q) > 0.62) box(c, x - w / 2 + (14 + q * 50) * k, G - h + (26 + r * 44) * k, 30 * k, 9 * k, 'rgba(255,255,255,.14)', 2);
    box(c, x - 58 * k, G - 212 * k, 116 * k, 212 * k, night ? '#3b2019' : '#7a3b2b', [10 * k, 10 * k, 0, 0]); box(c, x - 49 * k, G - 203 * k, 98 * k, 203 * k, '#ffdf9e', [6 * k, 6 * k, 0, 0]); box(c, x - 74 * k, G - 4 * k, 148 * k, 12 * k, night ? '#6b6a75' : '#c9c1b3', 3);
    // The clock over the door.
    disc(c, x, G - 252 * k, 27 * k, '#fff'); c.strokeStyle = night ? '#3b2019' : '#7a3b2b'; c.lineWidth = 4 * k; c.beginPath(); c.arc(x, G - 252 * k, 27 * k, 0, TAU); c.stroke(); for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; line(c, [[x + Math.cos(a) * 21 * k, G - 252 * k + Math.sin(a) * 21 * k], [x + Math.cos(a) * 23 * k, G - 252 * k + Math.sin(a) * 23 * k]], '#59607a', 2 * k); }
  }
  const doorX = () => (small ? W - 92 * k : Math.min(W - 230 * k, W / 2 + 390 * k));
  const cow = (c, x, y, t) => { c.save(); c.translate(x, y); c.scale(k * 1.12, k * 1.12); const step = Math.sin(t * 7) * 5; for (const [lx, d] of [[-46, 1], [-30, -1], [30, 1], [46, -1]]) line(c, [[lx, -40], [lx + step * d, -4]], '#efe7da', 11); oval(c, 0, -62, 66, 33, '#fbf6ec'); oval(c, -26, -72, 19, 13, '#3b3038'); oval(c, 22, -55, 16, 11, '#3b3038'); oval(c, 4, -86, 10, 6, '#3b3038'); oval(c, -14, -33, 15, 9, '#f2a9b4'); line(c, [[-66, -70], [-80, -48 + Math.sin(t * 3) * 7]], '#efe7da', 4); c.translate(72, -82 + Math.sin(t * 2.4) * 3); for (const d of [-1, 1]) { line(c, [[d * 9, -18], [d * 16, -30]], '#e8cf9a', 5); oval(c, d * 23, -9, 11, 6, '#3b3038'); } oval(c, 0, 0, 18, 22, '#fbf6ec'); oval(c, 1, 14, 16, 10, '#f2a9b4'); for (const d of [-1, 1]) { disc(c, d * 7, -5, 3, '#1f1a1e'); disc(c, 1 + d * 5, 14, 2, '#a85a68'); } c.restore(); };
  const tanker = (c, x, y) => { c.save(); c.translate(x, y); c.scale(k, k); box(c, -152, -96, 186, 70, '#eef1f6', 34); for (const d of [-104, -58, -12]) box(c, d - 2, -96, 4, 70, '#c5ccda'); box(c, -160, -28, 254, 12, '#59607a', 3); box(c, 42, -92, 58, 68, '#2f66c4', [12, 20, 4, 4]); box(c, 66, -82, 28, 26, '#cfe5ff', [4, 12, 2, 2]); c.fillStyle = '#2f66c4'; c.font = '700 27px Inter, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('MILK', -58, -60); for (const wx of [-124, -88, 72]) { disc(c, wx, -14, 17, '#23253a'); disc(c, wx, -14, 7, '#9aa3ba'); } c.restore(); };
  const bottle = (c, x, y) => { c.save(); c.translate(x, y); c.scale(k, k); box(c, -15.5, -45.5, 31, 49, '#9fb4d6', 7); box(c, -14, -44, 28, 46, '#fff', 6); box(c, -7, -55, 14, 12, '#2f66c4', 3); box(c, -14, -30, 28, 19, '#2f66c4'); c.fillStyle = '#fff'; c.font = '700 13px Inter, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('2 l', 0, -20); c.restore(); };
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? 0.78 : clamp(W / 1450, 0.82, 1.08); G = H - 34 * k; [faces, you] = await Promise.all([logos(46 * dpr), figure('jonas', 92 * k * dpr, { full: true, arm: 'hold' })]); paint(dpr); show(); },
    frame(c, t, dt) {
      if (!STILL) { u += dt; if (u > LOOP) go(held ? exact : exact ? 0 : 1); } c.drawImage(back, 0, 0, W, H); const dx = doorX(), s = 96 * k, cy = G - 252 * k, hand = (a, l, w) => line(c, [[dx, cy], [dx + Math.sin(a) * l * k, cy - Math.cos(a) * l * k]], '#2b2a3a', w * k); const mins = exact ? lerp(-14, -4, clamp(u / 3)) : lerp(-14, 26, clamp(u / LOOP)); hand(((8 + mins / 60) / 12) * TAU, 12, 4); hand((mins / 60) * TAU, 19, 2.6);
      // You, in the door, with a dry bowl of cereal.
      c.drawImage(you, dx - 46 * k, G - 184 * k, 92 * k, 184 * k); const bx = dx - 34 * k, by = G - 92 * k; oval(c, bx, by, 23 * k, 6 * k, '#c98a4b'); for (let i = 0; i < 6; i++) disc(c, bx + (i * 6.4 - 16) * k, by - (3 + hash(i) * 3) * k, 3.6 * k, i % 2 ? '#eab04a' : '#d8803a'); c.fillStyle = '#4a7fd6'; c.beginPath(); c.moveTo(bx - 24 * k, by); c.quadraticCurveTo(bx - 18 * k, by + 26 * k, bx, by + 26 * k); c.quadraticCurveTo(bx + 18 * k, by + 26 * k, bx + 24 * k, by); c.quadraticCurveTo(bx, by + 9 * k, bx - 24 * k, by); c.fill();
      // They come up the path, the last one is the largest.
      const stops = small ? [dx - 98 * k, dx - 196 * k, dx - 340 * k] : exact ? [dx - 196 * k, dx - 306 * k, dx - 416 * k] : [dx - 196 * k, dx - 322 * k, dx - 700 * k];
      for (let i = 2; i >= 0; i--) { const q = STILL ? 1 : ease(clamp((u + 0.5 - i * 0.55) / 1.25)), x = lerp(stops[i] - (small ? 300 : 460) * k, stops[i], q), move = q > 0 && q < 1, y = G + 2 * k - (move ? Math.abs(Math.sin(t * 14 + i)) * 6 * k : 0), id = IDS[i];
        if (exact) { robot(c, id, x, y, s, faces, { legs: true, arms: [[x - 28 * k, y - 40 * k], [x + 40 * k, y - 58 * k]] }); bottle(c, x + 42 * k, y - 44 * k); if (q >= 1) mind(lines[i], 'ok'); continue; }
        if (i === 0) { robot(c, id, x, y, s, faces, { legs: true, arms: [[x - 28 * k, y - 40 * k], [x + 42 * k, y - 66 * k]] }); box(c, x + 37 * k, y - 82 * k, 11 * k, 12 * k, '#fff', [1, 1, 4, 4]); c.strokeStyle = '#7b84a8'; c.lineWidth = 1.5; c.strokeRect(x + 37 * k, y - 82 * k, 11 * k, 12 * k); }
        if (i === 1) { cow(c, x - 126 * k, y, move ? t * 1.6 : t * 0.2); line(c, [[x - 46 * k, y - 76 * k], [x - 34 * k, y - 46 * k]], '#a8683c', 3.4 * k); robot(c, id, x, y, s, faces, { legs: true, arms: [[x - 34 * k, y - 46 * k], [x + 29 * k, y - 44 * k]] }); }
        if (i === 2) { tanker(c, x + 40 * k, y + 2 * k); robot(c, id, x + 172 * k, y, s, faces, { legs: true, arms: [[x + 144 * k, y - 40 * k], [x + 202 * k, y - 92 * k]] }); } }
      const size = (small ? 17 : 18) * k; if (exact) spoken(c, 'Thank you.', dx + 6 * k, G - 188 * k, size, STILL ? 5 : u, 2.4, 9, { side: -1 }); else { spoken(c, 'Er …', dx + 6 * k, G - 188 * k, size, u, 1.3, 2.7, { side: -1 }); spoken(c, 'I meant … for this bowl.', dx + 6 * k, G - 188 * k, size, u, 2.9, 9, { side: -1 }); }
    },
  };
  return run(scene);
}
