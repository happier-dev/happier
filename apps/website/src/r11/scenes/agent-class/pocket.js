// "Look what I've got!" The agent of this guide stands on the walking rope with everybody else and turns out its pocket. The two beside it ask, and it
// answers. One stage for all twelve guides: what differs is the child, its thing and its words (things.js).
import { AGENT_ROSTER, NAMED_AGENTS, agentHref } from '../../agentRoster';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { hueOf, kid, short } from './kids.js';
import { POCKETS } from './things.js';

export default (slug) => {
  const me = AGENT_ROSTER.find((a) => a.page === slug), p = POCKETS[slug], from = NAMED_AGENTS.indexOf(me), near = Array.from({ length: 12 }, (_, i) => NAMED_AGENTS[(from + 1 + i) % NAMED_AGENTS.length]), left = near.filter((a, i) => i % 2).reverse(), right = near.filter((a, i) => !(i % 2));
  const pal = (a) => `<li><a href="${agentHref(a)}" aria-label="${a.name}">${kid(a)}<span>${short(a.name)}</span></a></li>`;
  return `<div class="pk" data-pocket="${slug}" data-q="0" style="--c:${hueOf(me.id)}"><div class="pk__s"><div class="pk__far" aria-hidden="true"></div>
    <svg class="pk__r" viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden="true"><path d="M0 12Q60 30 120 12T240 12 360 12Q500 40 640 12T760 12 880 12 1000 12" vector-effect="non-scaling-stroke"/></svg>
    <ul class="pk__l">${left.map(pal).join('')}</ul><ul class="pk__e">${right.map(pal).join('')}</ul>
    <div class="pk__me">${kid(me, { up: true })}</div><svg class="pk__t" viewBox="0 0 260 190" aria-hidden="true">${p.thing}</svg>
    <p class="pk__a"><b>${p.says}</b>${p.asks.map(([, a]) => `<span aria-hidden="true">${a}</span>`).join('')}</p>
    ${p.asks.map(([q], i) => `<button type="button" class="pk__q pk__q--${i ? 'r' : 'l'}" aria-pressed="false">${q}</button>`).join('')}</div></div>`;
};

/** Seconds: the thing comes out, then one question after the other, each with time to read the answer. */
const T = { out: 0.45, first: 2.7, second: 7.3, end: 12 };
export function mount(host) {
  const el = host.querySelector('.pk'), me = el.querySelector('.pk__me'), thing = el.querySelector('.pk__t'), words = [...el.querySelectorAll('.pk__a > *')], asks = [...el.querySelectorAll('.pk__q')], pals = [...el.querySelectorAll('li')], half = pals.length / 2, beside = [pals[half - 1], pals[half]];
  let q = -1, since = 0, held = false, scene;
  const show = (n) => { if (n === q) return; q = n; since = scene ? scene.t : 0; el.dataset.q = n; words.forEach((w, i) => (i === n ? w.removeAttribute('aria-hidden') : w.setAttribute('aria-hidden', 'true'))); asks.forEach((b, i) => b.setAttribute('aria-pressed', String(i + 1 === n))); };
  show(0);
  scene = timeline({ el, len: Infinity, still: 9, frame(t) {
    const loop = t % T.end; if (!STILL && !held) show(loop < T.first ? 0 : loop < T.second ? 1 : 2);
    const u = STILL ? 9 : t - since, k = STILL ? 1 : clamp((t - T.out) / 0.55), out = k >= 1 ? 1 : 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2, hop = !STILL && u < 0.4 ? Math.sin((u / 0.4) * Math.PI) * 9 : 0;
    thing.style.transform = `translate(${((1 - out) * 90).toFixed(1)}px, ${((1 - out) * 60 - hop).toFixed(1)}px) scale(${(0.15 + 0.85 * out).toFixed(3)}) rotate(${(STILL ? 0 : Math.sin(t * 1.5) * 1.6).toFixed(2)}deg)`; thing.style.opacity = k > 0.03 ? 1 : 0;
    me.style.transform = `translateY(${(-hop * 0.7).toFixed(1)}px) rotate(${(STILL ? 0 : Math.sin(t * 1.5 + 1) * 1.4).toFixed(2)}deg)`;
    // Everybody leans in to see it; the one who asks stands on tiptoe.
    pals.forEach((p, i) => { const side = i < half ? 1 : -1, close = i < half ? i / (half - 1) : 1 - (i - half) / (half - 1), asker = p === beside[q - 1], lean = ease((t - 0.7) / 0.5) * (3 + 6 * close); p.style.transform = STILL ? '' : `translateY(${(asker && u < 0.6 ? -Math.sin((u / 0.6) * Math.PI) * 16 : -Math.abs(Math.sin(t * 1.9 + i * 1.3)) * 3).toFixed(1)}px) rotate(${(side * lean).toFixed(1)}deg)`; });
  } });
  asks.forEach((b, i) => { b.onclick = () => { held = true; show(i + 1); scene.redraw(); }; });
  return scene;
}
