// A brick wall as wide as the screen, and your pages behind it on tiptoe. On this side people walk by; what they can see over the wall is what
// search shows them. Some pages only miss a little, some are seen but say nothing, and some nobody has ever seen. The agent on the wall
// gives the ones you choose a hand.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { helper, keys, stands, told } from './parts.js';
import { somebody } from '../teams/people.js';

const TOP = 214, UP = 128;
/** kind 0: nearly on page one. 1: seen, rarely pressed. 2: live, never found. 3: up there already. */
const PAGES = [
  { x: -770, kind: 0, q: 'decaf that tastes good', n: 'position 14', title: 'Decaf, but good', c: '#f2b8a2' },
  { x: -550, kind: 1, q: 'house espresso', n: 'seen often, pressed rarely', title: 'Espresso that forgives you', c: '#f5d58a' },
  { x: -330, kind: 0, q: 'pour over ratio', n: 'position 11', title: '15 g to 250 g', c: '#a9d8c9' },
  { x: -110, kind: 3, q: 'coffee subscription', n: 'position 3', title: 'Coffee every Thursday', c: '#c9c1f0' },
  { x: 110, kind: 1, q: 'grind size chart', n: 'seen often, pressed rarely', title: 'Which grind for which pot', c: '#f2b8a2' },
  { x: 330, kind: 2, q: '/journal/harvest-notes', n: 'not seen in 28 days', title: 'Notes from the harvest', c: '#f5d58a' },
  { x: 550, kind: 0, q: 'cold brew at home', n: 'position 17', title: 'Cold brew overnight', c: '#a9d8c9' },
  { x: 770, kind: 2, q: '/wholesale', n: 'not seen in 28 days', title: 'Beans for your café', c: '#c9c1f0' },
];
const KINDS = [
  ['Close to page one', 'People already see these further down. A better title, intro or section often moves them.'],
  ['Seen but rarely clicked', 'Everybody sees them, and nobody is curious. The agent rewrites the title and the snippet.'],
  ['Live but not found', 'In your sitemap, and no search has shown them in 28 days. The agent finds out why.'],
];
const START = [22, UP, -26, UP], FOCUS = [-330, -330, 440];
const words = (s) => { const w = s.split(' '), cut = w.reduce((b, _, i) => (Math.abs(w.slice(0, i).join(' ').length - s.length / 2) < Math.abs(w.slice(0, b).join(' ').length - s.length / 2) ? i : b), 1); return s.length < 14 ? [s] : [w.slice(0, cut).join(' '), w.slice(cut).join(' ')]; };
const page = (p) => `<g class="gwl__p" data-k="${p.kind}"><path d="M-56 0h90l22 22v190H-56z" fill="${p.c}"/><path d="M34 0v22h22z" fill="rgba(0,0,0,.18)"/><g class="eyes"><circle cx="-18" cy="34" r="10" fill="#fff"/><circle cx="18" cy="34" r="10" fill="#fff"/><g class="pupil"><circle cx="-18" cy="35" r="5" fill="#201d1a"/><circle cx="18" cy="35" r="5" fill="#201d1a"/></g></g><path class="smile" d="M-10 54q10 10 20 0" fill="none" stroke="#201d1a" stroke-width="3" stroke-linecap="round"/>
  <g class="said">${words(p.title).map((w, i) => `<text x="0" y="${86 + i * 18}" text-anchor="middle">${w}</text>`).join('')}</g><g class="mute" fill="rgba(32,29,26,.28)"><rect x="-38" y="78" width="76" height="7" rx="3.500"/><rect x="-26" y="94" width="52" height="7" rx="3.500"/></g></g>`;
const hands = (p) => `<g class="gwl__h" transform="translate(${p.x} ${TOP})">${[-40, 40].map((x) => `<path d="M${x - 11} 3c-2-15 24-15 22 0v11c0 6-22 6-22 0z" fill="${p.c}"/><path d="M${x - 4} 4v10M${x + 4} 4v10" stroke="rgba(0,0,0,.22)" stroke-width="2"/>`).join('')}</g>`;
const label = (p, i) => `<g transform="translate(${p.x} ${TOP + 58})"><text class="q" text-anchor="middle">${p.kind === 2 ? p.q : `“${p.q}”`}</text><text class="n" y="21" text-anchor="middle">${p.n}</text></g>`;
/** Bricks from edge to edge: one pattern, two rows. */
const WALL = `<defs><pattern id="gwl-b" width="84" height="44" patternUnits="userSpaceOnUse" y="${TOP}"><path d="M0 0h84v44H0z" fill="var(--mortar)"/><path d="M2 2h80v18H2zM-40 24h80v18h-80zM44 24h80v18H44z" fill="var(--brick)"/><path d="M2 2h80v4H2z" fill="rgba(255,255,255,.07)"/></pattern></defs><rect x="-1600" y="${TOP}" width="3200" height="206" fill="url(#gwl-b)"/><rect x="-1600" y="${TOP - 12}" width="3200" height="16" fill="var(--cap)"/><rect x="-1600" y="420" width="3200" height="90" fill="var(--walk)"/><path d="M-1600 420h3200" stroke="rgba(0,0,0,.2)" stroke-width="6"/>`;
/** People on the pavement, walking for ever from one side to the other. */
const WALKERS = Array.from({ length: 7 }, (_, i) => ({ who: somebody(i * 3 + 2), dir: i % 2 ? -1 : 1, speed: 42 + ((i * 13) % 26), off: i * 460 }));

export const html = `<div class="gwl"><div class="gwl__s"><svg class="gwl__w" viewBox="-960 0 1920 510" aria-hidden="true">${PAGES.map((p, i) => `<g data-page="${i}" transform="translate(${p.x} ${TOP - UP})" class="lit">${page(p)}</g>`).join('')}${WALL}${PAGES.map(hands).join('')}${PAGES.map(label).join('')}
    <g class="gwl__a">${helper('claude', 0, 0, 78)}</g>${WALKERS.map((w) => `<g class="gwl__m"><g>${stands(w.who, 0, 0, 168)}</g></g>`).join('')}</svg></div>
  <p class="gwl__sr">${PAGES.map((p) => `${p.q}: ${p.n}. ${p.title}.`).join(' ')}</p>${keys('Which pages to help', KINDS.map((k) => k[0]))}${told(KINDS[0][1], KINDS.map((k) => k[1]))}</div>`;

const TURN = 5.6;
export function mount(host) {
  const el = host.querySelector('.gwl'), world = el.querySelector('.gwl__w'), pages = [...el.querySelectorAll('[data-page]')], grips = [...el.querySelectorAll('.gwl__h')], folk = [...el.querySelectorAll('.gwl__m')], robot = el.querySelector('.gwl__a'), buttons = [...el.querySelectorAll('.g-keys button')], line = el.querySelector('.g-told span');
  let kind = 0, began = STILL ? -9 : 0, held = false, pan = null; const h = PAGES.map((p) => START[p.kind]); let spot = PAGES[2].x;
  const pick = (k, t) => { kind = k; began = t; press(buttons, k); set(line, KINDS[k][1]); };
  const scene = timeline({ el, still: 40, frame(t, dt) {
    if (!STILL && !held && t - began > TURN) pick((kind + 1) % 3, t);
    const u = t - began, mine = PAGES.map((p, i) => i).filter((i) => PAGES[i].kind === kind); let target = PAGES[mine[0]].x;
    PAGES.forEach((p, i) => {
      const n = mine.indexOf(i), turn = 0.7 + n * 0.75, on = p.kind === 3 || (n >= 0 && u > turn), want = on ? UP : START[p.kind]; if (n >= 0 && u > turn - 0.55) target = p.x;
      h[i] += STILL ? want - h[i] : (want - h[i]) * Math.min(1, dt * 7); const hop = on && n >= 0 && u - turn < 0.6 ? Math.sin(((u - turn) / 0.6) * Math.PI) * 14 : 0, strain = p.kind === 0 && !on ? Math.max(0, Math.sin(t * 2.6 + i)) * 7 : 0;
      pages[i].setAttribute('transform', `translate(${p.x} ${(TOP - h[i] - hop - strain - (on ? Math.sin(t * 2 + i) * 2 : 0)).toFixed(1)}) rotate(${(on ? Math.sin(t * 1.4 + i) * 1.6 : 0).toFixed(2)})`); pages[i].classList.toggle('lit', on);
      const look = Math.sin(t * 0.8 + i * 1.3) * 3.4; pages[i].querySelector('.pupil').setAttribute('transform', `translate(${look.toFixed(1)} ${on ? 2 : -1})`); grips[i].style.opacity = p.kind === 2 && !on ? (Math.sin(t * 1.9 + i) > -0.2 ? 1 : 0) : 1;
    });
    spot += STILL ? target + 88 - spot : clamp(target + 88 - spot, -900 * dt, 900 * dt); const run = Math.abs(target + 88 - spot) > 4; robot.setAttribute('transform', `translate(${spot.toFixed(1)} ${(TOP - 11 - (run ? Math.abs(Math.sin(t * 14)) * 7 : 0)).toFixed(1)}) rotate(${(run ? Math.sin(t * 14) * 6 : Math.sin(t * 3) * 2).toFixed(1)})`);
    folk.forEach((f, i) => { const w = WALKERS[i], span = 3000, x = ((w.off + t * w.speed) % span) * w.dir - (w.dir * span) / 2; f.setAttribute('transform', `translate(${x.toFixed(1)} ${(494 - Math.abs(Math.sin(t * 5 + i)) * 4).toFixed(1)}) rotate(${(Math.sin(t * 5 + i) * 1.6).toFixed(1)})`); });
    const phone = innerWidth < 1024, to = phone ? -FOCUS[kind] : 0; pan = pan === null || STILL ? to : pan + (to - pan) * Math.min(1, dt * 4); world.style.setProperty('--pan', `${pan.toFixed(1)}px`);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i, STILL ? -9 : scene.t); scene.redraw(); }; });
}
