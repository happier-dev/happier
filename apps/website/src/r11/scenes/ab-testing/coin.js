// The lucky coin, at a stall that sells lucky charms. It came up heads three times, so everybody wants it and the price tag climbs. Go on tossing: the
// tosses are really random, the range under it is worked out from them, one after the other they put their money away, and in the end it costs what it says on it.
import { STILL, TAU, clamp, hash, isDark, lerp, run, set } from '../scene.js';
import { box, dot, figure, line, oval, shape, someone, words } from '../insights/folk.js';

/** The range the real rate can lie in (Wilson, 95 of 100), as shares of one. */
export function range(hits, n) { if (!n) return [0, 1]; const z = 1.96, p = hits / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z / d) * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [Math.max(0, m - w), Math.min(1, m + w)]; }
const num = (n) => n.toLocaleString('en-US'), in100 = (v) => Math.round(v * 100);
/** What can honestly be said after n tosses. */
export function verdict(h, n) {
  if (!n) return '<b>Is it a lucky coin?</b> Toss it.';
  const [a, b] = range(h, n), says = `<b>${num(h)} ${h === 1 ? 'head' : 'heads'} in ${num(n)}.</b> `, between = `The true number lies between ${in100(a)} and ${in100(b)} in 100. `;
  if (n < 20) return `${says}${between}Too few to say.`;
  if (a > 0.5 || b < 0.5) return `${says}Luck does that, too, about once in twenty times. Toss on.`;
  return `${says}${between}${n < 500 ? 'Too close to call.' : 'It’s a coin.'}`;
}
const chip = (heads) => `<i${heads ? ' data-h' : ''}></i>`;
export const html = `<div class="co"><canvas aria-hidden="true"></canvas><p class="co__l" aria-hidden="true">${chip(1).repeat(3)}${'<i data-no></i>'.repeat(9)}</p>
  <div class="co__r" aria-hidden="true"><span>Never</span><p style="--a:44%;--b:100%;--p:100%"><i></i><u></u><em>An ordinary coin</em></p><span>Always</span></div>
  <p class="ab-t" aria-live="off">${verdict(3, 3)}</p><div class="ab-k"><button type="button" data-n="1">Toss it</button><button type="button" data-n="100">100 times</button><button type="button" data-n="1000">1,000 times</button><button type="button" data-n="0">New coin</button></div></div>`;

/** What the tag asks for, from an ordinary coin to one everybody believes in. The stall's charms hang from its awning: [where, how low, what]. */
const PRICE = ['€1', '€2', '€5', '€20', '€100', '€500'], CHARMS = [[-0.88, 26, 'shoe'], [-0.62, 40, 'clover'], [-0.4, 22, 'bird'], [0.42, 24, 'clover'], [0.66, 34, 'sock'], [0.9, 24, 'shoe']];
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
  function charm(c, what) {
    c.scale(k, k); if (what === 'shoe') { c.strokeStyle = '#b9c2cd'; c.lineWidth = 6; c.lineCap = 'butt'; c.beginPath(); c.arc(0, 4, 10, Math.PI * 0.75, Math.PI * 2.25); c.stroke(); for (const q of [-9, 9]) dot(c, q, 2, 1.2, '#4b5361'); }
    if (what === 'clover') { line(c, [[0, 3], [5, 17]], '#3f8a4b', 2.4); for (const [a, b] of [[-5, -2], [5, -2], [-5, 7], [5, 7]]) dot(c, a, b, 5.6, '#58b064'); }
    if (what === 'bird') { oval(c, 0, 4, 11, 9.5, '#e0473f'); dot(c, 0, -5, 5, '#2a2230'); line(c, [[0, -3], [0, 13]], '#2a2230', 1.6); for (const [a, b] of [[-5, 2], [5, 2], [-4, 8], [4, 8]]) dot(c, a, b, 1.9, '#2a2230'); }
    if (what === 'sock') { shape(c, [[-6, -7], [6, -7], [6, 9], [15, 14], [13, 21], [2, 20], [-6, 13]], '#f4b942'); box(c, -6, -7, 12, 5, '#fff6e4'); box(c, -6, 1, 12, 4, '#d8465a'); dot(c, 11, 17, 2.6, '#33275c'); }
  }
  function bubble(c, x, y, text, up) { if (up <= 0) return; const px = Math.max(13, 15 * k); c.font = `500 ${px}px Inter, system-ui, sans-serif`; const w = c.measureText(text).width + 24; x = clamp(x, w / 2 + 8, W - w / 2 - 8); c.globalAlpha = clamp(up); box(c, x - w / 2, y - px * 2, w, px * 2, '#fff', px * 0.8); shape(c, [[x - 6, y - 1], [x + 6, y - 1], [x, y + 8]], '#fff'); words(c, text, x, y - px * 0.66, px, '#1d1a2c'); c.globalAlpha = 1; }
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w, hh, phone) {
      W = w; H = hh; k = phone ? 0.78 : clamp(W / 1700, 0.9, 1.08); base = H - 46 * k;
      P = isDark() ? { floor: '#120d24', wall: '#33275c', post: '#6b4a34', wood: '#8a5a38', wood2: '#734828', red: '#b93a4e', cream: '#eee3cf', leg: '#0b0817' } : { floor: '#2a1f4d', wall: '#4a3a85', post: '#8a5f41', wood: '#b67c4c', wood2: '#9a6338', red: '#d8465a', cream: '#fff6e4', leg: '#1b1533' };
      const each = phone ? 6 : EACH; if (folk.length !== each * 2) folk = Array.from({ length: each * 2 }, (_, i) => { const side = i % 2 ? 1 : -1, j = Math.floor(i / 2); return { ...someone(i * 17 + 5), side, j, x: side * 3000, rank: (j + hash(i, 3) * 0.6) / each, away: 0 }; });
      folk.forEach((p) => { p.spot = p.side * ((phone ? 150 : 206 * k + 26) + p.j * (phone ? 26 : Math.max(42, (W / 2 - 236 * k) / each)) + hash(p.n, 8) * 12) * (phone ? 0.86 : 1); });
      if (STILL && !n) { n = 3; h = 3; seen = [true, true, true]; belief = 1; folk.forEach((p) => { p.x = p.spot; }); tell(); }
    },
    frame(c, t, dt) {
      if (!STILL) {
        if (toss) { toss.at += dt; const due = Math.round(toss.all * clamp(toss.at / toss.len) ** 1.6), done = toss.all - toss.left; for (let i = done; i < due; i++) { add(toss.fixed ?? heads()); toss.left -= 1; } if (toss.all > 1 && sparks.length < 60) sparks.push({ x: 0, y: 0, vx: (Math.random() - 0.5) * 760, vy: -420 - Math.random() * 380, r: Math.random() * 6 }); if (!toss.left) { toss = null; idle = 0; } if (toss === null || toss.all > 1) tell(); }
        else { idle += dt; if (!mine) { if (stage < 3 && idle > 0.18) { stage += 1; go(1, true); } else if (stage >= 3 && idle > [0, 0, 0, 4.2, 3, 4, 7][stage]) { stage += 1; if (stage === 7) go(0); else go([10, 100, 1000][stage - 4]); } } else if (idle > 40) { mine = false; go(0); } }
        const g = goal(); belief += (g - belief) * clamp(dt * 2.2); if (Math.abs(g - belief) < 0.01) belief = g;
      }
      const x = W / 2, half = (W < 820 ? 128 : 196) * k, top = base - 74 * k, flat = base - 88 * k, roof = base - 246 * k; box(c, 0, base, W, H - base, P.floor);
      // The lights over the square, and those round the sign: they run while somebody still believes in it.
      for (let i = 0, n1 = Math.ceil(W / (150 * k)); i < n1; i++) { const a = i * 150 * k, sag = (q) => 26 * k + Math.sin(q * Math.PI) * 26 * k; line(c, Array.from({ length: 9 }, (_, j) => [a + (j / 8) * 150 * k, sag(j / 8)]), 'rgba(255,255,255,.16)', 1.5); for (let j = 1; j < 8; j += 2) dot(c, a + (j / 8) * 150 * k, sag(j / 8) + 5 * k, 3.6 * k, ['#ffd76b', '#f28aa3', '#8fd3c8', '#ffd76b'][(j >> 1) % 4]); }
      // The stall: a back wall, charms on strings, whoever sells them, a counter, and under it a bucket full of the only lucky coin.
      box(c, x - half, roof + 40 * k, half * 2, base - roof - 40 * k, P.wall); for (const s of [-1, 1]) box(c, x + s * half - 5 * k, roof + 20 * k, 10 * k, base - roof - 20 * k, P.post);
      for (const [q, low, what] of CHARMS) { const cx = x + q * half * 0.93, cy1 = roof + (52 + low) * k; line(c, [[cx, roof + 40 * k], [cx, cy1 - 8 * k]], 'rgba(255,255,255,.4)', 1.3); c.save(); c.translate(cx, cy1); c.rotate(Math.sin(t * 1.3 + q * 7) * 0.12); charm(c, what); c.restore(); }
      const seller = { ...someone(904), coat: '#3a9aa5', cut: 3, tall: 1.2 }; figure(c, seller, x + half * 0.66, base - 34 * k, 1.25 * k, STILL ? 0 : t, { arms: belief > 0.35 ? 'out' : '', dir: -1, sad: n > 60 && belief < 0.12, leg: P.leg });
      box(c, x - half - 8 * k, top, half * 2 + 16 * k, 10 * k, P.cream, 3); box(c, x - half, top + 10 * k, half * 2, base - top - 10 * k, P.wood); for (let i = 1; i < 6; i++) box(c, x - half + (i * half) / 3 - k, top + 10 * k, 2 * k, base - top - 10 * k, P.wood2);
      const wide = half + 20 * k; for (let i = 0; i < 12; i++) { const a = x - wide + (i * wide) / 6, w = wide / 6, hue = i % 2 ? P.cream : P.red; shape(c, [[x + (a - x) * 0.88, roof], [x + (a + w - x) * 0.88, roof], [a + w, roof + 38 * k], [a, roof + 38 * k]], hue); c.fillStyle = hue; c.beginPath(); c.arc(a + w / 2, roof + 38 * k - 0.7, w / 2, 0, Math.PI); c.fill(); }
      const sw = 92 * k, sy = roof - 34 * k; box(c, x - sw, sy, sw * 2, 40 * k, '#2b1c4a', 9 * k); words(c, 'Lucky charms', x, sy + 26 * k, Math.max(15, 19 * k), '#fff6e4', { weight: 600 }); for (let i = 0; i < 22; i++) { const u = i < 9 ? [-1 + i / 4, 0] : i < 11 ? [1, (i - 8) / 3] : i < 20 ? [1 - (i - 11) / 4, 1] : [-1, (22 - i) / 3], on = belief > 0.02 && (STILL || Math.floor(t * 6 + i) % 3 > 0) && i / 22 < belief + 0.05; dot(c, x + u[0] * sw, sy + u[1] * 40 * k, 3.4 * k, on ? '#ffd76b' : '#7d6aa8'); }
      const bx = x - half * 0.62, by = base + 12 * k; for (const [q, d] of [[-14, 0], [0, 4], [14, 0], [-7, 9], [8, 9]]) coin(c, bx + q * k, by - (34 + d) * k, 9 * k, 0); shape(c, [[bx - 25 * k, by - 34 * k], [bx + 25 * k, by - 34 * k], [bx + 19 * k, by], [bx - 19 * k, by]], '#8d97a6'); box(c, bx - 27 * k, by - 37 * k, 54 * k, 6 * k, '#b9c2cd', 3);
      // The coin stands on the counter, and beside it what it costs at this moment.
      shape(c, [[x - 20 * k, flat - 4 * k], [x + 20 * k, flat - 4 * k], [x + 27 * k, top], [x - 27 * k, top]], P.wood2); const ask = PRICE[clamp(Math.round(belief * 5.4 - 0.3), 0, 5)], tx = x - half * (W < 820 ? 0.6 : 0.66), tp = Math.max(17, 21 * k); shape(c, [[tx - 9 * k, top], [tx + 9 * k, top], [tx, top - 14 * k]], P.wood2); box(c, tx - 34 * k, top - 44 * k, 68 * k, 34 * k, '#fff', 6 * k); words(c, ask, tx, top - 27 * k + tp * 0.36, tp, '#1d1a2c', { weight: 650 });
      // The people. Who stops believing turns round and leaves; one never does.
      folk.forEach((p, i) => {
        const here = i === 0 ? n >= 3 || belief > 0.1 : p.rank < belief * 1.05, aim = here ? p.spot : p.side * (W / 2 + 60 * k + p.j * 14), d = aim - p.x, far = Math.abs(d) > 3; if (Math.abs(p.x) > W) p.x = p.side * (W / 2 + 50 * k + hash(p.n, 2) * 90);
        if (!STILL) p.x += Math.sign(d) * Math.min(Math.abs(d), (here ? 520 : 250) * p.pace * dt * k); const px = x + p.x, buys = here && !far && belief > 0.35, wave = buys ? Math.sin(t * 7 + p.n) : 0, size = 1.02 * k, look = far ? Math.sign(d) : -p.side; if (Math.abs(p.x) > W / 2 + 40 * k) return;
        c.save(); c.translate(px, base + (hash(p.n, 6) * 16 + 4) * k - (buys && !STILL ? Math.max(0, Math.sin(t * 5 + p.n * 1.7)) * 7 * k : 0)); figure(c, p, 0, 0, size, STILL ? 0 : t, { walk: far && !STILL, dir: look, arms: buys ? 'out' : '', sad: !here, leg: P.leg });
        if (buys) { c.translate(look * 16 * size * p.tall, -35 * size * p.tall); c.rotate(look * (-0.5 + wave * 0.28)); box(c, -4 * k, -20 * k, 11 * k, 21 * k, ['#8fd08a', '#f0a86e', '#8ab8ea'][p.n % 3], 1.5 * k); dot(c, 1.5 * k, -9.5 * k, 2.6 * k, 'rgba(255,255,255,.75)'); } c.restore();
      });
      const up = toss ? clamp(toss.at / toss.len) : 1, lift = toss ? Math.sin(up * Math.PI) * (toss.all > 1 ? 60 + Math.sin(t * 30) * 14 : 120) * k : 0, turn = toss ? (toss.all > 1 ? t * 26 : up * TAU * 3 + (seen.at(-1) === false ? Math.PI * up : 0)) : seen.length && !seen.at(-1) ? Math.PI : 0, cy = flat - 44 * k - lift;
      sparks = sparks.filter((s) => { s.vy += 1500 * dt; s.x += s.vx * dt; s.y += s.vy * dt; const sy = flat - 60 * k + s.y * k; coin(c, x + s.x * k, sy, 9 * k, s.r + t * 14); return sy < H + 20; });
      coin(c, x, cy, 46 * k, turn);
      if (!STILL || belief > 0.5) { const p = folk[W < 820 ? 1 : 2], q = folk[0]; if (belief > 0.8) bubble(c, x + p.x, base - 92 * k, 'I’ll take two!', (belief - 0.8) * 6); else if (n > 60 && belief < 0.12) bubble(c, x + q.x, base - 82 * k, 'Give it time.', 1 - lerp(0, 1, belief * 8)); }
    },
  };
  if (!STILL) tell(); return run(scene);
}
