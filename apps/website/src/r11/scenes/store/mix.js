// Pick and mix: a wall of bins as wide as the screen, one for each kind of thing in the Store, and a paper bag. Press a bin and a scoop of it drops into
// your bag. The names and lines are the Store's own (storeKinds.ts), so a kind that is added there has a bin here.
import { STILL, hash } from '../scene.js';
import { STORE_KINDS, storeKindHref } from '../../storeKinds.ts';
import { range, tell } from './parts.js';

/** One name for what the Store lists under two. */
const SAME = { botTemplate: 'bot', promptBundle: 'prompt' };
export const KINDS = STORE_KINDS.filter((k) => !SAME[k.id]);
const HUES = ['#e8577e', '#f4b942', '#4aa79a', '#5b82f2', '#e0862a', '#8d6bd1', '#6cb063', '#d5435f', '#3f9fc4'];
/** Nine sweets, 44 by 44 around the middle. `c` is their colour. */
const SWEETS = [
  (c) => `<circle r="19" fill="#fff"/><path d="M0 0q-4-14 8-18 12 6 11 19-8 4-19-1M0 0q14-4 18 8-6 12-19 11-4-8 1-19M0 0q4 14-8 18-12-6-11-19 8-4 19 1M0 0q-14 4-18-8 6-12 19-11 4 8-1 19" fill="${c}"/>`,
  (c) => `<g fill="${c}"><circle cx="-9" cy="-15" r="6"/><circle cx="9" cy="-15" r="6"/><circle cy="-9" r="12"/><ellipse cy="9" rx="13" ry="12"/><circle cx="-14" cy="4" r="6"/><circle cx="14" cy="4" r="6"/><circle cx="-9" cy="18" r="6"/><circle cx="9" cy="18" r="6"/></g><g fill="#fff" opacity=".55"><circle cx="-4" cy="-10" r="2"/><circle cx="4" cy="-10" r="2"/><ellipse cy="9" rx="6" ry="7"/></g>`,
  (c) => `<rect x="-17" y="-17" width="34" height="34" rx="5" fill="#fff"/><path d="M-17-8h34M-17 8h34" stroke="${c}" stroke-width="9"/>`,
  (c) => `<path d="M0 19C-26 2-20-20-6-18q5 1 6 6 1-5 6-6C20-20 26 2 0 19z" fill="${c}"/><path d="M-11-8q1-5 5-5" stroke="#fff" stroke-width="3.500" fill="none" stroke-linecap="round" opacity=".7"/>`,
  (c) => `<circle r="14" fill="none" stroke="${c}" stroke-width="11"/><g fill="#fff"><circle cx="-13" cy="-4" r="1.800"/><circle cx="3" cy="-15" r="1.800"/><circle cx="13" cy="4" r="1.800"/><circle cx="-4" cy="14" r="1.800"/></g>`,
  (c) => `<path d="M-13-9h26v18h-26z" fill="${c}"/><path d="M-13-6q-12-12-10 6 0 14 10 6zM13-6q12-12 10 6 0 14-10 6z" fill="${c}"/><path d="M-5-9v18M5-9v18" stroke="#fff" stroke-width="3" opacity=".75"/>`,
  (c) => `<path d="M-20 6q0-22 20-22T20 6z" fill="${c}"/><path d="M-20 6h40v5q0 6-8 6h-24q-8 0-8-6z" fill="#fff"/><path d="M-10-7q4-5 9-5" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" opacity=".7"/>`,
  (c) => `<path d="M-15-14L16 13" stroke="${c}" stroke-width="13" stroke-linecap="round"/><path d="M-12-15l-5 6M-3-8l-5 6M6 0l-5 6M15 7l-5 6" stroke="#fff" stroke-width="3.500" stroke-linecap="round"/>`,
  (c) => `<path d="M0-20l6 13 14 1-10 10 3 14L0 11l-13 7 3-14-10-10 14-1z" fill="${c}"/>`,
];
const sweet = (i, k = i) => SWEETS[i % SWEETS.length](HUES[k % HUES.length]);
const heap = (i) => `<svg viewBox="0 0 160 84" preserveAspectRatio="xMidYMax slice" aria-hidden="true">${range(15, (n) => { const row = n < 6 ? 0 : n < 11 ? 1 : n < 14 ? 2 : 3, at = [n, n - 6 + 0.5, n - 11 + 1.2, 2.2][row]; return `<g transform="translate(${(at * 29 + 8 + hash(n, i) * 9).toFixed(0)} ${70 - row * 19}) rotate(${(hash(i, n) * 360).toFixed(0)}) scale(.86)">${sweet(i, hash(n, i + 7) > 0.72 ? i + 3 : i)}</g>`; }).join('')}</svg>`;
const plural = (k, n) => (n === 1 ? k.one : k.label), START = ['workflow', 'crew', 'pet'];
const full = (mix) => { const list = [...mix].map(([id, n]) => { const k = KINDS.find((x) => x.id === id); return `${n} ${plural(k, n)}`; }); return list.length ? `<b>In your bag:</b> ${list.slice(-4).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more ${list.length === 5 ? 'kind' : 'kinds'}` : ''}` : '<b>Your bag is empty.</b> Press a bin.'; };
const start = new Map(START.map((id) => [id, 1]));

export const html = `<div class="px"><ul class="px__w">${KINDS.map((k, i) => `<li><button type="button" data-k="${k.id}" data-i="${i}">${heap(i)}<b>${k.label}</b></button></li>`).join('')}</ul>
  <div class="px__b"><svg class="px__s" viewBox="0 0 190 200" aria-hidden="true"><g class="px__in">${START.map((id, n) => `<g transform="translate(${50 + n * 44} ${54 - (n % 2) * 10}) rotate(${n * 40})">${sweet(KINDS.findIndex((k) => k.id === id))}</g>`).join('')}</g><path d="M14 52l10 9 12-9 12 9 12-9 12 9 12-9 12 9 12-9 12 9 12-9 12 9 12-9 12 9 10-9-12 134q-1 8-9 8H35q-8 0-9-8z" fill="#fffaf0"/>${range(6, (i) => `<path d="M${36 + i * 24} 60l${(i - 2.5) * -2.4} 134" stroke="#e8577e" stroke-width="9" opacity=".85"/>`).join('')}<circle cx="95" cy="126" r="31" fill="#fffaf0"/><path d="M83 122v9a12 12 0 0 0 24 0v-9" fill="none" stroke="#1d1a22" stroke-width="6" stroke-linecap="round"/></svg>
    <div class="px__t"><p class="px__l" aria-live="polite">${full(start)}</p><p class="px__h">${KINDS.find((k) => k.id === 'workflow').desc}</p><p class="px__a"><a href="/store">Look through the Store</a><button type="button" class="px__x">Empty the bag</button></p></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.px'), wall = el.querySelector('.px__w'), buttons = [...el.querySelectorAll('.px__w button')], bag = el.querySelector('.px__s'), into = el.querySelector('.px__in'), text = el.querySelector('.px__l'), hint = el.querySelector('.px__h'), link = el.querySelector('.px__a a'), mix = new Map(start);
  let own = false, seen = false, turn = 0;
  const show = () => tell(text, full(mix));
  /** One more in the bag: it lies on top of the last ones, so a full bag stays a bag. */
  function lands(i) { const n = [...mix.values()].reduce((a, b) => a + b, 0); into.insertAdjacentHTML('beforeend', `<g transform="translate(${(34 + hash(n, 2) * 122).toFixed(0)} ${(56 - Math.min(26, n * 2) * hash(n, 5) - 4).toFixed(0)}) rotate(${(hash(n, 9) * 360).toFixed(0)})">${sweet(i)}</g>`); while (into.children.length > 16) into.firstElementChild.remove(); if (!STILL) bag.animate([{ transform: 'scale(1, 1)' }, { transform: 'scale(1.05, .93)' }, { transform: 'scale(1, 1)' }], { duration: 220, easing: 'ease-out' }); }
  function scoop(i) {
    const k = KINDS[i], from = buttons[i].getBoundingClientRect(), to = bag.getBoundingClientRect(), home = el.getBoundingClientRect(); mix.set(k.id, (mix.get(k.id) || 0) + 1); const n = mix.get(k.id); mix.delete(k.id); mix.set(k.id, n); show(); tell(hint, k.desc); link.href = storeKindHref(k.id); link.textContent = `See ${k.label} in the Store`;
    buttons[i].firstElementChild.animate?.(STILL ? [] : [{ transform: 'none' }, { transform: 'translateY(7px) scale(1, .92)' }, { transform: 'none' }], { duration: 320, easing: 'ease-out' });
    if (STILL) { lands(i); return; }
    range(3, (j) => { const s = document.createElement('i'); s.className = 'px__f'; s.innerHTML = `<svg viewBox="-22 -22 44 44">${sweet(i, j === 2 ? i + 3 : i)}</svg>`; const x0 = from.left + from.width * (0.3 + j * 0.2) - home.left - 20, y0 = from.top - home.top + 30, x1 = to.left + to.width * (0.3 + j * 0.18) - home.left - 20, y1 = to.top - home.top + 34, high = Math.min(y0, y1) - 60 - j * 14; el.append(s);
      const a = s.animate(range(13, (q) => { const v = q / 12; return { transform: `translate(${x0 + (x1 - x0) * v}px, ${(1 - v) ** 2 * y0 + 2 * v * (1 - v) * high + v * v * y1}px) rotate(${v * 420 * (x1 > x0 ? 1 : -1)}deg)` }; }), { duration: 620, delay: j * 70, easing: 'linear', fill: 'both' }); a.onfinish = () => { s.remove(); if (j === 1) lands(i); }; });
  }
  buttons.forEach((b, i) => { b.onclick = () => { own = true; scoop(i); }; });
  el.querySelector('.px__x').onclick = () => { own = true; mix.clear(); into.replaceChildren(); show(); };
  if (STILL) return;
  // Until somebody presses, the bag fills by itself, now from here, now from there.
  new IntersectionObserver((es) => { seen = es.at(-1).isIntersecting; if (seen && !own && !turn) { turn = 1; setTimeout(() => !own && scoop(3), 120); } }, { threshold: 0.35 }).observe(el);
  setInterval(() => { if (!seen || own || document.hidden) return; turn += 1; if (turn % 15 === 0) { mix.clear(); into.replaceChildren(); } const can = [...wall.children].map((_, i) => i); scoop(can[Math.floor(hash(turn, 3) * can.length)]); }, 1150);
}
