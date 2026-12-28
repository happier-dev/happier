// The red drawing slate from your childhood. Two agents turn the knobs, and after a run the picture is a mess: old filters, half an order, a
// second Maya. Then you shake it, and the same clean start is there again. Every run begins like this.
import { STILL, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { box, disc, logos, oval, patience, plate, robot, sayHTML, speak } from '../providers/parts.js';

const SAY = ['<b>A run leaves its traces.</b> Rows, sign-ins, half an order.', '<b>Shake.</b> The database is reset with your script, or the run gets a branch of its own.', '<b>The same start as yesterday.</b> The same data, the same person signed in.'];
export const html = `<div class="at-s"><canvas aria-hidden="true"></canvas><button type="button" class="at-go">Shake it</button>${sayHTML(SAY, 2, 'at-say')}</div>`;

const DRAW = 4.2, SHAKE = 0.95, REST = 1.7;

export function mount(host) {
  const el = host.querySelector('.at-s'), canvas = el.querySelector('canvas'), button = el.querySelector('button'), text = el.querySelector('p span');
  let W, H, k, small, back, faces, seed = 0, scribble = [], X, Y, w, h, clock = STILL ? DRAW + SHAKE + 1 : 0, said = -1;
  /** One line without lifting the pen, as such a slate draws: only sideways and up and down, now and then a curve. */
  const plan = () => { scribble = [[0.12, 0.8]]; for (let i = 0; i < 46; i++) { const [x, y] = scribble.at(-1), far = 0.08 + hash(i, seed) * 0.3, way = hash(i, seed + 9); scribble.push(way > 0.8 ? [clamp(x + (hash(i, 4) - 0.5) * 0.4, 0.06, 0.94), clamp(y + (hash(i, 5) - 0.5) * 0.5, 0.1, 0.9)] : i % 2 ? [clamp(x + (way > 0.4 ? far : -far), 0.06, 0.94), y] : [x, clamp(y + (way > 0.4 ? far : -far), 0.1, 0.9)]); } };
  const shake = () => { if (clock < DRAW) clock = DRAW; }; button.onclick = () => { text.setAttribute('aria-live', 'polite'); if (STILL) { speak(text, SAY[2]); return; } if (clock >= DRAW + SHAKE) { seed += 1; plan(); clock = DRAW; } shake(); };
  function build(c) { const night = isDark(); box(c, 0, 0, W, H, night ? '#1f4a3c' : '#bfe6cd'); for (let i = 0; i < Math.ceil((W * H) / 24000); i++) { const x = hash(i, 1) * W, y = hash(i, 2) * (H - 90 * k); c.save(); c.translate(x, y); c.rotate(hash(i, 3) * 3); c.fillStyle = night ? 'rgba(255,255,255,.05)' : 'rgba(255,255,255,.42)'; if (i % 3 === 0) c.fillRect(-12, -3, 24, 6); else if (i % 3 === 1) { c.beginPath(); c.arc(0, 0, 8, 0, 7); c.fill(); } else { c.beginPath(); c.moveTo(0, -10); c.lineTo(9, 7); c.lineTo(-9, 7); c.fill(); } c.restore(); } box(c, 0, H - 70 * k, W, 70 * k, night ? '#173a2f' : '#8cc7a2'); }
  /** The clean start: a small table, the same one every time. */
  function start(c) { const x0 = X - w * 0.38, y0 = Y - h * 0.32; c.strokeStyle = '#4c5257'; c.lineWidth = 3 * k; c.lineCap = c.lineJoin = 'round'; c.strokeRect(x0, y0, w * 0.76, h * 0.6); c.beginPath(); c.moveTo(x0 + w * 0.17, y0); c.lineTo(x0 + w * 0.17, y0 + h * 0.6); c.moveTo(x0, y0 + h * 0.12); c.lineTo(x0 + w * 0.76, y0 + h * 0.12); for (let i = 0; i < 5; i++) { const y = y0 + h * (0.2 + i * 0.085); c.moveTo(x0 + w * 0.22, y); c.lineTo(x0 + w * (0.22 + [0.24, 0.18, 0.28, 0.2, 0.22][i]), y); c.moveTo(x0 + w * 0.62, y); c.lineTo(x0 + w * 0.71, y); } for (let i = 0; i < 3; i++) { c.moveTo(x0 + w * 0.03, y0 + h * (0.2 + i * 0.09)); c.lineTo(x0 + w * (0.13 - i * 0.02), y0 + h * (0.2 + i * 0.09)); } c.stroke(); }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(W1, H1, phone, dpr) { W = W1; H = H1; small = W < 820; k = small ? 0.72 : clamp(W / 1700, 0.8, 1.02); X = W / 2; w = (small ? 400 : 560) * k; h = (small ? 268 : 318) * k; Y = 28 * k + h / 2 + 34 * k; faces = await logos(50 * dpr); if (!scribble.length) plan(); back = plate(W, H, dpr, build); },
    frame(c, t, dt) {
      if (!STILL) { clock += dt; if (clock > DRAW + SHAKE + REST) { clock = 0; seed += 1; plan(); } } const now = clock < DRAW ? 0 : clock < DRAW + SHAKE ? 1 : 2; if (now !== said) { said = now; speak(text, SAY[now]); } button.disabled = now === 1;
      c.drawImage(back, 0, 0, W, H); const mess = clamp(clock / (DRAW - 0.3)), sh = now === 1 ? (clock - DRAW) / SHAKE : 0, jolt = now === 1 ? Math.sin(sh * Math.PI * 7) * (1 - sh * 0.4) : 0, dx = jolt * 30 * k, dy = -Math.abs(jolt) * 14 * k, turn = jolt * 0.075, fw = w + 92 * k, fh = h + 132 * k, top = Y - h / 2 - 40 * k, wipe = now === 0 ? 1 : now === 1 ? 1 - ease(sh / 0.8) : 0;
      oval(c, X, top + fh + 6 * k, fw * 0.47, 12 * k, 'rgba(0,0,0,.2)');
      const hands = [[X - fw / 2 + 58 * k + dx, top + fh - 46 * k + dy], [X + fw / 2 - 58 * k + dx, top + fh - 46 * k + dy]], s = (small ? 92 : 156) * k, ry = H - 30 * k;
      c.save(); c.translate(X + dx, top + fh / 2 + dy); c.rotate(turn); c.translate(-X, -(top + fh / 2)); box(c, X - fw / 2, top, fw, fh, '#d93a32', 30 * k); box(c, X - fw / 2, top + fh - 14 * k, fw, 14 * k, '#a9271f', [0, 0, 30 * k, 30 * k]); box(c, X - fw / 2 + 10 * k, top + 8 * k, fw - 20 * k, 7 * k, 'rgba(255,255,255,.24)', 4 * k); box(c, X - w / 2 - 8 * k, Y - h / 2 - 8 * k, w + 16 * k, h + 16 * k, '#a9271f', 14 * k); box(c, X - w / 2, Y - h / 2, w, h, '#c9cec9', 9 * k); c.save(); c.beginPath(); c.roundRect(X - w / 2, Y - h / 2, w, h, 9 * k); c.clip(); start(c);
      if (wipe > 0.01) { c.globalAlpha = wipe; c.strokeStyle = '#33393d'; c.lineWidth = 3.4 * k; c.lineCap = c.lineJoin = 'round'; c.beginPath(); const n = now ? scribble.length - 1 : mess * (scribble.length - 1); scribble.forEach(([a, b], i) => { if (i > n + 1) return; const f = clamp(n - i + 1), [pa, pb] = scribble[Math.max(0, i - 1)], qx = X + (lerp(pa, a, f) - 0.5) * w, qy = Y + (lerp(pb, b, f) - 0.5) * h; i ? c.lineTo(qx, qy) : c.moveTo(qx, qy); }); c.stroke(); c.globalAlpha = 1; } if (now === 1) for (let i = 0; i < 40; i++) disc(c, X + (hash(i, 2) - 0.5) * w, Y + (((hash(i, 3) + clock * 1.4) % 1) - 0.5) * h, 3 * k, 'rgba(90,98,100,.35)'); c.restore();
      const n = mess * scribble.length; for (const d of [-1, 1]) { const kx = X + d * (fw / 2 - 58 * k), ky = top + fh - 46 * k; disc(c, kx, ky + 3 * k, 29 * k, '#a9271f'); disc(c, kx, ky, 28 * k, '#fffaf0'); c.save(); c.translate(kx, ky); c.rotate(now ? 0 : n * (d < 0 ? 1.4 : -1.1)); for (let q = 0; q < 12; q++) { c.rotate(Math.PI / 6); box(c, 21 * k, -2 * k, 7 * k, 4 * k, '#d9d0bd', 1); } box(c, -3 * k, -18 * k, 6 * k, 14 * k, '#d9d0bd', 3); c.restore(); } c.restore();
      // Two agents at the knobs; while it is shaken they hold on.
      [['claude', -1], ['codex', 1]].forEach(([id, d], i) => { const rx = X + d * (fw / 2 + (small ? 6 : 84) * k) + dx * 0.5, y = ry - Math.abs(jolt) * 16 * k; robot(c, id, rx, y, s, faces, { legs: true, lean: -d * 0.06 + jolt * 0.1, arms: d < 0 ? [[rx - s * 0.42, y - s * 0.2], [hands[i][0] + Math.sin(t * 7) * 4 * k, hands[i][1] + Math.cos(t * 7) * 4 * k]] : [[hands[i][0] + Math.sin(t * 6) * 4 * k, hands[i][1] + Math.cos(t * 6) * 4 * k], [rx + s * 0.42, y - s * 0.2]] }); });
    },
  };
  return run(scene);
}
