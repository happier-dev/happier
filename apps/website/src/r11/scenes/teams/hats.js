// One setting, chosen in several places, as hats on one head: the Team's cap, your own woolly hat, the bakery project's, a preset's, and a
// paper one for a single step. The hat on top is the choice that counts, and lifting it off shows whose is underneath. Fix it for the
// Team, and a hard hat goes over all of them, everybody's.
import * as A from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, timeline } from '../scene.js';
import { agent } from './people.js';

/** A hat stands on y = 0 with its middle at x = 0, as wide as a head (62). `up` is how much higher the next one sits. */
const HATS = {
  team: { up: 25, art: '<path d="M-33 1C-33-40 33-40 33 1z" fill="#2f5bb8"/><path d="M-33 1C-33-40 33-40 33 1" fill="none"/><path d="M8-1h36c10 0 10 9 0 8-14-2-24-3-38-2z" fill="#234793"/><circle cy="-31" r="3" fill="#234793"/><path d="M-9-17h18M-9-11h12" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".9"/>' },
  me: { up: 34, art: '<path d="M-32-5C-34-46 34-46 32-5z" fill="#d8574b"/><path d="M-20-33l-3 27M-7-36l-1 30M7-36l1 30M20-33l3 27" stroke="#b8423a" stroke-width="3"/><rect x="-36" y="-11" width="72" height="13" rx="6.5" fill="#f3e7d6"/><circle cy="-39" r="9" fill="#f3e7d6"/>' },
  project: { up: 55, art: '<path d="M-29 0v-24c-19-3-17-29 3-28 2-17 25-19 31-7 13-9 30 1 25 14 13 5 9 20-1 21V0z" fill="#fffdf8"/><path d="M-13-22v-14M1-21v-17M15-22v-13" stroke="#d9d0c2" stroke-width="2.4" stroke-linecap="round"/><path d="M-29-15h58V0h-58z" fill="#efe7da"/>' },
  preset: { up: 32, art: '<path d="M-31-3C-32-46 32-46 31-3z" fill="#8a6a45"/><path d="M-22-28 24-8M-29-16 4-2M-8-36l38 17M22-30-20-6M29-17-2-1M8-36l-37 21" stroke="#5f4529" stroke-width="2.2" opacity=".65"/><path d="M-26-6c-16 0-26 6-27 11 9 3 24 1 34-4zM26-6c16 0 26 6 27 11-9 3-24 1-34-4z" fill="#6e5234"/><path d="M0-37c-7-8-15-8-15-2s9 6 15 2c6 4 15 4 15-2s-8-6-15 2z" fill="#4a3520"/>' },
  step: { up: 50, art: '<path d="M-21 1 0-49 21 1c-12 6-30 6-42 0z" fill="#f28ab2"/><path d="M-16-10c9 5 21 5 31 0M-10-25c6 4 13 4 19 0" fill="none" stroke="#ffe27a" stroke-width="5"/><g stroke="#7fd3c4" stroke-width="3.4" stroke-linecap="round"><path d="M0-49-9-57M0-49v-12M0-49l9-8"/></g>' },
  fixed: { up: 0, art: '<path d="M-37 0C-38-49 38-49 37 0z" fill="#f2742b"/><path d="M-7-37c0-5 14-5 14 0V0H-7z" fill="#ff9a56"/><path d="M-46-1C-46-7 46-7 46-1c0 7-92 7-92 0z" fill="#d95f1b"/><path d="M-36-7h72" stroke="#fff" stroke-width="4" opacity=".75"/>' },
  straw: { up: 24, art: '<path d="M-25-2C-26-36 26-36 25-2z" fill="#ecd08a"/><path d="M-26-10h52v9h-52z" fill="#3f9b74"/><ellipse rx="52" ry="7" fill="#ddba69"/>' },
  beret: { up: 20, art: '<path d="M-31 1c-16-14-3-29 24-29 32 0 50 17 35 27-8 5-46 7-59 2z" fill="#8d6bd1"/><path d="M-2-27c0-5 3-8 6-9" stroke="#8d6bd1" stroke-width="4" stroke-linecap="round" fill="none"/>' },
  crown: { up: 28, art: '<path d="M-29 0v-29l14 13L0-34l15 18 14-13V0z" fill="#f7cf55"/><path d="M-29-8h58V0h-58z" fill="#dba92f"/><circle cx="-14" cy="-4" r="2.6" fill="#d8574b"/><circle cx="14" cy="-4" r="2.6" fill="#4a7fd6"/>' },
};
const ORDER = ['team', 'me', 'straw', 'beret', 'crown', 'project', 'preset', 'step', 'fixed'];
/** Where a choice of the middle one can be made: its button, how many rounds, and what the setting says about it. */
const PLACES = {
  team: ['The Team', 3, 'From Northstar Studio', 'the Team'], me: ['Me', 2, 'Your own choice'], project: ['The project', 5, 'From the project Rye &amp; Co.', 'the project'],
  preset: ['A preset', 4, 'From the preset Careful review', 'the preset'], step: ['One step', 1, 'From this step, Final check', 'the step'],
};
const OTHERS = { straw: [4, 'Ana'], beret: [2, 'Priya'], crown: [0, 'Ben'], team: [3, 'the Team'], project: [5, 'Rye &amp; Co.'], step: [1, 'this step'] };
const CROWD = [['codex', 'team', 'straw'], ['claude', 'team'], ['antigravity', 'team', 'project'], ['opencode', 'team', 'crown'], ['claude', 'team', 'me', 'project'], ['codex', 'team', 'beret'], ['antigravity', 'team', 'project', 'step'], ['opencode', 'team'], ['claude', 'team', 'straw']], MID = 4;

/** Where every hat of a figure is: the ones it wears on top of each other, the others up in the air. */
function placed(on) {
  let y = 34; const at = {};
  for (const id of ORDER) { const worn = on.has(id); at[id] = [worn, y]; if (worn) y -= HATS[id].up; }
  return at;
}
const style = ([worn, y], n) => (worn ? `transform:translate(60px,${y}px) rotate(${[0, -3, 3, -4, 2, 2, -3, 5, 0][n]}deg)` : `transform:translate(${n % 2 ? 92 : 30}px,${y - 90}px) rotate(${n % 2 ? 30 : -30}deg);opacity:0`);
const top = (on) => ORDER.filter((id) => id !== 'fixed' && on.has(id)).at(-1);
const rounds = (n) => `${n || 'No'} round${n === 1 ? '' : 's'}`;
const label = (on) => { const [n, who] = on.has('fixed') ? [3, 'fixed'] : OTHERS[top(on)]; return `<b>${rounds(n)}</b><small>${who}</small>`; };

/** The setting itself, as every settings page draws it. */
function setting(on) {
  const have = ORDER.filter((id) => PLACES[id] && on.has(id)), id = have.at(-1), below = have.at(-2), fixed = on.has('fixed');
  const [, n, from] = fixed ? PLACES.team : id ? PLACES[id] : ['', 3, 'Nobody has chosen. This is what Happier starts with'];
  return `<ul class="aui-group__sheet">${A.row({ title: 'Rounds of fixing before it asks you', sub: fixed ? 'Fixed by Northstar Studio. Maya can change it' : from, right: `<span class="ht__v">${n}</span>` })}</ul><p>${fixed ? 'Your own choices are kept underneath.' : below ? `<button type="button" data-undo>${below === 'me' ? 'Use your own' : `Use the one from ${PLACES[below][3]}`}</button>` : 'The closest choice counts.'}</p>`;
}
const START = new Set(['team', 'me', 'project']);
/** Every state the setting can be in, so its place never changes size. */
const STATES = [['team'], ['team', 'preset'], ['team', 'me', 'project'], ['fixed']].map((s) => setting(new Set(s)).replaceAll('<button type="button" data-undo>', '<span>').replaceAll('</button>', '</span>'));

const figure = ([id, ...hats], i) => { const on = new Set(hats), at = placed(on), own = i === MID; return `<li${own ? ' data-own' : ''} data-far="${Math.abs(i - MID)}"><div>${agent(id)}<svg viewBox="0 0 120 132" aria-hidden="true"><g style="--n:${i}">${ORDER.filter((h) => own ? PLACES[h] || h === 'fixed' : on.has(h) || h === 'fixed').map((h) => `<g data-h="${h}" style="${style(at[h], ORDER.indexOf(h))}">${HATS[h].art}</g>`).join('')}</g></svg></div>${own ? '' : `<p>${label(on)}</p>`}</li>`; };
const small = (id) => `<svg viewBox="-56 -62 112 72" aria-hidden="true">${HATS[id].art}</svg>`;

export const html = `<div class="ht"><ol>${CROWD.map(figure).join('')}</ol>
  <div class="ht__set aui ed-reserve"><div aria-live="polite">${setting(START)}</div>${reserveHTML(STATES, 'div')}</div>
  <div class="ht__k" role="group" aria-label="Where the choice is made">${Object.entries(PLACES).map(([id, [name]]) => `<button type="button" data-id="${id}" aria-pressed="${START.has(id)}">${small(id)}${name}</button>`).join('')}<button type="button" data-id="fixed" aria-pressed="false">${small('fixed')}Fix it for the Team</button></div></div>`;

/** What plays by itself: a hat more or a hat less, every 1.7 seconds. */
const PLAY = ['-preset', '+preset', '+step', '-step', '-preset', '-project', '+project', '+fixed', '', '-fixed'];

export function mount(host) {
  const el = host.querySelector('.ht'), rows = [...el.querySelectorAll('ol > li')], wears = CROWD.map(([, ...hats]) => new Set(hats)), card = el.querySelector('.ht__set > div'), keys = [...el.querySelectorAll('.ht__k button')];
  let held = false, last = -1;
  const own = wears[MID];
  const draw = () => {
    rows.forEach((li, i) => { const at = placed(wears[i]); li.querySelectorAll('[data-h]').forEach((g) => { g.style.cssText = style(at[g.dataset.h], ORDER.indexOf(g.dataset.h)); }); if (i !== MID) li.querySelector('p').innerHTML = label(wears[i]); });
    keys.forEach((k) => k.setAttribute('aria-pressed', String(own.has(k.dataset.id)))); card.innerHTML = setting(own);
    const undo = card.querySelector('[data-undo]'); if (undo) undo.onclick = () => { held = true; turn(top(own)); el.querySelector('[data-undo], .ht__k button').focus({ preventScroll: true }); };
  };
  const turn = (id, on = !own.has(id)) => { for (const w of id === 'fixed' ? wears : [own]) w[on ? 'add' : 'delete'](id); draw(); };
  keys.forEach((k) => { k.onclick = () => { held = true; turn(k.dataset.id); }; });
  draw();
  timeline({ el, len: PLAY.length * 1.7, frame(t) { const i = Math.floor(t / 1.7 + 0.4) % PLAY.length; if (held || STILL || i === last) return; last = i; if (PLAY[i]) turn(PLAY[i].slice(1), PLAY[i][0] === '+'); } });
}
