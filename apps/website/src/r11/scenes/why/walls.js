// Offices side by side. Everybody is looking for the very thing that is lying next door. The walls go up, and it was there all the time.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { agent, each, el, guy, says, show, stage } from './parts.js';
import { thing } from './things.js';

const W = 236, G = 330;
/** Each office: who sits there, what they ask, and what lies on their own desk (which is what the one before was asking for). */
const ROOMS = [['Support', 'ana', 'Is the bug fixed?', 'secrets-plugins', '#c9764f'], ['Engineering', 'ben', 'How should it look?', 'reviews', '#4f7fae'], ['Design', 'priya', 'What do people want?', 'taste', '#b0527f'], ['Product', 'maya', 'When is it live?', 'workflows', '#3f9b74'], ['Operations', 'jonas', 'Who tells the world?', 'ship', '#d99a3a'], ['Marketing', 'jules', 'What do they write us?', 'boards-widgets', '#7a6fb5'], ['The boss', 'sam', 'How far are we?', 'loop', '#5b6b7d'], ['Finance', 'alex', 'Who approved this?', 'accounts', '#c05f8a']];
const N = ROOMS.length, x = (i) => (i - 3) * W, HELP = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'kimi', 'copilot', 'qwen'];
const DESK = (i) => `<g transform="translate(${x(i)} 0)"><path d="M-${W / 2} 40h${W}v${G - 40}h-${W}z" fill="${ROOMS[i][4]}" class="wy-rm"/><path d="M-88 ${G - 66}H88v10H-88z" fill="#8a5a34"/><path d="M-76 ${G - 56}V${G + 14}M76 ${G - 56}V${G + 14}" stroke="#6b4331" stroke-width="9"/></g>`;

export const html = `<div class="wy wy-off">${stage(410, `${each(N, DESK)}<path d="M-1200 ${G}h2400v90h-2400z" class="wy-g"/>`, `${ROOMS.map(([, id], i) => el('wy-off__p', x(i) - 34, G - 2, guy(id), 88)).join('')}${ROOMS.map((_, i) => el('wy-off__a', x(i) + 34, G - 2, agent(HELP[i], { hat: '' }), 60)).join('')}
  <svg class="wy-bg" viewBox="-1200 0 2400 410" width="2400" height="410">${each(N, (i) => `<g transform="translate(${x(i)} 0)"><path d="M-92 ${G - 66}H92v11H-92z" fill="#a5713f"/><path d="M-80 ${G - 55}V${G + 34}M80 ${G - 55}V${G + 34}" stroke="#7d5030" stroke-width="9"/></g>`)}<g class="wy-wl">${each(N + 1, (i) => `<path d="M${x(i) - W / 2 - 9}-20h18V${G + 26}h-18z" fill="#fffaf0"/><path d="M${x(i) - W / 2 - 9}-20h6V${G + 26}h-6z" fill="#d9cdb8"/>`)}</g></svg>
  ${ROOMS.map(([, , , t], i) => el('wy-off__t', x(i) + 76, G - 62, thing(t), 46)).join('')}${ROOMS.map(([name], i) => `<p class="wy-e wy-off__n" style="--x:${x(i)}px;--y:78px">${name}</p>`).join('')}${ROOMS.map(([, , q], i) => says('wy-off__b', x(i) - 12, 142, q)).join('')}`)}
  <div class="wy-keys" role="group" aria-label="The walls between the offices"><button type="button" aria-pressed="false">With walls</button><button type="button" aria-pressed="true">Without</button></div><p class="wy-say" aria-live="polite">It was next door all the time.</p></div>`;
const FOUND = ['It is. Look!', 'Like this.', 'They wrote it down.', 'At four!', 'We do. It’s ready.', '“Can it be blue?”', 'There. All of it.', 'She did. At nine.'];
export function mount(host) {
  const root = host.querySelector('.wy-off'), walls = root.querySelector('.wy-wl'), folk = [...root.querySelectorAll('.wy-off__p')], things = [...root.querySelectorAll('.wy-off__t')], bs = [...root.querySelectorAll('.wy-off__b')], line = root.querySelector('.wy-say'), keys = [...root.querySelectorAll('.wy-keys button')];
  let k = STILL ? 1 : 0, want = STILL ? 1 : 0, t0 = 0, now = 0, held = false;
  const frame = (t, dt = 0) => {
    now = t; const u = t - t0; if (!held && !STILL && u > (want ? 6 : 1.8)) { want = 1 - want; t0 = t; } k = STILL ? want : clamp(k + (want ? 1 : -1) * dt / 0.7); const e = ease(k); press(keys, want); walls.setAttribute('transform', `translate(0 ${(-e * 400).toFixed(1)})`);
    folk.forEach((n, i) => { const s = Math.sin(t * 2.6 + i * 1.9); n.style.transform = `translate(${x(i) - 34 + (1 - e) * s * 7}px, ${G - 2 - e * Math.abs(Math.sin(t * 5 + i)) * 7}px) translate(-50%, -100%) rotate(${((1 - e) * s * 5).toFixed(1)}deg)`; });
    things.forEach((n, i) => { n.style.transform = `translate(${x(i) + 76}px, ${G - 62 - (e > 0.6 ? Math.max(0, Math.sin(t * 3.2 - i * 0.6)) * 22 : 0)}px) translate(-50%, -100%)`; });
    bs.forEach((n, i) => { const turn = Math.floor(t / 1.7) % 2, on = innerWidth < 820 ? i === 3 : i % 2 === turn; set(n, e > 0.6 ? FOUND[i] : ROOMS[i][2]); show(n, (e < 0.1 || e > 0.9) && on ? 1 : 0); });
    set(line, e > 0.6 ? 'It was next door all the time.' : 'Everybody is asking. Nobody hears it.');
  };
  keys.forEach((n, i) => { n.onclick = () => { held = true; want = i; t0 = now; frame(now); }; }); timeline({ el: root, frame });
}
