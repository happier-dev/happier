// A shared model account as an ice cream van. Everybody gets their scoops through the hatch; the recipe hangs inside, behind Maya, and
// stays there. Sam has three a day, and the fourth waits until tomorrow. Press somebody to give them one more. The other way of sharing
// is the other key: then Sam gets the recipe itself.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';
import { PEOPLE, person, sign } from './people.js';

const FLAVOURS = ['#fff3dc', '#f08aa5', '#8a5a3c', '#a9d7a0', '#f7c45e', '#b9a5ea'];
const QUEUE = [{ id: 'jules' }, { id: 'ben' }, { id: 'sam', most: 3 }, { id: 'priya' }, { id: 'ana' }, { id: 'jonas' }], SAM = 2, HAD = [2, 1, 3, 1, 2, 1];
const WAYS = [
  { name: 'They use it', tag: 'Brokered, the default', say: '<b>The key stays with Maya, like a recipe.</b> Teammates run models on the account through Happier’s broker. Nobody sees the key.' },
  { name: 'They get the key', tag: 'Direct encrypted share', say: '<b>Sam gets the key itself,</b> sealed end to end for Sam’s devices. For a key somebody has to paste or run themselves. Limits don’t apply to it.' },
];
const LIMIT = '<b>That was Sam’s last one.</b> The limit is reached, so the next request is blocked. Everybody else carries on.';
const scoops = (n, k) => `<g class="vn__sc">${Array.from({ length: n }, (_, i) => `<g><circle cx="116" cy="${82 - i * 17}" r="12.5" fill="${FLAVOURS[(k * 2 + i) % FLAVOURS.length]}"/><circle cx="112" cy="${77 - i * 17}" r="3" fill="#fff" opacity=".6"/></g>`).join('')}</g>`;
const cone = (n, k) => `<path d="M104 90h24l-12 34z" fill="#d99a52"/><path d="M108 99l12 12M124 99l-12 12" stroke="#b87a37" stroke-width="2"/>${scoops(n, k)}`;
const guest = (g, k) => `<li><button type="button" aria-label="Give ${PEOPLE[g.id].name} one more scoop">${person(g.id, { full: true, arm: 'hold', hold: cone(HAD[k], k) }).replace('viewBox="0 0 120 240"', 'viewBox="0 -30 140 270"')}${g.id === 'sam' ? '<i class="vn__r"><b>Recipe</b>for Sam</i>' : ''}<b>${PEOPLE[g.id].name}</b>${g.most ? `<small>${g.most} a day</small>` : ''}</button></li>`;

const VAN = `<svg class="vn__v" viewBox="0 0 520 330" aria-hidden="true"><ellipse cx="262" cy="318" rx="236" ry="9" fill="#8d3f55" opacity=".25"/>
  <path d="M24 74c0-14 10-24 24-24h330c30 0 50 12 66 40l38 68c10 6 16 14 16 28v88c0 10-8 18-18 18H42c-10 0-18-8-18-18z" fill="#fffaf2"/><path d="M24 214h474v60c0 10-8 18-18 18H42c-10 0-18-8-18-18z" fill="#ef6f8f"/>
  <path d="M392 78c20 2 32 12 42 32l24 46h-66z" fill="#a9dcea"/><path d="M404 146l18-54" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity=".7"/><rect x="60" y="92" width="300" height="104" rx="6" fill="#5a2f3b"/>
  <g class="vn__k"><rect x="264" y="102" width="82" height="72" rx="4" fill="#fff7e2" stroke="#d9a44e" stroke-width="5"/><text x="305" y="124" text-anchor="middle" font-size="13" font-weight="600" fill="#5a2f3b">Recipe</text><path d="M280 135h50M280 145h50M280 155h32" stroke="#dbcba8" stroke-width="4" stroke-linecap="round"/><g transform="translate(318 146)"><path d="M5 10V5a7 7 0 0 1 14 0v5" fill="none" stroke="#5a2f3b" stroke-width="3.5"/><rect x="1" y="9" width="22" height="17" rx="4" fill="#d9a44e"/></g></g>
  <g transform="translate(120 88) scale(.86)">${person('maya').replace('<svg class="pp" viewBox="0 0 120 132" aria-hidden="true">', '<g>').replace(/<\/svg>$/, '</g>')}</g><rect x="48" y="192" width="324" height="12" rx="5" fill="#d9a44e"/>
  <path d="M44 94h332l-16-34H60z" fill="#fff"/>${[0, 1, 2, 3, 4].map((i) => `<path d="M${60 + i * 66} 60h33l-2 34h-34z" fill="#ef6f8f"/><path d="M${44 + i * 66.4} 94h33.200c0 20-33.200 20-33.200 0z" fill="${i % 1 ? '#fff' : '#ef6f8f'}"/><path d="M${77.2 + i * 66.4} 94h33.200c0 20-33.200 20-33.200 0z" fill="#fff"/>`).join('')}
  <path d="M206 50l18-46h-36z" transform="rotate(180 206 27)" fill="#d99a52"/><circle cx="206" cy="0" r="22" fill="#f7c4d2"/><circle cx="196" cy="-9" r="5" fill="#fff" opacity=".7"/>
  <rect x="70" y="226" width="226" height="42" rx="10" fill="#fffaf2"/>${sign('claude', 82, 235, 24, '#c8603a')}<text x="116" y="253" font-size="16" font-weight="600" fill="#5a2f3b">Anthropic account</text>
  <g fill="#2b2230"><circle cx="112" cy="290" r="28"/><circle cx="412" cy="290" r="28"/></g><g fill="#fffaf2"><circle cx="112" cy="290" r="12"/><circle cx="412" cy="290" r="12"/></g></svg>`.replaceAll('33.200', '33.2');

export const html = `<div class="vn" data-way="0"><div class="vn__r1">${VAN}<ul>${QUEUE.map(guest).join('')}</ul></div>
  <div class="vn__f"><div class="vn__k1" role="group" aria-label="How the account is shared">${WAYS.map((w, i) => `<button type="button" aria-pressed="${!i}"><b>${w.name}</b><small>${w.tag}</small></button>`).join('')}</div><p class="ed-reserve"><span aria-live="polite">${WAYS[0].say}</span>${reserveHTML([...WAYS.map((w) => w.say), LIMIT])}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.vn'), van = el.querySelector('.vn__v'), guests = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('.vn__k1 button')], say = el.querySelector('.vn__f p span'), had = [...HAD]; let next = 0.1, turn = 0, held = false, now = 0;
  const tell = (inner) => { if (say.innerHTML !== inner) say.innerHTML = inner; };
  const draw = (k) => { guests[k].querySelector('.vn__sc').outerHTML = scoops(had[k], k); };
  const nod = (k) => { if (!STILL) guests[k].querySelector('.pp').animate([{ transform: 'none' }, { transform: 'translateX(-4px) rotate(-2deg)' }, { transform: 'translateX(4px) rotate(2deg)' }, { transform: 'none' }], { duration: 420 }); };
  /** One scoop flies from the hatch to somebody's cone. */
  function give(k) {
    const g = QUEUE[k]; if (g.most && had[k] >= g.most) { nod(k); guests[k].setAttribute('data-full', ''); if (el.dataset.way === '0') tell(LIMIT); return; }
    if (had[k] >= 5) { had[k] = 1; draw(k); return; }
    had[k] += 1; if (el.dataset.way === '0') tell(WAYS[0].say); if (STILL) { draw(k); return; }
    const from = van.getBoundingClientRect(), to = guests[k].querySelector('.vn__sc').getBoundingClientRect(), box = el.getBoundingClientRect(), ball = document.createElement('i'), x0 = from.left + from.width * 0.6 - box.left, y0 = from.top + from.height * 0.52 - box.top, x1 = to.left + to.width / 2 - box.left, y1 = to.top - 8 - box.top;
    ball.className = 'vn__o'; ball.style.background = FLAVOURS[(k * 2 + had[k] - 1) % FLAVOURS.length]; el.append(ball);
    const path = Array.from({ length: 13 }, (_, i) => { const q = i / 12; return { transform: `translate(${(x0 + (x1 - x0) * q).toFixed(1)}px, ${(y0 + (y1 - y0) * q - Math.sin(q * Math.PI) * 96).toFixed(1)}px)` }; });
    ball.animate(path, { duration: 640, easing: 'ease-in-out' }).onfinish = () => { ball.remove(); draw(k); nod(k); };
  }
  const way = (i) => { el.dataset.way = String(i); press(keys, i); guests[SAM].toggleAttribute('data-full', i === 0 && had[SAM] >= 3); tell(WAYS[i].say); };
  guests.forEach((li, k) => { li.firstElementChild.onclick = () => { held = true; next = now + 6; give(k); }; });
  keys.forEach((b, i) => { b.onclick = () => { held = true; next = now + 3; way(i); }; });
  guests[SAM].setAttribute('data-full', '');
  timeline({ el, frame(t) {
    now = t; if (STILL || t < next) return; next = t + 1.5;
    // The queue in turn; every so often it is Sam's.
    give([0, 3, 1, 4, SAM, 5][turn % 6]); turn += 1; if (!held && turn % 14 === 12) way(1); else if (!held && turn % 14 === 0) way(0);
  } });
}
