// A cannon in an open field, and a terminal that fires it. Press Enter: the fuse burns, an agent in a crash helmet flies over the field,
// lands on the computer the command names and starts to work there. Press another computer, and the command and the barrel turn to it.
import { STILL, TAU, clamp, ease, hash, isDark, lerp, press, run, set } from '../scene.js';
import { bar, box, disc, faces, line, poly, prompt, robot } from './parts.js';

const PLACES = [{ name: 'MacBook Pro', id: '$MACBOOK' }, { name: 'build-01', id: '$BUILD_01' }, { name: 'Windows PC', id: '$WINDOWS_PC' }];
const AGENTS = ['claude', 'codex', 'opencode'];
/** Seconds after the command changes: Enter goes down, the shot, the landing, the next command. */
const ENTER = 0.55, BOOM = 1.05, LAND = 1.95, NEXT = 4.6;

export const html = `<div class="cx cx-gun"><canvas aria-hidden="true"></canvas>
  <div class="cx-gun__t"><div class="cx-term">${bar('zsh — ~/code/api')}<pre>${prompt('~/code/api')}<span class="cs-k">happier</span> spawn <span class="cs-s">"Fix the failing auth tests"</span> \\
    <span class="cs-f">--agent</span> <u data-a>claude</u> \\
    <span class="cs-f">--machine-id</span> <u data-m class="cs-s">"${PLACES[0].id}"</u>
<span data-ok><b class="cx-ok">✓</b> session created</span></pre></div><button type="button" class="cx-enter">Enter <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 5v7a3 3 0 0 1-3 3H5M10 10l-5 5 5 5"/></svg></button></div>
  <div class="cx-gun__m" role="group" aria-label="Which computer it starts on">${PLACES.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.cx-gun'), canvas = el.querySelector('canvas'), panel = el.querySelector('.cx-term'), enter = el.querySelector('.cx-enter'), keys = [...el.querySelectorAll('.cx-gun__m button')];
  const agentText = el.querySelector('[data-a]'), placeText = el.querySelector('[data-m]'), ok = el.querySelector('[data-ok]');
  let W, H, k, small, floor, art, gun, spots = [], post, at = 0, who = 0, since = STILL ? 3 : 0.1, extra = 0, turned = -0.6, puffs = [];
  const seated = [null, null, null];
  const aim = (i, by, second, mine) => { at = i; who = by; since = second; extra = mine ? 2.5 : 0; press(keys, i); set(agentText, AGENTS[who]); set(placeText, `"${PLACES[at].id}"`); ok.style.visibility = 'hidden'; };
  const shoot = (i, by) => { aim(i, by, 0.35, true); if (STILL) { since = 3; seated[at] = { who, t: 1 }; ok.style.visibility = ''; } scene.redraw(); };
  enter.onclick = () => shoot(at, (who + 1) % 3);
  keys.forEach((b, i) => { b.onclick = () => shoot(i, (who + 1) % 3); });

  const flight = (v) => { const a = muzzle(), s = spots[at], b = [s.x, s.top]; const high = Math.min(a[1], b[1]) - (small ? 60 : 96) * k - Math.abs(b[0] - a[0]) * 0.07; return [lerp(a[0], b[0], v), (1 - v) ** 2 * a[1] + 2 * v * (1 - v) * (2 * high - (a[1] + b[1]) / 2) + v * v * b[1]]; };
  const muzzle = () => [gun.x + Math.cos(turned) * 158 * gun.k, gun.y + Math.sin(turned) * 158 * gun.k];

  function machine(c, i, t) {
    const s = spots[i], sit = seated[i], g = s.k, lit = sit ? clamp(sit.t * 3) : 0, x = s.x, y = floor;
    const screen = (sx, sy, w, h) => { box(c, sx, sy, w, h, '#11131f', 4 * g); if (!lit) return; c.globalAlpha = lit; c.fillStyle = 'rgba(120,190,255,.10)'; c.fillRect(sx, sy, w, h); const rows = Math.floor((h - 12 * g) / (8 * g)), typed = STILL ? 99 : sit.t * 26; for (let r = 0, n = 0; r < rows; r++) { const len = (0.35 + hash(r + Math.floor(t * 0.6), i) * 0.5) * (w - 16 * g), q = clamp((typed - n) / 6); n += 6; if (q) line(c, [[sx + (8 + (r % 3) * 5) * g, sy + (9 + r * 8) * g], [sx + (8 + (r % 3) * 5) * g + len * q * 0.8, sy + (9 + r * 8) * g]], ['#f0a07c', '#8fd3ff', '#e9e6f5', '#9fe0b8'][(r + i) % 4], 2.6 * g); } c.globalAlpha = 1; };
    const dip = sit && sit.t < 0.35 ? Math.sin(sit.t / 0.35 * Math.PI) * 7 * g : 0;
    c.fillStyle = 'rgba(0,0,0,.18)'; c.beginPath(); c.ellipse(x, y + 3, 86 * g, 8 * g, 0, 0, TAU); c.fill();
    if (i === 0) { box(c, x - 62 * g, y - 92 * g + dip, 124 * g, 84 * g - dip, '#c9ccd6', 7 * g); screen(x - 56 * g, y - 86 * g + dip, 112 * g, 70 * g - dip); box(c, x - 78 * g, y - 10 * g, 156 * g, 10 * g, '#a9adba', [2, 2, 8 * g, 8 * g]); box(c, x - 16 * g, y - 10 * g, 32 * g, 3 * g, '#8a8e9c', 2); }
    if (i === 1) { box(c, x - 48 * g, y - 132 * g + dip, 96 * g, 132 * g - dip, '#3a4060', 8 * g); for (let r = 0; r < 4; r++) { const yy = y - (122 - r * 21) * g + dip; box(c, x - 40 * g, yy, 80 * g, 15 * g, '#262a44', 4 * g); for (let q = 0; q < 3; q++) disc(c, x - (32 - q * 9) * g, yy + 7.5 * g, 2.6 * g, lit && (Math.floor(t * 5) + q + r) % 3 ? '#5ad38c' : '#59608a'); line(c, [[x + 4 * g, yy + 7.5 * g], [x + 32 * g, yy + 7.5 * g]], '#454c73', 3 * g); } screen(x - 40 * g, y - 36 * g + dip * 0.2, 80 * g, 30 * g); }
    if (i === 2) { box(c, x - 74 * g, y - 100 * g + dip, 112 * g, 78 * g, '#33374c', 6 * g); screen(x - 69 * g, y - 95 * g + dip, 102 * g, 66 * g); box(c, x - 26 * g, y - 24 * g + dip, 16 * g, 22 * g - dip, '#33374c'); box(c, x - 46 * g, y - 5 * g, 56 * g, 5 * g, '#33374c', 2); box(c, x + 46 * g, y - 92 * g, 38 * g, 92 * g, '#4b5170', 5 * g); disc(c, x + 65 * g, y - 66 * g, 11 * g, lit ? '#8fabff' : '#33374c'); disc(c, x + 65 * g, y - 66 * g, 6 * g, '#33374c'); box(c, x + 54 * g, y - 36 * g, 22 * g, 4 * g, '#33374c', 2); }
    if (sit) { sit.t += sit.now; const hop = Math.max(0, Math.sin(clamp(sit.t / 0.5) * Math.PI)) * 10 * g, type = Math.sin(t * 13) * 3 * g; robot(c, AGENTS[sit.who], x + s.dx, s.top + dip - hop + 5 * g, 76 * g, art, { helmet: sit.t < 0.8 && !STILL, eyes: sit.t < 0.9 && !STILL ? 'glad' : '', arms: [[x + s.dx - 19 * g, s.top + dip - 8 * g + type], [x + s.dx + 19 * g, s.top + dip - 8 * g - type]] }); }
  }
  const scene = {
    el, canvas, still: 3, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; k = small ? 0.62 : W < 1100 ? 0.57 : clamp(W / 1650, 0.74, 1.08); art = await faces(AGENTS, 60 * dpr); const a = canvas.getBoundingClientRect(), r = panel.getBoundingClientRect(); floor = H - (small ? 66 : 74);
      post = small ? null : { l: r.left - a.left, r: r.right - a.left, b: r.bottom - a.top };
      gun = small ? { x: 62, y: floor - 40, k: 0.56 } : { x: r.right - a.left + 88 * k, y: floor - 58 * k, k: k * 0.9 };
      const from = small ? 172 : gun.x + 262 * k, to = small ? W - 50 : Math.min(W - 118 * k, (W + 1240) / 2 + 40), g = small ? 0.52 : k * 0.94;
      spots = PLACES.map((_, i) => { const x = lerp(from, to, i / 2), dx = [0, 0, -18 * g][i]; return { x, dx, k: g, top: floor - [92, 132, 100][i] * g }; });
      keys.forEach((b, i) => { b.style.left = `${spots[i].x.toFixed(0)}px`; b.style.top = `${(floor + (small ? 14 : 16)).toFixed(0)}px`; });
      if (STILL || !seated.some(Boolean)) { if (STILL) seated[0] = { who: 0, t: 2, now: 0 }; seated[1] ??= STILL ? null : { who: 2, t: 2, now: 0 }; }
    },
    frame(c, t, dt) {
      const was = since; since += dt; seated.forEach((s) => { if (s) s.now = dt; }); const crossed = (s) => was < s && since >= s;
      if (!STILL) {
        enter.toggleAttribute('data-hit', since > ENTER && since < ENTER + 0.2);
        if (crossed(BOOM)) { const m = muzzle(); puffs = Array.from({ length: 11 }, (_, i) => ({ x: m[0], y: m[1], a: turned + (hash(i, 1) - 0.5) * 1.5, v: 60 + hash(i, 2) * 170, r: 12 + hash(i, 3) * 20, t: 0 })); if (seated[at]) seated[at] = null; }
        if (crossed(LAND)) { seated[at] = { who, t: 0, now: 0 }; ok.style.visibility = ''; }
        if (since > NEXT + extra) aim((at + 1) % 3, (who + 1) % 3, 0, false);
      }
      const goal = small ? [-0.82, -0.95, -1.05][2 - at] : [-0.98, -0.82, -0.7][at]; turned += (goal - turned) * (STILL ? 1 : Math.min(1, dt * 9));
      // The hills and the field. The sky is the page.
      const dark = isDark(), far = dark ? '#1d3142' : '#cfe3d6', near = dark ? '#234239' : '#a9d0a4', field = dark ? '#2c5441' : '#83bb80';
      c.fillStyle = far; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, floor - (58 + Math.sin(x / 210 + 1) * 30 + Math.sin(x / 90) * 9) * (small ? 0.6 : 1)); c.lineTo(W + 20, H); c.fill();
      c.fillStyle = near; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, floor - (26 + Math.sin(x / 260 + 4) * 18) * (small ? 0.6 : 1)); c.lineTo(W + 20, H); c.fill();
      c.fillStyle = field; c.fillRect(0, floor, W, H - floor); c.strokeStyle = dark ? '#3a6a52' : '#6aa86b'; c.lineWidth = 2; c.lineCap = 'round'; for (let i = 0; i < W / 26; i++) { const x = hash(i, 6) * W, y = floor + 6 + hash(i, 7) * (H - floor - 12); c.beginPath(); c.moveTo(x, y); c.lineTo(x - 2, y - 6); c.moveTo(x + 3, y); c.lineTo(x + 5, y - 7); c.stroke(); }
      if (post) for (const x of [post.l + 54, post.r - 54]) { box(c, x - 7, post.b - 12, 14, floor + 8 - post.b + 12, dark ? '#6d4a33' : '#8b6142', 2); }
      spots.forEach((_, i) => machine(c, i, t));
      // The one in the barrel looks out until the shot. Then it flies.
      const g = gun.k, waits = since < BOOM && !STILL, kick = since > BOOM ? Math.exp(-(since - BOOM) * 7) * 20 * g : 0, [mx, my] = muzzle();
      if (waits) { const peek = ease(since / 0.35); c.save(); c.translate(mx, my); c.rotate(turned + Math.PI / 2); robot(c, AGENTS[who], 0, (74 - peek * 34) * g, 84 * g, art, { helmet: 1, eyes: since > ENTER ? 'shut' : '' }); c.restore(); }
      c.save(); c.translate(gun.x - Math.cos(turned) * kick, gun.y - Math.sin(turned) * kick); c.rotate(turned); c.scale(g, g);
      const swell = since > BOOM - 0.12 && since < BOOM + 0.1 ? 1.07 : 1; c.scale(1 / swell, swell);
      poly(c, [[-48, -34], [150, -45], [150, 45], [-48, 34]], '#d9402f'); c.fillStyle = '#d9402f'; c.beginPath(); c.arc(-48, 0, 34, Math.PI / 2, -Math.PI / 2); c.fill(); poly(c, [[-48, 12], [150, 16], [150, 45], [-48, 34]], '#b2301f');
      box(c, 136, -52, 24, 104, '#f4b942', 7); poly(c, [[34, -39], [62, -40.5], [62, 40.5], [34, 39]], '#fff3dc'); poly(c, [[84, -41.5], [98, -42.5], [98, 42.5], [84, 41.5]], '#fff3dc');
      c.fillStyle = '#fff3dc'; c.beginPath(); for (let i = 0; i < 10; i++) { const r = i % 2 ? 6 : 14, a = (i * Math.PI) / 5 - Math.PI / 2; c.lineTo(-8 + Math.cos(a) * r, -4 + Math.sin(a) * r); } c.fill();
      const fuse = clamp((since - ENTER) / (BOOM - ENTER)); c.strokeStyle = '#e9dcc0'; c.lineWidth = 5; if (since < BOOM) { const p = (v) => [-62 - v * 34, -28 - Math.sin(v * 2.6) * 26]; c.beginPath(); for (let v = 0; v <= 1 - fuse; v += 0.05) { const [fx, fy] = p(v); v ? c.lineTo(fx, fy) : c.moveTo(fx, fy); } c.stroke(); if (fuse > 0 && !STILL) { const [fx, fy] = p(1 - fuse); for (let i = 0; i < 8; i++) { const a = hash(i, Math.floor(t * 24)) * TAU; line(c, [[fx, fy], [fx + Math.cos(a) * 17, fy + Math.sin(a) * 17]], i % 2 ? '#ffd873' : '#fff3dc', 2.6); } disc(c, fx, fy, 5, '#fff'); } }
      c.restore();
      const wheel = (x, r) => { disc(c, x, floor - r + 4 * g, r, '#6d4327'); disc(c, x, floor - r + 4 * g, r * 0.8, '#f4b942'); for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 4 + kick * 0.02; line(c, [[x - Math.cos(a) * r * 0.8, floor - r + 4 * g - Math.sin(a) * r * 0.8], [x + Math.cos(a) * r * 0.8, floor - r + 4 * g + Math.sin(a) * r * 0.8]], '#6d4327', 6 * g); } disc(c, x, floor - r + 4 * g, r * 0.2, '#6d4327'); }; poly(c, [[gun.x - 12 * g, gun.y], [gun.x + 14 * g, gun.y + 6 * g], [gun.x - 104 * g, floor + 2], [gun.x - 128 * g, floor + 2]], '#8b5a33'); wheel(gun.x - kick, 46 * g);
      if (since >= BOOM && since < LAND && !STILL) { const v = (since - BOOM) / (LAND - BOOM), [x, y] = flight(v), [bx, by] = flight(Math.max(0, v - 0.05)), a = Math.atan2(y - by, x - bx); for (let i = 3; i < 9; i++) { const q = v - i * 0.05; if (q > 0) { const [px, py] = flight(q); c.globalAlpha = 0.5 - i * 0.05; disc(c, px, py - 30 * g, (11 - i) * g, dark ? '#fff3dc' : '#fff'); c.globalAlpha = 1; } }
        const turn = lerp(a + Math.PI / 2, 0, ease(v * 1.6 - 0.6)); c.save(); c.translate(x, y - 38 * g); c.rotate(turn); poly(c, [[-14 * g, 2 * g], [14 * g, 2 * g], [24 * g, (62 + Math.sin(t * 30) * 5) * g], [0, (50 + Math.cos(t * 26) * 5) * g], [-24 * g, (62 + Math.sin(t * 28 + 1) * 5) * g]], '#f4b942'); c.restore(); robot(c, AGENTS[who], x, y, 84 * g, art, { helmet: 1, eyes: 'glad', turn, arms: null }); }
      puffs = puffs.filter((p) => p.t < 1.1); puffs.forEach((p) => { p.t += dt; const q = p.t / 1.1, d = p.v * (1 - Math.exp(-p.t * 4)) / 2 * g; disc(c, p.x + Math.cos(p.a) * d, p.y + Math.sin(p.a) * d - q * 24, Math.max(0, p.r * Math.min(1, 0.5 + q * 5) * (1 - q ** 3) * g), dark ? '#e6e2ee' : '#efeae0'); });
    },
  };
  return run(scene);
}
