// Lending a computer: who may use it, and what exactly that means. Give somebody another role and the list beside it changes at once;
// the last two lines never do.
import { press, set } from '../scene.js';

const ROLES = ['Can use', 'Can manage', 'Off'];
const GUESTS = [
  { av: 'MP', hue: '#c25574', name: 'Maya Park', owner: true }, { av: 'JC', hue: '#2f8f86', name: 'Jules Chen', role: 0 }, { av: 'AR', hue: '#3c6fc4', name: 'Alex Rivera', role: 1 },
  { av: 'A', hue: '#7a5bb5', name: 'Acme', team: true, sub: 'Team · All current members, including people who join later', role: 0 },
];
/** Which roles allow it. */
const RIGHTS = [['Find it in their picker, under Shared with you', [0, 1]], ['Start sessions, scripts and terminals', [0, 1]], ['Change who it is shared with', [1]], ['Change how agents run there', [1]], ['Read other people’s work on it', []], ['See your cloud keys', []]];
const TELLS = ['Uses it like their own computer, inside their own user.', 'Helps you look after it, too.', 'Can’t start new work. What is running finishes, and open terminals close.'];
const shortName = (g) => (g.team ? 'the Team' : g.name.split(' ')[0]);

export const html = `<div class="gu"><div class="gu__l"><p class="gu__h"><b>build-01</b><span>Ubuntu 24.04 · always on</span></p><ul>${GUESTS.map((g, i) => `<li${i === 1 ? ' data-on' : ''}><i style="background:${g.hue}" aria-hidden="true">${g.av}</i><p><b>${g.name}</b>${g.sub ? `<span>${g.sub}</span>` : ''}</p>${g.owner ? '<em>Owner</em>' : `<div role="group" aria-label="${g.name}">${ROLES.map((r, k) => `<button type="button" aria-pressed="${k === g.role}">${r}</button>`).join('')}</div>`}</li>`).join('')}</ul></div>
  <div class="gu__r" role="status"><p class="gu__n">What Jules can do</p><ul>${RIGHTS.map(([what, roles]) => `<li${roles.includes(0) ? ' data-ok' : ''}>${what}</li>`).join('')}</ul><p class="gu__t">${TELLS[0]}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.gu'), rows = [...el.querySelectorAll('.gu__l li')], title = el.querySelector('.gu__n'), rights = [...el.querySelectorAll('.gu__r li')], tell = el.querySelector('.gu__t');
  rows.forEach((row, i) => { const buttons = [...row.querySelectorAll('button')]; buttons.forEach((b, k) => { b.onclick = () => { press(buttons, k); rows.forEach((r) => r.toggleAttribute('data-on', r === row)); set(title, `What ${shortName(GUESTS[i])} can do`); rights.forEach((r, n) => r.toggleAttribute('data-ok', RIGHTS[n][1].includes(k))); set(tell, TELLS[k]); }; }); });
}
