// Three changes, each already running at its own address. Merge one and the live page changes.
import { mark } from '../markup.js';
import { STILL, set, timeline } from '../scene.js';
import { browser, page } from './bakery.js';

const CHANGES = [['is-big', 142, 'Make the order button bigger', 'claude'], ['is-dark', 143, 'A dark look for the evening', 'codex'], ['is-price', 144, 'Show the prices', 'antigravity']];
const versionOf = (merged) => (merged ? `Version ${41 + merged}, ${merged === CHANGES.length ? 'with all three changes' : `with ${merged} of 3 changes`}` : 'Version 41');

export const html = `<div class="pv"><ul>${CHANGES.map(([change, pr, title, agent]) => `<li>${browser(`pr-${pr}.preview.example.com`, page(change))}<p>${mark(agent)}<b>${title}</b></p><div><span>Running</span><button type="button" aria-label="Merge: ${title}">Merge</button></div></li>`).join('')}</ul>
  <div class="pv__l"><p class="pv__h"><i></i>Live</p>${browser('rye.example.com', page())}<p class="pv__v">${versionOf(0)}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pv'), items = [...el.querySelectorAll('li')], buttons = [...el.querySelectorAll('li button')], live = el.querySelector('.pv__l'), site = live.querySelector('.mp'), version = live.querySelector('.pv__v'), merged = new Set(); let held = false, step = 0;
  const show = () => { CHANGES.forEach(([change], i) => { const done = merged.has(i); site.classList.toggle(change, done); items[i].toggleAttribute('data-done', done); set(buttons[i], done ? 'Merged' : 'Merge'); buttons[i].inert = done; }); set(version, versionOf(merged.size)); };
  const merge = (i) => { merged.add(i); show(); if (!STILL) live.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.02)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' }); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; merge(i); }; });
  timeline({ el, len: 15, frame(t) {
    if (STILL || (held && !(merged.size === CHANGES.length && t > 14.5))) return; held = false;
    const next = t > 14.5 || t < 2.4 ? 0 : t < 5.2 ? 1 : t < 8 ? 2 : 3; if (next === step) return; step = next;
    if (next) merge(next - 1); else { merged.clear(); show(); }
  } });
}
