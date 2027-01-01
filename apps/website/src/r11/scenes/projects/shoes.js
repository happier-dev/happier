// Other houses, other rules. An agent goes visiting: at shop-web you take your shoes off, at playground you keep your boots on and jump, and at payments
// nobody comes in without blue covers. It reads the mat at every door. The settings below are the ones this project brings along, and where the
// others come from when it says nothing.
import * as A from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { agent } from '../teams/people.js';
import { keys, says, stage, wide } from './parts.js';

const leg = (x) => `<path d="M${x} 132v92" stroke="#2a2825" stroke-width="14" stroke-linecap="round"/>`;
/** What an agent has on its feet, drawn once for the left foot. */
const FEET = {
  boots: '<path d="M38 200h24v26q14 1 15 12H38z" fill="#e8b32c"/><path d="M38 206h24" stroke="#b98612" stroke-width="4"/>', socks: '<path d="M40 204h20v22q13 1 13 11H40z" fill="#e6eef5"/><path d="M40 209h20M40 216h20" stroke="#d8574b" stroke-width="4"/><circle cx="68" cy="232" r="4" fill="#3b3833"/>',
  covers: '<path d="M37 220q12-8 25 0 16 2 17 18H36q-3-10 1-18z" fill="#6fb6e8"/><path d="M37 221q12-6 25 0" stroke="#3f86bb" stroke-width="3" stroke-dasharray="4 3" fill="none"/>',
};
const ARMS = '<path d="M33 104c-11 14-13 28-10 42M87 104c11 14 13 28 10 42" fill="none" stroke="#4a463f" stroke-width="11" stroke-linecap="round"/>';
const GUEST = agent('codex', { full: true }).replace(/<\/svg>$/, `${ARMS}</svg>`).replace('<path d="M32 134', `${leg(47)}${leg(73)}${Object.entries(FEET).map(([id, art]) => `<g data-f="${id}">${art}<g transform="translate(27 0)">${art}</g></g>`).join('')}<path d="M32 134`);
const HOUSES = [
  { name: 'shop-web', mat: 'Shoes off, please', feet: 'socks', x: -420, c: '#d98f6c', d: '#8c3f34', say: '<b>shop-web: shoes off.</b> Every session there starts careful, and two others read each change.', set: [['shield', 'Permissions', 'Accept edits', 'This project'], ['branch', 'Reviews before a change goes in', '2 rounds', 'This project'], ['user', 'Helpers', 'Crew: Web', 'From Team Checkout']] },
  { name: 'playground', mat: 'Boots welcome', feet: 'boots', x: 0, c: '#e9c25c', d: '#3f7a5a', say: '<b>playground: come as you are.</b> Nothing here can break, so agents may just try things.', set: [['shield', 'Permissions', 'Auto', 'This project'], ['branch', 'Reviews before a change goes in', 'None', 'This project'], ['user', 'Helpers', 'Default', 'Your own choice']] },
  { name: 'payments', mat: 'Covers on. Then ring.', feet: 'covers', x: 420, c: '#a9b6c9', d: '#2f4a72', say: '<b>payments: blue covers, and ring first.</b> Agents read and suggest. Before they change anything, they ask.', set: [['shield', 'Permissions', 'Read-only', 'This project'], ['branch', 'Reviews before a change goes in', '3 rounds', 'Fixed by Team Checkout'], ['user', 'Helpers', 'Crew: Careful', 'This project']] },
];
const house = ({ x, c, d }, i) => `<g transform="translate(${x} 0)"><path d="M-186 372V116L0 26l186 90v256z" fill="${c}"/><path d="M-210 126L0 22l210 104-10 18L0 46-200 144z" fill="#6d4538"/><path d="M-60 372V196q0-14 14-14h92q14 0 14 14v176z" fill="${d}"/><circle cx="42" cy="284" r="6" fill="#f6d98a"/><g fill="#fdf3d2"><path d="M-160 196h70v68h-70zM90 196h70v68H90z"/></g><path d="M-125 196v68M-160 230h70M125 196v68M90 230h70" stroke="#fff" stroke-width="6"/>${['<path d="M-158 372c-2-44 50-44 48 0zM112 372c-2-44 50-44 48 0z" fill="#5f8f56"/>', '<path d="M88 372l34-60 34 60" fill="none" stroke="#c8543f" stroke-width="7"/><path d="M122 312v44" stroke="#5a4a3a" stroke-width="3"/><path d="M108 356h28" stroke="#5a4a3a" stroke-width="7"/>', '<path d="M-160 372v-46h60v46M100 372v-46h60v46" fill="none" stroke="#33455f" stroke-width="7"/><path d="M-130 326v46M130 326v46" stroke="#33455f" stroke-width="7"/>'][i]}</g>`;
const card = (h) => A.sheet('Session defaults', h.name, A.group({ rows: h.set.map(([g, title, value, from]) => A.row({ g, title, sub: from, right: A.field(value) })) }));
const SAYS = HOUSES.map((h) => h.say);

export const html = `<div class="sh" data-feet="socks">${stage('sh__s', `${wide('', 460, `<rect x="-1300" width="2600" height="460" fill="var(--sky)"/><path d="M-1300 300q300-90 620 0t640-10 700 0 640 10v100h-2600z" fill="var(--hill)"/><rect x="-1300" y="370" width="2600" height="90" fill="var(--path)"/>${HOUSES.map(house).join('')}<ellipse class="sh-mud" cx="164" cy="420" rx="66" ry="13" fill="#7a5a3c"/>`)}
  ${HOUSES.map((h) => `<p class="sh__n" style="--x:${h.x}px">${h.name}</p><p class="sh__m" style="--x:${h.x}px">${h.mat}</p>`).join('')}<div class="sh__g" aria-hidden="true">${GUEST}</div>
  ${says('Whee!', 118, 184, { cls: 'sh__b', side: 'l' })}`)}
  <div class="pj-f">${keys('Which project it visits', HOUSES.map((h) => h.name), 0)}<p class="ed-reserve"><span aria-live="polite">${SAYS[0]}</span>${reserveHTML(SAYS)}</p></div>
  <div class="sh__a">${HOUSES.map((h, i) => `<div${i ? '' : ' data-on'}>${card(h)}</div>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.sh'), pan = el.querySelector('.pj-w'), guest = el.querySelector('.sh__g'), whee = el.querySelector('.sh__b'), cards = [...el.querySelectorAll('.sh__a > div')], buttons = [...el.querySelectorAll('.pj-k button')], line = el.querySelector('.pj-f p span');
  let on = 0, from = -760, since = STILL ? 9 : 0, held = false, view = null;
  const visit = (i) => { from = HOUSES[on].x - 96; on = i; since = STILL ? 9 : 0; press(buttons, i); cards.forEach((c, k) => c.toggleAttribute('data-on', k === i)); line.innerHTML = SAYS[i]; };
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!STILL && !held && since > 4.8) visit((on + 1) % 3); const h = HOUSES[on], k = clamp(since / 1.1), x = lerp(from, h.x - 96, ease(k)), there = k === 1;
    // On the way it wears its boots. At the door it does what the mat says.
    if (el.dataset.feet !== (there ? h.feet : 'boots')) el.dataset.feet = there ? h.feet : 'boots';
    const jump = STILL ? 0 : !there ? Math.abs(Math.sin(since * 11)) * 9 : h.feet === 'boots' ? Math.abs(Math.sin((since - 1.1) * 5)) * 46 : since < 1.45 ? Math.sin(((since - 1.1) / 0.35) * Math.PI) * 22 : 0, side = there && h.feet === 'boots' ? clamp((since - 1.1) * 3) * 250 : 0;
    guest.style.transform = `translate(${(x + side).toFixed(1)}px, ${(-jump).toFixed(1)}px)`; whee.toggleAttribute('data-on', there && h.feet === 'boots' && (STILL || since > 1.7)); el.toggleAttribute('data-splash', there && h.feet === 'boots' && jump < 9 && !STILL);
    const small = innerWidth < 820 ? 0.7 : 1, half = innerWidth / 2 / small, want = half > 640 ? 0 : -h.x * clamp((640 - half) / 380); view = view === null || STILL ? want : view + (want - view) * Math.min(1, dt * 6); pan.style.marginLeft = `${(view * small).toFixed(1)}px`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; visit(i); scene.redraw(); }; });
}
