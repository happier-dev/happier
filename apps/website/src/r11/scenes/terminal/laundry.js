// A laundrette from one edge of the screen to the other. Every washing machine is a shell with something running in it, and its display
// says what. Maya shuts her laptop and walks out, the light goes off, and the drums go on turning. When she is back, every display has
// simply gone on.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, run, set, isDark } from '../scene.js';
import { person } from '../teams/people.js';
import { box, disc, line, oval, poly, words } from '../software-factory/parts.js';

const SAY = { in: '<b>Eight shells are running.</b> Maya is about to leave.', out: '<b>Nobody is looking.</b> All eight go on.', back: '<b>Back again.</b> Every one is on the line it got to.' };
/** What each machine runs, and what its display says after `n` seconds. */
const LOADS = [['cargo build', (n) => `Compiling ${Math.min(312, 118 + Math.floor(n * 6))}/312`], ['tail -f access.log', (n) => `${(20418 + Math.floor(n * 11)).toLocaleString('en-US')} lines`], ['pnpm dev', (n) => `:5173  hmr ×${14 + Math.floor(n / 1.6)}`], ['pnpm test --watch', (n) => `✓ ${32 + Math.floor(n / 1.2)} passed`], ['restic backup ~', (n) => `${Math.min(100, 41 + Math.floor(n * 1.5))}%  photos`], ['docker compose up', (n) => `4 up  ${12 + Math.floor(n)} min`], ['python train.py', (n) => `epoch ${7 + Math.floor(n / 2.4)}/40`], ['journalctl -f', (n) => `${388 + Math.floor(n * 3)} requests`]];
const WASH = ['#e5794e', '#5b82f2', '#f4b942', '#2fa394', '#c05f8a', '#fffaf0', '#8d6bd1'];
export const html = `<div class="tl"><canvas aria-hidden="true"></canvas><p class="ed-ghosted">Washing machines, each with a display: ${LOADS.map(([cmd]) => cmd).join(', ')}.</p><button type="button" class="tm-go ed-reserve"><span>Walk out</span>${reserveHTML(['Walk out', 'Come back'])}</button><p class="tm-say ed-reserve"><span aria-live="polite">${SAY.in}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

const picture = (svg, w, h) => { const im = new Image(); im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('<svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"`))}`; return im.decode().then(() => im, () => im); };

export function mount(host) {
  const el = host.querySelector('.tl'), canvas = el.querySelector('canvas'), go = el.querySelector('button'), label = go.firstElementChild, text = el.querySelector('.tm-say > span');
  const mono = getComputedStyle(el).getPropertyValue('--mono') || 'monospace';
  let W, H, k, maya, floor, machines = [], home, now = 0, state = 'in', since = 0, hold = 1.3, x = 0, away = 0;
  const say = (s) => { state = s; since = 0; text.innerHTML = SAY[s]; set(label, s === 'out' ? 'Come back' : 'Walk out'); };
  go.onclick = () => { hold = 12; say(state === 'out' ? 'back' : 'out'); if (STILL) { away = state === 'out' ? 1 : 0; x = away ? W + 200 : home; } scene.redraw(); };
  function washer(c, m, i) {
    const w = 176 * k, h = 268 * k, shake = STILL ? 0 : Math.sin(now * 31 + i * 2) * 0.7 * (0.5 + 0.5 * Math.sin(now * 0.9 + i * 1.7)), left = m - w / 2 + shake, top = floor - h, [cmd, says] = LOADS[(i + 800) % LOADS.length];
    box(c, left + 6 * k, floor - 6 * k, w - 12 * k, 14 * k, '#3a2530', 3); box(c, left, top, w, h, '#fffaf2', 12 * k); box(c, left, floor - 26 * k, w, 26 * k, '#e6dccd', [0, 0, 12 * k, 12 * k]);
    // The display is a small terminal.
    box(c, left + 10 * k, top + 11 * k, w - 20 * k, 62 * k, '#17181d', 7 * k); for (let d = 0; d < 3; d++) disc(c, left + (20 + d * 8) * k, top + 20 * k, 2.3 * k, ['#ff5f57', '#febc2e', '#28c840'][d]);
    const type = { align: 'left', weight: 500, font: mono }, size = 11.6 * k; words(c, '$', left + 18 * k, top + 38 * k, size, '#5fd57f', type); words(c, cmd, left + 31 * k, top + 38 * k, size, '#f1eee8', type); words(c, says(now), left + 18 * k, top + 57 * k, size, '#a8d8b6', type);
    // The drum: water, and what is in it tumbles.
    const cx = left + w / 2, cy = top + 158 * k, r = 58 * k, turn = STILL ? i : now * (2.1 + hash(i) * 1.2) * (i % 2 ? 1 : -1) + i; disc(c, cx, cy, r + 13 * k, '#c3c9d4'); disc(c, cx, cy, r + 8 * k, '#8f97a8'); c.save(); c.beginPath(); c.arc(cx, cy, r, 0, TAU); c.clip(); disc(c, cx, cy, r, '#24364f'); c.fillStyle = '#5da6d8'; c.beginPath(); c.moveTo(cx - r, cy + r); for (let q = 0; q <= 10; q++) c.lineTo(cx - r + (q / 10) * 2 * r, cy + 12 * k + Math.sin(now * 5 + q * 0.9 + i) * 3.4 * k); c.lineTo(cx + r, cy + r); c.fill();
    for (let q = 0; q < 5; q++) { const a = turn + (q / 5) * TAU, d = r * (0.42 + 0.22 * hash(i, q)), px = cx + Math.cos(a) * d, py = cy + Math.sin(a) * d; c.save(); c.translate(px, py); c.rotate(a * 1.7 + q); const hue = WASH[(i * 3 + q + 700) % WASH.length]; box(c, -15 * k, -10 * k, 30 * k, 24 * k, hue, 6 * k); poly(c, [[-15 * k, -9 * k], [-25 * k, 1 * k], [-17 * k, 6 * k], [-10 * k, -2 * k]], hue); poly(c, [[15 * k, -9 * k], [25 * k, 1 * k], [17 * k, 6 * k], [10 * k, -2 * k]], hue); c.restore(); }
    c.globalAlpha = 0.16; oval(c, cx - r * 0.35, cy - r * 0.42, r * 0.36, r * 0.2, '#fff'); c.globalAlpha = 1; c.restore(); box(c, cx + r + 5 * k, cy - 11 * k, 9 * k, 22 * k, '#6d7486', 4 * k); disc(c, left + w - 20 * k, top + 87 * k, 4 * k, '#37c978');
  }
  const scene = {
    el, canvas, still: 2, threshold: 0.25,
    async layout(w, h, phone, dpr) { W = w; H = h; k = phone ? 0.86 : clamp(w / 1700, 0.86, 1.06); floor = H - 62 * k; maya ??= await picture(person('maya', { full: true }), 240 * dpr, 480 * dpr); const step = 196 * k, n = Math.ceil(W / step / 2) + 1; machines = []; for (let i = -n; i <= n; i++) machines.push(W / 2 + i * step); home = phone ? W * 0.5 : W / 2 + step * 1.5; x = away ? W + 200 : home; },
    frame(c, t, dt) {
      now += dt; since += dt; const speed = 640 * k * dt;
      if (!STILL) { if (state === 'out') { x = Math.min(W + 160, x + speed); if (since > 4.4 + hold) { hold = 0; say('back'); } } else if (state === 'back') { x = Math.max(home, x - speed); if (since > 4.2 + hold) { hold = 0; say('out'); } } else if (since > hold) { hold = 0; say('out'); } away = clamp(away + (state === 'out' && x > W * 0.86 ? dt : -dt) * 2.4); }
      // The wall, its clock and a floor of black and white tiles.
      const night = isDark(), wall = floor - 40 * k; c.fillStyle = night ? 'rgba(255,200,190,.055)' : 'rgba(120,40,40,.10)'; for (let y = 0; y < wall; y += 46 * k) c.fillRect(0, y, W, 2); for (let y = 0, r = 0; y < wall; y += 46 * k, r++) for (let q = (r % 2) * 46 * k + ((W / 2) % (92 * k)) - 92 * k; q < W; q += 92 * k) c.fillRect(q, y, 2, 46 * k);
      box(c, 0, 0, W, 10 * k, '#8d3f38'); const sx0 = W / 2 - 1.5 * 196 * k; line(c, [[sx0 - 60 * k, 8 * k], [sx0 - 60 * k, 26 * k]], '#8d3f38', 2); line(c, [[sx0 + 60 * k, 8 * k], [sx0 + 60 * k, 26 * k]], '#8d3f38', 2); box(c, sx0 - 86 * k, 24 * k, 172 * k, 42 * k, '#3a1a24', 10 * k); words(c, 'open all night', sx0, 45.5 * k, 19 * k, '#ffd66e');
      const tile = 54 * k; for (let r = 0; r < 3; r++) for (let q = -2; q < W / tile + 3; q++) { const y0 = wall + r * 34 * k, y1 = y0 + 34 * k, sx = (y) => 1 + (y - wall) / (260 * k), fx = (q0, y) => W / 2 + (q0 * tile - W / 2) * sx(y); poly(c, [[fx(q, y0), y0], [fx(q + 1, y0), y0], [fx(q + 1, y1), y1], [fx(q, y1), y1]], (q + r) % 2 ? (night ? '#1c1019' : '#33222c') : night ? '#8d7580' : '#fff3e6'); }
      machines.forEach((m, i) => washer(c, m, i - (machines.length - 1) / 2));
      // Light off, and only the displays and lamps are left.
      const dim = ease(away); if (dim > 0) { c.fillStyle = `rgba(24,16,54,${0.62 * dim})`; c.fillRect(0, 0, W, H); machines.forEach((m, i) => { const w = 176 * k, left = m - w / 2, top = floor - 268 * k, [cmd, says] = LOADS[(i - (machines.length - 1) / 2 + 800) % LOADS.length], type = { align: 'left', weight: 500, font: mono }; c.globalAlpha = dim; words(c, `$ ${cmd}`, left + 18 * k, top + 38 * k, 11.6 * k, '#8ff3ac', type); words(c, says(now), left + 18 * k, top + 57 * k, 11.6 * k, '#8ff3ac', type); disc(c, left + w - 20 * k, top + 87 * k, 4 * k, '#5dffa0'); c.globalAlpha = 0.2 * dim; disc(c, left + w - 20 * k, top + 87 * k, 12 * k, '#5dffa0'); c.globalAlpha = 1; }); }
      if (x < W + 120) { const walk = STILL || x === home ? 0 : Math.sin(now * 13), hh = 236 * k, y = floor + 34 * k; oval(c, x, y, 40 * k, 7 * k, 'rgba(20,10,20,.3)'); c.save(); c.translate(x, y); if (state === 'back' && x > home) c.scale(-1, 1); c.rotate(walk * 0.045); c.drawImage(maya, -hh / 4, -hh + Math.abs(walk) * -4 * k, hh / 2, hh); box(c, 10 * k, -hh * 0.47, 42 * k, 29 * k, '#c9ced8', 3 * k); disc(c, 31 * k, -hh * 0.47 + 14 * k, 4 * k, '#8f97a8'); disc(c, 34 * k, -hh * 0.36, 6.6 * k, '#e0a87e'); c.restore(); }
    },
  };
  return run(scene);
}
