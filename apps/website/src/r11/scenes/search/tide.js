// Conversations written in the sand, the oldest nearest the sea. Claude Code clears up after 30 days, and that is the wave: it comes up the
// beach and takes what lies below the line. You say how far it may come, or lay shells round the one you want to keep for another round.
// Truth: plans/2026-11-03-plans-and-support/plans/08-local-history-and-cleanup.md (F1, F2; "Never" is a hundred years, because there is no off switch).
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';

/** `days` is how long ago it was, `x` and `y` where it is written, in hundredths of the beach. */
const LINES = [
  { text: 'Try again five times', ago: '3 days ago', days: 3, x: 30, y: 4 }, { text: 'Why we left Redis', ago: '19 days ago', days: 19, x: 68, y: 9 },
  { text: 'How the importer works', ago: '2 months ago', days: 61, x: 21, y: 33 }, { text: 'The pricing maths', ago: '5 months ago', days: 150, x: 54, y: 38 }, { text: 'That one regex', ago: '11 months ago', days: 330, x: 83, y: 34 },
  { text: 'The very first version', ago: '14 months ago', days: 425, x: 40, y: 63 },
];
const PERIODS = [
  { key: '30 days', days: 30, says: 'Four are gone, and nobody asked you.' },
  { key: '1 year', days: 365, says: 'The wave stops further down. One is gone.' },
  { key: 'Never', days: Infinity, says: 'All of them stay. “Never” is set as a hundred years.' },
];
const KEPT = 'It stays for another round, and then you’re asked again.', TAKE = 'Here comes the wave. Press what you want to keep.';
const SHELL = ['#fff6e6', '#f6b9a4', '#f2d0dd', '#e9a07f'];
/** A ring of shells round what you keep. */
const ring = `<span class="std__sh" aria-hidden="true">${Array.from({ length: 18 }, (_, i) => { const a = (i / 18) * Math.PI * 2; return `<i style="left:${(50 + Math.cos(a) * 52).toFixed(1)}%;top:${(50 + Math.sin(a) * 58).toFixed(1)}%;--c:${SHELL[i % 4]};--a:${(i * 47) % 360}deg"></i>`; }).join('')}</span>`;
const foam = (n, h, foot = 72) => { let d = `M0 ${h}`; for (let i = 0; i < n; i++) { const w = 2400 / n, x = i * w, up = 8 + ((i * 7) % 5) * 5; d += `Q${x + w * 0.25} ${h - up} ${x + w * 0.5} ${h - 2}T${x + w} ${h}`; } return `${d}V${foot}H0z`; };
const CRAB = '<svg class="std__c" viewBox="0 0 90 60" aria-hidden="true"><g class="std-legs" stroke="#b8452f" stroke-width="5" stroke-linecap="round" fill="none"><path d="M24 40L10 52M28 44l-8 12M66 40l14 12M62 44l8 12"/></g><path d="M20 30C8 26 4 14 12 8M70 30c12-4 16-16 8-22" stroke="#d65a3f" stroke-width="6" stroke-linecap="round" fill="none"/><circle cx="12" cy="9" r="8" fill="#d65a3f"/><circle cx="78" cy="9" r="8" fill="#d65a3f"/><ellipse cx="45" cy="36" rx="28" ry="17" fill="#e36a4c"/><path d="M36 22V12M54 22V12" stroke="#b8452f" stroke-width="3"/><circle cx="36" cy="10" r="6" fill="#fff"/><circle cx="54" cy="10" r="6" fill="#fff"/><circle cx="37" cy="11" r="3" fill="#2a1710"/><circle cx="55" cy="11" r="3" fill="#2a1710"/></svg>';

export const html = `<div class="std"><div class="std__b"><svg width="0" height="0" aria-hidden="true"><filter id="std-sand"><feTurbulence type="fractalNoise" baseFrequency=".09" numOctaves="2" seed="4"/><feDisplacementMap in="SourceGraphic" scale="3"/></filter></svg>
    <p class="std__sign">${logo('claude')}<span>Claude Code clears up after <b>30 days</b></span></p>
    <ul>${LINES.map((l, i) => `<li style="--x:${l.x};--y:${l.y};--i:${i};--w:${[-28, 34, -14, 30, -36, 12][i]}px"${l.days > 30 ? ' data-gone' : ''}><button type="button" aria-pressed="false">${ring}<b>${l.text}</b><small>${l.ago}</small></button></li>`).join('')}</ul>
    <div class="std__wet"><svg class="std__f" viewBox="0 0 2400 80" preserveAspectRatio="none" aria-hidden="true"><path d="${foam(9, 34, 80)}" fill="var(--wet)"/></svg></div>${CRAB}<div class="std__sea"><svg class="std__f" viewBox="0 0 2400 80" preserveAspectRatio="none" aria-hidden="true"><path d="${foam(9, 34)}" fill="var(--foam)"/><path d="${foam(9, 48)}" fill="var(--sea-2)"/><path d="${foam(7, 62, 80)}" fill="var(--sea)"/></svg></div></div>
  <div class="std__k"><p class="ed-reserve"><span aria-live="polite">${PERIODS[0].says}</span>${reserveHTML([...PERIODS.map((p) => p.says), KEPT, TAKE])}</p>
    <div class="se-keys" role="group" aria-label="How long Claude Code keeps conversations">${PERIODS.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.key}</button>`).join('')}</div></div></div>`;

/** Seconds: the wave sets off, is up, has gone back, and the beach is written on again. */
const T = { off: 0.9, up: 2.3, back: 4.4, end: 8 };
export function mount(host) {
  const el = host.querySelector('.std'), beach = el.querySelector('.std__b'), list = [...el.querySelectorAll('li')], says = el.querySelector('.std__k p span'), sign = el.querySelector('.std__sign b'), sea = el.querySelector('.std__sea'), edge = sea.querySelector('.std__f'), wet = el.querySelector('.std__wet'), crab = el.querySelector('.std__c'), keys = [...el.querySelectorAll('.se-keys button')];
  let period = 0, began = 0, held = false, kept = new Set(), rest = 0, reach = 0, told = false;
  const low = (i) => LINES[i].days > PERIODS[period].days;
  const measure = () => { rest = beach.offsetHeight - 74; const first = list.filter((_, i) => low(i)).map((li) => li.offsetTop); reach = first.length ? Math.min(...first) - 26 : rest - 20; };
  const write = () => { told = false; list.forEach((li, i) => { li.toggleAttribute('data-gone', false); li.toggleAttribute('data-kept', kept.has(i)); li.firstElementChild.setAttribute('aria-pressed', String(kept.has(i))); }); };
  const choose = (k) => { period = k; press(keys, k); set(sign, k === 2 ? 'a hundred years' : PERIODS[k].key); measure(); };
  const settle = () => list.forEach((li, i) => li.toggleAttribute('data-gone', low(i) && !kept.has(i)));
  const scene = timeline({ el, frame(t) {
    let u = t - began; if (STILL) { sea.style.transform = `translateY(${rest}px)`; return; }
    if (u > T.end) { if (!held) { kept.clear(); choose((period + 1) % 3); } began = t; u = 0; write(); }
    const k = u < T.up ? ease((u - T.off) / (T.up - T.off)) : 1 - ease((u - T.up) / (T.back - T.up)), y = rest + (reach - rest) * clamp(k) + Math.sin(t * 1.7) * 5;
    sea.style.transform = `translateY(${y.toFixed(1)}px)`; edge.style.transform = `translateX(${(-300 + Math.sin(t * 0.5) * 240).toFixed(0)}px)`;
    if (u > T.off && u < T.up + 0.2) list.forEach((li, i) => { if (low(i) && !kept.has(i) && li.offsetTop + li.offsetHeight * 0.6 > y) li.toggleAttribute('data-gone', true); });
    wet.style.transform = `translateY(${(u > T.up ? reach : y).toFixed(0)}px)`; wet.style.opacity = u < T.off ? 0 : u < T.up ? 1 : (1 - clamp((u - T.back) / 2.4)).toFixed(2);
    // Afterwards a crab comes along and looks for what stood there.
    const walk = clamp((u - T.back + 0.4) / 3.2); crab.style.transform = `translateX(${(-120 + walk * (beach.offsetWidth * 0.5 + 60)).toFixed(0)}px) translateY(${(Math.sin(t * 16) * 2).toFixed(1)}px)`; crab.style.opacity = u > T.back - 0.4 && u < T.end - 0.2 ? 1 : 0;
    if (u > T.up - 0.3 && !told) { told = true; set(says, kept.size ? KEPT : PERIODS[period].says); } else if (u < 0.1 && !kept.size) set(says, TAKE);
  } });
  const again = () => { held = true; write(); if (STILL) { settle(); set(says, kept.size ? KEPT : PERIODS[period].says); } began = scene.t; scene.redraw(); };
  keys.forEach((b, k) => { b.onclick = () => { kept.clear(); choose(k); again(); }; });
  list.forEach((li, i) => { li.firstElementChild.onclick = () => { if (kept.has(i)) kept.delete(i); else kept.add(i); again(); }; });
  addEventListener('resize', () => { measure(); scene.redraw(); }); document.fonts?.ready.then(() => { measure(); scene.redraw(); }); choose(0); if (!STILL) write(); scene.redraw();
}
