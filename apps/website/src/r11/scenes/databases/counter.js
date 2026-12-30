// The bakery's glass counter, and four who would like to take something out of it. Everybody can look. Whether the glass opens is up to
// the rule of that database: it stays shut, somebody has to ring for you first, or it slides away.
import { mark } from '../markup.js';
import { STILL, press, set, timeline } from '../scene.js';
import { bread } from './bread.js';

/* The one access decision, as in packages/databases/src/access.ts: a person writes when the owner of the database says so; an agent (Bots
   included) gets the lesser of its person's access and the database's agent level. People and shop are examples. */
const PLACES = [
  { name: 'Production', editors: ['Priya'], agents: 'read' },
  { name: 'Staging', editors: ['Priya', 'Jonas'], agents: 'ask' },
  { name: 'Your laptop', editors: ['Priya'], agents: 'free' },
];
const ASKERS = [
  { name: 'Priya', sub: 'On-call this week', art: '<i>P</i>', bread: 1 }, { name: 'Claude Code', sub: 'Works for Priya', boss: 'Priya', art: mark('claude'), bread: 2 },
  { name: 'Jonas', sub: 'Project member', art: '<i>J</i>', bread: 5 }, { name: 'Release captain', sub: 'Jonas’s Bot', boss: 'Jonas', art: mark('codex'), bread: 7 },
];
function decide(place, { name, boss }) {
  const may = place.editors.includes(boss || name);
  if (!may) return ['no', 'Read only', boss ? `Never more than ${boss} can do, and ${boss} isn’t an editor here.` : 'Not one of the people who can edit this database.'];
  if (boss && place.agents === 'read') return ['no', 'Read only', 'Agents can read this database and never change it.'];
  if (boss && place.agents === 'ask') return ['ask', 'Asks first', 'Waits on an approval card that shows the exact SQL.'];
  return ['yes', 'Can edit', boss ? 'You chose no approval for this database.' : 'Changes are reviewed before they apply.'];
}
const BELL = '<svg class="gl__bell" viewBox="0 0 48 34" aria-hidden="true"><path d="M21 5h6v5h-6z" fill="#8a6a2c"/><circle cx="24" cy="5" r="4" fill="#f2c869"/><path d="M6 27C6 15 13 9 24 9s18 6 18 18z" fill="#e3ab3f"/><path d="M12 23c1-6 5-9 10-10" fill="none" stroke="#fbe3a3" stroke-width="3" stroke-linecap="round"/><path d="M3 27h42v5H3z" fill="#8a6a2c"/></svg>';
const BACK = [2, 1, 4, 6, 5, 3, 7, 1, 2, 6, 4, 5, 1, 7, 2, 3, 6, 5, 1, 2, 4, 7, 6, 1];
/** Seconds: when somebody's turn starts, how long the glass takes to answer, and how long one database is shown. */
const TURN = 0.6, ANSWER = 0.4, STAY = 7.5;

export const html = `<div class="gl"><div class="gl__k" role="group" aria-label="Which database">${PLACES.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}</div>
  <div class="gl__b" aria-hidden="true">${BACK.map((id) => bread(id)).join('')}</div>
  <ul>${ASKERS.map((a) => { const [verdict, label, why] = decide(PLACES[0], a); return `<li data-v="${verdict}" data-s="done"><div class="gl__c"><span class="gl__g">${bread(a.bread)}</span><span class="gl__w"></span>${BELL}</div><div class="gl__who"><span class="gl__a">${a.art}</span><p><b>${a.name}</b><span>${a.sub}</span></p></div><p class="gl__v"><b>${label}</b><span>${why}</span></p><button type="button" class="go">Say yes</button></li>`; }).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.gl'), keys = [...el.querySelectorAll('.gl__k button')], folk = [...el.querySelectorAll('li')], yes = folk.map((li) => li.querySelector('.go')); let place = 0, since = 0, held = false;
  const go = (i) => { place = i; since = scene ? scene.t : 0; press(keys, i); folk.forEach((li, k) => { const [verdict, label, why] = decide(PLACES[i], ASKERS[k]); li.dataset.v = verdict; li.dataset.s = STILL ? 'done' : 'wait'; li.removeAttribute('data-yes'); set(li.querySelector('.gl__v b'), label); set(li.querySelector('.gl__v span'), why); yes[k].inert = verdict !== 'ask'; }); };
  let scene; go(0);
  scene = timeline({ el, still: 0, frame(t) {
    if (STILL) return; const u = t - since; if (!held && u > STAY) { go((place + 1) % PLACES.length); return; }
    folk.forEach((li, k) => { const v = u - 0.1 - k * TURN, next = v < 0 ? 'wait' : v < ANSWER ? 'reach' : 'done'; if (li.dataset.s !== next) li.dataset.s = next; });
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; go(i); }; });
  yes.forEach((b, i) => { b.onclick = () => { held = true; folk[i].toggleAttribute('data-yes', true); b.inert = true; set(folk[i].querySelector('.gl__v b'), 'You said yes'); }; });
}
