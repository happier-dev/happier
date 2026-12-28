// The machine from the furniture shop that sits down on an armchair all day long. An agent tries the steps once, chair by chair. Saved, the
// machine does the same five things in the same order, again and again, and the agent has a coffee.
import { STILL, clamp, ease, isDark, lerp, run } from '../scene.js';
import { box, disc, keysHTML, line, logos, oval, patience, plate, poly, robot, sayHTML, speak, tick } from '../providers/parts.js';

const STEPS = ['Open “Big dining”', 'Choose Rename', 'Type “Dinners out”', 'Confirm the new name', 'Open Ledger again'], SAY = ['<b>First your agent does it.</b> Every step gets a check, such as “still 6 transactions”.', '<b>From then on the machine does it.</b> The same five steps, without AI and without tokens.'];
export const html = `<div class="at-m"><canvas aria-hidden="true"></canvas><ol>${STEPS.map((s) => `<li>${s}</li>`).join('')}</ol><p class="at-m__n">Run <b>214</b></p>${keysHTML('Who does the steps', ['Try it once', 'Save as test'], 1, 'at-keys')}${sayHTML(SAY, 1, 'at-say')}</div>`;

const HUES = ['#e0694b', '#f0b440', '#3f9b8f', '#5a6fd0', '#b05a9a'], PACE = 0.95, BEAT = 0.34;

export function mount(host) {
  const el = host.querySelector('.at-m'), canvas = el.querySelector('canvas'), names = [...el.querySelectorAll('li')], count = el.querySelector('.at-m__n b'), keys = [...el.querySelectorAll('button')], text = el.querySelector('.at-say span'), quiet = patience(12);
  let W, H, k, small, back, faces, floor, xs = [], mode = STILL ? 1 : 0, clock = 0, runs = 214, last = 0;
  const go = (m) => { mode = m; clock = 0; last = 0; keys.forEach((b, i) => b.setAttribute('aria-pressed', String(i === m))); speak(text, SAY[m]); };
  keys.forEach((b, i) => { b.onclick = () => { go(i); quiet.wait(text); scene.redraw(); }; });
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#23485a' : '#f4d9a0'); c.fillStyle = night ? 'rgba(255,255,255,.03)' : 'rgba(255,255,255,.3)'; for (let x = 0; x < W; x += 120 * k) c.fillRect(x, 0, 60 * k, floor); box(c, 0, floor, W, H - floor, night ? '#16303d' : '#c99a5c'); box(c, 0, floor - 8 * k, W, 8 * k, night ? '#33607a' : '#fff0cf');
    // The rail the machine hangs from, with a motor over every chair.
    box(c, 0, 20 * k, W, 26 * k, night ? '#8fa3b5' : '#6f8296'); box(c, 0, 20 * k, W, 7 * k, night ? '#b7c6d3' : '#92a4b6'); for (let x = 20 * k; x < W; x += 60 * k) disc(c, x, 36 * k, 3.4 * k, 'rgba(20,30,44,.45)');
    xs.forEach((x) => { box(c, x - 34 * k, 10 * k, 68 * k, 54 * k, '#e0523f', 10 * k); box(c, x - 34 * k, 10 * k, 68 * k, 12 * k, '#f0745f', [10 * k, 10 * k, 0, 0]); });
  }
  function chair(c, x, hue, sq) {
    const s = (small ? 0.62 : 1.06) * k, y = floor + 34 * k; c.save(); c.translate(x, y); c.scale(s, s); oval(c, 0, 2, 84, 9, 'rgba(0,0,0,.2)'); for (const d of [-54, 46]) box(c, d, -16, 9, 18, '#6b4226', 3); box(c, -62, -132, 124, 112, hue, 26); c.fillStyle = 'rgba(255,255,255,.12)'; c.beginPath(); c.roundRect(-46, -120, 92, 60, 18); c.fill(); for (const [a, b] of [[-20, -98], [20, -98], [0, -80]]) disc(c, a, b, 3.4, 'rgba(0,0,0,.22)'); box(c, -50, -66 + sq * 20, 100, 34 - sq * 14, hue, 13); c.fillStyle = 'rgba(255,255,255,.24)'; c.beginPath(); c.roundRect(-50, -66 + sq * 20, 100, 12, 8); c.fill(); box(c, -78, -84, 32, 70, hue, 15); box(c, 46, -84, 32, 70, hue, 15); c.fillStyle = 'rgba(0,0,0,.1)'; c.fillRect(-46, -26, 92, 10); c.restore(); return y - (66 - sq * 20) * s;
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.8 : clamp(W / 1700, 0.76, 1.02); floor = H - (small ? 92 : 98) * k; const span = small ? W - 6 : Math.min(W - 200 * k, 1420), a = small ? 3 : (W - span) / 2 - 40 * k; xs = STEPS.map((_, i) => a + ((i + 0.5) / 5) * span); faces = await logos(50 * dpr); back = plate(W, H, dpr, build); names.forEach((n, i) => { n.style.left = `${xs[i]}px`; }); if (!STILL && !clock) go(mode); },
    frame(c, t, dt) {
      const calm = quiet.over(dt); if (!STILL) clock += dt; if (!STILL && mode === 0 && clock > PACE * 5 + 0.5) go(1); if (!STILL && mode === 1 && calm && clock > 13) go(0); c.drawImage(back, 0, 0, W, H);
      const cycle = 5 * BEAT + 0.7, u = clock % cycle, round = Math.floor(clock / cycle); if (mode === 1 && round !== last) { last = round; runs += 1; count.textContent = String(runs); }
      const seat = floor + 34 * k - 66 * (small ? 0.62 : 1.06) * k, press = xs.map((_, i) => { if (mode === 1) { const q = STILL ? (i === 2 ? 1 : 0) : clamp(1 - Math.abs(u - i * BEAT - 0.24) / 0.24); return ease(q); } const at = (clock - i * PACE) / PACE; return at > 0.4 && at < 1 ? ease(clamp((at - 0.4) / 0.15)) * (1 - ease(clamp((at - 0.88) / 0.12))) : 0; });
      xs.forEach((x, i) => {
        const top = chair(c, x, HUES[i], press[i]), ok = mode === 1 ? STILL || u > i * BEAT + 0.24 || (round > 0 && u < 0.1) : clock > i * PACE + PACE * 0.55, w = (small ? 0.62 : 1) * k;
        // The piston, with something to sit down with.
        const up = 86 * k, py = mode === 1 ? lerp(up + 26 * k, top - 2 * k, press[i]) : 62 * k + 44 * w; box(c, x - 9 * w, 60 * k, 18 * w, Math.max(4, py - 60 * k - 40 * w), '#c5d0db', 4); c.save(); c.translate(x, py); c.scale(w, w); c.fillStyle = '#d9a873'; c.beginPath(); c.moveTo(-40, -44); c.lineTo(40, -44); c.bezierCurveTo(56, -16, 44, 4, 21, 3); c.quadraticCurveTo(4, 2, 0, -6); c.quadraticCurveTo(-4, 2, -21, 3); c.bezierCurveTo(-44, 4, -56, -16, -40, -44); c.fill(); box(c, -42, -50, 84, 12, '#a97b4b', 5); c.restore();
        if (ok) tick(c, x + (small ? 24 : 58) * k, 50 * k + (small ? 26 * k : 0), (small ? 10 : 14) * k); else disc(c, x + (small ? 24 : 58) * k, 50 * k + (small ? 26 * k : 0), (small ? 8 : 11) * k, 'rgba(20,30,44,.3)');
      });
      // The agent hops from chair to chair, or sits at the end with its cup.
      const s = (small ? 74 : 124) * k; if (mode === 0) { const i = clamp(Math.floor(clock / PACE), 0, 4), q = clamp((clock - i * PACE) / PACE), hop = clamp(q / 0.4), from = i ? xs[i - 1] : -60 * k, x = lerp(from, xs[i], ease(hop)), y = seat + press[i] * 16 * k - Math.sin(hop * Math.PI) * 74 * k + 4 * k; robot(c, 'claude', x, clock > PACE * 5 ? y - ease((clock - PACE * 5) / 0.4) * 20 * k : y, s, faces, { legs: true, arms: hop < 1 ? [[x - s * 0.5, y - s * 0.72], [x + s * 0.5, y - s * 0.72]] : [[x - s * 0.36, y - s * 0.1], [x + s * 0.36, y - s * 0.1]] }); }
      else if (!small) { const x = xs[4] + 172 * k, y = floor + 40 * k; if (x < W - 40 * k) { robot(c, 'claude', x, y, s, faces, { legs: true, lean: -0.05, arms: [[x - s * 0.42, y - s * 0.5], [x + s * 0.3, y - s * 0.14]] }); poly(c, [[x - s * 0.54, y - s * 0.64], [x - s * 0.3, y - s * 0.64], [x - s * 0.33, y - s * 0.42], [x - s * 0.51, y - s * 0.42]], '#fffaf0'); for (const d of [0, 1]) { const q = (t * 0.5 + d * 0.5) % 1; c.strokeStyle = `rgba(255,255,255,${(0.6 * (1 - q)).toFixed(2)})`; c.lineWidth = 3 * k; c.beginPath(); c.moveTo(x - s * 0.42 + d * 6, y - s * (0.68 + q * 0.2)); c.quadraticCurveTo(x - s * 0.36, y - s * (0.76 + q * 0.2), x - s * 0.42 + d * 6, y - s * (0.82 + q * 0.2)); c.stroke(); } } }
    },
  };
  return run(scene);
}
