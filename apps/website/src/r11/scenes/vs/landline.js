// Ringing a friend, the way it used to be. The telephone stands in the hall, so the father picks up, and he is glad to fetch him: "Codex! Telephone!"
// That is OpenAI's Remote: your phone pairs with the desktop app on a Mac or a Windows PC, and a Linux computer is reached from there. With Happier
// there is a telephone in every room. At night nobody answers, whoever's telephone it is.
import { AGENT_ROSTER } from '../../agentRoster';
import { kid } from '../agent-class/kids.js';
import { STILL, ease, press, set, timeline } from '../scene.js';
import { person, sign } from '../teams/people.js';

const CODEX = AGENT_ROSTER.find((a) => a.id === 'codex');
const PHONE = (c = '#c9443a') => `<path d="M6 46q0-22 34-22t34 22v10H6z" fill="${c}"/><circle cx="40" cy="42" r="11" fill="#fff4e2"/><circle cx="40" cy="42" r="4" fill="${c}"/><g class="ln__h"><path d="M2 22q0-16 38-16t38 16q0 8-10 8t-11-9H23q-1 9-11 9T2 22z" fill="${c}" stroke="#7d221d" stroke-width="2"/></g>`;
const LABEL = 'font-family="Inter, sans-serif" font-size="16" font-weight="500" text-anchor="middle" fill="var(--ink)"';
const HOUSE = `<svg class="ln__v" viewBox="0 0 640 430" aria-hidden="true"><path d="M20 176L320 14l300 162z" fill="#8f3f34"/><path d="M60 166h520v254H60z" fill="var(--wall)"/><path d="M96 166L320 45l224 121z" fill="var(--loft)"/><path d="M60 226h520v12H60z" fill="#8a5a34"/><path d="M60 420h520" stroke="#8a5a34" stroke-width="12"/>
  <g class="ln__stairs">${Array.from({ length: 8 }, (_, i) => `<path d="M${404 + i * 19} ${414 - i * 23}h24v${6 + i * 23}h-24z" fill="#b98456"/>`).join('')}</g>
  <g transform="translate(176 306)"><rect y="54" width="96" height="10" rx="3" fill="#8a5a34"/><path d="M10 64v44M86 64v44" stroke="#8a5a34" stroke-width="8"/><g class="ln__hall" transform="translate(8 0)">${PHONE()}</g></g>
  <g transform="translate(84 262)"><rect width="70" height="40" rx="5" fill="#2b2f3a"/><rect x="5" y="5" width="60" height="30" rx="2" fill="#dcebff"/>${sign('apple', 14, 10, 20, '#23262f')}${sign('windows', 38, 11, 18, '#2f6fd0')}<text x="35" y="60" ${LABEL}>Mac or PC</text></g>
  <g transform="translate(222 150)"><rect width="66" height="70" rx="6" fill="#2b2f3a"/><path d="M10 14h46M10 28h46" stroke="#5f6675" stroke-width="5" stroke-linecap="round"/><circle cx="14" cy="58" r="4" fill="#61c554"/>${sign('linux', 32, 38, 24, '#fff')}<text x="-12" y="64" ${LABEL.replace('middle', 'end')}>Linux</text></g>
  <g class="ln__up" transform="translate(396 160)"><rect y="54" width="84" height="8" rx="3" fill="#8a5a34"/><g transform="translate(2 0)">${PHONE('#3f8f6a')}</g></g></svg>`;
const WAYS = [
  ['Codex Remote', 'Your phone rings the desktop app on a Mac or a Windows PC. A Linux computer is reached from there, over SSH.'],
  ['Happier', 'Every computer you install it on has a telephone of its own, the Linux one, too.'],
  ['And at night?', 'Nobody picks up. A computer that sleeps answers no one, with either of them. Ring one that stays awake.'],
];
/** What is said, when, and by whom: y(ou), d(ad), c(odex). */
const PLAY = [[[0.9, 'd', 'Hello! He’s upstairs. I’ll get him.'], [3, 'd', 'Codex! Telephone!'], [4.4, 'c', 'Coming!'], [5.7, 'y', 'Hi! Do the tests pass?']], [[0.9, 'c', 'Hi! The tests pass.'], [2.9, 'y', 'Then ship it, please.']], [[0.5, 'y', 'Hello? Anybody?'], [2.6, 'd', 'Zzz.'], [3.3, 'c', 'Zzz.']]], LONG = [8.6, 5.6, 6];

export const html = `<div class="ln" data-at="0"><div class="ln__s"><div class="ln__wire" aria-hidden="true"></div><div class="ln__house">${HOUSE}<i class="ln__dad" aria-hidden="true">${person('jonas', { full: true, arm: 'down' })}</i><i class="ln__kid" aria-hidden="true">${kid(CODEX, { hat: '' })}</i></div>
    <i class="ln__you" aria-hidden="true">${person('maya', { full: true, arm: 'up' })}<svg viewBox="0 0 26 50"><rect width="26" height="50" rx="6" fill="#17181d"/><rect x="3" y="5" width="20" height="38" rx="3" fill="#bfe0ff"/></svg></i>
    ${['y', 'd', 'c'].map((w) => `<p class="ln__b ln__b--${w}">${PLAY[0].find((x) => x[1] === w)[2]}</p>`).join('')}<div class="ln__dark" aria-hidden="true"></div></div>
  <div class="vs-k" role="group" aria-label="Who picks up?">${WAYS.map(([k], i) => `<button type="button" aria-pressed="${!i}">${k}</button>`).join('')}</div><p class="vs-w" aria-live="polite">${WAYS[0][1]}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ln'), keys = [...el.querySelectorAll('.vs-k button')], line = el.querySelector('.vs-w'), dad = el.querySelector('.ln__dad'), boy = el.querySelector('.ln__kid'), you = el.querySelector('.ln__you'), hall = el.querySelector('.ln__hall .ln__h'), up = el.querySelector('.ln__up .ln__h'), says = Object.fromEntries(['y', 'd', 'c'].map((w) => [w, el.querySelector(`.ln__b--${w}`)]));
  let at = 0, from = 0, held = false, scene;
  const show = (i) => { at = i; from = scene ? scene.t : 0; el.dataset.at = i; press(keys, i); set(line, WAYS[i][1]); };
  scene = timeline({ el, still: 0, frame(t) {
    if (!STILL && t - from > LONG[at]) { if (held) from = t; else show((at + 1) % 3); }
    const u = STILL ? 99 : t - from, play = PLAY[at], shake = (on) => (on && !STILL ? `rotate(${(Math.sin(t * 48) * 5).toFixed(1)}deg)` : '');
    // Each one's last sentence stands until somebody else has spoken for a while.
    for (const w of ['y', 'd', 'c']) { const mine = play.filter((x) => x[1] === w && x[0] <= u), last = mine.at(-1), next = last && play.find((x) => x[0] > last[0]); if (last) set(says[w], last[2]); says[w].toggleAttribute('data-off', !last || (!STILL && next && u > next[0] + 1.1) || (STILL && at === 0 && w === 'c')); }
    hall.style.transform = at === 1 ? '' : u < 0.9 || at === 2 ? shake(u % 1.2 < 0.7) : 'translate(0, -34px) rotate(-18deg)'; up.style.transform = at === 1 ? (u < 0.9 ? shake(true) : 'translate(0, -34px) rotate(-18deg)') : '';
    // The boy comes down eight steps when he is called.
    const run = at === 0 ? ease((u - 4.6) / 1.1) : 0, step = run > 0 && run < 1 ? Math.abs(Math.sin(t * 16)) * 9 : 0; boy.style.setProperty('--r', run.toFixed(3)); boy.style.translate = `0 ${(-step).toFixed(1)}px`; dad.style.transform = at === 0 && u > 3 && u < 4.4 && !STILL ? `rotate(${(-5 + Math.sin(t * 20)).toFixed(1)}deg)` : at === 2 ? 'rotate(5deg)' : ''; boy.style.rotate = at === 2 ? '12deg' : '0deg'; you.style.transform = `translateY(${STILL ? 0 : (-Math.abs(Math.sin(t * 1.7)) * 3).toFixed(1)}px)`;
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; show(i); scene.redraw(); }; });
  return scene;
}
