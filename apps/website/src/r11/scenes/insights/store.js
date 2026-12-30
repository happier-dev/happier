// Your website as a department store with its front wall taken off. Every room is a page, and everybody in it is a visitor: a bus drops
// them at the door, they ride up and down, look around, queue at the till, and leave with a bag or without one. Press a page to see
// only its people.
import { STILL, clamp, hash, isDark, run, set } from '../scene.js';
import { box, crowdFigure, dot, line, oval, shape, someone, stamps, words } from './folk.js';

/** Page, people, floor, side of the escalators. Together they are the 142 of the page's Live now. */
const ROOMS = [['/blog/cold-brew-at-home', 19, 2, 0], ['/subscribe', 11, 2, 1], ['/pricing', 33, 1, 0], ['/shop/house-espresso', 26, 1, 1], ['/', 41, 0, 0], ['/checkout', 12, 0, 1]].map(([page, n, floor, side]) => ({ page, n, floor, side }));
const TILL = 5, HALL = 4, ALL = ROOMS.reduce((a, r) => a + r.n, 0), BUSES = [['google.com', '#e9eef6', '#2a3a55'], ['instagram.com', '#e96a8a', '#fff'], ['reddit.com', '#ee6a3a', '#fff'], ['Direct', '#f2c14b', '#3b2b0c']];
const LINE = { all: (n) => `<b>${n} people</b> are on your website at this moment. Press a page.`, one: (n, page) => `<b>${n} of them</b> are on <code>${page}</code>.` };

export const html = `<div class="so"><canvas class="so__w" aria-hidden="true"></canvas><canvas aria-hidden="true"></canvas><div class="so__b">${ROOMS.map((r) => `<button type="button" aria-pressed="false" style="--f:${2 - r.floor};--s:${r.side}"><span>${r.page}</span><b>${r.n}</b></button>`).join('')}</div>
  <p class="so__s"><span aria-live="off">${LINE.all(ALL)}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.so'), [back, canvas] = el.querySelectorAll('canvas'), house = el.querySelector('.so__b'), keys = [...el.querySelectorAll('button')], counts = keys.map((b) => b.querySelector('b')), says = el.querySelector('.so__s span');
  let W, H, P, s, L, R, B, F, up0, up1, small, per = 1, folk = [], born = 0, only = -1, spoken = '', bus = { x: -400, at: 1.2, kind: 0, state: 'wait' }, told = 0, put;
  const inRoom = (i) => (ROOMS[i].side ? [up1 + 16 * s, R - 22 * s] : [L + 22 * s, up0 - 16 * s]);
  const till = () => R - 74 * s;
  const y = (f) => B - f * F;
  const people = (i) => folk.reduce((n, p) => n + (i === -2 ? p.room >= 0 : p.room === i), 0);
  /** Every step of the way from here to a place: walk to the escalator, ride, walk on. */
  function send(p, floor, x) { let f = p.f; p.legs = []; while (f !== floor) { const next = f + Math.sign(floor - f); p.legs.push({ x: up0 }, { x: up1, f: next }); f = next; } p.legs.push({ x }); }
  function to(p, i) { p.room = i; const [a, b] = inRoom(i); send(p, ROOMS[i].floor, a + hash(p.n, ++p.turns) * (b - a)); p.wait = 1.5 + hash(p.n, p.turns + 40) * 6; }
  const spawn = (x) => { const p = { ...someone(born), x, f: 0, legs: [], room: HALL, turns: 0, wait: 0, bag: '', depth: born % 3, born: true }; born += 1; folk.push(p); to(p, HALL); return p; };
  function next(p) {
    if (p.room === TILL) { const paid = hash(p.n, p.turns) > 0.45; p.room = -1; p.bag = paid ? ['#f3e2c4', '#e8795a', '#f6f1e6'][p.n % 3] : ''; p.sad = !paid; send(p, 0, paid ? W + 40 : -40); return; }
    if (hash(p.n, p.turns + 9) < 0.16 && people(-2) > ALL / per - 8) { p.room = -1; send(p, 0, -40); return; }
    let best = p.room, want = -1e9; ROOMS.forEach((r, i) => { if (i === p.room) return; const w = (r.n / per - people(i)) + hash(p.n, p.turns + i * 7) * 7; if (w > want) { want = w; best = i; } }); to(p, best);
  }
  function build() {
    const d = canvas.width / W; back.width = canvas.width; back.height = canvas.height; const c = back.getContext('2d'); c.scale(d, d); const u = s;
    for (let i = 0; i < W / 90; i++) { const x = (i + hash(i, 7) * 0.5) * 90, h = (60 + hash(i, 8) * 130) * u; box(c, x, B - h, 70, h, P.far); }
    box(c, 0, B, W, H - B, P.path); box(c, 0, B + 26 * u, W, H - B, P.road); for (let x = 10; x < W; x += 76) box(c, x, B + 52 * u, 36, 3, P.dash, 1.5);
    box(c, L - 8 * u, B - 3 * F - 14 * u, R - L + 16 * u, 14 * u, P.edge, 3); box(c, L, B - 3 * F, R - L, 3 * F, P.edge);
    ROOMS.forEach((r, i) => {
      const x0 = r.side ? up0 + (up1 - up0) / 2 : L + 6 * u, x1 = r.side ? R - 6 * u : up0 + (up1 - up0) / 2, base = y(r.floor), h = F - 7 * u, wall = P.walls[i]; box(c, x0, base - h, x1 - x0, h, wall); box(c, x0, base - 7 * u, x1 - x0, 7 * u, 'rgba(0,0,0,.12)');
      const a = r.side ? up1 + 6 * u : L + 12 * u, z = r.side ? R - 12 * u : up0 - 6 * u, w = z - a, hue = P.ink;
      if (i === 0) { for (let k = 0; k < 3; k++) { const x = a + w * (0.3 + k * 0.24); box(c, x, base - 62 * u, 46 * u, 55 * u, hue, 3); for (let q = 0; q < 3; q++) for (let j = 0; j < 7; j++) box(c, x + (4 + j * 5.6) * u, base - (46 - q * 17 + hash(j, q + k) * 3 + 12) * u, 4.2 * u, (11 + hash(j, q + k) * 3) * u, P.books[(j + q + k) % 4]); } }
      if (i === 1) { for (let k = 0; k < 4; k++) { const x = a + w * (0.22 + k * 0.2); box(c, x, base - 38 * u, 30 * u, 31 * u, P.box, 2); box(c, x + 12 * u, base - 38 * u, 6 * u, 31 * u, P.tape); if (k % 2) { box(c, x + 3 * u, base - 62 * u, 24 * u, 24 * u, P.box2, 2); box(c, x + 12 * u, base - 62 * u, 5 * u, 24 * u, P.tape); } } }
      if (i === 2) { [38, 54, 46].forEach((q, k) => { const x = a + w * (0.26 + k * 0.24); box(c, x, base - q * u, 44 * u, q * u - 7 * u, hue, 3); shape(c, [[x + 14 * u, base - (q + 20) * u], [x + 26 * u, base - (q + 20) * u], [x + 33 * u, base - (q + 12) * u], [x + 26 * u, base - (q + 4) * u], [x + 14 * u, base - (q + 4) * u]], P.tag); dot(c, x + 27 * u, base - (q + 12) * u, 1.8 * u, hue); }); }
      if (i === 3) { for (let q = 0; q < 2; q++) { box(c, a + w * 0.2, base - (30 + q * 26) * u, w * 0.62, 3 * u, hue); for (let k = 0; k < Math.floor((w * 0.6) / (20 * u)); k++) { const x = a + w * 0.21 + k * 20 * u; box(c, x, base - (48 + q * 26) * u, 13 * u, 18 * u, ['#7a4a2b', '#c4553a', '#2f6f63'][(k + q) % 3], 2); box(c, x + 2.5 * u, base - (43 + q * 26) * u, 8 * u, 5 * u, '#f5ead6', 1); } } }
      if (i === 4) { box(c, a, base - 58 * u, 28 * u, 51 * u, P.glass, 2); [0.42, 0.8].forEach((q) => { const x = a + w * q; box(c, x - 8 * u, base - 22 * u, 16 * u, 15 * u, '#c4643f', 3); [-13, -5, 4, 12].forEach((d2, k) => oval(c, x + d2 * u, base - (34 + (k % 2) * 8) * u, 5 * u, 14 * u, P.leaf, d2 * 0.05)); }); [0.3, 0.55, 0.72].forEach((q) => { line(c, [[a + w * q, base - h], [a + w * q, base - h + 13 * u]], hue, 1.5); oval(c, a + w * q, base - h + 17 * u, 11 * u, 5 * u, P.lamp); }); }
      if (i === 5) { const x = till(); box(c, x, base - 30 * u, 48 * u, 24 * u, hue, 3); box(c, x + 6 * u, base - 46 * u, 20 * u, 15 * u, P.dark, 3); box(c, x + 9 * u, base - 43 * u, 14 * u, 8 * u, P.screen, 1.5); box(c, R - 14 * u, base - 58 * u, 9 * u, 51 * u, P.glass, 2); }
    });
    [1, 2].forEach((f) => box(c, L, y(f) - 1, R - L, 7 * u, P.edge)); box(c, L, B - 3 * F, 6 * u, 3 * F, P.edge); box(c, R - 6 * u, B - 3 * F, 6 * u, 3 * F - 62 * u, P.edge); box(c, L, B - 62 * u, 6 * u, 62 * u, P.walls[4]);
    const sign = 'Northwind Coffee', sw = 190 * Math.max(u, 0.8); box(c, W / 2 - sw / 2, B - 3 * F - 46 * u, sw, 34 * u, P.sign, 5); words(c, sign, W / 2, B - 3 * F - 46 * u + 23 * u, Math.round(17 * Math.max(u, 0.8)), P.signInk); [-0.36, 0.36].forEach((q) => box(c, W / 2 + sw * q - 2, B - 3 * F - 14 * u, 4, 6, P.edge));
  }
  function escalator(c, t, f, rises) {
    const y0 = rises ? y(f) : y(f + 1), y1 = rises ? y(f + 1) : y(f), n = 13, move = STILL ? 0 : (t * 0.75) % 1; line(c, [[up0, y0 + 2], [up1, y1 + 2]], P.steel, 9 * s);
    for (let i = 0; i < n; i++) { const k = (i + move) / n; box(c, up0 + (up1 - up0) * k - 5 * s, y0 + (y1 - y0) * k - 4 * s, 10 * s, 5 * s, P.step, 1); }
    line(c, [[up0, y0 - 17 * s], [up1, y1 - 17 * s]], P.rail, 2.6 * s);
  }
  function drive(c, t, dt) {
    const stop = Math.max(30, L - 176 * s), w = 138 * s, h = 60 * s, [name, paint, ink] = BUSES[bus.kind];
    if (bus.state === 'wait' && t > bus.at) { bus.state = 'in'; bus.x = -w - 20; } else if (bus.state === 'in') { bus.x += Math.min(Math.max(26, (stop - bus.x) * 2.6), 620) * dt; if (bus.x >= stop - 1) { bus.state = 'stop'; bus.at = t + 1.7; bus.left = small ? 3 : 7; } } else if (bus.state === 'stop') { if (bus.left && bus.at - t < bus.left * 0.22) { bus.left -= 1; spawn(bus.x + w * 0.82); } if (t > bus.at) { bus.state = 'out'; bus.at = 0; } } else if (bus.state === 'out') { bus.at = Math.min(620, bus.at + 420 * dt); bus.x += bus.at * dt; if (bus.x > W + 20) { bus.state = 'wait'; bus.at = t + 2; bus.kind = (bus.kind + 1) % BUSES.length; } }
    if (bus.state === 'wait') return; const x = bus.x, b = B + 44 * s; box(c, x, b - h, w, h - 8 * s, paint, 9 * s); for (let i = 0; i < 4; i++) box(c, x + (9 + i * 25) * s, b - h + 8 * s, 20 * s, 18 * s, P.pane, 3 * s); box(c, x + 111 * s, b - h + 8 * s, 19 * s, h - 20 * s, bus.state === 'stop' ? P.dark : P.pane, 3 * s); put(c, name, x + 57 * s, b - 20 * s, [120 * s, 30 * s, 60 * s, 20 * s], (q) => words(q, name, 0, 0, Math.round(13.5 * Math.max(s, 0.86)), ink)); [30, 104].forEach((q) => { dot(c, x + q * s, b - 7 * s, 9 * s, P.dark); dot(c, x + q * s, b - 7 * s, 3.6 * s, P.steel); });
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.15,
    layout(w, h, phone) {
      W = w; H = h; small = phone; per = phone ? 2 : 1; const r = canvas.getBoundingClientRect(), b = house.getBoundingClientRect(); L = b.left - r.left; R = L + b.width; F = b.height / 3; B = b.bottom - r.top; s = F / 112; const mid = (L + R) / 2, half = clamp((R - L) * 0.1, 40, 118); up0 = mid - half; up1 = mid + half;
      P = isDark() ? { far: '#171614', path: '#2a2724', road: '#1a1918', dash: '#3a3733', edge: '#4b4039', walls: ['#5b4a74', '#8a4a4f', '#3b6a72', '#8b5a35', '#7b6a45', '#3f5f8a'], ink: 'rgba(20,14,10,.42)', books: ['#d98c5f', '#8fb0a0', '#d9c08a', '#a08bc4'], box: '#c0925c', box2: '#d3a76f', tape: '#8f6a3e', tag: '#f6d58a', leaf: '#7fae7a', lamp: '#ffe09a', glass: 'rgba(255,255,255,.2)', dark: '#17151a', screen: '#8fe0b4', steel: '#2b2622', step: '#8d8279', rail: '#1b1714', sign: '#f1e6d2', signInk: '#33241a', pane: '#33424f', leg: '#241f24' }
        : { far: '#eef0f3', path: '#d9dce1', road: '#c3c7ce', dash: '#e9ebee', edge: '#6a5646', walls: ['#d9cdea', '#f4c4bd', '#bfdfe0', '#f5d3ab', '#f3e4b9', '#c2d6f2'], ink: 'rgba(80,56,38,.34)', books: ['#c9693f', '#5c8f7c', '#d3a24a', '#7f69b0'], box: '#c79a63', box2: '#d9b17c', tape: '#a07743', tag: '#fffaf0', leaf: '#4f8f5c', lamp: '#fff6cf', glass: 'rgba(255,255,255,.62)', dark: '#26242c', screen: '#9be7bf', steel: '#8d857c', step: '#cfc8bf', rail: '#4a3d33', sign: '#3a2a20', signInk: '#fbf1e1', pane: '#cfe0ee', leg: '#454857' };
      put = stamps(canvas.width / W); build(); const was = folk.length; if (!was || STILL) { folk = []; born = 0; ROOMS.forEach((q, i) => { for (let k = 0; k < Math.round(q.n / per); k++) { const p = spawn(0); p.room = i; p.f = q.floor; const [a, z] = inRoom(i); p.x = a + ((k + hash(p.n, 5) * 0.8) / Math.round(q.n / per)) * (z - a); p.legs = []; p.wait = hash(p.n, 11) * 7; p.born = false; } }); } else folk.forEach((p) => { if (p.room >= 0 && !p.legs.length) { const [a, z] = inRoom(p.room); p.x = a + hash(p.n, p.turns) * (z - a); } else if (p.room >= 0) to(p, p.room); });
    },
    frame(c, t, dt) {
      [0, 1].forEach((f) => { escalator(c, t, f, false); escalator(c, t, f, true); });
      let q = 0; folk.forEach((p) => {
        p.walks = false; p.rides = false; if (STILL) return; const leg = p.legs[0], v = 58 * p.pace * s;
        if (leg && leg.f !== undefined) { p.rides = true; p.k = (p.k || 0) + dt / 2.6; p.dir = 1; if (p.k >= 1) { p.f = leg.f; p.x = up1; p.k = 0; p.legs.shift(); } return; }
        // At the till they stand in line.
        const aim = p.room === TILL && p.legs.length < 2 && p.f === 0 ? till() - (14 + q++ * (small ? 9 : 15)) * s : leg?.x; if (aim === undefined) { p.wait -= dt; if (p.wait < 0) next(p); else if (hash(Math.floor(t * 0.5 + p.n), p.n) < 0.12 && p.room !== TILL) { const [a, z] = inRoom(p.room); p.legs = [{ x: clamp(p.x + (hash(p.n, Math.floor(t)) - 0.5) * 120 * s, a, z) }]; } return; }
        const gap = aim - p.x, fast = p.room === -1 || p.born ? 1.7 : 1; if (Math.abs(gap) < 2) { p.x = aim; if (p.room === TILL && p.legs.length) p.legs = []; else if (p.room !== TILL) p.legs.shift(); p.born = false; if (p.room === TILL && Math.abs(aim - (till() - 14 * s)) < 1) { p.wait -= dt * 2.4; if (p.wait < 0) next(p); } } else { p.walks = true; p.dir = Math.sign(gap); p.x += Math.sign(gap) * Math.min(Math.abs(gap), v * fast * dt); }
      });
      if (!STILL) { folk = folk.filter((p) => p.x > -39 && p.x < W + 39); if (people(-2) < ALL / per && t > told) { told = t + 0.5; spawn(-30); } }
      for (let d = 0; d < 3; d++) folk.forEach((p) => { if (p.depth !== d) return; let py = y(p.f) + (d - 1) * 2.4 * s - 5 * s, px = p.x; if (p.rides) { const to1 = p.legs[0].f; px = up0 + (up1 - up0) * p.k; py = y(p.f) + (y(to1) - y(p.f)) * p.k - 4 * s; } else if (p.x < L || p.x > R) py += 12 * s; c.globalAlpha = only >= 0 && p.room !== only ? 0.14 : 1; crowdFigure(put, c, p, px, py, s * 0.78, STILL ? 0 : t, { walk: p.walks, dir: p.dir || (p.n % 2 ? 1 : -1), bag: p.bag, sad: p.sad, leg: P.leg }); }); c.globalAlpha = 1;
      if (!STILL) drive(c, t, dt);
      const n = ROOMS.map((_, i) => people(i) * per), all = STILL ? ALL : n.reduce((a, b) => a + b, 0); counts.forEach((b, i) => set(b, String(STILL ? ROOMS[i].n : n[i]))); const line1 = only < 0 ? LINE.all(all) : LINE.one(STILL ? ROOMS[only].n : n[only], ROOMS[only].page); if (line1 !== spoken) { spoken = line1; says.innerHTML = line1; }
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { only = only === i ? -1 : i; el.toggleAttribute('data-one', only >= 0); keys.forEach((k, j) => k.setAttribute('aria-pressed', String(j === only))); scene.redraw(); }; });
  return run(scene);
}
