// /use-cases comes to life. A picture stands still until somebody is at it: with a mouse or the keyboard that is the card under it, on a phone
// the one in the middle of the screen. Then `#go` plays the same file (scenes/stories/cards.js) over the still one. On the shelf one globe after
// the other shakes itself, until somebody takes one.
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A picture that isn't there: on a card it is still snowing, and on the shelf the globe is taken away. */
const snowing = document.querySelector('[data-snowing]');
function gone(img) { const pic = img.closest('.uc-card__pic'); if (!pic) { img.closest('li').remove(); return; } delete pic.dataset.story; pic.replaceChildren(snowing.content.cloneNode(true)); }
document.querySelectorAll('.uc-card__pic img, .gl__glass img').forEach((img) => { if (img.complete && img.src && !img.naturalWidth) gone(img); else img.addEventListener('error', () => gone(img), { once: true }); });

/** Plays the moment over the still picture, and takes it away again. */
function play(pic, on) {
  if (still) return; const now = pic.querySelector('.is-live'); if (on === !!now) return;
  if (!on) { now.classList.remove('is-live', 'is-in'); setTimeout(() => now.remove(), 300); return; }
  const img = pic.querySelector('img'); if (!img) return; const live = img.cloneNode(); live.removeAttribute('loading'); live.className = 'is-live'; live.onload = () => requestAnimationFrame(() => live.classList.add('is-in')); live.src = `${img.getAttribute('src')}#go`; img.after(live);
}

for (const card of document.querySelectorAll('.uc-card a')) {
  const pic = card.querySelector('.uc-card__pic[data-story]'); if (!pic) continue;
  if (matchMedia('(hover: hover)').matches) { card.addEventListener('pointerenter', () => play(pic, true)); card.addEventListener('pointerleave', () => play(pic, false)); }
  else new IntersectionObserver(([e]) => play(pic, e.isIntersecting), { rootMargin: '-42% 0px -42% 0px' }).observe(pic);
  card.addEventListener('focus', () => { if (card.matches(':focus-visible')) play(pic, true); }); card.addEventListener('blur', () => play(pic, false));
}

const shelf = document.querySelector('[data-globes]'), globes = [...shelf.querySelectorAll('.gl__g')], link = shelf.querySelector('.gl__say a'); let on = -1, timer = 0, seen = false, hands = false;
function shake(i) {
  globes[on]?.removeAttribute('data-on'); if (globes[on] && on !== i) play(globes[on].querySelector('.gl__glass'), false);
  on = i; const g = globes[i], glass = g.querySelector('.gl__glass'); play(glass, false); void g.offsetWidth; g.setAttribute('data-on', ''); setTimeout(() => { if (on === i) play(glass, true); }, 320);
  link.href = g.dataset.href; link.querySelector('b').textContent = g.dataset.title;
}
/** The next one lies a few places away, so the shelf doesn't look like a row of lights. */
const inView = (g) => { if (!g.isConnected) return false; const r = g.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; };
const next = () => {
  clearTimeout(timer); if (!seen || hands || still) return; const there = globes.filter(inView), i = there.indexOf(globes[on]);
  if (there.length) shake(globes.indexOf(there[i < 0 ? Math.floor(there.length / 2) : (i + Math.ceil(there.length / 2)) % there.length])); timer = setTimeout(next, 5200);
};
globes.forEach((g, i) => g.addEventListener('click', () => { hands = true; clearTimeout(timer); shake(i); }));
link.addEventListener('focus', () => { hands = true; }); link.addEventListener('pointerenter', () => { clearTimeout(timer); }); link.addEventListener('pointerleave', () => { timer = setTimeout(next, 2000); });
new IntersectionObserver(([e]) => { const was = seen; seen = e.isIntersecting; if (seen && !was) timer = setTimeout(next, on < 0 ? 700 : 1500); }, { threshold: 0.4 }).observe(shelf);
