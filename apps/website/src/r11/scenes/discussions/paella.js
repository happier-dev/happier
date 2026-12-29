// A long table in the garden. What people said goes into the pan, as much of it as you pick, and an agent cooks. Before anybody gets a plate it
// holds the spoon out to you: serve it, or send it back. What you left out stays out, and the cook can only taste what is in there.
// Truth: plans/2026-12-27-agents-at-work/12 U2 and CONTRACT 11 row 18: chosen messages with their authors become a Task; the result returns as a
// draft that only the person who asked can see, with Decline and Post.
import { reserveHTML } from '../../engines/reserve.js';
import { PEOPLE, person, somebody } from '../teams/people.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { stand } from './cast.js';

/** Who said what, and what it is in the pan: a colour and a shape. */
const SAID = [
  ['jonas', 'Fridays are down.', '#e2574a', '<path d="M-13 0c0-16 26-16 26 0-4 12-22 12-26 0z"/><path d="M-6-10q6-8 12 0" stroke="#3f8a4d" stroke-width="4" fill="none"/>'],
  ['priya', 'Only after six, I think.', '#4fa35c', '<circle cx="-9" r="7"/><circle cx="4" cy="-4" r="7"/><circle cx="11" cy="6" r="7"/>'],
  ['ben', 'The app shows old prices.', '#f08a4b', '<path d="M-14 4C-14-18 14-18 14 2c0 8-6 10-8 4 2-12-14-12-12 0 0 8-8 6-8-2z"/>'],
  ['ana', 'Who took my mug?', '#7a8bd8', '<path d="M-11-10h18v16c0 8-18 8-18 0z"/><path d="M7-5c10-2 10 12 0 10" stroke="#7a8bd8" stroke-width="4" fill="none"/>'],
];
const taste = (on) => `${on[2] ? 'After six, the app still shows last year’s prices. That’s why.' : on[0] || on[1] ? 'Orders drop on Friday evenings. Why, I can’t tell from this.' : 'There isn’t much in here.'}${on[3] ? ' And Ben has the mug.' : ''}`;
const NOTE = { cook: 'Claude Code is cooking', draft: 'Only you see this', served: 'Posted for everybody', no: 'Sent back. Nobody else saw it.' }, FIRST = [true, true, true, false], EVERY = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => taste([n & 1, 0, n & 2, n & 4]));
const plate = '<svg class="dpa__pl" viewBox="0 0 110 40" aria-hidden="true"><ellipse cx="55" cy="24" rx="52" ry="14" fill="#fff" stroke="#d6cfc4" stroke-width="2"/><g class="dpa-food"><ellipse cx="55" cy="20" rx="34" ry="11" fill="#f4b731"/><circle cx="42" cy="16" r="5" fill="#e2574a"/><circle cx="58" cy="14" r="4" fill="#4fa35c"/><path d="M64 20c2-10 14-8 13 0" fill="none" stroke="#f08a4b" stroke-width="5"/></g></svg>';
const guest = (i) => { const [who, text] = SAID[i]; return `<li data-who="${who}"><button type="button" aria-pressed="${FIRST[i]}"><small>${PEOPLE[who].name}</small>${text}</button><span aria-hidden="true">${person(who)}</span>${plate}</li>`; };
const extra = (n) => `<li class="dpa__e" aria-hidden="true"><span>${person(somebody(n))}</span>${plate}</li>`;
const HAT = '<svg class="dpa__hat" viewBox="0 0 100 70" aria-hidden="true"><path d="M16 66V42C-10 38 0 6 26 14 34-6 68-6 74 14c26-8 36 24 10 28v24z" fill="#fffdf8" stroke="#ddd2c0" stroke-width="3"/></svg>';
const PAN = `<svg class="dpa__pan" viewBox="0 0 400 120" overflow="visible" aria-hidden="true"><path d="M14 52h-34M386 52h34" stroke="#2c2a30" stroke-width="13" stroke-linecap="round"/><path d="M6 50c10 74 378 74 388 0z" fill="#3a3740"/><ellipse cx="200" cy="50" rx="194" ry="42" fill="#4a4651"/><ellipse cx="200" cy="51" rx="178" ry="34" fill="#f4b731"/><g fill="#e39d1c">${Array.from({ length: 34 }, (_, i) => `<ellipse cx="${46 + ((i * 97) % 308)}" cy="${34 + ((i * 13) % 34)}" rx="6" ry="2.4" transform="rotate(${(i * 41) % 180} ${46 + ((i * 97) % 308)} ${34 + ((i * 13) % 34)})"/>`).join('')}</g>${SAID.map(([, , c, d], i) => `<g class="dpa-in" data-i="${i}"${FIRST[i] ? ' data-on' : ''} fill="${c}">${[0, 1, 2].map((k) => `<g transform="translate(${70 + ((i * 86 + k * 118) % 270)} ${40 + ((i * 7 + k * 11) % 22)}) scale(.86)">${d}</g>`).join('')}</g>`).join('')}<g class="dpa-steam" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity=".55"><path d="M130 6q-12-16 0-32t0-32"/><path d="M200 0q-12-16 0-32t0-32"/><path d="M270 6q-12-16 0-32t0-32"/></g></svg>`;

export const html = `<div class="dpa" data-s="served"><div class="dpa__s"><ul>${extra(4)}${extra(9)}${guest(0)}${guest(1)}<li class="dpa__c" aria-hidden="true">${HAT}${stand('claude')}</li><li class="dpa__y" aria-hidden="true"><span>${person('maya')}</span>${plate}</li>${guest(2)}${guest(3)}${extra(12)}${extra(17)}</ul>
    <i class="dpa__t" aria-hidden="true"></i>${PAN}<svg class="dpa__sp" viewBox="0 0 260 60" overflow="visible" aria-hidden="true"><path d="M4 40L196 26" stroke="#b9803f" stroke-width="12" stroke-linecap="round"/><ellipse cx="222" cy="24" rx="34" ry="17" fill="#c98f4c"/><ellipse cx="222" cy="20" rx="26" ry="11" fill="#f4b731"/></svg></div>
  <div class="dpa__d"><p><b>Why Fridays are down</b><small>${NOTE.served}</small></p><p class="ed-reserve"><span aria-live="polite">${taste(FIRST)}</span>${reserveHTML(EVERY)}</p><div><button type="button">Decline</button><button type="button" class="go">Post</button></div></div></div>`;

const T = { pick: 0.5, cook: 2.6, spoon: 4, serve: 7.4, end: 11.5 };
export function mount(host) {
  const el = host.querySelector('.dpa'), $ = (s) => el.querySelector(s), says = [...el.querySelectorAll('li > button')], inside = [...el.querySelectorAll('.dpa-in')], cook = $('.dpa__c'), spoon = $('.dpa__sp'), card = $('.dpa__d'), note = card.querySelector('small'), text = card.querySelector('.ed-reserve > span'), [no, yes] = card.querySelectorAll('div button');
  let on = [...FIRST], began = 0, held = false, done = '';
  const fill = (n) => { let left = n; says.forEach((b, i) => { const now = on[i] && left-- > 0; b.setAttribute('aria-pressed', String(now)); inside[i].toggleAttribute('data-on', now); }); };
  const scene = timeline({ el, frame(t) {
    let u = STILL ? (done || !held ? T.serve + 1 : T.spoon + 1) : t - began;
    if (!STILL) { if (held && !done) u = Math.min(u, T.serve - 0.1); if (!held && u > T.serve) done = 'served'; if (u > T.end) { if (held) u = T.end; else { began = t; u = 0; done = ''; } } }
    const state = u < T.spoon ? 'cook' : u < T.serve || (STILL && held && !done) ? 'draft' : done || 'served'; if (el.dataset.s !== state) { el.dataset.s = state; set(note, NOTE[state]); set(text, taste(on)); no.disabled = yes.disabled = state !== 'draft'; }
    fill(held || STILL ? 4 : Math.floor((u - T.pick) / 0.55) + 1);
    const stir = u > T.pick && u < T.spoon - 0.3, out = state === 'draft' ? ease((u - T.spoon) / 0.5) : u > T.serve ? 1 - ease((u - T.serve) / 0.3) : 0; cook.style.transform = stir ? `rotate(${(Math.sin(t * 6) * 3).toFixed(1)}deg)` : 'none';
    spoon.style.transform = out > 0 ? `translate(${(out * 46).toFixed(0)}px, ${(-out * 30).toFixed(0)}px) rotate(${(-out * 7).toFixed(0)}deg)` : `translate(${stir ? (Math.sin(t * 6) * 44).toFixed(1) : 0}px, 0) rotate(38deg)`;
  } });
  says.forEach((b, i) => { b.onclick = () => { const next = on.map((v, k) => (k === i ? !v : v)); if (!next.some(Boolean)) return; if (!held) on = next; else on = next; held = true; done = ''; el.dataset.s = ''; began = scene.t - T.cook; scene.redraw(); }; });
  const settle = (what) => { held = true; done = what; el.dataset.s = ''; began = scene.t - T.serve; scene.redraw(); }; no.onclick = () => settle('no'); yes.onclick = () => settle('served'); scene.redraw();
}
