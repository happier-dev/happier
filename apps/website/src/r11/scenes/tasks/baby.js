// A family party, and a baby that goes from one to the next. There is never a moment when nobody has it, and its bag goes along with the bottle
// and the bear. An agent starts rocking at once; a person is asked first. And when something is up, everybody looks at you.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { INK, PEOPLE, person, somebody } from '../teams/people.js';
import { inner, isPerson, say, tell, whole } from './parts.js';

const ROW = [['ben', 'Ben'], ['claude', 'Claude'], ['maya', 'You'], ['codex', 'Codex'], ['jonas', 'Jonas'], ['opencode', 'OpenCode'], ['priya', 'Priya']], YOU = 2;
const armless = (svg) => svg.replace(/<path d="M31 106c/, '<path class="by__arm" d="M31 106c').replace(/<circle cx="26" cy="154"/, '<circle class="by__arm" cx="26" cy="154"').replace(/<path d="M90 106c/, '<path class="by__arm" d="M90 106c').replace(/<circle cx="95" cy="154"/, '<circle class="by__arm" cx="95" cy="154"');
const cloth = (id) => (isPerson(id) ? PEOPLE[id].cloth : '#55514a'), skin = (id) => (isPerson(id) ? ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'][PEOPLE[id].skin] : INK[id]);
/** What goes along: the baby, its blanket and its bag. The arms belong to whoever holds it. */
const BABY = `<svg class="by__baby" viewBox="0 0 150 130" aria-hidden="true"><g class="by__stink" fill="none" stroke="#86b34a" stroke-width="5" stroke-linecap="round"><path d="M52 24c-9-9 9-13 0-24"/><path d="M78 16c-9-9 9-13 0-24"/><path d="M104 24c-9-9 9-13 0-24"/></g>
  <g class="by__bag"><path d="M112 76c2 12 6 14 8 20" stroke="#8a5a34" stroke-width="4" fill="none"/><path d="M98 94h44l-4 32h-36z" fill="#c9764f"/><path d="M98 94h44l-1 8H99z" fill="#a85c39"/><rect x="104" y="78" width="11" height="20" rx="4" fill="#fdf9ef"/><rect x="106" y="73" width="7" height="7" rx="3" fill="#e8a13a"/><circle cx="130" cy="88" r="9" fill="#a8703f"/><circle cx="123" cy="81" r="4" fill="#a8703f"/><circle cx="137" cy="81" r="4" fill="#a8703f"/><circle cx="127" cy="87" r="1.4" fill="#2a1c10"/><circle cx="133" cy="87" r="1.4" fill="#2a1c10"/></g>
  <g class="by__b"><path d="M34 62c10-22 74-20 84 10 4 18-14 30-44 30S26 84 34 62z" fill="#ffd76a"/><path d="M60 60l8 6M82 58l7 6M100 68l7 5M70 82l8 5M92 86l7 4M52 78l7 5" stroke="#f2ae2e" stroke-width="4" stroke-linecap="round"/><circle cx="42" cy="52" r="23" fill="#f6cfb2"/><path d="M36 30c4-9 14-6 11 1-2 5-8 3-7-1" fill="none" stroke="#7a4a26" stroke-width="3.4" stroke-linecap="round"/><g class="by__eyes"><circle cx="34" cy="51" r="2.7" fill="#2a1c10"/><circle cx="50" cy="51" r="2.7" fill="#2a1c10"/></g><path class="by__mouth" d="M37 61q5 5 10 0" fill="none" stroke="#2a1c10" stroke-width="2.6" stroke-linecap="round"/><circle cx="29" cy="58" r="4" fill="#ef9d8b" opacity=".6"/><circle cx="55" cy="58" r="4" fill="#ef9d8b" opacity=".6"/></g>
  <g class="by__hold"><path d="M14 74c-2 22 14 30 40 26" fill="none" stroke="var(--c)" stroke-width="16" stroke-linecap="round"/><path d="M126 70c4 26-22 34-52 31" fill="none" stroke="var(--c)" stroke-width="16" stroke-linecap="round"/><circle cx="60" cy="100" r="8" fill="var(--h)"/><circle cx="82" cy="101" r="8" fill="var(--h)"/></g></svg>`;
const LINE = {
  agent: (n) => `<b>${n} has it.</b> An agent starts as soon as the task can start.`, person: (n) => `<b>${n} has it.</b> A person is asked, and nothing starts by itself.`,
  you: () => '<b>You took it back.</b> It’s yours until you give it to somebody.', up: (n) => `<b>${n} has a question.</b> It comes to you, and the task stays where it is.`,
};
const line = (i, up) => LINE[up ? 'up' : i === YOU ? 'you' : isPerson(ROW[i][0]) ? 'person' : 'agent'](ROW[i][1]);
const TALK = { ben: 'Hello, little one.', claude: 'I’ve got it.', maya: 'Come here, you.', codex: 'I’ve got it.', jonas: 'Let me put my cup down.', opencode: 'I’ve got it.', priya: 'Of course. Give it here.' }, UP = 'Er… this one is for you.';
const extra = (n, side) => `<span class="by__x" data-side="${side}" aria-hidden="true"><svg viewBox="0 0 120 240">${inner(person(somebody(n), { full: true }))}</svg></span>`;

export const html = `<div class="by"><i class="by__flags" aria-hidden="true"></i><div class="by__s">${extra(4, -2)}${extra(9, -1)}
    ${ROW.map(([id, name], i) => `<button type="button" class="by__p" aria-label="Give the baby to ${name === 'You' ? 'yourself' : name}" aria-pressed="${i === 1}"><svg viewBox="0 0 120 240" aria-hidden="true">${armless(whole(id))}</svg><b>${name}</b></button>`).join('')}${extra(11, 1)}${extra(6, 2)}
    <span class="by__now">${BABY}</span><p class="by__q" aria-hidden="true"><span class="tk-b">${TALK.claude}</span></p></div>
  <i class="by__fl" aria-hidden="true"></i><div class="tk-f">${say(line(1), ROW.flatMap((_, i) => [line(i), line(i, true)]))}</div></div>`;

/** By itself: [at which second, to whom, and whether something is up]. */
const STORY = [[0, 0], [1.1, 1], [3.4, 3], [5.4, 3, true], [7.8, 2], [10, 4], [12.2, 5]], LEN = 14.6;
export function mount(host) {
  const el = host.querySelector('.by'), folk = [...el.querySelectorAll('.by__p')], extras = [...el.querySelectorAll('.by__x')], baby = el.querySelector('.by__now'), b = baby.querySelector('.by__b'), mouth = baby.querySelector('.by__mouth'), talk = el.querySelector('.by__q'), says = el.querySelector('.tk-say span');
  let at = 1, from = 1, k = 1, up = false, held = false, next = 0, last = 0, since = 9, scene;
  const middle = (i) => folk[i].offsetLeft + folk[i].offsetWidth / 2;
  const give = (i, smell = false) => { if (i !== at) { from = at; at = i; k = STILL ? 1 : 0; } up = smell; since = 0; paint(); };
  const paint = () => { const [id] = ROW[at]; baby.style.setProperty('--c', cloth(id)); baby.style.setProperty('--h', skin(id)); folk.forEach((p, i) => { p.setAttribute('aria-pressed', String(i === at)); p.toggleAttribute('data-has', i === at && k >= 1); }); talk.firstElementChild.textContent = up ? UP : TALK[id]; baby.toggleAttribute('data-up', up); mouth.setAttribute('d', up ? 'M37 63q5 -4 10 0' : 'M37 61q5 5 10 0'); tell(says, line(at, up)); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    since += dt; if (!held && !STILL) { const u = t % LEN; if (u < last) next = 0; last = u; while (next < STORY.length && u >= STORY[next][0]) { give(STORY[next][1], STORY[next][2]); next += 1; } }
    const far = Math.max(1, Math.abs(at - from)); if (k < 1) { k = Math.min(1, k + dt / (0.3 + far * 0.13)); if (k >= 1) paint(); } const e = ease(k), size = folk[0].offsetWidth, x = lerp(middle(from), middle(at), e), rock = isPerson(ROW[at][0]) || k < 1 ? Math.sin(t * 1.6) * 1.5 : Math.sin(t * 3.4) * 6;
    baby.style.transform = `translate(${x.toFixed(1)}px, ${(-Math.abs(Math.sin(e * Math.PI * far)) * size * 0.07).toFixed(1)}px)`; baby.toggleAttribute('data-go', k < 1); b.style.transform = `rotate(${(STILL ? 0 : rock).toFixed(1)}deg)`;
    talk.style.left = `${clamp(x, 80, el.offsetWidth - 80).toFixed(0)}px`; talk.toggleAttribute('data-on', k >= 1 && (STILL || since > 0.15));
    const shy = up && k >= 1; folk.forEach((p, i) => { p.firstElementChild.style.transform = shy ? `rotate(${i === at ? 0 : Math.sign(i - at) * (Math.abs(i - at) === 1 ? 11 : 6)}deg)` : ''; }); extras.forEach((p) => { p.firstElementChild.style.transform = shy ? `rotate(${Math.sign(+p.dataset.side) * 4}deg)` : ''; });
  } });
  paint(); folk.forEach((p, i) => { p.onclick = () => { held = true; give(i); scene.redraw(); }; });
}
