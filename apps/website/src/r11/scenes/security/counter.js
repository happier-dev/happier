// The pharmacy, and the lady at the counter calls out what is waiting for you. What she says is what a notification says: that something needs
// you, or the whole story in front of the queue, or a sealed note that only your own phone can read. The two sentences are the app's own kind.
import { STILL, ease, press, timeline } from '../scene.js';
import { PEOPLE, somebody } from '../teams/people.js';
import { CIPHER, guy, keys, line, put, range, reach, show, stage, tell } from './parts.js';

const CALL = [
  { name: 'As it comes', body: 'A session needs your input.', say: '<b>The default.</b> It says that something needs you, not what, and not which session.' },
  { name: 'With previews', body: 'Delete “wedding-speech-3.md”?', loud: true, say: '<b>Previews on, and no key for your phone.</b> The text travels readable, so the delivery services can read it, too.' },
  { name: 'With encrypted previews', body: `${CIPHER}Zp0a…`, note: true, say: '<b>Previews on, and encrypted.</b> Your phone opens the note and shows it, so mind who is looking at its screen.' },
];
const APP = '<rect width="40" height="40" rx="10" fill="#17161a"/><path transform="translate(8 8) scale(.267)" fill="#fff" d="M0 15C0 6.7 6.7 0 15 0h13.4c2.3 0 3.7 1.4 3.7 3.8v19c0 7 .5 7.7 5.6 7.700h14.600c5.600 0 5.600-1.400 5.600-8.500V3.800C57.900 1.400 59.300 0 61.600 0H75c8.300 0 15 6.700 15 15v60c0 8.300-6.700 15-15 15H15C6.700 90 0 83.300 0 75Z"/><path transform="translate(8 8) scale(.267)" fill="none" stroke="#17161a" stroke-width="7.5" stroke-linecap="round" d="M22 58q23 22 46 0"/>';
const JAR = ['#d9a066', '#8fb58d', '#c9767a', '#7f9fc4', '#c7b35c'];
const jar = (x, y, i) => { const h = 34 + ((i * 11) % 3) * 9; return `<g transform="translate(${x} ${y})"><rect x="-15" y="${-h}" width="30" height="${h}" rx="5" fill="${JAR[(i * 3) % 5]}"/><rect x="-11" y="${-h - 8}" width="22" height="9" rx="3" fill="#f7f1e2"/><rect x="-11" y="${-h + 12}" width="22" height="12" fill="#fffaf0"/></g>`; };
const LEFT = [-1130, -1000, -870, -740, -610, -480, -350], RIGHT = [204, 318, 430, 550, 670, 790, 910, 1030, 1150];
const queue = [...LEFT.map((x, i) => [x, somebody(i * 4 + 1)]), ...RIGHT.map((x, i) => [x, i === 1 ? 'jonas' : i === 0 ? 'priya' : somebody(i * 5 + 3)])];

export const html = `<div class="se se-cou">${stage(468, `<path d="M-3000 0h6000v420h-6000z" class="se-cou__wa"/>${[96, 178].map((y, r) => `${range(52, (i) => (Math.abs(-1300 + i * 51 + r * 20 + 90) < 212 && r === 0 ? '' : jar(-1300 + i * 51 + r * 20, y, i + r * 3)))}<path d="M-3000 ${y}h6000v9h-6000z" class="se-cou__sh"/>`).join('')}
  <path d="M-3000 410h6000v70h-6000z" class="se-cou__fl"/>
  ${queue.map(([x, who]) => `<g class="se-cou__q" transform="translate(${x} 160)">${guy(who, -65, 0, 130, { full: true })}</g>`).join('')}
  <g class="se-cou__y" transform="translate(60 152)">${guy(PEOPLE.maya, -68, 0, 136, { full: true, arm: 'hold', hold: '<g transform="translate(116 100)"><rect x="-13" y="-24" width="26" height="44" rx="5" fill="#17161a"/><rect x="-10" y="-20" width="20" height="36" rx="3" fill="#cfe3ff"/></g>' })}<g class="se-cou__bl" fill="#e8574f"><circle cx="-18" cy="69" r="7"/><circle cx="18" cy="69" r="7"/></g></g>
  <g class="se-cou__l">${guy({ hair: 'bun', tint: 5, skin: 0, cloth: '#ffffff', extra: 'glasses' }, -75, 0, 150, { full: true, arm: 'up' })}<path d="M-8 118h16M0 110v16" stroke="#2f9b62" stroke-width="7"/></g>
  <path d="M-270 316h226v110h-226z" class="se-cou__c"/><path d="M-284 304h254v18h-254z" class="se-cou__c2"/><path d="M-176 352h32M-160 336v32" stroke="#fff" stroke-width="11"/>
  <g class="se-cou__n"><path d="M-14 74L-30 98L10 74z" fill="#fff"/><rect x="-170" width="352" height="76" rx="22" fill="#fff"/><g transform="translate(-154 18)">${APP}</g><text x="-100" y="31"><tspan class="se-bo">Happier</tspan></text><text class="se-cou__t" x="-100" y="54">${CALL[0].body}</text></g>`)}
  ${keys('What your notifications say', CALL.map((c) => c.name))}${line(CALL.map((c) => c.say))}</div>`;

export function mount(host) {
  const el = host.querySelector('.se-cou'), q = (s) => el.querySelector(s), buttons = [...el.querySelectorAll('.se-keys button')], say = q('.se-say span'), people = [...el.querySelectorAll('.se-cou__q')], eyes = people.map((p) => p.querySelector('.pp__e')), you = q('.se-cou__y'), mine = you.querySelector('.pp__e'), blush = q('.se-cou__bl'), lady = q('.se-cou__l'), card = q('.se-cou__n'), text = q('.se-cou__t');
  let i = 0, since = 0, held = false, now = 0;
  const pick = (k) => { i = k; since = now; press(buttons, k); tell(say, CALL[k].say); text.textContent = CALL[k].body; card.toggleAttribute('data-note', !!CALL[k].note); };
  const api = timeline({ el, still: 1, frame(t) {
    now = t; if (!STILL && !held && t - since > 4) pick((i + 1) % CALL.length);
    const u = STILL ? 3 : t - since, near = reach(el) < 330, heard = CALL[i].loud ? ease((u - 0.55) / 0.35) : 0, pop = ease(u / 0.25), me = near ? 74 : 80;
    put(card, near ? -60 : -150, 20 - (1 - pop) * 10, 0, near ? 0.98 : 1.06); show(card, pop); put(lady, near ? -156 : -158, 122 - Math.abs(Math.sin(t * 9)) * (u < 1.2 && !STILL ? 5 : 0)); show(blush, heard * 0.75); put(you, me, 158 + heard * 5, 0); mine.setAttribute('transform', `translate(${(heard ? Math.sin(t * 5) * 5 : -4).toFixed(1)} ${heard ? 3 : 0})`);
    // The whole queue turns to you, one after the other.
    people.forEach((p, k) => { const x = queue[k][0], d = Math.abs(x - me), h = CALL[i].loud ? ease((u - 0.5 - d / 1900) / 0.3) : 0, dir = x < me ? 1 : -1; put(p, near ? (x < 0 ? x - 40 : x) : x, 160 + ((k * 7) % 4) * 4 + Math.sin(t * 1.2 + k) * 1.4, dir * h * 7); eyes[k].setAttribute('transform', `translate(${(h * dir * 6.5 + (1 - h) * Math.sin(k * 2.1 + t * 0.4) * 3).toFixed(1)} 0)${h > 0.5 ? ' translate(60 53) scale(1.35) translate(-60 -53)' : ''}`); });
  } });
  buttons.forEach((b, k) => { b.onclick = () => { held = true; pick(k); if (STILL) api.redraw(); }; });
}
