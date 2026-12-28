// Your app as a wooden marble run, as wide as the screen. Every marble is a request, and its colour is the route it came for. One has to
// go round and round in the database, one waits in the model, one falls off where the code is broken, and one is simply quick. Press a
// route to send one through and follow it.
import { STILL, TAU, clamp, press, run } from '../scene.js';

const ROUTES = [
  { id: 'invoices', name: 'GET /invoices/:id', says: '214 ms, 25 queries', hue: '#f6bd3b', at: [-372, 112], small: [-122, 226] },
  { id: 'summarize', name: 'POST /api/summarize', says: '1.9 s in the model', hue: '#9b84f5', at: [-655, 262], small: [-102, 466] },
  { id: 'checkout', name: 'POST /checkout', says: 'TypeError, right here', hue: '#ee6352', at: [384, 92], small: [116, 78] },
  { id: 'login', name: 'POST /login', says: '61 ms, all fine', hue: '#5aa2f0', at: [748, 128], small: [70, 262] },
];
const R = 13, EVERY = 4.4, ROUND = 24;

/** Two ground plans, in units from the middle of the screen: a wide one that begins beside the opening's words, and a narrow one for phones and small tablets. */
const WIDE = {
  top: 350, high: 452, floor: 404,
  boards: [[-1500, -338, -560, -240], [-500, -172, -800, -128], [-850, -60, -178, 30], [-590, 206, 1500, 350], [1500, -338, 560, -240], [500, -172, 800, -128], [850, -60, 304, 24, 'broken']],
  funnel: { x: 0, y: 72, rx: 152, ry: 31, deep: 128 }, model: [-710, 64, 134, 126], tube: [640, -140, 272], posts: [[0, -840], [1, -522], [2, -250], [5, 545], [4, 870]], wheels: [[-532, -206], [532, -206]],
};
const SMALL = {
  top: 0, high: 590, floor: 548,
  boards: [[-800, -20, -134, 38], [800, -18, 92, 42, 'broken'], [-800, 240, -128, 304], [-70, 440, 800, 540], [800, 140, 148, 200]],
  funnel: { x: -44, y: 88, rx: 86, ry: 19, deep: 92 }, model: [-176, 322, 100, 104], tube: [150, 190, 452], posts: [[3, 60], [4, 184], [2, -188]], wheels: [],
};

export const html = `<div class="tl-mr"><canvas aria-hidden="true"></canvas>
  <div class="tl-mr__k" role="group" aria-label="Send a request through your app">${ROUTES.map((r) => `<button type="button" aria-pressed="false" style="--x:${r.at[0]};--y:${r.at[1]};--sx:${r.small[0]};--sy:${r.small[1]};--hue:${r.hue}"><b><i></i>${r.name}</b><span>${r.says}</span></button>`).join('')}</div></div>`;

const on = ([x1, y1, x2, y2], x) => y1 + ((y2 - y1) * (x - x1)) / (x2 - x1);
/** The parts of a way. Each says how long it takes and where the marble is after a share `u` of it. */
const roll = (b, from, to, v = 440) => { const x1 = from ?? b[0], x2 = to ?? b[2], T = Math.hypot(x2 - x1, on(b, x2) - on(b, x1)) / v; return { T, at: (u) => { const x = x1 + (x2 - x1) * u; return { x, y: on(b, x) - R, a: x / R }; } }; };
const fall = (x1, y1, x2, y2, T = 0.3, more = {}) => ({ T, at: (u) => ({ x: x1 + (x2 - x1) * u, y: y1 + (y2 - y1) * u * u, ...more }) });
const hold = (x, y, T, more) => ({ T, at: () => ({ x, y, ...more }) });
const whirl = (f) => ({ T: 5.4, at: (u) => { const turns = ROUND * (0.72 * u + 0.28 * u * u), a = Math.PI + turns * TAU, near = 1 - 0.86 * u ** 1.7; return { x: f.x + Math.cos(a) * (f.rx - 14) * near, y: f.y + (1 - near) * f.deep + Math.sin(a) * f.ry * near - 5, glass: true, round: Math.min(ROUND, Math.floor(turns) + 1) }; } });
/** Off the broken board, two hops on the floor, and there it stays. */
const tumble = (b, floor, dir) => [fall(b[2], b[3] - R, b[2] + dir * 34, floor - R, 0.62, { front: true }), { T: 0.5, at: (u) => ({ x: b[2] + dir * (34 + 40 * u), y: floor - R - Math.sin(u * Math.PI) * 62, front: true }) }, { T: 0.32, at: (u) => ({ x: b[2] + dir * (74 + 22 * u), y: floor - R - Math.sin(u * Math.PI) * 18, front: true }) }, { T: 6.5, at: (u) => ({ x: b[2] + dir * (96 + 44 * (1 - (1 - u) ** 3)), y: floor - R, front: true, fade: 1 - clamp((u - 0.88) / 0.12) }) }];

function ways(m, phone) {
  const f = m.funnel, [mx, my, mw, mh] = m.model, [tx, , t2] = m.tube, exit = m.boards[3], cx = mx + mw / 2, out = Math.max(exit[0] + 6, mx + mw + 2), bowl = [whirl(f), fall(f.x, f.y + f.deep, f.x, on(exit, f.x) - R, phone ? 0.5 : 0.24), roll(exit, f.x, null)], think = [hold(cx, my + mh * 0.52, 3.4, { inside: true }), fall(mx + mw - 6, my + mh * 0.8, out, on(exit, out) - R, 0.2), roll(exit, out, null)], fast = [fall(tx, m.tube[1] + 20, tx, on(exit, tx) - R, 0.5, { tube: true }), roll(exit, tx, null, 620)];
  if (phone) { const [a, b, c, , d] = m.boards; return { invoices: [roll(a), fall(a[2], a[3] - R, f.x - f.rx + 14, f.y - 5), ...bowl], checkout: [roll(b), ...tumble(b, m.floor, -1)], summarize: [roll(c), fall(c[2], c[3] - R, cx, my + 20, 0.24), ...think], login: [roll(d), ...fast] }; }
  const [a1, a2, a3, , b1, b2, b3] = m.boards, down = (p, q) => fall(p[2], p[3] - R, q[0], q[1] - R, 0.28), left = [roll(a1), down(a1, a2), roll(a2), down(a2, a3)], right = [roll(b1), down(b1, b2)];
  return { invoices: [...left, roll(a3), fall(a3[2], a3[3] - R, f.x - f.rx + 14, f.y - 5, 0.22), ...bowl], summarize: [...left, roll(a3, null, cx), fall(cx, on(a3, cx) - R, cx, my + 24, 0.26), ...think], login: [...right, roll(b2, null, tx), ...fast], checkout: [...right, roll(b2), down(b2, b3), roll(b3), ...tumble(b3, m.floor, -1)] };
}

export function mount(host) {
  const el = host.querySelector('.tl-mr'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')];
  let W, k, m, way, back, front, balls, sent = [], one = -1, now = 0;
  const sheet = (w, h, dpr, draw) => { const n = document.createElement('canvas'); n.width = Math.round(w * dpr); n.height = Math.round(h * dpr); const c = n.getContext('2d'); c.scale(dpr, dpr); draw(c); return n; };
  const stroke = (c, pts, fill, w, cap = 'round') => { c.strokeStyle = fill; c.lineWidth = w; c.lineCap = cap; c.lineJoin = 'round'; c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke(); };
  const units = (c) => { c.translate(W / 2, m.top * k); c.scale(k, k); };
  const cone = (c, f) => { c.beginPath(); c.moveTo(f.x - f.rx, f.y); c.bezierCurveTo(f.x - f.rx * 0.72, f.y + f.deep * 0.66, f.x - 17, f.y + f.deep * 0.7, f.x - 17, f.y + f.deep + 20); c.lineTo(f.x + 17, f.y + f.deep + 20); c.bezierCurveTo(f.x + 17, f.y + f.deep * 0.7, f.x + f.rx * 0.72, f.y + f.deep * 0.66, f.x + f.rx, f.y); };
  function drawBack(c) {
    units(c); const f = m.funnel, [mx, my, mw, mh] = m.model, [tx, t1, t2] = m.tube, half = W / 2 / k + 20;
    // The table it stands on, and thin poles.
    c.fillStyle = '#a8744a'; c.fillRect(-half, m.floor, half * 2, 15); c.fillStyle = '#8a5c39'; c.fillRect(-half, m.floor + 15, half * 2, 7);
    for (const [b, x] of m.posts) stroke(c, [[x, on(m.boards[b], x)], [x, m.floor]], '#80563a', 6, 'butt');
    for (const s of m === SMALL ? [1] : [-1, 1]) stroke(c, [[f.x + s * f.rx * 0.62, f.y + 34], [f.x + s * f.rx * 0.62, m.floor]], '#80563a', 7, 'butt');
    for (const [x1, y1, x2, y2, broken] of m.boards) { stroke(c, [[x1, y1 - 7], [x2, y2 - 7]], '#8b5b37', 17, broken ? 'butt' : 'round'); }
    // The glass tube, the model, the far side of the funnel.
    c.fillStyle = 'rgba(160,205,240,.2)'; c.beginPath(); c.roundRect(tx - 19, t1, 38, t2 - t1, 8); c.fill();
    c.fillStyle = '#4c3f94'; c.beginPath(); c.moveTo(mx + mw / 2 - 34, my - 14); c.lineTo(mx + mw / 2 + 34, my - 14); c.lineTo(mx + mw / 2 + 19, my + 8); c.lineTo(mx + mw / 2 - 19, my + 8); c.fill();
    c.fillStyle = '#6d5bc6'; c.beginPath(); c.roundRect(mx, my, mw, mh, 24); c.fill(); c.fillStyle = '#57489f'; c.beginPath(); c.roundRect(mx + mw - 20, my + mh * 0.7, 38, 27, 7); c.fill();
    c.fillStyle = '#241d47'; c.beginPath(); c.arc(mx + mw / 2, my + mh * 0.5, mh * 0.31, 0, TAU); c.fill();
    c.fillStyle = 'rgba(150,200,238,.17)'; cone(c, f); c.fill(); c.fillStyle = 'rgba(28,56,84,.3)'; c.beginPath(); c.ellipse(f.x, f.y, f.rx, f.ry, 0, 0, TAU); c.fill(); c.strokeStyle = 'rgba(178,216,246,.7)'; c.lineWidth = 3; c.beginPath(); c.ellipse(f.x, f.y, f.rx, f.ry, 0, Math.PI, TAU); c.stroke();
  }
  function drawFront(c) {
    units(c); const f = m.funnel, [tx, t1, t2] = m.tube, [mx, my, mw, mh] = m.model;
    for (const [x1, y1, x2, y2, broken] of m.boards) {
      const d = Math.sign(x2 - x1); stroke(c, [[x1, y1 + 4], [x2 - (broken ? d * 7 : 0), y2 + 4]], '#c98f58', 13, broken ? 'butt' : 'round'); stroke(c, [[x1, y1 - 1], [x2 - (broken ? d * 7 : 0), y2 - 1]], '#e2ad75', 3, broken ? 'butt' : 'round');
      if (broken) { c.fillStyle = '#c98f58'; c.beginPath(); const x = x2 - d * 8, y = y2 + 4; c.moveTo(x, y - 6.5); c.lineTo(x + d * 12, y - 5); c.lineTo(x + d * 4, y - 1); c.lineTo(x + d * 15, y + 3); c.lineTo(x, y + 6.5); c.fill(); }
    }
    for (const y of [t1 + 8, (t1 + t2) / 2, t2 - 10]) stroke(c, [[tx - 20, y], [tx + 20, y]], '#7fb0dc', 5); stroke(c, [[tx - 19, t1], [tx - 19, t2]], 'rgba(178,216,246,.7)', 2); stroke(c, [[tx + 19, t1], [tx + 19, t2]], 'rgba(178,216,246,.7)', 2); stroke(c, [[tx - 10, t1 + 18], [tx - 10, t2 - 30]], 'rgba(255,255,255,.35)', 3);
    c.fillStyle = 'rgba(150,200,238,.1)'; cone(c, f); c.fill(); c.strokeStyle = 'rgba(178,216,246,.62)'; c.lineWidth = 2.4; cone(c, f); c.stroke(); c.lineWidth = 3.4; c.strokeStyle = 'rgba(206,232,252,.9)'; c.beginPath(); c.ellipse(f.x, f.y, f.rx, f.ry, 0, 0, Math.PI); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.4)'; c.lineWidth = 5; c.lineCap = 'round'; c.beginPath(); c.moveTo(f.x - f.rx * 0.74, f.y + 32 * (f.ry / 31)); c.quadraticCurveTo(f.x - f.rx * 0.5, f.y + f.deep * 0.5, f.x - f.rx * 0.27, f.y + f.deep * 0.66); c.stroke();
    c.strokeStyle = '#8f7ee6'; c.lineWidth = 5; c.beginPath(); c.arc(mx + mw / 2, my + mh * 0.5, mh * 0.31, 0, TAU); c.stroke();
  }
  const ball = (hue, dpr) => sheet(40, 40, dpr * 2, (c) => { c.fillStyle = hue; c.beginPath(); c.arc(20, 20, 13, 0, TAU); c.fill(); c.fillStyle = 'rgba(0,0,0,.2)'; c.beginPath(); c.arc(20, 20, 13, 0.25, Math.PI - 0.6); c.fill(); c.fillStyle = 'rgba(255,255,255,.8)'; c.beginPath(); c.ellipse(15.6, 14.6, 3.6, 2.5, -0.7, 0, TAU); c.fill(); });
  /** Where a marble of this route is `age` seconds after it was let go; nothing once it has left. */
  const where = (id, age) => { let t = age; for (const part of way[id]) { if (t <= part.T) return part.at(t / part.T); t -= part.T; } return null; };
  const scene = {
    el, canvas, still: 9.2, threshold: 0.2,
    layout(w, h, _, dpr) { W = w; const phone = W < 1180; m = phone ? SMALL : WIDE; k = phone ? Math.min(W / 390, 1.2) : clamp(W / 1800, 0.72, 1.06); way = ways(m, phone); back = sheet(w, h, dpr, drawBack); front = sheet(w, h, dpr, drawFront); balls = ROUTES.map((r) => ball(r.hue, dpr)); },
    frame(c, t) {
      now = t; const time = t + 7, list = [], all = []; // it has been running for a while when you arrive
      ROUTES.forEach((r, i) => { for (const late of i === 3 ? [0.7, 2.9] : [[0, 2.2, 1.8][i]]) for (let age = ((time - late) % EVERY + EVERY) % EVERY; age <= time - late && age < 26; age += EVERY) all.push([i, age]); });
      sent = sent.filter(([, at]) => t - at < 26); for (const [i, at] of sent) all.push([i, t - at]);
      for (const [i, age] of all) { const p = where(ROUTES[i].id, age); if (p) list.push([i, p]); }
      c.drawImage(back, 0, 0, W, back.height / (back.width / W)); c.save(); units(c);
      const paint = ([i, p]) => { c.globalAlpha = (p.fade ?? 1) * (one < 0 || one === i ? 1 : 0.22); c.drawImage(balls[i], p.x - 20, p.y - 20, 40, 40); };
      for (const [x, y] of m.wheels) { c.save(); c.translate(x, y); c.rotate(time * 1.5 * Math.sign(-x)); for (let i = 0; i < 6; i++) { c.rotate(TAU / 6); c.fillStyle = i % 2 ? '#e2ad75' : '#c98f58'; c.beginPath(); c.roundRect(4, -5, 33, 10, 4); c.fill(); } c.fillStyle = '#ee6352'; c.beginPath(); c.arc(0, 0, 8, 0, TAU); c.fill(); c.restore(); }
      const [mx, my, mw, mh] = m.model, thinks = list.find(([, p]) => p.inside); let round = 0;
      if (thinks) { c.globalAlpha = one < 0 || one === 1 ? 1 : 0.22; for (let i = 0; i < 3; i++) { const a = time * 4.2 + (i * TAU) / 3; c.drawImage(balls[1], mx + mw / 2 + Math.cos(a) * mh * 0.15 - 13, my + mh * 0.5 + Math.sin(a) * mh * 0.15 - 13, 26, 26); } }
      for (const item of list) { if (item[1].front || item[1].inside) continue; if (item[1].round) round = Math.max(round, item[1].round); paint(item); }
      c.restore(); c.globalAlpha = 1; c.drawImage(front, 0, 0, W, front.height / (front.width / W)); c.save(); units(c); for (const item of list) if (item[1].front) paint(item);
      if (round) { const f = m.funnel; c.globalAlpha = one > 0 ? 0.25 : 1; c.fillStyle = ROUTES[0].hue; c.font = `600 ${m === SMALL ? 17 : 23}px Inter, system-ui, sans-serif`; c.textAlign = 'left'; c.fillText(`× ${round}`, f.x + f.rx * 0.76, f.y + f.deep * 0.62); }
      c.restore();
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { one = one === i ? -1 : i; press(buttons, one); if (one >= 0) sent.push([i, now - (m === SMALL ? 0 : 1.6)]); scene.redraw(); }; });
  return run(scene);
}
