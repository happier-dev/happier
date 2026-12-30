// An agent jumps on a tube of toothpaste, "just a small fix", and it goes across the whole bathroom. Everybody knows that this never goes
// back in. Here it does, all of it, except what somebody is already brushing with: a mail that is out stays out.
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, lerp, run, set } from '../../scenes/scene.js';
import { box, disc, line, oval, robot, words, you } from '../../scenes/software-factory/parts.js';
import { head } from '../../scenes/markup.js';

const PASTE = '#ffffff', MINT = '#35b8a0', RED = '#ee5a4b', NAMES = ['Put it back', 'Press it again'];

export const html = ({ id, more }) => `<canvas class="sc__c" aria-hidden="true"></canvas>${head({ id, more, h2: 'It went wrong. Put it&nbsp;back.', p: 'Go back to any turn, or take back a single line. Your conversation stays as it is.' })}
  <div class="tub"><button type="button">${NAMES[0]}</button><p>What has already left, like an email or a payment, stays&nbsp;out.</p></div>`;

export function mount(el) {
  const canvas = el.querySelector('canvas'), button = el.querySelector('.tub button');
  let W, H, k, small, sink, wall, faces, who, path = [], blobs = [], nozzle, out = STILL ? 1 : 0, want = STILL ? 1 : 0, since = 0, speed = 0, landed = 0, thrown = 0, held = false;

  /** The way the paste takes: loops across the room, over the tap, and up to the nose of whoever brushes their teeth. */
  function route() {
    const x0 = nozzle[0], x1 = who.x - (small ? 34 : 62) * k, high = sink - who.top, loops = small ? 2 : clamp(Math.round((x1 - x0) / 290), 3, 5), n = 160 * loops, pts = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n, a = u * loops * TAU, open = Math.sin(Math.PI * u) ** 0.6, r = high * (0.29 + 0.1 * Math.sin(u * loops * 2.7 + 0.9)) * open * (small ? 0.58 : 1);
      pts.push([lerp(x0, x1, u) + Math.sin(a) * r, lerp(nozzle[1], who.nose, u ** 2) - high * (0.43 + 0.07 * Math.sin(u * 12)) * open + Math.cos(a) * r].map((v, j) => (j ? Math.max(v, who.top + 26 * k) : v)));
    }
    // Equal steps along it, so it leaves the tube at an even pace.
    const step = 7 * k; path = [pts[0]]; let rest = step;
    for (let i = 1; i < pts.length; i++) { let [ax, ay] = pts[i - 1]; const [bx, by] = pts[i]; let d = Math.hypot(bx - ax, by - ay); while (d >= rest) { const u = rest / d; ax = lerp(ax, bx, u); ay = lerp(ay, by, u); path.push([ax, ay]); d -= rest; rest = step; } rest -= d; }
    blobs = Array.from({ length: small ? 8 : 20 }, (_, i) => { const at = 0.12 + 0.84 * hash(i, 1), p = path[Math.floor(at * (path.length - 1))]; return { at, x: p[0] + (hash(i, 2) - 0.5) * 230 * k, y: clamp(p[1] - 30 * k + (hash(i, 3) - 0.6) * 150 * k, who.top + 14 * k, sink - 30 * k), r: (6 + 14 * hash(i, 4) ** 2) * k, drip: hash(i, 5) }; });
  }
  /** Toothpaste: white with a red and a mint stripe, laid down piece by piece, so that it crosses over itself. */
  function paste(c, n, drop) {
    const w = 36 * k, pts = path.slice(0, n + 1).map(([x, y], i) => { const u = i / path.length; return [x, Math.min(sink - w * 0.42, y + drop * (sink - y) * (0.09 + 0.07 * Math.sin(u * 17)))]; }); if (pts.length < 3) return;
    c.lineJoin = 'round'; const strip = (a, b, off, wide, hue, cap) => { c.strokeStyle = hue; c.lineWidth = wide; c.lineCap = cap; c.beginPath(); for (let i = a; i <= b; i++) { const p = pts[Math.max(0, i - 1)], q = pts[Math.min(pts.length - 1, i + 1)], d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, x = pts[i][0] - ((q[1] - p[1]) / d) * off, y = pts[i][1] + ((q[0] - p[0]) / d) * off; if (i === a) c.moveTo(x, y); else c.lineTo(x, y); } c.stroke(); };
    for (let a = 0; a < pts.length - 1; a += 5) { const b = Math.min(pts.length - 1, a + 6), end = b === pts.length - 1; strip(a && a + 1, b, 0, w + 5 * k, isDark() ? 'rgba(6,40,44,.5)' : 'rgba(20,92,98,.34)', end ? 'round' : 'butt'); strip(a, b, 0, w, PASTE, 'butt'); strip(Math.max(0, a - 1), b, w * 0.3, w * 0.13, '#d9e6ea', 'butt'); strip(Math.max(0, a - 1), b, -w * 0.2, w * 0.17, RED, 'butt'); strip(Math.max(0, a - 1), b, w * 0.06, w * 0.17, MINT, 'butt'); }
    const [x, y] = pts.at(-1), [px, py] = pts.at(-3), a = Math.atan2(y - py, x - px); c.save(); c.translate(x, y); c.rotate(a); disc(c, 0, 0, w / 2, PASTE); c.fillStyle = PASTE; c.beginPath(); c.moveTo(0, -w / 2); c.quadraticCurveTo(w * 0.6, -w * 0.5, w * 0.95, -w * 0.62); c.quadraticCurveTo(w * 0.62, w * 0.4, 0, w / 2); c.fill(); c.restore();
  }
  /** The tube on its side, its nose to the right. `full` is how much is in it; its tail goes flat first. Returns where its back is. */
  function tube(c, full, t) {
    const x = nozzle[0], y = sink, L = 330 * k, thick = (u) => (10 + 78 * Math.min(1, lerp(0.08, 1, full) + 0.75 * u * u * (1 - full * 0.5)) * Math.sin(Math.PI * 0.5 * clamp(u * 1.5 + 0.12)) + (full > 0.98 ? Math.sin(t * 2) * 0.6 : 0)) * k, back = (u) => y - thick(u);
    oval(c, x - L * 0.5, y + 5 * k, L * 0.55, 9 * k, 'rgba(8,48,52,.22)'); c.beginPath(); c.moveTo(x - L, y - 2 * k); for (let i = 0; i <= 20; i++) c.lineTo(x - L + (L - 26 * k) * (i / 20), back(i / 20)); c.quadraticCurveTo(x - 14 * k, back(1) + 6 * k, x - 14 * k, y - 58 * k); c.lineTo(x - 14 * k, y - 26 * k); c.quadraticCurveTo(x - 14 * k, y - 3 * k, x - 28 * k, y - 2 * k); c.closePath(); c.fillStyle = '#fbfaf4'; c.fill();
    c.save(); c.clip(); c.fillStyle = RED; c.beginPath(); c.moveTo(x - L, y); for (let i = 0; i <= 20; i++) c.lineTo(x - L + (L - 26 * k) * (i / 20), lerp(y, back(i / 20), 0.38)); c.lineTo(x, y); c.fill(); c.fillStyle = MINT; c.fillRect(x - 62 * k, y - 130 * k, 13 * k, 140 * k); c.fillStyle = 'rgba(255,255,255,.55)'; c.fillRect(x - 46 * k, y - 130 * k, 5 * k, 140 * k);
    c.strokeStyle = 'rgba(20,60,70,.16)'; c.lineWidth = 2 * k; for (let i = 0; i < 3 * (1 - full); i++) line(c, [[x - L * (0.8 - i * 0.16), y - 4 * k], [x - L * (0.74 - i * 0.16), back(0.25 + i * 0.16)]], 'rgba(20,60,70,.16)', 2 * k); c.restore();
    box(c, x - L - 8 * k, y - 20 * k, 20 * k, 20 * k, '#dfe5e2', 3 * k); for (let i = 0; i < 3; i++) c.fillStyle = 'rgba(20,60,70,.18)', c.fillRect(x - L - 4 * k + i * 5 * k, y - 18 * k, 1.6 * k, 16 * k);
    box(c, x - 16 * k, y - 60 * k, 20 * k, 36 * k, '#dfe5e2', 5 * k); return back(0.34);
  }
  function room(c) {
    const night = isDark(), size = 74 * k; c.strokeStyle = night ? 'rgba(170,226,224,.075)' : 'rgba(255,255,255,.5)'; c.lineWidth = 2; c.beginPath(); for (let y = sink % size; y < sink; y += size) { c.moveTo(0, y); c.lineTo(W, y); } for (let x = (W / 2) % size; x < W; x += size) { c.moveTo(x, 0); c.lineTo(x, sink); } c.stroke();
  }
  /** The basin's edge, as wide as the room, and the tap in the middle of it. */
  function basin(c) {
    const night = isDark(), x = small ? W * 0.56 : W * 0.55; c.lineCap = 'round'; const metal = night ? '#8fa9ad' : '#93adb3', shine = night ? '#c9dcdf' : '#eef7f7'; line(c, [[x, sink], [x, sink - 88 * k]], metal, 24 * k); c.strokeStyle = metal; c.lineWidth = 20 * k; c.beginPath(); c.moveTo(x, sink - 84 * k); c.quadraticCurveTo(x, sink - 132 * k, x + 46 * k, sink - 130 * k); c.quadraticCurveTo(x + 76 * k, sink - 128 * k, x + 76 * k, sink - 96 * k); c.stroke(); line(c, [[x - 5 * k, sink - 10 * k], [x - 5 * k, sink - 84 * k]], shine, 4 * k); for (const d of [-46, 46]) { box(c, x + (d - 13) * k, sink - 30 * k, 26 * k, 30 * k, metal, 6 * k); line(c, [[x + (d - 17) * k, sink - 34 * k], [x + (d + 17) * k, sink - 34 * k]], metal, 11 * k); disc(c, x + d * k, sink - 34 * k, 4 * k, d < 0 ? RED : '#4b8fd8'); }
  }
  const front = (c) => { const night = isDark(); box(c, 0, sink, W, H - sink, night ? '#0d3a40' : '#eefaf8'); box(c, 0, sink, W, 14 * k, night ? '#2b6a70' : '#ffffff'); c.fillStyle = 'rgba(8,60,66,.12)'; c.fillRect(0, sink + 14 * k, W, 4 * k); };
  function brusher(c, t) {
    const s = 210 * k, y = sink + 6 * k, hop = STILL ? 0 : Math.sin(t * 9) * 3 * k; c.drawImage(who.im.awake, who.x - s / 2, y - s * 1.1, s, s * 1.1);
    const mx = who.x, my = y - s * 1.1 + s * 0.548; line(c, [[mx + 4 * k, my], [mx - 62 * k + hop, my + 9 * k]], '#3b78d8', 8 * k); line(c, [[mx - 44 * k, y - 30 * k], [mx - 92 * k, y - 26 * k], [mx - 64 * k + hop, my + 18 * k]], '#cf8c2c', 25 * k); disc(c, mx - 62 * k + hop, my + 11 * k, 13 * k, '#e0a87e');
    [[-9, 3, 7], [2, 6, 9], [11, 2, 6], [-2, 13, 6]].forEach(([dx, dy, r], i) => disc(c, mx + dx * k, my + dy * k + (STILL ? 0 : Math.sin(t * 6 + i) * 0.8 * k), r * k, '#fff'));
  }
  function says(c, text, x, y, a) { if (a <= 0) return; c.globalAlpha = clamp(a); c.font = `500 ${small ? 14 : 16}px Inter, sans-serif`; const w = c.measureText(text).width + 30, at = clamp(x, w / 2 + 10, W - w / 2 - 10); box(c, at - w / 2, y - 19, w, 38, '#ffffff', 19); c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(clamp(x, at - w / 2 + 20, at + w / 2 - 20) - 7, y + 17); c.lineTo(clamp(x, at - w / 2 + 20, at + w / 2 - 20), y + 28); c.lineTo(clamp(x, at - w / 2 + 20, at + w / 2 - 20) + 7, y + 17); c.fill(); words(c, text, at, y + 1, small ? 14 : 16, '#12383c', { weight: 500 }); c.globalAlpha = 1; }

  const turn = (to) => { want = to; since = 0; thrown = 0; set(button, NAMES[to ? 0 : 1]); if (STILL) { out = to; scene.redraw(); } };
  const scene = {
    el, canvas, still: 0, threshold: 0.35,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; k = small ? 0.58 : clamp(W / 1700, 0.74, 1.06); const words = el.querySelector('.sc__h'), low = el.querySelector('.tub'); sink = low.offsetTop - 44; const top = words.offsetTop + words.offsetHeight + 24;
      nozzle = [small ? 206 : Math.max(430 * k, W / 2 - 470 * k), sink - 42 * k]; who = { x: small ? W - 52 : Math.min(W - 150 * k, W / 2 + 640 * k), top, im: await you(Math.round(210 * k * dpr)) }; who.nose = sink - 118 * k; faces = { claude: await bitmap('claude', Math.round(46 * dpr), '#f09a72') }; route();
    },
    frame(c, t, dt) {
      // By itself: a jump, the mess, a moment to look at it, and back it goes. A press takes over.
      since += dt; if (!STILL && !held && ((want && since > 5.6) || (!want && since > (landed ? 4.6 : 0.35)))) turn(1 - want);
      if (!STILL && held && since > 14) held = false;
      const jump = want ? clamp(since / 0.42) : 1, go = want ? since > 0.4 : since > 0.12, was = out;
      if (!STILL && go) out = want ? Math.min(1, out + dt / 1.5 * lerp(1.7, 0.55, out)) : Math.max(0, out - dt / 1.25 * lerp(0.5, 1.5, 1 - out));
      if (was < 1 && out === 1) landed = t; if (was > 0 && out === 0) thrown = 0.001; if (thrown) thrown += dt;
      const sag = STILL ? 1 : out === 1 && want ? clamp((t - landed) / 0.7) : want ? 0 : clamp(out * 1.4 - 0.4), drop = STILL ? 1 : sag < 1 ? sag * sag * (1 + 0.3 * Math.sin(sag * Math.PI)) : 1;
      room(c); brusher(c, t); basin(c); front(c);
      for (const b of blobs) { const a = ease((out - b.at) / 0.06); if (a <= 0) continue; const run_ = want && out > b.at ? Math.min(1, (out - b.at) * 1.4) : (out - b.at); oval(c, b.x, b.y, b.r * a * 1.08, b.r * a, PASTE); if (b.drip > 0.55) line(c, [[b.x, b.y], [b.x, b.y + b.r * 2.8 * a * clamp(run_)]], PASTE, b.r * 0.7 * a); }
      const back = tube(c, 1 - out, t); if (out > 0.002) paste(c, Math.max(2, Math.floor(out * (path.length - 1))), drop);
      const pop = thrown && thrown < 0.62 ? Math.sin((thrown / 0.62) * Math.PI) * 74 * k : 0, leap = want && jump < 1 ? Math.sin(jump * Math.PI) * 92 * k : 0, up = pop + leap, x = nozzle[0] - 236 * k, s = 128 * k, y = back + 4 * k - up, shake = want && out > 0.02 && out < 1 ? Math.sin(t * 46) * 1.6 * k : 0, wide = up > 6 * k || (want && out < 1);
      robot(c, 'claude', x + shake, y, s, faces, { legs: true, lean: want && out === 1 ? -0.05 : Math.sin(t * 1.6) * 0.02, arms: wide ? [[x - s * 0.44, y - s * 0.86], [x + s * 0.44, y - s * 0.86]] : want ? [[x - s * 0.2, y - s * 0.5], [x + s * 0.2, y - s * 0.5]] : [[x - s * 0.36, y - s * 0.16], [x + s * 0.36, y - s * 0.16]] });
      const over = y - s * 1.32; if (STILL) return; says(c, 'Just a small fix.', x + 10 * k, over - 6, !want && !out && (landed ? since > 3 : true) ? ease((landed ? since - 3 : since) * 5) : want && since < 0.5 ? 1 - since * 2 : 0);
      says(c, 'Oh.', x + 10 * k, over - 6, want && out === 1 ? ease((t - landed - 0.4) * 5) : 0); says(c, 'I’ll keep mine.', who.x - 8 * k, sink - 262 * k, !want && !out && since > 1.4 && since < 4.4 ? ease((since - 1.4) * 5) * ease((4.4 - since) * 5) : 0);
    },
  };
  button.onclick = () => { held = true; turn(1 - want); };
  if (!STILL) set(button, NAMES[1]);
  return run(scene);
}
