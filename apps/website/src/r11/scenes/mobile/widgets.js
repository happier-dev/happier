// Your phone in the moment you hold a finger on it: everything trembles and can be moved. The Lock Screen is on one side, the Home Screen on the other. Pick a widget up and put it where you
// like; the rest make room, as on a phone. The widgets are the app's own renders. Press a kind to find it.
import { reserveHTML } from '../../engines/reserve.js';
import { facts } from '../markup.js';
import { STILL, press } from '../scene.js';
import { HS_GLYPH, esc, glanceHTML } from './os.js';

/** The seven kinds, in the words of the widget gallery, and where each one is in the picture. */
const KINDS = [
  ['Sessions', 'See what your Sessions need from you.', 'sessions'], ['Workflow', 'Follow one workflow across its runs.', 'workflow'], ['Triage', 'Watch a queue and what is at its head.', 'triage'], ['Reviews', 'See which reviews need your verdict.', 'reviews'],
  ['Usage', 'Spend, tokens and limits at a glance.', 'usage'], ['Status', 'A check, CI or a Machine: up or down, and since when.', 'status'], ['Metric', 'A number and its trend from a connected plugin.', 'metric'],
];
const HELLO = 'Pick one up and put it where you like.';
const img = (stem, w, h) => ['dark', 'light'].map((t) => `<img class="t-${t}" src="/r11/media/widgets/${stem}-${t}.webp" alt="" width="${w}" height="${h}" loading="lazy" decoding="async" draggable="false">`).join('');
const tile = (id, size, label, inner) => `<li class="wg__t wg__t--${size}"><button type="button" data-w="${id}" aria-label="${esc(label)}. Arrow keys move it.">${inner}</button><small>Happier</small></li>`;
const APPS = ['Notes', 'Camera', 'Clock', 'Music', 'Files', 'Weather', 'Calendar', 'Settings', 'Phone', 'Messages', 'Browser', 'Mail'];
const app = (i) => `<li class="wg__t wg__a" aria-hidden="true"><i class="hs__ico hs__ico--${i}">${HS_GLYPH[i]}</i><small>${APPS[i]}</small></li>`;

export const html = `<div class="wg"><div class="wg__b">
  <div class="wg__l"><p class="wg__d"><span aria-hidden="true">Wed 14</span><img data-w="status" src="/r11/media/widgets/status-inline.webp" alt="Status widget: api.happier.dev, Healthy" width="420" height="37" loading="lazy" decoding="async"></p><b aria-hidden="true">9:41</b><p class="wg__r"><img data-w="metric" src="/r11/media/widgets/metric-rect.webp" alt="Metric widget: Subscribers 12.5K, up 312, with its trend line" width="420" height="116" loading="lazy" decoding="async"><img data-w="usage" src="/r11/media/widgets/usage-rect.webp" alt="Usage widget: Claude limit at 62% of the 5-hour window" width="420" height="151" loading="lazy" decoding="async"></p></div>
  <div class="wg__h"><ul class="wg__g" aria-label="Home Screen">${tile('sessions', 'm', 'Sessions widget: Ship billing retries asks, Allow running pnpm prisma migrate deploy? Next: Docs site rebuild, step 3 of 5, and Review invoice exports, working', `<span class="os">${glanceHTML('preview').widget.replace(/<(\/?)div/g, '<$1span')}</span>`)}${tile('workflow', 'm', 'Workflow widget: Nightly release, Approve the production deploy? with its steps Build, Test, Stage and Approve, and the buttons Approve and Later today', img('workflow-medium', 760, 355))}${tile('triage', 's', 'Triage widget: your Inbox asks, Can you take Checkout fails on Safari 18?', img('triage-small', 360, 360))}${tile('reviews', 's', 'Reviews widget: Approve Retry failed card charges?', img('reviews-small', 360, 360))}${tile('metric', 'm', 'Metric widget from a saved PostHog Insight: 57 sign-ups in 14 days, above usual, with a bar for each day', img('metric-medium', 760, 355))}${APPS.map((_, i) => app(i)).join('')}</ul></div></div>
  <div class="wg__k" role="group" aria-label="Seven kinds of widget, in every size">${KINDS.map(([name, , id]) => `<button type="button" aria-pressed="false" data-kind="${id}">${name}</button>`).join('')}</div>
  <p class="wg__s ed-reserve"><span aria-live="polite">${HELLO}</span>${reserveHTML([HELLO, ...KINDS.map(([name, text]) => `<b>${name}.</b> ${text}`)])}</p>
  ${facts([['Graphs from your plugins', 'A Metric widget draws a number and its trend, such as one of your saved PostHog Insights.'], ['Buttons behind unlock', 'From the medium size up: Allow once, Approve, Retry, Mark seen or Later today. iOS asks you to unlock first.'], ['Private when locked', 'Amounts of money stay hidden on a locked phone and in StandBy unless you turn on Show amounts when locked.'], ['Honest about its age', 'Every widget says when its data is out of date.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.wg'), grid = el.querySelector('.wg__g'), kinds = [...el.querySelectorAll('[data-kind]')], says = el.querySelector('.wg__s > span'), tiles = () => [...grid.children]; let drag = null, hold = 0, quiet = false;
  new IntersectionObserver(([e]) => el.toggleAttribute('data-seen', e.isIntersecting)).observe(el);
  /** Change the order, and let everything glide to its new place. */
  const move = (change) => {
    const was = new Map(tiles().map((li) => [li, [li.offsetLeft, li.offsetTop]])); change();
    if (!STILL) for (const [li, [x, y]] of was) if (li !== drag?.li && (x !== li.offsetLeft || y !== li.offsetTop)) li.animate([{ transform: `translate(${x - li.offsetLeft}px, ${y - li.offsetTop}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.9,.25,1)' });
  };
  const find = (id) => { el.querySelectorAll('[data-w]').forEach((w) => w.toggleAttribute('data-on', w.dataset.w === id)); el.toggleAttribute('data-found', !!id); press(kinds, kinds.findIndex((k) => k.dataset.kind === id)); const kind = KINDS.find((k) => k[2] === id); says.innerHTML = kind ? `<b>${kind[0]}.</b> ${kind[1]}` : HELLO; };
  kinds.forEach((k) => { k.onclick = () => find(k.getAttribute('aria-pressed') === 'true' ? '' : k.dataset.kind); });

  const lift = (li, e) => { const r = li.getBoundingClientRect(), g = grid.getBoundingClientRect(); drag = { li, dx: e.clientX - r.left, dy: e.clientY - r.top, g }; el.toggleAttribute('data-moving', true); li.toggleAttribute('data-up', true); follow(e); };
  const follow = (e) => {
    const { li, dx, dy } = drag, g = grid.getBoundingClientRect(), x = e.clientX - g.left - dx, y = e.clientY - g.top - dy, mx = x + li.offsetWidth / 2, my = y + li.offsetHeight / 2;
    const over = tiles().find((o) => o !== li && mx > o.offsetLeft && mx < o.offsetLeft + o.offsetWidth && my > o.offsetTop && my < o.offsetTop + o.offsetHeight);
    if (over && over !== drag.over) move(() => { const all = tiles(); over[all.indexOf(li) < all.indexOf(over) ? 'after' : 'before'](li); });
    drag.over = over; li.style.transform = `translate(${(x - li.offsetLeft).toFixed(1)}px, ${(y - li.offsetTop).toFixed(1)}px) scale(1.05)`;
  };
  const drop = () => { clearTimeout(hold); hold = 0; if (!drag) return; const { li } = drag, from = li.style.transform; drag = null; quiet = true; setTimeout(() => { quiet = false; }); el.toggleAttribute('data-moving', false); li.toggleAttribute('data-up', false); li.style.transform = ''; if (!STILL) li.animate([{ transform: from }, { transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.2,.9,.25,1)' }); };
  // A mouse picks a widget up as soon as it moves; a thumb holds it for a moment first, so the page still scrolls.
  let down = null;
  grid.addEventListener('pointerdown', (e) => { const li = e.target.closest('.wg__t'); if (!li || li.matches('.wg__a') || e.button) return; down = { li, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse' }; if (down.touch) hold = setTimeout(() => { if (down) { lift(li, e); navigator.vibrate?.(8); } }, 260); });
  addEventListener('pointermove', (e) => { if (drag) { follow(e); return; } if (!down) return; if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { if (down.touch) { clearTimeout(hold); down = null; } else lift(down.li, e); } });
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { down = null; drop(); });
  grid.addEventListener('touchmove', (e) => { if (drag) e.preventDefault(); }, { passive: false });
  grid.addEventListener('contextmenu', (e) => { if (e.target.closest('.wg__t')) e.preventDefault(); });
  grid.addEventListener('click', (e) => { const b = e.target.closest('[data-w]'); if (b && !quiet) find(b.hasAttribute('data-on') ? '' : b.dataset.w); });
  grid.addEventListener('keydown', (e) => {
    const li = e.target.closest('.wg__t'), step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!li || !step) return;
    const all = tiles(), next = all[all.indexOf(li) + step]; e.preventDefault(); if (next) { move(() => next[step > 0 ? 'after' : 'before'](li)); li.firstElementChild.focus({ preventScroll: true }); }
  });
}
