// The tall ones that dance in front of a car dealer's, twelve of them on one blower. When it stops, all twelve fold up at once. Put the hose
// on the next blower, and they shoot up again, one after the other. The blower is a plan, the hose is the account they all work on.
import { head } from '../../scenes/markup.js';
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, lerp, run, set } from '../../scenes/scene.js';

const PLANS = ['Personal', 'Work'];
/** Seconds: how long a plan lasts here, how long they lie there before the hose moves by itself, its way to the other blower, and when the first plan is full again. */
const LASTS = 6.4, LIES = 2.3, HOP = 0.5, REFILLS = 4.2;
/** Where each one stands (across, from -1 to 1; how far in front, 0 to 1), how tall, and its colour. The lead is the tall one in the middle. */
const CREW = [[-0.93, 0.1, 0.8, '#f2b53a'], [-0.62, 0, 0.88, '#4aa3df'], [-0.31, 0.05, 0.84, '#ef6f9d'], [0.31, 0.05, 0.86, '#58b368'], [0.62, 0, 0.82, '#ef7d3c'], [0.93, 0.1, 0.86, '#9a7bea'], [0, 0, 1.2, '#e5484d'],
  [-0.78, 0.8, 0.9, '#e8604c'], [-0.47, 0.95, 0.98, '#8bc34a'], [0.47, 0.95, 0.96, '#f4cf45'], [0.78, 0.8, 0.92, '#38b2ac'], [0.16, 0.72, 0.78, '#5b8def']];
/** A body is a string of points, and so is each arm; the arms hang at the eighth. */
const N = 12, ARM = 5, SHOULDER = 7;

export const html = ({ id, more }) => `${head({ id, more, h2: 'One limit stops twelve agents. <br class="wide">One&nbsp;press, and they’re&nbsp;back.', p: 'Put everyone who stands still on another plan they can all use, in one go. Or let them wait for the&nbsp;reset.' })}
  <div class="tub"><canvas class="sc__c" aria-hidden="true"></canvas>${PLANS.map((name, i) => `<p class="tub__p tub__p--${i}"><b>${name} plan</b><span>${i ? 78 : 9}% left</span></p>`).join('')}</div>
  <div class="tub__do"><p><b>All twelve are at work</b></p><button type="button" class="act">Hit the limit</button></div>`;

export function mount(el) {
  const canvas = el.querySelector('canvas'), button = el.querySelector('button'), line = el.querySelector('.tub__do b'), plans = [...el.querySelectorAll('.tub__p')], left = plans.map((p) => p.querySelector('span'));
  let W, H, K, floor, tubes = [], logo, held = false, time = 0, lag = 0;
  /** `at`: up (they work), down (used up, everybody lies there) or hop (the hose is on its way). `on`: the plan they are on; `from`: what was left on each when that began. */
  let at = 'up', since = LASTS - 0.8, on = 0, from = [0.7, 0.78], air = { since: -9, slow: 0 };

  function build() {
    const point = (x, y) => ({ x, y, px: x, py: y });
    tubes = CREW.map(([across, z, tall, hue], i) => {
      const x = W / 2 + across * Math.min(W * 0.47, 860), y = floor - (1 - z) * 58 * K, seg = (268 * tall * K) / (N - 1), w = (tall > 1 ? 46 : 38) * K * (0.86 + z * 0.14);
      const arm = () => Array.from({ length: ARM }, () => point(x, y - SHOULDER * seg));
      return { i, x, y, seg, w, hue, body: Array.from({ length: N }, (_, k) => point(x, y - k * seg)), arms: [arm(), arm()], reach: 21 * K * (tall > 1 ? 1.15 : 1), p: 1, wait: hash(i, 4) * 1.1, side: hash(i, 9) > 0.5 ? 1 : -1 };
    }).sort((a, b) => a.y - b.y);
  }
  /** Keeps a string of points as long as it is; its first point stays where it is held. */
  function tie(chain, length) {
    for (let k = 1; k < chain.length; k++) {
      const a = chain[k - 1], b = chain[k], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, m = (d - length) / d;
      if (k === 1) { b.x -= dx * m; b.y -= dy * m; } else { a.x += dx * m / 2; a.y += dy * m / 2; b.x -= dx * m / 2; b.y -= dy * m / 2; }
    }
  }
  /** One step of the cloth, a sixtieth of a second: air lifts it and shakes it, without air it is only heavy. */
  function step() {
    time += 1 / 60;
    for (const t of tubes) {
      const want = air && time - air.since > t.wait * air.slow ? 1 : 0; t.p += (want - t.p) * (want ? 0.11 : 0.075);
      const p = t.p, sway = (k) => (Math.sin(time * 4.3 + t.i * 1.9 - k * 0.52) * 0.62 + Math.sin(time * 7.1 + t.i * 3.1 - k * 0.8) * 0.38) * k * t.seg * 0.2;
      const move = (q, fx, fy) => { const vx = (q.x - q.px) * 0.93, vy = (q.y - q.py) * 0.93; q.px = q.x; q.py = q.y; q.x += vx + fx; q.y += vy + fy; if (q.y > t.y) { q.y = t.y; q.px = lerp(q.px, q.x, 0.5); } };
      t.body.forEach((q, k) => { if (k) { const up = p * p * 0.075; move(q, (t.x + sway(k) - q.x) * up + (p > 0.04 ? (1 - p) * t.side * 0.05 * k * K : 0), (t.y - k * t.seg - q.y) * up + 0.62 * K * (1 - p * 0.9)); } });
      const held = t.body[SHOULDER];
      t.arms.forEach((arm, a) => arm.forEach((q, k) => { if (k) { const w = Math.sin(time * 6.2 + t.i * 2.3 + a * 1.4 - k * 0.7); move(q, p * ((a ? 1.1 : -1.1) + w * 0.7) * K, (1 - p) * 0.6 * K + p * (w * 1.5 - 0.75) * K); } }));
      for (let n = 0; n < 7; n++) { tie(t.body, t.seg); for (const arm of t.arms) { arm[0].x = held.x; arm[0].y = held.y; tie(arm, t.reach); } }
      for (const q of [...t.body, ...t.arms[0], ...t.arms[1]]) q.y = Math.min(q.y, t.y + 2);
    }
  }

  function go(next) {
    at = next; since = 0;
    if (next === 'down') { from[on] = 0; air = null; }
    if (next === 'up') { on = 1 - on; air = { since: time, slow: 1 }; }
  }
  function advance(dt) {
    since += dt;
    if (at === 'up' && !held && since > LASTS) go('down'); else if (at === 'down' && !held && since > LIES) go('hop'); else if (at === 'hop' && since > HOP) go('up');
  }

  const curve = (c, pts) => { c.beginPath(); c.moveTo(pts[0].x, pts[0].y); for (let k = 1; k < pts.length - 1; k++) c.quadraticCurveTo(pts[k].x, pts[k].y, (pts[k].x + pts[k + 1].x) / 2, (pts[k].y + pts[k + 1].y) / 2); c.lineTo(pts.at(-1).x, pts.at(-1).y); c.stroke(); };
  const strip = (c, pts, w, hue) => { c.lineCap = 'butt'; c.strokeStyle = hue; c.lineWidth = w; curve(c, pts); c.save(); c.translate(-w * 0.2, 0); c.strokeStyle = 'rgba(255,255,255,.24)'; c.lineWidth = w * 0.24; curve(c, pts); c.restore(); };
  const shadow = (c, x, y, rx, ry) => { c.fillStyle = 'rgba(0,0,0,.2)'; c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, TAU); c.fill(); };
  function tube(c, t, dark) {
    const top = t.body[N - 1], neck = t.body[N - 2], lean = Math.atan2(top.x - neck.x, neck.y - top.y), low = t.y + 3;
    shadow(c, t.x, t.y + 9 * K, t.w * 1.05, 8 * K);
    // Hair and fingers are ribbons: they stand while air comes out, and hang when it doesn't.
    const ribbon = (x, y, x2, y2) => { c.beginPath(); c.moveTo(x, y); c.lineTo(x2, Math.min(low, y2)); c.stroke(); };
    c.strokeStyle = t.hue; c.lineWidth = t.w * 0.13; c.lineCap = 'round';
    for (let r = -2; r <= 2; r++) { const a = lean + r * 0.24 + Math.sin(time * 13 + r * 2 + t.i) * 0.24 * t.p, l = t.w * (0.42 + 0.34 * t.p), x = top.x + Math.cos(lean) * r * t.w * 0.19, y = top.y + Math.sin(lean) * r * t.w * 0.19; ribbon(x, y, x + Math.sin(a) * l, y - Math.cos(a) * l * (0.2 + 0.8 * t.p)); }
    for (const arm of t.arms) { const e = arm[ARM - 1], d = arm[ARM - 2], a = Math.atan2(e.y - d.y, e.x - d.x); for (const r of [-0.5, 0, 0.5]) ribbon(e.x, e.y, e.x + Math.cos(a + r) * t.w * 0.34, e.y + Math.sin(a + r) * t.w * 0.34); }
    for (const arm of t.arms) strip(c, arm, t.w * 0.4, t.hue);
    strip(c, t.body, t.w, t.hue);
    c.fillStyle = dark ? '#4a4843' : '#8d877b'; c.beginPath(); c.roundRect(t.x - t.w * 0.66, t.y - 9 * K, t.w * 1.32, 20 * K, 6 * K); c.fill();
    const face = t.body[N - 3], e = t.w * 0.2, asleep = t.p < 0.5; c.save(); c.translate((face.x + neck.x) / 2, (face.y + neck.y) / 2); c.rotate(lean); c.strokeStyle = '#1d1b1a'; c.lineWidth = t.w * 0.07;
    for (const x of [-e, e]) {
      if (asleep) { c.beginPath(); c.moveTo(x - e * 0.6, -e); c.lineTo(x + e * 0.6, -e); c.stroke(); continue; }
      c.fillStyle = '#fff'; c.beginPath(); c.arc(x, -e, e * 0.82, 0, TAU); c.fill(); c.fillStyle = '#1d1b1a'; c.beginPath(); c.arc(x, -e, e * 0.4, 0, TAU); c.fill();
    }
    c.fillStyle = '#1d1b1a'; c.beginPath(); if (asleep) { c.arc(0, e * 1.5, e * 0.7, Math.PI * 1.15, Math.PI * 1.85); c.stroke(); } else { c.arc(0, e * 0.35, e * 1.25, 0.1, Math.PI - 0.1); c.closePath(); c.fill(); }
    c.restore();
    if (!logo) return;
    const m = t.body[4], n = t.body[5], size = t.w * 0.62; c.save(); c.translate(m.x, m.y); c.rotate(Math.atan2(n.x - m.x, m.y - n.y)); c.fillStyle = 'rgba(20,18,17,.9)'; c.beginPath(); c.arc(0, 0, size * 0.72, 0, TAU); c.fill(); c.drawImage(logo, -size / 2, -size / 2, size, size); c.restore();
  }
  function paint(c) {
    const dark = isDark(), blower = (i) => W / 2 + (i ? 1 : -1) * Math.min(W * 0.3, 210), hop = at === 'hop' ? ease(since / HOP) : 0, r = 34 * K, y = floor + 62 * K;
    c.lineJoin = 'round'; c.fillStyle = dark ? '#201f1d' : '#e9e5dd'; c.fillRect(0, floor - 74 * K, W, H); c.fillStyle = dark ? '#2f2e2b' : '#dcd7cc'; c.fillRect(0, floor - 74 * K, W, 2);
    c.strokeStyle = dark ? '#3a3936' : '#c3bdb0'; c.lineWidth = 7 * K; c.lineCap = 'round'; for (const t of tubes) { c.beginPath(); c.moveTo(t.x, t.y + 6 * K); c.quadraticCurveTo(lerp(t.x, W / 2, 0.3), floor + 14 * K, W / 2, floor + 20 * K); c.stroke(); }
    for (const t of tubes) tube(c, t, dark);
    for (const i of [0, 1]) {
      const x = blower(i), turns = i === on && at === 'up'; shadow(c, x, y + r + 5 * K, r * 1.3, 7 * K);
      c.fillStyle = i ? '#3e7cc4' : '#d9803f'; c.beginPath(); c.roundRect(x - r * 1.18, y - r, r * 2.36, r * 2.08, 14 * K); c.fill(); c.fillStyle = '#17161a'; c.beginPath(); c.arc(x, y, r * 0.8, 0, TAU); c.fill();
      c.save(); c.translate(x, y); c.rotate(turns ? time * 17 : i); c.fillStyle = '#cfd3da'; for (let b = 0; b < 4; b++) { c.rotate(TAU / 4); c.beginPath(); c.ellipse(r * 0.38, 0, r * 0.36, r * 0.17, 0.5, 0, TAU); c.fill(); } c.restore();
    }
    // The one hose, from under everybody to the blower they are on. On its way to the other one it flies in a bow.
    const x = lerp(blower(on), blower(1 - on), hop), s = clamp((x - W / 2) / 40, -1, 1), end = x - s * 46 * K, up = y - Math.sin(hop * Math.PI) * 74 * K - 6 * K;
    c.lineCap = 'round'; for (const [w, hue] of [[20, '#f0b429'], [6, 'rgba(255,255,255,.35)']]) { c.strokeStyle = hue; c.lineWidth = w * K; c.beginPath(); c.moveTo(W / 2, floor + 20 * K); c.bezierCurveTo(W / 2, floor + 66 * K, lerp(W / 2, x, 0.45), up, end, up); c.stroke(); }
    c.fillStyle = '#8a6312'; c.beginPath(); c.roundRect(end - 7 * K, up - 15 * K, 14 * K, 30 * K, 4 * K); c.fill();
    c.fillStyle = '#f0b429'; c.beginPath(); c.arc(W / 2, floor + 20 * K, 15 * K, 0, TAU); c.fill();
  }
  function words() {
    const back = tubes.filter((t) => t.p > 0.6).length, share = (i) => (i === on ? from[i] * clamp(1 - since / LASTS) : from[i]), empty = (i) => (i === on ? at !== 'up' : !from[i]);
    if (at === 'up' && since > REFILLS) from[1 - on] ||= 1;
    left.forEach((n, i) => set(n, empty(i) ? 'Used up until 17:00' : `${Math.max(1, Math.round(share(i) * 100))}% left`));
    plans.forEach((p, i) => p.toggleAttribute('data-out', empty(i)));
    set(line, at !== 'up' ? 'All twelve stand still' : back === CREW.length ? 'All twelve are at work' : `${back} of 12 are back at work`);
    set(button, at === 'up' ? 'Hit the limit' : `Use the ${PLANS[1 - on]} plan`);
  }
  const settle = () => { for (let i = 0; i < 260; i++) step(); };
  const scene = {
    el: canvas.parentElement, canvas, still: 0,
    async layout(width, height, phone) { W = width; H = height; K = phone ? 0.62 : Math.min(1, W / 1240 + 0.12); floor = H - (phone ? 194 : 118) * K; build(); settle(); words(); logo = await bitmap('codex', 64, '#f6f3ec'); },
    frame(c, t, dt) { if (dt) { advance(dt); for (lag += dt; lag > 0; lag -= 1 / 60) step(); } words(); paint(c); },
  };
  button.onclick = () => {
    held = true; line.parentElement.setAttribute('aria-live', 'polite');
    if (at === 'up') go('down'); else if (at === 'down') go(STILL ? 'up' : 'hop');
    if (STILL) { settle(); scene.redraw(); } words();
  };
  run(scene);
}
