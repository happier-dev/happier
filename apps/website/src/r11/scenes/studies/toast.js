// Does toast land on the butter? Somebody has really tried: in 2001 more than 1,000 British children sent toast off plates more than 21,000 times (Robert
// Matthews, The Telegraph, 27 May 2001: 62% face down from a plate, 47% in more than 2,000 falls from above 8 ft; the BBC's Q.E.D. had tossed it in the air
// in 1991, about half). Same toast, three answers, because three things were tried: that is how studies come to disagree. The agents drop a hundred slices
// for each, and the board fills in the shares those people found; it is a replay and says so.
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, stage, tell } from '../agent-communication/parts.js';

const H = 640, TABLE = 300, WHO = ['codex', 'gemini', 'claude', 'opencode', 'antigravity', 'kimi', 'cursor', 'qwen'], AT = [-900, -690, -480, -270, 270, 480, 690, 900], COUNT = 100, EVERY = 0.055, FALL = [0.62, 1.05, 0.8];
const WAYS = [
  ['Off a plate', 62, '<b>62% land on the butter.</b> From a table, toast has just enough time for half a turn.'],
  ['Tossed in the air', 50, '<b>About half.</b> A TV show tossed it, and said the old story was wrong. But who tosses toast?'],
  ['From over 8 feet up', 47, '<b>47%.</b> With that much room, it often gets all the way round. Nobody has breakfast up there.'],
];
/** Which of the hundred land on the butter: exactly as many as were found, well mixed. */
const lands = WAYS.map(([, share]) => Array.from({ length: COUNT }, (_, i) => ((i * 37 + 11) % COUNT) < share));
const BREAD = 'M-25 20v-30q-10-3-8-13t15-11h36q13 1 15 11t-8 13v30q0 5-5 5h-40q-5 0-5-5z', slice = `<g class="ts-i"><path class="ts-sp" d="M-36 4q-8-18 10-26t34-4 30 12 2 30-32 12-44-24z" fill="#f4c84a"/><path d="${BREAD}" fill="#b9733a"/><path d="${BREAD}" transform="scale(.84)" class="ts-f"/></g>`;
const spot = (i) => { const from = AT[i % AT.length]; return [from, from + (hash(i, 2) - 0.5) * 190, 470 + hash(i, 5) * 138, (hash(i, 9) - 0.5) * 64]; };

/** What is going on, on a strip above the picture, as on the other scenes (ways/ways.js). */
const HEAD = ['Does toast really land on the butter? They let it slide off a plate.', 'Does toast really land on the butter? They toss it into the air.', 'Does toast really land on the butter? They drop it from over 8 feet up.'];

export const html = `<div class="ts" data-way="0"><div class="wy-h">${HEAD.map((text, i) => `<p class="s${i}">${text}</p>`).join('')}</div>${stage('ts__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><g fill="var(--tile)">${Array.from({ length: 21 }, (_, i) => `<path d="M${-1000 + i * 96} 0h3v400h-3z"/>`).join('')}${[70, 166, 262].map((y) => `<path d="M-1000 ${y}h2000v3h-2000z"/>`).join('')}</g>
    <path d="M-1000 420h2000v${H - 420}h-2000z" fill="var(--floor)"/><g fill="var(--check)">${Array.from({ length: 3 }, (_, r) => Array.from({ length: 12 }, (_, i) => { const y = 420 + [0, 62, 138][r], h = [62, 76, 82][r], f = (v, yy) => n(v * (1 + (yy - 420) / 420)), x = (i - 6) * 170 + (r % 2) * 85; return `<path d="M${f(x, y)} ${y}h${n(85 * (1 + (y - 420) / 420))}L${f(x + 85, y + h)} ${y + h}H${f(x, y + h)}z"/>`; }).join('')).join('')}</g>
    <g class="ts-t">${WHO.map((w, i) => `<g class="ts-w"><g transform="translate(${AT[i]} ${TABLE + 88})">${figure(w, { legs: false })}</g></g>`).join('')}<path d="M-1000 ${TABLE}h2000v26h-2000z" fill="var(--wood)"/><path d="M-1000 ${TABLE + 26}h2000v92h-2000z" fill="var(--cloth)"/><g fill="var(--cloth-2)">${Array.from({ length: 34 }, (_, i) => `<path d="M${-1000 + i * 60} ${TABLE + 26}h30v92h-30z"/>`).join('')}</g>${AT.map((x) => `<ellipse cx="${x}" cy="${TABLE}" rx="62" ry="11" fill="#fffaf0"/><ellipse cx="${x}" cy="${TABLE - 2}" rx="44" ry="6" fill="#e6ddcc"/>`).join('')}${WHO.map((w, i) => limbs(w, AT[i], TABLE + 88, 'ts-l')).join('')}</g>
    <g class="ts-all">${Array.from({ length: COUNT }, () => `<g opacity="0">${slice}</g>`).join('')}</g>`,
  `<div class="ts-b"><p class="ts-q">On the butter</p><p class="ts-n"><b>62</b>%</p><div class="ts-g" aria-hidden="true">${Array.from({ length: COUNT }, (_, i) => `<i${i < 62 ? ' data-y' : ''}></i>`).join('')}</div></div>`)}
  ${keys('How the toast falls', WAYS.map(([name]) => name), 0)}${line(WAYS.map(([, , say]) => say), 0)}</div>`;

export function mount(host) {
  const el = host.querySelector('.ts'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), all = [...el.querySelector('.ts-all').children], parts = all.map((s) => [s.firstChild, s.querySelector('.ts-sp'), s.querySelector('.ts-f')]), table = el.querySelector('.ts-t'), arms = g('.ts-l').map((x) => x.children), number = el.querySelector('.ts-n b'), cells = g('.ts-g i');
  let way = 0, since = 0, held = false, scene, up = 0; const spots = all.map((_, i) => spot(i));
  const put = (i, by) => { way = i; since = STILL ? 30 : 0; if (by) held = true; el.dataset.way = i; press(ks, i); tell(text, WAYS[i][2], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0);
  const END = COUNT * EVERY + 5.5;
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > END) put((way + 1) % WAYS.length);
    const high = way === 2 ? 1 : 0; up = STILL ? high : up + (high - up) * (1 - Math.exp(-dt * 7)); move(table, `translate(0 ${n(-up * 250)})`);
    let down = 0, done = 0;
    all.forEach((node, i) => {
      const at = since - 0.15 - i * EVERY, [face, splash, front] = parts[i]; if (at < 0) { node.setAttribute('opacity', 0); return; }
      const [x0, x1, y1, tilt] = spots[i], k = clamp(at / FALL[way]), butter = lands[way][i], y0 = TABLE - up * 250, landed = k >= 1;
      const y = way === 1 ? lerp(y0, y1, k) - Math.sin(k * Math.PI) * 210 : lerp(y0, y1, k * k), x = lerp(x0, x1, ease(k)), turns = way === 1 ? 2 : way === 2 ? 1 : 0, spin = landed ? 0 : Math.cos(k * Math.PI * (turns + (butter ? 1 : way === 0 ? 0.28 : 2)));
      node.setAttribute('opacity', 1); move(face, `translate(${n(x)} ${n(y)}) rotate(${n(tilt * k)}) scale(${landed ? 0.92 : 0.86} ${landed ? 0.46 : n(Math.max(0.1, Math.abs(spin)) * 86) / 100})`);
      const shows = landed ? !butter : spin >= 0, fill = shows ? '#f8d45c' : '#dba365'; if (front.at !== fill) { front.at = fill; front.setAttribute('fill', fill); } splash.setAttribute('opacity', landed && butter ? 1 : 0);
      if (landed) { done += 1; if (butter) down += 1; }
    });
    const shown = done ? Math.round((down / done) * 100) : 0; if (number.at !== shown) { number.at = shown; number.textContent = shown; }
    cells.forEach((c, i) => { on(c, 'data-y', i < down); on(c, 'data-n', i >= down && i < done); });
    arms.forEach((pair, i) => { const busy = since < COUNT * EVERY + 0.2, w = busy && !STILL ? Math.max(0, Math.sin((since / (EVERY * 8) - i / 8) * Math.PI * 2)) : 0, lift = way === 1 ? w * 60 : 0; [-1, 1].forEach((s, j) => reach(pair[j], WHO[i], AT[i], TABLE + 88, s, AT[i] + s * (58 - w * 12), TABLE - 8 - lift - w * 10)); });
  } });
}
