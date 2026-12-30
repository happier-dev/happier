// A real workflow as a night ride on a roller coaster, as wide as the screen. The track is the workflow, the train is one run. Code hangs
// three cars on the train, one for each old package. They take three lanes at once, each with its agent on top, and one that fails its tests
// goes round the loop again. The train stands still at your question. Press a step to look inside.
import { facts, mark } from '../markup.js';
import { STILL, TAU, bitmap, clamp, ease, hash, lerp, press, run, set } from '../scene.js';
import { CHOICES, CODE, OLD, STEPS, ending, inside, ships, stays, told } from './steps.js';
import { MAPS, mapFor, ride, shortcut, spot, trace } from './track.js';

const SETTLED = { busy: true, code: true, answer: 'small' }, AUTO = 10, REST = 3.6; // seconds until the question is answered for you, seconds the end stays
/** What you can change, and the step the ride goes on from. */
const SWAPS = [{ key: 'busy', name: 'Tonight', at: 'list', sides: [[true, 'Three are old'], [false, 'Nothing to do']] }, { key: 'code', name: 'Who looks first', at: 'check', sides: [[true, 'Code'], [false, 'An agent']] }];
/** Where the words of a step stand on each map: middle x in the map's units (or left x, with `true`), y and width in pixels. */
const WORDS = {
  start: [[108, 228, 180], [66, 228, 130], [62, 176, 124]], list: [[432, 134, 190], [261, 134, 126], [268, 100, 130]], check: [[840, 134, 400], [560, 134, 346], [195, 304, 346]],
  quiet: [[1204, 266, 220, true], [842, 266, 200, true], [20, 472, 200, true]], each: [[1200, -14, 220, true], [836, -14, 200, true], [20, 494, 190, true]],
  try: [[196, 470, 200], [112, 470, 150], [155, 890, 200]], ask: [[645, 470, 404], [430, 470, 330], [195, 1048, 346]], task: [[1020, 542, 210], [700, 542, 130], [190, 1342, 220]],
  live: [[1380, 376, 112], [924, 376, 92], [132, 1470, 100]], tell: [[1582, 476, 120], [1035, 476, 90], [262, 1524, 110]], always: [[1752, 490, 100], [1162, 490, 84], [214, 1570, 150]],
};
const CROSS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>';
const place = (id) => WORDS[id].map(([x, y, w, left], i) => { const m = 'wnt'[i]; return `--${m}x:${((x / MAPS[['wide', 'mid', 'tall'][i]].unit) * 100).toFixed(2)}%;--${m}y:${y}px;--${m}w:${w}px;--${m}s:${left ? 0 : -50}%`; }).join(';');
const extra = {
  list: () => '<code class="cs__sh">$ pnpm outdated</code>',
  check: () => `<div class="cs__code"><pre>${CODE.map((l) => `<span>${l}</span>`).join('')}</pre><p>${mark('claude')}<span>Read this list. Is anything worth updating? Answer with the names only.</span></p></div>`,
  ask: () => `<p class="cs__ch">${Object.entries(CHOICES).map(([k, n]) => `<button type="button" data-a="${k}">${n}</button>`).join('')}</p>`,
  tell: () => `<p class="cs__say"><b>#shop</b> <span>${told(SETTLED)}</span></p>`,
};
const item = (step) => `<li data-r="${step.id}" data-s="done" style="${place(step.id)}"><button type="button" class="cs__b" aria-expanded="false" aria-controls="cs-${step.id}"><b>${step.name}</b><small>${step.kind(SETTLED)}</small></button>${extra[step.id]?.() ?? ''}<div class="cs__d" id="cs-${step.id}" hidden><button type="button" class="cs__x" aria-label="Close">${CROSS}</button><div>${inside(step, SETTLED)}</div></div></li>`;

export const html = `<div class="cs" data-code><div class="cs__m"><canvas aria-hidden="true"></canvas><ol>${STEPS.map(item).join('')}</ol></div>
  <div class="cs__k">${SWAPS.map((x) => `<div role="group" aria-label="${x.name}"><span>${x.name}</span>${x.sides.map(([, n], i) => `<button type="button" aria-pressed="${!i}">${n}</button>`).join('')}</div>`).join('')}</div>
  <p class="cs__e"><b class="tnum">4 agent turns.</b> <span aria-live="polite">${ending(SETTLED)}</span></p>
  ${facts([['Code first, or an agent first', 'Code finds out that nothing is old, and a quiet night costs 0 agent turns. Ask an agent first and every single night wakes one.'], ['Side by side, or one by one', 'As many lanes at the same time as you allow. One can fail and go round again while the others go on.'], ['Ask me, or go ahead', 'Take the question out, and what passed goes live by itself. Leave it in, and nothing runs while it waits.'], ['Every night is kept', 'History has every step, what it read and what it handed on. You can stop a run on the way; the cleanup still runs.']])}</div>`;

const PAPER = '#fff3df', INK = '#17205c', GREEN = '#9fe0b8', RED = '#f08a84', AMBER = '#ffc35c', DIM = '#3a4795', LIT = '#e4e9ff', CORAL = '#f0a07c';
const HUES = { claude: '#c4552a', codex: '#111111', opencode: '#57534c' };

export function mount(host) {
  const el = host.querySelector('.cs'), canvas = el.querySelector('canvas'), rows = new Map([...el.querySelectorAll('li[data-r]')].map((n) => [n.dataset.r, n])), groups = [...el.querySelectorAll('.cs__k > div')].map((g) => [...g.querySelectorAll('button')]), [turnsNode, saysNode] = el.querySelector('.cs__e').children, codeLines = [...el.querySelectorAll('.cs__code pre span')], bubble = el.querySelector('.cs__say span'), choices = [...el.querySelectorAll('.cs__ch button')], kinds = new Map(STEPS.map((x) => [x.id, rows.get(x.id).querySelector('small')]));
  let s = { busy: true, code: true, answer: '' }, clock = 0, answeredAt = -1, W = 0, H = 0, map, still, cars = [], at = {}, end = Infinity, open = '', images = {}, font = 'sans-serif', stars = [];

  /** The whole night: when each step begins and ends, and where every car is meanwhile. A question lasts until somebody answers. */
  function plan() {
    const gap = map.gap, v = map.unit === 390 ? 430 : W / 2.5; at = {}; end = Infinity;
    const loco = { way: trace(map, W, s.busy ? ride(map, -1, false) : shortcut(map), 0), loco: true }; cars = [loco];
    const go = (car, t0, d, fast = 1) => { const from = car.k.at(-1)[1], t1 = t0 + Math.max(0.45, Math.abs(d - from) / v / fast); car.k.push([t0, from], [t1, d]); return t1; }, stop = (car, name, back = 0) => car.way.at(name) - back * gap;
    loco.k = [[0, stop(loco, 'start')]]; at.start = [0, 1.8]; let t = go(loco, 1.8, stop(loco, 'list')); at.list = [t, t + 1.9];
    t = go(loco, t + 1.9, stop(loco, 'check')); at.check = [t, t + (s.code ? 4.4 : 3.2)]; const born = t + (s.code ? 3 : 1.9); t = at.check[1]; at.quiet = [t, t + 0.9]; t += 0.9;
    if (!s.busy) { const to = go(loco, t, stop(loco, 'always'), 1.5); at.always = [to, to + 2.4]; go(loco, to + 2.4, loco.way.long - 30); end = to + 4; return; }
    const pack = OLD.map(([name, by, , , need], i) => ({ name, by, need, i, born, way: trace(map, W, ride(map, i, stays(s).includes(i)), need) })); cars.push(...pack); pack.forEach((car) => { car.k = [[0, stop(loco, 'check', 0) + (3 - car.i) * gap]]; });
    // The whole train rolls up to the points; then each package takes its own lane, and the engine waits for the last one.
    const roll = stop(loco, 'before') - loco.k.at(-1)[1], there = go(loco, t, stop(loco, 'before')); at.each = [there, 0];
    const passed = pack.map((car, i) => { const from = car.k[0][1]; car.k.push([t, from], [there, from + roll], [there + [3.2, 6, 4.4][i], stop(car, 'lane')]); return car.k.at(-1)[0]; }); at.each[1] = Math.max(...passed) + 0.5; t = at.each[1];
    /** The packages in front, one behind the other, and the engine after them. */
    const train = (list, name, from) => Math.max(...list.map((car, n) => go(car, from + n * 0.12, stop(car, name, n))), go(loco, from + list.length * 0.12, stop(loco, name, list.length)));
    t = train(pack, 'try', t); at.try = [t, t + 2.8]; t = train(pack, 'ask', t + 2.8); at.ask = [t, Infinity]; if (answeredAt < 0) return;
    at.ask[1] = Math.max(t + 0.1, answeredAt); t = at.ask[1] + 0.7; const live = ships(s).map((i) => pack[i]), left = stays(s).map((i) => pack[i]);
    if (left.length) { const to = Math.max(...left.map((car, n) => go(car, t + n * 0.12, stop(car, 'task', n)))); train(live, 'base', t + 0.3); at.task = [to, to + 1.7]; t = to + 1.7; } else t = train(live, 'base', t);
    if (live.length) {
      const climb = stop(loco, 'live') - stop(loco, 'base'), group = [...live, loco]; at.live = [t, t + 5];
      group.forEach((car) => { const foot = car.k.at(-1)[1]; car.k.push([t, foot], [t + 1.1, foot + climb * 0.6], [t + 1.4, foot + climb * 0.6], [t + 2.2, foot], [t + 2.7, foot], [t + 4, foot + climb]); }); t += 5;
    }
    t = train(live, 'tell', t); at.tell = [t, t + 2.6]; t = go(loco, t + 2.6, stop(loco, 'always')); live.forEach((car, n) => go(car, at.tell[1], stop(car, 'always') + (live.length - n) * gap)); at.always = [t, t + 2.2];
    [...live, loco].forEach((car) => go(car, t + 2.2, car.way.long - 30)); end = t + 3.4;
  }
  const where = (car, t) => { const k = car.k; let i = k.length - 1; while (i > 0 && t < k[i][0]) i--; if (i === k.length - 1) return k[i][1]; const [t0, a] = k[i], [t1, b] = k[i + 1]; return a === b ? a : lerp(a, b, ease((t - t0) / (t1 - t0))); };
  const turns = () => (s.code || clock < at.check[0] ? 0 : 1) + (at.each && clock >= at.each[0] ? OLD.reduce((n, [, , , , need], i) => n + clamp(Math.floor(rounds(cars[i + 1], where(cars[i + 1], clock))) + 1, 1, need), 0) : 0);
  const rounds = (car, d) => { const r = TAU * map.loop, first = car.way.at('lane') - (map.stops.lane - map.fan[car.i][3]) * (W / map.unit) - car.need * r; return (d - first) / r; };

  /** Everything that never moves: the ground, the trestles and the dark tracks. */
  function build(dpr) {
    still = document.createElement('canvas'); still.width = canvas.width; still.height = canvas.height; const c = still.getContext('2d'); c.scale(dpr, dpr); const ways = [...OLD.map((_, i) => trace(map, W, ride(map, i, i === 1), 1)), trace(map, W, shortcut(map), 0)];
    stars = Array.from({ length: Math.round(W / 26) }, (_, i) => [hash(i, 1) * W, hash(i, 2) * H * 0.96, 0.6 + hash(i, 3) * 0.9]); c.fillStyle = 'rgba(228,233,255,.34)'; stars.forEach(([x, y, r]) => { c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); });
    c.strokeStyle = '#26317a'; ways.slice(0, 3).forEach((way) => { let last = -99, foot = 0; way.x.forEach((x, i) => { if (way.cut[i]) last = -99; if (Math.abs(x - last) < 26 || x < last) return; const y = way.y[i], ground = map.ground.find((g) => g >= y - 1) ?? H; c.lineWidth = 2; c.beginPath(); c.moveTo(x, y); c.lineTo(x, ground); c.stroke(); if (last > -90) { c.lineWidth = 1; c.beginPath(); for (let g = ground; g > Math.max(y, foot) + 26; g -= 44) { c.moveTo(last, g); c.lineTo(x, g - 30); } c.stroke(); } last = x; foot = y; }); });
    c.fillStyle = '#26317a'; map.ground.forEach((y) => c.fillRect(0, y + 3, W, 2)); ways.forEach((way) => rail(c, way, way.long, DIM, 5));
  }
  function rail(c, way, to, colour, wide, from = 0) { c.strokeStyle = colour; c.lineWidth = wide; c.lineCap = 'round'; c.lineJoin = 'round'; c.beginPath(); for (let i = 0; i < way.x.length && way.s[i] <= to; i++) if (way.s[i] >= from) { if (way.cut[i]) c.moveTo(way.x[i], way.y[i]); else c.lineTo(way.x[i], way.y[i]); } c.stroke(); }
  const box = (c, x, y, w, h, r, fill) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  const words = (c, text, x, y, size, fill, align = 'center', weight = 500) => { c.font = `${weight} ${size}px ${font}`; c.textAlign = align; c.textBaseline = 'middle'; c.fillStyle = fill; c.fillText(text, x, y); };

  function drawCar(c, car, d, t) {
    const long = map.long, [x, y, lean] = spot(car.way, d); if (x < -long || x > W + long) return; const grown = car.loco ? 1 : ease((t - car.born) / 0.5); if (grown <= 0) return;
    c.save(); c.translate(x, y - 3); c.rotate(lean); c.scale(grown, grown);
    if (car.loco) {
      const glow = c.createLinearGradient(long / 2, 0, long / 2 + 90, 0); glow.addColorStop(0, 'rgba(255,240,200,.42)'); glow.addColorStop(1, 'rgba(255,240,200,0)');
      if (d >= where(cars[1] ?? car, t) - 1 || !cars[1] || t < cars[1].born) { c.fillStyle = glow; c.beginPath(); c.moveTo(long / 2 - 2, -17); c.lineTo(long / 2 + 90, -40); c.lineTo(long / 2 + 90, 4); c.lineTo(long / 2 - 2, -10); c.fill(); }
      box(c, -long / 2, -24, long, 19, 7, CORAL); box(c, -long / 2, -40, long * 0.46, 22, 6, CORAL); box(c, -long / 2 + 5, -35, long * 0.46 - 10, 10, 3, INK); box(c, long / 2 - 16, -33, 8, 11, 2, CORAL); box(c, long / 2 - 5, -18, 5, 8, 2, '#fff2c4');
    } else {
      const r = rounds(car, d), inLanes = t >= at.each[0], failed = inLanes && car.need > 1 && r > 0.95 && r < car.need - 0.05, ok = inLanes && r >= car.need - 0.05;
      box(c, -long / 2, -25, long, 20, 7, failed ? RED : ok ? (stays(s).includes(car.i) && t > (at.task?.[0] ?? Infinity) ? '#c9d2ff' : GREEN) : PAPER); words(c, car.name, 0, -14.5, map.unit === 1840 ? 13 : 12, INK, 'center', 600);
      if (inLanes && t < at.each[1] + 0.3) { const k = ease((t - at.each[0]) / 0.3) * (1 - ease((t - at.each[1]) / 0.3)); c.globalAlpha = k; c.fillStyle = '#fff'; c.beginPath(); c.arc(0, -38, 12.5, 0, TAU); c.fill(); if (images[car.by]) c.drawImage(images[car.by], -8, -46, 16, 16); c.globalAlpha = 1; }
    }
    c.fillStyle = LIT; for (const w of [-1, 1]) { c.beginPath(); c.arc(w * (long / 2 - 11), -3, 4, 0, TAU); c.fill(); } c.restore();
  }
  /** The value the last step handed on, written over the engine. */
  function tag(c, text, d, k) { if (!text || k <= 0) return; const [x, y] = spot(cars[0].way, d); c.font = `500 13px ${font}`; const w = c.measureText(text).width + 18, left = clamp(x - w / 2, 6, W - w - 6), top = y - 76 + (1 - k) * 12; c.globalAlpha = k; box(c, left, top, w, 25, 8, GREEN); c.beginPath(); c.moveTo(x - 5, top + 24); c.lineTo(x + 5, top + 24); c.lineTo(x, top + 31); c.fill(); words(c, text, left + w / 2, top + 13, 13, '#0f2a1b'); c.globalAlpha = 1; }

  const scene = {
    el, canvas, threshold: 0.12, still: 1,
    async layout(w, h, _, dpr) {
      const next = mapFor(w); font = getComputedStyle(el).fontFamily; W = w; H = h; map = next; plan(); if (STILL) settle(); build(dpr);
      images = Object.fromEntries(await Promise.all(Object.entries(HUES).map(async ([id, hue]) => [id, await bitmap(id, 48, hue)])));
    },
    frame(c, _, dt) {
      clock += dt; if (!STILL && at.ask && !s.answer && clock > at.ask[0] + AUTO) answer('small'); if (!STILL && clock > end + REST) { s.answer = ''; answeredAt = -1; clock = 0; plan(); }
      const t = clock, k = W / map.unit, now = STEPS.findLast((x) => at[x.id] && t >= at[x.id][0]), over = t >= (at.always?.[1] ?? Infinity), [bx, by] = map.bar;
      c.drawImage(still, 0, 0, W, H);
      const front = cars.map((car) => where(car, t)); cars.forEach((car, i) => { if (car.loco ? true : t >= at.each[0]) rail(c, car.way, front[i], LIT, 5); });
      // The points: which way the train will take.
      const chosen = t > at.quiet[0] + 0.3, points = spot(cars[0].way, cars[0].way.at('check') - map.stops.check * k + (map.stops.before + 26) * k); if (chosen) { c.save(); c.translate(points[0], points[1]); c.rotate(s.busy ? -0.35 : 0.8); box(c, 0, -3, 34, 6, 3, AMBER); c.restore(); }
      // The clock that starts it, just before two.
      const [cx, cy, cr] = map.clock, ring = t < 1.8 && t > 1.1 ? Math.sin(t * 60) * 2 : 0; c.save(); c.translate(cx * k + ring, cy); c.fillStyle = '#8fe0d2'; c.beginPath(); c.arc(0, 0, cr, 0, TAU); c.fill(); for (const side of [-1, 1]) { c.beginPath(); c.arc(side * cr * 0.66, -cr * 0.86, cr * 0.26, 0, TAU); c.fill(); } c.fillStyle = INK; c.beginPath(); c.arc(0, 0, cr - 6, 0, TAU); c.fill();
      const hour = 2 - (1 - ease(t / 1.1)) * 0.7; c.strokeStyle = LIT; c.lineCap = 'round'; for (const [turn, reach, wide] of [[hour / 12, 0.44, 4], [hour % 1, 0.62, 3]]) { c.lineWidth = wide; c.beginPath(); c.moveTo(0, 0); c.lineTo(Math.sin(turn * TAU) * cr * reach, -Math.cos(turn * TAU) * cr * reach); c.stroke(); } c.restore();
      // Your barrier, the tries on the hill, and the flag at the end.
      const up = at.ask && s.answer ? ease((t - at.ask[1]) / 0.6) : 0, waits = !!at.ask && t >= at.ask[0] && !s.answer; c.save(); c.translate(bx * k, by - 4); box(c, -4, -34, 8, 38, 3, LIT); c.translate(0, -30); c.rotate(-up * 1.35); box(c, -4, -4, 8, 8, 4, AMBER); c.strokeStyle = waits || !up ? AMBER : GREEN; c.lineWidth = 6; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, 26 * (1 - up) + 0.1); c.moveTo(0, 0); c.lineTo(up * 40, 0); c.stroke(); c.restore();
      const [l0, l1, ly] = map.live; [[0, RED, 1.1], [1, GREEN, 4], [2, LIT, 1e9]].forEach(([i, hue, when]) => { c.fillStyle = at.live && t > at.live[0] + when ? hue : '#5563b4'; c.beginPath(); c.arc(((l0 + l1) / 2) * k + (i - 1) * 16, ly + 74, 4.5, 0, TAU); c.fill(); });
      const [fx, fy] = map.flag; box(c, fx * k, fy - 74, 3, 74, 1, LIT); c.fillStyle = over ? GREEN : '#5563b4'; c.beginPath(); c.moveTo(fx * k + 3, fy - 74); c.lineTo(fx * k + 30, fy - 65 + (STILL ? 0 : Math.sin(t * 4) * 1.5)); c.lineTo(fx * k + 3, fy - 54); c.fill();
      cars.map((car, i) => [car, front[i]]).reverse().forEach(([car, d]) => drawCar(c, car, d, t));
      shop(c, k, t);
      const last = STEPS.findLast((x) => at[x.id] && x.id !== 'always' && x.id !== 'quiet' && t >= at[x.id][1] - (x.id === 'check' ? 1.2 : 0.4)), since = last ? t - at[last.id][1] + 0.4 : 0; if (last && !(at.ask && last.id === 'ask' && !s.answer)) tag(c, last.out(s), front[0], ease(since / 0.4) * (1 - ease((t - end) / 0.4)) * (last.id === 'each' ? 1 - ease((t - at.try[0] + 0.9) / 0.4) : at.tell && t < at.tell[1] ? 1 - ease((t - at.tell[0] + 0.4) / 0.3) : 1));
      say(t, now, over);
    },
  };
  /** Rye & Co. for one night: a shop the train drives into. Its three windows are the three steps inside. */
  function shop(c, k, t) {
    const [a, b, y] = map.shop, x = a * k, w = (b - a) * k, top = y - 104, busy = at.try && t >= at.try[0], open2 = at.try && t >= at.try[0] - 2 && t < (at.always?.[0] ?? Infinity) + 0.8, n = Math.max(5, Math.round(w / 26)), stripe = w / n;
    c.fillStyle = open2 ? 'rgba(255,195,92,.2)' : 'rgba(201,210,255,.08)'; c.fillRect(x, top + 24, w, 104 - 28); c.fillStyle = open2 ? AMBER : '#5563b4'; c.fillRect(x, top + 24, 4, 76); c.fillRect(x + w - 4, top + 24, 4, 76);
    for (let i = 0; i < n; i++) { c.fillStyle = i % 2 ? (open2 ? PAPER : '#7883c8') : (open2 ? '#d9674a' : '#46539f'); c.beginPath(); c.roundRect(x - 6 + i * (stripe + 12 / n), top, stripe + 12 / n, 30, [0, 0, 9, 9]); c.fill(); }
    box(c, x + w / 2 - 46, top - 22, 92, 20, 6, open2 ? PAPER : '#46539f'); words(c, 'Rye & Co.', x + w / 2, top - 11.5, 12.5, open2 ? INK : '#c9d2ff', 'center', 600);
    [0, 1, 2].forEach((i) => { const done = busy && t > at.try[0] + 0.85 * (i + 1); c.fillStyle = done ? GREEN : busy && t > at.try[0] + 0.85 * i ? PAPER : '#5563b4'; c.beginPath(); c.arc(x + w / 2 + (i - 1) * 26, top + 44, 6.5, 0, TAU); c.fill(); if (done) { c.strokeStyle = '#0f2a1b'; c.lineWidth = 1.8; c.beginPath(); const mx = x + w / 2 + (i - 1) * 26; c.moveTo(mx - 3, top + 44); c.lineTo(mx - 0.8, top + 46.3); c.lineTo(mx + 3.2, top + 41.6); c.stroke(); } });
  }
  /** The words around the ride follow it. */
  function say(t, now, over) {
    const mine = STEPS.indexOf(now), quiet = !s.busy && t >= at.quiet[1] - 0.4;
    STEPS.forEach((x, i) => { const span = at[x.id], gone = !span && (i < mine || over || quiet || (x.id === 'task' && t >= (at.ask?.[1] ?? Infinity)) || (x.id === 'live' && s.answer === 'none')), state = gone ? 'skip' : !span || t < span[0] ? 'next' : t < span[1] ? (x.id === 'ask' ? 'you' : 'run') : x.id === 'quiet' && s.busy ? 'skip' : 'done', row = rows.get(x.id); if (row.dataset.s !== state) row.dataset.s = state; });
    const into = t - at.check[0]; codeLines.forEach((n, i) => n.toggleAttribute('data-on', s.code && into > 0 && t < at.check[1] && (i === 0 ? into < 1 : i === 1 ? into >= 1 && into < 1.9 : i < 4 ? into >= 1.9 && (into < 2.9 || !s.busy) : into >= 2.9 && s.busy)));
    choices.forEach((b) => { const on = !!at.ask && t >= at.ask[0] && !s.answer; if (b.inert === on) b.inert = !on; b.toggleAttribute('data-on', s.answer === b.dataset.a); });
    const text = told(s.answer || !s.busy ? s : SETTLED); if (bubble.dataset.t !== text) { bubble.dataset.t = text; bubble.innerHTML = text; }
    set(kinds.get('check'), STEPS[2].kind(s)); const n = turns(); set(turnsNode, `${n} agent ${n === 1 ? 'turn' : 'turns'}.`); set(saysNode, over || (STILL && (s.answer || !s.busy)) ? ending(s) : at.ask && t >= at.ask[0] && !s.answer ? 'It waits for your answer.' : t < 1.8 ? 'It is nearly two.' : `${now.name.replace(/[.?]$/, '')}…`);
  }
  /** Nothing moves: the ride is shown at your question, on the hill, or on its way out. */
  function settle() { clock = !s.busy ? at.always[0] - 0.9 : s.answer ? (at.tell?.[0] ?? 0) + 1 : at.ask[0] + 0.1; }
  function answer(what) { s.answer = what; answeredAt = clock; plan(); if (STILL) settle(); }
  choices.forEach((b) => { b.onclick = () => { answer(b.dataset.a); scene.redraw(); }; });
  SWAPS.forEach((x, g) => groups[g].forEach((b, i) => { b.onclick = () => { s = { ...s, [x.key]: x.sides[i][0], answer: '' }; answeredAt = -1; press(groups[g], i); el.toggleAttribute('data-code', s.code); look(''); plan(); if (STILL) settle(); else clock = at[x.at][0]; scene.redraw(); }; }));

  /** Open a step beside its place on the track, or close it. */
  function look(id) {
    if (open) { const was = rows.get(open); was.removeAttribute('data-open'); was.querySelector('.cs__d').hidden = true; was.firstElementChild.setAttribute('aria-expanded', 'false'); } open = id === open ? '' : id; if (!open) return;
    const row = rows.get(open), panel = row.querySelector('.cs__d'); panel.lastElementChild.innerHTML = inside(STEPS.find((x) => x.id === open), s); panel.hidden = false; row.setAttribute('data-open', ''); row.firstElementChild.setAttribute('aria-expanded', 'true');
    const box2 = row.getBoundingClientRect(), frame = canvas.getBoundingClientRect(), left = clamp(box2.x + box2.width / 2 - panel.offsetWidth / 2, 14, W - panel.offsetWidth - 14), below = row.firstElementChild.offsetHeight + 10, room = frame.bottom + 90 - box2.y - below;
    panel.style.left = `${left - box2.x}px`; panel.style.top = room >= panel.offsetHeight ? `${below}px` : `${-panel.offsetHeight - 10}px`;
  }
  rows.forEach((row, id) => { row.firstElementChild.onclick = (e) => { e.stopPropagation(); look(id); }; row.querySelector('.cs__x').onclick = () => { look(id); row.firstElementChild.focus(); }; });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) { rows.get(open).firstElementChild.focus(); look(open); } }); document.addEventListener('click', (e) => { if (open && !rows.get(open).contains(e.target)) look(open); });
  return run(scene);
}
