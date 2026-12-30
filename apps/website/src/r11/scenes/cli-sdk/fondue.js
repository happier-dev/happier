// One pot of cheese and four long forks. The hands belong to a shell, an editor, a program and anything that speaks HTTP. Whichever fork
// goes in, the same thing comes out: the card on the table shows how each of them asks for the same Action.
import { STILL, TAU, clamp, ease, lerp, press, run, set } from '../scene.js';
import { bar, box, disc, highlight, line, oval } from './parts.js';

const FORKS = [
  { id: 'cli', name: 'CLI', file: 'zsh', hue: '#e5794e', lang: 'shell', code: 'happier send <session> \\\n  "Cover the refresh path"' },
  { id: 'mcp', name: 'MCP', file: 'the tool call your editor makes', hue: '#5aa7dd', lang: 'ts', code: 'session_message_send\n{ "sessionId": "sess_123", "message": "Cover the refresh path" }' },
  { id: 'sdk', name: 'SDK', file: 'steer.ts', hue: '#a48be0', lang: 'ts', code: "const input = { sessionId, message: 'Cover the refresh path' };\nawait happier.actions.execute('session.message.send', input);" },
  { id: 'http', name: 'HTTP', file: 'any language', hue: '#7fc08a', lang: 'json', code: 'POST /v1/actions/session.message.send\n{ "v": 1, "input": { "sessionId": "sess_123", "message": "…" } }' },
];
export const html = `<div class="cx cx-pot"><canvas aria-hidden="true"></canvas>
  <div class="cx-pot__k" role="group" aria-label="Ways to reach an Action">${FORKS.map((f, i) => `<button type="button" aria-pressed="${!i}" style="--hue:${f.hue}">${f.name}</button>`).join('')}</div>
  <div class="cx-pot__c cx-term">${bar(`<span data-file>${FORKS[0].file}</span>`)}${FORKS.map((f, i) => `<pre${i ? '' : ' data-on'}>${highlight(f.code, f.lang)}</pre>`).join('')}</div>
  <p class="cx-say"><span><b>The same Action every time:</b> <code>session.message.send</code></span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.cx-pot'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.cx-pot__k button')], codes = [...el.querySelectorAll('pre')], file = el.querySelector('[data-file]');
  let W, H, k, small, P, hands, at = 0, since = 0.2, extra = 0, up = [STILL ? 1 : 0, 0, 0, 0], bubbles = Array.from({ length: 9 }, (_, i) => ({ x: Math.sin(i * 2.4) * 0.8, y: Math.cos(i * 1.7) * 0.7, t: i * 0.23 }));
  const pick = (i, mine) => { at = i; since = 0; extra = mine ? 4 : 0; press(keys, i); codes.forEach((p, q) => p.toggleAttribute('data-on', q === i)); set(file, FORKS[i].file); if (STILL) up = up.map((_, q) => +(q === i)); };
  keys.forEach((b, i) => { b.onclick = () => { pick(i, true); scene.redraw(); }; });

  function fork(c, i, t) {
    const h = hands[i], f = FORKS[i], v = ease(up[i]), s = h.side, stir = up[i] > 0.05 ? 0 : Math.sin(t * 1.3 + i * 1.7) * 7 * k;
    const hx = h.x + stir * 0.6 - s * v * 14 * k, hy = h.y - v * 32 * k, tx = P.x + h.dip * k + stir, ty = lerp(P.y + 12 * k, P.y - 124 * k, v);
    // Cheese runs back into the pot in long strings.
    if (v > 0.15) for (let q = -1; q <= 1; q++) { const bx = P.x + (h.dip * 0.75 + q * 17) * k, wob = Math.sin(t * 2.2 + q * 2) * 5 * k; c.strokeStyle = q ? '#f7cf5e' : '#ffdf83'; c.lineWidth = (7 - v * 3.4 - Math.abs(q)) * k; c.lineCap = 'round'; c.beginPath(); c.moveTo(tx + q * 9 * k, ty + 16 * k); c.quadraticCurveTo(lerp(tx, bx, 0.5) + wob, lerp(ty, P.y, 0.72) + 6 * k, bx, P.y + 4 * k); c.stroke(); }
    const a = Math.atan2(ty - hy, tx - hx), end = [tx - Math.cos(a) * 26 * k, ty - Math.sin(a) * 26 * k];
    line(c, [[hx, hy], end], '#d5d9e2', 5 * k); line(c, [end, [tx, ty]], '#d5d9e2', 9 * k); line(c, [[hx - Math.cos(a) * 74 * k, hy - Math.sin(a) * 74 * k], [hx + Math.cos(a) * 52 * k, hy + Math.sin(a) * 52 * k]], '#8a5a35', 12 * k); line(c, [[hx - Math.cos(a) * 82 * k, hy - Math.sin(a) * 82 * k], [hx - Math.cos(a) * 70 * k, hy - Math.sin(a) * 70 * k]], f.hue, 14 * k);
    if (v > 0.02) { c.save(); c.translate(tx, ty); c.rotate(a * 0.3); box(c, -21 * k, -19 * k, 42 * k, 38 * k, '#c98d4c', 8 * k); box(c, -21 * k, -19 * k, 42 * k, 26 * k, '#f7cf5e', 9 * k); disc(c, -11 * k, 8 * k, 6 * k, '#f7cf5e'); disc(c, 6 * k, 10 * k, 7 * k, '#f7cf5e'); box(c, -14 * k, -14 * k, 15 * k, 5 * k, '#ffeaa8', 3 * k); c.restore(); }
    // The arm comes in from the side of the screen.
    const ex = s < 0 ? -30 : W + 30, ey = h.from; c.strokeStyle = f.hue; c.lineWidth = 56 * k; c.lineCap = 'butt'; c.beginPath(); c.moveTo(ex, ey); c.quadraticCurveTo(lerp(ex, hx, 0.62), ey + 6 * k, hx + s * 40 * k, hy + 6 * k); c.stroke();
    c.save(); c.translate(hx + s * 40 * k, hy + 6 * k); c.rotate(Math.atan((hy - ey) / (hx - ex)) * 0.8); box(c, -9 * k, -32 * k, 18 * k, 64 * k, 'rgba(255,255,255,.88)', 6 * k); c.restore();
    const skin = ['#f0c39a', '#8d5a3b', '#d79b6d', '#5f3d2b'][i]; box(c, hx - 25 * k, hy - 22 * k, 50 * k, 42 * k, skin, 18 * k); for (let q = 0; q < 3; q++) line(c, [[hx - (12 - q * 12) * k, hy - 6 * k], [hx - (12 - q * 12) * k, hy + 9 * k]], 'rgba(60,30,10,.18)', 2.4 * k);
  }
  const scene = {
    el, canvas, still: 2, threshold: 0.25,
    layout(w, h, phone) {
      W = w; H = h; small = phone; k = small ? 0.62 : clamp(W / 1500, 0.8, 1.06); P = { x: W / 2, y: H - (small ? 250 : 306 * k), table: H - (small ? 122 : 142 * k) };
      const far = small ? 178 : Math.min(430, W / 2 / k - 170), near = small ? 118 : Math.min(262, W / 2 / k - 330);
      hands = [[-1, far, 26, -66, 40], [-1, near, 126, -26, 150], [1, near, 126, 26, 150], [1, far, 26, 66, 40]].map(([side, x, y, dip, from]) => ({ side, x: P.x + side * x * k, y: P.y - y * k, dip, from: P.y - from * k }));
      keys.forEach((b, i) => { const h = hands[i], x = small ? '' : `${clamp(h.x + h.side * 178 * k, 54, W - 54).toFixed(0)}px`; b.style.left = x; b.style.top = small ? '' : `${(h.y + -14 * k).toFixed(0)}px`; });
    },
    frame(c, t, dt) {
      since += dt; if (!STILL && since > 3 + extra) pick((at + 1) % 4, false); up = up.map((v, i) => clamp(v + (i === at && since > 0.25 ? 1 : -1) * dt * 2.6));
      const x = P.x, y = P.y, T = P.table;
      box(c, 0, T, W, H - T, '#a8683a'); box(c, 0, T, W, 7, '#c4814b'); c.fillStyle = 'rgba(60,25,5,.16)'; for (let i = 0; i < 3; i++) c.fillRect(0, T + (38 + i * 36) * k, W, 2);
      // The burner, its flame, and the pot.
      oval(c, x, T + 16 * k, 150 * k, 11 * k, 'rgba(40,16,4,.3)'); for (const s of [-1, 1]) line(c, [[x + s * 104 * k, y + 116 * k], [x + s * 122 * k, T + 14 * k]], '#23202a', 10 * k); box(c, x - 118 * k, y + 116 * k, 236 * k, 12 * k, '#23202a', 6 * k); box(c, x - 34 * k, T - 16 * k, 68 * k, 28 * k, '#3a3644', 7 * k);
      for (const [q, s, hue] of [[0, 1, '#f08a3c'], [0, 0.6, '#ffd873']]) { const fl = (1 + Math.sin(t * 11 + q) * 0.1) * s; c.fillStyle = hue; c.beginPath(); c.moveTo(x - 22 * k * s, T - 16 * k); c.quadraticCurveTo(x - 24 * k * s, T - 38 * k * fl, x + Math.sin(t * 7) * 4 * k, T - 62 * k * fl); c.quadraticCurveTo(x + 24 * k * s, T - 38 * k * fl, x + 22 * k * s, T - 16 * k); c.fill(); }
      box(c, x + 132 * k, y + 26 * k, 104 * k, 26 * k, '#b2301f', 13 * k); disc(c, x + 222 * k, y + 39 * k, 5 * k, '#7c1d10');
      c.fillStyle = '#d9402f'; c.beginPath(); c.moveTo(x - 158 * k, y); c.quadraticCurveTo(x - 152 * k, y + 118 * k, x - 92 * k, y + 120 * k); c.lineTo(x + 92 * k, y + 120 * k); c.quadraticCurveTo(x + 152 * k, y + 118 * k, x + 158 * k, y); c.fill();
      c.fillStyle = 'rgba(255,255,255,.16)'; c.beginPath(); c.ellipse(x - 112 * k, y + 56 * k, 10 * k, 34 * k, 0.24, 0, TAU); c.fill();
      oval(c, x, y, 160 * k, 27 * k, '#e9654f'); oval(c, x, y + 3 * k, 146 * k, 21 * k, '#f1be43'); oval(c, x, y + 6 * k, 138 * k, 17 * k, '#f7cf5e');
      bubbles.forEach((b) => { b.t = (b.t + dt * 0.7) % 1.6; const q = b.t / 1.1; if (q < 1) { c.globalAlpha = q < 0.85 ? 1 : (1 - q) / 0.15; disc(c, x + b.x * 120 * k, y + (6 + b.y * 9) * k, q * 9 * k, '#ffe28c'); c.globalAlpha = 1; } });
      // A run of cheese over the edge.
      c.fillStyle = '#f7cf5e'; c.beginPath(); c.moveTo(x - 66 * k, y + 22 * k); c.quadraticCurveTo(x - 64 * k, y + 66 * k, x - 54 * k, y + 66 * k); c.quadraticCurveTo(x - 44 * k, y + 66 * k, x - 40 * k, y + 38 * k); c.quadraticCurveTo(x - 34 * k, y + 50 * k, x - 27 * k, y + 48 * k); c.quadraticCurveTo(x - 20 * k, y + 44 * k, x - 18 * k, y + 23 * k); c.fill();
      for (const i of [0, 3, 1, 2].sort((a, b) => up[a] - up[b])) fork(c, i, t);
    },
  };
  return run(scene);
}
