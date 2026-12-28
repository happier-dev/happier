// A ceiling full of pipes, and it drips. Every leak is a habit that costs money, with a bucket under it that says how much a week. The Coach
// hangs from the pipe and mends one after another. Press a leak to have it mended, and Undo to have it back.
import { STILL, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { box, disc, line, logos, oval, patience, plate, poly, sayHTML, speak } from '../providers/parts.js';

/** What the Coach found in the week the page's screenshot shows; together it is $133. */
export const LEAKS = [
  { name: 'Wasted instructions', cost: 31, why: 'Two instruction files say the same thing on every turn.', fix: 'Review the duplicates' }, { name: 'Model misfit', cost: 22, why: 'Opus did short read and grep loops.', fix: 'Explore with Sonnet' }, { name: 'Unwanted usage', cost: 19, why: 'A cron job runs every 15 minutes, also at weekends.', fix: 'Open the source' },
  { name: 'Caching issue', cost: 17, why: 'A timestamp in the system prompt changes on every turn.', fix: 'Show the changing line' }, { name: 'Idle re-caching', cost: 14, why: 'Six sessions sat past their cache window, then went on.', fix: 'Use 1-hour cache' }, { name: 'Compaction storms', cost: 11, why: 'Three sessions compacted more than four times.', fix: 'Suggest a fresh session' },
  { name: 'MCP overhead', cost: 9, why: 'Three connected servers were never called.', fix: 'Turn off unused servers' }, { name: 'Context bloat', cost: 6, why: 'Three large docs ride along by default.', fix: 'Make them on-demand' }, { name: 'Re-read files', cost: 4, why: 'One file was read 14 times after a compaction.', fix: 'Pin files to context' },
];
export const TOTAL = LEAKS.reduce((n, l) => n + l.cost, 0);
const drip = (l) => `<b>${l.name}.</b> ${l.why} ${l.fix}.`, dry = (l) => `<b>Mended: ${l.name.toLowerCase()}.</b> $${l.cost} a week stays with you.`, back = (l) => `<b>Undone.</b> ${l.name} is as it was, and nothing you changed since is lost.`;
export const html = `<div class="us-l"><canvas aria-hidden="true"></canvas><div class="us-l__n" role="group" aria-label="What the Coach found">${LEAKS.map((l) => `<button type="button" aria-pressed="false"><b>${l.name}</b><span>$${l.cost} a week</span></button>`).join('')}</div>
  <div class="us-l__u"><p class="us-l__t"><b>$${TOTAL}</b> a week still drips</p><button type="button" class="us-go">Undo</button></div>${sayHTML(LEAKS.flatMap((l) => [drip(l), dry(l), back(l)]), 0, 'mp-say')}</div>`;

export function mount(host) {
  const el = host.querySelector('.us-l'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.us-l__n button')], total = el.querySelector('.us-l__t b'), undo = el.querySelector('.us-go'), text = el.querySelector('.mp-say span'), quiet = patience(7);
  let W, H, k, small, bg, faces, pipe, floor, seen = [], coach = { x: 0, from: 0, to: 0, at: 0, go: 9 }, done = [], wait = 1, turn = 0;
  const leaks = LEAKS.map((l, i) => ({ ...l, i, dry: false, tape: 0 })), left = () => leaks.reduce((n, l) => n + (l.dry ? 0 : l.cost), 0);
  const show = () => { leaks.forEach((l, i) => keys[i].setAttribute('aria-pressed', String(l.dry))); const s = `$${left()}`; if (total.textContent !== s) total.textContent = s; undo.disabled = !done.length; };
  const mend = (l) => { if (l.dry) return; Object.assign(coach, { from: coach.x, to: l.x, go: 0, job: l }); if (STILL) { coach.x = l.x; finish(l); } else speak(text, drip(l)); };
  const finish = (l) => { l.dry = true; l.tape = STILL ? 1 : 0; done.push(l); coach.job = null; speak(text, dry(l)); show(); };
  const undoLast = () => { const l = done.pop(); if (!l) return; l.dry = false; speak(text, back(l)); show(); };
  keys.forEach((b, i) => { b.onclick = () => { quiet.wait(text); const l = leaks[i]; if (l.dry) { done = done.filter((d) => d !== l); done.push(l); undoLast(); } else mend(l); scene.redraw(); }; }); undo.onclick = () => { quiet.wait(text); undoLast(); scene.redraw(); };
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#1e3a5f' : '#a9cdec'); const q = 40 * k; for (let y = pipe + 60 * k, r = 0; y < floor; y += q, r++) for (let x = r % 2 ? -q : 0; x < W; x += q * 2) { if (hash(x, r) > 0.72) box(c, x + 2, y + 2, q * 2 - 4, q - 4, night ? 'rgba(255,255,255,.035)' : 'rgba(255,255,255,.26)', 3); }
    box(c, 0, floor, W, H - floor, night ? '#142b49' : '#95bfe2'); box(c, 0, 0, W, 14 * k, night ? '#122642' : '#7fb0d8');
    // Two pipes: a thin one behind, and the big one with its joints.
    box(c, 0, pipe - 46 * k, W, 14 * k, night ? '#3f6591' : '#7099bf'); for (let x = 60 * k; x < W; x += 310 * k) { box(c, x, pipe - 52 * k, 20 * k, 26 * k, night ? '#527aa8' : '#5f88ae', 3); line(c, [[x + 10 * k, 0], [x + 10 * k, pipe - 52 * k]], night ? '#3f6591' : '#7099bf', 5 * k); }
    box(c, 0, pipe - 17 * k, W, 34 * k, '#c9784a'); box(c, 0, pipe - 17 * k, W, 8 * k, '#e39a6b'); box(c, 0, pipe + 9 * k, W, 8 * k, '#a55d35'); seen.forEach((l) => { box(c, l.x - 20 * k, pipe - 23 * k, 40 * k, 46 * k, '#b8683d', 6); box(c, l.x - 20 * k, pipe - 23 * k, 40 * k, 9 * k, '#d98a5c', 5); });
  }
  function coachAt(c, x, t, busy) {
    const y = pipe - 4 * k, sw = Math.sin(t * (busy ? 11 : 2)) * (busy ? 0.16 : 0.05), u = 1.34 * k; c.save(); c.translate(x, y); c.rotate(sw); c.scale(u, u);
    const reach = busy ? Math.sin(t * 11) * 12 : 0; for (const d of [-1, 1]) line(c, [[d * 25, 62], [d * 32, 30], [d * 24 + reach * d, 0]], '#f0c04f', 10); for (const d of [-1, 1]) disc(c, d * 24 + reach * d, -2, 7, '#2c2f45');
    box(c, -13, 104, 11, 26, '#2c2f45', 5); box(c, 2, 104, 11, 26, '#2c2f45', 5); box(c, -25, 62, 50, 48, '#f0c04f', 14); box(c, -25, 84, 50, 9, '#7d5230'); box(c, -16, 82, 9, 14, '#dfe5ee', 2); box(c, 6, 82, 9, 14, '#e0523f', 2); box(c, -33, 12, 66, 52, '#fffaf0', 16); box(c, -26.5, 19, 53, 38, '#1a1c2e', 10); for (const d of [-10, 10]) disc(c, d, 34, 4.2, '#ffd873'); c.strokeStyle = '#ffd873'; c.lineWidth = 3.4; c.lineCap = 'round'; c.beginPath(); c.arc(0, 40, 9, 0.35, Math.PI - 0.35); c.stroke();
    c.fillStyle = '#e0523f'; c.beginPath(); c.moveTo(-34, 16); c.bezierCurveTo(-34, -10, 34, -10, 34, 16); c.fill(); box(c, -40, 12, 80, 8, '#b83d2c', 4); c.restore();
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 820; k = small ? 0.76 : clamp(W / 1700, 0.74, 1); pipe = 78 * k; floor = H - 74; faces ??= await logos(10); const n = small ? 3 : w < 1180 ? 6 : 9, span = Math.min(W, 1800); seen = leaks.slice(0, n); seen.forEach((l, i) => { l.x = (W - span) / 2 + ((i + 0.5) / n) * span; }); bg = plate(W, H, dpr, build); if (!coach.x) coach.x = coach.to = seen[Math.floor(n / 2)].x + (span / n) / 2;
      keys.forEach((b, i) => { const l = leaks[i], on = seen.includes(l); b.hidden = !on; if (on) Object.assign(b.style, { left: `${l.x - span / n / 2 + 3}px`, width: `${span / n - 6}px`, top: `${pipe - 26 * k}px`, height: `${floor - pipe + 26 * k + 66}px` }); }); show();
    },
    frame(c, t, dt) {
      const calm = quiet.over(dt); wait -= dt; coach.go += dt; if (coach.job) { const far = Math.abs(coach.to - coach.from), ride = 0.35 + far / (1700 * k), p = clamp(coach.go / ride); coach.x = lerp(coach.from, coach.to, ease(p)); if (coach.go > ride + 0.75) { finish(coach.job); wait = 1.5; } } else if (!STILL && calm && wait < 0) { const open = seen.filter((l) => !l.dry); if (open.length > seen.length * 0.34) mend(open[Math.floor(hash(++turn, 4) * open.length)]); else { leaks.forEach((l) => { l.dry = false; }); done = []; show(); wait = 1.2; } }
      c.drawImage(bg, 0, 0, W, H); const busy = coach.job && coach.go > 0.35 + Math.abs(coach.to - coach.from) / (1700 * k);
      seen.forEach((l) => {
        const x = l.x, by = floor + 4 * k, bw = 46 * k; l.tape = clamp(l.tape + (l.dry ? dt * 4 : -dt * 4)); l.fill = clamp((l.fill ?? 0.25 + l.cost / 45) + (l.dry ? -dt * 0.4 : dt * 0.05), 0.08, 0.3 + l.cost / 46);
        // Drops: the more it costs, the faster it drips.
        const drops = 1 + Math.round(l.cost / 11), fall = by - 60 * k - (pipe + 22 * k); if (l.tape < 0.5) { for (let d = 0; d < drops; d++) { const q = (t * 0.95 + d / drops + hash(l.i, 9)) % 1, y = pipe + 24 * k + fall * q * q, r = (6 + l.cost / 9) * k * Math.min(1, q * 7); disc(c, x, y, r, '#7fd4ff'); poly(c, [[x - r * 0.86, y - r * 0.5], [x + r * 0.86, y - r * 0.5], [x, y - r * 2.3]], '#7fd4ff'); disc(c, x - r * 0.3, y + r * 0.1, r * 0.26, '#fff'); if (q > 0.94) for (const s of [-1, 1]) disc(c, x + s * 20 * k, by - (62 + (1 - q) * 160) * k, 3 * k, '#bfeaff'); } oval(c, x, pipe + 22 * k, 7 * k, 5 * k, '#7fd4ff'); }
        // The bucket.
        c.fillStyle = '#e8edf4'; c.beginPath(); c.moveTo(x - bw, by - 58 * k); c.lineTo(x + bw, by - 58 * k); c.lineTo(x + bw * 0.74, by); c.lineTo(x - bw * 0.74, by); c.closePath(); c.fill(); c.save(); c.clip(); box(c, x - bw, by - 58 * k * l.fill - 2 * k + Math.sin(t * 3 + l.i) * 1.4 * k, bw * 2, 80 * k, l.dry ? '#a5dcc0' : '#5bb8ee'); c.restore(); c.strokeStyle = '#8e9cb3'; c.lineWidth = 4 * k; c.beginPath(); c.moveTo(x - bw - 3 * k, by - 58 * k); c.lineTo(x + bw + 3 * k, by - 58 * k); c.stroke(); c.lineWidth = 3 * k; c.beginPath(); c.moveTo(x - bw, by - 54 * k); c.quadraticCurveTo(x, by - 10 * k, x + bw, by - 54 * k); c.stroke();
        if (l.tape > 0.02) { box(c, x - 26 * k * l.tape, pipe - 27 * k, 52 * k * l.tape, 54 * k, '#f3f0e6', 5); for (let i = 0; i < 3; i++) line(c, [[x - 22 * k * l.tape, pipe - (12 - i * 14) * k], [x + 22 * k * l.tape, pipe - (18 - i * 14) * k]], '#d3cdbb', 2.4 * k); }
      });
      coachAt(c, coach.x, t, busy);
    },
  };
  return run(scene);
}
