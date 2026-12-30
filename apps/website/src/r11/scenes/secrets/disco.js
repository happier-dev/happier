// A silent disco: three people who got the key in three ways, and what is left when you stop sharing. Jules hears it through Maya's desk, so
// for him the music stops. Ben was given the tape and dances on. Priya plays it from her own 1Password, and loses the link to it.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, hash, timeline } from '../scene.js';
import { PEOPLE, person, somebody } from '../teams/people.js';
import { attr, sign, tell } from './parts.js';

const phones = (hue) => `<path d="M34 52c-5-45 57-45 52 0" fill="none" stroke="${hue}" stroke-width="5"/><rect x="26" y="42" width="14" height="24" rx="7" fill="${hue}"/><rect x="80" y="42" width="14" height="24" rx="7" fill="${hue}"/>`;
const TAPE = '<g transform="translate(66 128)"><rect width="38" height="28" rx="5" fill="#fff6e2"/><rect x="4" y="5" width="30" height="13" rx="3" fill="#e2694f"/><circle cx="12" cy="11.500" r="3.500" fill="#fff6e2"/><circle cx="26" cy="11.500" r="3.500" fill="#fff6e2"/></g>'.replaceAll('.500', '.5');
const CARD = `<g transform="translate(66 118)"><rect width="26" height="44" rx="5" fill="#fff6e2"/>${sign('onepassword', 4, 13, 18, '#1a4fa3')}</g>`;
const GUESTS = [
  { id: 'jules', hue: '#5cc8ff', prop: '', tag: 'Let them use it', sub: 'The Team default', on: 'Uses it, never sees it', off: 'Jules’s next request stops' },
  { id: 'ben', hue: '#ff8a6b', prop: TAPE, tag: 'Give them the value', sub: 'A saved secret', on: 'Has his own copy', off: 'The copy he made stays his' },
  { id: 'priya', hue: '#c79bff', prop: CARD, tag: 'Share a 1Password link', sub: 'Nothing copied into Happier', on: 'Opens it with her own 1Password', off: 'The link is gone' },
];
const SAYS = { on: '<b>All three can work with the key.</b> You see which way you chose before you confirm.', off: '<b>You stopped sharing.</b> What somebody already copied can’t be taken back.' };
const dancer = (g) => ['down', 'up'].map((arm, i) => person(g.id, { full: true, arm }).replace('class="pp"', `class="pp" data-k="${i}"`).replace(/<\/svg>$/, `${g.prop}${phones(g.hue)}</svg>`)).join('');
const crowd = Array.from({ length: 22 }, (_, i) => { const hue = ['#5cc8ff', '#ff8a6b', '#c79bff'][i % 3], bun = somebody(i).hair === 'bun'; return `<i style="--h:${hue}"><svg viewBox="0 0 120 190" aria-hidden="true"><path d="M22 190v-80c0-20 18-26 38-26s38 6 38 26v80zM38 54c0-34 44-34 44 0 0 38-44 38-44 0z${bun ? 'M50 22a10 10 0 0 1 20 0z' : ''}" fill="#2c2543"/><path d="M36 54c-3-38 51-38 48 0" fill="none" stroke="var(--h)" stroke-width="4"/><rect x="29" y="46" width="12" height="20" rx="6" fill="var(--h)"/><rect x="79" y="46" width="12" height="20" rx="6" fill="var(--h)"/></svg></i>`; }).join('');
const DESK = `<svg viewBox="0 0 200 110" aria-hidden="true"><rect y="14" width="200" height="96" rx="12" fill="#4a3b78"/><rect x="0" y="8" width="200" height="16" rx="8" fill="#6a55a8"/><g class="di__v"><ellipse cx="58" cy="8" rx="36" ry="9" fill="#17131f"/><ellipse cx="58" cy="7" rx="13" ry="3.500" fill="#f2b84b"/></g><rect x="118" y="-34" width="64" height="42" rx="6" fill="#d9d2c4"/><rect x="123" y="-29" width="54" height="32" rx="3" fill="#26221d"/>${sign('claude', 138, -25, 24, '#e5895f')}<text x="100" y="66" text-anchor="middle" font-size="17" font-weight="600" fill="#fff6e2">Claude Max</text><text x="100" y="88" text-anchor="middle" font-size="14" fill="#fff6e2" opacity=".85">The sign-in lives here</text></svg>`.replace('3.500', '3.5');

export const html = `<div class="di" data-s="on"><div class="di__c" aria-hidden="true">${crowd}</div><div class="di__fl" aria-hidden="true">${Array.from({ length: 48 }, () => '<i></i>').join('')}</div>
  <ul><li class="di__m"><span class="di__p">${person({ ...PEOPLE.maya }).replace(/<\/svg>$/, `${phones('#f2b84b')}</svg>`)}${DESK}</span><b>Maya</b><strong>Your machine</strong><small>The key stays here</small></li>
    ${GUESTS.map((g) => `<li style="--h:${g.hue}"><span class="di__p" data-arm="1">${dancer(g)}</span><b>${PEOPLE[g.id].name}</b><strong>${g.tag}</strong><small class="ed-reserve"><span>${g.on}</span>${reserveHTML([g.on, g.off])}</small></li>`).join('')}</ul>
  <svg class="di__w" aria-hidden="true"><path/><path/></svg></div>
  <div class="sx-f"><div class="sx-k"><button type="button" class="is-go ed-reserve"><span>${icon('stop', 16)}Stop sharing</span>${reserveHTML([`${icon('stop', 16)}Stop sharing`, `${icon('play', 16)}Share again`])}</button></div><p class="ed-reserve"><span aria-live="polite">${SAYS.on}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.di'), key = host.querySelector('.sx-k button'), says = host.querySelector('.sx-f p span'), all = [...el.querySelectorAll('li')], guests = all.slice(1).map((li) => ({ li, box: li.querySelector('.di__p'), word: li.querySelector('small span') }));
  const maya = all[0].querySelector('.pp'), tiles = [...el.querySelectorAll('.di__fl i')], back = [...el.querySelectorAll('.di__c i')], waves = [...el.querySelectorAll('.di__w path')], hues = ['#5cc8ff', '#ff8a6b', '#c79bff', '#f2b84b'];
  let on = true, next = 3.6, now = 0, beat = -1, held = false; const phase = [0, 0, 0];
  const show = (yes) => { on = yes; attr(el, 'data-s', on ? 'on' : 'off'); tell(key.firstElementChild, on ? `${icon('stop', 16)}Stop sharing` : `${icon('play', 16)}Share again`); tell(says, on ? SAYS.on : SAYS.off); guests.forEach((g, i) => { tell(g.word, on ? GUESTS[i].on : GUESTS[i].off); g.li.toggleAttribute('data-off', !on && i !== 1); }); };
  key.onclick = () => { held = true; next = now + 9; show(!on); };
  if (STILL) { tiles.forEach((tile, i) => { if (hash(i, 1) > 0.62) tile.style.background = hues[Math.floor(hash(i, 8) * 4)]; }); return; }
  timeline({ el, frame(t, dt) {
    now = t; if (t > next) { show(!on); next = t + (on ? 4 : 4.6) + (held ? 3 : 0); held = false; }
    const b = Math.floor(t * 2.1); if (b !== beat) { beat = b; tiles.forEach((tile, i) => { const lit = hash(i, b) > 0.62; tile.style.background = lit ? hues[Math.floor(hash(i, b + 7) * 4)] : ''; }); }
    guests.forEach((g, i) => { const dances = on || i === 1; if (dances) phase[i] += dt; const p = phase[i] * 2.1 * Math.PI + i; g.box.style.transform = dances ? `translateY(${(-Math.abs(Math.sin(p)) * 9).toFixed(1)}px) rotate(${(Math.sin(p / 2) * 5).toFixed(1)}deg)` : `rotate(${(Math.sin(t * 1.2) * 0.8).toFixed(1)}deg)`; attr(g.box, 'data-arm', dances ? (Math.sin(p / 2) > 0 ? 1 : 0) : 0); });
    maya.style.transform = `translateY(${(-Math.abs(Math.sin(t * 6.6)) * 4).toFixed(1)}px)`;
    back.forEach((f, i) => { f.style.transform = `translateY(${(-Math.abs(Math.sin(t * 6.6 + hash(i) * TAU)) * 8).toFixed(1)}px)`; });
    // What Jules hears runs from her desk, over the floor.
    const o = el.getBoundingClientRect(), a = all[0].querySelector('.di__p').getBoundingClientRect(), z = guests[0].box.parentElement.getBoundingClientRect(), x0 = a.right - o.left - 6, x1 = z.left - o.left + z.width * 0.24, y = a.bottom - o.top - 46;
    waves.forEach((w, i) => { let d = ''; if (on && innerWidth > 819) for (let q = 0; q <= 1.001; q += 0.05) d += `${q ? 'L' : 'M'}${(x0 + (x1 - x0) * q).toFixed(1)} ${(y - 26 * q + (i ? 14 : 0) + Math.sin(q * 11 - t * 9) * 5).toFixed(1)}`; w.setAttribute('d', d); });
  } });
}
