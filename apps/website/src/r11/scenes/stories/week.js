// The rest of the week after a story (`more` in useCases.ts): with a mouse about, one day after the other plays by itself until somebody points at one.
import { STILL } from '../scene.js';
import { liveCard, missing, play } from './live-card.js';

const DAY = 2600;
export function mount(root) {
  missing(root.querySelectorAll('img'), (img) => img.parentElement.remove());
  const days = [...root.querySelectorAll('a')], of = (day) => day.querySelector('.st-week__pic'); days.forEach((day) => { if (of(day)) liveCard(day, of(day)); });
  if (STILL || !matchMedia('(hover: hover)').matches) return;
  let at = -1, timer = 0, seen = false, hands = false;
  const stop = () => { clearInterval(timer); timer = 0; const day = days[at]; if (day) { day.removeAttribute('data-now'); if (of(day) && !day.matches(':hover, :focus-visible')) play(of(day), false); } };
  const next = () => { const last = days[at]; if (last) { last.removeAttribute('data-now'); if (of(last)) play(of(last), false); } at = (at + 1) % days.length; days[at].setAttribute('data-now', ''); if (of(days[at])) play(of(days[at]), true); };
  const go = () => { if (seen && !hands && !timer) { next(); timer = setInterval(next, DAY); } };
  root.addEventListener('pointerover', (e) => { if (e.target.closest('a')) { hands = true; stop(); } }); root.addEventListener('pointerleave', () => { hands = false; go(); });
  root.addEventListener('focusin', () => { hands = true; stop(); }); root.addEventListener('focusout', () => { hands = false; go(); });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) go(); else stop(); }, { rootMargin: '-25% 0px -25% 0px' }).observe(root);
}
