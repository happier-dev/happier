// A village square. A traveller asks for good coffee, and everybody points: to your shop, or to the one across the square. That is what an
// AI answer is, and you can count it: ask the questions your customers ask, and see how often they send people to you.
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { NORTH, reserveHTML, stands } from './parts.js';
import { PEOPLE, person, somebody } from '../teams/people.js';

/** The questions somebody measured, and which way the answers point: -1 is your shop, 1 the other one. */
const ASKS = [
  { q: 'Who sells a good coffee subscription?', to: -1, say: 'Northwind, over there.', told: 'Named, with a link to /subscriptions.' },
  { q: 'What’s the right pour over ratio?', to: -1, say: 'Northwind has a guide.', told: 'Named, with a link to /brew-guides/pour-over.' },
  { q: 'Which decaf tastes good?', to: 1, say: 'The place across the square.', told: 'Not named. That’s the next page to write.' },
  { q: 'Who sells beans for a small café?', to: -1, say: 'Ask at Northwind.', told: 'Named, with a link to /wholesale.' },
  { q: 'How do I clean a grinder?', to: 1, say: 'The place across the square.', told: 'Not named. That’s the next page to write.' },
];
const YES = ASKS.filter((a) => a.to < 0).length;
const FOLK = [['maya', -590], [somebody(5), -430], ['alex', -285], [somebody(2), 285], ['jules', 430], [somebody(7), 590]];
/** Somebody whose right arm is free to point: long, from the shoulder, with one finger out. */
const pointer = (who, x) => {
  const p = typeof who === 'string' ? PEOPLE[who] : who; let skin = '#e0a87e';
  const svg = person(who, { full: true }).replace(/<path d="M90 106c7 16 8 30 5 46"[^>]*><circle[^>]*fill="([^"]+)"[^>]*>|<path d="M90 106c7 16 8 30 5 46"[^>]*\/><circle[^>]*fill="([^"]+)"[^>]*\/>/, (_, a, b) => { skin = a || b; return ''; });
  return `<g class="gsq__p" transform="translate(${x} 0)"><g class="body">${svg.replace('<svg class="', '<svg x="-52" y="250" width="104" height="208" class="')}</g><g class="arm" style="transform-origin:0 344px"><path d="M0 344h64" stroke="${p.cloth}" stroke-width="14" stroke-linecap="round"/><circle cx="76" cy="344" r="8" fill="${skin}"/><path d="M78 341h17" stroke="${skin}" stroke-width="6" stroke-linecap="round"/></g></g>`;
};
const house = (x, w, h, c, r) => `<path d="M${x} 440v-${h}h${w}v${h}z" fill="${c}"/><path d="M${x - 10} ${440 - h}l${w / 2 + 10}-${r}l${w / 2 + 10} ${r}z" fill="var(--roof)"/>${Array.from({ length: Math.floor(w / 62) }, (_, i) => Array.from({ length: Math.floor((h - 90) / 66) }, (__, j) => `<path d="M${x + 20 + i * 62} ${440 - h + 24 + j * 66}h26v36h-26z" fill="var(--pane)"/>`).join('')).join('')}`;
const shop = (x, name, c, mine) => `<g transform="translate(${x} 440)"><path d="M-120 0v-210h240V0z" fill="var(--shop)"/><path d="M-132-210L0-262l132 52z" fill="var(--roof)"/><path d="M-100 0v-92h92V0z" fill="var(--pane-2)"/><path d="M24 0v-108h64V0z" fill="#5b4030"/><circle cx="76" cy="-52" r="4" fill="#e5c38a"/>${Array.from({ length: 6 }, (_, i) => `<path d="M${-120 + i * 40}-128h40v18a20 14 0 0 1-40 0z" fill="${i % 2 ? '#f4efe4' : c}"/>`).join('')}<path d="M-120-136h240v10h-240z" fill="${c}"/><text x="${mine ? 14 : 0}" y="-160" text-anchor="middle">${name}</text>${mine ? NORTH(-78, -166, 1.5) : ''}</g>`;
const TOWN = `${house(-1500, 210, 250, 'var(--w1)', 60)}${house(-1270, 170, 200, 'var(--w2)', 50)}${house(-1080, 170, 270, 'var(--w3)', 64)}${house(-620, 170, 230, 'var(--w1)', 56)}${house(-440, 140, 270, 'var(--w2)', 50)}${house(-290, 190, 210, 'var(--w3)', 58)}${house(100, 190, 230, 'var(--w2)', 56)}${house(300, 140, 200, 'var(--w1)', 46)}${house(450, 170, 260, 'var(--w3)', 60)}${house(910, 170, 230, 'var(--w1)', 56)}${house(1100, 170, 270, 'var(--w2)', 60)}${house(1290, 210, 210, 'var(--w3)', 60)}
  <g transform="translate(0 440)"><path d="M-62 0v-346h124V0z" fill="var(--w2)"/><path d="M-74-346L0-424l74 78z" fill="var(--roof)"/><circle cy="-302" r="30" fill="#f7efdc"/><path d="M0-302v-19M0-302l14 9" stroke="#3b2a20" stroke-width="5" stroke-linecap="round"/></g>`;
const CASE = '<path d="M-2 454v-52h64v52z" fill="#a5543c"/><path d="M18 402v-12h24v12" fill="none" stroke="#6d3324" stroke-width="5"/><path d="M8 402h6v52H8zM46 402h6v52h-6z" fill="#6d3324"/>';

export const html = `<div class="gsq"><div class="gsq__s"><div class="gsq__w"><svg viewBox="-960 0 1920 500" aria-hidden="true">${TOWN}${shop(-800, 'Northwind', '#c94f3d', true)}${shop(800, 'Other place', '#4d7a8a')}<path d="M-2000 438h4000v90h-4000z" fill="var(--plaza)"/>${FOLK.map(([who, x]) => pointer(who, x)).join('')}<g transform="translate(-70 0)">${CASE}</g>${stands({ hair: 'beanie', tint: 0, skin: 0, cloth: '#e5a43a', extra: 'glasses' }, 40, 462, 216)}</svg>
    <p class="gsq__q ed-reserve"><span>${ASKS[0].q}</span>${reserveHTML(ASKS.map((a) => a.q))}</p><p class="gsq__a" data-to="-1">${ASKS[0].say}</p><p class="gsq__n"><b data-n>${YES}</b> of ${ASKS.length} questions send people here</p></div></div>
  <p class="gsq__k"><button type="button" class="gsd__b">Ask the next question</button></p><p class="g-told ed-reserve"><span aria-live="polite">${ASKS[0].told}</span>${reserveHTML(ASKS.map((a) => a.told))}</p>
  <ul class="gwl__sr">${ASKS.map((a) => `<li>${a.q} ${a.say} ${a.told}</li>`).join('')}</ul></div>`;

const STAY = 3.4;
export function mount(host) {
  const el = host.querySelector('.gsq'), world = el.querySelector('.gsq__w'), arms = [...el.querySelectorAll('.arm')], ask = el.querySelector('.gsq__q span'), answer = el.querySelector('.gsq__a'), count = el.querySelector('[data-n]'), line = el.querySelector('.g-told span');
  let at = 0, began = 0, held = false, pan = 0; const deg = arms.map(() => 90), seen = STILL ? new Set([0, 1, 2, 3, 4]) : new Set();
  const go = (i, t) => { at = i; began = t; if (!i && !STILL) seen.clear(); set(ask, ASKS[i].q); };
  const scene = timeline({ el, still: 30, frame(t, dt) {
    if (!STILL && !held && t - began > STAY) go((at + 1) % ASKS.length, t);
    const u = STILL ? 9 : t - began, a = ASKS[at], shows = u > 0.75;
    // Arms go down, wait for the question, and swing up one after another.
    arms.forEach((arm, i) => { const up = u > 0.42 + ((i * 5) % 6) * 0.07, want = up ? (a.to < 0 ? 188 : -8) + ((i * 37) % 13) - 6 : 90; deg[i] += STILL ? want - deg[i] : (want - deg[i]) * Math.min(1, dt * 11); arm.style.transform = `rotate(${(deg[i] + (up ? Math.sin(t * 5 + i) * 1.6 : 0)).toFixed(1)}deg)`; });
    if (shows) { seen.add(at); set(answer, a.say); answer.dataset.to = a.to; set(line, a.told); } answer.style.opacity = shows ? 1 : 0; answer.style.scale = (shows ? 0.9 + 0.1 * ease((u - 0.75) / 0.2) : 0.9).toFixed(3);
    set(count, String([...seen].filter((i) => ASKS[i].to < 0).length));
    const to = u > 0.6 ? a.to * -Math.min(575, Math.max(0, 920 - innerWidth / 2)) : 0; pan = STILL ? to : pan + (to - pan) * Math.min(1, dt * 5); world.style.setProperty('--pan', `${pan.toFixed(1)}px`);
  } });
  el.querySelector('button').onclick = () => { held = true; go((at + 1) % ASKS.length, scene.t); scene.redraw(); };
}
