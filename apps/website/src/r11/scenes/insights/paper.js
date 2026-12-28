// Visitors with paper bags over their heads, walking by from one edge of the screen to the other. You can count them; you can't know them.
// Lift a bag and there is another bag. When the day ends everybody gets a new one, and nobody can say who was here yesterday.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, timeline } from '../scene.js';

const N = 15, DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], GAP = 146, PACE = 34;
const COAT = ['#e4664c', '#f0b23e', '#5fae8b', '#e9e2d3', '#8f7ad0', '#ee8fa4', '#5aa7d8', '#d98a45'];
const INK = 'fill="none" stroke="#3a2715" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"';
/** What somebody drew on a bag with a marker. */
const FACES = [
  '<path d="M44 46v5M72 46v5M42 66c8 10 24 10 32 0"/>', '<circle cx="44" cy="48" r="7"/><circle cx="72" cy="48" r="7"/><path d="M51 48h14M50 70h16"/>', '<path d="M38 50c3-6 9-6 12 0M66 50c3-6 9-6 12 0M44 66c0 14 28 14 28 0z"/>',
  '<path d="M44 44l1 .1M72 44l1 .1M38 62h8M36 68h10M70 62h8M70 68h10M58 56l-4 5h8zM58 61v5c0 5-10 5-10 0M58 66c0 5 10 5 10 0"/>', '<path d="M39 44l10 8M49 44l-10 8M67 44l10 8M77 44l-10 8M46 70c4-5 8 5 12 0s8 5 12 0"/>', '<path d="M43 49v3M73 49v3"/><circle cx="58" cy="68" r="6"/><path d="M37 40l11-4M68 36l11 4"/>',
  '<path d="M44 46v5M66 48h13M44 68c10 5 22 3 28-5"/>', '<path d="M43 48v4M73 48v4M36 66c8-8 16-2 22-2s14-6 22 2c-8 5-14 3-22-1-8 4-14 6-22 1z"/>', '<path d="M38 52c0-10 12-10 12 0M66 52c0-10 12-10 12 0M50 68h16v7H50z"/>',
];
const PAPER = ['#d8ab6c', '#cf9f5e', '#e0b67b'];
const bag = (n) => `<svg viewBox="0 0 116 104" aria-hidden="true"><path d="M16 10l8-5 7 5 8-5 8 5 8-5 8 5 8-5 8 5 8-5 7 5 5 90H11z" fill="${PAPER[n % 3]}"/><path d="M16 10L30 24l-4 76H11z" fill="#000" opacity=".09"/><path d="M99 12L89 27l2 73h9z" fill="#fff" opacity=".14"/><g ${INK}>${FACES[n % FACES.length]}</g></svg>`;
const body = (i) => `<svg class="pb__d" viewBox="0 0 116 150" aria-hidden="true"><g class="pb__l"><path d="M46 86v52" stroke="#1d2a3c" stroke-width="17" stroke-linecap="round"/><path d="M37 146c0-9 20-9 20 0z" fill="#101824"/></g><g class="pb__l pb__l--b"><path d="M70 86v52" stroke="#24344a" stroke-width="17" stroke-linecap="round"/><path d="M61 146c0-9 20-9 20 0z" fill="#101824"/></g><path d="M24 98V40C24 22 40 14 58 14s34 8 34 26v58c0 12-68 12-68 0z" fill="${COAT[(i * 3 + 1) % 8]}"/><path d="M26 42c-6 16-6 30-3 44M90 42c6 16 6 30 3 44" fill="none" stroke="${COAT[(i * 3 + 1) % 8]}" stroke-width="13" stroke-linecap="round"/><path d="M26 44c-5 15-5 28-2 40M90 44c5 15 5 28 2 40" fill="none" stroke="#000" stroke-opacity=".13" stroke-width="13" stroke-linecap="round"/></svg>`;
const SAYS = {
  day: (d) => `<b>${DAYS[d]}.</b> You know how many came, from where, and what they looked at.`,
  next: (d) => `<b>${DAYS[d]}.</b> Some of them may be back. With a new hash, nobody can tell.`,
  lift: '<b>Another bag.</b> There’s no cookie under it, and the raw IP address was never stored.',
};

export const html = `<div class="pb"><div class="pb__s"><i class="pb__o"></i><ul>${Array.from({ length: N }, (_, i) => `<li style="--x:${i * GAP - 40}px;--d:${-(hash(i, 3) * 0.9).toFixed(2)}s"><button type="button" aria-label="Lift the bag of visitor ${i + 1}">${body(i)}<span>${bag(i)}</span></button></li>`).join('')}</ul></div>
  <div class="pb__k"><button type="button" class="go">Next day</button></div><p class="pb__t ed-reserve"><span aria-live="polite">${SAYS.day(0)}</span>${reserveHTML([SAYS.day(2), SAYS.next(2), SAYS.lift])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.pb'), stage = el.querySelector('.pb__s'), walkers = [...el.querySelectorAll('li')], says = el.querySelector('.pb__t span'), night = el.querySelector('.pb__o'); let day = 0, turn = 0, at = 1.6, now = 0, held = false, wide = 0; const face = walkers.map((_, i) => i);
  function swap(i, wait = 0) {
    const holder = walkers[i].querySelector('span'), old = holder.firstElementChild; face[i] += 4 + Math.floor(hash(i, ++turn) * 3); const fresh = document.createElement('div'); fresh.innerHTML = bag(face[i]);
    if (STILL) { old.replaceWith(fresh.firstElementChild); return; }
    holder.prepend(fresh.firstElementChild); const side = i % 2 ? 1 : -1;
    old.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(-44%) rotate(${side * 7}deg)`, opacity: 1, offset: 0.55 }, { transform: `translate(${side * 60}%, -120%) rotate(${side * 40}deg)`, opacity: 0 }], { duration: 800, delay: wait, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' }).onfinish = () => old.remove();
  }
  const next = () => { day = (day + 1) % 7; says.innerHTML = SAYS.next(day); walkers.forEach((w, i) => swap(i, 260 + ((w.at ?? i * GAP) / GAP) * 45)); if (!STILL) night.animate([{ opacity: 0 }, { opacity: 0.62, offset: 0.3 }, { opacity: 0.62, offset: 0.6 }, { opacity: 0 }], { duration: 1500, easing: 'ease-in-out' }); };
  el.querySelector('.pb__k button').onclick = () => { held = true; next(); };
  walkers.forEach((w, i) => { w.querySelector('button').onclick = () => { held = true; swap(i); says.innerHTML = SAYS.lift; }; });
  addEventListener('resize', () => { wide = 0; });
  timeline({ el, frame(t) {
    now = t; if (!wide) wide = Math.max(stage.clientWidth + GAP, N * GAP); if (!STILL) walkers.forEach((w, i) => { const x = ((i * GAP + t * PACE) % wide) - GAP; w.at = x; w.style.transform = `translateX(${x.toFixed(1)}px)`; });
    if (STILL || held || now < at) return; at = now + 5.5; if (turn % 2) next(); else { const i = walkers.findIndex((w) => w.at > (wide - GAP) * 0.42); swap(Math.max(0, i)); if (turn % 2 === 0) turn += 1; says.innerHTML = SAYS.lift; }
  } });
}
