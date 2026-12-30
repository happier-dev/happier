// The short version of /why: everything that came out of the small car lies on the grass, one thing for each reason, and every group has a blanket of
// its own. Point at a thing and it says its sentence. It is the page's table of contents: every thing is a link to its section.
import { STILL, timeline } from '../scene.js';
import { carOpen } from './car.js';
import { agent, el } from './parts.js';
import { thing } from './things.js';

/** How many things lie beside each other on a blanket; what is left of its second row is a place for somebody who sits down. */
const wide = (n) => Math.ceil(n / 2);
const GUESTS = ['kimi', 'claude', 'cursor', 'codex', 'opencode', 'copilot'];

/** `groups`: [name, [[id, title, sentence], …]]. */
export function html(groups) {
  let n = 0, guest = 0;
  return `<div class="wy-meadow">${el('wy-meadow__c', 0, 0, carOpen, 150)}<nav class="wy-lawn" aria-label="All ${groups.reduce((s, [, l]) => s + l.length, 0)} reasons">${groups.map(([name, list], g) => {
    const start = n + 1, items = list.map(([id, title, text]) => `<li value="${++n}"><a href="#${id}" data-n="${n}">${thing(id)}<b>${title}</b><span>${text}</span></a></li>`).join('');
    const seat = list.length % 2 ? `<li class="wy-lawn__g" aria-hidden="true">${agent(GUESTS[guest++])}</li>` : '';
    return `<section class="wy-rug wy-rug--${g % 3}" style="--n:${wide(list.length)}"><h3>${name}</h3><ol start="${start}">${items}${seat}</ol></section>`;
  }).join('')}</nav></div>`;
}

/** One thing after another stirs by itself. Only the one somebody points at says its sentence, so nothing is covered that a visitor wants to read. */
export function mount(host) {
  const root = host.querySelector('.wy-lawn'), all = [...root.querySelectorAll('a')], STEP = 1.1; let on = null;
  const say = (a) => { if (a === on) return; on?.removeAttribute('data-on'); on = a; on?.setAttribute('data-on', ''); };
  root.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') say(e.target.closest('a')); }); root.addEventListener('pointerleave', () => say(null));
  root.addEventListener('focusin', (e) => say(e.target.closest('a'))); root.addEventListener('focusout', () => say(null));
  let last = -1; if (!STILL) timeline({ el: root, frame(t) { const k = Math.floor(t / STEP + 0.75); if (k === last) return; last = k; all.forEach((a, i) => a.toggleAttribute('data-stir', i === (3 + k * 11) % all.length || i === (all.length >> 1) + ((k * 7) % (all.length >> 1)))); } });
}
