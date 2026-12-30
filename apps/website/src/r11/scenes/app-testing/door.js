// One door with a new sign. Yesterday it said Save filter, today it says Save view, and five agents stand in front of it with yesterday's note
// in their hands. Correct the note once and all five walk through. Or say it is a bug, and nobody pretends otherwise.
import { STILL, clamp, ease, isDark, lerp, run } from '../scene.js';
import { box, disc, line, logos, patience, plate, poly, robot, sayHTML, speak, words } from '../providers/parts.js';
import { card } from './parts.js';

const TESTS = ['Saving a filter shows it in the sidebar', 'Two filters can’t share a name', 'An empty name can’t be saved', 'Esc closes the dialog without saving', 'Saved filters keep their order'], BY = ['claude', 'codex', 'antigravity', 'opencode', 'grok'];
const SAY = ['<b>5 tests stopped at the same step.</b> They look for “Save filter”. The button is called “Save view” now.', '<b>Corrected once, and all five run again.</b> What they check has not changed.', '<b>Then it’s a finding.</b> The tests stay red, and an agent gets the bug.'];
export const html = `<div class="at-d"><canvas aria-hidden="true"></canvas><ul>${TESTS.map((x) => `<li>${x}</li>`).join('')}</ul><div class="at-d__k"><button type="button" class="at-go">Accept and run 5 tests again</button><button type="button" class="at-no">It’s a bug</button></div>${sayHTML(SAY, 0, 'at-say')}</div>`;

export function mount(host) {
  const el = host.querySelector('.at-d'), canvas = el.querySelector('canvas'), [yes, no] = el.querySelectorAll('button'), text = el.querySelector('p span'), quiet = patience(6);
  let W, H, k, small, back, faces, floor, door, phase = 0, since = STILL ? 3 : 0;
  const go = (p) => { phase = p; since = STILL ? 3 : 0; speak(text, SAY[p]); }; yes.onclick = () => { quiet.wait(text); go(1); scene.redraw(); }; no.onclick = () => { quiet.wait(text); go(2); scene.redraw(); };
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#57333f' : '#f0b8a8'); const q = 34 * k; for (let y = 0, r = 0; y < floor; y += q, r++) for (let x = r % 2 ? -q : 0; x < W; x += q * 2) box(c, x + 1.5, y + 1.5, q * 2 - 3, q - 3, night ? (x * 7 + r * 13) % 5 > 3 ? '#653d4a' : '#5d3744' : (x * 7 + r * 13) % 5 > 3 ? '#f6c7b9' : '#f3bfb0', 2); box(c, 0, floor, W, H - floor, night ? '#38222c' : '#b77f78'); box(c, 0, floor, W, 9 * k, night ? '#7a4c5a' : '#fbe0d6'); for (let x = 0; x < W; x += 170 * k) box(c, x, floor + 9 * k, 2, H, 'rgba(0,0,0,.14)');
    // The frame, two steps, a lamp and a flower pot on each side.
    const w = 190 * k, h = 268 * k; box(c, door - w / 2 - 18 * k, floor - h - 18 * k, w + 36 * k, h + 18 * k, '#fffaf0', [8 * k, 8 * k, 0, 0]); box(c, door - w / 2, floor - h, w, h, '#1d1626'); box(c, door - w / 2 - 34 * k, floor - 4 * k, w + 68 * k, 15 * k, night ? '#c9a9a0' : '#fff0ea', 3); if (!small) for (const d of [1]) { const x = door + d * 176 * k; box(c, x - 26 * k, floor - 44 * k, 52 * k, 48 * k, '#c9603f', [4, 4, 12, 12]); for (const [a, b, r] of [[-16, -64, 20], [14, -68, 22], [0, -92, 24]]) disc(c, x + a * k, floor + b * k, r * k, '#4f9a5e'); for (const [a, b] of [[-14, -74], [12, -80], [-2, -104], [18, -62]]) disc(c, x + a * k, floor + b * k, 5 * k, '#ffd873'); }
  }
  const scene = {
    el, canvas, still: 3, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.72 : clamp(W / 1700, 0.76, 1.02); floor = H - 60 * k; door = small ? W - 84 * k * 1.3 : W / 2 + 330 * k; faces = await logos(50 * dpr); back = plate(W, H, dpr, build); },
    frame(c, t, dt) {
      since += dt; const calm = quiet.over(dt); if (!STILL && calm) { if (phase === 0 && since > 4.4) go(1); else if (phase && since > (phase === 1 ? 6.2 : 4.6)) go(0); }
      c.drawImage(back, 0, 0, W, H); const w = 190 * k, h = 268 * k, open = phase === 1 ? ease((since - 0.7) / 0.4) * (1 - ease((since - 5.1) / 0.4)) * (STILL ? 0.9 : 1) : 0, gap = (small ? 54 : 168) * k, first = door - (small ? 148 : 184) * k, s = (small ? 96 : 146) * k, passed = [];
      if (open > 0.02) { const g = c.createLinearGradient(door - w / 2, 0, door + w / 2, 0); g.addColorStop(0, '#ffe9b0'); g.addColorStop(1, '#ffcf6a'); c.fillStyle = g; c.fillRect(door - w / 2, floor - h, w, h); }
      const stand = (i) => { const bump = phase === 0 ? clamp((since - 0.25 - i * 0.13) / 0.25) : 1, start = first - i * gap, enter = phase === 1 && !STILL ? (since - 1 - i * 0.52) / 1.15 : -1, inX = lerp(start, door, clamp(enter)), x = enter > 0 ? inX : phase === 0 ? lerp(start - 260 * k, start, ease(bump)) : start, gone = enter > 1, leg = enter > 0 && enter < 1 ? Math.abs(Math.sin(enter * 14)) * 5 * k : 0; return { x, y: floor + 32 * k - leg - clamp((enter - 0.8) * 5) * 18 * k, gone, enter }; };
      const people = BY.map((_, i) => stand(i)); for (let i = 4; i >= 0; i--) {
        const p = people[i]; if (p.gone) { passed.push(i); continue; } const known = phase === 1 && since > 0.25 + i * 0.07, puzzled = phase !== 1, sway = puzzled ? Math.sin(t * 2.2 + i * 1.3) * 0.05 : 0, cx = p.x + s * 0.06, cy = p.y - s * 0.34, fade = clamp(1 - (p.enter - 0.86) / 0.14); c.globalAlpha = p.enter > 0.86 ? fade : 1; robot(c, BY[i], p.x, p.y, s, faces, { legs: true, lean: sway, arms: [[cx - s * 0.32, cy + s * 0.04], puzzled && i % 2 ? [p.x + s * 0.34, p.y - s * 0.96] : [cx + s * 0.32, cy + s * 0.04]] }); const flip = phase === 1 ? Math.abs(Math.cos(clamp((since - 0.05 - i * 0.07) / 0.4) * Math.PI)) : 1; c.save(); c.translate(cx, cy); c.scale(Math.max(0.05, flip), 1); if (!small || i < 1) card(c, known ? 'Save view' : 'Save filter', 0, 0, (small ? 12 : 16) * k * (small ? 1.2 : 1), { tilt: -0.04, fill: known ? '#a9e3b6' : '#fffaf0', round: 4 }); else box(c, -20 * k, -9 * k, 40 * k, 18 * k, known ? '#a9e3b6' : '#fffaf0', 3); c.restore();
        if (puzzled && !small) { const q = clamp((since - 0.6 - i * 0.13) / 0.25); if (q > 0) words(c, '?', p.x + s * 0.04, p.y - s * 1.2 - q * 6 * k - Math.sin(t * 3 + i) * 2 * k, 30 * k * q, isDark() ? '#ffd873' : '#7a2c1c', { weight: 700 }); } c.globalAlpha = 1;
      }
      // The door itself turns on its right side; its sign goes with it.
      const dw = w * (1 - open * 0.78), dx = door + w / 2 - dw; poly(c, [[dx, floor - h - open * 14 * k], [door + w / 2, floor - h], [door + w / 2, floor], [dx, floor + open * 14 * k]], phase === 2 ? '#8c3b34' : '#2f7f78'); if (open < 0.5) { box(c, dx + 18 * k, floor - h + 116 * k, dw - 36 * k, 124 * k, 'rgba(0,0,0,.13)', 6); disc(c, dx + 20 * k, floor - 108 * k, 8 * k, '#ffd873'); c.save(); c.translate(dx + dw / 2, floor - h + 58 * k); c.scale(1 - open, 1); box(c, -74 * k, -25 * k, 148 * k, 50 * k, '#1b1d29', 10 * k); words(c, 'Save view', 0, 1, 23 * k, '#fff', { weight: 600 }); c.save(); c.translate(12 * k, 44 * k); c.rotate(0.09); box(c, -52 * k, -12 * k, 104 * k, 24 * k, '#e8dfca', 4); words(c, 'Save filter', 0, 0.5, 13.5 * k, '#8a7f68', { weight: 500 }); line(c, [[-42 * k, 0], [42 * k, 0]], '#e0523f', 2.6 * k); c.restore(); c.restore(); }
      // A lamp for every test over the door.
      for (let i = 0; i < 5; i++) { const x = door + (i - 2) * 38 * k, y = floor - h - 46 * k, ok = passed.includes(i) || (STILL && phase === 1); disc(c, x, y, 15 * k, '#1b1d29'); disc(c, x, y, 11 * k, ok ? '#46c271' : phase === 1 ? '#ffd873' : '#e0523f'); disc(c, x - 3 * k, y - 4 * k, 3 * k, 'rgba(255,255,255,.55)'); if (ok) line(c, [[x - 5 * k, y], [x - 1 * k, y + 4 * k], [x + 6 * k, y - 4 * k]], '#fff', 3 * k); }
    },
  };
  return run(scene);
}
