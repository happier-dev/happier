// A warehouse at night, as wide as the screen. The shelves are your backlog; what wears an agent-ok label may be fetched. Every forklift
// takes one parcel, never one that somebody else has, brings it to the workshop and comes back with a pull request for the morning.
// Press a parcel to put the label on it, or to take it off again.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, lerp, run } from '../scene.js';
import { C, NAMES, PAINT, box, disc, line, logos, piece, poly, robot, words } from './parts.js';

/** The parcels, by shelf from the left. `ok` has the label, `high` is an incident, `after` waits for another one. */
const ISSUES = [
  { name: 'Retry idempotent payment intents on 409', from: 'github', ok: 1 }, { name: 'Dark mode: date picker unreadable on Android 14', from: 'github' }, { name: 'Silence the flapping disk alert on build-02', from: 'linear', ok: 1 }, { name: 'Export CSV drops emoji', from: 'github' },
  { name: 'Checkout stays disabled', from: 'sentry', ok: 1, high: 1 }, { name: 'Sidebar flickers on resize', from: 'github' }, { name: 'Refunds miss the ledger', from: 'linear', ok: 1 }, { name: 'Show the server total in the order email', from: 'github' },
  { name: 'Retry the flaky WebKit job on Safari 17', from: 'github', ok: 1 }, { name: 'Add retry to the webhook sender', from: 'jira' }, { name: 'Reconcile partial refunds', from: 'linear', ok: 1, after: 6 }, { name: 'Keyboard shortcut for archive', from: 'github' },
];
const DRIVERS = ['codex', 'claude', 'antigravity', 'opencode'], SPEED = 560, LIFT = 0.45, WORK = 1.4, NIGHT = 26, REST = 4.2;
const clock = (t) => { const m = Math.round((22 * 60 + clamp(t / NIGHT) * 9 * 60) / 5) * 5 % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const took = (who, i) => `<b>${NAMES[who]}</b> took “${ISSUES[i].name}”. Nobody else can.`, morning = (n) => `<b>07:00.</b> ${n} pull request${n === 1 ? '' : 's'} for breakfast.`, HINT = '<b>Press a parcel</b> to label it agent-ok.';
export const html = `<div class="fy-n"><canvas aria-hidden="true"></canvas>${ISSUES.map((x, i) => `<button type="button" data-n="${i}" aria-pressed="${!!x.ok}" aria-label="${x.name}, agent-ok"></button>`).join('')}<p class="fy-say ed-reserve"><span aria-live="polite">${morning(6)}</span>${reserveHTML([took('antigravity', 1), took('claude', 8), HINT, morning(6)])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.fy-n'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('p span');
  let W, H, k, small, faces, back, floor, spots = [], trucks, state, done = [], time = 0, door, dock;
  const say = (h) => { if (text.dataset.v !== h) { text.dataset.v = h; text.innerHTML = h; scene.said = time; } };
  const begin = () => { time = 0; done = []; state = ISSUES.map((x) => ({ ok: !!x.ok, where: 'shelf', back: 0 })); trucks = DRIVERS.slice(0, small ? 3 : 4).map((id, i) => ({ id, lane: i * 4 * k, pace: 1 - i * 0.07, x: W * (small ? 0.14 + i * 0.36 : 0.2 + i * 0.2) + (i % 2) * 40 * k, to: 0, face: 1, up: 0, job: null, does: 'idle', t: -0.25 * i, load: null })); keys.forEach((b, i) => b.setAttribute('aria-pressed', String(state[i].ok))); };
  const open = (i) => state[i].ok && state[i].where === 'shelf' && (ISSUES[i].after === undefined || state[ISSUES[i].after].where === 'done');
  const pick = () => { const list = ISSUES.map((_, i) => i).filter(open); return list.find((i) => ISSUES[i].high) ?? list[0]; };
  keys.forEach((b, i) => { b.onclick = () => { if (state[i].where !== 'shelf') return; state[i].ok = !state[i].ok; b.setAttribute('aria-pressed', String(state[i].ok)); say(state[i].ok ? `<b>Labelled.</b> The next free agent takes “${ISSUES[i].name}”.` : `<b>Label off.</b> “${ISSUES[i].name}” stays yours.`); scene.hush = 3; scene.redraw(); }; });
  function parcel(c, x, y, s, i, { tag = false, high = false, lock = false } = {}) {
    const w = 78 * s, h = 60 * s, hue = ['#c08a55', '#b17c49', '#cb9862'][i % 3]; box(c, x - w / 2, y - h, w, h, hue, 4 * s); c.fillStyle = 'rgba(255,240,210,.3)'; c.fillRect(x - 7 * s, y - h, 14 * s, h); box(c, x - w / 2 + 7 * s, y - h + 8 * s, 27 * s, 27 * s, C.paper, 4 * s); const im = faces[ISSUES[i].from]; if (im) c.drawImage(im, x - w / 2 + 11.5 * s, y - h + 12.5 * s, 18 * s, 18 * s);
    if (high) { box(c, x + 5 * s, y - 19 * s, 31 * s, 14 * s, C.red, 3 * s); words(c, 'High', x + 20.5 * s, y - 11.5 * s, 10.5 * s, '#fff'); }
    if (tag) { c.save(); c.translate(x + w / 2 - 9 * s, y - h + 4 * s); c.rotate(0.12); line(c, [[0, -3 * s], [0, 7 * s]], '#fff3d6', 1.5 * s); poly(c, [[-23 * s, 13 * s], [-17 * s, 6 * s], [25 * s, 6 * s], [25 * s, 22 * s], [-23 * s, 22 * s]], C.sun); words(c, 'agent-ok', 2 * s, 14.5 * s, 9.5 * s, C.ink, { weight: 700 }); c.restore(); }
    if (lock) { box(c, x - w / 2 - 3 * s, y - 26 * s, w + 6 * s, 7 * s, '#8d95bd', 2); box(c, x - 10 * s, y - 31 * s, 20 * s, 17 * s, '#dfe3f5', 4 * s); c.strokeStyle = '#dfe3f5'; c.lineWidth = 3 * s; c.beginPath(); c.arc(x, y - 31 * s, 6 * s, Math.PI, 0); c.stroke(); }
  }
  /** A forklift from the side; its fork is `up` above the floor, and whoever drives has a logo for a face. */
  function truck(c, v, t) {
    const s = k * (small ? 0.86 : 1.05), y = floor + v.lane, bump = v.speed ? Math.sin(t * 24 + v.x * 0.1) * 0.7 * s : 0; c.save(); c.translate(v.x, y + bump); c.scale(v.face, 1); const hue = PAINT[v.id];
    if (v.speed) { const g = c.createLinearGradient(40 * s, 0, 190 * s, 0); g.addColorStop(0, 'rgba(255,236,180,.34)'); g.addColorStop(1, 'rgba(255,236,180,0)'); c.fillStyle = g; c.beginPath(); c.moveTo(38 * s, -34 * s); c.lineTo(190 * s, -58 * s); c.lineTo(190 * s, 0); c.lineTo(38 * s, -22 * s); c.fill(); }
    line(c, [[46 * s, -8 * s], [46 * s, -Math.max(88 * s, v.up + 26 * s)]], '#717aa6', 6 * s); line(c, [[52 * s, -5 * s - v.up], [98 * s, -5 * s - v.up]], '#dfe3f5', 5 * s); line(c, [[52 * s, -5 * s - v.up], [52 * s, -34 * s - v.up]], '#dfe3f5', 5 * s);
    c.save(); c.scale(v.face, 1); robot(c, v.id, -4 * s * v.face, -34 * s, 62 * s, faces, {}); c.restore();
    line(c, [[-34 * s, -40 * s], [-30 * s, -102 * s], [26 * s, -102 * s], [34 * s, -40 * s]], '#3a4172', 4.5 * s); box(c, -48 * s, -46 * s, 88 * s, 34 * s, C.sun, [14 * s, 8 * s, 6 * s, 10 * s]); box(c, -48 * s, -27 * s, 88 * s, 6 * s, '#d8952a'); disc(c, -30 * s, -108 * s, 5 * s, Math.sin(t * 9 + v.x) > 0 ? '#ff9d5c' : '#8a4b2c'); for (const d of [-30, 24]) { disc(c, d * s, -11 * s, 12 * s, '#0f1330'); disc(c, d * s, -11 * s, 5 * s, '#8d95bd'); } box(c, -52 * s, -44 * s, 6 * s, 28 * s, hue, 2);
    c.restore();
    if (v.load) { const lx = v.x + v.face * 76 * s, ly = floor + v.lane - 8 * s - v.up; if (v.load.pr) piece(c, 6, lx, ly, 56 * s, faces); else parcel(c, lx, ly, k * (small ? 0.72 : 0.95), v.load.i, { tag: true, high: !!ISSUES[v.load.i].high }); }
  }
  function build(dpr) {
    back = document.createElement('canvas'); back.width = W * dpr; back.height = H * dpr; const c = back.getContext('2d'); c.scale(dpr, dpr); box(c, 0, floor, W, H - floor, '#0d1130'); c.fillStyle = 'rgba(244,185,66,.5)'; for (let x = 0; x < W; x += 60) c.fillRect(x, floor + 22 * k, 34, 3);
    const levels = [...new Set(spots.map((s) => s.y))]; for (const y of levels) { box(c, dock, y, door - dock, 9 * k, '#e2703f'); c.fillStyle = 'rgba(0,0,0,.18)'; c.fillRect(dock, y + 6 * k, door - dock, 3 * k); } const bay = (door - dock) / Math.max(2, Math.round((door - dock) / (230 * k))); for (let x = dock; x <= door + 1; x += bay) { box(c, x - 5 * k, levels[0] - 92 * k, 10 * k, floor - levels[0] + 92 * k, '#3d4680', 2); c.fillStyle = 'rgba(255,255,255,.12)'; for (let y = levels[0] - 80 * k; y < floor; y += 17 * k) c.fillRect(x - 1.5 * k, y, 3 * k, 6 * k); }
    // Boxes nobody has looked at yet fill the rest of the shelves.
    const s = spots[0].s; for (const y of levels) for (let x = dock + 24 * k, i = 0; x < door - 20 * k; x += 47 * k, i++) if (!spots.some((p) => p.y === y && Math.abs(p.x - x) < 64 * s) && hash(i, y) > 0.22) { const w = (30 + hash(i, 2) * 16) * k, h = (24 + hash(i, 3) * 30) * k; box(c, x - w / 2, y - h, w, h, '#2c3468', 3); }
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.2, hush: 0,
    async layout(w, h, phone, dpr) {
      const had = W; W = w; H = h; small = w < 820; k = small ? 0.74 : clamp(W / 1700, 0.86, 1.04); floor = H - 74 * k; door = W - (small ? 0 : W * 0.075); dock = small ? 0 : W * 0.11; faces = await logos(56 * dpr); const s = small ? 0.8 : 1.12 * k, cols = small ? 4 : 6, rows = 12 / cols, pitch = small ? 88 : 126 * k;
      spots = ISSUES.map((_, i) => { const r = Math.floor(i / cols), n = i % cols; return { x: dock + ((n + 0.5) / cols) * (door - dock), y: floor - (small ? 118 : 146 * k) - (rows - 1 - r) * pitch, s }; }); keys.forEach((b, i) => { const p = spots[i]; b.style.cssText = `left:${(p.x - 46 * s).toFixed(0)}px;top:${(p.y - 72 * s).toFixed(0)}px;width:${(92 * s).toFixed(0)}px;height:${(76 * s).toFixed(0)}px`; });
      build(dpr); if (!trucks || Math.abs(had - W) > 40) { begin(); if (STILL) { time = NIGHT; done = Array.from({ length: 6 }, (_, i) => i); state.forEach((x, i) => { if (x.ok) x.where = 'done'; }); } }
    },
    frame(c, t, dt) {
      time += dt; scene.hush = Math.max(0, scene.hush - dt); const day = ease((time / NIGHT - 0.72) / 0.28), left = state.some((_, i) => open(i)) || trucks.some((v) => v.does !== 'idle'), over = time > NIGHT && !left; if (over && !STILL && time > Math.max(NIGHT, scene.end ??= time) + REST) { scene.end = undefined; begin(); }
      // The sky behind the roof windows: night, then the first light.
      const sky = c.createLinearGradient(0, 0, 0, H * 0.4); sky.addColorStop(0, day > 0 ? `rgb(${lerp(38, 92, day)},${lerp(50, 120, day)},${lerp(132, 200, day)})` : '#263284'); sky.addColorStop(1, `rgb(${lerp(58, 246, day)},${lerp(74, 176, day)},${lerp(168, 128, day)})`); const wh = 58 * k, n = small ? 3 : 7, ww = W / n; for (let i = 0; i < n; i++) { c.save(); c.beginPath(); c.roundRect(i * ww + 14 * k, 10 * k, ww - 28 * k, wh, 6); c.clip(); c.fillStyle = sky; c.fillRect(i * ww, 0, ww, wh + 20); if (day < 0.6) { c.globalAlpha = 1 - day / 0.6; for (let q = 0; q < 6; q++) disc(c, i * ww + hash(i * 7 + q, 1) * ww, 14 * k + hash(i * 7 + q, 2) * wh, 1.2, '#dfe5ff'); c.globalAlpha = 1; } c.restore(); }
      const mx = lerp(W * 0.62, W * 0.2, clamp(time / NIGHT)); if (day < 0.8) { c.save(); c.beginPath(); for (let i = 0; i < n; i++) c.roundRect(i * ww + 14 * k, 10 * k, ww - 28 * k, wh, 6); c.clip(); c.globalAlpha = 1 - day; disc(c, mx, 38 * k, 17 * k, '#f3eccb'); disc(c, mx + 8 * k, 33 * k, 14 * k, '#2c3a90'); c.restore(); }
      c.drawImage(back, 0, 0, W, H); if (!small) { gate(c, 0, dock, '#ffc98a', 'Ready for review', 0.35 + day * 0.65); gate(c, door, W, '#8fd3ff', 'Workshop', 0.7); }
      state.forEach((x, i) => { if (x.where !== 'shelf' && x.where !== 'grip') return; const p = spots[i], lock = ISSUES[i].after !== undefined && state[ISSUES[i].after].where !== 'done'; c.globalAlpha = x.ok ? 1 : 0.72; parcel(c, p.x, p.y, p.s, i, { tag: x.ok, high: !!ISSUES[i].high, lock }); c.globalAlpha = 1; });
      done.forEach((_, i) => { const per = small ? 3 : 2; piece(c, 6, small ? 26 + (i % 6) * 30 : dock * 0.32 + (i % per) * 62 * k, floor + (small ? 48 * k : 0) - (small ? 0 : Math.floor(i / per) * 50 * k), (small ? 36 : 56) * k, faces); });
      trucks.forEach((v) => { drive(v, dt); truck(c, v, t); });
      keys.forEach((b, i) => { const off = state[i].where !== 'shelf'; if (b.disabled !== off) b.disabled = off; }); if (over) say(morning(done.length)); else if (!STILL && time - (scene.said ?? 0) > 3.4) say(HINT); const stamp = clock(time); words(c, stamp, W / 2, floor + 46 * k, (small ? 24 : 26) * k, '#ffd37a', { weight: 600 });
    },
  };
  function gate(c, x0, x1, hue, name, glow) { const top = floor - 214 * k, w = x1 - x0; box(c, x0 - 6, top, w + 12, floor - top, '#0d1130', [10, 10, 0, 0]); c.globalAlpha = glow; box(c, x0 + (x0 ? 10 * k : -9), top + 12 * k, w - (x0 ? 0 : 4 * k), floor - top - 12 * k, hue, [8, 8, 0, 0]); c.globalAlpha = 1; box(c, x0 + 6 * k, top - 34 * k, Math.max(w - 12 * k, 60), 28 * k, '#27305e', 6); words(c, name, x0 + w / 2, top - 19.5 * k, 13.5 * k, '#fff'); }
  /** One forklift: it goes to its parcel, lifts it, drives it to the workshop, and brings back what was made of it. */
  function drive(v, dt) {
    v.t += dt; const s = k * (small ? 0.86 : 1.05), reach = 76 * s, near = (x) => { const d = x - v.x; v.face = Math.abs(d) > 2 ? Math.sign(d) : v.face; const step = SPEED * v.pace * (small ? 0.42 : k) * dt; v.speed = Math.abs(d) > step ? 1 : 0; v.x += clamp(d, -step, step); return !v.speed; }, next = (does) => { v.does = does; v.t = 0; }; if (v.does !== 'to' && v.does !== 'in' && v.does !== 'out') v.speed = 0;
    if (v.does === 'idle' && v.t > 0) { const i = pick(); if (i === undefined || STILL) return; state[i].where = 'grip'; v.job = i; v.side = v.x < spots[i].x ? 1 : -1; next('to'); if (!scene.hush) say(took(v.id, i)); }
    const p = spots[v.job]; if (v.does === 'to' && near(p.x - v.side * reach)) { v.face = v.side; next('up'); }
    if (v.does === 'up') { state[v.job].where = 'grip'; v.up = ease(v.t / LIFT) * (floor - p.y - 4 * s); if (v.t >= LIFT) { state[v.job].where = 'taken'; v.load = { i: v.job }; next('down'); } } else if (v.does === 'down') { v.up = (1 - ease(v.t / LIFT)) * (floor - p.y - 4 * s) + 6; if (v.t >= LIFT) next('in'); }
    else if (v.does === 'in' && near(W + 130 * k)) { v.load = null; next('make'); } else if (v.does === 'make' && v.t > (small ? 0.7 : WORK)) { v.load = { pr: true }; v.x = W + 130 * k; next('out'); }
    else if (v.does === 'out' && near(small ? 90 : dock * 0.62 + reach)) { v.load = null; state[v.job].where = 'done'; done.push(v.job); next('idle'); v.t = -0.2; }
  }
  return run(scene);
}
