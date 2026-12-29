// The opening: a tower of a hundred glasses, and agents who pour lemonade at the top. A glass fills when the ones above it are full, so the whole tower does
// it by itself, until one glass stands upside down: everything below it stays dry, and nobody at the table knows why. Turn it over.
import { STILL, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { TREE_MARKS_URL } from '../../engines/tree-mark.js';
import { agent, person, somebody } from '../teams/people.js';
import { bubble, say, tell } from './parts.js';

/** A hundred glasses: five rows on a wide screen, eight on a phone. The number is the top row. */
const WIDE = [18, 19, 20, 21, 22], NARROW = [9, 10, 11, 12, 13, 14, 15, 16], POUR = ['claude', 'codex', 'antigravity', 'opencode'], TURNED = [8, 12, 5, 10];
const below = (rows) => (rows.length * (rows.length + 1)) / 2 - 1;
const waits = (rows, full) => `<b>${full} of 100 done.</b> One waits for you, and ${below(rows)} others wait for that one.`;
const LINES = [waits(WIDE, 100 - 1 - below(WIDE)), waits(NARROW, 64), '<b>100 of 100 done.</b> Cheers.'];
/** A jug of lemonade with its agent's mark. It turns round its handle, and its lip then stands SPOUT away from the agent's middle. */
const SPOUT = 90, JUG = (id) => `<svg class="tw__ju" viewBox="0 0 60 64" aria-hidden="true"><path d="M44 16c16-3 17 30-2 28" fill="none" style="stroke:var(--jug)" stroke-width="5" stroke-linecap="round"/><path d="M8 20h36l-3 36c0 4-3 6-7 6H18c-4 0-7-2-7-6z" fill="#ffe14d"/><path d="M2 5c5 0 7 3 7 7l3 45c0 4 3 5 6 5h16c3 0 6-1 6-5l5-52z" fill="rgba(225,236,255,.34)" style="stroke:var(--jug)" stroke-width="2.6" stroke-linejoin="round"/><circle cx="33" cy="22" r="7.5" fill="#fff6b0" stroke="#f0b400" stroke-width="2.6"/><rect x="16" y="33" width="21" height="21" rx="5" fill="#fffdf4"/><svg x="18.5" y="35.5" width="16" height="16" fill="#1d1a16" color="#1d1a16"><use href="${TREE_MARKS_URL}#${id}"/></svg></svg>`;
const guest = (n, side) => `<span class="tw__g" data-side="${side}">${typeof n === 'string' ? person(n) : person(somebody(n))}</span>`;
export const html = `<div class="tw"><div class="tw__s">
    <div class="tw__p" aria-hidden="true">${guest(3, 'l')}${guest('jonas', 'l')}${guest('maya', 'l')}${guest('priya', 'r')}${guest('ben', 'r')}${guest(8, 'r')}<p class="tw__q">${bubble('Why did it stop?', 'l')}</p></div>
    ${POUR.map((id) => `<span class="tw__a" aria-hidden="true">${agent(id)}${JUG(id)}<i></i></span>`).join('')}
    <i class="tw__t" aria-hidden="true"></i><canvas role="img" aria-label="A tower of a hundred glasses. Agents pour lemonade at the top and the glasses below fill by themselves. One glass is upside down, and everything under it stays empty."></canvas>
    <button type="button" class="tw__go">Turn it over</button></div>
  <div class="tk-f">${say(LINES[0], LINES)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.tw'), stage = el.querySelector('.tw__s'), canvas = el.querySelector('canvas'), button = el.querySelector('.tw__go'), says = el.querySelector('.tk-say span'), ask = el.querySelector('.tw__q'), pourers = [...el.querySelectorAll('.tw__a')].map((n) => ({ n, x: 0 })), eyes = [...el.querySelectorAll('.tw__g .pp__e')];
  let rows = WIDE, g = [], w = 50, high = 60, W = 0, H = 0, base = 0, dpr = 1, ink = '#fff', sprites, round = 0, turned = 8, clock = 0, flipped = -1, over = -1, tall = 0.62;

  const bowl = (c, s) => { c.beginPath(); c.moveTo(-0.42 * s, 0); c.bezierCurveTo(-0.43 * s, 0.4 * s, -0.24 * s, 0.62 * s, 0, 0.64 * s); c.bezierCurveTo(0.24 * s, 0.62 * s, 0.43 * s, 0.4 * s, 0.42 * s, 0); c.closePath(); };
  /** The liquid in a glass that is `k` full, with its light rim. */
  const lemonade = (c, s, k) => { const top = 0.64 * s * (1 - k) + 0.05 * s * k; c.save(); bowl(c, s); c.clip(); const paint = c.createLinearGradient(0, top, 0, 0.64 * s); paint.addColorStop(0, '#fff6b4'); paint.addColorStop(0.35, '#ffe658'); paint.addColorStop(1, '#f6c81f'); c.fillStyle = paint; c.fillRect(-s / 2, top, s, s); c.fillStyle = 'rgba(255,250,225,.85)'; c.fillRect(-s / 2, top, s, Math.max(1, s * 0.03)); c.restore(); };
  function glass(c, s) {
    const dark = isDark(); c.lineCap = 'round'; bowl(c, s); c.fillStyle = dark ? 'rgba(220,228,255,.07)' : 'rgba(90,110,170,.07)'; c.fill(); c.strokeStyle = ink; c.lineWidth = Math.max(1, s * 0.026); c.stroke();
    c.beginPath(); c.moveTo(0, 0.64 * s); c.lineTo(0, 1.08 * s); c.moveTo(-0.2 * s, 1.12 * s); c.quadraticCurveTo(0, 1.05 * s, 0.2 * s, 1.12 * s); c.stroke();
    c.beginPath(); c.moveTo(-0.32 * s, 0.1 * s); c.quadraticCurveTo(-0.31 * s, 0.32 * s, -0.2 * s, 0.46 * s); c.strokeStyle = dark ? 'rgba(255,255,255,.5)' : 'rgba(255,255,255,.95)'; c.lineWidth = Math.max(1, s * 0.045); c.stroke();
  }
  /** A slice of lemon on the rim. */
  const slice = (c, x, y, r) => { c.save(); c.translate(x, y); c.rotate(-0.5); c.fillStyle = '#f2b705'; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill(); c.fillStyle = '#fff8c9'; c.beginPath(); c.arc(0, 0, r * 0.8, 0, 7); c.fill(); c.strokeStyle = '#ffd92e'; c.lineWidth = r * 0.5; c.beginPath(); c.arc(0, 0, r * 0.44, 0, 7); c.stroke(); c.strokeStyle = '#fff8c9'; c.lineWidth = Math.max(0.8, r * 0.14); c.beginPath(); for (let i = 0; i < 3; i++) { const q = (i * Math.PI) / 3; c.moveTo(Math.cos(q) * r * 0.8, Math.sin(q) * r * 0.8); c.lineTo(-Math.cos(q) * r * 0.8, -Math.sin(q) * r * 0.8); } c.stroke(); c.restore(); };
  const sprite = (draw) => { const m = document.createElement('canvas'); m.width = Math.ceil(w * 1.1 * dpr); m.height = Math.ceil(w * 1.3 * dpr); const c = m.getContext('2d'); c.scale(dpr, dpr); c.translate(w * 0.55, w * 0.08); draw(c); return m; };
  const put = (c, m, x, y) => c.drawImage(m, x - w * 0.55, y - w * 0.08, w * 1.1, w * 1.3);

  const full = (q) => q.k >= 1;
  function begin(jump) {
    clock = 0; flipped = -1; over = -1; turned = Math.round((TURNED[round % TURNED.length] / WIDE[0]) * rows[0]); g = rows.map((n, r) => Array.from({ length: n }, (_, i) => ({ r, i, x: W / 2 + (i - (n - 1) / 2) * w, y: base - (rows.length - r) * high, k: 0 })));
    if (jump) for (let t = 0; t < 7; t += 0.05) pour(0.05);
  }
  /** Who may fill: at the top the one an agent stands at, below everybody whose glasses above are full. */
  function pour(dt) {
    clock += dt; if (flipped >= 0) flipped += dt; const n = rows[0], each = n / pourers.length, dry = flipped < 0.45;
    pourers.forEach((p, a) => {
      const first = Math.round(a * each), last = Math.round((a + 1) * each) - 1; let at = -1; for (let i = first; i <= last; i++) if (!full(g[0][i]) && !(i === turned && dry)) { at = i; break; }
      p.at = at; const home = g[0][first].x + (g[0][last].x - g[0][first].x) * 0.5, reach = tall * SPOUT, want = at < 0 ? (turned >= first && turned <= last && dry ? g[0][turned].x - w * 1.9 : home) : g[0][at].x + reach; p.x = p.x === 0 ? want : lerp(p.x, want, 1 - Math.exp(-dt * 13)); if (at >= 0 && Math.abs(p.x - want) < w * 0.22 && clock > 0.25) { g[0][at].k = Math.min(1, g[0][at].k + dt / 0.34); p.on = true; } else p.on = false;
    });
    for (let r = 1; r < g.length; r++) for (const q of g[r]) { const a = g[r - 1][q.i - 1], b = g[r - 1][q.i]; if ((!a || full(a)) && (!b || full(b))) q.k = Math.min(1, q.k + dt / (0.42 + hash(q.i, r) * 0.2)); }
  }
  const turn = () => { if (flipped >= 0 || over >= 0) return; flipped = 0; button.disabled = true; };
  const scene = {
    el, canvas, still: 0, threshold: 0.1,
    layout(cw, ch, phone, ratio) {
      W = cw; H = ch; dpr = ratio; rows = phone ? NARROW : WIDE; w = Math.min(54, (W - (phone ? 14 : 40)) / rows.at(-1)); high = w * 1.14; base = H - (phone ? 30 : 58); ink = isDark() ? 'rgba(226,232,255,.62)' : 'rgba(62,76,130,.55)';
      tall = phone ? 0.42 : 0.66; el.style.setProperty('--ag', `${(120 * tall).toFixed(0)}px`); pourers.forEach((p) => { p.x = 0; }); sprites = { empty: sprite((c) => glass(c, w)), full: sprite((c) => { lemonade(c, w, 1); glass(c, w); }) }; begin(true); if (!STILL) { round = 0; begin(); }
    },
    frame(c, t, dt) {
      if (dt) pour(dt); const all = g.flat(), done = all.filter(full).length, stuck = flipped < 0 && done >= 100 - 1 - below(rows); if (stuck && clock > 9.5 && !STILL) turn();
      if (done === 100 && over < 0) over = 0; if (over >= 0) { over += dt; if (over > 4.6 && !STILL) { round += 1; begin(); } }
      const fade = over > 3.9 ? clamp(1 - (over - 3.9) / 0.6) : clock < 0.4 && !STILL && round ? clamp(clock / 0.4) : 1; c.globalAlpha = fade; c.lineCap = 'round';
      const line = (x1, y1, x2, y2, thick) => { c.strokeStyle = '#ffdf45'; c.lineWidth = thick; c.beginPath(); c.moveTo(x1, y1); c.quadraticCurveTo(x2, y1, x2, y2); c.stroke(); };
      // What runs over: from a full glass into the two below it, as long as they fill.
      for (let r = 1; r < g.length; r++) for (const q of g[r]) if (q.k > 0 && q.k < 1) { const a = g[r - 1][q.i - 1], b = g[r - 1][q.i]; for (const [p, d] of [[a, 1], [b, -1]]) if (p) line(p.x + d * w * 0.41, p.y + 2, q.x - d * w * 0.05, q.y + w * (0.6 - q.k * 0.5), w * 0.05); }
      pourers.forEach((p) => { p.n.style.transform = `translate(${(p.x - 60 * tall).toFixed(1)}px, ${(g[0][0].y - 118 * tall + (p.on ? 0 : Math.sin(t * 3 + p.x) * 1.5)).toFixed(1)}px)`; p.n.toggleAttribute('data-on', !!p.on); if (p.on) { const q = g[0][p.at]; line(p.x - SPOUT * tall, g[0][0].y - 4 * tall, q.x, q.y + w * (0.6 - q.k * 0.5), w * 0.07); } });
      for (const q of all) {
        const up = q.r === 0 && q.i === turned && (STILL ? flipped < 0 : flipped < 0.45), wobble = over > 0 && over < 1.2 ? Math.sin(over * 30 + q.i) * 1.4 * (1.2 - over) : 0;
        if (up) { const k = flipped < 0 ? 0 : ease(flipped / 0.45); c.save(); c.translate(q.x, q.y + w * 0.56 - Math.sin(k * Math.PI) * w * 0.5); c.rotate(Math.PI * (1 - k)); c.scale(1, 1); c.translate(0, -w * 0.56); put(c, sprites.empty, 0, 0); c.restore(); continue; }
        if (q.k <= 0) put(c, sprites.empty, q.x, q.y); else if (full(q)) put(c, sprites.full, q.x + wobble, q.y); else { c.save(); c.translate(q.x, q.y); lemonade(c, w, q.k); c.restore(); put(c, sprites.empty, q.x, q.y); }
      }
      // Every fifth glass that is full gets its slice of lemon.
      all.forEach((q, i) => { if (full(q) && i % 5 === 2) slice(c, q.x + w * 0.36, q.y - w * 0.02, w * 0.17); });
      // Bubbles, and light on the glasses that are full.
      c.fillStyle = 'rgba(255,252,235,.9)'; for (let i = 0; i < 90; i++) { const q = all[(i * 37) % all.length]; if (!full(q)) continue; const k = (t * (0.35 + hash(i) * 0.4) + hash(i, 2)) % 1; c.globalAlpha = fade * (1 - k) * 0.9; c.beginPath(); c.arc(q.x + (hash(i, 7) - 0.5) * w * 0.3, q.y + w * (0.54 - k * 0.48), w * (0.012 + hash(i, 4) * 0.02), 0, 7); c.fill(); }
      c.globalAlpha = 1;
      const top = g[0][turned]; button.style.left = `${top.x}px`; button.style.top = `${top.y - 8}px`; button.toggleAttribute('data-on', stuck); button.disabled = !stuck; ask.toggleAttribute('data-on', stuck && (STILL || clock > 5)); stage.toggleAttribute('data-stuck', stuck);
      eyes.forEach((e, i) => { e.style.transform = `translate(${i < 3 ? 3 : -3}px, ${stuck ? -2 : 1}px)`; }); tell(says, done === 100 ? LINES[2] : stuck ? waits(rows, done) : `<b>${done} of 100 done.</b> ${flipped >= 0 ? 'There it goes.' : 'Each one starts when the ones above it are full.'}`);
    },
  };
  button.onclick = () => { turn(); if (STILL) { for (let i = 0; i < 160; i++) pour(0.05); scene.redraw(); } };
  run(scene);
}
