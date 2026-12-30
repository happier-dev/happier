// Oysters on the sea floor, and in each a value nobody sees. Press one: it asks first, opens, and shuts again when you look away. An octopus
// writes down who looked, when and on which device. A fish that belongs to an agent may knock, but nothing opens for it.
import { masked } from '../../engines/aui.js';
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { attr, sign } from './parts.js';

const SHELLS = [['Mail password', 'croissant at dawn'], ['Registry token', 'eleven quiet spoons'], ['Database login', 'butter before rye'], ['Backup key', 'the cat owns monday'], ['Wi-Fi password', 'two sugars please']];
const LOG = [['Maya showed it', '09:41 · MacBook Pro'], ['Jonas copied it', 'Yesterday · Pixel 9'], ['Priya showed it', 'Monday · MacBook Air']];
const row = ([who, when]) => `<li><b>${who}</b><small>${when}</small></li>`;
const OYSTER = `<svg viewBox="0 -44 164 168" aria-hidden="true"><ellipse cx="82" cy="117" rx="76" ry="7" fill="#a98348" opacity=".5"/><path class="oy__in" d="M14 84C18 34 52 6 88 8c38 2 62 36 64 76z" fill="#f6dfe4"/>
  <path d="M8 80c8 30 44 40 74 40s66-10 72-40c-30 9-116 9-146 0z" fill="#5f7488"/><path d="M40 92l8 24M66 95l4 25M94 95l-2 25M122 92l-8 24" stroke="#4b5e71" stroke-width="4" stroke-linecap="round"/><ellipse class="oy__in" cx="82" cy="84" rx="66" ry="10" fill="#e9bccb"/>
  <g class="oy__in"><circle cx="86" cy="68" r="19" fill="#fffaf5"/><circle cx="79" cy="61" r="6" fill="#fff"/><path d="M98 80a19 19 0 0 0 6-18" fill="none" stroke="#dccad6" stroke-width="4" stroke-linecap="round"/></g>
  <g class="oy__top"><path d="M6 86C8 42 46 18 82 20c40 2 72 26 76 66-40 15-112 15-152 0z" fill="#8aa0b2"/><path d="M34 74c4-20 12-34 22-44M62 70c0-20 4-34 10-46M96 70c0-20-2-32-6-46M126 74c-4-18-10-30-20-42" fill="none" stroke="#6f8699" stroke-width="5" stroke-linecap="round"/></g></svg>`;
const OCTOPUS = `<svg class="oy__o" viewBox="0 0 230 190" aria-hidden="true"><g fill="none" stroke="#e8795f" stroke-width="19" stroke-linecap="round"><path d="M84 126c-10 40-44 44-58 28-8-10 4-20 12-12"/><path d="M104 136c0 34-24 48-40 46"/><path d="M128 136c4 30 18 44 38 42"/><path class="oy__w" d="M146 118c26 18 48 8 60-22"/></g>
  <path d="M56 78c0-84 118-84 118 0 0 34-14 64-59 64S56 112 56 78z" fill="#f4907a"/><g fill="#fff"><circle cx="96" cy="76" r="14"/><circle cx="136" cy="76" r="14"/></g><g fill="#26221d"><circle class="oy__e" cx="100" cy="79" r="6.500"/><circle class="oy__e" cx="140" cy="79" r="6.500"/></g><path d="M108 104q8 7 16 0" fill="none" stroke="#a8472f" stroke-width="4" stroke-linecap="round"/><g class="oy__w"><path d="M204 96l14-34" stroke="#ffe08a" stroke-width="8" stroke-linecap="round"/><path d="M202 101l1-9 6 3z" fill="#26221d"/></g></svg>`.replaceAll('6.500', '6.5');
const FISH = `<svg viewBox="0 0 96 60" aria-hidden="true"><path d="M20 30L0 12v36z" fill="#d9744c"/><ellipse cx="54" cy="30" rx="38" ry="23" fill="#e5895f"/><circle cx="78" cy="23" r="5" fill="#fff"/><circle cx="80" cy="23" r="2.6" fill="#26221d"/>${sign('claude', 38, 18, 24)}</svg>`;

export const html = `<div class="oy"><div class="oy__h">${OCTOPUS}<div class="oy__l"><p>Reveal history</p><ul aria-live="polite">${LOG.map(row).join('')}</ul></div></div><i class="oy__f">${FISH}</i>
  <ul class="oy__s">${SHELLS.map(([name, value], i) => `<li data-s="${i === 1 ? 'open' : 'shut'}"><button type="button"><span class="oy__v"><s>${value}</s><u>Show it?</u></span>${OYSTER}<b>${name}</b><small>${masked(14)}</small></button></li>`).join('')}</ul></div>
  <div class="sx-f"><p><b>Press one, and look away.</b> Agents can never reveal a value.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.oy'), shells = [...el.querySelectorAll('.oy__s li')], log = el.querySelector('.oy__l ul'), fish = el.querySelector('.oy__f'), pens = [...el.querySelectorAll('.oy__w')], eyes = [...el.querySelectorAll('.oy__e')];
  let now = 0, wrote = -9, next = 0.5, turn = 1, mine = false; const shown = shells.map(() => 0);
  const write = (who, when) => { log.insertAdjacentHTML('afterbegin', row([who, when])); if (log.children.length > 3) log.lastElementChild.remove(); if (!STILL) log.firstElementChild.animate([{ opacity: 0, transform: 'translateY(-14px)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: 'ease-out' }); wrote = now; };
  const put = (i, s) => attr(shells[i], 'data-s', s), at = (i) => shells[i].dataset.s, shut = (i) => put(i, 'shut');
  // By hand: the first press asks, the second opens it. Leave it with the pointer or the keyboard, and it is shut.
  shells.forEach((li, i) => {
    const b = li.firstElementChild;
    b.onclick = () => { if (!mine) shells.forEach((_, k) => { if (k !== i) shut(k); }); mine = true; next = now + 7; if (at(i) === 'shut') put(i, 'ask'); else if (at(i) === 'ask') { put(i, 'open'); write('You showed it', 'Just now · this device'); } else shut(i); };
    const leave = () => { if (mine) { shut(i); next = Math.min(next, now + 3); } }; b.onpointerleave = leave; b.onblur = leave;
  });
  if (STILL) { shells.forEach((_, i) => put(i, i === 1 ? 'open' : 'shut')); shown[1] = 1; }
  const PEOPLE = [['Maya showed it', 'MacBook Pro'], ['Jonas copied it', 'Pixel 9'], ['Priya showed it', 'MacBook Air']]; let since = -9, who = 0, minute = 41, wasOpen = true;
  timeline({ el, frame(t, dt) {
    if (STILL) { shells[1].style.setProperty('--open', 1); return; }
    now = t;
    // Nobody at the page: somebody of the Team asks, looks, and looks away.
    if (t > next && !mine || t > next && shells.every((_, i) => at(i) === 'shut')) { mine = false; shells.forEach((_, i) => shut(i)); turn = innerWidth < 820 ? [1, 2, 3][who % 3] : [1, 3, 0, 4, 2][who % 5]; put(turn, 'ask'); since = t; next = t + 5.2; wasOpen = false; }
    const u = t - since;
    if (!mine) { if (u > 0.7 && !wasOpen) { wasOpen = true; put(turn, 'open'); minute += 3; write(PEOPLE[who % 3][0], `09:${minute % 60 < 10 ? '0' : ''}${minute % 60} · ${PEOPLE[who % 3][1]}`); who += 1; } if (u > 3.4 && at(turn) === 'open') shut(turn); }
    shells.forEach((li, i) => { const goal = { shut: 0, ask: 0.16, open: 1 }[at(i)]; shown[i] += (goal - shown[i]) * (1 - Math.exp(-dt * (goal ? 11 : 24))); li.style.setProperty('--open', shown[i].toFixed(3)); });
    const w = t - wrote, scribble = w < 1 ? Math.sin(w * 34) * 5 * (1 - w) : 0; pens.forEach((p) => { p.style.transform = `translate(${scribble.toFixed(1)}px, ${(w < 1 ? w * 6 : 0).toFixed(1)}px)`; }); const look = w < 1.2 ? 4 : mine || u < 3.4 ? -2 : 0; eyes.forEach((e) => { e.style.transform = `translate(${look}px, ${w < 1.2 ? 2 : 4}px)`; });
    // The fish swims over the row and knocks on the shells that stay shut.
    const lane = el.clientWidth + 260, x = ((t * 92) % lane) - 130, dip = Math.sin(t * 0.9) * 10, near = shells.reduce((m, li) => Math.min(m, Math.abs(li.offsetLeft + li.offsetWidth / 2 - x - 40)), 999), knock = near < 34 ? Math.abs(Math.sin(t * 9)) * 26 : 0;
    fish.style.transform = `translate(${x.toFixed(1)}px, ${(dip + knock).toFixed(1)}px) rotate(${(near < 34 ? 22 : lerp(0, 5, ease(clamp(Math.sin(t * 2))))).toFixed(1)}deg)`;
  } });
}
