// Three computers as three houses with their attics cut open. Your question comes in a sealed envelope, everybody looks in the boxes of their
// own attic, and only what they found comes back. Choose how they look; the third way opens your own server's attic instead.
import { reserveHTML } from '../../engines/reserve.js';
import { icon } from '../../engines/aui.js';
import { STILL, ease, press, set, timeline } from '../scene.js';
import { agent, person } from '../teams/people.js';
import { keys } from './parts.js';

const HOUSES = [{ name: 'MacBook Pro', sub: 'Online', by: 'claude', hue: '#c9674a' }, { name: 'build-box', sub: 'Online', by: 'codex', hue: '#4d7fa8' }, { name: 'Studio Mac', sub: 'Offline', by: '', hue: '#6b6f7d' }];
const WAYS = [
  { id: 'ask', label: 'Search on demand', post: 'Happier’s server', see: 'Sees a sealed envelope', say: 'They start looking when you ask, and write nothing down. Studio Mac is asleep, and you’re told so.' },
  { id: 'index', label: 'Memory search', post: 'Happier’s server', see: 'Sees a sealed envelope', say: 'Each computer keeps an index of its own attic, so the answer is there as you type. The index never leaves that house.' },
  { id: 'home', label: 'Your own server', post: 'Your own server', see: 'Has its own attic', say: 'Run your Home without end-to-end encryption, and your server can answer by itself, while every laptop sleeps.' },
];
const box = (x, w, h, hue = '#c08a52') => `<g class="bx"><path d="M${x} ${150 - h}h${w}v${h}H${x}z" fill="${hue}"/><path class="lid" d="M${x} ${150 - h}l-7-8h${w / 2 + 4}l3 8zM${x + w} ${150 - h}l7-8h-${w / 2 + 4}l-3 8z" fill="#dcae78"/><path d="M${x + w / 2 - 4} ${150 - h}h8v${Math.min(h, 14)}h-8z" fill="#e9cfa4"/></g>`;
const CABINET = '<g class="cab"><path d="M158 92h36v58h-36z" fill="#7c4d2b"/><path d="M162 97h28v10h-28zM162 111h28v10h-28zM162 125h28v10h-28z" fill="#b98050"/><path d="M173 102h6M173 116h6M173 130h6" stroke="#f1d9a8" stroke-width="3" stroke-linecap="round"/></g>';
const house = (h) => `<svg viewBox="0 0 240 290" aria-hidden="true"><path d="M170 62V6h24v62z" fill="#5a4038"/><path d="M14 154L46 62 120 12l74 50 32 92z" class="roof"/><path d="M34 150l24-78 62-42 62 42 24 78z" class="attic"/><path d="M120 30v16" stroke="#3a2a20" stroke-width="2"/><circle cx="120" cy="50" r="6" class="bulb"/>${box(44, 34, 26)}${box(84, 28, 20, '#a9743f')}${box(132, 30, 24)}${CABINET}<path d="M6 150h228v12H6z" fill="#3f2b22"/><path d="M26 162h188v128H26z" fill="${h.hue}"/><path d="M50 184h40v40H50zM150 184h40v40h-40z" class="win"/><path d="M70 184v40M50 204h40M170 184v40M150 204h40" stroke="rgba(0,0,0,.35)" stroke-width="4"/><path d="M102 212h36v78h-36z" fill="#3f2b22"/><circle cx="130" cy="252" r="3" fill="#f1d9a8"/></svg>`;
const POST = `<svg viewBox="0 0 200 220" aria-hidden="true"><path d="M20 92L100 34l80 58z" class="roof"/><path d="M50 90l50-37 50 37z" class="attic"/><g class="cab"><path d="M84 66h32v24H84z" fill="#7c4d2b"/><path d="M88 70h24v6H88zM88 80h24v6H88z" fill="#f1d9a8"/></g><path d="M12 90h176v12H12z" fill="#3f2b22"/><path d="M28 102h144v118H28z" fill="#7b6a9a"/><path d="M58 134h84v14H58z" fill="#2a2238"/><path d="M50 122h100" stroke="#b4a6cf" stroke-width="5" stroke-linecap="round"/><path d="M82 170h36v50H82z" fill="#3f2b22"/></svg>`;
const mail = (cls = '') => `<span class="sat__m ${cls}"><svg viewBox="0 0 60 42" aria-hidden="true"><rect x="1" y="1" width="58" height="40" rx="5" fill="#fdf6e6"/><path d="M3 4l27 20L57 4" fill="none" stroke="#c9b48c" stroke-width="3"/><circle cx="30" cy="25" r="9" fill="#c9443a"/></svg><i>${icon('lock', 11)}</i></span>`;

export const html = `<div class="sat" data-way="ask"><div class="sat__t"><div class="sat__y"><p class="aui" aria-live="polite">${icon('search', 14)}<span data-got>2 of 3 answered</span></p><span aria-hidden="true">${person('maya')}</span><b>Your phone or laptop</b></div>
    <div class="sat__o"><span aria-hidden="true">${POST}</span><b data-post>${WAYS[0].post}</b><small data-see>${WAYS[0].see}</small></div>
    ${HOUSES.map((h) => `<div class="sat__h"${h.by ? '' : ' data-off'}>${house(h)}${h.by ? `<span class="sat__a" aria-hidden="true">${agent(h.by)}<i></i></span>` : '<span class="sat__z" aria-hidden="true">z<i>z</i><i>z</i></span>'}<b>${h.name}</b><small>${h.sub}</small></div>`).join('')}
    <div class="sat__f" aria-hidden="true">${mail()}${mail()}${mail()}${mail()}${mail()}</div><i class="sat__g" aria-hidden="true"></i></div>
  ${keys('How search works', WAYS.map((w) => w.label))}<p class="sat__s ed-reserve"><span aria-live="polite">${WAYS[0].say}</span>${reserveHTML(WAYS.map((w) => w.say))}</p></div>`;

/** Seconds: to the post office, on to the houses, and home again. */
const GO = 0.75, ON = 0.75, HOME = 0.95, REST = 3;
export function mount(host) {
  const el = host.querySelector('.sat'), stage = el.querySelector('.sat__t'), you = el.querySelector('.sat__y > span'), post = el.querySelector('.sat__o > span'), houses = [...el.querySelectorAll('.sat__h')], folk = houses.map((h) => h.querySelector('.sat__a')), mails = [...el.querySelectorAll('.sat__m')], got = el.querySelector('[data-got]'), say = el.querySelector('.sat__s span'), buttons = [...el.querySelectorAll('.se-keys button')], name = el.querySelector('[data-post]'), see = el.querySelector('[data-see]');
  let at = 0, since = 0, P = null;
  const mid = (node, fx, fy) => { const r = node.getBoundingClientRect(), b = stage.getBoundingClientRect(); return [r.left - b.left + r.width * fx, r.top - b.top + r.height * fy]; };
  const measure = () => { P = { you: mid(you, 0.5, 0.2), post: mid(post, 0.5, 0.62), up: mid(post, 0.5, 0.36), houses: houses.map((h) => mid(h.querySelector('svg'), 0.5, 0.3)) }; };
  const fly = (m, a, b, k, open) => { const show = k > 0 && k < 1; m.style.opacity = show ? 1 : 0; if (!show) return; const e = ease(k), far = Math.hypot(b[0] - a[0], b[1] - a[1]); m.toggleAttribute('data-open', !!open); m.style.transform = `translate(${(a[0] + (b[0] - a[0]) * e).toFixed(1)}px, ${(a[1] + (b[1] - a[1]) * e - Math.sin(e * Math.PI) * Math.min(90, far * 0.24)).toFixed(1)}px) translate(-50%, -50%) rotate(${(Math.sin(e * 7) * 7).toFixed(1)}deg)`; };
  const begin = (i, now) => { at = i; since = now; el.dataset.way = WAYS[i].id; press(buttons, i); set(say, WAYS[i].say); set(name, WAYS[i].post); set(see, WAYS[i].see); };
  const scene = timeline({ el, frame(t) {
    if (!P) measure();
    const way = WAYS[at].id, look = way === 'ask' ? 1.7 : way === 'index' ? 0.5 : 0.7, u = STILL ? 99 : t - since - 0.4, home = way === 'home', arrive = home ? GO : GO + ON, found = arrive + look, back = found + HOME;
    if (!STILL && u > back + REST) { begin((at + 1) % WAYS.length, t); return; }
    fly(mails[0], P.you, home ? P.up : P.post, u / GO);
    [0, 1].forEach((i) => { fly(mails[1 + i], P.post, P.houses[i], home ? 0 : (u - GO) / ON); fly(mails[3 + i], home ? P.up : P.houses[i], P.you, home && i ? 0 : (u - found - i * 0.18) / HOME, home); });
    const looks = u > arrive && u < found, lit = home ? looks || u > arrive : looks || way === 'index';
    houses.forEach((h, i) => { h.toggleAttribute('data-lit', !home && i < 2 && lit); h.toggleAttribute('data-looks', !home && i < 2 && looks); }); el.toggleAttribute('data-post-lit', home);
    folk.forEach((f, i) => { if (!f) return; const s = (u - arrive) / look, x = looks && way === 'ask' ? [0, 26, 74, 40][Math.min(3, Math.floor(s * 4))] : way === 'index' ? 78 : 30, dig = looks ? Math.abs(Math.sin(u * 16 + i)) * 5 : 0; f.style.transform = `translate(${x}%, ${(-dig).toFixed(1)}px)`; f.toggleAttribute('data-asleep', home); });
    set(got, u < arrive ? 'Asking…' : u < back ? 'Looking…' : home ? 'Your server answered' : '2 of 3 answered'); el.toggleAttribute('data-done', u >= back);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { begin(i, scene.t); scene.redraw(); }; });
  const again = () => { P = null; scene.redraw(); };
  addEventListener('resize', () => setTimeout(again, 140)); document.fonts?.ready.then(again);
}
