// Pictures for the play pages: a crop of a real capture or an approved lab frame, both themes in the DOM (lab.css shows one),
// or a phone in the shared device (phone.js). Paths are relative to r10/ (the pages set <base href="../../">).
import { screenOf, deviceHTML, cropStyle } from '../phone.js';

/** A desktop crop. crop = [x, y, w, h] in source px; o.focus = [fx, fy] picks the part kept at phone width; o.flat = no window shadow (a card cut from a page). */
export const desk = (file, [sw, sh], crop, alt, o = {}) => ({ k: 'desk', file, sw, sh, crop, alt, ...o });
/** A real phone capture by its stem (r4/assets/real/<frame>.screen-<theme>.webp). */
export const phone = (stem, alt) => ({ k: 'phone', stem, alt });
/** A lab phone frame: the lab's own status bar is covered and the device draws the real chrome. y0 = first content row (source px), w = frame width. */
export const labPhone = (file, { w, y0, bg }, alt) => ({ k: 'labphone', file, w, y0, bg, alt });

const imgs = (file, eager) => ['dark', 'light'].map((t) => `<img class="t-${t}" src="${file}-${t}.webp" alt="" decoding="async" loading="${eager ? 'eager' : 'lazy'}">`).join('');

export function picHTML(p, i = 0, eager = false) {
  if (p.k === 'desk') {
    const [x, y, w, h] = p.crop; const { sw, sh } = p; const [fx, fy] = p.focus || [0, 0];
    const vars = `--ar:${(w / h).toFixed(4)};--cw:${(w / sw).toFixed(5)};--ch:${(h / sh).toFixed(5)};--cx:${(x / sw).toFixed(5)};--cy:${(y / sh).toFixed(5)};--wpx:${w};--fx:${fx};--fy:${fy}`;
    return `<div class="pp pp--desk${p.flat ? ' pp--flat' : ''}" data-i="${i}" style="${vars}"><div class="cap" data-cap role="img" aria-label="${p.alt}" style="${vars}">${imgs(p.file, eager)}</div></div>`;
  }
  if (p.k === 'phone') {
    const sc = screenOf(p.stem); const base = `../r4/assets/real/${sc.file}`;
    return `<div class="pp pp--phone" data-i="${i}" role="img" aria-label="${p.alt}">${deviceHTML(sc, `<div class="scr cap--in" style="${cropStyle(sc.crop, sc.ar)}">${imgs(base, eager)}</div>`)}</div>`;
  }
  // labphone: the screen is the device's own shape; the frame's content starts at y0, below the device's 59 pt top inset.
  const ar = 1179 / 2556; const H = p.w / ar; const inset = (59 / 393) * p.w; const top = inset - p.y0;
  const sc = { file: '', crop: [0, 0, 1, 1], ar };
  return `<div class="pp pp--phone" data-i="${i}" role="img" aria-label="${p.alt}">${deviceHTML(sc, `<div class="scr pp-labph" style="--ar:${ar.toFixed(4)};--top:${(top / H * 100).toFixed(3)}%;--band:${(inset / H * 100).toFixed(3)}%;--bg-d:${p.bg[0]};--bg-l:${p.bg[1]}">${imgs(p.file, eager)}</div>`)}</div>`;
}
