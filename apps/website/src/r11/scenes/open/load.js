// Somebody has carried everything up to the hut on his own back for a long time: servers, cloud infrastructure, AI tools. Three ways to take a piece of it
// off him. When all three are taken he can stand up straight. That is the goal the text names, and the scene says so: it doesn't claim we are there.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { hut } from './hut.js';
import { agent, each, el, guy, put, reach, says, show, stage } from '../why/parts.js';

export const WAYS = ['Happier Cloud', 'The Supporter Pack', 'GitHub Sponsors'];
const LOAD = [['Servers', 124, 60, '#4d6473'], ['Cloud', 104, 52, '#7a6fb5'], ['AI tools', 112, 56, '#c9764f']];
const pack = ([name, w, h, c]) => `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="7" fill="${c}"/><path d="M${w * 0.24} 0v${h}M${w * 0.76} 0v${h}" stroke="#2b2422" stroke-opacity=".35" stroke-width="6"/><rect x="${w * 0.13}" y="${h / 2 - 14}" width="${w * 0.74}" height="28" rx="5" fill="#fffaf0"/><text x="${w / 2}" y="${h / 2 + 6}" text-anchor="middle">${name}</text></svg>`;
const SLOPE = `<path d="M-1200 420L-520 380 260 214q90-20 180-20h760V640H-1200z" class="op-g1"/><path d="M-1200 452L-520 412 270 244q90-20 180-20h750V640H-1200z" class="op-path"/><path d="M-1200 488L-500 446 280 278q90-20 180-20h740V640H-1200z" class="op-g2"/>${each(16, (i) => `<path class="op-rock" transform="translate(${-1150 + i * 150} ${i < 6 ? 480 : 380}) scale(${0.7 + (i % 3) * 0.3})" d="M-26 0q-4-22 14-24 12-12 24 0 20 2 16 24z"/>`)}`;
const HELPERS = [['bot', 'claude'], ['guy', 'priya'], ['guy', { hair: 'short', tint: 0, skin: 3, cloth: '#3e8d8d' }]];

export const html = `<div class="wy op-load">${stage(500, SLOPE, `${el('op-load__hut', 560, 238, hut(), 270)}${el('op-load__w', 0, 0, guy({ hair: 'beanie', tint: 0, skin: 0, cloth: '#5b6b7d', extra: 'beard' }), 80)}${HELPERS.map(([kind, who]) => el('op-load__p', 0, 0, kind === 'guy' ? guy(who) : agent(who), 72)).join('')}${LOAD.map((l) => el('op-load__b', 0, 0, pack(l), l[1])).join('')}${says('op-load__s', 0, 0, 'Oof.')}`)}
  <div class="op-ask" role="group" aria-label="Take a piece off him">${WAYS.map((w) => `<button type="button" aria-pressed="false">${w}</button>`).join('')}</div><p class="wy-say" aria-live="polite">Somebody has to carry it up here.</p></div>`;

const SAYS = ['Somebody has to carry it up here.', 'One piece less.', 'Now it’s a walk.', 'That’s the goal: Happier covers its own costs.'], WORDS = ['Oof.', 'Better.', 'Nice view, by the way.', 'Thank you.'];
export function mount(host) {
  const root = host.querySelector('.op-load'), keys = [...root.querySelectorAll('.op-ask button')], warden = root.querySelector('.op-load__w'), helpers = [...root.querySelectorAll('.op-load__p')], boxes = [...root.querySelectorAll('.op-load__b')], word = root.querySelector('.op-load__s'), line = root.querySelector('.wy-say');
  const taken = [0, 0, 0].map(() => STILL), k = taken.map((v) => (v ? 1 : 0)); let held = false, last = 0, x = 0, now = 0, turn = 0;
  const say = () => { const n = taken.filter(Boolean).length; keys.forEach((b, i) => b.setAttribute('aria-pressed', String(taken[i]))); set(line, SAYS[n]); set(word, WORDS[n]); };
  keys.forEach((b, i) => { b.onclick = () => { held = true; taken[i] = !taken[i]; say(); if (STILL) { k[i] = taken[i] ? 1 : 0; frame(now, 0); } }; }); say();
  /** The path at x: where one stands. */
  const ground = (px) => (px < -520 ? lerp(440, 400, (px + 1200) / 680) : px < 266 ? lerp(400, 232, (px + 520) / 786) : 214);
  function frame(t, dt) {
    now = t; if (!held && !STILL && t - last > 2.6) { last = t; if (turn < 3) taken[turn] = true; else if (turn > 4) taken.fill(false); turn = turn > 4 ? 0 : turn + 1; say(); }
    const half = reach(root), near = half < 420, n = k.reduce((a, v) => a + v, 0), bend = (3 - n) * 9; k.forEach((v, i) => { k[i] = clamp(v + clamp((taken[i] ? 1 : 0) - v, -dt * 2, dt * 2)); });
    x = STILL ? 0.5 : (x + dt * (0.012 + n * 0.006)) % 1; const from = near ? -70 : -250, wx = lerp(from, near ? 40 : 60, 0.5 - 0.5 * Math.cos(x * Math.PI * 2)), wy = ground(wx), s = near ? 0.86 : 1, bob = STILL ? 0 : Math.abs(Math.sin(t * (2.4 + n)));
    put(warden, wx, wy + 4 - bob * 3, { r: bend, s }); let high = 0;
    LOAD.forEach(([, w, h], i) => {
      const hx = wx - (near ? 58 : 118) * (i + 1) - 12, hy = ground(hx) + 4, e = ease(k[i]), lean = (bend * Math.PI) / 180, tall = 62 + high, bx = wx + (Math.sin(lean) * tall - Math.cos(lean) * 62) * s, by = wy - (Math.cos(lean) * tall + Math.sin(lean) * 62) * s + 6; high += h * (1 - e);
      put(helpers[i], lerp(hx - half, hx, e), lerp(ground(hx - half), hy, e) - Math.abs(Math.sin(t * 3 + i)) * 3, { s }); show(helpers[i], clamp(e * 3));
      put(boxes[i], lerp(bx, hx - 2, e), lerp(by, hy - (i ? 136 : 100) * s, e) - Math.sin(e * Math.PI) * 60, { r: lerp(bend, -4 + i * 4, e), s: s * lerp(1, 0.78, e) });
    });
    put(word, wx + 34 + bend * 3.4, wy - 178 * s + bend * 1.6); show(word, 1);
  }
  timeline({ el: root, frame });
}
