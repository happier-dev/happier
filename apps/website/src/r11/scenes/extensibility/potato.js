// A potato with holes in it, and a floor full of parts: eyes, arms, glasses, a hat, a moustache. Every part you plug in is one line in the
// plugin beside it. Press a part to put it on or take it off. Others stand to both sides, each put together in another way.
import { STILL, TAU, clamp, ease, hash, run } from '../scene.js';
import { bar, box, disc, highlight, line, oval, poly } from '../cli-sdk/parts.js';

/** What a part is in Happier, and the line it adds. The page and the widget share one. */
const PARTS = [
  { id: 'eyes', name: 'An agent', line: 3 }, { id: 'arms', name: 'An Action', line: 4 }, { id: 'glasses', name: 'A Skill', line: 5 },
  { id: 'hat', name: 'A page', line: 6 }, { id: 'tash', name: 'A widget', line: 6 },
];
const CODE = ["export const { manifest, activate } = definePlugin({", "  id: 'com.acme.release',", "  version: '1.0.0',", "  agents: { release: releaseAgent },", "  actions: { 'cut-release': cutRelease },", "  skills: { notes: { directory: 'skills/release-notes' } },", '', '});'];
const views = (page, widget) => `  ui: { views: [${[page && 'releasesPage', widget && 'openPrsWidget'].filter(Boolean).join(', ')}] },`;
export const html = `<div class="xs xs-pot"><canvas aria-hidden="true"></canvas>
  <div class="xs-term xs-pot__c">${bar('src/index.ts')}<pre>${CODE.map((l, i) => `<span>${highlight(i === 6 ? views(true, true) : l, 'ts')}</span>`).join('\n')}</pre></div>
  <div class="xs-pot__k" role="group" aria-label="What your plugin adds">${PARTS.map((p) => `<button type="button" aria-pressed="true">${p.name}</button>`).join('')}</div></div>`;

const SKIN = '#d9a866', DARK = '#b98444', INK = '#2b2431';
export function mount(host) {
  const el = host.querySelector('.xs-pot'), canvas = el.querySelector('canvas'), code = el.querySelector('.xs-pot__c'), rows = [...el.querySelectorAll('pre > span')], keys = [...el.querySelectorAll('.xs-pot__k button')];
  let W, H, k, small, floor, body, spots = [], others = [], on = PARTS.map(() => STILL), move = PARTS.map(() => (STILL ? 1 : 0)), since = 0.5, held = 0, joy = 9;
  const show = () => { keys.forEach((b, i) => b.setAttribute('aria-pressed', String(on[i]))); PARTS.forEach((p, i) => rows[p.line].toggleAttribute('data-off', !(p.line === 6 ? on[3] || on[4] : on[i]))); if (on[3] || on[4]) rows[6].innerHTML = highlight(views(on[3], on[4]), 'ts'); };
  const flip = (i) => { on[i] = !on[i]; if (STILL) move[i] = +on[i]; if (on.every(Boolean)) joy = 0; show(); };
  keys.forEach((b, i) => { b.onclick = () => { held = 7; flip(i); scene.redraw(); }; });

  function potato(c, x, y, s, n = 0) {
    c.save(); c.translate(x, y); c.scale(s, s); oval(c, 0, 0, 84, 9, 'rgba(0,0,0,.2)'); for (const d of [-1, 1]) { oval(c, d * 34, -7, 27, 11, ['#4a5fa8', '#a8483a', '#3f7f5a', '#7a5aa0'][n % 4]); }
    c.fillStyle = SKIN; c.beginPath(); c.moveTo(-8, -214); c.bezierCurveTo(52, -220, 72, -160, 78, -104); c.bezierCurveTo(86, -40, 52, -8, 0, -8); c.bezierCurveTo(-58, -8, -86, -44, -76, -108); c.bezierCurveTo(-68, -160, -62, -208, -8, -214); c.fill();
    c.save(); c.clip(); oval(c, 66, -70, 34, 100, 'rgba(120,70,20,.16)'); for (let i = 0; i < 12; i++) oval(c, (hash(i, n + 3) - 0.5) * 140, -24 - hash(i, n + 8) * 176, 2.6 + hash(i, 2) * 2, 1.8, DARK); c.restore(); c.restore();
  }
  /** Each part is drawn round the hole it goes into. */
  const DRAW = {
    eyes(c, blink) { for (const d of [-1, 1]) { oval(c, d * 20, 0, 19, blink ? 3 : 22, '#fffdf8'); if (!blink) { disc(c, d * 20 + 3, 4, 8.5, INK); disc(c, d * 20 + 6, 1, 2.8, '#fff'); } } },
    arms(c, _, t, free) { for (const d of [-1, 1]) { const x = free ? d * 14 : d * 76, wave = free ? 0 : Math.sin(t * 5 + d) * 7, hx = free ? d * 30 : d * 112, hy = free ? -22 : (d > 0 ? -44 - wave : 22); c.strokeStyle = '#e5694a'; c.lineWidth = 11; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, 0); c.quadraticCurveTo(free ? d * 34 : d * 108, 6, hx, hy); c.stroke(); disc(c, hx, hy, 13, '#e5694a'); for (const f of [-0.7, 0, 0.7]) disc(c, hx + Math.sin(f) * 14, hy + (hy < 0 ? -1 : 1) * Math.cos(f) * 14, 5, '#e5694a'); } },
    glasses(c) { c.strokeStyle = '#e5484d'; c.lineWidth = 6; for (const d of [-1, 1]) { c.beginPath(); c.arc(d * 25, 0, 22, 0, TAU); c.stroke(); line(c, [[d * 47, -3], [d * 62, -8]], '#e5484d', 6); } line(c, [[-4, -2], [4, -2]], '#e5484d', 6); },
    hat(c) { oval(c, 0, 4, 74, 13, '#2f6bb0'); poly(c, [[-42, 2], [-36, -46], [36, -46], [42, 2]], '#3a7fcf'); oval(c, 0, -46, 36, 9, '#4a8fe0'); poly(c, [[-41, -6], [-39, -20], [39, -20], [41, -6]], '#f4c84f'); },
    tash(c) { c.fillStyle = '#3a2a22'; for (const d of [-1, 1]) { c.beginPath(); c.moveTo(0, -5); c.bezierCurveTo(d * 18, -19, d * 36, -4, d * 54, -17); c.bezierCurveTo(d * 50, 9, d * 20, 17, 0, 5); c.fill(); } },
  };
  const HOLE = { eyes: [0, -150], arms: [0, -84], glasses: [0, -148], hat: [-4, -204], tash: [0, -96] }, ORDER = [1, 0, 4, 2, 3];
  const scene = {
    el, canvas, still: 1, threshold: 0.2,
    layout(w, h, phone) {
      W = w; H = h; small = phone || W < 1120; k = small ? (phone ? 0.78 : 0.96) : clamp(W / 1500, 0.8, 1.06); floor = H - (small ? 148 : 78); const a = canvas.getBoundingClientRect(), r = code.getBoundingClientRect(); body = { x: small ? W / 2 : r.right - a.left + 152 * k, y: floor + 14, s: (small ? 0.9 : 1.08) * k };
      const from = body.x + 186 * k, to = Math.min(W - 62, (W + 1240) / 2 + 24); spots = PARTS.map((_, i) => (small ? { x: W * (0.13 + (i % 3) * 0.37 + (i > 2 ? 0.18 : 0)), y: floor + 74 + (i > 2 ? 52 : 0) } : { x: from + ((to - from) * i) / 4, y: floor + 6 }));
      keys.forEach((b, i) => { b.style.left = small ? '' : `${spots[i].x.toFixed(0)}px`; b.style.top = small ? '' : `${(floor + 18).toFixed(0)}px`; });
      others = []; if (!small) { for (let x = r.left - a.left - 92, i = 1; x > -70; x -= 128, i++) others.push({ x, n: i }); for (let x = to + 158, i = 5; x < W + 70; x += 128, i++) others.push({ x, n: i }); } show();
    },
    frame(c, t, dt) {
      since += dt; held -= dt; joy += dt;
      if (!STILL && held < 0 && since > (on.every(Boolean) ? 3.2 : 0.62)) { since = 0; if (on.every(Boolean)) { on = on.map(() => false); show(); } else flip(ORDER.find((i) => !on[i])); }
      move = move.map((v, i) => clamp(v + (on[i] ? 1 : -1) * dt * 2.6));
      box(c, 0, floor, W, H - floor, '#d98f3d'); box(c, 0, floor, W, 6, '#eaa94f'); c.fillStyle = 'rgba(90,40,0,.14)'; for (let x = (W / 2) % 236; x < W; x += 236) c.fillRect(x, floor + 6, 2, H - floor);
      const worn = (x, y, s, n, ids, tt) => { potato(c, x, y, s, n); for (const id of ids) { c.save(); c.translate(x + HOLE[id][0] * s, y + HOLE[id][1] * s); c.scale(s, s); DRAW[id](c, (tt + n) % 3.7 < 0.13, tt + n); c.restore(); } };
      others.forEach((o) => worn(o.x, floor + 8 + (o.n % 2) * 14, (0.56 + hash(o.n, 5) * 0.12) * k, o.n, [['arms', 'eyes', 'hat'], ['eyes', 'tash'], ['arms', 'eyes', 'glasses'], ['eyes', 'hat', 'tash'], ['arms', 'eyes', 'tash', 'glasses']][o.n % 5], t));
      const hop = joy < 1.1 ? Math.abs(Math.sin((joy / 1.1) * Math.PI * 2)) * 20 * k : 0, tilt = joy < 1.1 ? Math.sin(joy * 11) * 0.05 : Math.sin(t * 1.3) * 0.012, s = body.s;
      c.save(); c.translate(body.x, body.y - hop); c.rotate(tilt); potato(c, 0, 0, s); for (const id of ['arms', 'eyes', 'tash', 'hat']) { const [hx, hy] = HOLE[id]; for (const d of id === 'hat' ? [0] : [-1, 1]) oval(c, (hx + d * (id === 'arms' ? 74 : id === 'eyes' ? 20 : 7)) * s, hy * s, 5.5 * s, 6.5 * s, '#7c4f20'); } c.restore();
      for (const i of [1, 0, 4, 2, 3]) {
        const p = PARTS[i], v = ease(move[i]), [hx, hy] = HOLE[p.id], a = spots[i], tx = body.x + (hx * Math.cos(tilt) - hy * Math.sin(tilt)) * s, ty = body.y - hop + (hy * Math.cos(tilt) + hx * Math.sin(tilt)) * s, up = Math.sin(v * Math.PI) * 70 * k, x = a.x + (tx - a.x) * v, lie = { eyes: 20, arms: 18, glasses: 24, hat: 8, tash: 16 }[p.id] * k, y = a.y - lie + (ty - a.y + lie) * v - up, q = (small ? 0.62 : 0.8) * k + (s - (small ? 0.62 : 0.8) * k) * v;
        if (v < 0.02) oval(c, a.x, a.y, 44 * q, 5 * q, 'rgba(70,30,0,.2)'); c.save(); c.translate(x, y); c.rotate(v === 1 ? tilt : Math.sin(v * Math.PI) * 0.9); c.scale(q, q); DRAW[p.id](c, v === 1 && t % 3.4 < 0.12, t, v < 0.6); c.restore();
      }
    },
  };
  return run(scene);
}
