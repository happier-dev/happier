// A marathon on a winding road, and all 240 runners in one picture: you see who has had water, who has had a banana and who is home. In the
// middle of it somebody puts up a cake stand. Everybody who hasn't got there yet gets a slice; whoever is past runs on, and looks back.
// Number 240 is a snail.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, lerp, run, set } from '../scene.js';

const ALL = 240, GOAL = 0.955, PACE = 0.019, LOOP = 17, ADD = 2.1;
/** Where a step stands on the road, 0 to 1, and who looks after it. */
const STOPS = [{ id: 'water', at: 0.17, by: 'claude', name: 'Water' }, { id: 'banana', at: 0.51, by: 'codex', name: 'Bananas' }, { id: 'cake', at: 0.8, by: 'antigravity', name: 'Cake' }, { id: 'home', at: GOAL, name: 'Home' }];
const FIRST = '<b>240 runners, and you see where each one is.</b> Water, bananas, and home.';
const added = (n) => `<b>Cake for the ${n} who are still to come.</b> The other ${ALL - n} are past it, and run on as they are.`, taken = '<b>No more cake.</b> Whoever has a slice keeps it.', without = (n) => `<b>No bananas for the ${n} behind them.</b> Whoever has had one, has had one.`;

export const html = `<div class="mrt"><div class="mrt__v"><canvas aria-hidden="true"></canvas>${STOPS.map((s) => `<p class="mrt__n" data-id="${s.id}"${s.id === 'cake' ? '' : ' data-on'}><b>${s.name}</b> <span>0 of ${ALL}</span></p>`).join('')}<p class="mrt__s" data-n="come" aria-hidden="true">Cake!</p><p class="mrt__s" data-n="past" aria-hidden="true">Cake? <i>Now?</i></p></div>
  <div class="mrt__f"><div class="mrt__k"><button type="button" class="go" data-k="cake">Put up a cake stand</button><button type="button" data-k="banana">Leave out the bananas</button></div><p class="ed-reserve"><span role="status">${FIRST}</span>${reserveHTML([FIRST, added(163), taken, without(131)])}</p></div></div>`;

const SHIRT = ['#e4572e', '#2e86ab', '#f6c445', '#6a4c93', '#3f9b6b', '#f28fb0', '#f2efe9', '#1f6f8b', '#d1495b', '#8ac04a'], SKIN = ['#f1c7a3', '#8a5a3c', '#e0a67b', '#5e3d2b', '#f6d7bd', '#c68642'], HAIR = ['#2b1d16', '#6b3f22', '#d9a441', '#111', '#a8a29a', '#93402a'];
export function mount(host) {
  const el = host.querySelector('.mrt'), canvas = el.querySelector('canvas'), [cakeKey, bananaKey] = el.querySelectorAll('button'), says = el.querySelector('.ed-reserve > span'), tags = Object.fromEntries([...el.querySelectorAll('.mrt__n')].map((n) => [n.dataset.id, n])), [come, past] = el.querySelectorAll('.mrt__s');
  let W, H, C, k0, marks = {}, now = 0, held = false, cake = false, since = -9, banana = true, gone = -9, clock = 0, caller, looker;
  // Runner 239 is the snail. The rest start spread over the whole road, some of them already home.
  const team = Array.from({ length: ALL }, (_, i) => ({ i, s0: i === ALL - 1 ? 0.075 : (i / (ALL - 1)) * 1.2 - 0.03 + (hash(i, 1) - 0.5) * 0.02, pace: i === ALL - 1 ? 0.04 : 0.86 + hash(i, 2) * 0.28, off: hash(i, 3) * 2 - 1, slice: false, fruit: null, shirt: SHIRT[Math.floor(hash(i, 4) * SHIRT.length)], skin: SKIN[Math.floor(hash(i, 5) * SKIN.length)], hair: HAIR[Math.floor(hash(i, 6) * HAIR.length)], beat: 9 + hash(i, 7) * 3, tall: 0.9 + hash(i, 8) * 0.22 }));
  const where = (r) => r.s0 + clock * PACE * r.pace, say = (text) => { if (says.innerHTML !== text) says.innerHTML = text; };
  /** A place on the road: far row to the right, middle row back to the left, near row to the right again. */
  function road(s) {
    const L = C.left * W, R = C.right * W, [a, b, c] = C.y.map((v) => v * H), [ka, kb, kc] = C.k, wave = (x, n) => Math.sin(x / W * 5 + n) * H * 0.012;
    if (s < 0.33) { const q = s / 0.33, x = lerp(-0.03 * W, R, q); return { x, y: a + wave(x, 0), k: ka, dir: 1 }; }
    if (s < 0.36) { const q = (s - 0.33) / 0.03, u = q * Math.PI - Math.PI / 2; return { x: R + Math.cos(u) * C.bend * W, y: lerp(a + wave(R, 0), b + wave(R, 2), (Math.sin(u) + 1) / 2), k: lerp(ka, kb, q), dir: q < 0.5 ? 1 : -1 }; }
    if (s < 0.655) { const q = (s - 0.36) / 0.295, x = lerp(R, L, q); return { x, y: b + wave(x, 2), k: kb, dir: -1 }; }
    if (s < 0.695) { const q = (s - 0.655) / 0.04, u = q * Math.PI - Math.PI / 2; return { x: L - Math.cos(u) * C.bend * W, y: lerp(b + wave(L, 2), c + wave(L, 4), (Math.sin(u) + 1) / 2), k: lerp(kb, kc, q), dir: q < 0.5 ? -1 : 1 }; }
    const q = (s - 0.695) / 0.305, x = lerp(L, 1.04 * W, q); return { x, y: c + wave(x, 4), k: kc, dir: 1 };
  }
  const oval = (c, x, y, rx, ry, f, a = 0) => { c.fillStyle = f; c.beginPath(); c.ellipse(x, y, rx, ry, a, 0, TAU); c.fill(); }, box = (c, x, y, w, h, f, r = 0) => { c.fillStyle = f; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); }, line = (c, w, col, ...p) => { c.strokeStyle = col; c.lineWidth = w; c.lineCap = c.lineJoin = 'round'; c.beginPath(); p.forEach(([x, y]) => c.lineTo(x, y)); c.stroke(); };
  function slice(c, x, y) { c.fillStyle = '#fff3e0'; c.beginPath(); c.moveTo(x - 6, y + 3); c.lineTo(x + 7, y + 3); c.lineTo(x + 7, y - 5); c.fill(); line(c, 2.4, '#e86a92', [x - 5, y - 0.5], [x + 7, y - 5.6]); oval(c, x + 4, y - 7, 2, 2, '#d1263b'); }
  /** One runner, feet at (x, y), 46 tall. `look` turns the head back. */
  function runner(c, r, x, y, s, dir, t, look, near) {
    c.save(); c.translate(x, y); c.scale(s * dir, s);
    if (r.i === ALL - 1) { const g = STILL ? 0 : Math.sin(t * 2.2) * 2; c.scale(1.5, 1.5); line(c, 5, '#c79a6b', [-14, -2.4], [12 + g, -2.4], [16 + g, -9]); line(c, 1.4, '#c79a6b', [15 + g, -9], [14 + g, -15]); line(c, 1.4, '#c79a6b', [17 + g, -9], [20 + g, -15]); oval(c, 14 + g, -16, 1.7, 1.7, '#241a14'); oval(c, 20 + g, -16, 1.7, 1.7, '#241a14'); oval(c, -3, -11, 10, 9.4, '#d1495b'); box(c, -10, -15, 14, 8, '#fff', 1.5); c.save(); c.scale(dir, 1); c.fillStyle = '#241a14'; c.font = '700 6.4px Inter, sans-serif'; c.textAlign = 'center'; c.fillText('240', -3 * dir, -8.7); c.restore(); c.restore(); return; }
    const p = STILL ? r.i * 1.7 : t * r.beat + r.i * 1.7, up = Math.abs(Math.sin(p)) * 2.6; c.scale(r.tall, r.tall); c.translate(0, -up);
    for (const m of [0, Math.PI]) { const a = Math.sin(p + m) * 9; line(c, 4, m ? '#00000066' : r.skin, [0, -18], [a * 0.75 + 2, -9], [a - Math.max(0, -Math.cos(p + m)) * 5, -1 - Math.max(0, Math.cos(p + m)) * 6]); }
    c.save(); c.rotate(0.09); const hold = r.slice || r.fruit === 'now'; if (!hold) line(c, 3.4, r.skin, [2, -31], [6 - Math.sin(p) * 5, -25], [10 - Math.sin(p) * 7, -28]);
    box(c, -5.6, -35, 11.2, 18, r.shirt, 4.5); if (near) box(c, -3.4, -31, 7.4, 6, '#ffffffdd', 1); if (r.i % 23 === 4) { c.fillStyle = '#f7d93d'; c.beginPath(); c.moveTo(-6, -16); c.quadraticCurveTo(-12, -40, -1, -52); c.quadraticCurveTo(11, -40, 7, -16); c.fill(); }
    if (hold) line(c, 3.4, r.skin, [2, -31], [8, -26], [13, -33]); else line(c, 3.4, r.skin, [-1, -31], [-6 + Math.sin(p) * 5, -25], [-1 + Math.sin(p) * 7, -26]);
    const hx = look ? -1 : 1.6; oval(c, hx, -41, 5.6, 6, r.skin); if (r.i % 23 !== 4) { c.fillStyle = r.hair; c.beginPath(); c.arc(hx - (look ? -0.8 : 0.8), -42.6, 6, Math.PI * (look ? 1.1 : 0.85), Math.PI * (look ? 2.15 : 1.9)); c.fill(); }
    if (near) { oval(c, hx + (look ? -3.4 : 3.4), -41, 1, 1.2, '#201611'); if (look) oval(c, hx - 3, -37.6, 1.7, 2, '#6b2a22'); }
    if (r.slice) slice(c, 14, -36); else if (r.fruit === 'now') { c.strokeStyle = '#f7cf3d'; c.lineWidth = 3.6; c.beginPath(); c.arc(12, -40, 6, 0.2, 1.9); c.stroke(); }
    c.restore(); c.restore();
  }
  /** The agent behind a table, its logo on the apron. */
  function helper(c, by, x, y, t) { const w = STILL ? 0 : Math.sin(t * 3 + x) * 2; line(c, 5, '#33323a', [x + 15, y - 34], [x + 25, y - 46 + w], [x + 20, y - 60 + w]); box(c, x - 15, y - 42, 30, 34, '#3b3a44', 9); box(c, x - 11, y - 36, 22, 26, '#fff', 5); box(c, x - 14, y - 70, 28, 25, '#3b3a44', 9); box(c, x - 10.500, y - 66, 21, 17, '#17171c', 6); oval(c, x - 4.500, y - 58, 2, 2.600, '#9fe8ff'); oval(c, x + 4.500, y - 58, 2, 2.600, '#9fe8ff'); if (marks[by]) c.drawImage(marks[by], x - 8, y - 33, 16, 16); }
  function table(c, id, by, x, y, s, t) {
    c.save(); c.translate(x, y); c.scale(s, s); helper(c, by, id === 'cake' ? -44 : 0, -4, t); const w = id === 'cake' ? 92 : 78; box(c, -w / 2, -27, w, 27, C.leg); c.fillStyle = id === 'cake' ? '#ef7fa2' : id === 'water' ? '#e9f4f8' : '#fff3cf'; c.beginPath(); c.roundRect(-w / 2 - 4, -31, w + 8, 21, [4, 4, 8, 8]); c.fill();
    if (id === 'water') for (let i = 0; i < 6; i++) { box(c, -34 + i * 12, -42, 8, 11, '#fff', 1); box(c, -33 + i * 12, -38, 6, 6, '#66b8dd', 1); }
    if (id === 'banana') for (let i = 0; i < 4; i++) { c.strokeStyle = i % 2 ? '#f7cf3d' : '#eebd22'; c.lineWidth = 6; c.lineCap = 'round'; c.beginPath(); c.arc(-26 + i * 17, -45, 11, 0.35, 2.3); c.stroke(); }
    if (id === 'cake') { for (const [cw, cy, f] of [[62, -47, '#fff3e0'], [44, -62, '#ffd9e4'], [27, -76, '#fff3e0']]) { box(c, 6 - cw / 2, cy, cw, 17, f, 3); c.fillStyle = '#e86a92'; c.beginPath(); c.moveTo(6 - cw / 2, cy); for (let i = 0; i < 6; i++) c.quadraticCurveTo(6 - cw / 2 + ((i + 0.5) * cw) / 6, cy + 12, 6 - cw / 2 + ((i + 1) * cw) / 6, cy); c.fill(); } oval(c, 6, -80, 4.500, 4.500, '#d1263b'); line(c, 1.600, '#5b2a22', [6, -84], [10, -91]); }
    c.restore();
  }
  const reset = () => { clock = 0; team.forEach((r) => { r.slice = false; r.fruit = null; }); since = cake ? -9 : since; };
  function put(id, v, by) { if (by) held = true; if (id === 'cake') { cake = v; since = now; const left = team.filter((r) => where(r) < STOPS[2].at).length; set(cakeKey, v ? 'Take it down again' : 'Put up a cake stand'); tags.cake.toggleAttribute('data-on', v); say(v ? added(left) : taken); looker = v ? team.filter((r) => where(r) > STOPS[2].at + 0.028).sort((a, b) => where(a) - where(b))[1] : null; caller = v ? team.filter((r) => where(r) < STOPS[2].at - 0.052).sort((a, b) => where(b) - where(a))[2] : null; }
    else { banana = v; gone = now; set(bananaKey, v ? 'Leave out the bananas' : 'Bring them back'); tags.banana.toggleAttribute('data-off', !v); say(v ? FIRST : without(team.filter((r) => where(r) < STOPS[1].at).length)); } }
  const place = (n, x, y, v) => { const w = n.offsetWidth / 2 + 8; n.style.opacity = v; n.style.transform = `translate(${clamp(x, w, W - w).toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`; };
  const scene = { el, canvas, still: 0, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; k0 = phone ? 0.78 : clamp(W / 1440, 0.86, 1.16); const dark = isDark();
      C = { left: phone ? 0.13 : 0.075, right: phone ? 0.86 : 0.925, bend: phone ? 0.07 : 0.045, y: phone ? [0.27, 0.56, 0.93] : [0.275, 0.565, 0.945], k: (phone ? [0.5, 0.72, 1] : [0.52, 0.76, 1.16]).map((v) => v * k0),
        ...(dark ? { sky: ['#1b2447', '#5a4a78', '#d98f6d'], hill: ['#2b4a4d', '#234043', '#1b3436'], road: '#b7a58c', edge: '#8f7f69', tree: '#17302f', leg: '#5a4433', sun: '#ffdca0' } : { sky: ['#a9def0', '#d9f0ee', '#fff0cf'], hill: ['#a8d59a', '#8bc686', '#6fb575'], road: '#f4e8d2', edge: '#dcc9a8', tree: '#3f8a58', leg: '#a9835c', sun: '#fff6cf' }) };
      for (const s of STOPS) if (s.by) marks[s.by] = await bitmap(s.by, 48 * dpr, { claude: '#d9633a', codex: '#111111', antigravity: '#2f5bd8' }[s.by]);
      if (STILL && !cake) { clock = 5; put('cake', true); since = -9; clock = 9; team.forEach((r) => { const s = where(r); r.slice = r.i !== ALL - 1 && s > STOPS[2].at && r.s0 + 5 * PACE * r.pace < STOPS[2].at; }); }
    },
    frame(c, t, dt) {
      now = t; if (!STILL) { clock += dt; if (!held && !cake && clock > ADD && clock < LOOP - 1) put('cake', true); if (clock > LOOP) { if (!held) { cake = false; put('cake', false); say(FIRST); } reset(); } }
      const g = c.createLinearGradient(0, 0, 0, H * 0.4); C.sky.forEach((v, i) => g.addColorStop(i / 2, v)); c.fillStyle = g; c.fillRect(0, 0, W, H); oval(c, W * 0.74, H * 0.13, 26 * k0, 26 * k0, C.sun);
      const hills = (y, f, a, b, h) => { c.fillStyle = f; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, y - (Math.sin(x * a / k0 + b) + Math.sin(x * a * 2.3 / k0 + b * 2) * 0.4) * h); c.lineTo(W, H); c.fill(); };
      hills(H * 0.19, C.hill[0], 0.0046, 1, 20 * k0); hills(H * 0.42, C.hill[1], 0.0031, 3.6, 12 * k0); hills(H * 0.74, C.hill[2], 0.0026, 5, 12 * k0);
      const strip = (f, more) => { const up = [], down = []; for (let s = -0.02; s <= 1.02; s += 0.004) { const p = road(Math.max(0, s)), q = road(Math.min(1, s + 0.004)), a = Math.atan2(q.y - p.y, q.x - p.x) + Math.PI / 2, w = (17 * p.k + more), x = p.x + (s < 0 ? -20 : 0); up.push([x + Math.cos(a) * w, p.y - 3 * p.k + Math.sin(a) * w]); down.push([x - Math.cos(a) * w, p.y - 3 * p.k - Math.sin(a) * w]); } c.fillStyle = f; c.beginPath(); up.forEach((p) => c.lineTo(...p)); down.reverse().forEach((p) => c.lineTo(...p)); c.fill(); };
      strip(C.edge, 3); strip(C.road, 0);
      for (let i = 0; i < 15; i++) { const x = (i + hash(i, 61) * 0.7) / 15 * W, row = i % 3 ? 1 : 0, y = H * (row ? 0.44 : 0.2) + hash(i, 62) * 7, s = (row ? 0.62 : 0.42) * k0 * (0.8 + hash(i, 63) * 0.5); if (Math.abs(x - road(STOPS[row].at).x) < 80 * k0) continue; line(c, 4 * s, C.leg, [x, y], [x, y - 18 * s]); oval(c, x, y - 36 * s, 15 * s, 24 * s, C.tree); }
      // Tables stand behind the runners of their row. The cake drops in, and hops once.
      const drop = clamp((t - since) / 0.5), bump = Math.sin(clamp((t - since - 0.42) / 0.3) * Math.PI) * 9;
      const items = STOPS.slice(0, 3).map((s) => ({ s: s.at, stop: s, z: road(s.at).y - 25 * road(s.at).k })), list = team.map((r) => ({ s: where(r), r })).filter((q) => q.s > -0.01 && q.s < 1.02).map((q) => { const p = road(q.s); return { ...q, p, z: p.y + q.r.off * 11 * p.k }; });
      for (const o of [...items, ...list].sort((a, b) => a.z - b.z)) {
        if (o.stop) { const p = road(o.stop.at), y = o.z, id = o.stop.id; if (id === 'cake') { const v = cake ? ease(drop) : 1 - ease(drop); if (v > 0.01) table(c, id, o.stop.by, p.x, y - (1 - v) * H * 0.9 - (cake ? bump : 0), p.k * 1.1, t); } else { const v = id === 'banana' ? (banana ? ease((t - gone) / 0.4) : 1 - ease((t - gone) / 0.4)) : 1; if (v > 0.01) { c.globalAlpha = v; table(c, id, o.stop.by, p.x, y, p.k * 1.25, t); c.globalAlpha = 1; } } continue; }
        const { r, s, p } = o; if (!STILL && cake && !r.slice && r.i !== ALL - 1 && s > STOPS[2].at && s < STOPS[2].at + 0.012 && t - since > 0.45) r.slice = true; if (banana && s > STOPS[1].at && s < STOPS[1].at + 0.07) r.fruit = 'now'; else r.fruit = null;
        const late = STILL || (t - since < 3.4 && t - since > 0.35), look = cake && !r.slice && s > STOPS[2].at + 0.012 && s < GOAL && late; runner(c, r, p.x, o.z, p.k * (r.fruit ? 1 : 1), p.dir, t, look, p.k > 0.8 * k0);
      }
      // The finish: two posts and a banner, in front of everybody.
      { const p = road(GOAL), s = p.k; line(c, 6 * s, C.leg, [p.x - 16 * s, p.y - 26 * s], [p.x - 16 * s, p.y - 104 * s]); line(c, 6 * s, C.leg, [p.x + 26 * s, p.y + 20 * s], [p.x + 26 * s, p.y - 84 * s]); c.fillStyle = '#fff'; c.beginPath(); c.moveTo(p.x - 18 * s, p.y - 106 * s); c.lineTo(p.x + 28 * s, p.y - 86 * s); c.lineTo(p.x + 28 * s, p.y - 62 * s); c.lineTo(p.x - 18 * s, p.y - 82 * s); c.fill(); for (let i = 0; i < 8; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2) { c.fillStyle = '#1d1a18'; const x = p.x + (-18 + i * 5.75) * s, y = p.y + (-106 + i * 2.5 + j * 8) * s; c.fillRect(x, y, 5.75 * s, 8 * s); } }
      const tall = { water: 96, banana: 96, cake: 122, home: 116 }; for (const s of STOPS) { const p = road(s.at), n = team.filter((r) => where(r) > s.at).length, of = s.id === 'cake' ? (cake ? team.filter((r) => r.slice || where(r) < s.at).length : 0) : ALL; place(tags[s.id], p.x + (s.id === 'home' ? 4 * p.k : 0), p.y - tall[s.id] * p.k * (s.id === 'cake' ? 1.08 : s.id === 'home' ? 1 : 1.25), s.id === 'cake' ? (cake ? clamp((t - since - 0.4) * 4) : 0) : 1); set(tags[s.id].lastElementChild, s.id === 'banana' && !banana ? 'left out' : s.id === 'cake' ? `${team.filter((r) => r.slice).length} of ${of}` : `${n} of ${ALL}`); }
      const talk = (n, r, a, b, dy) => { const p = r && road(clamp(where(r), 0, 1)), v = p && cake && (STILL || (t - since > a && t - since < b)) && where(r) < 0.99 ? 1 : 0; if (p) place(n, p.x, p.y - dy * p.k, v); else n.style.opacity = 0; }; talk(come, caller, 0.7, 3.1, 60); talk(past, looker, 0.6, 3.4, 58);
    } };
  cakeKey.onclick = () => { put('cake', !cake, true); scene.redraw(); }; bananaKey.onclick = () => { put('banana', !banana, true); scene.redraw(); };
  return run(scene);
}
