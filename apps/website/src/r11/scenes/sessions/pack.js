// What every new session in a project reads first, as sheets on a pile. The light reads them from the top until the budget line; a
// sheet that does not fit waits below it. Switch one off, or move it up.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, set, timeline } from '../scene.js';

const SHEETS = [
  { id: 'style', name: 'Checkout style guide', kind: 'Document', k: 2.9, art: 'book' }, { id: 'design', name: 'Acme design system', kind: 'Design System', k: 2.4, art: 'diagram' },
  { id: 'memory', name: 'Release notes memory', kind: 'Memory', k: 0.9, art: 'pin' }, { id: 'price', name: 'Q3 pricing draft', kind: 'Document', k: 2.6, art: 'book', off: true },
];
const BUDGET = 8, tokens = (k) => (k < 1 ? `${Math.round(k * 1000)} tokens` : `${k}k tokens`), FULL = SHEETS.filter((s) => !s.off).reduce((n, s) => n + s.k, 0);

export const html = `<div class="pk" role="group" aria-label="Project context for Checkout web, read top to bottom"><p class="pk__h"><b>Project context</b><span>Checkout web · read top to bottom</span></p><div class="pk__p"><i class="pk__l" aria-hidden="true"></i><ol>${SHEETS.map((s) => `<li data-id="${s.id}" style="--k:${s.k}"${s.off ? ' data-off' : ''}><span class="pk__i">${icon(s.art, 17)}</span><p><b>${s.name}</b><span>${s.off ? 'Left out of this session only' : `${s.kind} · ${tokens(s.k)}`}</span></p><button type="button" class="pk__u" aria-label="Read ${s.name} earlier">${icon('arrowUp', 16)}</button><button type="button" class="pk__t" role="switch" aria-checked="${!s.off}" aria-label="${s.name}"><i></i></button></li>`).join('')}</ol></div>
  <p class="pk__b"><b>Context budget</b><span data-used>${FULL.toFixed(1)}k of ${BUDGET}k</span><i style="--u:${(FULL / BUDGET).toFixed(3)}"></i></p></div>`;

export function mount(host) {
  const el = host.querySelector('.pk'), list = el.querySelector('ol'), light = el.querySelector('.pk__l'), used = el.querySelector('[data-used]'), bar = el.querySelector('.pk__b i'), off = new Set(SHEETS.filter((s) => s.off).map((s) => s.id)); let held = false, act = false, reads = 0;
  const show = (change) => {
    const was = new Map([...list.children].map((n) => [n, n.getBoundingClientRect().top])); change?.(); let sum = 0;
    for (const n of list.children) {
      const s = SHEETS.find((x) => x.id === n.dataset.id), left = off.has(s.id), fits = !left && sum + s.k <= BUDGET; if (fits) sum += s.k;
      n.toggleAttribute('data-off', left); n.toggleAttribute('data-wait', !left && !fits); set(n.querySelector('p span'), left ? 'Left out of this session only' : fits ? `${s.kind} · ${tokens(s.k)}` : 'Past the budget. It waits'); n.querySelector('.pk__t').setAttribute('aria-checked', String(!left));
    }
    reads = [...list.children].reduce((h, n) => (n.hasAttribute('data-off') || n.hasAttribute('data-wait') ? h : Math.max(h, n.offsetTop + n.offsetHeight)), 0);
    set(used, `${sum.toFixed(1)}k of ${BUDGET}k`); bar.style.setProperty('--u', (sum / BUDGET).toFixed(3));
    if (!STILL && change) for (const n of list.children) { const d = was.get(n) - n.getBoundingClientRect().top; if (d) n.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.2,.8,.2,1)' }); }
  };
  list.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return; held = true; const li = b.closest('li'), id = li.dataset.id;
    if (b.matches('.pk__u')) show(() => { if (li.previousElementSibling) list.insertBefore(li, li.previousElementSibling); }); else show(() => { if (!off.delete(id)) off.add(id); });
    b.focus();
  };
  show();
  timeline({ el, len: 12, still: 0, frame(t) {
    const k = clamp((t % 4) / 3); light.style.transform = `translateY(${(k * reads).toFixed(1)}px)`; light.style.opacity = STILL ? 0 : k > 0 && k < 1 ? 1 : 0;
    if (STILL || held) return; const on = t > 5 && t < 10.5; if (on !== act) { act = on; show(() => { if (on) off.delete('price'); else off.add('price'); }); }
  } });
}
