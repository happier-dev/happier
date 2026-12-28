// A diner counter as wide as the screen. Every milkshake is a plan you already pay for, and agents from other makers drink from it through
// very long straws. Press a glass and all of them bend over to it.
import { SUBSCRIPTIONS } from '../../engines/model-providers.js';
import { STILL, clamp, ease, isDark, lerp, run } from '../scene.js';
import { box, disc, line, oval, patience, plate, put, sayHTML, signs, speak } from './parts.js';

const SHAKES = SUBSCRIPTIONS.map((s, i) => ({ ...s, hue: ['#f2a07b', '#f6eddc', '#a9c6f5', '#7fa2f0', '#bfe0b4', '#c9bdf0', '#8fd3e8'][i], rank: [1, 0, 3, 4, 5, 6, 2][i] }));
/** Agents that take another maker's plan through a gateway. */
const DRINKERS = [{ id: 'opencode', name: 'OpenCode', coat: '#b99e71' }, { id: 'pi', name: 'Pi', coat: '#4d9a8c' }, { id: 'copilot', name: 'Copilot', coat: '#7f79c4' }, { id: 'qwen', name: 'Qwen Code', coat: '#c9648f' }];
const says = (s) => `<b>Your ${s.name} plan, for everybody at the counter.</b> OpenCode, Pi and others drink from it. Nobody gets the glass.`;
export const html = `<div class="mp-s"><canvas aria-hidden="true"></canvas><div role="group" aria-label="Your subscriptions">${SHAKES.map((s, i) => `<button type="button" aria-pressed="${i === 1}"><b>${s.name}</b></button>`).join('')}</div>${sayHTML(SHAKES.map(says), 1)}</div>`;

const STAY = 3.2;

export function mount(host) {
  const el = host.querySelector('.mp-s'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('p span'), quiet = patience(8);
  let W, H, k, small, back, faces, badges, seen = [], drink = [], counter, at = 1, was = 1, since = 1.4, level = SHAKES.map((_, i) => 0.92 - (i % 3) * 0.12);
  const go = (i) => { if (i === at) return; was = at; at = i; since = 0; keys.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i))); speak(text, says(SHAKES[i])); };
  keys.forEach((b, i) => { b.onclick = () => { go(i); if (STILL) since = 2; quiet.wait(text); scene.redraw(); }; });
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#7c2f4d' : '#f4a9bc'); const g = c.createLinearGradient(0, 0, 0, 160); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, night ? 'rgba(255,255,255,.045)' : 'rgba(255,255,255,.24)'); c.fillStyle = g; for (let x = 0, i = 0; x < W; x += 64, i++) if (i % 2) c.fillRect(x, 0, 64, H);
    // The counter: a chrome edge and black and white squares.
    box(c, 0, counter, W, H - counter, night ? '#b9c6cf' : '#eef3f6'); box(c, 0, counter, W, 12 * k, '#fff'); box(c, 0, counter + 12 * k, W, 5 * k, '#9fb0bd'); const q = 22 * k; for (let r = 0; r < 2; r++) for (let x = 0, i = 0; x < W; x += q, i++) box(c, x, counter + 42 * k + r * q, q, q, (i + r) % 2 ? '#23202b' : '#fffaf2'); box(c, 0, counter + 42 * k + 2 * q, W, 4 * k, '#9fb0bd');
  }
  /** A tall glass with a shake in it, whipped cream and a cherry. */
  function glass(c, s, i, wob) {
    const x = s.x, u = 1.06 * k, foot = counter + 4 * k, h = 118 * u, a = 40 * u, b = 25 * u, yTop = foot - 14 * u - h; c.save(); c.translate(x, foot); c.rotate(wob); c.translate(-x, -foot);
    oval(c, x, foot - 3 * u, 30 * u, 7 * u, '#dfeaf1'); box(c, x - 5 * u, foot - 18 * u, 10 * u, 16 * u, '#dfeaf1'); const lv = level[i], fy = yTop + h * (1 - lv), at0 = lerp(b, a, lv);
    c.fillStyle = 'rgba(255,255,255,.34)'; c.beginPath(); c.moveTo(x - a, yTop); c.lineTo(x + a, yTop); c.lineTo(x + b, yTop + h); c.quadraticCurveTo(x, yTop + h + 9 * u, x - b, yTop + h); c.fill();
    c.fillStyle = s.hue; c.beginPath(); c.moveTo(x - at0 + 3 * u, fy); c.lineTo(x + at0 - 3 * u, fy); c.lineTo(x + b - 3 * u, yTop + h - 3 * u); c.quadraticCurveTo(x, yTop + h + 5 * u, x - b + 3 * u, yTop + h - 3 * u); c.fill();
    for (const [dx, dy, r] of [[-19, 0, 17], [19, 0, 17], [0, -7, 21], [-9, -20, 13], [10, -20, 12], [0, -31, 9]]) disc(c, x + dx * u, fy + dy * u, r * u, '#fffdf8'); disc(c, x + 3 * u, fy - 43 * u, 8 * u, '#d8323f'); line(c, [[x + 4 * u, fy - 50 * u], [x + 12 * u, fy - 62 * u]], '#5f8a3d', 2.4 * u); disc(c, x + 1 * u, fy - 46 * u, 2 * u, '#ff9aa3');
    c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 3 * u; c.beginPath(); c.moveTo(x - a, yTop); c.lineTo(x - b, yTop + h); c.moveTo(x + a, yTop); c.lineTo(x + b, yTop + h); c.stroke(); disc(c, x, yTop + h * 0.6, 19 * u, '#fffaf0'); put(c, badges[s.mark], x, yTop + h * 0.6, 23 * u); c.restore(); return fy;
  }
  function head(c, d, t, suck) {
    const u = 1.15 * k, x = d.x, y = counter + 2 * k + Math.sin(t * 1.6 + d.n * 2) * 2 * k; line(c, [[x, y - 92 * u], [x, y - 104 * u]], '#2c2f45', 3 * u); disc(c, x, y - 107 * u, 5 * u, d.coat); box(c, x - 9 * u, y - 36 * u, 18 * u, 12 * u, '#2c2f45'); box(c, x - 30 * u, y - 28 * u, 60 * u, counter - y + 28 * u, d.coat, [14 * u, 14 * u, 0, 0]); const sq = 1 - suck * 0.05; box(c, x - 40 * u * sq, y - 94 * u, 80 * u * sq, 62 * u, d.coat, 19 * u); box(c, x - 33 * u * sq, y - 87 * u, 66 * u * sq, 48 * u, '#1a1c2e', 13 * u); put(c, faces[d.id], x, y - 66 * u, 32 * u); oval(c, x, y - 39 * u, 8 * u, 5 * u, '#1a1c2e'); return [x, y - 39 * u];
  }
  const scene = {
    el, canvas, still: 2, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 820; k = small ? 0.7 : clamp(W / 1700, 0.8, 1.02); counter = H - 90 * k; const span = small ? W : Math.min(W - 40, 1640), a = (W - span) / 2, n = small ? 3 : 7;
      seen = SHAKES.filter((s) => s.rank < n); DRINKERS.forEach((d, i) => { d.n = i; }); drink = small ? DRINKERS.slice(0, 2) : DRINKERS; const slots = small ? ['s', 'd', 's', 'd', 's'] : ['s', 'd', 's', 's', 'd', 's', 'd', 's', 's', 'd', 's']; let si = 0, di = 0; slots.forEach((q, i) => { const x = a + ((i + 0.5) / slots.length) * span; if (q === 's') seen[si++].x = x; else drink[di++].x = x; });
      [faces, badges] = await Promise.all([signs(DRINKERS.map((d) => d.id), 64 * dpr, '#fff'), signs(SHAKES.map((s) => s.mark), 48 * dpr, '#1d2140')]); back = plate(W, H, dpr, build);
      if (!seen.includes(SHAKES[at])) { was = at = SHAKES.indexOf(seen[0]); }
      keys.forEach((b, i) => { const s = SHAKES[i], on = seen.includes(s); b.hidden = !on; if (on) Object.assign(b.style, { left: `${s.x - 52 * k}px`, width: `${104 * k}px`, top: `${counter - 196 * k}px`, height: `${196 * k + 39 * k}px` }); });
    },
    frame(c, t, dt) {
      since += dt; const calm = quiet.over(dt); if (!STILL && calm && since > STAY) { const i = seen.indexOf(SHAKES[at]); go(SHAKES.indexOf(seen[(i + (small ? 1 : 3)) % seen.length])); }
      c.drawImage(back, 0, 0, W, H); const drinking = since > 0.7; if (drinking && !STILL) level[at] = Math.max(0.3, level[at] - dt * 0.11); level = level.map((v, i) => (i === at || STILL ? v : Math.min(0.94, v + dt * 0.05)));
      const mouths = drink.map((d) => head(c, d, t, drinking ? 0.5 + 0.5 * Math.sin(t * 9 + d.n) : 0)), tops = SHAKES.map((s, i) => (seen.includes(s) ? glass(c, s, i, i === at && since < 1.1 ? Math.sin(since * 26) * 0.045 * (1.1 - since) : 0) : 0));
      // Every straw goes up from a mouth, over the others, and down into the glass.
      drink.forEach((d, n) => {
        const g = ease((since - n * 0.07) / 0.62), from = SHAKES[was], to = SHAKES[at], off = (n - (drink.length - 1) / 2) * (small ? 10 : 11) * k, x1 = lerp(from.x, to.x, g) + off, y1 = lerp(tops[was], tops[at], g) + 26 * k - Math.sin(clamp(g) * Math.PI) * 120 * k, [x0, y0] = mouths[n], up = Math.min(y0, y1) - (90 + Math.abs(x1 - x0) * 0.13 + n * 9) * k, hi = Math.max(14, up);
        const way = Math.tanh((x1 - x0) / (40 * k)), e = x0 + way * 58 * k, path = () => { c.beginPath(); c.moveTo(x0, y0); c.quadraticCurveTo(x0 + way * 52 * k, y0 + 4 * k, e, y0 - 52 * k); c.bezierCurveTo(e + way * 14 * k, hi, x1 - (x1 - x0) * 0.04, hi, x1, y1); }; c.lineCap = 'round'; c.strokeStyle = 'rgba(40,10,30,.18)'; c.lineWidth = 12 * k; path(); c.stroke(); c.strokeStyle = '#fffaf2'; c.lineWidth = 9.5 * k; path(); c.stroke(); c.lineCap = 'butt'; c.strokeStyle = ['#e24a4a', '#2f9a90', '#5b6fe0', '#e7a02d'][n]; c.setLineDash([9 * k, 13 * k]); path(); c.stroke(); c.setLineDash([]);
        if (drinking) { c.strokeStyle = to.hue; c.lineCap = 'round'; c.lineWidth = 6 * k; c.setLineDash([16 * k, 44 * k]); c.lineDashOffset = STILL ? 0 : (t * 170) % (60 * k); path(); c.stroke(); c.setLineDash([]); c.lineDashOffset = 0; }
      });
    },
  };
  return run(scene);
}
