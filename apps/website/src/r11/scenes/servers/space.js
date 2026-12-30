// One disk as one bar, as wide as the screen, and one number above it. What nothing needs any more goes, your data stays.
import { STILL, clamp, set, timeline } from '../scene.js';

/** shop-prod’s 80 GB, as in the screenshot below it. */
const PARTS = [
  { name: 'System and everything else', size: 15, kind: 'rest' }, { name: 'Your data', note: 'Always kept', size: 16.2, kind: 'keep' }, { name: 'Apps and kept releases', size: 14.9, kind: 'rest' }, { name: 'Happier and logs', size: 3.6, kind: 'rest' },
  { name: 'Unused images', size: 9.2, kind: 'go' }, { name: 'Old build cache', size: 2.1, kind: 'go' }, { name: 'Free', size: 19, kind: 'free' },
];
const GO = PARTS.filter((p) => p.kind === 'go'), WAYS = ['They download or build again if you ever need them.', 'The next build takes a little longer, once.'], FREE = 19;

export const html = `<div class="sp"><p class="sp__n"><b class="tnum">${(FREE + 11.3).toFixed(1)}</b><span>GB free of 80, on shop-prod</span></p>
  <div class="sp__b" aria-hidden="true">${PARTS.map((p) => `<div data-k="${p.kind}" style="--g:${p.kind === 'go' ? 0 : p.kind === 'free' ? FREE + 11.3 : p.size}"><b>${p.name}</b><span>${p.note || (p.kind === 'free' ? '' : `${p.size} GB`)}</span></div>`).join('')}</div>
  <div class="sp__k"><button type="button" class="sp__all">Free up 11.3 GB</button>${GO.map((p, i) => `<button type="button" aria-pressed="true"><i></i><b>${p.name}</b><em class="tnum">${p.size} GB</em><span>${WAYS[i]}</span></button>`).join('')}<p class="sp__y"><i></i><b>Your data</b><em class="tnum">16.2 GB</em><span>Databases and uploads are always kept.</span></p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sp'), number = el.querySelector('.sp__n b'), bars = [...el.querySelectorAll('.sp__b > div')], free = bars.at(-1), goes = bars.filter((b) => b.dataset.k === 'go'), [all, ...keys] = el.querySelectorAll('button'), gone = new Set(STILL ? GO : []); let held = false, shown = STILL ? FREE + 11.3 : FREE;
  const total = () => FREE + [...gone].reduce((sum, p) => sum + p.size, 0);
  const show = () => { GO.forEach((p, i) => { goes[i].style.setProperty('--g', gone.has(p) ? 0 : p.size); keys[i].setAttribute('aria-pressed', String(gone.has(p))); }); free.style.setProperty('--g', total()); set(all, gone.size === GO.length ? 'Fill it up again' : gone.size ? 'Free up the rest' : 'Free up 11.3 GB'); };
  const scene = timeline({ el, len: 10.5, still: 0, frame(t, dt) {
    if (!held && !STILL) { const n = t < 0.4 ? 0 : t < 1.6 ? 1 : 2; if (gone.size !== n) { gone.clear(); GO.slice(0, n).forEach((p) => gone.add(p)); show(); } }
    shown += (total() - shown) * (STILL ? 1 : clamp(dt * 3.2)); set(number, (Math.abs(total() - shown) < 0.05 ? total() : shown).toFixed(1));
  } });
  show();
  all.onclick = () => { held = true; if (gone.size === GO.length) gone.clear(); else GO.forEach((p) => gone.add(p)); show(); scene.redraw(); };
  keys.forEach((key, i) => { key.onclick = () => { held = true; if (!gone.delete(GO[i])) gone.add(GO[i]); show(); scene.redraw(); }; });
}
