// The name is a promise, so other people get to say whether we keep it. Three lines in front stay, every card alike, so nobody is the star; behind them
// everything else that was said fills the whole ground like a mosaic, its columns drifting slowly. Point at a tile and it comes to the front. Real words and
// real faces (shared/said.js).
import { head } from '../../scenes/markup.js';
import { STILL, hash, timeline } from '../../scenes/scene.js';
import { EVERYBODY, said } from '../../shared/said.js';

/** What stays, the warmest first, since a narrower screen shows only the first four, five or six of each line. Alike in length within a line, so lines hang close. */
const LINES = [['haselmond', 'k394happier', 'commute', 'lantictac', 'theo', 'romain', 'hq'], ['brophion', 'justgood', 'tether', 'switching', 'will', 'jacob', 'onthego'], ['serge', 'tinker', 'hazem', 'minakoto', 'beyond', 'theoAgain', 'camping']];
/** Whom a phone shows first: only one card of a line fits there. */
const PHONE = 'theo';
const OTHERS = EVERYBODY.filter((who) => !LINES.flat().includes(who)).map((who, i) => [hash(i, 17), who]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const rope = (sag) => `<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><path d="M0 1Q50 ${sag} 100 1" fill="none" stroke="var(--rope)" stroke-width="2.500" vector-effect="non-scaling-stroke"/></svg>`;

export const html = ({ id, more }) => `<div class="mo" aria-hidden="true"></div>${head({ id, more, h2: 'We called it Happier<br>for a&nbsp;reason.', p: 'We want builders, developers, engineers and dreamers to be happier. Every kind word like these truly warms our&nbsp;hearts.' })}
  <div class="wl">${LINES.map((cards, i) => `<div class="ln ln--${i}">${rope([16, 13, 15][i])}<ul>${cards.map((who) => said(who, { tag: 'li', cls: who === PHONE ? 'ph1' : '' })).join('')}</ul></div>`).join('\n    ')}</div>
  <div class="wl__up" aria-hidden="true"></div>
  <div class="wl__do"><button type="button" class="wl__en" aria-pressed="false">Read them all in English</button></div>`;

/** Pixels a second, neighbours in opposite directions; the width a column takes, with its gap; tiles in a column, enough for the tallest section; how long a pointer rests before a tile answers, in ms. */
const PACE = 5, WIDE = 300, TALL = 11, REST = 220;
export function mount(el) {
  const wall = el.querySelector('.mo'), up = el.querySelector('.wl__up'), all = el.querySelector('.wl__en'), box = wall.parentElement; const title = el.querySelector('.sc__h'); let english = false, held = -1, card = null, columns = [], rest = 0;
  const turn = (root) => { for (const input of root.querySelectorAll('input')) input.checked = english; };
  /** As many columns as fit. Each starts somewhere else in the list, so nobody stands beside themselves, and holds its tiles twice, so it has no end. */
  const lay = () => {
    const n = Math.max(2, Math.ceil(wall.offsetWidth / (innerWidth < 700 ? 240 : WIDE))); if (n === columns.length) return;
    wall.innerHTML = Array.from({ length: n }, (_, c) => { const once = Array.from({ length: TALL }, (_, i) => said(OTHERS[(c * TALL + i) % OTHERS.length], { tag: 'div', cls: `mo--${(c * 3 + i * 2) % 5}` })).join(''); return `<div class="mo__c">${once}${once}</div>`; }).join('');
    for (const part of wall.querySelectorAll('a, input')) part.tabIndex = -1; // the wall on /community has all of them for the keyboard and a screen reader
    turn(wall); columns = [...wall.children].map((view, c) => ({ view, x: hash(c, 5) * 400, pace: c % 2 ? -PACE : PACE, speed: 0 }));
    for (const c of columns) { c.len = (c.view.children[TALL]?.offsetTop ?? 0) - c.view.children[0].offsetTop; place(c); }
  };
  const place = (c) => { if (c.len) c.view.style.transform = `translate3d(0, ${-(((c.x % c.len) + c.len) % c.len).toFixed(2)}px, 0)`; };
  const down = () => { held = -1; card = null; up.replaceChildren(); };
  /** A tile comes to the front, where it was, at full size. */
  const raise = (one) => {
    if (one === card) return; card = one; held = [...wall.children].indexOf(one.parentElement); const copy = one.cloneNode(true); turn(copy); up.replaceChildren(copy);
    const a = one.getBoundingClientRect(), b = up.getBoundingClientRect(), w = copy.offsetWidth, h = copy.offsetHeight;
    copy.style.left = `${Math.max(12, Math.min(b.width - w - 12, a.left - b.left + a.width / 2 - w / 2)).toFixed(0)}px`; copy.style.top = `${Math.max(0, a.top - b.top + a.height / 2 - h / 2).toFixed(0)}px`;
  };
  /** Only a tile somebody can see answers: not where the ground fades out behind the words, at the edges and around the button. */
  const seen = (e) => { const r = wall.getBoundingClientRect(), y = e.clientY - r.top, words = title.getBoundingClientRect(); return y > 110 && r.height - y > 150 && !(e.clientY < words.bottom + 20 && Math.abs(e.clientX - r.left - r.width / 2) < Math.min(500, r.width * 0.4)); };
  /** And only when the pointer stays on it: nothing jumps up on the way to somewhere else. */
  wall.addEventListener('pointermove', (e) => { clearTimeout(rest); const one = e.target.closest('.said'); if (one && e.pointerType === 'mouse' && seen(e)) rest = setTimeout(raise, REST, one); });
  wall.addEventListener('pointerleave', () => clearTimeout(rest));
  wall.addEventListener('click', (e) => { const one = e.target.closest('.said'); e.preventDefault(); if (one && seen(e)) raise(one); });
  up.addEventListener('pointerleave', down); box.addEventListener('pointerleave', down);
  all.onclick = () => { english = !english; all.setAttribute('aria-pressed', String(english)); turn(box); };
  new ResizeObserver(lay).observe(wall); lay();
  if (STILL) return;
  timeline({ el: box, frame(_, dt) { columns.forEach((c, i) => { c.speed += ((held === i ? 0 : c.pace) - c.speed) * Math.min(1, dt * 6); c.x += c.speed * dt; place(c); }); } });
}
