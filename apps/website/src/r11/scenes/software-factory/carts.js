// Faster cart totals, as three shopping carts on a test track. The track has a bump for every kind of cart that has to come out right. C is
// first over the line and loses a wheel on the way; B ran where there are no bumps, so its time says nothing; A is quick and whole. Then
// somebody else measures the winner again.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, lerp, run } from '../scene.js';
import { C, box, cross, disc, line, logos, robot, tick, words } from './parts.js';

const RACERS = [{ id: 'A', by: 'claude', name: 'Cache currency rules', ms: 221 }, { id: 'B', by: 'codex', name: 'Round in one query', ms: 233 }, { id: 'C', by: 'claude', name: 'Batch price lookups', ms: 192 }], GOAL = 250, NOW = 270, AGAIN = 219, BUMPS = [0.2, 0.36, 0.52, 0.68, 0.84], LOST = 3, PACE = 3 / 221, SHOW = 3.8;
const SAY = { go: '<b>Same track, same bumps.</b> The goal is 250 ms; your version takes 270.', end: '<b>A is the fastest that holds.</b> C is quicker, and fails one case.', again: '<b>Once more, by another agent.</b> The time has to hold.', keep: '<b>219 ms. It holds.</b> Keep A, or keep what you have.' };
export const html = `<div class="fy-c"><canvas aria-hidden="true"></canvas><ol>${RACERS.map((r) => `<li><b>${r.id}</b> ${r.name}</li>`).join('')}</ol><button type="button" class="fy-go">Measure A again</button><p class="fy-say ed-reserve"><span aria-live="polite">${SAY.end}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.fy-c'), canvas = el.querySelector('canvas'), names = [...el.querySelectorAll('li')], button = el.querySelector('button'), text = el.querySelector('p span');
  let W, H, k, small, faces, back, lanes, a, b, bump, phase = 'go', since = 0;
  const go = (next) => { phase = next; since = 0; text.innerHTML = SAY[next]; }; button.onclick = () => { go(STILL ? 'keep' : 'again'); scene.redraw(); };
  /** How high the track is at u (0 to 1): one bump after another, none on the lane that is somewhere else. */
  const hill = (u, i) => (i === 1 ? 0 : BUMPS.reduce((y, q) => Math.max(y, Math.max(0, 1 - ((u - q) / bump) ** 2)), 0) * (small ? 12 : 19) * k);
  function build(dpr) {
    back = document.createElement('canvas'); back.width = W * dpr; back.height = H * dpr; const c = back.getContext('2d'); c.scale(dpr, dpr); const top = lanes[0] - (small ? 78 : 104) * k;
    // Sky, hills, the shop at the end, and three lanes of grass and tarmac.
    for (let i = 0; i < 7; i++) { c.fillStyle = i % 2 ? '#7fc08d' : '#8fcb98'; c.beginPath(); c.ellipse((i / 6) * W, top + 34 * k, W * 0.16, (62 + hash(i, 2) * 46) * k, 0, Math.PI, 0); c.fill(); } box(c, 0, top + 30 * k, W, H, '#6db37e');
    lanes.forEach((y, i) => { c.fillStyle = i === 1 ? '#c7a77c' : '#4a5168'; c.beginPath(); c.moveTo(0, y + 26 * k); for (let x = 0; x <= W; x += 4) c.lineTo(x, y - hill((x - a) / (b - a), i)); c.lineTo(W, y + 26 * k); c.fill(); c.fillStyle = i === 1 ? '#ab8b60' : '#363c50'; c.fillRect(0, y + 20 * k, W, 7 * k); if (i !== 1) BUMPS.forEach((q) => { const x = lerp(a, b, q); c.fillStyle = C.sun; for (const d of small ? [-4, 4] : [-9, 0, 9]) c.fillRect(x + d * k - 2.5 * k, y + 6 * k - hill(q, i), 5 * k, 12 * k); }); });
    const fx = b, f0 = top + 26 * k, f1 = lanes[2] + 26 * k, s = 8 * k; for (let y = f0, r = 0; y < f1; y += s, r++) for (let q = 0; q < 2; q++) { c.fillStyle = (r + q) % 2 ? '#fff' : '#1d2140'; c.fillRect(fx + q * s, y, s, s); }
  }
  function cart(c, x, y, r, i, t, moving, wheel) {
    const s = k * (small ? 0.62 : 0.86), tilt = wheel ? 0.13 : 0; c.save(); c.translate(x, y); c.rotate(clamp((hill((x + 22 * s - a) / (b - a), i) - hill((x - 22 * s - a) / (b - a), i)) / (-44 * s), -0.6, 0.6) + tilt); if (moving) c.translate(0, Math.sin(t * 30) * 0.8 * s);
    robot(c, r.by, 2 * s, -34 * s, 74 * s, faces, { arms: [[-34 * s, -56 * s], [36 * s, -60 * s]] }); ['#d9673f', '#f4b942', '#4a72dd', '#2fa394'].forEach((hue, n) => box(c, (-34 + n * 18) * s, (-62 + (n % 2) * 6) * s, 14 * s, 24 * s, hue, 3)); c.fillStyle = 'rgba(236,240,250,.92)'; c.beginPath(); c.moveTo(-46 * s, -54 * s); c.lineTo(50 * s, -54 * s); c.lineTo(38 * s, -18 * s); c.lineTo(-36 * s, -18 * s); c.fill(); c.strokeStyle = '#8f98b8'; c.lineWidth = 2 * s; c.beginPath(); for (let n = 1; n < 7; n++) { c.moveTo((-46 + n * 13.7) * s, -54 * s); c.lineTo((-36 + n * 10.6) * s, -18 * s); } c.moveTo(-41 * s, -36 * s); c.lineTo(44 * s, -36 * s); c.stroke(); line(c, [[-46 * s, -54 * s], [-62 * s, -66 * s]], '#c93f3f', 6 * s); line(c, [[-36 * s, -12 * s], [38 * s, -12 * s]], '#8f98b8', 4 * s); box(c, -12 * s, -48 * s, 24 * s, 22 * s, '#1d2140', 5 * s); words(c, r.id, 0, -36.5 * s, 16 * s, '#fff', { weight: 700 }); for (const d of [-30, 32]) if (!(wheel && d > 0)) { disc(c, d * s, -5 * s, 7 * s, '#1d2140'); disc(c, d * s, -5 * s, 2.6 * s, '#c9cfe2'); } c.restore();
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.86 : clamp(W / 1700, 0.86, 1.05); const gap = (small ? 122 : 122) * k; lanes = [0, 1, 2].map((i) => H - (small ? 34 : 40) * k - (2 - i) * gap); a = small ? 40 : W * 0.16; b = small ? W - 116 : W * 0.77; bump = Math.max(0.034, (15 * k) / (b - a)); faces = await logos(50 * dpr); build(dpr); names.forEach((n, i) => { n.style.transform = `translate(${small ? 14 : Math.max(18, W * 0.02)}px, ${(lanes[i] - (small ? 98 : 88) * k).toFixed(0)}px)`; }); if (STILL && phase === 'go') { phase = 'end'; since = 9; } else go(phase); },
    frame(c, t, dt) {
      since += dt; if (!STILL) { if (phase === 'go' && since > NOW * PACE + 0.5) go('end'); else if (phase === 'end' && since > SHOW) go('again'); else if (phase === 'again' && since > AGAIN * PACE + 0.6) go('keep'); else if (phase === 'keep' && since > SHOW) go('go'); }
      c.drawImage(back, 0, 0, W, H);
      RACERS.forEach((r, i) => {
        const solo = phase === 'again' || phase === 'keep', ms = solo && i === 0 ? AGAIN : r.ms, run0 = phase === 'go' || (phase === 'again' && i === 0), at = run0 ? since / PACE : solo && i === 0 && phase === 'again' ? since / PACE : 1e4, u = at / ms, y = lanes[i], over = u >= 1, x = over ? b + (small ? 30 : 70) * k + ease((at - ms) / 40) * (small ? 16 : 40) * k : lerp(a - 60 * k, b, u), lost = i === 2 && (x - a) / (b - a) > BUMPS[LOST];
        const gy = y - hill((x - a) / (b - a), i); if (lost) { const lx = lerp(a, b, BUMPS[LOST]) + 34 * k, roll = run0 ? clamp((at / ms - BUMPS[LOST]) * 4) : 1; disc(c, lx - roll * 50 * k, y - 7 * k - Math.sin(roll * Math.PI) * 34 * k, 6 * k, '#1d2140'); }
        const dim = solo && i ? 0.42 : 1; c.globalAlpha = dim; cart(c, x, gy, r, i, t, !over, lost);
        // The time over the line, and what it is worth.
        if (over) { const shown = clamp((at - ms) / 25), tx = b - (small ? 30 : 86) * k, ty = y - (small ? 30 : 50) * k; c.globalAlpha = dim * shown; const good = i === 0, w = (small ? (i === 1 ? 98 : 84) : i === 1 ? 142 : 128) * k; box(c, tx - w / 2 - (small ? 20 : 0) * k, ty - 20 * k, w, 36 * k, C.paper, 10 * k); words(c, i === 1 ? 'No bumps' : `${ms} ms`, tx + (small ? -8 : 14) * k, ty - 2 * k, (small ? 13 : 17) * k, C.ink); const bx = tx - w / 2 + (small ? -4 : 21) * k; if (good) tick(c, bx, ty - 2 * k, (small ? 9 : 11) * k); else if (i === 2) cross(c, bx, ty - 2 * k, (small ? 9 : 11) * k); else { disc(c, bx, ty - 2 * k, (small ? 9 : 11) * k, '#9aa0b8'); words(c, '?', bx, ty - 1.5 * k, 14 * k, '#fff', { weight: 700 }); } }
        c.globalAlpha = 1;
      });
      // Whoever holds the stopwatch: somebody else the second time.
      if (!small) { const second = phase === 'again' || phase === 'keep', x = Math.min(W - 48 * k, b + 236 * k), y = lanes[0] - 4 * k, id = second ? 'antigravity' : 'opencode'; robot(c, id, x, y + 24 * k, 92 * k, faces, { legs: true, arms: [[x - 34 * k, y - 26 * k], [x + 26 * k, y - 6 * k]] }); disc(c, x - 36 * k, y - 34 * k, 14 * k, C.sun); disc(c, x - 36 * k, y - 34 * k, 10 * k, '#fff'); const an = phase === 'go' || phase === 'again' ? since * 5 : 1; line(c, [[x - 36 * k, y - 34 * k], [x - 36 * k + Math.sin(an) * 7 * k, y - 34 * k - Math.cos(an) * 7 * k]], C.red, 2.4 * k); }
      
    },
  };
  return run(scene);
}
