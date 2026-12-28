// The basket looks fine, and paying doesn't work. Pull the X-ray plate over the page and you see its bones: every line is one, every request
// has its place, and under the Pay button one is broken. Attach it to the chat and Claude puts it in plaster.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { BUN, CROISSANT, LOAF, browser } from './parts.js';

const ITEMS = [[CROISSANT, 'Croissant', '€2.40', '<path d="M12 60C10 34 32 18 60 18s50 16 48 42"/><path d="M24 34l14 12M38 23l8 16M60 18v18M82 23l-8 16M96 34 82 46"/>'], [LOAF, 'Rye loaf', '€5.40', '<path d="M16 46h78"/><path d="M34 26v40M50 20v52M66 22v48M80 30v32"/><path d="M94 46l14-15v30z"/><circle cx="20" cy="46" r="7"/>'], [BUN, 'Cinnamon bun', '€3.20', '<path d="M60 44c-4-6 8-10 14-4 8 9-3 20-18 17-18-3-22-19-7-27 17-9 45-2 45 18"/><path d="M36 28l-8-9M30 48H18M42 66l-8 9M94 40l11-5"/>']];
const bones = (d) => `<svg viewBox="0 0 120 84" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">${d}</g></svg>`;
/** The same page twice, once with skin and once without. */
const page = (x) => { const t = (text, cls = '') => (x ? `<i class="bone ${cls}">${text}</i>` : `<span class="${cls}">${text}</span>`);
  return `<div class="xr__p${x ? ' is-x' : ''}" aria-hidden="true"><p class="xr__nav">${t('Rye &amp; Co.', 'is-b')}${t('Your basket')}</p><ul>${ITEMS.map(([art, name, price, b]) => `<li><span class="xr__a">${x ? bones(b) : art}</span>${t(name, 'is-n')}${t(price)}</li>`).join('')}</ul>
  <div class="xr__sum"><p>${t('Bread and buns')}${t('€11.00')}</p><p>${t('Delivery')}${t('€2.00')}</p><p class="is-b">${t('To pay')}${t('€13.00')}</p><span class="xr__pay">${x ? `<svg viewBox="0 0 260 46" preserveAspectRatio="xMidYMid meet"><g class="xr__l"><path d="M34 16a9 9 0 1 0-12 7 9 9 0 1 0 12 7h84l8-8-9-6z" fill="currentColor"/></g><g class="xr__r"><path d="M226 16a9 9 0 1 1 12 7 9 9 0 1 1-12 7h-86l-9-7 10-7z" fill="currentColor"/></g><g class="xr__cast"><rect x="86" y="7" width="88" height="32" rx="7" fill="#fff"/><path d="M102 7v32M118 7v32M134 7v32M150 7v32" stroke="#bfd0d8" stroke-width="2"/><path d="M130 14v18M121 23h18" stroke="#d8412f" stroke-width="5"/></g></svg>` : '<b class="xr__do">Pay €13.00</b><b class="xr__did">Paid ✓</b>'}</span></div></div>`; };
const TEXT = { look: 'Pull the X-ray over the page', found: '<em>500</em><b>POST /api/checkout</b><span>Cannot read properties of undefined (reading \'total\')</span><code>cart-summary.tsx:42</code>', sent: '<b>Claude mends cart-summary.tsx</b><span>and presses Pay again: it works.</span>' };
const foot = `<div class="xr__pl"><i></i></div><div class="xr__d"><p>${TEXT.found}</p><button type="button">Attach to chat</button></div>`;

export const html = `<div class="xr" data-s="found">${browser({ tab: 'Rye &amp; Co. · Basket', host: 'localhost:5173', path: '/basket', body: `<div class="xr__w">${page(false)}${page(true)}</div>`, foot })}</div>`;

export function mount(host) {
  const el = host.querySelector('.xr'), view = el.querySelector('.xr__w'), bare = el.querySelector('.is-x'), plate = el.querySelector('.xr__pl'), pay = el.querySelector('.xr__pay'), line = el.querySelector('.xr__d p'), attach = el.querySelector('.xr__d button');
  let x = 0, y = 0, held = false, since = 0, state = '', drag = false;
  const size = () => { const a = view.getBoundingClientRect(), p = plate.getBoundingClientRect(); return { a, w: p.width, h: p.height }; };
  function put(cx, cy) {
    const { a, w, h } = size(); x = clamp(cx, w * 0.3, a.width - w * 0.3); y = clamp(cy, h * 0.5, a.height - h * 0.5 - 8); const l = x - w / 2, t = y - h / 2;
    plate.style.transform = `translate(${l.toFixed(1)}px, ${t.toFixed(1)}px)`; bare.style.clipPath = `inset(${Math.max(0, t + 8).toFixed(1)}px ${Math.max(0, a.width - l - w + 8).toFixed(1)}px ${Math.max(0, a.height - t - h + 8).toFixed(1)}px ${Math.max(0, l + 8).toFixed(1)}px)`;
    const b = pay.getBoundingClientRect(), bx = b.left - a.left + b.width / 2, by = b.top - a.top + b.height / 2; if (state !== 'sent') go(Math.abs(bx - x) < w * 0.36 && Math.abs(by - y) < h * 0.46 ? 'found' : 'look');
  }
  function go(next) { if (state === next) return; state = next; el.dataset.s = next; line.innerHTML = TEXT[next]; attach.tabIndex = next === 'found' ? 0 : -1; }
  const target = () => { const { a } = size(), b = pay.getBoundingClientRect(); return [b.left - a.left + b.width / 2, b.top - a.top + b.height / 2 - 30]; };
  attach.onclick = () => { held = true; go('sent'); };
  const pull = (e) => { const { a } = size(); held = true; if (state === 'sent') { state = ''; } put(e.clientX - a.left, e.clientY - a.top); };
  view.parentElement.addEventListener('pointerdown', (e) => { if (e.target.closest('.xr__d')) return; drag = true; view.parentElement.setPointerCapture(e.pointerId); pull(e); });
  view.parentElement.addEventListener('pointermove', (e) => { if (drag || (held && e.pointerType === 'mouse' && !e.target.closest('.xr__d') && state !== 'sent')) pull(e); });
  for (const end of ['pointerup', 'pointercancel']) view.parentElement.addEventListener(end, () => { drag = false; });
  addEventListener('resize', () => { if (held || STILL) put(...target()); });
  timeline({ el, frame(t, dt) {
    if (STILL) { put(...target()); return; } if (held) return; since += dt;
    // Over the shelf of bread, down the names, and then to the place where it hurts.
    if (state !== 'sent' && since < 3.2) { const { a } = size(), [px, py] = target(), u = since, k1 = ease(u / 1.3), k2 = ease((u - 1.5) / 1.4); put(lerp(lerp(a.width * 0.1, a.width * 0.3, k1), px, k2), lerp(lerp(a.height * 0.3, a.height * 0.56, k1), py, k2)); }
    if (since > 5.6 && state === 'found') go('sent'); if (since > 9.4) { since = 0; state = ''; }
  } });
}
