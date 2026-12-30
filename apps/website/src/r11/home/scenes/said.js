// What people say, pegged on washing lines like photographs: three lines in front that stay, every card alike, so nobody is the star. Behind them more
// lines are pulled along slowly, smaller and paler, with everybody else; point at one and it comes to the front. Real words and real faces (shared/said.js).
import { head } from '../../scenes/markup.js';
import { STILL, hash, timeline } from '../../scenes/scene.js';
import { EVERYBODY, said } from '../../shared/said.js';

/** What stays: people who use it, with faces, languages and places mixed. A narrower screen shows the first four, five or six of each line. */
const LINES = [['commute', 'theo', 'hazem', 'k394', 'selfhost', 'romain', 'beyond'], ['will', 'walking', 'onthego', 'tether', 'minakoto', 'haselmond', 'daily'], ['inception', 'camping', 'serge', 'fellows', 'jacob', 'oneplace', 'hhh']];
const OTHERS = EVERYBODY.filter((who) => !LINES.flat().includes(who)).map((who, i) => [hash(i, 17), who]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const rope = (sag) => `<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><path d="M0 1Q50 ${sag} 100 1" fill="none" stroke="var(--rope)" stroke-width="2.500" vector-effect="non-scaling-stroke"/></svg>`;
const BACK = 3;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Meet some<br>happier&nbsp;people.', p: 'They run their agents from trains, tents and long walks, on every kind of computer. This is what they tell everybody&nbsp;else.' })}
  <div class="wl">${Array.from({ length: BACK }, (_, i) => `<div class="wl__b wl__b--${i}" aria-hidden="true">${rope(5)}<div class="wl__t"></div></div>`).join('')}
    ${LINES.map((cards, i) => `<div class="ln ln--${i}">${rope([16, 13, 15][i])}<ul>${cards.map((who) => said(who, { tag: 'li' })).join('')}</ul></div>`).join('\n    ')}
    <div class="wl__up" aria-hidden="true"></div></div>
  <div class="wl__do"><button type="button" class="wl__en" aria-pressed="false">Read them all in English</button></div>`;

/** Pixels a second: neighbours are pulled different ways. */
const PACE = [15, -12, 17];
export function mount(el) {
  const box = el.querySelector('.wl'), up = box.querySelector('.wl__up'), all = el.querySelector('.wl__en'); let english = false, held = -1, card = null;
  const turn = (root) => { for (const input of root.querySelectorAll('input')) input.checked = english; };
  const lines = [...box.querySelectorAll('.wl__b')].map((view, i) => {
    const track = view.querySelector('.wl__t'), mine = OTHERS.filter((_, n) => n % BACK === i), once = mine.map((who) => said(who, { tag: 'div' })).join('');
    // Twice, so a line has no end. The wall on /community has all of them for the keyboard and a screen reader.
    track.innerHTML = once + once; for (const part of track.querySelectorAll('a, input')) part.tabIndex = -1;
    return { view, track, count: mine.length, x: 0, pace: PACE[i], speed: PACE[i], len: 0 };
  });
  const measure = () => { for (const l of lines) l.len = l.track.children[l.count].offsetLeft - l.track.children[0].offsetLeft; };
  new ResizeObserver(measure).observe(box); measure();
  const down = () => { held = -1; card = null; up.replaceChildren(); };
  /** Somebody from behind comes to the front, where they were, at full size. */
  const raise = (one, i) => {
    if (one === card) return; card = one; held = i; const copy = one.cloneNode(true); turn(copy); up.replaceChildren(copy);
    const a = one.getBoundingClientRect(), b = box.getBoundingClientRect(), w = copy.offsetWidth, h = copy.offsetHeight;
    copy.style.left = `${Math.max(12, Math.min(b.width - w - 12, a.left - b.left + a.width / 2 - w / 2)).toFixed(0)}px`; copy.style.top = `${Math.max(0, a.top - b.top + a.height / 2 - h / 2).toFixed(0)}px`;
  };
  lines.forEach(({ view }, i) => { view.addEventListener('pointerover', (e) => { const one = e.target.closest('.said'); if (one && e.pointerType === 'mouse') raise(one, i); }); view.addEventListener('click', (e) => { const one = e.target.closest('.said'); if (one) { e.preventDefault(); raise(one, i); } }); });
  up.addEventListener('pointerleave', down); box.addEventListener('pointerleave', down);
  all.onclick = () => { english = !english; all.setAttribute('aria-pressed', String(english)); turn(box); };
  if (STILL) return;
  timeline({ el: box, frame(_, dt) { lines.forEach((l, i) => { l.speed += ((held === i ? 0 : l.pace) - l.speed) * Math.min(1, dt * 6); l.x += l.speed * dt; if (l.len) l.track.style.transform = `translate3d(${-(((l.x % l.len) + l.len) % l.len).toFixed(2)}px, 0, 0)`; }); } });
}
