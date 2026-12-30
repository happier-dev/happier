// The pencil marks on the door frame. Who measures himself stands on tiptoe. Somebody else holds the book: flat on the head, heels down. And when
// two marks are closer than the pencil is thick, nobody claims anything.
import { STILL, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { box, bubble, disc, keys, line, logos, poly, robot, says, tick, words } from './parts.js';

const WAYS = [
  { name: 'It measures itself', len: 3.8, say: '<b>“1.5 seconds!”</b> On tiptoe, and it held the pencil itself.' },
  { name: 'Somebody else does', len: 6.2, say: '<b>1.8 seconds.</b> Heels down, book flat, same place on the wall. That’s what you hear.' },
  { name: 'Too close to tell', len: 5.8, say: '<b>1.8 or 1.7?</b> The pencil is thicker than the difference. It can’t tell, and says so.' },
];
export const html = `<div class="gx gx-door"><canvas aria-hidden="true"></canvas><div class="gx-f">${keys('Who measures', WAYS.map((w) => w.name), 1)}${says(WAYS[1].say, WAYS.map((w) => w.say))}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-door'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span');
  let W, H, k, G, cx, small, faces, back, on = STILL ? 1 : 0, u = STILL ? 5 : 0, held = false;
  const go = (i) => { on = i; u = STILL ? 5 : 0; press(buttons, i); text.innerHTML = WAYS[i].say; };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  const X = (x) => cx + x * k, Y = (y) => G - y * k, TALL = 172, FX = 78;
  const mark = (c, y, s, hue = '#6b6257', show = 1, long = 24) => { if (show <= 0) return; line(c, [[X(FX - 2), Y(y)], [X(FX - 2 + long * show), Y(y)]], hue, 3 * k); c.globalAlpha = show; words(c, s, X(FX + 34), Y(y) + 1, 16 * k, hue, { align: 'left', weight: 600 }); c.globalAlpha = 1; };
  function build(dpr) {
    back = document.createElement('canvas'); back.width = W * dpr; back.height = H * dpr; const c = back.getContext('2d'); c.scale(dpr, dpr); const night = isDark(), wall = night ? '#1f1d1b' : '#f4f0e8', dado = night ? '#2a2724' : '#e8e1d4', wood = night ? '#4d453d' : '#cdbfa8', soft = night ? '#38342f' : '#dcd2c0';
    // A hallway from edge to edge: a rail of coats, boots, a few pictures.
    box(c, 0, Y(96), W, 96 * k, dado); line(c, [[0, Y(96)], [W, Y(96)]], wood, 5 * k); box(c, 0, G, W, 8 * k, wood); for (const side of [-1, 1]) for (let i = 0; i < 12; i++) { const x = cx + side * (300 + (side > 0 ? 40 : 0) + i * 92) * k; if (x < -60 || x > W + 60) continue; const n = i + (side > 0 ? 5 : 0), hue = ['#c9764f', '#5d8f5a', '#4f7fae', '#b58a35', '#9a5f86', '#3e8d8d'][Math.floor(hash(n, 4) * 6)]; disc(c, x, Y(296), 6 * k, wood); if (hash(n, 9) > 0.2) { const l = (104 + hash(n, 1) * 70) * k; c.fillStyle = hue; c.beginPath(); c.moveTo(x - 8 * k, Y(294)); c.lineTo(x + 8 * k, Y(294)); c.quadraticCurveTo(x + 32 * k, Y(278), x + 34 * k, Y(294) + l); c.lineTo(x - 34 * k, Y(294) + l); c.quadraticCurveTo(x - 32 * k, Y(278), x - 8 * k, Y(294)); c.fill(); for (const d of [-1, 1]) line(c, [[x + d * 24 * k, Y(276)], [x + d * 36 * k, Y(294) + l * 0.72]], hue, 13 * k); line(c, [[x, Y(284)], [x, Y(294) + l]], 'rgba(0,0,0,.18)', 2 * k); } if (hash(n, 6) > 0.45) for (const d of [-13, 13]) { const b = ['#d8433b', '#e8b53a', '#35466b'][n % 3]; box(c, x + d * k - 7 * k, Y(46), 14 * k, 44 * k, b, 3); box(c, x + d * k - 7 * k, Y(12), 23 * k, 12 * k, b, 5 * k); } }
    for (const side of [-1, 1]) line(c, [[side < 0 ? 0 : cx + 300 * k, Y(296)], [side < 0 ? cx - 262 * k : W, Y(296)]], soft, 7 * k);
    // The door: open onto a lit room, and its frame with every mark there ever was.
    box(c, X(-150), Y(356), 344 * k, 356 * k, night ? '#e9dcc4' : '#f1e3c8', 4); box(c, X(-128), Y(334), 200 * k, 334 * k, night ? '#c98f52' : '#ffd98f'); box(c, X(-128), Y(60), 200 * k, 60 * k, night ? '#a87240' : '#f0c67a'); line(c, [[X(-128), Y(334)], [X(-128), Y(0)]], 'rgba(80,50,20,.3)', 4 * k); line(c, [[X(72), Y(334)], [X(72), Y(0)]], 'rgba(80,50,20,.3)', 4 * k); mark(c, 50, '3.4 s'); mark(c, 82, '2.8 s'); mark(c, 107, '2.3 s'); mark(c, 131, '2.0 s');
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? Math.min(0.92, W / 400) : clamp(H / 400, 0.8, 1.12); G = H - 14 * k; cx = small ? W / 2 - 24 * k : W / 2 - 10 * k; faces = await logos(80 * dpr); build(dpr); if (!STILL && !u) go(on); },
    frame(c, t, dt) {
      u += dt; if (!STILL && u > WAYS[on].len) go(held ? on : (on + 1) % 3); c.drawImage(back, 0, 0, W, H); const x = X(-4), s = (TALL - 24) * k;
      if (on === 0) {
        // Up on its toes, one hand on its own head, the pencil slanting upwards.
        const up = ease((u - 0.1) / 0.45) * 26 + (u > 0.5 && u < 4.6 && !STILL ? Math.sin(u * 17) * 1.6 : 0), y = Y(up); if (up > 2) for (const d of [-14, 12]) poly(c, [[x + (d - 6) * k, y - 6 * k], [x + (d + 8) * k, y - 6 * k], [x + (d + 9) * k, G], [x + (d + 2) * k, G]], '#2c2f45'); const hy = Y(TALL - 16 + up); robot(c, 'antigravity', x, y, s, faces, { legs: true, lean: 0.03, arms: [[x - 42 * k, y - 34 * k], [x + 44 * k, hy - 12 * k]] }); line(c, [[x + 8 * k, hy + 6 * k], [X(FX + 2), hy - 20 * k]], '#f4b942', 7 * k); mark(c, 190, '1.5 s', '#c9402f', ease((u - 0.6) / 0.3)); bubble(c, 'I’m huge!', x - 6 * k, Y(TALL + 14 + up), 19 * k, ease((u - 0.8) / 0.3), { side: -1 });
      } else {
        // Heels down, somebody else with a book.
        const come = ease(u / 0.7), hx = X(lerp(-260, -176, come)), flat = ease((u - 0.8) / 0.5), top = TALL - 14, two = on === 2, by = Y(top + 9 + (1 - flat) * 46), again = two ? ease((u - 2.4) / 0.5) : 0; robot(c, 'antigravity', x, G, s, faces, { legs: true }); if (!small) robot(c, 'codex', hx, G, s * 1.06, faces, { legs: true, arms: [[hx - 42 * k, G - 50 * k], [x - 36 * k, by + 3 * k]] }); else line(c, [[0, by + 26 * k], [x - 36 * k, by + 4 * k]], '#e2ded4', 13 * k); c.save(); c.translate(x + 14 * k, by); box(c, -52 * k, -9 * k, 116 * k, 17 * k, '#8d6bd1', 3); box(c, -46 * k, -5 * k, 110 * k, 9 * k, '#fffaf0', 2); c.restore();
        mark(c, top + 1, two ? '1.8 or 1.7' : '1.8 s', two ? '#a8761c' : '#2f9e64', ease((u - 1.4) / 0.4)); if (two) mark(c, top + 5.5, '', '#a8761c', again); else if (u > 2) tick(c, X(FX + 92), Y(top + 1), 11 * k); bubble(c, two ? 'Can’t tell.' : 'Heels down!', small ? x - 6 * k : hx - 6 * k, small ? by - 14 * k : G - s * 1.12, 19 * k, two ? ease((u - 2.6) / 0.3) : ease((u - 0.7) / 0.25) * (1 - ease((u - 3.4) / 0.2)), { side: -1 });
        if (!two) { mark(c, 190, '1.5 s', '#a08c80', 1); line(c, [[X(FX + 30), Y(190)], [X(FX + 78), Y(190)]], '#a08c80', 2.4 * k); }
      }
    },
  };
  return run(scene);
}
