// A small world on a card (cards.js) that stands still until somebody is at it: with a mouse or the keyboard that is the card under it, on a phone the
// one in the middle of the screen. Then `#go` plays the same file over the still one, asked for with `?live`: a browser draws one address only once, so
// without it the moving one would stand as still as the one under it. Used by /use-cases and by a story's week (week.js).
import { STILL } from '../scene.js';

/** Plays the moment over the still picture, and takes it away again. */
export function play(pic, on) {
  if (STILL) return; const now = pic.querySelector('.is-live'); if (on === !!now) return;
  if (!on) { now.classList.remove('is-live', 'is-in'); setTimeout(() => now.remove(), 300); return; }
  const img = pic.querySelector('img'); if (!img) return; const live = img.cloneNode(); live.removeAttribute('loading'); live.className = 'is-live'; live.onload = () => requestAnimationFrame(() => live.classList.add('is-in')); live.src = `${img.getAttribute('src')}?live#go`; img.after(live);
}

/** `link` is the whole card, `pic` the picture in it. */
export function liveCard(link, pic) {
  if (matchMedia('(hover: hover)').matches) { link.addEventListener('pointerenter', () => play(pic, true)); link.addEventListener('pointerleave', () => play(pic, false)); }
  else new IntersectionObserver(([e]) => play(pic, e.isIntersecting), { rootMargin: '-42% 0px -42% 0px' }).observe(pic);
  link.addEventListener('focus', () => { if (link.matches(':focus-visible')) play(pic, true); }); link.addEventListener('blur', () => play(pic, false));
}

/** Calls `gone` for every picture that isn't there. */
export const missing = (imgs, gone) => imgs.forEach((img) => { if (img.complete && img.src && !img.naturalWidth) gone(img); else img.addEventListener('error', () => gone(img), { once: true }); });
