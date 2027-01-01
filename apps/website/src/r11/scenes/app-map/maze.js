// A maze of hedges from above, with an ice cream van in the middle. Without the map, four agents run into every dead end. With it they walk straight in,
// because somebody has been there before and wrote the way down; and they know what they see when they have arrived.
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { figure, keys, line, look, move, n, on, says, stage, tell } from './parts.js';

const C = 18, R = 5, S = 112, X0 = -1008, Y0 = 26, H = R * S + 52, GOAL = [11, 2], START = [0, 2];
/** The maze: carved once, the same on every visit. A cell knows which of its four sides are open: right, down, left, up. */
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const OPEN = (() => { const open = Array.from({ length: C * R }, () => [0, 0, 0, 0]), seen = new Set([0 + 2 * C]), stack = [START]; let k = 1; while (stack.length) { const [x, y] = stack.at(-1), ways = DIRS.map(([dx, dy], d) => [x + dx, y + dy, d]).filter(([a, b]) => a >= 0 && b >= 0 && a < C && b < R && !seen.has(a + b * C)); if (!ways.length) { stack.pop(); continue; } const w = ways[Math.floor(hash(k += 1, 4) * ways.length)]; open[x + y * C][w[2]] = 1; open[w[0] + w[1] * C][(w[2] + 2) % 4] = 1; seen.add(w[0] + w[1] * C); stack.push([w[0], w[1]]); } return open; })();
const at = ([x, y]) => [X0 + (x + 0.5) * S, Y0 + (y + 0.5) * S];
const next = ([x, y]) => DIRS.map(([dx, dy], d) => OPEN[x + y * C][d] && [x + dx, y + dy]).filter(Boolean);
const ROUTE = (() => { const from = new Map([[START.join(), null]]), q = [START]; while (q.length) { const c = q.shift(); if (c.join() === GOAL.join()) break; for (const m of next(c)) if (!from.has(m.join())) { from.set(m.join(), c); q.push(m); } } const out = []; for (let c = GOAL; c; c = from.get(c.join())) out.unshift(c); return out; })();
/** How somebody searches who has no map: in at every opening, back out of every dead end. */
const search = (seed) => { const seen = new Set([START.join()]), out = [START], stack = [START]; let k = seed * 31; while (stack.length && out.length < 260) { const c = stack.at(-1), ways = next(c).filter((m) => !seen.has(m.join()) && m.join() !== GOAL.join()); if (!ways.length) { stack.pop(); if (stack.length) out.push(stack.at(-1)); continue; } const w = ways[Math.floor(hash(k += 1, seed) * ways.length)]; seen.add(w.join()); stack.push(w); out.push(w); } return out; };
const WHO = ['claude', 'codex', 'antigravity', 'opencode'], LOST = WHO.map((_, i) => search(i + 3));
const walls = () => { let d = ''; for (let y = 0; y < R; y += 1) for (let x = 0; x < C; x += 1) { const o = OPEN[x + y * C], px = X0 + x * S, py = Y0 + y * S; if (!o[0] && x < C - 1) d += `M${px + S} ${py}v${S}`; if (!o[1] && y < R - 1) d += `M${px} ${py + S}h${S}`; } return `${d}M${X0} ${Y0}h${C * S}M${X0} ${Y0 + R * S}h${C * S}M${X0 + C * S} ${Y0}v${R * S}M${X0} ${Y0}v${2 * S}M${X0} ${Y0 + 3 * S}v${2 * S}`; };
const W = walls(), way = `M${X0 - 20} ${at(START)[1]}L${ROUTE.map((c) => at(c).join(' ')).join('L')}`;
const VAN = '<g><ellipse cy="26" rx="44" ry="10" fill="#000" opacity=".2"/><path d="M-36-6h72v28h-72z" fill="#fff"/><path d="M-36 6h72v16h-72z" fill="#f28bb0"/><path d="M-42-14h84l-8 14h-68z" fill="#5fb7c4"/><path d="M-28-14l-4 14h16l2-14zM0-14v14h16l-4-14z" fill="#fff"/><path d="M0-14v-26" stroke="#b98848" stroke-width="5"/><circle cy="-50" r="15" fill="#ffd6e4"/><circle cx="-10" cy="-42" r="11" fill="#f6b04a"/><circle cx="11" cy="-42" r="11" fill="#8d5e34"/></g>';
const CONE = '<g class="mz-ice"><path d="M-8 0h16L0 24z" fill="#d9a45c"/><circle cy="-6" r="11" fill="#ffd6e4"/></g>';
const SAYS = ['<b>Each of them looks for the way in, again.</b> They all get there some time. It takes long, and the next one begins from nothing.', '<b>One has been here before.</b> The way in is written down, and so is what you see when it works. Everybody else starts there.'];

export const html = `<div class="mz" data-at="1">${stage('mz__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--sand)"/><path class="mz-way" d="${way}" fill="none" stroke="#fff" stroke-width="16" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="1 30"/><path d="${W}" transform="translate(0 8)" fill="none" stroke="#000" stroke-opacity=".16" stroke-width="38" stroke-linecap="round" stroke-linejoin="round"/><path d="${W}" fill="none" stroke="var(--hedge)" stroke-width="38" stroke-linecap="round" stroke-linejoin="round"/><path d="${W}" fill="none" stroke="var(--top)" stroke-width="17" stroke-dasharray="3 26" stroke-linecap="round"/>
    <g transform="translate(${at(GOAL)[0]} ${at(GOAL)[1] - 2}) scale(1.1)">${VAN}</g>${WHO.map((w) => `<g class="mz-a"><g transform="translate(0 38) scale(.44)">${figure(w)}</g>${CONE}</g>`).join('')}`,
  `${says('Here again.', 0, 0, 'mz-q')}${says('Was that left?', 0, 0, 'mz-q')}${says('Strawberry, please.', 0, 0, 'mz-q')}`)}
  ${keys('The maze', ['Without the map', 'With the map'], 1)}${line(SAYS, 1)}</div>`;

export function mount(host) {
  const el = host.querySelector('.mz'), g = (q) => [...el.querySelectorAll(q)], ks = g('.am-k button'), text = el.querySelector('.am-l > span'), who = g('.mz-a'), qs = g('.mz-q'), st = el.querySelector('.am-s'); let at_ = 1, since = 0, held = false, scene;
  const put = (i, by) => { at_ = i; since = STILL ? 60 : 0; if (by) held = true; el.dataset.at = i; press(ks, i); tell(text, SAYS[i], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(STILL ? 1 : 0); if (!STILL) since = 1.2;
  /** Where somebody is after `d` cells of a way. */
  const along = (path, d) => { const k = clamp(d, 0, path.length - 1), i = Math.floor(k), a = at(path[i]), b = at(path[Math.min(path.length - 1, i + 1)]), u = k - i; return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]; };
  scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [5.6, 1e9][at_]) put(1);
    const speed = Math.max(7, ROUTE.length / 3.2), end = ROUTE.length - 1; let cam = [0, 0];
    who.forEach((node, i) => {
      const d = at_ ? since * speed - i * 1.1 : since * 6.4 - i, stop = at_ ? end - [0.8, 1.45, 2.1, 2.75][i] : 1e9, there = at_ === 1 && d >= stop, [x, y] = along(at_ ? ROUTE : LOST[i], Math.min(d, stop)); if (i === (at_ ? 0 : 1)) cam = [x, y];
      move(node, `translate(${n(x)} ${n(y - (there || STILL ? (there && !STILL ? Math.abs(Math.sin(t * 5 + i)) * 7 : 0) : Math.abs(Math.sin(t * 15 + i)) * 5))})`); const ice = node.lastChild; move(ice, `translate(29 ${there ? -16 : 0}) scale(${there ? 1.15 : 0})`); node.style.opacity = d < 0 ? 0 : 1;
      const q = i === 1 ? 0 : i === 2 ? 1 : i === 0 ? 2 : -1; if (q >= 0) { qs[q].style.setProperty('--x', n(x)); qs[q].style.setProperty('--y', n(y - 48)); on(qs[q], 'data-on', q === 2 ? there : at_ === 0 && since > (q ? 3.6 : 2) && since < (q ? 5.4 : 3.6)); }
    });
    look(st, cam[0]);
  } });
}
export const LENGTH = ROUTE.length;
