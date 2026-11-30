// Layout stability (owner, R15: "the block grows when messages appear, which makes the whole page move"). A caption or
// slot whose content changes while the reader watches keeps the height of its largest state: every state sits invisibly
// in the same grid cell, and the live content sits on top. Nothing is measured, so it holds at every width and in both
// themes. Styles: editorial.css `.ed-reserve` / `.ed-ghost`.
//
//   import { reserveHTML } from '../engines/reserve.js';
//   `<p class="tm__status ed-reserve"><span aria-live="polite" data-x-status>${esc(first)}</span>${reserveHTML(ALL.map(esc))}</p>`
//
// `htmls` are already-escaped HTML strings, one per state; duplicates are dropped. Ghosts are aria-hidden, so the live
// child stays the only thing assistive technology reads.

// Dotted art in a ghost becomes a blank of the same size, so hidden copies never paint.
const blankArt = (h) => h.replace(/<canvas\b[^>]*?data-size="(\d+)"[^>]*><\/canvas>/g, '<i class="ed-ghost__art" style="width:$1px;height:$1px"></i>');

/** Invisible copies of every state, for a `.ed-reserve` container. `tag` is the ghost element (default span). */
export const reserveHTML = (htmls, tag = 'span') =>
  [...new Set(htmls)].map((h) => `<${tag} class="ed-ghost" aria-hidden="true">${blankArt(h)}</${tag}>`).join('');

/** The same, added on the client: for states too many to ship in the page's HTML (a builder's every combination). */
export function reserveIn(el, htmls, tag = 'span') {
  el.classList.add('ed-reserve');
  el.insertAdjacentHTML('beforeend', reserveHTML(htmls, tag));
}
