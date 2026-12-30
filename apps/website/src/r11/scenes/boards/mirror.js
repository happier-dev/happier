// A hall with a mirror and a photo beside it. A live widget is the mirror: whoever stands in front of it sees their own, read through
// their own account. A snapshot is the photo: the same for everybody, and it stays as it was.
import { PEOPLE, person } from '../teams/people.js';
import { STILL, press, timeline } from '../scene.js';
import { more, tick } from './parts.js';

const WHO = [
  { id: 'maya', n: 3, rows: [['Checkout retries', 2], ['Price list', 1]], says: '<b>Maya sees Maya’s.</b> The widget reads through her GitHub account.' }, { id: 'sam', n: 7, rows: [['Search page', 4], ['Docs links', 3]], says: '<b>Sam sees Sam’s.</b> Same widget, his own account. Never Maya’s.' },
  { id: 'ben', says: '<b>Ben hasn’t connected GitHub.</b> So the glass stays blind until he does. The photo he can see.' },
], START = 0;
const HEADS = { maya: '<path d="M32 52c-4-44 60-44 56 0l5 44c-15 9-51 9-66 0z" fill="#3b2a20"/><path d="M60 22v72M46 28q-6 30-4 66M74 28q6 30 4 66" stroke="#2a1d15" stroke-width="2" fill="none" opacity=".6"/>', sam: '<path d="M38 50h44v12c0 26-44 26-44 0z" fill="#7a4a26"/><path d="M34 46c-3-38 55-38 52 0z" fill="#d8574b"/><rect x="31" y="40" width="58" height="12" rx="6" fill="#b8423a"/><circle cx="60" cy="16" r="7" fill="#b8423a"/>', ben: '<circle cx="37" cy="54" r="5" fill="#8a5636"/><circle cx="83" cy="54" r="5" fill="#8a5636"/><path d="M38 48c0-36 44-36 44 0v8c0 30-44 30-44 0z" fill="#8a5636"/><path d="M37 50q-3 0-6 3M83 50q3 0 6 3" stroke="#1f1c1a" stroke-width="2.4"/>' };
const SKIN = { maya: '#e0a87e', sam: '#f3cfb3', ben: '#8a5636' };
/** The same person from behind, on their way into the mirror. */
const back = (id) => `<svg class="pp" viewBox="0 0 120 240" aria-hidden="true"><path d="M50 150v76M71 150v76" stroke="#2c3242" stroke-width="18" stroke-linecap="round"/><path d="M41 236c0-9 18-9 18 0zM62 236c0-9 19-9 19 0z" fill="#17161a"/><path d="M31 106c-7 16-8 30-5 46M90 106c7 16 8 30 5 46" fill="none" stroke="${PEOPLE[id].cloth}" stroke-width="15" stroke-linecap="round"/><circle cx="26" cy="154" r="7.5" fill="${SKIN[id]}"/><circle cx="95" cy="154" r="7.5" fill="${SKIN[id]}"/><rect x="52" y="68" width="16" height="22" rx="8" fill="${SKIN[id]}"/><path d="M26 150v-52c0-14 14-19 26-19h16c12 0 26 5 26 19v52c0 14-68 14-68 0z" fill="${PEOPLE[id].cloth}"/>${HEADS[id]}</svg>`;
const GH = '<header><b>My open reviews</b><span>Live</span>', live = (w) => `${GH}${more}</header>${w.n ? `<p class="wg__n"><b data-n="${w.n}">${w.n}</b></p><ul class="wg__r">${w.rows.map(([n, c]) => `<li><span>${n}</span><em>${c}</em></li>`).join('')}</ul><footer>${PEOPLE[w.id].name}’s GitHub</footer>` : '<p class="mi__c">Connect GitHub to see your own.</p><footer>No account yet</footer>'}`;

export const html = `<div class="mi" data-w="${WHO[START].id}"><div class="mi__h"><div class="mi__m"><div class="mi__g">${WHO.map((w) => `<div class="mi__r" data-i="${w.id}">${person(w.id, { full: true })}<article>${live(w)}</article></div>`).join('')}<i class="mi__f"></i></div><p>Live widget</p></div>
    <div class="mi__b">${WHO.map((w) => `<div data-i="${w.id}">${back(w.id)}</div>`).join('')}</div>
    <div class="mi__p"><article><header><b>Release gate</b><span>Snapshot</span></header><ul class="wg__c"><li>${tick}Typecheck</li><li>${tick}Unit, 142 tests</li><li>${tick}E2E, 38 tests</li></ul><footer>As of 14:28, posted by Maya</footer></article><p>Snapshot</p></div>
    <div class="mi__q" role="group" aria-label="Who looks">${WHO.map((w, i) => `<button type="button" aria-pressed="${i === START}" data-i="${w.id}">${person(w.id, { full: true })}<b>${PEOPLE[w.id].name}</b></button>`).join('')}</div></div>
  <p class="mi__t" aria-live="polite">${WHO.map((w, i) => `<span${i === START ? ' data-on' : ''}>${w.says}</span>`).join('')}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mi'), keys = [...el.querySelectorAll('button')], says = [...el.querySelectorAll('.mi__t span')]; let at = START, since = 0, now = 0, held = false;
  const go = (i) => { at = i; since = now; press(keys, i); says.forEach((s, k) => s.toggleAttribute('data-on', k === i)); el.dataset.w = WHO[i].id; };
  keys.forEach((k, i) => { k.onclick = () => { held = true; go(i); }; });
  timeline({ el, frame(t) { now = t; if (!STILL && !held && t - since > (since ? 3.4 : 0.6)) go((at + 1) % WHO.length); } });
}
