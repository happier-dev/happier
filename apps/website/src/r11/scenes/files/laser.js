// The cat and the red dot. An agent in its armchair holds the pointer: wherever it edits, there is the dot, from line to line and from file to file,
// and the cat (your tab) is there as well. Look at something else and the cat sits down and lets it go on; call it, and it runs to where the dot is
// now. On the small table stands a full glass, right at the edge: what you haven't saved. This cat never touches it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { box, disc, line, logos, oval, plate, poly, robot, words } from '../providers/parts.js';

const FILES = [{ name: 'Cakes.tsx', tag: 'TSX', hue: '#3178c6', rows: [[0, 58], [1, 78], [1, 44], [2, 66], [1, 52], [0, 26]] }, { name: 'menu.md', tag: 'MD', hue: '#6d6d72', yours: true, rows: [[0, 40], [0, 84], [0, 70], [0, 88], [0, 34]] }, { name: 'prices.css', tag: 'CSS', hue: '#7a4fc9', rows: [[0, 36], [1, 60], [1, 52], [1, 66], [0, 10], [0, 44]] }, { name: 'opening.ts', tag: 'TS', hue: '#3178c6', rows: [[0, 64], [1, 48], [1, 58], [1, 42], [1, 62], [0, 12]] }];
/** What the agent writes: file, line, and the new line. */
const EDITS = [[0, 2, '<h1>Cakes</h1>'], [0, 4, 'sold={cake.left < 1}'], [2, 1, 'color: #7a3b12;'], [2, 3, 'font-weight: 600;'], [3, 4, 'sunday: closed,'], [3, 1, 'monday: [7, 18],'], [0, 3, 'price={cake.price}']];
const SAY = ['<b>Tracking.</b> Each edit is in front of you, whatever file it is in.', '<b>Paused,</b> because you looked at something else. The agent goes on.'], GO = ['Look at something else', 'Resume'], STAY = 1.75;

export const html = `<div class="lz"><canvas aria-hidden="true"></canvas><button type="button" class="fl-go ed-reserve"><span>${GO[0]}</span>${reserveHTML(GO)}</button><p class="fl-say ed-reserve"><span aria-live="polite">${SAY[0]}</span>${reserveHTML(SAY)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.lz'), canvas = el.querySelector('canvas'), button = el.querySelector('button'), label = button.querySelector('span'), say = el.querySelector('.fl-say span');
  let W, H, k, phone, back, faces, floor, cards, table, chair, step = 0, since = STILL ? 1 : 0, cam = 0, paused = false, held = false, tale = 0, cat, dot;
  const lineAt = (f, r) => [cards[f].x + 24 * k, cards[f].y + (74 + r * 30) * k], written = () => { const m = {}; for (let i = Math.max(0, step - 5); i <= step; i++) { const [f, r, s] = EDITS[i % EDITS.length]; if (i < step || since > 0.32) m[`${f}/${r}`] = [s, i === step ? ease((since - 0.32) / 0.26) : 1, i === step]; } return m; };
  function pause(on, file) { paused = on; label.textContent = GO[+on]; if (say.innerHTML !== SAY[+on]) say.innerHTML = SAY[+on]; if (on) cat.goal = (file ?? 1) === 1 ? cards[1].x + 0.74 * cards[0].w : cards[file].x + 0.5 * cards[0].w; }
  button.onclick = () => { held = true; tale = 0; pause(!paused); scene.redraw(); };
  canvas.onclick = (e) => { const r = canvas.getBoundingClientRect(), x = e.clientX - r.left + cam, y = e.clientY - r.top, i = cards.findIndex((c) => x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h); if (i < 0) return; held = true; tale = 0; pause(true, i); scene.redraw(); };

  /** The room, once: wall, floor, a rug, a window. */
  function room(c, wide) {
    const night = isDark(); box(c, 0, 0, wide, H, night ? '#263a55' : '#bcd4e8'); for (let x = 0; x < wide; x += 46 * k) box(c, x, 0, 23 * k, floor, night ? 'rgba(255,255,255,.022)' : 'rgba(255,255,255,.16)'); box(c, 0, floor - 14 * k, wide, 14 * k, night ? '#3b526f' : '#f3f7fb'); box(c, 0, floor, wide, H - floor, night ? '#5b4030' : '#cf9c6a'); for (let r = 0; r < 4; r++) { box(c, 0, floor + (r * 27 + 25) * k, wide, 2, 'rgba(60,25,10,.18)'); for (let x = hash(r) * 200; x < wide; x += 260 * k) box(c, x, floor + (r * 27) * k, 2, 25 * k, 'rgba(60,25,10,.18)'); }
    oval(c, wide * 0.56, floor + 56 * k, wide * 0.37, 32 * k, night ? '#7c3f4a' : '#d96a5f'); oval(c, wide * 0.56, floor + 56 * k, wide * 0.35, 27 * k, night ? '#8d4d57' : '#e88474');
  }
  function sheet(c, f, i, marks) {
    const { x, y, w, h } = cards[i], night = isDark(), ink = night ? '#edeae4' : '#1b1a19', soft = night ? 'rgba(255,255,255,.17)' : 'rgba(30,25,20,.15)'; box(c, x + 5 * k, y + 9 * k, w, h, 'rgba(20,30,50,.2)', 10 * k); box(c, x, y, w, h, night ? '#1b1919' : '#ffffff', 10 * k); box(c, x, y, w, 42 * k, night ? '#2b2929' : '#f0f0f0', [10 * k, 10 * k, 0, 0]); c.font = `700 ${8.5 * k}px Inter`; box(c, x + 13 * k, y + 12 * k, 27 * k, 18 * k, f.hue, 4); words(c, f.tag, x + 26.5 * k, y + 21.5 * k, 8.6 * k, '#fff', { weight: 700 }); words(c, f.name, x + 49 * k, y + 21.5 * k, 15.5 * k, ink, { align: 'left', weight: 600 }); if (f.yours) { words(c, 'not saved', x + w - 14 * k, y + 21.5 * k, 13 * k, night ? '#ffc46b' : '#96580a', { align: 'right', weight: 500 }); }
    f.rows.forEach(([ind, wide], r) => { const yy = y + (74 + r * 30) * k, xx = x + (20 + ind * 20) * k, m = marks[`${i}/${r}`]; if (m) { const [text, q, hot] = m; if (hot) box(c, x + 6 * k, yy - 15 * k, w - 12 * k, 30 * k, night ? 'rgba(70,170,95,.26)' : 'rgba(60,170,90,.2)', 5); c.save(); c.beginPath(); c.rect(x, yy - 16 * k, (w) * q, 32 * k); c.clip(); words(c, text, xx, yy, 14.5 * k, ink, { align: 'left', weight: 500, font: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace' }); c.restore(); } else { const total = (w - 44 * k) * (wide / 100); box(c, xx, yy - 4 * k, total * 0.4, 8 * k, f.yours ? soft : ['#d78cc9', '#7eaeea', '#e2b264'][(r + i) % 3] + '88', 4); box(c, xx + total * 0.46, yy - 4 * k, total * 0.54, 8 * k, soft, 4); } });
  }
  const GOLD = '#ee9640', DEEP = '#cf7426', PALE = '#fff0dc';
  const ears = (c, s) => { for (const d of [-1, 1]) { poly(c, [[d * 9 * s, -18 * s], [d * 27 * s, -36 * s], [d * 28 * s, -6 * s]], GOLD); poly(c, [[d * 15 * s, -20 * s], [d * 24 * s, -29 * s], [d * 24 * s, -12 * s]], '#f6b9a0'); } };
  /** From behind, as long as it has to be, both paws on the wall beside the dot. */
  function reach(c, x, y, top, s, t, px) {
    const long = Math.max(110 * s, y - top), bend = clamp(px - x, -30 * s, 30 * s), hx = x + bend * 0.7, hy = y - long + 66 * s; oval(c, x, y + 2, 44 * s, 7 * s, 'rgba(50,20,10,.25)'); c.strokeStyle = DEEP; c.lineCap = 'round'; c.lineWidth = 13 * s; c.beginPath(); c.moveTo(x + 18 * s, y - 14 * s); c.bezierCurveTo(x + 70 * s, y - 2 * s, x + 66 * s, y - 40 * s, x + (86 + Math.sin(t * 5) * 12) * s, y - 62 * s); c.stroke();
    for (const d of [-1, 1]) { const tap = Math.max(0, Math.sin(t * 9 + d)) * 8 * s; line(c, [[hx + d * 15 * s, hy + 30 * s], [px + d * 25 * s, top + 10 * s - tap]], GOLD, 17 * s); disc(c, px + d * 25 * s, top + 7 * s - tap, 10 * s, PALE); oval(c, x + d * 21 * s, y - 5 * s, 17 * s, 9 * s, PALE); }
    c.fillStyle = GOLD; c.beginPath(); c.moveTo(x - 34 * s, y - 8 * s); c.bezierCurveTo(x - 46 * s, y - 60 * s, hx - 27 * s, hy + 70 * s, hx - 22 * s, hy + 12 * s); c.lineTo(hx + 22 * s, hy + 12 * s); c.bezierCurveTo(hx + 27 * s, hy + 70 * s, x + 46 * s, y - 60 * s, x + 34 * s, y - 8 * s); c.fill(); for (let i = 1, n = Math.floor((long - 80 * s) / (24 * s)); i <= n; i++) { const q = i / (n + 1), sx = lerp(x, hx, q), sy = lerp(y - 12 * s, hy + 18 * s, q); c.strokeStyle = DEEP; c.lineWidth = 6 * s; c.beginPath(); c.moveTo(sx - 14 * s, sy); c.quadraticCurveTo(sx, sy - 8 * s, sx + 14 * s, sy); c.stroke(); }
    c.save(); c.translate(hx, hy); disc(c, 0, 0, 28 * s, GOLD); ears(c, s); for (const d of [-9, 0, 9]) line(c, [[d * s, -25 * s], [d * s, -12 * s]], DEEP, 4.6 * s); c.restore();
  }
  /** From the side, on its way. */
  function dash(c, x, y, s, dir, g, up) {
    oval(c, x, y + 2, 58 * s, 7 * s, `rgba(50,20,10,${0.25 - Math.min(0.15, up * 0.0016)})`); c.save(); c.translate(x, y - up); c.scale(dir * s, s); c.rotate(up > 6 ? Math.cos(Math.min(1, up / 90) * 3) * -0.14 : 0); c.lineCap = 'round'; c.strokeStyle = DEEP; c.lineWidth = 12; c.beginPath(); c.moveTo(-46, -46); c.bezierCurveTo(-72, -52, -76, -78, -98, -76 + Math.sin(g) * 7); c.stroke();
    const a = Math.sin(g); for (const [hx, m, far] of [[34, a, 1], [-34, -a, 1], [40, a * 0.8 + 0.2, 0], [-40, -a * 0.8 - 0.2, 0]]) { line(c, [[hx, -34], [hx + m * 30, -8 - Math.max(0, Math.cos(g + hx)) * 7]], far ? DEEP : GOLD, 13); disc(c, hx + m * 32, -6 - Math.max(0, Math.cos(g + hx)) * 7, 7.4, PALE); }
    c.fillStyle = GOLD; c.beginPath(); c.roundRect(-52, -62, 102, 37, 19); c.fill(); for (const q of [-30, -14, 2, 18]) line(c, [[q, -61], [q - 4, -47]], DEEP, 6); c.save(); c.translate(58, -66); disc(c, 0, 0, 24, GOLD); for (const d of [-1, 0.5]) { poly(c, [[d * 9 - 7, -16], [d * 15, -38], [d * 9 + 12, -17]], GOLD); } oval(c, 13, 8, 12, 9, PALE); disc(c, 23, 3, 3.4, '#c4574c'); disc(c, 9, -4, 4.4, '#241a14'); disc(c, 10.4, -5.4, 1.4, '#fff'); line(c, [[17, 9], [36, 6]], 'rgba(255,255,255,.85)', 1.6); line(c, [[17, 11], [35, 14]], 'rgba(255,255,255,.85)', 1.6); c.restore(); c.restore();
  }
  /** Sitting there, looking at you. */
  function sit(c, x, y, s, t) {
    const blink = t % 3.4 < 0.14, nod = Math.sin(t * 1.4) * 1.5 * s; oval(c, x, y + 2, 50 * s, 7 * s, 'rgba(50,20,10,.25)'); c.strokeStyle = DEEP; c.lineCap = 'round'; c.lineWidth = 13 * s; c.beginPath(); c.moveTo(x + 24 * s, y - 9 * s); c.quadraticCurveTo(x + 66 * s, y - 4 * s, x + (62 + Math.sin(t * 2) * 7) * s, y - 32 * s); c.stroke(); c.fillStyle = GOLD; c.beginPath(); c.moveTo(x - 38 * s, y - 6 * s); c.bezierCurveTo(x - 44 * s, y - 60 * s, x - 22 * s, y - 84 * s, x, y - 84 * s); c.bezierCurveTo(x + 22 * s, y - 84 * s, x + 44 * s, y - 60 * s, x + 38 * s, y - 6 * s); c.fill(); oval(c, x, y - 40 * s, 17 * s, 26 * s, PALE); for (const d of [-1, 1]) oval(c, x + d * 13 * s, y - 6 * s, 13 * s, 8 * s, PALE);
    c.save(); c.translate(x, y - 98 * s + nod); ears(c, s); oval(c, 0, 0, 34 * s, 28 * s, GOLD); for (const d of [-9, 0, 9]) line(c, [[d * s, -25 * s], [d * s, -14 * s]], DEEP, 4.6 * s); oval(c, 0, 11 * s, 16 * s, 11 * s, PALE); for (const d of [-1, 1]) { if (blink) line(c, [[d * 14 * s - 6 * s, -2 * s], [d * 14 * s + 6 * s, -2 * s]], '#241a14', 2.6 * s); else { disc(c, d * 14 * s, -2 * s, 7 * s, '#d9e86b'); oval(c, d * 14 * s, -2 * s, 2.6 * s, 6.4 * s, '#241a14'); } for (const g of [5, 11]) line(c, [[d * 16 * s, g * s], [d * 42 * s, (g * 1.7 - 5) * s]], 'rgba(255,255,255,.8)', 1.7 * s); } poly(c, [[-4.5 * s, 5 * s], [4.5 * s, 5 * s], [0, 10 * s]], '#c4574c'); line(c, [[-6 * s, 14 * s], [0, 11.5 * s], [6 * s, 14 * s]], '#8a4a30', 2 * s); c.restore();
  }
  const scene = {
    el, canvas, still: 1.2, threshold: 0.35,
    async layout(w, h, small, dpr) {
      W = w; H = h; phone = small; k = small ? 0.86 : clamp(w / 1440, 0.8, 1.14); floor = H - (small ? 92 : 98 * k); const cw = 268 * k, gap = (small ? 34 : 38) * k, left = small ? 190 : (w - 4 * cw - 3 * gap) / 2 + 74 * k; cards = FILES.map((_, i) => ({ x: left + i * (cw + gap), y: 34 * k + (i % 2) * 12 * k, w: cw, h: (i === 1 ? 236 : 262) * k })); chair = small ? 86 : Math.max(74 * k, left - 122 * k); table = cards[1].x + cw * 0.36; const wide = small ? cards[3].x + cw + 40 : w;
      faces = await logos(64 * dpr); back = plate(wide, H, dpr, (c) => room(c, wide)); const [fx, fy] = lineAt(...EDITS[step % EDITS.length]); cat ??= { x: 0, goal: 0, dir: 1, g: 0 }; cat.x = cat.goal = fx + 70 * k; dot ??= [fx, fy]; if (STILL) dot = [fx + 90 * k, fy];
    },
    frame(c, t, dt) {
      if (!STILL) { since += dt; if (since > STAY) { since = 0; step++; } tale += dt; if (!held) { if (!paused && tale > 8.2) { tale = 0; pause(true); } else if (paused && tale > 3.8) { tale = 0; pause(false); } } }
      const [f, r, text] = EDITS[step % EDITS.length], [lx, ly] = lineAt(f, r), run2 = ease((since - 0.3) / 0.5), goal = [lx + (30 + run2 * Math.min(170, text.length * 9) + Math.sin(t * 6) * 5) * k, ly + Math.sin(t * 8.3) * 3 * k]; if (!STILL) dot = dot.map((v, i) => lerp(v, goal[i], clamp(dt * 11)));
      if (!paused) cat.goal = lx + 100 * k; const gap = cat.goal - cat.x, v = 780 * k * dt, moving = Math.abs(gap) > 26 * k && !STILL; if (moving) { cat.dir = Math.sign(gap); cat.x += clamp(gap, -v, v); cat.g += dt * 19; } else if (!STILL) cat.x += gap * clamp(dt * 7);
      const want = phone ? clamp(cat.x - W * 0.5, 0, cards[3].x + cards[3].w + 40 - W) : 0; cam = STILL ? want : lerp(cam, want, clamp(dt * 5)); c.save(); c.translate(-cam, 0); c.drawImage(back, 0, 0, phone ? cards[3].x + cards[3].w + 40 : W, H); const marks = written(); FILES.forEach((file, i) => sheet(c, file, i, marks));
      // The agent in its chair, the beam and the dot.
      const y = floor + 40 * k, s = 124 * k, hand = [chair + 56 * k, floor - 66 * k]; line(c, [hand, dot], 'rgba(255,60,60,.3)', 2.4 * k); box(c, chair - 74 * k, floor - 118 * k, 148 * k, 150 * k, '#2f6f6a', 30 * k); robot(c, 'claude', chair, floor + 8 * k, s, faces, { arms: [[chair - 42 * k, floor - 30 * k], hand] }); box(c, chair - 88 * k, floor - 52 * k, 34 * k, 92 * k, '#3b8580', 15 * k); box(c, chair + 54 * k, floor - 42 * k, 34 * k, 82 * k, '#3b8580', 15 * k); box(c, chair - 66 * k, floor + 4 * k, 132 * k, 34 * k, '#347a75', 10 * k); c.save(); c.translate(...hand); c.rotate(Math.atan2(dot[1] - hand[1], dot[0] - hand[0])); box(c, -5 * k, -4 * k, 26 * k, 8 * k, '#23252c', 3); c.restore();
      const cs = 1.12 * k, near = Math.abs(cat.x - table), up = moving ? Math.max(0, 1 - (near / (118 * k)) ** 2) * 118 * k : 0;
      if (moving) dash(c, cat.x, y, cs, cat.dir, cat.g, up); else if (paused) sit(c, cat.x, y, cs * 1.05, t); else reach(c, cat.x, y, dot[1] + 12 * k, cs, t, dot[0]);
      disc(c, dot[0], dot[1], 13 * k, 'rgba(255,50,50,.28)'); disc(c, dot[0], dot[1], 6.4 * k, '#ff2f35'); disc(c, dot[0] - 1.6 * k, dot[1] - 1.6 * k, 2.2 * k, '#ffd9d6');
      // The glass at the edge of the small table: it trembles and stays.
      const ty = floor + 58 * k, shake = moving && near < 150 * k ? Math.sin(t * 42) * 1.6 * k : 0, gx = table + 26 * k + shake; for (const d of [-26, 26]) line(c, [[table + d * k, ty - 52 * k], [table + d * 1.2 * k, ty]], '#7d5230', 6 * k); box(c, table - 40 * k, ty - 60 * k, 80 * k, 10 * k, '#a56f42', 4); box(c, gx - 13 * k, ty - 97 * k, 26 * k, 37 * k, isDark() ? 'rgba(220,240,255,.35)' : 'rgba(255,255,255,.75)', [2, 2, 5, 5]); poly(c, [[gx - 11 * k, ty - 90 * k - shake * 2], [gx + 11 * k, ty - 90 * k + shake * 2], [gx + 10 * k, ty - 62 * k], [gx - 10 * k, ty - 62 * k]], '#4fa3dc'); c.restore();
    },
  };
  return run(scene);
}
