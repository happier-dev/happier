// The lucky coin. It came up heads three times, so people kneel in front of it, somebody has put it on a cushion and somebody else has given it
// a crown. Go on tossing: the tosses are really random, the range under it is worked out from them, and one after the other they sneak away.
import { STILL, TAU, clamp, hash, isDark, lerp, run, set } from '../scene.js';
import { box, dot, figure, line, oval, shape, someone, words } from '../insights/folk.js';

/** The range the real rate can lie in (Wilson, 95 of 100), as shares of one. */
export function range(hits, n) { if (!n) return [0, 1]; const z = 1.96, p = hits / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z / d) * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [Math.max(0, m - w), Math.min(1, m + w)]; }
const num = (n) => n.toLocaleString('en-US'), in100 = (v) => Math.round(v * 100);
/** What can honestly be said after n tosses. */
export function verdict(h, n) {
  if (!n) return '<b>Is it a lucky coin?</b> Toss it.';
  const [a, b] = range(h, n), says = `<b>${num(h)} heads in ${num(n)}.</b> `, between = `The true number lies between ${in100(a)} and ${in100(b)} in 100. `;
  if (n < 20) return `${says}${between}Too few to say.`;
  if (a > 0.5 || b < 0.5) return `${says}Luck does that, too, about once in twenty times. Toss on.`;
  return `${says}${between}${n < 500 ? 'Too close to call.' : 'It’s a coin.'}`;
}
const chip = (heads) => `<i${heads ? ' data-h' : ''}></i>`;
export const html = `<div class="co"><canvas aria-hidden="true"></canvas><p class="co__l" aria-hidden="true">${chip(1).repeat(3)}${'<i data-no></i>'.repeat(9)}</p>
  <div class="co__r" aria-hidden="true"><span>Never</span><p style="--a:44%;--b:100%;--p:100%"><i></i><u></u><em>An ordinary coin</em></p><span>Always</span></div>
  <p class="ab-t" aria-live="off">${verdict(3, 3)}</p><div class="ab-k"><button type="button" data-n="1">Toss it</button><button type="button" data-n="100">100 times</button><button type="button" data-n="1000">1,000 times</button><button type="button" data-n="0">New coin</button></div></div>`;

const EACH = 17;
export function mount(host) {
  const el = host.querySelector('.co'), canvas = el.querySelector('canvas'), last = [...el.querySelectorAll('.co__l i')], bar = el.querySelector('.co__r p'), says = el.querySelector('.ab-t');
  let W, H, k, base, P, n = 0, h = 0, seen = [], toss = null, belief = 0, idle = 0, mine = false, stage = 0, sparks = [], shown = '', folk = [];
  const heads = () => Math.random() < 0.5;
  const tell = () => {
    const [a, b] = range(h, n), key = `${h}|${n}`; if (key === shown) return; shown = key; says.innerHTML = verdict(h, n);
    bar.style.setProperty('--a', `${(a * 100).toFixed(1)}%`); bar.style.setProperty('--b', `${(b * 100).toFixed(1)}%`); bar.style.setProperty('--p', `${(n ? (h / n) * 100 : 50).toFixed(1)}%`);
    const row = seen.slice(-12); last.forEach((c, i) => { c.toggleAttribute('data-h', row[i] === true); c.toggleAttribute('data-no', row[i] === undefined); });
  };
  const add = (r) => { n += 1; if (r) h += 1; seen.push(r); if (seen.length > 24) seen.splice(0, 12); };
  function go(many, fixed) {
    if (STILL) { if (!many) { n = 0; h = 0; seen = []; } for (let i = 0; i < many; i++) add(heads()); belief = goal(); tell(); scene.redraw(); return; }
    if (toss) while (toss.left) { add(heads()); toss.left -= 1; }
    if (!many) { n = 0; h = 0; seen = []; toss = null; stage = 0; idle = -0.2; tell(); return; }
    toss = { left: many, all: many, at: 0, len: many === 1 ? 0.62 : many > 100 ? 1.9 : 1.3, fixed };
  }
  /** How many of them believe in it: the fewer the tosses, the easier it is. */
  const goal = () => { const p = n ? h / n : 0; return n < 10 ? clamp((p - 0.6) / 0.4) * clamp(n / 3) : clamp((p - 0.555) / 0.2); };
  el.querySelector('.ab-k').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; mine = true; idle = 0; go(+b.dataset.n); if (+b.dataset.n === 0) mine = false; };
  function coin(c, x, y, r, turn) {
    const w = Math.abs(Math.cos(turn)), front = Math.cos(turn) >= 0; oval(c, x, y + r * 0.1 * (1 - w), r * Math.max(w, 0.1), r, '#a8741c'); oval(c, x, y, r * Math.max(w, 0.08), r, '#f3bd3e'); if (w < 0.2) return;
    c.save(); c.translate(x, y); c.scale(w, 1); c.strokeStyle = '#c98c22'; c.lineWidth = r * 0.07; c.beginPath(); c.arc(0, 0, r * 0.8, 0, TAU); c.stroke();
    if (front) { dot(c, 0, -r * 0.12, r * 0.33, '#c98c22'); c.fillStyle = '#c98c22'; c.beginPath(); c.arc(0, r * 0.6, r * 0.46, Math.PI, 0); c.fill(); dot(c, -r * 0.1, -r * 0.14, r * 0.05, '#7d5410'); dot(c, r * 0.12, -r * 0.14, r * 0.05, '#7d5410'); c.strokeStyle = '#7d5410'; c.lineWidth = r * 0.05; c.lineCap = 'round'; c.beginPath(); c.arc(0, -r * 0.08, r * 0.15, 0.4, Math.PI - 0.4); c.stroke(); } else words(c, '1', 0, r * 0.36, r, '#c98c22', { weight: 600 });
    c.restore();
  }
  function bubble(c, x, y, text, up) { if (up <= 0) return; x = clamp(x, 60, W - 60); const px = Math.max(13, 15 * k); c.font = `500 ${px}px Inter, system-ui, sans-serif`; const w = c.measureText(text).width + 24; c.globalAlpha = clamp(up); box(c, x - w / 2, y - px * 2, w, px * 2, '#fff', px * 0.8); shape(c, [[x - 6, y - 1], [x + 6, y - 1], [x, y + 8]], '#fff'); words(c, text, x, y - px * 0.66, px, '#1d1a2c'); c.globalAlpha = 1; }
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w, hh, phone) {
      W = w; H = hh; k = phone ? 0.78 : clamp(W / 1700, 0.9, 1.08); base = H - 46 * k;
      P = isDark() ? { ray: 'rgba(255,214,110,.34)', floor: '#120d24', step: '#4a3d78', step2: '#392e61', cloth: '#a8324a', leg: '#0b0817' } : { ray: 'rgba(255,214,110,.5)', floor: '#2a1f4d', step: '#7a68b8', step2: '#62519e', cloth: '#c63d57', leg: '#1b1533' };
      const each = phone ? 6 : EACH; if (folk.length !== each * 2) folk = Array.from({ length: each * 2 }, (_, i) => { const side = i % 2 ? 1 : -1, j = Math.floor(i / 2); return { ...someone(i * 17 + 5), side, j, x: side * 3000, rank: (j + hash(i, 3) * 0.6) / each, away: 0 }; });
      folk.forEach((p) => { p.spot = p.side * (150 + p.j * (phone ? 26 : Math.max(44, (W / 2 - 180) / each)) + hash(p.n, 8) * 12) * (phone ? 0.86 : 1); });
      if (STILL && !n) { n = 3; h = 3; seen = [true, true, true]; belief = 1; folk.forEach((p) => { p.x = p.spot; }); tell(); }
    },
    frame(c, t, dt) {
      if (!STILL) {
        if (toss) { toss.at += dt; const due = Math.round(toss.all * clamp(toss.at / toss.len) ** 1.6), done = toss.all - toss.left; for (let i = done; i < due; i++) { add(toss.fixed ?? heads()); toss.left -= 1; } if (toss.all > 1 && sparks.length < 60) sparks.push({ x: 0, y: 0, vx: (Math.random() - 0.5) * 760, vy: -420 - Math.random() * 380, r: Math.random() * 6 }); if (!toss.left) { toss = null; idle = 0; } if (toss === null || toss.all > 1) tell(); }
        else { idle += dt; if (!mine) { if (stage < 3 && idle > 0.18) { stage += 1; go(1, true); } else if (stage >= 3 && idle > [0, 0, 0, 4.2, 3, 4, 7][stage]) { stage += 1; if (stage === 7) go(0); else go([10, 100, 1000][stage - 4]); } } else if (idle > 40) { mine = false; go(0); } }
        const g = goal(); belief += (g - belief) * clamp(dt * 2.2); if (Math.abs(g - belief) < 0.01) belief = g;
      }
      const x = W / 2, flat = base - 118 * k; box(c, 0, base, W, H - base, P.floor);
      if (belief > 0.02) { const y = flat - 50 * k, r = Math.min(H * 0.98, 420 * k) * (0.3 + 0.7 * belief), glow = c.createRadialGradient(x, y, 20, x, y, r); glow.addColorStop(0, P.ray); glow.addColorStop(1, 'rgba(255,214,110,0)'); c.save(); c.beginPath(); c.rect(0, 0, W, base); c.clip(); c.fillStyle = glow; for (let i = 0; i < 14; i++) { const a = (i / 14) * TAU + t * 0.12, q = 0.11; c.beginPath(); c.moveTo(x, y); c.arc(x, y, r, a - q, a + q); c.fill(); } c.restore(); }
      // The steps, the cushion and the candles people brought.
      box(c, x - 132 * k, base - 24 * k, 264 * k, 24 * k, P.step2, 3); box(c, x - 104 * k, base - 48 * k, 208 * k, 24 * k, P.step, 3); box(c, x - 58 * k, base - 88 * k, 116 * k, 40 * k, P.step2, 3); c.fillStyle = P.cloth; c.beginPath(); c.ellipse(x, base - 96 * k, 66 * k, 17 * k, 0, 0, TAU); c.fill(); for (const s of [-1, 1]) dot(c, x + s * 66 * k, base - 94 * k, 6 * k, '#e9b94a');
      for (const [q, i] of [[-118, 0], [118, 1], [-88, 2], [88, 3]]) { const lit = belief > 0.2 + i * 0.18, by = base - (i < 2 ? 24 : 48) * k; box(c, x + q * k - 4 * k, by - 26 * k, 8 * k, 26 * k, '#f6efe0', 2); if (lit) { oval(c, x + q * k, by - 34 * k, (4 + Math.sin(t * 9 + i) * 0.7) * k, 8 * k, '#ffc14d'); oval(c, x + q * k, by - 32 * k, 2 * k, 4.4 * k, '#fff3c0'); } }
      // The people. Who stops believing turns round and leaves; one never does.
      folk.forEach((p, i) => {
        const here = i === 0 ? n >= 3 || belief > 0.1 : p.rank < belief * 1.05, aim = here ? p.spot : p.side * (W / 2 + 60 * k + p.j * 14), d = aim - p.x, far = Math.abs(d) > 3; if (Math.abs(p.x) > W) p.x = p.side * (W / 2 + 50 * k + hash(p.n, 2) * 90);
        if (!STILL) p.x += Math.sign(d) * Math.min(Math.abs(d), (here ? 520 : 250) * p.pace * dt * k); const px = x + p.x, bow = here && !far && belief > 0.35 ? Math.max(0, Math.sin(t * 2.6 + p.j * 0.35)) * 0.62 * belief : 0; if (Math.abs(p.x) > W / 2 + 40 * k) return;
        c.save(); c.translate(px, base + (hash(p.n, 6) * 16 + 4) * k); c.rotate(-p.side * bow); figure(c, p, 0, 0, 1.02 * k, STILL ? 0 : t, { walk: far && !STILL, dir: far ? Math.sign(d) : -p.side, arms: here && !far && belief > 0.35 ? 'up' : '', sad: !here, leg: P.leg }); c.restore();
      });
      const up = toss ? clamp(toss.at / toss.len) : 1, lift = toss ? Math.sin(up * Math.PI) * (toss.all > 1 ? 60 + Math.sin(t * 30) * 14 : 120) * k : 0, turn = toss ? (toss.all > 1 ? t * 26 : up * TAU * 3 + (seen.at(-1) === false ? Math.PI * up : 0)) : seen.length && !seen.at(-1) ? Math.PI : 0, cy = flat - 44 * k - lift;
      sparks = sparks.filter((s) => { s.vy += 1500 * dt; s.x += s.vx * dt; s.y += s.vy * dt; const sy = flat - 60 * k + s.y * k; coin(c, x + s.x * k, sy, 9 * k, s.r + t * 14); return sy < H + 20; });
      coin(c, x, cy, 46 * k, turn);
      if (belief > 0.3) { const g = clamp((belief - 0.3) / 0.3), y = cy - (44 + (1 - g) * 60) * k; c.globalAlpha = g; shape(c, [[x - 30 * k, y], [x - 36 * k, y - 32 * k], [x - 17 * k, y - 18 * k], [x, y - 40 * k], [x + 17 * k, y - 18 * k], [x + 36 * k, y - 32 * k], [x + 30 * k, y]], '#ffd76b'); for (const q of [-36, 0, 36]) dot(c, x + q * k, y - (q ? 34 : 42) * k, 4 * k, '#e8506b'); c.globalAlpha = 1; }
      if (!STILL || belief > 0.5) { const p = folk[2], q = folk[0]; if (belief > 0.8) bubble(c, x + p.x, base - 92 * k, 'It’s magic!', (belief - 0.8) * 6); else if (n > 60 && belief < 0.12) bubble(c, x + q.x, base - 82 * k, 'Give it time.', 1 - lerp(0, 1, belief * 8)); }
    },
  };
  if (!STILL) tell(); return run(scene);
}
