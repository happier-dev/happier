// How bold? A wardrobe has to get upstairs, and the stairs are too narrow. Careful tilts it a little, three times, and says when it is stuck. Big
// steps takes the window. Start from scratch leaves the wardrobe in the street and builds one upstairs, with one screw left over.
import { STILL, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { box, bubble, disc, keys, line, logos, poly, robot, says, tick } from './parts.js';

const WAYS = [
  { name: 'Careful', len: 7.6, say: '<b>Small steps from what you have.</b> Three tries without gain, and it stops and tells you.' },
  { name: 'Big steps', len: 7.2, say: '<b>Really different ideas first.</b> Then it tries the most promising one.' },
  { name: 'Start from scratch', len: 8.6, say: '<b>Leave it, and begin again.</b> The best version so far is kept, just in case.' },
];
export const html = `<div class="gx gx-house"><canvas aria-hidden="true"></canvas><div class="gx-f">${keys('How bold', WAYS.map((w) => w.name), 1)}${says(WAYS[1].say, WAYS.map((w) => w.say))}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-house'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span');
  let W, H, k, G, cx, small, faces, back, on = STILL ? 1 : 0, u = STILL ? 6 : 0, held = false;
  const go = (i) => { on = i; u = STILL ? WAYS[i].len - 0.6 : 0; press(buttons, i); text.innerHTML = WAYS[i].say; };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  const X = (x) => cx + x * k, Y = (y) => G + y * k, UP = -222, GOAL = -204;
  /** The wardrobe, its feet at (x, y). `built` is how much of it stands, 0 to 1. */
  const wardrobe = (c, x, y, turn = 0, built = 1) => { c.save(); c.translate(x, y); c.rotate(turn); c.scale(k, k); const part = (i) => ease(clamp(built * 5 - i)); const p = (i, px, py, w, h, hue) => { const q = part(i); if (q > 0) { c.globalAlpha = q; box(c, px, py - (1 - q) * 46, w, h, hue, 3); c.globalAlpha = 1; } };
    p(0, -48, -10, 96, 10, '#8a4f2c'); p(1, -48, -146, 96, 138, '#a8683c'); p(2, -44, -140, 42, 124, '#c98a55'); p(3, 2, -140, 42, 124, '#c98a55'); p(4, -54, -156, 108, 13, '#8a4f2c'); if (part(3) > 0.9) { disc(c, -8, -78, 3.6, '#f0d9a0'); disc(c, 8, -78, 3.6, '#f0d9a0'); } c.restore(); };
  function build(dpr) {
    back = document.createElement('canvas'); back.width = W * dpr; back.height = H * dpr; const c = back.getContext('2d'); c.scale(dpr, dpr); const night = isDark(), far = night ? '#1d1c22' : '#ebe8e2', far2 = night ? '#25242b' : '#e1ddd5', pane = night ? '#3a372f' : '#fbf9f4';
    // The street goes on to both edges.
    for (const side of [-1, 1]) for (let i = 0; i < 9; i++) { const x = cx + side * (468 + i * 168) * k, h = (220 + hash(i, side + 3) * 130) * k, w = 160 * k; if (x < -w || x > W + w) continue; box(c, x - w / 2, G - h, w, h, i % 2 ? far : far2); poly(c, [[x - w / 2 - 6 * k, G - h], [x, G - h - 54 * k], [x + w / 2 + 6 * k, G - h]], i % 2 ? far2 : far); for (let r = 0; r < 2; r++) for (let q = 0; q < 2; q++) box(c, x + (q ? 18 : -48) * k, G - h + (28 + r * 74) * k, 30 * k, 42 * k, pane, 3); }
    box(c, 0, G, W, 12 * k, night ? '#34323b' : '#cfc9be'); 
    // The house, cut open: two floors, a roof with a beam and its pulley.
    box(c, X(-330), Y(-440), 660 * k, 440 * k, '#c65f45'); poly(c, [[X(-362), Y(-436)], [X(0), Y(-566)], [X(362), Y(-436)]], '#7d3527'); box(c, X(-312), Y(-424), 624 * k, 202 * k, '#f3e3c4'); box(c, X(-312), Y(-206), 624 * k, 206 * k, '#dfe9e2'); box(c, X(-112), Y(-224), 122 * k, 20 * k, '#e9e6d2'); box(c, X(-312), Y(-222), 200 * k, 16 * k, '#9a5a3a'); box(c, X(10), Y(-222), 302 * k, 16 * k, '#9a5a3a');
    // The way in: a window upstairs that is open, a door below.
    box(c, X(-331), Y(-402), 20 * k, 178 * k, '#f3e3c4'); line(c, [[X(-332), Y(-402)], [X(-372), Y(-414)], [X(-372), Y(-236)], [X(-332), Y(-224)]], '#fff', 6 * k); box(c, X(311), Y(-132), 20 * k, 132 * k, '#dfe9e2'); line(c, [[X(-332), Y(-506)], [X(-446), Y(-506)]], '#6d4530', 13 * k); line(c, [[X(-336), Y(-446)], [X(-392), Y(-504)]], '#6d4530', 8 * k); disc(c, X(-434), Y(-494), 9 * k, night ? '#8a90a5' : '#2c2f3c');
    // Stairs, a bed, a lamp, a picture.
    for (let i = 0; i < 9; i++) { const x = 103 - i * 27, h = (i + 1) * 23.4; box(c, X(x), Y(-h), 28 * k, h * k, i % 2 ? '#b98656' : '#c4925f'); } 
    box(c, X(130), Y(-262), 170 * k, 26 * k, '#7a4a2c', 4); box(c, X(292), Y(-306), 14 * k, 84 * k, '#7a4a2c', 4); box(c, X(134), Y(-284), 156 * k, 26 * k, '#4a7fae', 9 * k); box(c, X(244), Y(-294), 44 * k, 24 * k, '#fff', 9 * k); box(c, X(182), Y(-394), 58 * k, 42 * k, '#7a4a2c', 3); box(c, X(187), Y(-389), 48 * k, 32 * k, '#8fc4d8', 2); poly(c, [[X(194), Y(-357)], [X(208), Y(-378)], [X(224), Y(-357)]], '#4b9a5f');
    c.setLineDash([7 * k, 6 * k]); c.strokeStyle = '#b06b3c'; c.lineWidth = 2.6 * k; c.strokeRect(X(GOAL - 54), Y(UP - 156), 108 * k, 155 * k); c.setLineDash([]);
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = Math.min((H - 24) / 584, small ? W / 850 : 1); G = H - 22 * k; cx = small ? W / 2 + 40 * k : W / 2; faces = await logos(46 * dpr); build(dpr); if (!STILL && !u) go(on); },
    frame(c, t, dt) {
      u += dt * (on ? 1.15 : 1.6); if (!STILL && u > WAYS[on].len) go(held ? on : (on + 1) % 3); c.drawImage(back, 0, 0, W, H); const s = 96 * k, R = (id, x, y, opts) => robot(c, id, X(x), Y(y), s, faces, { legs: true, ...opts });
      if (on === 0) {
        // Up the stairs, and against the ceiling. A little to the left, a little to the right.
        const q = ease(u / 1.4), n = clamp((u - 1.6) / 1.3, 0, 2.999), i = Math.floor(n), b = u > 1.6 && u < 5.5 ? Math.sin((n % 1) * Math.PI) : 0, x = lerp(214, 74, q) - b * (3 + i * 2), y = lerp(0, -47, ease((q - 0.55) / 0.45)) - b * 2, turn = b * [0.13, -0.1, 0.18][i], tired = u > 5.6;
        wardrobe(c, X(x), Y(y), turn); R('codex', lerp(300, 168, q), 0, { lean: tired ? 0 : -0.12, rest: tired ? 0.4 : 0, arms: tired ? null : [[X(x + 50), Y(y - 60)], [X(x + 52), Y(y - 34)]] }); if (b > 0.75) for (const d of [-26, 0, 26]) line(c, [[X(x + d), Y(-216)], [X(x + d * 1.5), Y(-230)]], '#e0523f', 4 * k); for (let d = 0; d < 3; d++) if (u > 1.6 + (d + 1) * 1.3) disc(c, X(-240 + d * 30), Y(-150), 10 * k, '#e0523f'); else { c.strokeStyle = '#9aa49c'; c.lineWidth = 2.4 * k; c.beginPath(); c.arc(X(-240 + d * 30), Y(-150), 9 * k, 0, 7); c.stroke(); }
        R('claude', 62, UP, { arms: [[X(30), Y(UP - 50)], [X(96), Y(UP - (tired ? 30 : 92))]] }); bubble(c, 'A bit to the left!', X(66), Y(UP - 108), 19 * k * (small ? 1.5 : 1), ease((u - 1.5) / 0.3) * (1 - ease((u - 5.4) / 0.2))); bubble(c, 'It doesn’t fit.', X(66), Y(UP - 108), 19 * k * (small ? 1.5 : 1), ease((u - 5.8) / 0.3));
      } else if (on === 1) {
        // Out to the street, up on the rope, and in through the window.
        const up = ease((u - 0.8) / 2.6), into = ease((u - 3.5) / 1.5), sway = Math.sin(u * 2.4) * 0.07 * (up > 0 && into < 1 ? 1 : 0), x = lerp(-434, GOAL, into), y = lerp(0, UP - 26, up) + 26 * ease((u - 4.8) / 0.4);
        const rope = isDark() ? '#e8d9b0' : '#9a7a44'; line(c, [[X(-434), Y(-494)], [X(x), Y(y - 156)]], rope, 3.4 * k); line(c, [[X(-434), Y(-494)], [X(-500), Y(-70)]], rope, 3.4 * k); wardrobe(c, X(x), Y(y), sway); const pull = up > 0 && up < 1 ? Math.sin(u * 9) * 12 : 0; R('codex', -526, 0, { lean: up > 0 && up < 1 ? -0.12 : 0, arms: [[X(-506), Y(-46 + pull)], [X(-501), Y(-72 + pull)]] }); R('claude', 56, UP, { arms: u > 5 ? [[X(26), Y(UP - 98)], [X(86), Y(UP - 98)]] : up > 0.7 ? [[X(12), Y(UP - 56)], [X(84), Y(UP - 30)]] : null }); if (u > 5.2) tick(c, X(GOAL), Y(UP - 178), 14 * k);
      } else {
        // Three flat boxes fit easily. Then it grows out of them, upstairs.
        const flat = (x, y, turn) => { c.save(); c.translate(x, y); c.rotate(turn); box(c, -58 * k, -9 * k, 116 * k, 18 * k, '#d8b07a', 3); box(c, -14 * k, -9 * k, 28 * k, 18 * k, '#c0935a'); c.restore(); };
        for (let i = 0; i < 3; i++) { const q = clamp((u - i * 0.62) / 1.9), a = clamp(q / 0.72), b = clamp((q - 0.72) / 0.28), px = b > 0 ? lerp(-118, -150, b) : lerp(330, -118, a), py = b > 0 ? UP : lerp(0, UP, clamp((a - 0.45) / 0.55)); if (q < 1 && u > i * 0.62) { flat(X(px), Y(py - 106), -0.05); R(['claude', 'antigravity', 'codex'][i], px, py, { arms: [[X(px - 30), Y(py - 98)], [X(px + 30), Y(py - 98)]] }); } else if (u < 3.6 + i * 0.5 && q >= 1) flat(X(GOAL), Y(UP - 11 - i * 19), 0); }
        const made = clamp((u - 3.5) / 2.2); if (made > 0) wardrobe(c, X(GOAL), Y(UP), 0, made); if (u > 3.1) R('claude', -128, UP, { arms: made < 1 ? [[X(-162), Y(UP - 60 + Math.sin(u * 22) * 9)], [X(-98), Y(UP - 40)]] : [[X(-148), Y(UP - 24)], [X(-110), Y(UP - 24)]] }); if (made >= 1) { tick(c, X(GOAL), Y(UP - 178), 14 * k); line(c, [[X(-98), Y(UP - 3)], [X(-84), Y(UP - 3)]], '#59607a', 4 * k); line(c, [[X(-98), Y(UP - 8)], [X(-98), Y(UP + 1)]], '#59607a', 4 * k); } wardrobe(c, X(-434), Y(0)); bubble(c, 'One screw left …', X(-122), Y(UP - 106), 18 * k * (small ? 1.5 : 1), ease((u - 6.2) / 0.3));
      }
    },
  };
  return run(scene);
}
