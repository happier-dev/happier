// Everybody has looked for a key like this. The sofa is one chat, review, PDF or terminal; its cushions are what is folded away or far up.
// Find lifts the right ones, says what lies there, and lays them back. Press a cushion to look yourself: some only have a sock.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';
import { find, keys } from './parts.js';

const K = (s) => s.replace(/key/i, (m) => `<mark>${m}</mark>`), SOCK = 'sock', CORN = 'corn', COIN = 'coin', REMOTE = 'remote';
/** For each place five cushions: what they are, and what is under them (a line with the word in it, or something nobody was looking for). */
const PLACES = [
  { name: 'In a chat', id: 'chat', on: [['Older messages', 'Use the staging key, not the live one.'], ['Tool calls · 14', CORN], ['Folded output', '✓ rotates the key after 30 days'], ['Your question', SOCK], ['Latest answer', 'Done. The old key stops at noon.']], say: 'Find opened the older messages and the folded output by itself, on your own device.' },
  { name: 'In a review', id: 'review', on: [['cart.ts', COIN], ['session.ts · folded', '+ const key = await rotate(old);'], ['mailer.ts · folded', '− send(user, oldKey)'], ['generated · folded', CORN], ['README.md', '+ Change the key every 30 days.']], say: 'It searches every file of the change. One press on Fold again, and the review is tidy again.' },
  { name: 'In a PDF', id: 'pdf', on: [['Page 1', SOCK], ['Page 4', 'Hand in both keys when you leave.'], ['Page 9', REMOTE], ['Page 14', 'A lost key costs 40 euros.'], ['Page 22', 'The key to the cold room hangs here.']], say: 'The lease has 22 pages. You need three lines of it.' },
  { name: 'In a terminal', id: 'term', on: [['Far, far up', '$ ssh-keygen -t ed25519'], ['Further up', COIN], ['A bit up', 'Enter file in which to save the key'], ['Just above', REMOTE], ['The last line', 'Your public key has been saved']], say: 'It scrolled away an hour ago. Find knows where.' },
];
const KEY = '<svg class="sso__key" viewBox="0 0 90 40" aria-hidden="true"><circle cx="20" cy="20" r="13" fill="none" stroke="#f2c14b" stroke-width="8"/><path d="M34 20h50M66 20v13M79 20v11" stroke="#f2c14b" stroke-width="8" stroke-linecap="round"/><path d="M12 13a11 11 0 0 1 8-4" stroke="#fff3cf" stroke-width="3" fill="none" stroke-linecap="round"/></svg>';
const LOST = {
  sock: '<svg viewBox="0 0 90 60" aria-hidden="true"><path d="M52 2h24v26c0 6-4 9-9 11L30 56c-20 6-28-14-12-22l28-12c4-2 6-4 6-8z" fill="#e8ddca"/><path d="M52 2h24v9H52zM12 44c-2-6 2-10 8-12l8 20c-8 3-14 0-16-8z" fill="#d9574a"/></svg>',
  corn: `<svg viewBox="0 0 90 60" aria-hidden="true">${[[14, 40], [34, 48], [54, 38], [72, 48], [42, 26]].map(([x, y]) => `<g transform="translate(${x} ${y})" fill="#f7ecc9"><circle r="7"/><circle cx="7" cy="-4" r="6"/><circle cx="-5" cy="-6" r="6"/><circle cx="2" cy="1" r="3" fill="#e9b949"/></g>`).join('')}</svg>`,
  coin: '<svg viewBox="0 0 90 60" aria-hidden="true"><ellipse cx="30" cy="44" rx="20" ry="9" fill="#a9742a"/><ellipse cx="30" cy="40" rx="20" ry="9" fill="#e9b949"/><ellipse cx="62" cy="34" rx="15" ry="7" fill="#8f949c"/><ellipse cx="62" cy="31" rx="15" ry="7" fill="#cfd4db"/></svg>',
  remote: '<svg viewBox="0 0 90 60" aria-hidden="true"><rect x="6" y="22" width="78" height="24" rx="9" fill="#25262c" transform="rotate(-9 45 34)"/><g fill="#8f949c" transform="rotate(-9 45 34)"><circle cx="30" cy="34" r="3"/><circle cx="41" cy="34" r="3"/><circle cx="52" cy="34" r="3"/><circle cx="63" cy="34" r="3"/></g><circle cx="17" cy="38" r="5" fill="#e24a42"/></svg>',
};
const CAT = '<svg class="sso__cat" viewBox="0 0 170 110" aria-hidden="true"><path class="tail" d="M20 84C-6 84-2 40 14 42" fill="none" stroke="#d9873c" stroke-width="13" stroke-linecap="round"/><path d="M12 104c-6-40 30-52 66-50 38 0 54 20 52 50z" fill="#d9873c"/><path d="M92 58c-2-24 0-38 6-48l16 14c6-2 14-2 20 0L148 8c8 12 8 28 6 44-4 22-54 26-62 6z" fill="#e39a4e"/><path d="M40 62l6 20M58 56l5 20M76 54l3 18" stroke="#b9682a" stroke-width="6" stroke-linecap="round"/><g class="eyes"><ellipse cx="111" cy="42" rx="5.5" ry="6.5" fill="#fdf3d8"/><ellipse cx="135" cy="42" rx="5.5" ry="6.5" fill="#fdf3d8"/><path d="M111 37v10M135 37v10" stroke="#15110f" stroke-width="3" stroke-linecap="round"/></g><path d="M119 54h8l-4 4z" fill="#d98a8c"/></svg>';
const under = (x) => (LOST[x] ? `<i class="sso__o">${LOST[x]}</i>` : `<span class="sso__slip">${K(x)}</span>${KEY}`);

export const html = `<div class="sso" data-place="chat"><div class="sso__bar">${find('key', '1 of 3', true)}</div>
  <div class="sso__room"><i class="sso__pic" aria-hidden="true"></i><i class="sso__pic is-b" aria-hidden="true"></i><i class="sso__lamp" aria-hidden="true"><i></i></i><div class="sso__back">${CAT}${'<i></i>'.repeat(5)}</div>
    <div class="sso__seat"><i class="sso__arm"></i><ol>${PLACES[0].on.map(([name, what], i) => `<li${i ? '' : ' data-up'}><div class="sso__u">${under(what)}</div><button type="button"><span>${name}</span></button></li>`).join('')}</ol><i class="sso__arm is-r"></i></div><i class="sso__floor" aria-hidden="true"></i></div>
  ${keys('Where you are looking', PLACES.map((p) => p.name))}<p class="sso__s ed-reserve"><span aria-live="polite">${PLACES[0].say}</span>${reserveHTML(PLACES.map((p) => p.say))}</p></div>`;

const STAY = 2.1;
export function mount(host) {
  const el = host.querySelector('.sso'), seats = [...el.querySelectorAll('.sso__seat li')], count = el.querySelector('[data-count]'), say = el.querySelector('.sso__s span'), buttons = [...el.querySelectorAll('.se-keys button')], [prev, next] = el.querySelectorAll('.se-f button');
  let place = 0, at = 0, since = -1.6, held = false; const hits = () => PLACES[place].on.map(([, x], i) => (LOST[x] ? -1 : i)).filter((i) => i >= 0);
  const lift = (seat) => { if (seat >= 0) el.style.setProperty('--at', seat); seats.forEach((s, i) => s.toggleAttribute('data-up', i === seat)); const n = hits().indexOf(seat); if (n >= 0) { at = n; set(count, `${n + 1} of ${hits().length}`); } };
  const show = (i) => { place = i; el.dataset.place = PLACES[i].id; press(buttons, i); set(say, PLACES[i].say); seats.forEach((s, n) => { const [name, what] = PLACES[i].on[n]; s.querySelector('.sso__u').innerHTML = under(what); set(s.querySelector('button span'), name); }); lift(hits()[0]); };
  const step = (d) => { const all = hits(); lift(all[(at + d + all.length) % all.length]); };
  const scene = timeline({ el, frame(t) { if (STILL || held || t - since < STAY) return; since = t; if (at < hits().length - 1) step(1); else show((place + 1) % PLACES.length); } });
  const mine = () => { held = true; since = scene.t; };
  prev.onclick = () => { mine(); step(-1); }; next.onclick = () => { mine(); step(1); };
  buttons.forEach((b, i) => { b.onclick = () => { held = false; since = scene.t; show(i); }; });
  seats.forEach((s, i) => { s.querySelector('button').onclick = () => { mine(); lift(s.hasAttribute('data-up') ? -1 : i); }; });
}
