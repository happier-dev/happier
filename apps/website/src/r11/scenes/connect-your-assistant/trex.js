// A T-rex: a big mouth, and arms too short to reach anything. That is an assistant without Happier. Here it gets a pair of hands, and they
// reach every computer you have, from one edge of the screen to the other. Press another assistant: another dinosaur, the same hands.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { WHO, keys, logo, setState, state } from './parts.js';

/** Your sessions, each on its own computer. `x` is its place in hundredths of the screen, `up` how high it stands. */
const SESSIONS = [
  { name: 'Release notes', on: 'MacBook Pro', s: 'done', by: 'codex', x: 9, up: 0, kind: 'laptop' }, { name: 'Checkout redesign', on: 'devbox', s: 'work', by: 'claude', x: 24.5, up: 26, kind: 'tower' },
  { name: 'Import speed-up', on: 'Mac Studio', s: 'done', by: 'claude', x: 76, up: 18, kind: 'screen' }, { name: 'Login tests', on: 'Cloud computer', s: 'done', by: 'codex', x: 91.5, up: 0, kind: 'cloud' },
];
const START = 0, IMPORT = 2;
const BOX = {
  laptop: '<rect x="18" y="12" width="84" height="54" rx="6" fill="var(--case)"/><rect x="23" y="17" width="74" height="44" rx="2" fill="var(--scr)"/><path d="M6 66h108l-6 8H12z" fill="var(--case2)"/>',
  screen: '<rect x="10" y="2" width="100" height="58" rx="7" fill="var(--case)"/><rect x="16" y="8" width="88" height="46" rx="2" fill="var(--scr)"/><path d="M52 60h16l3 14H49z" fill="var(--case2)"/>',
  tower: '<rect x="30" y="2" width="60" height="72" rx="7" fill="var(--case)"/><rect x="36" y="9" width="48" height="36" rx="2" fill="var(--scr)"/><path d="M38 54h30M38 62h30" stroke="var(--case2)" stroke-width="4"/><circle cx="79" cy="58" r="3.5" fill="#7ad08f"/>',
  cloud: '<path d="M34 74c-16 0-26-10-26-22s9-20 21-20C32 14 44 4 60 4c15 0 27 9 31 24 13 0 22 10 22 23s-10 23-24 23z" fill="var(--case)"/><rect x="34" y="28" width="52" height="36" rx="3" fill="var(--scr)"/>',
};
const box = (s, i) => `<li style="--x:${s.x};--up:${s.up}px" data-i="${i}"><span class="crx__m"><svg viewBox="0 0 120 76" aria-hidden="true">${BOX[s.kind]}</svg><i>${logo(s.by)}</i></span>${state(s.s)}<b>${s.name}</b><small>${s.on}</small></li>`;

/** Every dinosaur is the same body with something of its own. */
const BITS = `<g data-for="chatgpt" class="b2"><path d="M152 24l-16-14 4 28zM148 60l-24-8 8 26zM132 84l-26-2 14 22zM114 112l-26 0 14 20zM88 134l-24 4 16 16zM56 132l-18 8 20 12z"/></g>
  <g data-for="claude"><path d="M176 10c-4-14-16-16-22-12 8 2 10 8 10 14zM190 8c0-14-10-20-18-18 8 5 8 12 8 18z" fill="#f6c6a2"/></g>
  <g data-for="grok-bot" fill="#8f887a"><circle cx="140" cy="106" r="9"/><circle cx="120" cy="134" r="7"/><circle cx="152" cy="86" r="5"/><circle cx="84" cy="150" r="6"/><circle cx="58" cy="142" r="4"/><circle cx="170" cy="24" r="4"/></g>
  <g data-for="cursor"><path d="M252 12l14-26 8 30z" fill="#e8ecff"/><path d="M226 8l6-17 9 17z" fill="#e8ecff"/></g>
  <g data-for="codex-cli" fill="none"><path d="M170 34c-6-40 48-44 50-6" stroke="#20252f" stroke-width="7"/><rect x="164" y="26" width="15" height="24" rx="7" fill="#20252f"/></g>
  <g data-for="claude-code" fill="none" stroke="#7d3218" stroke-width="7" stroke-linecap="round"><path d="M148 72c-12 4-18 10-22 18M130 104c-9 3-14 8-18 15M104 132c-6 3-10 8-12 13M74 146l-6 11"/></g>
  <g data-for="any-mcp"><path d="M140 78l36-6M112 132l22 18M218 14l22 20M70 142l8 22" stroke="#efe2c4" stroke-width="10" opacity=".85"/><path d="M150 40l18 4M128 160l20 26" stroke="#8a6336" stroke-width="2.5" stroke-dasharray="6 5"/></g>`;
const DINO = `<svg class="crx__d" viewBox="0 -18 300 298" aria-hidden="true"><path class="b2" d="M170 178c22 6 34 22 30 40l-6 26h20c6 0 8 10 4 14h-42c-6-20-16-40-22-60z"/>
  <path class="b" d="M126 124C90 146 40 138 4 92c4 60 62 110 132 108z"/><path class="b" d="M104 164c-6-52 14-86 48-102l58-4c12 44 12 92-20 126-28 28-80 22-86-20z"/><path class="u" d="M198 80c14 40 6 78-18 104-16-20-18-70-2-104z"/>
  <path class="b" d="M130 158c24-10 48 8 44 40-2 16-10 22-10 32l2 14h20c7 0 9 11 4 15h-46c-4-20-4-30-10-40-14-20-18-50-4-61z"/><path class="u" d="M166 251h22v8h-24zM194 250h20v8h-20z"/>
  <g class="jaw"><path class="b2" d="M164 54l100 12c0 20-24 28-50 28-26 0-46-12-50-40z"/><path d="M186 62l72 8c-6 10-26 14-44 14-14 0-24-8-28-22z" fill="#7a2233"/></g>
  <path d="M208 64l5 11 6-10zM224 66l5 11 6-10zM240 67l5 10 6-9zM256 67l5 9 6-9z" fill="#fff"/><path class="b" d="M148 46c2-34 40-44 82-40 38 4 60 20 60 42 0 14-8 21-22 21l-64-3c-30 4-56-2-56-20z"/>
  <circle cx="200" cy="30" r="12" fill="#fff"/><circle class="eye" cx="203" cy="31" r="6" fill="#171513"/><circle cx="272" cy="28" r="3" fill="#171513" opacity=".5"/>${BITS}</svg>`;
const HAND = '<svg class="crx__h" viewBox="-14 -22 56 44" aria-hidden="true"><g fill="#fff" stroke="#23201d" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"><rect x="-10" y="-11" width="11" height="22" rx="5"/><path d="M0-10c6-5 13-5 18-3l19 5c5 1 5 9 0 9l-15-1c4 2 3 7 0 8 2 3 0 6-3 6-3 3-14 3-19-3z"/><path d="M8-10c0-6 6-10 9-7 3 3-1 7-3 9" /></g></svg>';
/** The land they live in: a volcano far off, hills and ferns. */
const fern = (x, y, s, f) => `<g transform="translate(${x} ${y}) scale(${s * f} ${s})"><path d="M0 0C2-26 12-42 30-52M0 0C-2-30-12-44-26-50M0 0C0-34 2-50 4-66" fill="none" stroke="var(--fern)" stroke-width="7" stroke-linecap="round"/></g>`;
const LAND = `<svg class="crx__l" viewBox="0 0 1920 330" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><path d="M1500 262l92-150q12-14 24-6 14 8 26-2 12-6 20 8l104 150z" fill="var(--rock)"/><path d="M1592 112q12-14 24-6 14 8 26-2 12-6 20 8l10 16-16 20-14-14-16 24-18-22-14 10z" fill="#d8674a"/>
  <path d="M0 262C200 214 420 210 640 252S1100 290 1300 240s460-34 620 6v90H0z" fill="var(--hill)"/><path d="M0 286c300-24 620-20 960-18s700-4 960 14v60H0z" fill="var(--ground)"/>${fern(40, 300, 1, 1)}${fern(1880, 296, 1.1, -1)}${fern(690, 284, .6, 1)}</svg>`;

const SAY = ['One session is waiting for you. <b>Import speed-up</b> asks: keep the old CSV format?', 'Sent. It’s working&nbsp;again.', 'Import speed-up is done. 14&nbsp;tests&nbsp;pass.'];
export const html = `<div class="crx" data-who="chatgpt" data-step="2" style="--d:${WHO[0].hue};--dk:${WHO[0].ink}"><div class="crx__s">${LAND}<ul>${SESSIONS.map(box).join('')}</ul>
    <svg class="crx__a crx__a--far" aria-hidden="true"><path/></svg><div class="crx__r">${DINO}<i class="crx__g">${WHO.map((a) => `<span data-for="${a.id}">${logo(a.mark)}</span>`).join('')}</i></div><svg class="crx__a" aria-hidden="true"><path/></svg>${HAND}${HAND}
    <div class="crx__y">${person('maya', { full: true })}<p><span data-w="0">What is blocked?</span><span data-w="1">Keep it</span></p></div>
    <div class="crx__q">${SAY.map((t, i) => `<p data-w="${i}">${t}</p>`).join('')}<button type="button" class="go">Keep it</button></div></div>
  ${keys('Ask from', WHO.map((a) => [a.mark, a.name]))}</div>`;

/** Seconds: a hand starts the release notes, you answer, the other hand passes it on, the result comes back, the next assistant. */
const LEFT = 0.7, TAP = 0.45, SENT = 3.5, DONE = 6, HOME = 8.1, LAP = 8.7;
export function mount(host) {
  const el = host.querySelector('.crx'), stage = el.querySelector('.crx__s'), rex = el.querySelector('.crx__r'), jaw = el.querySelector('.jaw'), eye = el.querySelector('.eye'), [far, near] = el.querySelectorAll('.crx__a path'), [farHand, nearHand] = el.querySelectorAll('.crx__h'), items = [...el.querySelectorAll('li')], states = items.map((n) => n.querySelector('em')), chips = [...el.querySelectorAll('.ca-k button')], yes = el.querySelector('.crx__q button');
  let who = 0, began = 0, held = false, said = true, spots = [], chest = [0, 0], size = 1, scene;
  const measure = () => { const b = stage.getBoundingClientRect(), r = rex.getBoundingClientRect(); size = r.width / 300; chest = [r.left - b.left + 196 * size, r.top - b.top + 128 * size]; spots = items.map((n) => { const m = n.querySelector('.crx__m').getBoundingClientRect(); return [m.left - b.left + m.width / 2, m.top - b.top + 6]; }); };
  const wear = (i) => { who = i; el.dataset.who = WHO[i].id; el.style.setProperty('--d', WHO[i].hue); el.style.setProperty('--dk', WHO[i].ink); press(chips, i); };
  /** How far a hand is out at second u, if it leaves at `a` and comes home at `b`. */
  const out = (u, a, b) => { const k = clamp((u - a) / TAP); const back = clamp((u - b) / 0.4); return (1 - (1 - k) ** 3) * (1 - ease(back)); };
  function arm(path, hand, to, dir, e, t, shy) {
    const rest = [chest[0] + 40 * size + shy * 7, chest[1] + 16 * size - shy * 4], x = lerp(rest[0], to[0] - dir * 24, e), y = lerp(rest[1], to[1] - 16, e) + Math.sin(e * Math.PI) * -26, len = Math.abs(x - chest[0]), wave = Math.sin(t * 2.4 + dir) * 7 * e;
    path.setAttribute('d', `M${chest[0].toFixed(1)} ${chest[1].toFixed(1)}C${(chest[0] + dir * len * 0.4).toFixed(1)} ${(chest[1] + 44 * e + wave).toFixed(1)} ${(x - dir * len * 0.34).toFixed(1)} ${(y - 58 * e - wave).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`);
    const angle = lerp(20, dir > 0 ? 42 : 138, e); hand.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${angle.toFixed(1)}deg) scale(${lerp(0.5, 1, clamp(e * 3)).toFixed(2)}) scaleY(${dir > 0 || e < 0.3 ? 1 : -1})`;
  }
  const show = (step) => { if (el.dataset.step !== String(step)) el.dataset.step = step; };
  const frame = (t) => {
    let u = STILL ? (said ? DONE + 1 : SENT - 0.5) : t - began; if (!STILL && u > LAP) { began = t; u = 0; if (!held) wear((who + 1) % WHO.length); }
    show(u < SENT ? 0 : u < DONE ? 1 : 2); yes.disabled = u >= SENT;
    setState(states[START], u < LEFT + TAP ? 'done' : 'work'); setState(states[IMPORT], u < SENT + TAP ? 'needs' : u < DONE ? 'work' : 'done');
    const shy = u < LEFT ? Math.sin(u * 22) : 0; // it tries, with arms like that
    arm(near, nearHand, spots[START], -1, out(u, LEFT, HOME), t, shy); arm(far, farHand, spots[IMPORT], 1, out(u, SENT, HOME), t, shy);
    items.forEach((n, i) => n.toggleAttribute('data-hit', (i === START && u > LEFT + TAP - 0.1 && u < LEFT + 0.9) || (i === IMPORT && u > SENT + TAP - 0.1 && u < SENT + 0.9)));
    const talks = (u > 0.3 && u < 2.2) || (u > SENT + 0.1 && u < SENT + 1) || (u > DONE && u < DONE + 1.3); jaw.style.transform = talks && !STILL ? `rotate(${(4 + Math.abs(Math.sin(t * 9)) * 13).toFixed(1)}deg)` : '';
    eye.style.transform = `translate(${u < SENT ? (u > LEFT && u < 1.8 ? -4 : -2) : 3}px, 1px)`; rex.style.transform = `translateY(${(Math.sin(t * 2.2) * 1.5 - Math.abs(shy) * 3).toFixed(1)}px)`;
  };
  measure(); scene = timeline({ el, still: 0, frame });
  addEventListener('resize', () => setTimeout(() => { measure(); scene.redraw(); }, 160)); document.fonts.ready.then(() => { measure(); scene.redraw(); });
  chips.forEach((b, i) => { b.onclick = () => { held = true; said = false; wear(i); began = scene.t; scene.redraw(); }; }); yes.onclick = () => { held = said = true; began = scene.t - SENT; scene.redraw(); };
}
