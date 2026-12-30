// /use-cases comes to life: the cards play when somebody is at them (scenes/stories/live-card.js), and on the shelf one globe after the other shakes
// itself, until somebody takes one.
import { liveCard, missing, play } from '../scenes/stories/live-card.js';

const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A picture that isn't there: on a card it is still snowing, and on the shelf the globe is taken away. */
const snowing = document.querySelector('[data-snowing]');
function gone(img) { const pic = img.closest('.uc-card__pic'); if (!pic) { img.closest('li').remove(); return; } delete pic.dataset.story; pic.replaceChildren(snowing.content.cloneNode(true)); }
missing(document.querySelectorAll('.uc-card__pic img, .gl__glass img'), gone);
for (const card of document.querySelectorAll('.uc-card a')) { const pic = card.querySelector('.uc-card__pic[data-story]'); if (pic) liveCard(card, pic); }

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
