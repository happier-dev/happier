// Compute for a Team as a camp at night, from one edge of the screen to the other. Whoever starts a session gets a tent of their own on
// the Team's ground; when the pitch is full the next one waits. Up in the clouds stand the cloud sandboxes, on the right the cabin that
// is lent whole. Maya sits at the fire with the keys, and they never leave her.
import { STILL, TAU, bitmap, clamp, ease, hash, run, set } from '../scene.js';
import { box, dot, line } from '../monitoring/paint.js';

const OWNERS = [['Ana', '#2f9aa8'], ['Ben', '#4a7fd6'], ['Jules', '#3f9b74'], ['Priya', '#8d6bd1'], ['Sam', '#e07a6a'], ['Alex', '#c05f8a'], ['Jonas', '#8597ad']];
const AGENTS = ['claude', 'codex', 'claude', 'antigravity', 'codex', 'claude', 'antigravity'], JOBS = ['Review the checkout PR', 'Fix the flaky upload test', 'Draft the release notes', 'Upgrade to React 19', 'Run the end-to-end suite', 'Nightly dependency check', 'Try the Postgres 17 migration'];
const CAP = 7, STARTED = 4;
const word = (n) => (n >= CAP ? `The preset’s cap is reached. The next one waits for a free place.` : `${OWNERS[(n - 1) % OWNERS.length][0]} started “${JOBS[(n - 1) % JOBS.length]}” and got a sandbox for it.`);

export const html = `<div class="cm"><canvas aria-hidden="true"></canvas>
  <p class="cm__l" style="--x:50;--y:0" data-p="cloud"><b>Cloud sandboxes</b>Vercel, Daytona or E2B, created on Send</p><p class="cm__l" data-p="team"><b>Team server</b>One sandbox for each session</p><p class="cm__l" data-p="cabin"><b>A whole server</b>Lent to people you trust</p><p class="cm__l" data-p="fire"><b>Maya</b>keeps the cloud token</p>
  <div class="cm__k"><button type="button" class="go">Start a session</button><p aria-live="polite"><b>${STARTED} of ${CAP} sandboxes</b><span>${word(STARTED)}</span></p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cm'), canvas = el.querySelector('canvas'), key = el.querySelector('button'), count = el.querySelector('.cm__k b'), tell = el.querySelector('.cm__k p span');
  let W, H, phone, ground, marks, now = 0, slots = [], n = 0, last = 0, held = 0, cloud = [];
  const full = () => slots.filter((s) => s && !s.gone).length;
  const word2 = (s) => `${s.owner[0]} started “${s.job}” and got a sandbox for it.`;
  function start() {
    const free = Array.from({ length: CAP }, (_, i) => i).filter((i) => !slots[i]); if (!free.length || full() >= CAP) { set(tell, word(CAP)); return false; }
    // The next tent goes up as near the middle as there is room.
    const at = free.sort((a, b) => Math.abs(a - 3) - Math.abs(b - 3))[0]; slots[at] = { owner: OWNERS[n % OWNERS.length], job: JOBS[n % JOBS.length], art: n % AGENTS.length, born: now }; n += 1; last = now;
    set(count, `${full()} of ${CAP} sandboxes`); set(tell, word2(slots[at])); return true;
  }
  function tent(c, x, y, s, hue, up, art, t, flick) {
    const k = up < 1 ? 1 - Math.cos(up * 7.2) * Math.exp(-up * 4.4) : 1, w = 74 * s, h = 88 * s * k; if (up <= 0.01) return;
    const glow = c.createRadialGradient(x, y - 20 * s, 6, x, y - 20 * s, 150 * s), a = 0.34 * up * (0.9 + 0.1 * Math.sin(t * 3 + flick)); glow.addColorStop(0, `rgba(255,190,100,${a})`); glow.addColorStop(1, 'rgba(255,190,100,0)'); c.fillStyle = glow; c.fillRect(x - 160 * s, y - 180 * s, 320 * s, 320 * s);
    line(c, [[x - w * 1.32, y + 3], [x - w * 0.5, y - h * 0.5]], 'rgba(235,225,200,.35)', 1.2); line(c, [[x + w * 1.32, y + 3], [x + w * 0.5, y - h * 0.5]], 'rgba(235,225,200,.35)', 1.2);
    const side = () => { c.beginPath(); c.moveTo(x, y - h); c.quadraticCurveTo(x + w * 0.34, y - h * 0.4, x + w, y); c.lineTo(x - w, y); c.quadraticCurveTo(x - w * 0.34, y - h * 0.4, x, y - h); };
    c.fillStyle = hue; side(); c.fill(); const light = c.createRadialGradient(x, y - 12 * s, 4, x, y - 12 * s, 84 * s); light.addColorStop(0, 'rgba(255,226,160,.95)'); light.addColorStop(0.55, 'rgba(255,196,110,.42)'); light.addColorStop(1, 'rgba(255,180,90,0)'); c.save(); side(); c.clip(); c.fillStyle = light; c.fillRect(x - w, y - h, w * 2, h); c.fillStyle = 'rgba(30,14,0,.16)'; c.beginPath(); c.moveTo(x, y - h); c.quadraticCurveTo(x + w * 0.34, y - h * 0.4, x + w, y); c.lineTo(x + w * 0.42, y); c.fill(); c.restore();
    // Its agent at work, as a shadow on the cloth.
    if (art && k > 0.8) { const m = 34 * s; c.globalAlpha = 0.72; c.drawImage(art, x - m / 2 + Math.sin(t * 1.6 + flick) * 3 * s, y - m - 7 * s, m, m); c.globalAlpha = 1; }
    line(c, [[x, y - h], [x, y - h - 9 * s]], '#e9dfc6', 2.4 * s);
  }
  const puff = (c, x, y, s, fill) => { c.fillStyle = fill; for (const [dx, dy, r] of [[-70, 4, 26], [-36, -10, 34], [4, -16, 38], [44, -8, 32], [76, 6, 23]]) { c.beginPath(); c.arc(x + dx * s, y + dy * s, r * s, 0, TAU); c.fill(); } box(c, x - 94 * s, y + 2 * s, 192 * s, 27 * s, fill, 14 * s); };
  const hill = (x, k) => ground + Math.sin(x * 0.0032 + k) * 9 + Math.sin(x * 0.009 + k * 2) * 4;
  const place = (name, x, y) => { const node = el.querySelector(`[data-p="${name}"]`); node.style.left = `${x}px`; node.style.top = `${y}px`; };
  const scene = {
    el, canvas, still: 3, threshold: 0.25,
    async layout(w, h, ph) {
      W = w; H = h; phone = ph; ground = H - (phone ? 150 : 132); marks = await Promise.all(AGENTS.map((a) => bitmap(a, 96, '#4a2408')));
      cloud = phone ? [[0.24, 92, 0.5, 6], [0.76, 110, 0.5, 3]] : [[0.12, 158, 0.8, 6], [0.31, 120, 0.62, 3], [0.7, 130, 0.7, 1], [0.89, 178, 0.62, 4]];
      if (!slots.length) for (let i = 0; i < STARTED; i++) { start(); slots.filter(Boolean).forEach((s) => { s.born = -9; }); }
      place('cloud', W * 0.5, phone ? 146 : 124); place('team', phone ? W * 0.5 : W * 0.47, ground + (phone ? 52 : 66)); place('cabin', phone ? W * 0.84 : W * 0.885, ground + (phone ? 52 : 66)); place('fire', phone ? W * 0.15 : Math.max(86, W * 0.085), ground + (phone ? 52 : 66));
    },
    frame(c, t) {
      now = t; if (!STILL && t - last > 2.7 && t > held) { if (!start()) { const oldest = slots.filter((s) => s && !s.gone).sort((a, b) => a.born - b.born)[0]; oldest.gone = t; last = t; } }
      for (let i = 0; i < W / 14; i++) { const x = hash(i, 1) * W, y = hash(i, 2) * ground * 0.86, a = 0.25 + 0.55 * Math.abs(Math.sin(t * 0.5 + i)); dot(c, x, y, 0.6 + hash(i, 3) * 1.1, `rgba(255,246,220,${a.toFixed(2)})`); }
      for (const [k, y, s, i] of cloud) { const x = k * W + Math.sin(t * 0.16 + i) * 14, yy = y + Math.sin(t * 0.5 + i) * 4; tent(c, x, yy - 30 * s, s * 0.8, OWNERS[i][1], 1, marks[i], t, i); puff(c, x, yy, s, '#3b5064'); }
      // Trees at the back, then the ground.
      for (let i = 0; i < W / 46; i++) { const x = i * 46 + hash(i, 5) * 30, h = 50 + hash(i, 6) * 80, y = hill(x, 0) + 8; c.fillStyle = '#12313a'; c.beginPath(); c.moveTo(x, y - h); c.lineTo(x + h * 0.3, y); c.lineTo(x - h * 0.3, y); c.fill(); }
      c.fillStyle = '#17373a'; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, hill(x, 0)); c.lineTo(W, H); c.fill();
      c.fillStyle = '#1d4441'; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, hill(x, 1.4) + 15); c.lineTo(W, H); c.fill();
      // Maya, the fire and the ring of keys.
      const fx = phone ? W * 0.15 : Math.max(86, W * 0.085), fy = hill(fx, 0) + 16, s = phone ? 0.62 : 1; { const g = c.createRadialGradient(fx, fy - 10, 4, fx, fy - 10, 190 * s); g.addColorStop(0, `rgba(255,150,60,${0.5 + Math.sin(t * 9) * 0.05})`); g.addColorStop(1, 'rgba(255,150,60,0)'); c.fillStyle = g; c.fillRect(fx - 200 * s, fy - 210 * s, 400 * s, 400 * s); }
      { const x = fx - 58 * s, y = fy; box(c, x - 34 * s, y - 14 * s, 72 * s, 16 * s, '#6b4630', 7); box(c, x - 21 * s, y - 96 * s, 26 * s, 54 * s, '#3b2a20', 13 * s); box(c, x - 19 * s, y - 58 * s, 38 * s, 48 * s, '#e8a13a', 15 * s); line(c, [[x + 8 * s, y - 16 * s], [x + 32 * s, y - 14 * s], [x + 34 * s, y + 2 * s]], '#2c3242', 13 * s); c.fillStyle = '#e0a87e'; c.beginPath(); c.arc(x + 4 * s, y - 76 * s, 15 * s, 0, TAU); c.fill(); c.fillStyle = '#3b2a20'; c.beginPath(); c.arc(x + 1 * s, y - 81 * s, 15 * s, Math.PI * 0.94, Math.PI * 1.92); c.fill(); dot(c, x + 11 * s, y - 75 * s, 1.9 * s, '#221d1b'); line(c, [[x + 9 * s, y - 68 * s], [x + 14 * s, y - 68.5 * s]], '#221d1b', 1.6 * s); line(c, [[x + 6 * s, y - 48 * s], [x + 27 * s, y - 38 * s]], '#e8a13a', 11 * s); c.strokeStyle = '#ffd98a'; c.lineWidth = 2.6 * s; c.beginPath(); c.arc(x + 34 * s, y - 31 * s, 8 * s, 0, TAU); c.stroke(); for (let i = 0; i < 3; i++) { const a = 0.9 + i * 0.6 + Math.sin(t * 1.4) * 0.1, kx = x + 34 * s + Math.cos(a) * 8 * s, ky = y - 31 * s + Math.sin(a) * 8 * s; line(c, [[kx, ky], [kx + Math.cos(a) * 15 * s, ky + Math.sin(a) * 15 * s]], '#ffd98a', 3.2 * s); } }
      line(c, [[fx - 18 * s, fy + 4], [fx + 18 * s, fy - 3]], '#6b4630', 7 * s); line(c, [[fx + 18 * s, fy + 4], [fx - 18 * s, fy - 3]], '#7d5338', 7 * s); for (let i = 0; i < 3; i++) { const h = (44 - i * 12) * s * (0.86 + 0.14 * Math.sin(t * (8 + i * 3) + i)); c.fillStyle = ['#f07f3a', '#f7ab42', '#ffe08a'][i]; c.beginPath(); c.moveTo(fx, fy - 4 - h); c.quadraticCurveTo(fx + (15 - i * 4) * s, fy - h * 0.3, fx + (10 - i * 2.6) * s, fy - 3); c.lineTo(fx - (10 - i * 2.6) * s, fy - 3); c.quadraticCurveTo(fx - (15 - i * 4) * s, fy - h * 0.4, fx, fy - 4 - h); c.fill(); }
      // The cabin that is lent as it stands.
      { const x = phone ? W * 0.85 : W * 0.885, y = hill(x, 0) + 16; box(c, x - 74 * s, y - 72 * s, 148 * s, 74 * s, '#6d4a35', 3); for (let i = 1; i < 5; i++) box(c, x - 74 * s, y - 72 * s + i * 15 * s, 148 * s, 2, 'rgba(0,0,0,.2)'); c.fillStyle = '#3c2a22'; c.beginPath(); c.moveTo(x - 92 * s, y - 68 * s); c.lineTo(x, y - 132 * s); c.lineTo(x + 92 * s, y - 68 * s); c.fill(); box(c, x - 15 * s, y - 46 * s, 30 * s, 48 * s, '#3c2a22', 2); for (const dx of [-54, 28]) { box(c, x + dx * s, y - 52 * s, 27 * s, 24 * s, '#ffd27a', 2); box(c, x + (dx + 12.5) * s, y - 52 * s, 2 * s, 24 * s, '#6d4a35'); } dot(c, x + 9 * s, y - 22 * s, 2 * s, '#ffd98a'); for (let i = 0; i < 4; i++) { const k = (t * 0.16 + i / 4) % 1; dot(c, x + 48 * s + Math.sin(k * 5 + i) * 7, y - 116 * s - k * 60 * s, (5 + k * 10) * s, `rgba(220,230,235,${(0.2 * (1 - k)).toFixed(2)})`); } }
      // The pitch.
      const from = phone ? W * 0.26 : W * 0.2, wide = phone ? W * 0.5 : W * 0.55; c.textAlign = 'center';
      slots.forEach((slot, i) => { if (!slot) return; const row = phone ? i % 2 : 0, x = from + ((i + 0.5) / CAP) * wide, y = hill(x, 0) + (phone ? row * 38 - 22 : (i % 2) * 16 + 8), up = slot.gone ? 1 - ease((t - slot.gone) / 0.7) : clamp((t - slot.born) / 0.9); if (slot.gone && up <= 0) { slots[i] = null; return; } tent(c, x, y, phone ? 0.4 : Math.min(1, wide / CAP / 142), slot.owner[1], STILL ? 1 : up, marks[slot.art], t, i); if (!phone && up > 0.7) { c.font = '500 13.5px Inter, system-ui, sans-serif'; c.fillStyle = 'rgba(255,246,220,.86)'; c.fillText(slot.owner[0], x, y + 19); } });
      set(count, `${full()} of ${CAP} sandboxes`);
    },
  };
  key.onclick = () => { held = now + 5; start(); if (STILL) scene.redraw(); };
  run(scene);
}
