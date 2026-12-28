// The front door, and you at its peephole. Agents that ran without Happier stand outside with their bags. You see who it is and how much they
// carry, nobody has looked into a bag, and only the ones you let in come in. Press Add, or Not now.
import { STILL, clamp, ease, isDark, lerp, run } from '../scene.js';
import { C, box, disc, line, logos, oval, patience, plate, poly, robot, sayHTML, speak, words } from '../providers/parts.js';

const GUESTS = [
  { id: 'claude', name: 'Claude Code in your terminal', of: '412 sessions in 30 days, on MacBook Pro', bag: '412', hat: 'term' },
  { id: 'codex', name: 'Codex in VS Code', of: '96 sessions, on MacBook Pro and devbox', bag: '96', hat: 'code' },
  { id: 'claude', name: 'A scheduled claude -p', of: 'every 15 minutes, on lima-vm', bag: '15 min', hat: 'clock' },
];
const RING = (g) => `<b>${g.name}.</b> ${g.of}. Nobody has looked into the bag.`, IN = (g) => `<b>${g.name} is in.</b> From here on its usage counts with the rest.`, OFF = (g) => `<b>${g.name} stays outside.</b> Nothing was read.`, ALL = GUESTS.flatMap((g) => [RING(g), IN(g), OFF(g)]);
export const html = `<div class="us-d"><canvas aria-hidden="true"></canvas><div class="us-d__k"><button type="button" class="us-go">Add</button><button type="button" class="us-no">Not now</button></div>${sayHTML(ALL, 0, 'mp-say')}</div>`;

export function mount(host) {
  const el = host.querySelector('.us-d'), canvas = el.querySelector('canvas'), [add, no] = el.querySelectorAll('button'), text = el.querySelector('p span'), quiet = patience(6);
  let W, H, k, small, faces, back, X, Y, R, floor, at = 0, phase = 'ring', since = STILL ? 2 : 0.4, inside = [];
  const go = (next, line) => { phase = next; since = 0; speak(text, line(GUESTS[at])); };
  const answer = (yes) => { if (phase !== 'ring') return; if (yes) inside.push({ ...GUESTS[at], n: at }); go(yes ? 'in' : 'off', yes ? IN : OFF); if (STILL) { at = (at + 1) % 3; if (!at) inside = []; phase = 'ring'; since = 2; speak(text, RING(GUESTS[at])); } };
  add.onclick = () => { quiet.wait(text); answer(true); scene.redraw(); }; no.onclick = () => { quiet.wait(text); answer(false); scene.redraw(); };
  function bag(c, x, y, s, label) { c.save(); c.translate(x, y); c.scale(s, s); c.fillStyle = '#7d5230'; c.beginPath(); c.moveTo(-24, -34); c.bezierCurveTo(-44, -6, -34, 14, 0, 14); c.bezierCurveTo(34, 14, 44, -6, 24, -34); c.closePath(); c.fill(); line(c, [[-22, -34], [22, -34]], '#e2b25a', 6); poly(c, [[-22, -36], [-30, -50], [-8, -44], [0, -54], [10, -44], [30, -50], [22, -36]], '#9a683f'); if (label) { box(c, -27, -20, 54, 22, '#fffaf0', 5); words(c, label, 0, -8.5, label.length > 3 ? 13 : 16, '#2a1c10', { weight: 700 }); } c.restore(); }
  function hat(c, g, x, y, s) { c.save(); c.translate(x, y); c.scale(s, s); if (g.hat === 'term') { box(c, -20, -28, 40, 28, '#14161f', 5); line(c, [[-12, -19], [-5, -14], [-12, -9]], '#7fe0a4', 3); line(c, [[0, -8], [10, -8]], '#7fe0a4', 3); } if (g.hat === 'code') { box(c, -22, -28, 44, 28, '#2467b8', 5); line(c, [[-7, -21], [-14, -14], [-7, -7]], '#fff', 3); line(c, [[7, -21], [14, -14], [7, -7]], '#fff', 3); } if (g.hat === 'clock') { disc(c, 0, -17, 17, '#fffaf0'); disc(c, 0, -17, 2.4, C.ink); line(c, [[0, -17], [0, -28]], C.ink, 3); line(c, [[0, -17], [8, -17]], C.ink, 3); } c.restore(); }
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#5c2c26' : '#e9b9a0'); c.fillStyle = night ? 'rgba(255,255,255,.035)' : 'rgba(255,255,255,.26)'; for (let x = 0; x < W; x += 46) c.fillRect(x, 0, 14, floor); box(c, 0, floor - 20 * k, W, 20 * k, night ? '#7a433a' : '#fff1e6'); box(c, 0, floor, W, H - floor, night ? '#351b1b' : '#8f5645'); for (let x = 0; x < W; x += 130 * k) box(c, x, floor, 3, H - floor, 'rgba(0,0,0,.12)');
    // The door with its frame, its panels, its handle and the chain.
    const w = (small ? 320 : 470) * k, l = X - w / 2; box(c, l - 24 * k, 0, w + 48 * k, floor, night ? '#8a5044' : '#fff4ea'); box(c, l, 0, w, floor, night ? '#1f6a62' : '#2c8a7e'); for (const [px, pw] of [[24, 0.5], [w / k / 2 + 8, 0.5]]) for (const [py, ph] of [[-20, 150], [H / k - 190, 104]]) { box(c, l + px * k, py * k, w * pw - 32 * k, ph * k, 'rgba(0,0,0,.13)', 5); box(c, l + px * k + 6 * k, py * k + 6 * k, w * pw - 44 * k, ph * k - 12 * k, night ? '#24766d' : '#339788', 4); }
    disc(c, l + w - 34 * k, Y + 60 * k, 13 * k, '#f0c04f'); box(c, l + w - 78 * k, Y + 54 * k, 50 * k, 12 * k, '#f0c04f', 6 * k); disc(c, l + w - 34 * k, Y + 60 * k, 5 * k, '#a87a1f');
    if (W > 1100) { // Coats on the left, and an umbrella.
      const x = l - 270 * k, y = 74 * k; box(c, x - 120 * k, y, 240 * k, 12 * k, night ? '#8a5a34' : '#a8703f', 6); for (const [d, hue, len] of [[-82, '#e0694b', 170], [-4, '#f4b942', 142], [76, '#4f63c9', 186]]) { disc(c, x + d * k, y + 16 * k, 6 * k, '#3a2418'); c.fillStyle = hue; c.beginPath(); c.moveTo(x + (d - 12) * k, y + 18 * k); c.lineTo(x + (d + 12) * k, y + 18 * k); c.quadraticCurveTo(x + (d + 36) * k, y + 32 * k, x + (d + 38) * k, y + len * k); c.lineTo(x + (d - 38) * k, y + len * k); c.quadraticCurveTo(x + (d - 36) * k, y + 32 * k, x + (d - 12) * k, y + 18 * k); c.fill(); c.fillStyle = 'rgba(0,0,0,.14)'; c.fillRect(x + (d - 1) * k, y + 34 * k, 2.4 * k, (len - 34) * k); } oval(c, x - 96 * k, floor - 2 * k, 24 * k, 7 * k, '#c9573d'); oval(c, x - 60 * k, floor + 8 * k, 24 * k, 7 * k, '#c9573d');
      oval(c, l + w + 280 * k, floor + 26 * k, 210 * k, 17 * k, night ? '#c98a3a' : '#f4c56a');
    }
  }
  const scene = {
    el, canvas, still: 2, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.86 : clamp(W / 1700, 0.8, 1); X = W / 2; R = (small ? 128 : 160) * k; Y = R + 38 * k; floor = H - 58 * k; faces = await logos(110 * dpr); back = plate(W, H, dpr, build); speak(text, RING(GUESTS[at])); },
    frame(c, t, dt) {
      since += dt; const calm = quiet.over(dt); if (!STILL) { if (phase === 'ring' && calm && since > 3) answer(at !== 2); if (phase !== 'ring' && since > 1.9) { at = (at + 1) % 3; if (!at) inside = []; go('ring', RING); } }
      add.disabled = no.disabled = phase !== 'ring'; c.drawImage(back, 0, 0, W, H); const night = isDark(), g = GUESTS[at];
      // Through the glass: a stairwell that bends, and a very big face.
      c.save(); c.beginPath(); c.arc(X, Y, R, 0, 7); c.clip(); box(c, X - R, Y - R, R * 2, R * 2, '#f3d9a4'); oval(c, X, Y + R * 1.5, R * 1.7, R * 1.05, '#b98f5a'); c.strokeStyle = 'rgba(120,80,30,.28)'; c.lineWidth = 3; for (const d of [-1, 1]) { c.beginPath(); c.moveTo(X + d * R * 0.42, Y - R); c.quadraticCurveTo(X + d * R * 0.72, Y, X + d * R * 0.5, Y + R); c.stroke(); } oval(c, X, Y - R * 0.86, R * 0.24, R * 0.09, '#fff7da'); poly(c, [[X - R * 0.24, Y - R * 0.86], [X + R * 0.24, Y - R * 0.86], [X + R * 0.7, Y + R], [X - R * 0.7, Y + R]], 'rgba(255,247,218,.34)');
      const near = phase === 'ring' ? ease((since - 0.1) / 0.45) : 1 - ease(since / 0.4), lean = Math.sin(t * 1.4) * 0.035, bend = 1 + Math.sin(t * 0.9) * 0.02;
      if (near > 0.02) { const s = lerp(0.35, 1.26, near) * R * bend, x = X + (phase === 'in' ? 0 : phase === 'off' ? -since * R * 2 : 0), y = Y + lerp(0.72, 1.02, near) * R; robot(c, g.id, x, y, s * 1.14, faces, { lean, arms: [[x - s * 0.5, y - s * 0.12], [x + s * 0.46, y - s * (0.42 + 0.06 * Math.sin(t * 7))]] }); hat(c, g, x + Math.sin(lean) * s, y - s * 1.17, s / 130); bag(c, x - s * 0.56, y - s * 0.02, s / 120, g.bag); }
      const edge = c.createRadialGradient(X, Y, R * 0.62, X, Y, R); edge.addColorStop(0, 'rgba(20,10,10,0)'); edge.addColorStop(1, 'rgba(20,10,10,.62)'); c.fillStyle = edge; c.fillRect(X - R, Y - R, R * 2, R * 2); c.restore();
      c.lineWidth = 17 * k; c.strokeStyle = '#d9a441'; c.beginPath(); c.arc(X, Y, R + 5 * k, 0, 7); c.stroke(); c.lineWidth = 5 * k; c.strokeStyle = '#ffe08a'; c.beginPath(); c.arc(X, Y, R + 10 * k, 0, 7); c.stroke(); c.lineWidth = 7 * k; c.strokeStyle = 'rgba(255,255,255,.4)'; c.lineCap = 'round'; c.beginPath(); c.arc(X, Y, R * 0.84, 3.7, 4.5); c.stroke();
      // The chain is off while somebody comes in.
      const w = (small ? 320 : 470) * k, cx = X - w / 2 + 26 * k, cy = Y + R + 26 * k, slack = phase === 'in' ? Math.sin(clamp(since / 1.2) * Math.PI) : 0; box(c, cx - 7 * k, cy - 18 * k, 14 * k, 36 * k, '#f0c04f', 5 * k); for (let i = 0; i < 6; i++) { const f = i / 5; c.strokeStyle = '#ffe08a'; c.lineWidth = 3 * k; c.beginPath(); c.ellipse(lerp(cx, cx - 58 * k + slack * 36 * k, f), cy + Math.sin(f * Math.PI) * 9 * k + slack * f * 40 * k, 8 * k, 5 * k, i % 2 ? 0.4 : -0.2, 0, 7); c.stroke(); }
      // Who is in stands on the mat with an open bag.
      inside.forEach((q, i) => { const last = i === inside.length - 1 && phase === 'in', p = last ? ease(since / 0.8) : 1, x = small ? X + (i ? 1 : -1) * 128 * k : lerp(X + w / 2 + 20 * k, X + w / 2 + (W > 1100 ? 180 + i * 190 : 92 + i * 118) * k, p), y = floor + 24 * k + Math.sin(p * Math.PI * 3) * -8 * k * (p < 1 ? 1 : 0), s = (small ? 84 : W > 1100 ? 168 : 112) * k; c.globalAlpha = clamp(p * 4); robot(c, q.id, x, y, s, faces, { legs: true, arms: [[x - s * 0.5, y - s * 0.24], [x + s * 0.42, y - s * 0.3]] }); hat(c, q, x, y - s * 1.06, s / 150); if (!small) bag(c, x - s * 0.52, y - 6 * k, s / 125, q.bag); c.globalAlpha = 1; });
    },
  };
  return run(scene);
}
