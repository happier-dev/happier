// A crew in a Discussion, in the app itself (DiscussionComposerCrew): it was invited, so it is there, asleep behind the message field. Press the faces
// and they stand up for this message; send it, and the first of them answers. Send without pressing, and it goes to people: nobody opens an eye.
import { STILL, clamp, timeline, typed } from '../scene.js';
import { btn, icon, mark } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { PEOPLE, person } from '../teams/people.js';

const EYES = '<svg class="dcw__eyes" viewBox="0 0 40 40" aria-hidden="true"><path d="M10.5 13.5c1.6 2.6 5.4 2.6 7 0M22.5 13.5c1.6 2.6 5.4 2.6 7 0" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
const MEMBERS = ['claude', 'codex', 'antigravity', 'opencode', 'claude'];
const who = (id) => `<i class="dcw__f" style="--c:${PEOPLE[id].cloth}">${person(id)}</i>`;
const line = (g, name, time, text, k = '') => `<div class="dcw__m"${k ? ` data-k="${k}" hidden` : ''}>${g}<p><b>${name}</b><small>${time}</small><span>${text}</span></p></div>`;
const ASK = 'Three lines for Friday’s loaf, please.', PLAIN = 'Flour is here. Who can help me carry it?';
const LINES = {
  asleep: '<b>Marketing crew is asleep.</b> It’s in the room and uses no turns. Press the faces to wake it.', awake: '<b>Awake, for this one message.</b> Send it, or press again and they lie down.',
  working: '<b>Marketing crew is working.</b> You see it right where you write.', answered: '<b>Answered, and asleep again.</b> The next message wakes nobody unless you ask.', people: '<b>That one was for people.</b> The crew didn’t open an eye.',
};
const TO = { crew: '<b>To: Campaign lead</b>', all: '<b>To: Everyone</b><span> · now or added later</span>' };

export const html = `<div class="dcw" data-at="asleep"><div class="aui dcw__w">
    <div class="dcw__h"><p><b>Friday’s bread</b><small>3 people, 5 agents · Invited only</small></p>${btn('+ Invite')}</div>
    <div class="dcw__feed" aria-live="off">${line(who('jonas'), 'Jonas', '9:02', 'The seeded loaf is back on Friday. Who writes the post?')}${line(who('priya'), 'Priya', '9:03', 'Not me. Last time I wrote “bread”.')}<p class="dcw__ev"><i aria-hidden="true">${mark('claude', 13)}${mark('codex', 13)}</i><span>You invited Marketing crew · 5 agents. All answer when addressed.</span></p>
      ${line(who('maya'), 'You', '9:05', ASK, 'ask')}${line(`<i class="dcw__f">${mark('claude', 18)}</i>`, 'Campaign lead', '9:06', '1. She’s back, and she brought seeds.<br>2. Friday smells of sesame.<br>3. Come early. Jonas eats the first one.', 'answer')}${line(who('maya'), 'You', '9:07', PLAIN, 'plain')}</div>
    <div class="dcw__bed"><button type="button" class="dcw__crew" aria-label="Marketing crew: ask it" aria-pressed="false"><span class="dcw__l">Marketing crew is asleep</span><span class="dcw__faces" aria-hidden="true">${MEMBERS.map((id, i) => `<i style="--i:${i}">${EYES}${mark(id, 22)}</i>`).join('')}<svg class="dcw__moon" viewBox="0 0 24 24"><path d="M19.5 14.5A8 8 0 0 1 9.5 4.500a8 8 0 1 0 10 10Z" fill="currentColor"/></svg></span></button>
      <div class="dcw__c"><p class="dcw__t">${icon('send', 16)}<span class="dcw__to">${TO.all}</span></p><p class="dcw__in"><span>${PLAIN}</span></p><p class="dcw__row"><span aria-hidden="true">${icon('plus', 18)}</span><button type="button" class="dcw__send" aria-label="Send">${icon('arrowUp', 18)}</button></p></div></div>
  </div><p class="dcw__say ed-reserve"><span>${LINES.asleep}</span>${reserveHTML(Object.values(LINES))}</p></div>`;

/** By itself: when it is woken, when the message goes, and when it all begins again. The answer comes a moment after the message. */
const WAKE = 0.8, SEND = 3, LEN = 12, THINKS = 2300;
export function mount(host) {
  const el = host.querySelector('.dcw'), q = (s) => el.querySelector(s), crew = q('.dcw__crew'), label = q('.dcw__l'), to = q('.dcw__to'), field = q('.dcw__in span'), send = q('.dcw__send'), says = q('.dcw__say span'), post = (k, on) => { el.querySelector(`[data-k="${k}"]`).hidden = !on; };
  let at = 'asleep', held = false, since = 9, timer = 0, last = 0, scene;
  const show = (next) => {
    at = next; el.dataset.at = at; since = 0; const up = at === 'awake'; clearTimeout(timer);
    crew.setAttribute('aria-pressed', String(up)); crew.disabled = at === 'working'; send.disabled = at === 'working'; label.textContent = at === 'working' ? 'Marketing crew is working' : up ? '' : 'Marketing crew is asleep'; to.innerHTML = up ? TO.crew : TO.all; says.innerHTML = LINES[at];
    if (at === 'asleep') ['plain', 'ask', 'answer'].forEach((k) => post(k, false));
    if (at === 'awake') { post('ask', false); post('answer', false); post('plain', false); }
    if (at === 'people') post('plain', true);
    if (at === 'working') { post('ask', true); timer = setTimeout(() => { post('answer', true); show('answered'); scene.redraw(); }, THINKS); }
  };
  const wake = () => show(at === 'awake' ? 'asleep' : 'awake'), go = () => { if (at !== 'working') show(at === 'awake' ? 'working' : 'people'); };
  scene = timeline({ el, len: LEN, still: 0, frame(t, dt) {
    since += dt;
    if (!held && !STILL) { if (t < last) show('asleep'); else if (last < WAKE && t >= WAKE) show('awake'); else if (last < SEND && t >= SEND) go(); last = t; }
    const text = at === 'awake' ? ASK : at === 'asleep' ? PLAIN : ''; field.dataset.ph = at === 'awake' ? 'Write to Campaign lead…' : 'Write to everyone here…'; field.toggleAttribute('data-empty', !text || (!STILL && at === 'asleep' && !held));
    typed(field, !held && !STILL && at === 'asleep' ? '' : text, STILL ? 1 : clamp((since - 0.35) / 1.1));
  } });
  const press = (act) => () => { held = true; act(); scene.redraw(); }; crew.onclick = press(wake); send.onclick = press(go);
}
