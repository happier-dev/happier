// The hut on the pass. Its door has no lock. Whoever comes over the mountain goes in, whether or not anybody ever pays: some cook for themselves, for
// others somebody cooks. The same hut comes back at the end of the page's story (dark.js): the warden is gone, and the door is still open.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { agent, each, el, guy, put, reach, says, show, stage } from '../why/parts.js';

const PEAKS = [[-1130, 96, 330], [-760, 30, 380], [-330, 74, 340], [420, 50, 380], [830, 12, 400], [1160, 92, 320]];
const ridge = (cls, k, y) => `<path class="${cls}" d="M-1200 420V${y}${PEAKS.map(([x, top, w]) => `L${x - w * 0.62 * k} ${y - 20}L${x} ${top + (1 - k) * 120}L${x + w * 0.62 * k} ${y - 26}`).join('')}L1200 ${y}V420z"/>`;
/** Mountains, meadow and path, 440 high; the hut stands on 0, 330. */
export const PASS = `${ridge('op-m1', 1, 268)}${PEAKS.map(([x, y]) => `<path class="op-snow" d="M${x} ${y}l58 62-24-8-18 16-22-14-24 14-26-10z"/>`).join('')}<path class="op-m2" d="M-1200 300q300-60 620-30t620-10 620 10 540-26V640H-1200z"/><path class="op-m3" d="M-1200 340q400-34 760-16t880-8 760 18V640H-1200z"/><path class="op-path" d="M-1200 420q500-30 900-44 190-8 300-46h36q110 40 320 46 400 10 844 40v30q-460-34-860-36-300-4-340-20-60 20-320 26-420 10-880 40z"/>`;
/** The hut, 300 wide. `door` is what is seen through it. */
export const hut = (sign = 'Open') => `<svg viewBox="-20 -40 340 270" width="340" height="270"><g class="op-smoke"><path d="M232 14q-12-16 0-32t0-32M246 14q-12-16 0-32t0-32"/></g><path d="M226 20h28v50h-28z" fill="#8f8a90"/><path d="M20 226V126L150 44l130 82v100z" fill="#b67a4a"/><circle cx="150" cy="80" r="11" fill="#5b4038"/>${each(5, (i) => `<path d="M20 ${138 + i * 18}h260" stroke="#96613a" stroke-width="3"/>`)}<path d="M20 196h260v30H20z" fill="#a39d98"/><path d="M20 210h260M60 196v14M120 196v14M200 196v14M250 196v14M40 210v16M100 210v16M170 210v16M230 210v16" stroke="#857f7b" stroke-width="2.500"/>
  <path d="M-10 126L150 32 310 126 296 142 150 58 4 142z" fill="#5b4038"/><path d="M4 142L150 58l146 84-14-1-132-74L18 141z" fill="#7a564a"/><path class="op-win" d="M44 146h52v38H44zM206 146h52v38h-52z"/><path d="M44 146h52v38H44zM206 146h52v38h-52zM70 146v38M232 146v38" fill="none" stroke="#fff4e2" stroke-width="5"/><path d="M38 186h64v10H38zM200 186h64v10h-64z" fill="#8a5a34"/><g>${[[48, '#d8574b'], [60, '#f0b23c'], [74, '#d8574b'], [88, '#f28fb0'], [210, '#f0b23c'], [224, '#d8574b'], [238, '#f28fb0'], [252, '#f0b23c']].map(([x, c]) => `<circle cx="${x}" cy="184" r="6" fill="${c}"/>`).join('')}</g>
  <path d="M120 140h60v86h-60z" fill="#5b4038"/><path class="op-in" d="M126 146h48v80h-48z"/><path d="M126 146l-34 8v78l34-6z" fill="#c98f52"/><path d="M118 158l-18 4v26l18-3zM118 196l-18 3v22l18-3z" fill="none" stroke="#96613a" stroke-width="3"/><path d="M118 100h64v24h-64z" fill="#fff4e2"/><text x="150" y="118" text-anchor="middle">${sign}</text></svg>`;
const BENCH = '<svg viewBox="0 0 120 40" width="120" height="40"><path d="M4 8h112v9H4z" fill="#8a5a34"/><path d="M18 17v22M102 17v22" stroke="#6b4331" stroke-width="8" stroke-linecap="round"/></svg>';
const MARMOT = '<svg viewBox="0 0 60 70" width="46" height="54"><path d="M10 70q-6-44 12-50 0-18 14-18 14 2 13 18 12 12 7 50z" fill="#a9794a"/><path d="M20 70q-2-30 12-30t12 30z" fill="#d9b081"/><circle cx="29" cy="17" r="2.600" fill="#2a1f1a"/><circle cx="42" cy="17" r="2.600" fill="#2a1f1a"/><ellipse cx="36" cy="24" rx="4" ry="3" fill="#5b3a24"/><path d="M33 28h3v5h-3zM36.500 28h3v5h-3z" fill="#fff"/></svg>';
/** Who is on the way, and from which side. They keep coming. */
const WALKERS = [['guy', 'ana', -1], ['bot', 'claude', 1], ['guy', { hair: 'bald', tint: 5, skin: 2, cloth: '#b58a35', extra: 'beard' }, 1], ['bot', 'opencode', -1], ['guy', 'priya', -1], ['bot', 'codex', 1], ['guy', { hair: 'bun', tint: 5, skin: 0, cloth: '#4f7fae', extra: 'glasses' }, 1], ['bot', 'antigravity', -1]];

export const html = `<div class="wy op-hut">${stage(440, PASS, `${el('op-hut__h', 0, 340, hut(), 340)}${el('', -226, 352, BENCH, 120)}${el('op-hut__s1', -252, 330, guy('jules').replace('viewBox="0 0 120 240"', 'viewBox="0 0 120 150"'), 62)}${el('op-hut__s2', -200, 336, agent('kimi').replace('viewBox="0 0 100 146"', 'viewBox="0 0 100 124"'), 58)}
  ${el('op-hut__m', 300, 348, MARMOT, 46)}${says('op-hut__w', 300, 288, 'Fweet!')}${WALKERS.map(([kind, who]) => el('op-hut__p', 0, 370, kind === 'guy' ? guy(who) : agent(who), kind === 'guy' ? 66 : 64)).join('')}${el('op-hut__y', -70, 384, guy('maya', { arm: 'up' }), 74)}${says('op-hut__b1', -70, 224, 'Where’s the lock?')}${says('op-hut__b2', 118, 236, 'There isn’t one.')}${el('op-hut__k', 44, 376, agent('muse', { up: true }), 66)}`)}
  <button type="button" class="wy-go">Try the lock</button></div>`;

const WALK = 9;
export function mount(host) {
  const root = host.querySelector('.op-hut'), q = (s) => root.querySelector(s), all = [...root.querySelectorAll('.op-hut__p')], you = q('.op-hut__y'), warden = q('.op-hut__k'), marmot = q('.op-hut__m'), whistle = q('.op-hut__w'), b1 = q('.op-hut__b1'), b2 = q('.op-hut__b2'); let asked = STILL ? -3 : -99, now = 0;
  const frame = (t) => {
    now = t; const half = Math.min(reach(root), 1150), a = t - asked;
    all.forEach((node, i) => {
      const side = WALKERS[i][2], u = STILL ? 0.12 + (i % 4) * 0.2 : ((t + i * 2.35 + 3.4) % (WALK * 1.9)) / WALK, k = clamp(u), near = ease((k - 0.9) / 0.1), x = side * lerp(half + 60, 16, k), y = 384 - (1 - Math.abs(x) / (half + 60)) * 24 + Math.sin(k * 60) * 1.6;
      put(node, x, y, { s: 1 - near * 0.3, r: Math.sin(k * 60) * 1.4 }); show(node, u > 1 || (a >= 0 && a < 5 && Math.abs(x) < 150) ? 0 : 1 - near);
    });
    // Somebody looks for the lock.
    const on = STILL || (a >= 0 && a < 5.2) ? 1 : 0; show(you, on); show(warden, STILL || (a > 1.3 && a < 5.2) ? 1 : 0); show(b1, on && (STILL || a < 2) && !STILL ? 1 : 0); show(b2, STILL || (a > 1.9 && a < 5) ? 1 : 0); put(you, -52, 384, { r: on && a < 1.4 ? Math.sin(t * 22) * 1.5 : 0 });
    const m = t % 11, up = STILL ? 1 : ease((m - 6) / 0.25) * (1 - ease((m - 8.6) / 0.25)); put(marmot, half < 330 ? 196 : 300, 350, { sy: Math.max(0.01, up) }); show(whistle, !STILL && m > 6.5 && m < 8.2 && half > 330 ? 1 : 0);
  };
  timeline({ el: root, frame }); q('.wy-go').onclick = () => { if (now - asked > 5 || asked < 0) asked = now; };
  if (!STILL) setTimeout(() => { if (asked < 0) asked = now; }, 2600);
}
