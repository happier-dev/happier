// A floor of a hundred tiles, and four agents who paint it. Whoever just begins at the door ends up in the corner. With a plan they begin at the window and
// come out at the door. Every tile is a task: that is how the plan's picture looks in the app, too.
import { STILL, clamp, lerp, press, set, timeline } from '../scene.js';
import { agent, each, el, says, show, stage } from './parts.js';

const COLS = 20, ROWS = 5, TW = 42, TH = 27, X = -COLS * TW / 2, Y = 170, HAND = ['claude', 'codex', 'antigravity', 'opencode', 'cursor'];
const PAW = (x, y, r) => `<g class="wy-paw" transform="translate(${x} ${y}) rotate(${r}) scale(.8)"><ellipse rx="6" ry="5"/><circle cx="-6" cy="-7" r="2.600"/><circle cy="-9.500" r="2.600"/><circle cx="6" cy="-7" r="2.600"/></g>`;
const FLOOR = `<path d="M-1200 0h2400v${Y - 8}h-2400z" class="wy-wall3"/><path d="M-1200 ${Y - 18}h2400v10h-2400z" fill="#fffaf0"/><path d="M-1200 ${Y - 8}h2400v220h-2400z" class="wy-bare"/>${[[-880, 1], [-230, 0], [130, 1], [800, 0]].map(([x]) => `<g transform="translate(${x} 0)"><path d="M-64 14h128v106H-64z" fill="#fffaf0"/><path d="M-54 24h48v86h-48zM6 24h48v86H6z" fill="#a9d3e0"/></g>`).join('')}`;
const door = `<g class="wy-dr2"><path d="M-46 0h92v${Y - 8}h-92z" fill="#fffaf0"/><path d="M-36 12h72v${Y - 20}h-72z" fill="#e2513f"/><circle cx="24" cy="${Y - 78}" r="5" fill="#f0c24b"/></g>`;

export const html = `<div class="wy wy-tiles">${stage(330, `${FLOOR}${door}${each(COLS * ROWS, (i) => `<path class="wy-tile" d="M${X + (i % COLS) * TW + 1.5} ${Y + Math.floor(i / COLS) * TH + 1.5}h${TW - 3}v${TH - 3}h-${TW - 3}z"/>`)}${each(11, (i) => PAW(-300 + i * 52, 236 + Math.sin(i * 1.3) * 18, 80 + Math.cos(i * 1.3) * 24))}`, `${HAND.map((id, i) => el('wy-tiles__a', -300 + i * 130, 250, `${agent(id, { up: true, hat: '' })}<i></i>`, 66)).join('')}${says('wy-tiles__b', 0, 0, 'Oh.')}`)}
  <div class="wy-keys" role="group" aria-label="How they paint the floor"><button type="button" aria-pressed="false">Just begin</button><button type="button" aria-pressed="true">With a plan</button></div><p class="wy-say" aria-live="polite">A hundred of a hundred. Begun at the window, finished at the door.</p></div>`;
const PAINT = 3.4;
export function mount(host) {
  const root = host.querySelector('.wy-tiles'), tiles = [...root.querySelectorAll('.wy-tile')], folk = [...root.querySelectorAll('.wy-tiles__a')], paws = [...root.querySelectorAll('.wy-paw')], doorG = root.querySelector('.wy-dr2'), b = root.querySelector('.wy-tiles__b'), line = root.querySelector('.wy-say'), keys = [...root.querySelectorAll('.wy-keys button')];
  let mode = STILL ? 1 : 0, t0 = 0, now = 0, held = false, cols = COLS, width = 0;
  const frame = (t) => {
    now = t; if (innerWidth !== width) { width = innerWidth; cols = width < 820 ? 10 : COLS; tiles.forEach((p, i) => { const c = i % COLS; p.style.display = Math.abs(c - (COLS - 1) / 2) < cols / 2 ? '' : 'none'; }); }
    let u = STILL ? PAINT + 3 : t - t0; if (u > PAINT + (mode ? 4.4 : 3)) { if (!held) mode = 1 - mode; t0 = t; u = 0; } press(keys, mode); const first = (COLS - cols) / 2, left = X + first * TW, end = left + cols * TW, dx = end + 62; doorG.setAttribute('transform', `translate(${Math.min(dx, width < 820 ? 184 : dx)} 0)`);
    const k = clamp(u / PAINT) * (mode ? cols : cols - 1.4), at = mode ? left + k * TW : end - k * TW, done = u >= PAINT; let n = 0;
    tiles.forEach((p, i) => { const c = (i % COLS) - first, r = Math.floor(i / COLS), when = (mode ? c : cols - 1 - c) + ((r * 3) % 5) * 0.16 + 0.35, on = when < k; if (on && c >= 0 && c < cols) n++; p.classList.toggle('on', on); p.classList.toggle('now', !on && when < k + 0.7); });
    folk.forEach((f, i) => { const tight = mode ? 0 : clamp((u - PAINT) * 3), out = mode ? clamp((u - PAINT - i * 0.12) * 1.6) : 0, y = lerp(Y + 24 + i * TH, Y + 34 + i * 20, tight), x = lerp(at + (mode ? 22 : -22) + (i % 2) * (mode ? 40 : -40), mode ? end + 62 : left + 10 + i * 13, mode ? out : tight); f.style.transform = `translate(${x.toFixed(1)}px, ${(lerp(y, Y + 6, out) - (done ? 0 : Math.abs(Math.sin(t * 9 + i)) * 4)).toFixed(1)}px) translate(-50%, -100%) rotate(${(done && !mode ? Math.sin(t * 7 + i) * 2 : Math.sin(t * 9 + i * 1.4) * 3).toFixed(1)}deg) scale(${(1 - out * 0.12).toFixed(2)})`; f.style.zIndex = 10 + i; f.style.opacity = 1 - clamp((out - 0.8) * 5); });
    paws.forEach((p, i) => { const x = -300 + i * 52; p.style.opacity = mode && u > PAINT + 1.3 + i * 0.12 && x > left && x < end ? 1 : 0; });
    set(b, 'Oh.'); b.style.transform = `translate(${left + 36}px, ${Y - 62}px) translate(-50%, -100%)`; show(b, !mode && done ? 1 : 0);
    set(line, !done ? `${Math.round((n / (cols * ROWS)) * 100)} of a hundred tiles.` : mode ? (u > PAINT + 2 ? 'Finished at the door. The cat has seen it already.' : 'Begun at the window, finished at the door.') : 'They began at the door.');
  };
  keys.forEach((x, i) => { x.onclick = () => { held = true; mode = i; t0 = now; frame(now); }; }); timeline({ el: root, frame });
}
