// A party, and a cat that has fallen asleep on somebody's arm and must not wake up. It goes from one to the next, there is never a moment when
// nobody has it, and its bag goes along with the brush and the mouse. An agent starts rocking at once; a person is asked first. And when it opens
// one eye and there is a question, everybody bends down to look, and the question comes to you.
import { STILL, ease, lerp, timeline } from '../scene.js';
import { INK, PEOPLE, person, somebody } from '../teams/people.js';
import { inner, isPerson, say, tell, whole } from './parts.js';

const ROW = [['ben', 'Ben'], ['claude', 'Claude'], ['maya', 'You'], ['codex', 'Codex'], ['jonas', 'Jonas'], ['opencode', 'OpenCode'], ['priya', 'Priya']], YOU = 2;
const armless = (svg) => svg.replace(/<path d="M31 106c/, '<path class="by__arm" d="M31 106c').replace(/<circle cx="26" cy="154"/, '<circle class="by__arm" cx="26" cy="154"').replace(/<path d="M90 106c/, '<path class="by__arm" d="M90 106c').replace(/<circle cx="95" cy="154"/, '<circle class="by__arm" cx="95" cy="154"');
const cloth = (id) => (isPerson(id) ? PEOPLE[id].cloth : '#55514a'), skin = (id) => (isPerson(id) ? ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'][PEOPLE[id].skin] : INK[id]);
/** What goes along: the cat and its bag. The arms belong to whoever holds it. */
const CAT = `<svg class="by__cat" viewBox="0 0 150 130" aria-hidden="true"><g class="by__zz" fill="none" stroke="#a9b4ff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M22 36h9l-9 10h9"/><path d="M6 18h12L6 32h12"/></g>
  <g class="by__bag"><path d="M112 78c2 12 6 14 8 20" stroke="#8a5a34" stroke-width="4" fill="none"/><path d="M112 92V76" stroke="#d9a25e" stroke-width="6" stroke-linecap="round"/><path d="M104 66h17v11h-17z" fill="#d9a25e"/><path d="M106 66v-7M110.5 66v-7M115 66v-7M119 66v-7" stroke="#fdf9ef" stroke-width="2.6"/><path d="M98 96h44l-4 32h-36z" fill="#3f8f86"/><path d="M98 96h44l-1 8H99z" fill="#2f726b"/><path d="M120 97c0-13 20-13 20 0z" fill="#b9b4c4"/><circle cx="138" cy="87" r="4.5" fill="#d99aa6"/><circle cx="135" cy="93" r="1.4" fill="#2a1c10"/></g>
  <g class="by__b"><path class="by__tail" d="M118 74c20-2 24-22 12-32" fill="none" stroke="#e39a4c" stroke-width="12" stroke-linecap="round"/><path d="M34 82c0-34 88-42 94-6 3 20-14 28-46 28S34 100 34 82z" fill="#fbeed8"/><path d="M74 55c22-6 50 0 54 21 1 8-2 14-8 18-22 2-40-14-46-39z" fill="#e39a4c"/><path d="M88 56l4 11M100 57l2 11M112 61l-1 10" stroke="#c67a2e" stroke-width="4" stroke-linecap="round"/><path d="M54 92v20M68 95v18" stroke="#fbeed8" stroke-width="11" stroke-linecap="round"/>
    <path d="M20 58l1-22 16 11zM62 56l-3-21-15 12z" fill="#e39a4c"/><path d="M24 50l1-8 7 5zM57 49l-2-8-6 5z" fill="#f0b9a4"/><path d="M17 66c0-15 10-23 24-23s24 8 24 23-10 21-24 21-24-6-24-21z" fill="#fbeed8"/><path d="M43 43c13 0 22 8 22 22-13 2-22-8-22-22z" fill="#e39a4c"/><path d="M38 70h7l-3.5 4z" fill="#d9786a"/><path d="M41.5 74q-3 5-7 2M41.5 74q3 5 7 2" fill="none" stroke="#2a1c10" stroke-width="2" stroke-linecap="round"/><path d="M10 70l12 2M11 79l11-2M73 70l-12 2M72 79l-11-2" stroke="#b9a68a" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M27 64q4.5 4 9 0" fill="none" stroke="#2a1c10" stroke-width="2.6" stroke-linecap="round"/><path class="by__shut" d="M47 64q4.5 4 9 0" fill="none" stroke="#2a1c10" stroke-width="2.6" stroke-linecap="round"/><g class="by__open"><circle cx="51.5" cy="63" r="6.4" fill="#d8ee7a"/><ellipse cx="51.5" cy="63" rx="1.9" ry="5" fill="#1d1a16"/></g></g>
  <g class="by__hold"><path d="M14 78c-2 20 14 28 40 25" fill="none" stroke="var(--c)" stroke-width="16" stroke-linecap="round"/><path d="M130 74c4 24-22 32-46 30" fill="none" stroke="var(--c)" stroke-width="16" stroke-linecap="round"/><circle cx="60" cy="103" r="8" fill="var(--h)"/><circle cx="80" cy="104" r="8" fill="var(--h)"/></g></svg>`;
const LINE = {
  agent: (n) => `<b>${n} has it.</b> An agent starts as soon as the task can start.`, person: (n) => `<b>${n} has it.</b> A person is asked, and nothing starts by itself.`,
  you: () => '<b>You took it back.</b> It’s yours until you give it to somebody.', up: (n) => `<b>${n} has a question.</b> It comes to you, and the task stays where it is.`,
};
const line = (i, up) => LINE[up ? 'up' : i === YOU ? 'you' : isPerson(ROW[i][0]) ? 'person' : 'agent'](ROW[i][1]);
const TALK = { ben: 'Hello, sleepyhead.', claude: 'Shh. I’ve got it.', maya: 'Come here, you.', codex: 'Got it. On tiptoe.', jonas: 'Let me put my cup down.', opencode: 'I’ve got it. Shh.', priya: 'Of course. Give it here.' }, UP = 'Er… is it allowed fish?';
const extra = (n, side) => `<span class="by__x" data-side="${side}" aria-hidden="true"><svg viewBox="0 0 120 240">${inner(person(somebody(n), { full: true }))}</svg></span>`;

export const html = `<div class="by"><i class="by__flags" aria-hidden="true"></i><div class="by__s">${extra(4, -2)}${extra(9, -1)}
    ${ROW.map(([id, name], i) => `<button type="button" class="by__p" aria-label="Give the cat to ${name === 'You' ? 'yourself' : name}" aria-pressed="${i === 1}"><svg viewBox="0 0 120 240" aria-hidden="true">${armless(whole(id))}</svg><b>${name}</b></button>`).join('')}${extra(11, 1)}${extra(6, 2)}
    <span class="by__now">${CAT}</span><p class="by__q" aria-hidden="true"><span class="tk-b">${TALK.claude}</span></p></div>
  <i class="by__fl" aria-hidden="true"></i><div class="tk-f">${say(line(1), ROW.flatMap((_, i) => [line(i), line(i, true)]))}</div></div>`;

/** By itself: [at which second, to whom, and whether something is up]. */
const STORY = [[0, 0], [1.1, 1], [3.4, 3], [5.4, 3, true], [7.8, 2], [10, 4], [12.2, 5]], LEN = 14.6;
export function mount(host) {
  const el = host.querySelector('.by'), folk = [...el.querySelectorAll('.by__p')], extras = [...el.querySelectorAll('.by__x')], cat = el.querySelector('.by__now'), b = cat.querySelector('.by__b'), talk = el.querySelector('.by__q'), says = el.querySelector('.tk-say span');
  let at = 1, from = 1, k = 1, up = false, held = false, next = 0, last = 0, since = 9, scene;
  const middle = (i) => folk[i].offsetLeft + folk[i].offsetWidth / 2;
  const give = (i, awake = false) => { if (i !== at) { from = at; at = i; k = STILL ? 1 : 0; } up = awake; since = 0; paint(); };
  const paint = () => { const [id] = ROW[at]; cat.style.setProperty('--c', cloth(id)); cat.style.setProperty('--h', skin(id)); folk.forEach((p, i) => { p.setAttribute('aria-pressed', String(i === at)); p.toggleAttribute('data-has', i === at && k >= 1); }); talk.firstElementChild.textContent = up ? UP : TALK[id]; cat.toggleAttribute('data-up', up); tell(says, line(at, up)); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    since += dt; if (!held && !STILL) { const u = t % LEN; if (u < last) next = 0; last = u; while (next < STORY.length && u >= STORY[next][0]) { give(STORY[next][1], STORY[next][2]); next += 1; } }
    const far = Math.max(1, Math.abs(at - from)); if (k < 1) { k = Math.min(1, k + dt / (0.3 + far * 0.13)); if (k >= 1) paint(); } const e = ease(k), size = folk[0].offsetWidth, x = lerp(middle(from), middle(at), e), rock = isPerson(ROW[at][0]) || k < 1 ? Math.sin(t * 1.6) * 1 : up ? 0 : Math.sin(t * 3) * 3.5;
    cat.style.transform = `translate(${x.toFixed(1)}px, ${(-Math.abs(Math.sin(e * Math.PI * far)) * size * 0.07).toFixed(1)}px)`; cat.toggleAttribute('data-go', k < 1); b.style.transform = `rotate(${(STILL ? 0 : rock).toFixed(1)}deg)`;
    talk.style.left = `${x.toFixed(0)}px`; const words = talk.firstElementChild, over = Math.max(0, x - 24 + words.offsetWidth + 10 - el.offsetWidth); words.style.marginLeft = `${-over.toFixed(0)}px`; words.style.setProperty('--tail', `${(18 + over).toFixed(0)}px`); // whole at the right edge of a phone, its tail still at whoever speaks
    talk.toggleAttribute('data-on', k >= 1 && (STILL || since > 0.15));
    const near = up && k >= 1; folk.forEach((p, i) => { p.firstElementChild.style.transform = near ? `rotate(${i === at ? 0 : Math.sign(at - i) * (Math.abs(i - at) === 1 ? 7 : 5)}deg)` : ''; }); extras.forEach((p) => { p.firstElementChild.style.transform = near ? `rotate(${-Math.sign(+p.dataset.side) * 4}deg)` : ''; });
  } });
  paint(); folk.forEach((p, i) => { p.onclick = () => { held = true; give(i); scene.redraw(); }; });
}
