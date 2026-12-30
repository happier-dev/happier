// The opening. A sloth is asleep on a rope through the jungle, and it has to get across twice as fast. Agents try one thing after the other, every
// crossing is timed the same way, and what helps stays on. The rocket is the fastest of all, and arrives without the sloth. You can put things on, too.
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run, set } from '../scene.js';
import { box, disc, line, logos, mind, oval, poly, robot, says, sheet, sign, words } from './parts.js';

const PARTS = [{ id: 'wheels', name: 'Wheels', k: 0.7 }, { id: 'fan', name: 'A fan', k: 0.8 }, { id: 'soap', name: 'Soap on the rope', k: 0.85 }, { id: 'rocket', name: 'A rocket', k: 1 }];
const BEFORE = 40, GOAL = 20, seconds = (on) => (on.includes('rocket') ? 3 : Math.round(PARTS.reduce((s, p) => s * (on.includes(p.id) ? p.k : 1), BEFORE)));
/** What is tried by itself, one after the other. */
const TRIES = [
  { on: [], say: '<b>40 seconds.</b> That’s how it is today.' }, { on: ['wheels'], say: '<b>Try 1, wheels: 28 seconds.</b> Faster. They stay on.' }, { on: ['wheels', 'fan'], say: '<b>Try 2, a fan: 22 seconds.</b> Faster again. It stays.' },
  { on: ['wheels', 'fan', 'rocket'], say: '<b>Try 3, a rocket: 3 seconds.</b> Without the sloth. That doesn’t count.' }, { on: ['wheels', 'fan', 'soap'], say: '<b>Try 4, soap: 19 seconds.</b> Twice as fast, and it’s still asleep.' },
];
const yours = (on) => (on.includes('rocket') ? '<b>Yours: 3 seconds.</b> Without the sloth. That doesn’t count.' : `<b>Yours: ${seconds(on)} seconds.</b> ${seconds(on) <= GOAL ? 'Twice as fast, and it’s still asleep.' : on.length ? 'Faster, but not twice as fast.' : 'That’s how it was before.'}`);
const LAST = TRIES.at(-1), going = (i) => (i ? `<b>Try ${i}, ${['', 'wheels', 'a fan', 'a rocket', 'soap'][i]}.</b> The clock is running.` : '<b>Before anything is tried.</b> The clock is running.');

export const html = `<div class="gx gx-sloth"><canvas aria-hidden="true"></canvas>${sign('Goal: twice as fast', [['Across in 20 seconds', '19 s', 'ok'], ['The sloth is still on it', '', 'ok'], ['It’s still asleep', '', 'ok']])}
  <div class="gx-f"><div class="gx-keys" role="group" aria-label="What helps the sloth">${PARTS.map((p) => `<button type="button" aria-pressed="${LAST.on.includes(p.id)}">${p.name}</button>`).join('')}</div>${says(LAST.say, [...TRIES.map((x) => x.say), yours(['wheels', 'fan', 'soap']), yours(['wheels']), ...TRIES.map((_, i) => going(i))])}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-sloth'), canvas = el.querySelector('canvas'), goals = [...el.querySelectorAll('.gx-sign li')], buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span');
  let W, H, k, G, x0, x1, small, faces, back, front, n = STILL ? 4 : 0, on = TRIES[n].on, held = false, p = STILL ? 0.52 : 0.7, age = 0, rest = 0, told = '';
  const ropeY = (x) => { const q = clamp((x - x0) / (x1 - x0)); return H * 0.37 + Math.sin(q * Math.PI) * 30 * k; };
  const tell = (s) => { if (told !== s) { told = s; text.innerHTML = s; } };
  /** What the clock said, on the card. */
  const read = () => { const s = seconds(on), lost = on.includes('rocket'); set(goals[0].querySelector('em'), `${s} s`); mind(goals[0], s <= GOAL ? 'ok' : 'no'); mind(goals[1], lost ? 'no' : 'ok'); tell(held ? yours(on) : TRIES[n].say); };
  const sync = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(on.includes(PARTS[i].id))));
  const go = (next, from = 0) => { on = next; p = from; age = 0; rest = 0; sync(); if (!STILL) tell(held ? '<b>Your try.</b> The clock is running.' : going(n)); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; const id = PARTS[i].id; go(on.includes(id) ? on.filter((x) => x !== id) : [...on, id], STILL ? 0.52 : 0); if (STILL) read(); scene.redraw(); }; });

  function paint(dpr) {
    const night = isDark(), far = night ? ['#12332c', '#184338', '#1f5345'] : ['#cfe6d3', '#b3d9bb', '#93c8a1'], wood = night ? '#5b412e' : '#8a6243', bark = night ? '#6d5039' : '#a27752'; let c; [back, c] = sheet(W, H, dpr);
    // Three rows of trees, each a little nearer, from one edge to the other.
    far.forEach((hue, r) => { c.fillStyle = hue; c.beginPath(); c.moveTo(0, H); for (let x = -40; x <= W + 60; x += 46) { const y = G - (150 - r * 52) * k - hash(x / 46, r) * 54 * k; c.quadraticCurveTo(x - 23, y - 40 * k, x, y); } c.lineTo(W, H); c.fill(); });
    for (let i = 0; i < W / 60; i++) { const x = i * 60 + hash(i, 9) * 40, h = (30 + hash(i, 8) * 40) * k; for (const d of [-1, 0, 1]) { c.save(); c.translate(x, G + 6 * k); c.rotate(d * 0.5); oval(c, 0, -h / 2, 7 * k, h / 2, far[2]); c.restore(); } }
    // The two trees the rope is tied to stand in front of it, so the sloth goes in behind one and comes out from behind the other.
    [front, c] = sheet(W, H, dpr);
    for (const [x, d] of [[x0, 1], [x1, -1]]) {
      const w = 46 * k; c.fillStyle = wood; c.beginPath(); c.moveTo(x - w * 1.5, H); c.quadraticCurveTo(x - w, G - 60 * k, x - w * 0.92, -10); c.lineTo(x + w * 0.92, -10); c.quadraticCurveTo(x + w, G - 60 * k, x + w * 1.6, H); c.fill(); for (let i = 0; i < 7; i++) line(c, [[x + (hash(i, 2) - 0.5) * w * 1.3, i * 74 * k], [x + (hash(i, 2) - 0.5) * w * 1.3 + 4, i * 74 * k + 40 * k]], bark, 5 * k);
      const py = ropeY(x) + 122 * k; box(c, d > 0 ? x - 20 * k : x - 150 * k, py, 170 * k, 13 * k, bark, 4); line(c, [[x + d * 30 * k, py + 62 * k], [x + d * 116 * k, py + 12 * k]], bark, 9 * k);
      for (const y of [-6, 5, 16]) line(c, [[x - w, ropeY(x) + y * k], [x + w, ropeY(x) + (y - 3) * k]], night ? '#d8c08a' : '#e2c98f', 6 * k);
      const leaf = night ? ['#1f5c45', '#2a7355', '#34855f'] : ['#4f9e68', '#63b178', '#7bc18a']; for (let i = 0; i < 11; i++) { c.save(); c.translate(x + (hash(i, 4) - 0.5) * 250 * k, -20 * k + hash(i, 5) * 34 * k); c.rotate((hash(i, 6) - 0.5) * 1.9); oval(c, 0, 48 * k, 17 * k, 62 * k, leaf[i % 3]); line(c, [[0, 0], [0, 100 * k]], leaf[(i + 1) % 3], 2 * k); c.restore(); }
    }
  }

  /** The sloth hangs under (0, 0), its face to you. Nothing about its face ever changes. */
  function sloth(c, fast, wheels, breeze) {
    const fur = '#9a7a5c', dark = '#7b5f46', pale = '#e9d3b0'; c.save(); c.scale(k * 1.08, k * 1.08);
    for (const [ax, bx] of [[-46, -34], [44, 30]]) line(c, [[ax, 2], [ax + (bx - ax) * 0.3 - fast * 3, 34], [bx, 58]], dark, 15);
    c.fillStyle = fur; c.beginPath(); c.ellipse(-4, 66, 62, 27, -0.03, 0, TAU); c.fill(); for (let i = 0; i < 9; i++) line(c, [[-54 + i * 11, 80 + Math.sin(i) * 3], [-60 + i * 11 - fast * 13, 90 + Math.sin(i * 2) * 3]], fur, 7); oval(c, -4, 57, 42, 13, '#b39371');
    for (const [ax, bx] of [[-26, -46], [62, 42]]) line(c, [[ax, 2], [ax + (bx - ax) * 0.35 - fast * 3, 36], [bx, 62]], fur, 15);
    for (const x of [-46, 44, -26, 62]) for (const d of [-4, 0, 4]) line(c, [[x + d, 5], [x + d + 2, -7]], '#f4ead2', 2.6);
    c.translate(72, 62); c.rotate(-0.06 + Math.sin(breeze) * 0.03); disc(c, 0, 0, 27, fur); for (let i = 0; i < 4; i++) line(c, [[-16 + i * 7, -22], [-21 + i * 7 - fast * 15, -31 + fast * 4]], fur, 6); oval(c, 3, 2, 22, 19, pale); for (const d of [-1, 1]) { c.save(); c.translate(3 + d * 10, -1); c.rotate(d * 0.5); oval(c, 0, 1, 8.6, 5, '#6a4e39'); c.restore(); c.strokeStyle = '#2b1c12'; c.lineWidth = 2.2; c.lineCap = 'round'; c.beginPath(); c.arc(3 + d * 9, -2, 4, 0.25, Math.PI - 0.25); c.stroke(); } oval(c, 3, 6, 5, 3.6, '#2b1c12'); c.strokeStyle = '#6a4e39'; c.lineWidth = 2; c.beginPath(); c.arc(3, 6, 10, 0.5, Math.PI - 0.5); c.stroke(); c.restore();
    if (wheels) for (const x of [-38, 55]) { c.save(); c.scale(k * 1.08, k * 1.08); c.translate(x, -9); disc(c, 0, 0, 12, '#e0523f'); disc(c, 0, 0, 7, '#fff4e0'); c.rotate(wheels); line(c, [[-6, 0], [6, 0]], '#e0523f', 2.4); line(c, [[0, -6], [0, 6]], '#e0523f', 2.4); c.restore(); line(c, [[x * k * 1.08, -9 * k], [(x - 6) * k * 1.08, 5 * k]], '#59607a', 4 * k); }
  }
  const rocket = (c, x, y, fire, t) => { c.save(); c.translate(x, y); c.scale(k, k); if (fire) { poly(c, [[-46, -8], [-74 - Math.sin(t * 40) * 14, 0], [-46, 8]], '#f4b942'); poly(c, [[-46, -5], [-60 - Math.sin(t * 50) * 8, 0], [-46, 5]], '#fff4e0'); } c.fillStyle = '#f3efe4'; c.beginPath(); c.moveTo(-44, -12); c.lineTo(22, -12); c.quadraticCurveTo(46, -8, 54, 0); c.quadraticCurveTo(46, 8, 22, 12); c.lineTo(-44, 12); c.fill(); poly(c, [[-44, -12], [-56, -24], [-26, -12]], '#e0523f'); poly(c, [[-44, 12], [-56, 24], [-26, 12]], '#e0523f'); disc(c, 14, 0, 5.5, '#2f66c4'); c.restore(); };

  const scene = {
    el, canvas, still: 1, threshold: 0.25,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = Math.min(H / 540, small ? 0.72 : clamp(W / 1450, 0.78, 1.1)); G = H - 24 * k; x0 = small ? 8 * k : W * 0.12; x1 = W - x0; faces = await logos(46 * dpr); paint(dpr); sync(); if (STILL || !told) read(); if (!STILL && !rest && !held) tell(going(n)); },
    frame(c, t, dt) {
      const lost = on.includes('rocket'), LIT = 0.3, s = seconds(on), pace = 1 / ((lost ? 22 : s) / BEFORE * 4); age += dt;
      // One crossing, a short breath while the clock is read, and the next one.
      if (!STILL) { if (rest) { rest += dt; if (rest > (lost ? 2.6 : n || held ? 1.1 : 0.55)) { if (!held) n = (n + 1) % TRIES.length; go(held ? on : TRIES[n].on); } } else { p = Math.min(lost ? LIT : 1, p + dt * pace); if (p >= (lost ? LIT : 1)) { rest = 0.001; read(); } } }
      const X = (q) => lerp(x0 - 130 * k, x1 - 20 * k, q) + (rest && !lost ? rest * 420 * k * (0.4 + v0) : 0), v0 = clamp((BEFORE - s) / 21), slip = lost && rest > 1.7 ? ease((rest - 1.7) / 0.6) : 0, x = X(p * (1 - slip)), y = ropeY(x), v = v0 * (lost && rest ? 0 : 1);
      c.drawImage(back, 0, 0, W, H); const rope = isDark() ? '#d8c08a' : '#a98a4e'; c.strokeStyle = rope; c.lineWidth = 5 * k; c.beginPath(); for (let i = 0; i <= 40; i++) { const q = lerp(-10, W + 10, i / 40); c.lineTo(q, ropeY(q) + Math.exp(-(((q - x) / (150 * k)) ** 2)) * 7 * k); } c.stroke();
      if (on.includes('soap')) { for (let i = 0; i < 22; i++) { const q = lerp(x0 + 50 * k, x1 - 50 * k, hash(i, 2)), up = (t * (0.18 + hash(i, 3) * 0.2) + hash(i)) % 1; c.strokeStyle = `rgba(${isDark() ? '220,240,255' : '70,130,190'},${(1 - up) * 0.8})`; c.lineWidth = 1.6; c.beginPath(); c.arc(q + Math.sin(t * 2 + i) * 6 * k, ropeY(q) - 4 * k - up * 64 * k, (3 + hash(i, 4) * 6) * k, 0, TAU); c.stroke(); } }
      // The wind, when there is a fan.
      if (on.includes('fan')) for (let i = 0; i < 9; i++) { const q = (t * (0.7 + hash(i) * 0.4) + hash(i, 1)) % 1, wx = x0 + (150 + q * 560) * k, wy = ropeY(x0) + (24 + hash(i, 2) * 84) * k; line(c, [[wx, wy], [wx + 52 * k, wy]], `rgba(${isDark() ? '255,255,255' : '40,90,70'},${0.42 * Math.sin(q * Math.PI)})`, 2.6 * k); }
      if (lost && !rest) rocket(c, x - 6 * k, y + 108 * k, false, t); if (lost && rest) { const r = rest * rest * 1900 * k + rest * 200 * k; rocket(c, x + r, y + 108 * k - rest * 20 * k, true, t); for (let i = 0; i < 7; i++) disc(c, x + r * (i / 7), y + (108 + Math.sin(i * 2) * 8) * k, (8 + i * 2) * k * clamp(1.6 - rest), `rgba(${isDark() ? '230,230,240' : '150,150,160'},${0.4 * clamp(1.6 - rest)})`); }
      c.save(); c.translate(x, y + 7 * k); c.rotate(lost && rest ? Math.sin(rest * 9) * 0.24 * Math.exp(-rest * 1.2) : Math.sin(t * 1.8) * 0.025 - v * 0.03); sloth(c, v, on.includes('wheels') && !(lost && rest) ? t * 26 * (0.2 + v) + 0.01 : 0, t * 1.4); c.restore();
      // Asleep. The faster it goes, the longer they trail behind.
      for (let i = 0; i < 3; i++) { const q = (t * 0.5 + i / 3) % 1; words(c, 'z', x + (96 + q * 26 - v * q * 150) * k, y + (34 - q * (74 - v * 40)) * k, (13 + q * 11) * k, `rgba(${isDark() ? '255,255,255' : '40,56,48'},${Math.sin(q * Math.PI) * 0.9})`, { weight: 700 }); }
      for (const q of [x0, x1]) { const a = Math.max(0, q - 220 * k), w = Math.min(W, q + 220 * k) - a, r = front.width / W; if (w > 0) c.drawImage(front, a * r, 0, w * r, front.height, a, 0, w, H); }
      // The one with the fan, the one with the clock, and those who have more ideas.
      const size = 92 * k, ly = ropeY(x0) + 122 * k, lx = x0 + (small ? 84 : 96) * k; robot(c, 'codex', lx, ly, size, faces, { legs: true, arms: [[lx - 26 * k, ly - 40 * k], [lx + 38 * k, ly - (on.includes('fan') ? 52 : 40) * k]] });
      if (on.includes('fan')) { const fx = lx + 50 * k, fy = ly - 66 * k; line(c, [[fx, fy], [fx - 8 * k, fy + 24 * k]], '#59607a', 6 * k); c.strokeStyle = '#2fa394'; c.lineWidth = 4 * k; c.beginPath(); c.ellipse(fx, fy, 13 * k, 31 * k, 0, 0, TAU); c.stroke(); for (let i = 0; i < 3; i++) { const a = Math.sin(t * 30 + i * 2.1); line(c, [[fx, fy], [fx + 4 * k * a, fy + 26 * k * a]], '#bfe8e0', 6 * k); } }
      const rx = x1 - (small ? 84 : 96) * k, cheer = rest && !lost && s <= GOAL ? Math.abs(Math.sin(t * 9)) * 9 * k : 0; robot(c, 'antigravity', rx, ly - cheer, size, faces, { legs: true, arms: [[rx - 34 * k, ly - 58 * k - cheer], [rx + 26 * k, ly - (cheer ? 92 : 36) * k]] }); { const qx = rx - 40 * k, qy = ly - 72 * k - cheer, a = (rest ? p : p) * TAU * (s / BEFORE) - Math.PI / 2; box(c, qx - 4 * k, qy - 26 * k, 8 * k, 9 * k, '#59607a', 2); disc(c, qx, qy, 18 * k, '#59607a'); disc(c, qx, qy, 14 * k, '#fffaf0'); line(c, [[qx, qy], [qx + Math.cos(a) * 10 * k, qy + Math.sin(a) * 10 * k]], '#e0523f', 2.6 * k); }
      if (!small) [['claude', 0.3], ['opencode', 0.37], ['cursor', 0.63], ['grok', 0.7]].forEach(([id, q], i) => { const gx = W * q, gy = G + 6 * k; robot(c, id, gx, gy - (cheer ? Math.abs(Math.sin(t * 8 + i)) * 12 * k : 0), size * 0.94, faces, { legs: true, lean: clamp((x - gx) / W, -0.12, 0.12), arms: [[gx - 30 * k, gy - (cheer ? 92 : 44) * k], [gx + 30 * k, gy - (cheer ? 92 : i % 2 ? 62 : 44) * k]] }); if (i === 1 && !on.includes('rocket')) rocket(c, gx + 40 * k, gy - 66 * k, false, t); if (i === 2 && !on.includes('soap')) { box(c, gx + 16 * k, gy - 80 * k, 36 * k, 20 * k, '#f3a6c0', 7 * k); words(c, 'Soap', gx + 34 * k, gy - 70 * k, 9 * k, '#7a2b46'); } });
    },
  };
  return run(scene);
}
