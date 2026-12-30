// The App itself: Home while you customize it. Take a card by its handle and put it somewhere else, and the others make room. A press chooses a card,
// and the row below changes its size. Until somebody does, a pointer moves one card after the other.
import { composer, icon } from '../../engines/aui.js';
import { cursor } from '../markup.js';
import { STILL, clamp, ease } from '../scene.js';
import { keys, say, tell } from '../store/parts.js';
import { CARDS, card } from './cards.js';

const START = [['limits', 'medium'], ['prs', 'medium'], ['checks', 'small'], ['number', 'small'], ['services', 'small'], ['today', 'wide']], SIZES = ['small', 'medium', 'wide'], WORD = { small: 'Small', medium: 'Medium', wide: 'Wide' };
const GRIP = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="3.500" r="1.400"/><circle cx="11" cy="3.500" r="1.400"/><circle cx="5" cy="8" r="1.400"/><circle cx="11" cy="8" r="1.400"/><circle cx="5" cy="12.500" r="1.400"/><circle cx="11" cy="12.500" r="1.400"/></svg>';
/** How the App fills its rows: a wide card takes one, three small ones share one, two others have half each, and one alone fills it. In sixths. */
function widths(sizes) { const out = []; for (let i = 0; i < sizes.length;) { if (sizes[i] === 'wide') { out.push(6); i += 1; } else if (sizes.slice(i, i + 3).join() === 'small,small,small') { out.push(2, 2, 2); i += 3; } else if (sizes[i + 1] && sizes[i + 1] !== 'wide') { out.push(3, 3); i += 2; } else { out.push(6); i += 1; } } return out; }
const FIRST = widths(START.map(([, s]) => s));
const cell = ([id, size], i) => `<li data-id="${id}" data-size="${size}" style="--w:${FIRST[i]}">${card(id, `<button type="button" class="ar-h" aria-label="Move ${CARDS[id].name}. Arrow keys move it.">${GRIP}</button>`)}</li>`;
const HINT = '<b>Take a card and put it where you like.</b> The others make room.', LINES = [HINT, ...START.flatMap(([id]) => SIZES.map((s) => `<b>${CARDS[id].name}: ${WORD[s].toLowerCase()}.</b> ${CARDS[id].say}`))];

export const html = `<div class="ar"><img src="/r11/media/little-things/sky/peak-in-the-clouds.webp" alt="" width="1920" height="960" loading="lazy" decoding="async"><div class="ar__w aui"><div class="ar__top"><p><b>Good morning, Maya</b><span>Customizing Home</span></p><div aria-hidden="true"><i>${icon('image', 15)}Look</i><i>${icon('list', 15)}Sections</i><i>${icon('plus', 15)}Add widget</i><i class="ar__done">Done</i></div></div>
  <div class="ar__c">${composer({ placeholder: 'What would you like to work on?', chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Default' }] })}</div>
  <ul class="ar__g" aria-label="The cards on your Home">${START.map(cell).join('')}</ul></div><i class="ar__p" aria-hidden="true">${cursor('fg')}</i></div>
  ${keys('Size of the chosen card', SIZES.map((s) => WORD[s]), 1)}${say(LINES)}`;

/** Without a visitor: which card goes where, in this order. */
const PLAY = [['prs', 0], ['number', 2], ['today', 0], ['limits', 1], ['services', 3], ['today', 5]];
export function mount(host) {
  const el = host.querySelector('.ar'), grid = el.querySelector('.ar__g'), pointer = el.querySelector('.ar__p'), text = host.querySelector('.sg-say span'), sizes = [...host.querySelectorAll('.sg-k button')], items = () => [...grid.children];
  let own = false, chosen = grid.querySelector('[data-id="limits"]'), drag = null, seen = false, busy = false, n = 0;
  const show = () => { items().forEach((i) => i.toggleAttribute('data-on', own && i === chosen)); sizes.forEach((b, i) => b.setAttribute('aria-pressed', String(chosen.dataset.size === SIZES[i]))); if (own) tell(text, `<b>${CARDS[chosen.dataset.id].name}: ${WORD[chosen.dataset.size].toLowerCase()}.</b> ${CARDS[chosen.dataset.id].say}`); };
  /** Changes the page and lets everybody walk from where they were to where they are. */
  function shift(change, except) { const from = new Map(items().map((i) => [i, i.getBoundingClientRect()])); change(); if (STILL) return; items().forEach((i) => { if (i === except) return; const a = from.get(i), b = i.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top; if (Math.abs(dx) + Math.abs(dy) + Math.abs(a.width - b.width) < 2) return; i.animate([{ transform: `translate(${dx}px, ${dy}px)`, width: `${a.width}px` }, { transform: 'none', width: `${b.width}px` }], { duration: 360, easing: 'cubic-bezier(.2, .9, .3, 1)' }); }); }
  const fill = () => widths(items().map((i) => i.dataset.size)).forEach((w, i) => items()[i].style.setProperty('--w', w));
  const place = (item, i) => { const rest = items().filter((x) => x !== item); grid.insertBefore(item, rest[i] || null); fill(); };
  sizes.forEach((b, i) => { b.onclick = () => { own = true; shift(() => { chosen.dataset.size = SIZES[i]; fill(); }); show(); }; });
  grid.addEventListener('keydown', (e) => { const item = e.target.closest('li'), step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key]; if (!item || !step) return; e.preventDefault(); own = true; chosen = item; const i = items().indexOf(item); shift(() => place(item, clamp(i + step, 0, items().length - 1))); e.target.focus(); show(); });
  /** The card under a finger that isn't the one being carried. */
  const under = (x, y) => items().find((i) => { if (i === drag.item) return false; const r = i.getBoundingClientRect(); return x > r.left && x < r.right && y > r.top && y < r.bottom; });
  function lift(item, x, y) { const r = item.getBoundingClientRect(), g = grid.getBoundingClientRect(); const w = Math.min(r.width, 330); drag = { item, dx: Math.max(16, w - (r.right - x)), dy: Math.min(100, y - r.top), last: null }; const c = item.firstElementChild.cloneNode(true); c.classList.add('ar-lift'); c.style.width = `${w}px`; c.style.height = '128px'; c.setAttribute('aria-hidden', 'true'); grid.parentNode.append(c); drag.c = c; item.dataset.ghost = ''; drag.g = g; carry(x, y); }
  function carry(x, y) { const w = grid.parentNode.getBoundingClientRect(); drag.c.style.transform = `translate(${x - w.left - drag.dx}px, ${y - w.top - drag.dy}px) rotate(1.4deg)`; const o = under(x, y); if (o && o !== drag.last) { drag.last = o; const to = items().indexOf(o); shift(() => place(drag.item, to), drag.item); } else if (!o) drag.last = null; }
  function drop() { const { item, c } = drag, r = item.getBoundingClientRect(), w = grid.parentNode.getBoundingClientRect(); drag = null; const done = () => { c.remove(); delete item.dataset.ghost; }; if (STILL) { done(); return; } const a = c.animate([{ transform: c.style.transform }, { transform: `translate(${r.left - w.left}px, ${r.top - w.top}px)` }], { duration: 190, easing: 'ease-out' }); a.onfinish = done; a.oncancel = done; }
  let down = null;
  grid.addEventListener('pointerdown', (e) => { const item = e.target.closest('li'); if (!item || e.button) return; if (!own && drag) { drop(); } own = true; busy = false; pointer.style.opacity = 0; chosen = item; show(); if (e.pointerType === 'touch' && !e.target.closest('.ar-h')) return; e.preventDefault(); e.target.closest('.ar-h')?.focus(); down = [item, e.clientX, e.clientY, e.pointerId]; });
  addEventListener('pointermove', (e) => { if (!down || e.pointerId !== down[3]) return; if (!drag && Math.hypot(e.clientX - down[1], e.clientY - down[2]) > 5) lift(down[0], down[1], down[2]); if (drag) carry(e.clientX, e.clientY); });
  ['pointerup', 'pointercancel'].forEach((t) => addEventListener(t, () => { if (down && drag) drop(); down = null; }));
  show(); if (STILL) return;
  /** One move of the pointer: to the handle, take it, carry it to where another card stands, let go. */
  function play() {
    if (own || busy || !seen || document.hidden) return; busy = true; const [id, to] = PLAY[n % PLAY.length]; n += 1; const item = grid.querySelector(`[data-id="${id}"]`), box = el.getBoundingClientRect(), r = item.querySelector('.ar-h').getBoundingClientRect(), a = [r.left + r.width / 2 - box.left, r.top + r.height / 2 - box.top], goal = items()[to].getBoundingClientRect(), b = [goal.left + goal.width * 0.5 - box.left, goal.top + 40 - box.top], from = pointer.at || [a[0] + 120, a[1] + 90], t0 = performance.now(); let up = false;
    const step = (now) => { const s = (now - t0) / 1000; if (own) { busy = false; pointer.style.opacity = 0; return; } const live = el.getBoundingClientRect(), p = s < 0.45 ? [0, 1].map((k) => from[k] + (a[k] - from[k]) * ease(s / 0.45)) : [0, 1].map((k) => a[k] + (b[k] - a[k]) * ease((s - 0.55) / 0.75)); pointer.at = p; pointer.style.opacity = 1; pointer.style.transform = `translate(${p[0]}px, ${p[1]}px)`; if (s > 0.5 && !up) { up = true; lift(item, p[0] + live.left, p[1] + live.top); } if (up && drag) carry(p[0] + live.left, p[1] + live.top); if (s > 1.5) { if (drag) drop(); busy = false; setTimeout(play, 750); return; } requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  new IntersectionObserver((es) => { seen = es.at(-1).isIntersecting; if (seen) play(); }, { threshold: 0.3 }).observe(el); document.addEventListener('visibilitychange', play);
}
