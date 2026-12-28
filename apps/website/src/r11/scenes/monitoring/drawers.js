// The database as a cabinet of small drawers, as wide as the screen. Without an index one question opens every drawer, and that is where
// the 2.4 seconds go. With the agent's fix it opens one. The request's trace stands above it and is redrawn with it.
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, lerp, press, run, set } from '../scene.js';
import { box } from './paint.js';

/** Name, where it starts and how long it takes, in milliseconds: since version 1.4.2, and with the fix. */
const SPANS = [['POST /checkout', [0, 2410], [0, 632]], ['auth.verify', [24, 96], [24, 96]], ['SELECT … FROM orders', [145, 1790], [145, 12]], ['payments.charge', [1952, 362], [174, 362]]], ALL = 2410, SQL = 2;
const AJAR = 0.55, T = { from: 0.6, search: 4.6, found: 5.4, turn: 10.2, lap: 16 }, SAYS = ['The database opens every drawer to find Maya’s orders.', 'With the index it knows which drawer. It opens one.'];
const ms = (n) => `${Math.round(n).toLocaleString('en-US')} ms`;

export const html = `<div class="dw"><div class="dw__t"><ol>${SPANS.map(([name, [at, long]], i) => `<li${i === SQL ? ' data-sql' : ''}><span>${i === SQL ? '<em>SQL</em>' : ''}${name}</span><i><b style="left:${(at / ALL) * 100}%;width:${(long / ALL) * 100}%"></b></i><span class="tnum">${ms(long)}</span></li>`).join('')}</ol>
    <div class="dw__a">${mark('claude')}<p><b>Claude Code</b> found no index on <code>orders.customer_id</code> since v1.4.2. The fix PR adds it.</p></div></div>
  <div class="dw__k"><p aria-live="polite">${SAYS[0]}</p><div role="group" aria-label="Which version"><button type="button" aria-pressed="true">Since v1.4.2</button><button type="button" aria-pressed="false">With the fix</button></div></div><canvas aria-hidden="true"></canvas></div>`;

export function mount(host) {
  const el = host.querySelector('.dw'), canvas = el.querySelector('canvas'), rows = [...el.querySelectorAll('li')].map((li) => [li.querySelector('b'), li.lastElementChild]), says = el.querySelector('.dw__k p'), keys = [...el.querySelectorAll('button')];
  let W, H, shut, ajar, cols, lines, w, h, x0, mine, mode = 0, shown = -1, held = 0, change = 0;
  const show = (m) => { if (shown === m) return; shown = m; press(keys, m); set(says, SAYS[m]); };
  function drawer(c, i, out, hot) {
    const x = x0 + (i % cols) * w, y = 12 + Math.floor(i / cols) * h, tone = hash(i, 4) * 0.12;
    box(c, x + 2, y + 2, w - 4, h - 4, '#4a2c1c', 3);
    if (out > 0.02) box(c, x + 2, y + 2, w - 4, h - 4, '#1c0f08', 3);
    const d = out * 9, near = Math.min(1, out * 1.2); box(c, x + 3 - d * 0.35, y + 3 + d, w - 6 + d * 0.7, h - 7, hot ? '#ffd79a' : `rgb(${[[128, 160, 196], [77, 110, 132], [46, 80, 80]].map(([from, more, to]) => Math.round(lerp(from + tone * more, to, near))).join()})`, 3);
    if (out > 0.3) { c.fillStyle = '#fff3dc'; for (let n = 0; n < 4; n++) c.fillRect(x + 9 + n * ((w - 22) / 4), y + 5 + (n % 2) * 2, (w - 30) / 4, d); }
    box(c, x + w / 2 - 11, y + h * 0.3 + d, 22, 9, '#efdcb8', 1.5); c.fillStyle = '#d9a452'; c.beginPath(); c.arc(x + w / 2, y + h * 0.72 + d, 2.8, 0, 7); c.fill();
  }
  /** The whole cabinet once, every drawer shut or every one ajar, so a frame only draws the drawers that move. */
  const sheet = (out, dpr) => { const n = document.createElement('canvas'); n.width = W * dpr; n.height = H * dpr; const c = n.getContext('2d'); c.scale(dpr, dpr); box(c, 0, 0, W, 12 + lines * h + 4, '#3a2115'); box(c, 0, 0, W, 9, '#8a5733'); for (let i = 0; i < cols * lines; i++) drawer(c, i, out, false); return n; };
  const scene = {
    el, canvas, still: 3.4,
    layout(W_, H_, phone, dpr) { W = W_; H = H_; w = phone ? 46 : 58; h = phone ? 38 : 44; cols = Math.ceil(W / w) + 1; x0 = (W - cols * w) / 2; lines = Math.floor((H - 14) / h); mine = Math.floor(lines * 0.62) * cols + Math.floor(cols * (phone ? 0.6 : 0.68)); shut = sheet(0, dpr); ajar = sheet(AJAR, dpr); },
    frame(c, now, dt) {
      if (!STILL) { if (now > T.lap && !held) { scene.restart(); now = 0; mode = 0; } else if (now > T.turn && !held) mode = 1; if (held && now > 14) { held = 0; mode = 0; scene.restart(); now = 0; } } show(mode);
      change = STILL ? mode : clamp(change + (mode ? dt : -dt) * 1.3); const k = ease(change), t = STILL ? scene.still : mode && !held ? now - T.turn : now, count = cols * lines;
      const v = mode ? 0 : clamp((t - T.from) / (T.search - T.from)), head = mode ? -1 : v * count, single = mode ? ease((t - 0.8) / 0.35) * (1 - ease((t - 4.6) / 0.4)) : 0;
      c.save(); c.beginPath(); c.rect(0, 0, W, 12 + lines * h + 4); c.clip(); c.drawImage(shut, 0, 0, W, H);
      const calm = 1 - clamp((t - T.found) / 0.8), done = mode ? 0 : Math.floor(clamp(head - count * 0.02, 0, count)), edge = v >= 1 ? count : done;
      if (!mode && calm === 1 && edge) { const row = Math.floor(edge / cols), y = 12 + row * h; c.save(); c.beginPath(); c.rect(0, 0, W, y); c.rect(0, y, x0 + (edge % cols) * w, h); c.clip(); c.drawImage(ajar, 0, 0, W, H); c.restore(); }
      if (!mode) for (let i = calm === 1 ? edge : 0; i < count && i <= head; i++) { const since = (head - i) / count, out = Math.max(AJAR * calm, v < 1 ? 1 - since * 26 : 0); if (out < 0.02) break; if (i !== mine) drawer(c, i, out, v < 1 && since < 0.03); }
      const own = mode ? (STILL ? 1 : single) : head >= mine ? (t > 8.6 ? 1 - ease((t - 8.6) / 0.5) : 1) : 0; if (own > 0.02) { const x = x0 + (mine % cols) * w + w / 2, y = 12 + Math.floor(mine / cols) * h + h / 2, g = c.createRadialGradient(x, y, 6, x, y, 110); g.addColorStop(0, `rgba(255,214,140,${0.6 * own})`); g.addColorStop(1, 'rgba(255,214,140,0)'); c.fillStyle = g; c.fillRect(x - 110, y - 110, 220, 220); drawer(c, mine, own, true); }
      if (v > 0 && v < 1) { const y = 12 + Math.floor(head / cols) * h, x = x0 + (head % cols) * w, g = c.createRadialGradient(x, y + h / 2, 4, x, y + h / 2, 190); g.addColorStop(0, 'rgba(255,206,128,.34)'); g.addColorStop(1, 'rgba(255,206,128,0)'); c.fillStyle = g; c.fillRect(x - 190, y - 170, 380, 380); }
      c.restore();
      SPANS.forEach(([, a, b], i) => { const at = lerp(a[0], b[0], k), long = lerp(a[1], b[1], k), key = `${at.toFixed(0)}|${long.toFixed(0)}`, [bar, num] = rows[i]; if (bar.key === key) return; bar.key = key; bar.style.left = `${(at / ALL) * 100}%`; bar.style.width = `${(long / ALL) * 100}%`; set(num, ms(long)); });
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { mode = i; held = 1; scene.restart(); show(i); scene.redraw(); }; });
  return run(scene);
}
