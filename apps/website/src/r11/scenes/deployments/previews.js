// The whole section is the bakery's live page. Three changes wait in front of it, each already running at its own address: merge
// one, and the page around you changes.
import { mark } from '../markup.js';
import { set, timeline, STILL } from '../scene.js';
import { LOAF, LOCK, browser, page } from './bakery.js';

const CHANGES = [['is-big', 142, 'Make the order button bigger', 'claude'], ['is-dark', 143, 'A dark look for the evening', 'codex'], ['is-price', 144, 'Show the prices', 'antigravity']];
const versionOf = (merged) => (merged ? `Version ${41 + merged}, ${merged === CHANGES.length ? 'with all three changes' : `with ${merged} of 3 changes`}` : 'Version 41');

export const html = `<div class="pv"><div class="pv__l"><p class="pv__h"><i></i>${LOCK}<b>rye.example.com</b><span class="pv__v" aria-live="polite">${versionOf(0)}</span></p>
  <div class="pv__p" aria-hidden="true"><div><p class="pv__t">Fresh at seven.</p><p class="pv__f"><span class="mp__p">€5.40</span><span class="mp__b">Order for tomorrow</span></p></div>${LOAF}</div></div>
  <ul>${CHANGES.map(([change, pr, title, agent]) => `<li>${browser(`pr-${pr}.preview.example.com`, page(change))}<div><p>${mark(agent)}<b>${title}</b></p><p class="pv__m"><span>Running</span><button type="button" aria-label="Merge: ${title}">Merge</button></p></div></li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.pv'), items = [...el.querySelectorAll('li')], buttons = [...el.querySelectorAll('li button')], version = el.querySelector('.pv__v'), merged = new Set(); let held = false, step = 0;
  // The change lands on the section itself, so its colours reach the heading and both edges of the screen.
  const show = () => { CHANGES.forEach(([change], i) => { const done = merged.has(i); host.classList.toggle(change, done); items[i].toggleAttribute('data-done', done); set(buttons[i], done ? 'Merged' : 'Merge'); buttons[i].inert = done; }); set(version, versionOf(merged.size)); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; merged.add(i); show(); }; });
  timeline({ el, len: 12.5, frame(t) {
    if (STILL || (held && !(merged.size === CHANGES.length && t > 12.2))) return; held = false;
    const next = t > 12.2 || t < 0.5 ? 0 : t < 3 ? 1 : t < 6 ? 2 : 3; if (next === step) return; step = next;
    if (next) merged.add(next - 1); else merged.clear(); show();
  } });
}
