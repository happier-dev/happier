// A tandem for everybody, a bicycle each, or each in a pen of its own. On the tandem one brakes and all of them feel it. How agents share a folder, get a
// worktree each or a sandbox each is the same choice. The wardrobe goes by van: heavy commands run on another computer.
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { agent, each, el, says, show, stage } from './parts.js';

const G = 268, WHO = ['claude', 'codex', 'antigravity', 'opencode', 'cursor'], GAP = 92, X = (i) => (i - 2) * GAP, INK = '#23222a';
const wheel = (x, cls = '') => `<g class="wy-whl ${cls}" transform="translate(${x} 0)"><g class="wy-spin"><circle r="21" fill="none" stroke="${INK}" stroke-width="5"/><path d="M-20 0h40M0-20v40" stroke="${INK}" stroke-width="2"/></g></g>`;
const one = (i, c) => `<g class="wy-bk" data-i="${i}"><g>${wheel(-30)}${wheel(30)}<path d="M-30 0L-12-36H20L30 0M-12-36L4 0H-30M4 0L20-36M20-36l-4-14h12" fill="none" stroke="${c}" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/><path d="M-22-40h20" stroke="${INK}" stroke-width="7" stroke-linecap="round"/></g></g>`;
const LONG = `<g class="wy-tan"><path d="M${X(0) - 30} 0L${X(0) - 14}-38H${X(4) + 20}L${X(4) + 34} 0M${X(0) - 14}-38L${X(0) + 6} 0H${X(4) + 6}L${X(4) + 20}-38l-4-14h12" fill="none" stroke="#e2513f" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>${each(5, (i) => `<path d="M${X(i) - 24}-42h20" stroke="${INK}" stroke-width="7" stroke-linecap="round"/>${i ? `<path d="M${X(i) - 14}-38L${X(i) - 40} 0M${X(i) - 46}-38v-16h12" fill="none" stroke="#e2513f" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>` : ''}`)}${wheel(X(0) - 30)}${wheel(X(4) + 34)}</g>`;
const PENS = `<g class="wy-pens">${each(6, (i) => `<path d="M${X(i) - GAP / 2} ${G + 8}v-62" stroke="#fffaf0" stroke-width="7" stroke-linecap="round"/>`)}<path d="M${X(0) - GAP / 2} ${G - 38}h${GAP * 5}M${X(0) - GAP / 2} ${G - 14}h${GAP * 5}" stroke="#fffaf0" stroke-width="6"/></g>`;
const VAN = `<g class="wy-van"><path d="M-110 0v-96q0-8 8-8H36V0z" fill="#4a7fd6"/><path d="M36 0v-78h36q8 0 12 8l22 34q4 6 4 12V0z" fill="#3a65ad"/><path d="M48-66h24l16 28H48z" fill="#cfe8f2"/><path d="M-70-178h84v74h-84z" fill="#8a5a34"/><path d="M-28-178v74" stroke="#6b4331" stroke-width="4"/><circle cx="-36" cy="-140" r="4" fill="#f0c24b"/><circle cx="-20" cy="-140" r="4" fill="#f0c24b"/><path d="M-84-104q56-90 112 0" fill="none" stroke="#f0c24b" stroke-width="5"/><circle cx="-66" r="19" fill="${INK}"/><circle cx="64" r="19" fill="${INK}"/><circle cx="-66" r="8" fill="#d9dde5"/><circle cx="64" r="8" fill="#d9dde5"/></g>`;
const tree = (i) => { const x = i * 200 + ((i * 53) % 60), s = 0.8 + ((i * 7) % 5) * 0.12; return `<g transform="translate(${x} ${G - 62}) scale(${s.toFixed(2)})"><path d="M-7 0v-46H7V0z" fill="#6b4331"/><path d="M0-140q44 6 40 52-4 48-40 48t-40-48q-4-46 40-52z" class="wy-g${i % 2 ? 2 : 3}"/></g>`; };

export const html = `<div class="wy wy-bikes" data-m="0">${stage(356, `<g class="wy-hills">${each(20, (i) => tree(i - 6))}</g><path d="M-1200 ${G - 64}h2400v170h-2400z" class="wy-g"/><path d="M-1200 ${G - 34}h2400v92h-2400z" class="wy-road"/><g class="wy-dash">${each(28, (i) => `<path d="M${-1300 + i * 100} ${G + 42}h50" stroke="#fffaf0" stroke-width="5" opacity=".7"/>`)}</g>${VAN}<g transform="translate(0 ${G})">${LONG}${each(5, (i) => one(i, ['#e2513f', '#4a7fd6', '#3f9b74', '#e8a13a', '#8d6bd1'][i]))}</g>`, `${WHO.map((id, i) => el('wy-bikes__a', X(i), G - 24, agent(id), 70)).join('')}<svg class="wy-bg wy-front" viewBox="-1200 0 2400 356" width="2400" height="356">${PENS}</svg>${says('wy-bikes__b', X(3), G - 158, 'Who braked?')}`)}
  <div class="wy-keys" role="group" aria-label="How your agents work together">${['One for all', 'One each', 'A pen each'].map((k, i) => `<button type="button" aria-pressed="${i === 0}">${k}</button>`).join('')}</div><p class="wy-say" aria-live="polite">One folder: everybody feels what one of them does.</p></div>`;
const LINES = ['One folder: everybody feels what one of them does.', 'A worktree each: nobody waits for anybody.', 'A sandbox each: what falls over in there stays in there.'];
export function mount(host) {
  const root = host.querySelector('.wy-bikes'), folk = [...root.querySelectorAll('.wy-bikes__a')], own = [...root.querySelectorAll('.wy-bk')], tan = root.querySelector('.wy-tan'), spins = [...root.querySelectorAll('.wy-spin')], hills = root.querySelector('.wy-hills'), dash = root.querySelector('.wy-dash'), van = root.querySelector('.wy-van'), b = root.querySelector('.wy-bikes__b'), line = root.querySelector('.wy-say'), keys = [...root.querySelectorAll('.wy-keys button')];
  let m = 0, t0 = 0, now = 0, held = false, way = 0;
  const frame = (t, dt = 0) => {
    now = t; const u = STILL ? 2 : t - t0; if (!held && u > 6) { m = (m + 1) % 3; t0 = t; } root.dataset.m = m; press(keys, m);
    const c = u % 3.4, brake = m === 0 && c > 1 && c < 1.7 ? Math.sin(((c - 1) / 0.7) * Math.PI) : 0, fast = m === 2 ? 0 : 1 - brake * 0.9; way += dt * 230 * fast; hills.setAttribute('transform', `translate(${-((way * 0.5) % 1200) % 1200} 0)`); dash.setAttribute('transform', `translate(${-(way % 100)} 0)`);
    spins.forEach((s) => s.setAttribute('transform', `rotate(${((m === 2 ? t * 300 : way * 2.6) % 360).toFixed(1)})`)); van.setAttribute('transform', `translate(${(((t * 150 + 620) % 3000) - 1500).toFixed(1)} ${G - 40 + Math.sin(t * 15)})`);
    tan.setAttribute('transform', `rotate(${(brake * 2.4).toFixed(2)})`);
    folk.forEach((f, i) => {
      const off = m === 1 ? Math.sin(t * (0.5 + i * 0.13) + i * 2) * 20 : 0, hop = Math.sin(t * 6 + (m ? i * 1.7 : 0)) * 2, fell = m === 2 && i === 3 && c > 0.9 && c < 2.9 ? clamp((c - 0.9) * 5) * (1 - clamp((c - 2.6) * 4)) : 0, x = X(i) + off, r = m === 0 ? brake * (18 + i * 2) : m === 2 ? fell * -72 : 0;
      f.style.transform = `translate(${(x + brake * 12 + fell * 4).toFixed(1)}px, ${(G - 24 + hop + fell * 20).toFixed(1)}px) translate(-50%, -100%) rotate(${r.toFixed(1)}deg)`; own[i].setAttribute('transform', `translate(${x.toFixed(1)} 0) rotate(${(fell * -34).toFixed(1)})`);
      if (i === 3) { set(b, m === 0 ? 'Who braked?' : m === 1 ? 'Lovely.' : 'Nothing happened!'); b.style.transform = `translate(${x}px, ${G - 138}px) translate(-50%, -100%)`; show(b, m === 0 ? (c > 1.1 && c < 2.8 ? 1 : 0) : m === 1 ? (u > 1.5 && u < 3.5 ? 1 : 0) : c > 1.2 && c < 2.6 ? 1 : 0); }
    });
    set(line, LINES[m]);
  };
  keys.forEach((k, i) => { k.onclick = () => { held = true; m = i; t0 = now; frame(now); }; }); timeline({ el: root, frame });
}
