// A lost property office, as wide as the screen. You never know the right word for what you lost, so you describe it. The clerk's lazy tongs
// reach over and bring the one thing you meant, and what it says is written in other words than yours.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { field, hit, keys } from './parts.js';

const ASKS = [
  { q: 'How often does a deploy try again?', g: 'pin', title: 'Retry cap: <mark>5 attempts</mark>, backoff from 800 ms, jitter', sub: 'Payments memory · decision approved by you', meta: 'Oct 18', say: 'You asked about “try again”. What was written down is “five attempts”.' },
  { q: 'Why isn’t the order button red anymore?', g: 'm:codex', title: '“…people <mark>took it for an error</mark>, so it’s brown”', sub: 'Checkout colours · MacBook Pro', meta: '2 weeks ago', say: 'You remembered a red button. The conversation was called “Checkout colours”.' },
  { q: 'Who fixed the double bills?', g: 'm:antigravity', title: '“…an invoice <mark>goes out once</mark>, even on a retry”', sub: 'Quiet the mailer · build-box', meta: 'last month', say: 'Nobody ever wrote “double bills”. It’s the same thing all the same.' },
];
const eye = (x, y, r = 3) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#241a17"/>`;
const bear = (x = 0, s = 1) => `<g transform="translate(${x} ${100 - 100 * s}) scale(${s})"><g fill="#a9713f"><circle cx="30" cy="22" r="11"/><circle cx="68" cy="22" r="11"/><circle cx="49" cy="36" r="25"/><ellipse cx="49" cy="77" rx="25" ry="23"/><circle cx="22" cy="68" r="10"/><circle cx="76" cy="68" r="10"/></g><g fill="#d8a874"><circle cx="49" cy="43" r="10"/><ellipse cx="49" cy="80" rx="14" ry="14"/></g>${eye(40, 32)}${eye(58, 32)}<ellipse cx="49" cy="40" rx="4" ry="3" fill="#241a17"/><path d="M31 92a10 10 0 1 1-1 0zM69 92a10 10 0 1 1-1 0z" fill="#8f5c30"/></g>`;
/** Odd things people lose. Each stands on the bottom of a 100 by 100 field. */
const THINGS = {
  umbrella: '<path d="M22 98C30 60 40 30 52 6c10 26 16 56 18 92z" fill="#3f6fb0"/><path d="M40 98C44 62 48 32 52 6c6 26 8 56 8 92z" fill="#5d8bca"/><path d="M52 6V0" stroke="#c9ccd2" stroke-width="4" stroke-linecap="round"/><path d="M28 66h38" stroke="#2c4f81" stroke-width="5"/>',
  hat: '<path d="M22 88C16 40 84 40 78 88z" fill="#33303a"/><ellipse cx="50" cy="90" rx="46" ry="9" fill="#292630"/><path d="M22 80c14 7 42 7 56 0v9c-14 7-42 7-56 0z" fill="#b5413b"/>',
  suitcase: '<path d="M38 42V32h24v10" fill="none" stroke="#5a3a22" stroke-width="6"/><rect x="6" y="42" width="88" height="57" rx="8" fill="#8a5a34"/><path d="M24 42v57M76 42v57" stroke="#5a3a22" stroke-width="7"/><circle cx="50" cy="70" r="11" fill="#e2b04c"/><path d="M45 70h10" stroke="#8a5a34" stroke-width="3"/>',
  boomerang: '<path d="M14 96C18 50 44 16 90 10c8 0 9 13 1 15C58 32 38 58 32 96c-1 6-18 6-18 0z" fill="#d6893a"/><path d="M20 84c5-36 26-58 56-66" fill="none" stroke="#8f4d1e" stroke-width="4" stroke-dasharray="7 8" stroke-linecap="round"/><path d="M14 96c0-5 1-10 2-15l17 4c-1 4-1 7-1 11-1 6-18 6-18 0zM78 12c4-1 8-2 12-2 8 0 9 13 1 15l-9 2z" fill="#a33a2e"/>',
  button: '<path d="M10 99V80c0-6 5-10 11-10h58c6 0 11 4 11 10v19z" fill="#3a3a44"/><path d="M20 72V54c0-22 60-22 60 0v18c-8 9-52 9-60 0z" fill="#a92626"/><ellipse cx="50" cy="51" rx="30" ry="15" fill="#e24a42"/><path d="M32 47c6-6 18-7 26-6" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".6"/>',
  bears: `${bear(-10, 0.72)}${bear(40, 0.72)}`,
  duck: '<path d="M8 74c0-14 12-16 24-12 4-8 4-14 4-22 0-34 46-34 46-4 0 12-8 18-6 26 18 6 14 36-10 36H34C18 98 8 90 8 74z" fill="#f2c230"/><path d="M80 32h15c4 6-2 13-14 12z" fill="#e2702e"/><path d="M28 74c12-8 24-4 28 6-8 8-24 8-28-6z" fill="#d9a41f"/><circle cx="66" cy="28" r="4" fill="#241a17"/>',
  globe: '<path d="M30 98h42M51 98V86" stroke="#7a4c28" stroke-width="7" stroke-linecap="round"/><circle cx="50" cy="48" r="36" fill="#4a9fc4"/><path d="M26 32c12-14 26-8 30 2-6 12-22 6-24 18-8-2-10-12-6-20zM58 56c10-6 22 0 22 8-4 10-12 16-20 16-6-8-8-16-2-24z" fill="#6bab5c"/><path d="M50 6a42 42 0 0 1 0 84" fill="none" stroke="#c98a3a" stroke-width="5"/>',
  boot: '<path d="M30 6h34v52c4 10 26 10 28 26v10H30z" fill="#4c7a4a"/><path d="M30 6h34v12H30z" fill="#6fa36c"/><path d="M28 92h66v7H28z" fill="#2f4d2e"/>',
  cactus: '<path d="M28 70h44l-6 29H34z" fill="#c5623c"/><path d="M50 72V20" stroke="#4f8f56" stroke-width="22" stroke-linecap="round"/><path d="M50 54H28V38M50 46h23V28" fill="none" stroke="#4f8f56" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><path d="M50 14v50" stroke="#79b579" stroke-width="3" stroke-dasharray="3 7"/><circle cx="50" cy="8" r="6" fill="#e58aa8"/>',
  clock: '<path d="M26 88l-8 11M74 88l8 11" stroke="#8a8f99" stroke-width="7" stroke-linecap="round"/><circle cx="26" cy="22" r="13" fill="#e2b04c"/><circle cx="74" cy="22" r="13" fill="#e2b04c"/><circle cx="50" cy="58" r="37" fill="#d9574a"/><circle cx="50" cy="58" r="28" fill="#fbf4e6"/><path d="M50 40v18l12 8" fill="none" stroke="#33303a" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>',
  guitar: '<path d="M48 0h10v56H48z" fill="#5a3a22"/><path d="M44 0h18v10H44z" fill="#3a2517"/><path d="M53 44c14 0 18 8 14 18 12 10 6 37-14 37s-26-27-14-37c-4-10 0-18 14-18z" fill="#c9743a"/><circle cx="53" cy="68" r="8" fill="#5a3a22"/><path d="M53 8v80" stroke="#f1dfc0" stroke-width="1.500"/>'.replace('1.500', '1.5'),
  lamp: '<path d="M50 50v44" stroke="#c9ccd2" stroke-width="6"/><path d="M30 98c0-10 40-10 40 0z" fill="#c9ccd2"/><path d="M32 8h36l18 46H14z" fill="#e7a64a"/><path d="M32 8h12L36 54H14z" fill="#f4c877"/>',
  teapot: '<path d="M74 60c26-10 26 22 0 24" fill="none" stroke="#4d93a3" stroke-width="7"/><path d="M26 74L6 48" stroke="#4d93a3" stroke-width="10" stroke-linecap="round"/><path d="M20 66c0-34 60-34 60 0 0 18-8 32-14 32H34c-6 0-14-14-14-32z" fill="#63b0c0"/><path d="M34 42c4-8 28-8 32 0z" fill="#4d93a3"/><circle cx="50" cy="30" r="6" fill="#e2b04c"/><path d="M34 74c8 8 24 8 32 0" fill="none" stroke="#e9f6f7" stroke-width="4" stroke-linecap="round"/>',
  ball: '<circle cx="50" cy="62" r="37" fill="#f1ece2"/><path d="M50 25a37 37 0 0 1 32 18c-14 6-24 4-32-18zM18 43a37 37 0 0 1 14-13c4 14 0 26-18 34a37 37 0 0 1 4-21zM50 99a37 37 0 0 1-30-15c14-8 26-4 30 15zM87 62a37 37 0 0 1-15 30c-8-14-4-26 15-30z" fill="#4a7fd6"/>',
  horn: '<path d="M8 40c20 0 40-2 56-26l14-8v66l-14-8C48 54 30 54 8 54z" fill="#e2b04c"/><path d="M26 50c-8 30 40 30 34 4" fill="none" stroke="#c08c2c" stroke-width="7"/><path d="M78 4c8 10 8 60 0 70" fill="none" stroke="#f4cf7e" stroke-width="6" stroke-linecap="round"/><path d="M30 98h34" stroke="#6b4a2c" stroke-width="5"/><path d="M47 76v22" stroke="#6b4a2c" stroke-width="5"/>',
};
/** Three shelves of seventeen; an arrow marks what the questions are about, and where it stands on a phone. */
const SHELVES = [
  ['clock', 'umbrella', 'teapot', '>boomerang:6', 'hat', 'cactus', 'guitar', 'globe', 'duck', 'boot', 'suitcase', 'horn', 'lamp', 'ball', 'umbrella', 'hat', 'clock'],
  ['duck', 'suitcase', 'horn', 'ball', 'lamp', 'umbrella', 'teapot', 'boot', 'clock', 'cactus', 'hat', 'guitar', '>button:9', 'globe', 'duck', 'cactus', 'teapot'],
  ['globe', 'boot', 'guitar', 'cactus', 'hat', '>bears:6', 'suitcase', '', '', '', '', 'teapot', 'clock', 'umbrella', 'lamp', 'boot', 'horn'],
];
const TAGS = ['#e9d8b4', '#d8e3d2', '#e8cbbd'];
const slot = (name, i, r) => { const [, on, id, p] = name.match(/^(>?)([a-z]*):?(\d*)$/); return `<li style="--i:${i};--p:${p || i};--tag:${TAGS[(i + r) % 3]}"${on ? ` data-thing="${{ boomerang: 0, button: 1, bears: 2 }[id]}"` : ''}>${id ? `<span><svg viewBox="0 0 100 100">${THINGS[id]}</svg><i></i></span>` : ''}</li>`; };

export const html = `<div class="slo"><div class="slo__r" aria-hidden="true">${SHELVES.map((row, r) => `<ul>${row.map((name, i) => slot(name, i, r)).join('')}</ul>`).join('')}<svg class="slo__t"><g class="w"></g><g class="j"><path d="M0-15h15l9 9"/><path d="M0 15h15l9-9"/></g></svg><div class="slo__c">${person('ben')}</div></div>
  <div class="slo__b"><div class="slo__q">${field({ typed: ASKS[0].q, chip: 'All machines', hint: '' })}<p class="aui" aria-live="polite">${hit(ASKS[0])}</p></div></div>
  ${keys('What somebody asks', ASKS.map((a) => a.q))}<p class="slo__s ed-reserve"><span aria-live="polite">${ASKS[0].say}</span>${reserveHTML(ASKS.map((a) => a.say))}</p></div>`;

/** Seconds: typing, reaching out, the grip, coming back, and how long it stays on the counter. */
const TYPE = 0.9, OUT = 0.65, GRIP = 0.16, BACK = 0.65, REST = 3.4, LINKS = 14;
export function mount(host) {
  const el = host.querySelector('.slo'), room = el.querySelector('.slo__r'), clerk = el.querySelector('.slo__c'), typed = el.querySelector('[data-typed]'), found = el.querySelector('.slo__q p'), say = el.querySelector('.slo__s span'), wood = el.querySelector('.w'), jaws = el.querySelector('.j'), things = [0, 1, 2].map((i) => el.querySelector(`[data-thing="${i}"]`)), buttons = [...el.querySelectorAll('.se-keys button')];
  let hand = null, spots = [], at = 0, since = 0, size = 1;
  const measure = () => { const b = room.getBoundingClientRect(), c = clerk.getBoundingClientRect(); hand = [c.left - b.left + c.width * 0.9, c.top - b.top + c.height * 0.72]; spots = things.map((li) => { const r = li.getBoundingClientRect(); size = li.offsetWidth; return [r.left - b.left + r.width / 2, r.top - b.top + r.height * 0.5]; }); };
  /** The tongs from the hand to `to`: the further they reach, the flatter the crosses get. */
  const reach = (to) => {
    const dx = to[0] - hand[0], dy = to[1] - hand[1], far = Math.hypot(dx, dy), ux = dx / far, uy = dy / far, step = far / LINKS, arm = 54, h = Math.sqrt(Math.max(16, arm * arm - step * step)) / 2;
    const p = (i, s) => `${(hand[0] + ux * step * i - uy * h * s).toFixed(1)} ${(hand[1] + uy * step * i + ux * h * s).toFixed(1)}`; let d = '', dots = '';
    for (let i = 0; i < LINKS; i++) { d += `M${p(i, 1)}L${p(i + 1, -1)}M${p(i, -1)}L${p(i + 1, 1)}`; dots += `<circle cx="${(hand[0] + ux * step * (i + 0.5)).toFixed(1)}" cy="${(hand[1] + uy * step * (i + 0.5)).toFixed(1)}" r="3"/>`; }
    wood.innerHTML = `<path d="${d}"/>${dots}`; jaws.setAttribute('transform', `translate(${to[0].toFixed(1)} ${to[1].toFixed(1)}) rotate(${(Math.atan2(dy, dx) * 57.3).toFixed(1)}) translate(${(-size * 0.42).toFixed(1)} 0)`);
  };
  const begin = (i, now) => { things[at].firstElementChild.style.transform = ''; things[at].removeAttribute('data-out'); at = i; since = now; press(buttons, i); set(say, ASKS[i].say); found.innerHTML = hit(ASKS[i]); };
  const scene = timeline({ el, frame(t) {
    if (!hand) measure();
    const u = STILL ? 4 : t - since, a = 0.55, b = a + OUT, c = b + GRIP, d = c + BACK, e = d + REST, home = [hand[0] + size * 1.5, room.clientHeight - size * 0.5 - 14], goal = spots[at];
    if (!STILL && u > e + 0.7) { begin((at + 1) % ASKS.length, t); return; }
    set(typed, ASKS[at].q.slice(0, Math.round(clamp(u / TYPE) * ASKS[at].q.length)));
    const k = u < b ? ease((u - a) / OUT) : u < c ? 1 : u < e ? 1 - ease((u - c) / BACK) : ease((u - e) / 0.6), tip = [home[0] + (goal[0] - home[0]) * k, home[1] + (goal[1] - home[1]) * k]; reach(tip);
    const holds = u > b + 0.08 && u < e + 0.6, thing = things[at]; thing.toggleAttribute('data-out', holds); el.toggleAttribute('data-grip', holds);
    thing.firstElementChild.style.transform = holds ? `translate(${(tip[0] - goal[0]).toFixed(1)}px, ${(tip[1] - goal[1]).toFixed(1)}px) rotate(${(Math.sin(u * 9) * (1 - clamp((u - d) / 0.6)) * 5).toFixed(1)}deg)` : '';
    const seen = clamp((u - d + 0.25) / 0.3) * clamp((e - u) / 0.2 + 1); found.style.opacity = seen; found.style.transform = `translateY(${((1 - ease(seen)) * -12).toFixed(1)}px)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { begin(i, scene.t); scene.redraw(); }; });
  const again = () => { const held = things[at].firstElementChild; held.style.transform = ''; hand = null; scene.redraw(); };
  addEventListener('resize', () => setTimeout(again, 140)); document.fonts?.ready.then(again);
}
