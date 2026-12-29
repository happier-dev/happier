// "I spy with my little eye something that …" One picture as wide as the screen, crowded with one small thing for every feature page. Say what you
// look for in your own words: what fits stays bright, and the magnifying glass goes to the best one. Its name in the glass is the way to the page.
// Until somebody takes over, the page plays the game by itself.
import { EMBLEMS } from './emblems.js';
import { STILL } from '../scene.js';

/** What the page looks for by itself, one after the other. */
const RIDDLES = ['always-on', 'office-files', 'databases', 'secrets', 'decisions', 'browser', 'channels', 'ci-releases', 'usage', 'reviews', 'mobile', 'tell-me-when', 'goals', 'self-hosting'];
const symbol = (slug) => `<svg viewBox="0 0 64 64" aria-hidden="true"><use href="#em-${slug}"/></svg>`;
/** Every emblem once in the page, as a symbol; the picture, the glass and the lists all use it. */
export const symbolsHTML = (slugs) => `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${slugs.map((s) => `<symbol id="em-${s}" viewBox="0 0 64 64" overflow="visible">${EMBLEMS[s][1]}</symbol>`).join('')}</svg>`;
export const emblemHTML = (slug) => (EMBLEMS[slug] ? symbol(slug) : '');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** The same "random" place for the same thing, on every render. */
const hash = (s, n) => { let h = n; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 9973; return h / 9973; };

/** `items`: { slug, href, label, hint } of every feature that has an emblem. */
export function spyHTML(items) {
  const first = items.find((x) => x.slug === RIDDLES[0]) ?? items[0], mixed = [...items].sort((a, b) => hash(a.slug, 5) - hash(b.slug, 5));
  return `<div class="spy" data-spy="">
    <form class="spy__ask" role="search"><label for="spy-in">I spy with my little eye something that</label><input id="spy-in" type="search" autocomplete="off" spellcheck="false" placeholder="${esc(EMBLEMS[first.slug][0])}" /></form>
    <p class="spy__hits" role="status"></p>
    <div class="spy__page"><ul aria-hidden="true">${mixed.map((x) => `<li data-slug="${x.slug}" data-href="${x.href}" data-label="${esc(x.label)}" data-words="${esc(`${x.label} ${x.hint} ${EMBLEMS[x.slug][0]}`.toLowerCase())}" style="--dx:${(hash(x.slug, 11) * 26 - 13).toFixed(0)}%;--dy:${(hash(x.slug, 17) * 34 - 17).toFixed(0)}%;--r:${(hash(x.slug, 23) * 34 - 17).toFixed(0)}deg;--k:${(0.86 + hash(x.slug, 29) * 0.34).toFixed(2)}">${symbol(x.slug)}</li>`).join('')}</ul>
      <a class="spy__glass" href="${first.href}"><span class="spy__lens">${symbol(first.slug)}</span><b>${first.label}</b></a></div>
  </div>`;
}

const SMALL = new Set('a an the my me i it its is are be can that this to and or of in on for with while from at by when who you your so do does'.split(' '));
/** How well a thing fits what somebody says: every word that begins one of its words counts, longer words count more. */
export function fits(words, said) {
  const list = words.split(/[^\p{L}\p{N}]+/u), asked = said.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !SMALL.has(w)); if (!asked.length) return 0;
  return asked.reduce((sum, w) => { const stem = w.length > 5 ? w.slice(0, -2) : w; return sum + (list.includes(w) ? w.length + 2 : list.some((x) => x.startsWith(stem)) ? stem.length : 0); }, 0) / asked.length;
}

export function mount(root) {
  const el = root.matches('[data-spy]') ? root : root.querySelector('[data-spy]'), page = el.querySelector('.spy__page'), items = [...page.querySelectorAll('li')], glass = el.querySelector('.spy__glass'), lens = glass.querySelector('.spy__lens'), name = glass.querySelector('b'), input = el.querySelector('input'), hits = el.querySelector('.spy__hits');
  let on = null, hands = false, seen = false, timer = 0, turn = 0;
  /** The glass goes to a thing; what is in it changes when it gets there. */
  function look(li, fast) {
    if (!li) return; on?.removeAttribute('data-on'); on = li; li.setAttribute('data-on', ''); glass.href = li.dataset.href; name.textContent = li.dataset.label;
    const a = page.getBoundingClientRect(), b = li.querySelector('svg').getBoundingClientRect(), r = glass.offsetWidth / 2, x = Math.min(a.width - r - 12, Math.max(r + 12, b.left + b.width / 2 - a.left)), y = b.top + b.height / 2 - a.top;
    glass.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`; glass.setAttribute('data-in', ''); setTimeout(() => { if (on === li) lens.innerHTML = symbol(li.dataset.slug); }, STILL || fast ? 0 : 260);
  }
  function search() {
    const said = input.value.trim(); el.toggleAttribute('data-asked', !!said); if (!said) { items.forEach((li) => li.removeAttribute('data-hit')); hits.textContent = ''; return; }
    const found = items.map((li) => [li, fits(li.dataset.words, said)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]), good = found.filter(([, n]) => n >= found[0][1] * 0.5).slice(0, 4);
    items.forEach((li) => li.toggleAttribute('data-hit', good.some(([x]) => x === li))); glass.toggleAttribute('data-in', !!good.length);
    hits.innerHTML = good.length ? good.map(([li]) => `<a href="${li.dataset.href}">${esc(li.dataset.label)}</a>`).join('') : 'Not in this picture. Try another word.'; if (good.length) look(good[0][0]);
  }
  /** One round of the game: the sentence writes itself, then the glass finds it. */
  function play() {
    clearTimeout(timer); if (!seen || hands || STILL) return; const there = RIDDLES.map((s) => items.find((x) => x.dataset.slug === s)).filter((x) => { const r = x?.getBoundingClientRect(); return r && r.top > 80 && r.top + r.height / 2 + glass.offsetWidth / 2 + 36 < innerHeight; });
    if (!there.length) { timer = setTimeout(play, 1000); return; } const li = there[turn++ % there.length], { slug } = li.dataset;
    const say = EMBLEMS[slug][0]; let n = 0;
    const type = () => { if (hands || !seen) return; n += 2; input.placeholder = say.slice(0, n); if (n < say.length) { timer = setTimeout(type, 34); return; } look(li); timer = setTimeout(play, 3600); };
    type();
  }
  const take = () => { hands = true; clearTimeout(timer); };
  input.addEventListener('focus', () => { take(); input.placeholder = 'stays awake while I sleep'; }); input.addEventListener('input', search);
  el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); if (input.value.trim() && glass.hasAttribute('data-in')) location.assign(glass.href); });
  page.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') return; const li = e.target.closest('li'); if (li && li !== on) { take(); look(li); } });
  page.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) { take(); look(li, true); } });
  let wait = 0; addEventListener('resize', () => { clearTimeout(wait); wait = setTimeout(() => look(on, true), 150); });
  look(items.find((li) => li.dataset.slug === RIDDLES[0]) ?? items[0], true); if (STILL) return;
  new IntersectionObserver(([e]) => { const was = seen; seen = e.isIntersecting; if (seen && !was) { turn = turn || 1; timer = setTimeout(play, 1800); } }, { threshold: 0.25 }).observe(page);
}
