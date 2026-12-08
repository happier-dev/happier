// Real captures for the Why page and the 0.3 highlight. Every picture of the app on these pages goes through here, so it is
// always a file from /r11/real/, never a redraw. Both themes are in the DOM and CSS shows one: a theme change swaps
// without a request or a blank frame, and display:none keeps the other lazy image from loading until it is needed.
import { screenOf, deviceHTML, deviceAr, cropStyle } from './phone.js';
const BASE = '/r11/real/';
const W = 2880, H = 1800;
// The window inside a desktop capture (r5/lanes/explore-brief.md).
const CROPS = { win: [318, 222, 2244, 1400, W, H] }; // a phone is phone.js's device around the app's screen

/** data-cap="<stem>", data-crop="win" | "phone" | "x,y,w,h" (source px), data-mat="glass-strong", data-alt, data-only="dark|light".
 *  A feature page's 2x capture (another folder, another size) is the same element with data-src="<path without -dark.webp>"
 *  and data-size="w,h"; its crop is in that file's pixels. */
export function armCaps(root = document) {
  root.querySelectorAll('[data-cap]:not([data-armed])').forEach((el) => {
    const raw = el.dataset.crop || 'win';
    if (raw === 'phone') { armPhone(el); return; }
    const [fw, fh] = el.dataset.size ? el.dataset.size.split(',').map(Number) : [W, H];
    const crop = CROPS[raw] || [...raw.split(',').map(Number), fw, fh];
    const [x, y, w, h, SW, SH] = crop;
    el.style.setProperty('--ar', (w / h).toFixed(4));
    el.style.setProperty('--cw', (w / SW).toFixed(5)); el.style.setProperty('--ch', (h / SH).toFixed(5));
    el.style.setProperty('--cx', (x / SW).toFixed(5)); el.style.setProperty('--cy', (y / SH).toFixed(5));
    el.setAttribute('role', 'img'); el.setAttribute('aria-label', el.dataset.alt || '');
    const mat = el.dataset.mat ? `.${el.dataset.mat}` : '';
    const file = (t) => (el.dataset.src ? `${el.dataset.src}-${t}.webp` : `${BASE}${el.dataset.cap}${mat}-${t}.webp`);
    const load = el.dataset.eager != null ? 'eager' : 'lazy';
    const img = (t, cls) => `<img class="${cls}" src="${file(t)}" alt="" loading="${load}" decoding="async" width="${SW}" height="${SH}">`;
    el.innerHTML = el.dataset.only ? img(el.dataset.only, '') : img('dark', 't-dark') + img('light', 't-light');
    if (mat) el.toggleAttribute('data-glass', true);
    el.dataset.armed = '';
  });
}

// A phone: the element becomes the device, sized by its width; both themes' screens sit inside it like any other capture.
function armPhone(el) {
  const sc = screenOf(el.dataset.cap), load = el.dataset.eager != null ? 'eager' : 'lazy';
  const img = (t, cls) => `<img class="${cls}" src="${BASE}${sc.file}-${t}.webp" alt="" loading="${load}" decoding="async">`;
  el.classList.add('cap--phone'); el.style.setProperty('--ar', deviceAr(sc).toFixed(4));
  el.setAttribute('role', 'img'); el.setAttribute('aria-label', el.dataset.alt || '');
  el.innerHTML = deviceHTML(sc, `<div class="scr cap--in" style="${cropStyle(sc.crop, sc.ar)}">${el.dataset.only ? img(el.dataset.only, '') : img('dark', 't-dark') + img('light', 't-light')}</div>`);
  el.dataset.armed = '';
}
