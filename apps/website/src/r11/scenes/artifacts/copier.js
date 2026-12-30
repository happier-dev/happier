// The photocopier in the office. What you put on the glass stays yours and stays as it is; what comes out is the copy you keep, and it
// joins the row of things that leave the room on the right. On the left is the moment in the app where it starts.
import { composer, icon, pop, say, tools, you } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { THINGS, thing } from './things.js';

const row = (g, name, on) => `<li${on ? ' data-on' : ''}>${icon(g, 15)}${name}</li>`;
/** Three ways in: what makes the copy, the moment in the app, and what it is about. */
const WAYS = [
  { id: 'doc', name: 'From a chat', text: 'Say “save that as an artifact”. The agent names it, and can share it in the same step.', app: `<div class="xc__c">${you('Save that as an artifact, and share it with the shop.')}${tools([{ g: 'check', name: 'Saved artifact', detail: 'Opening party' }])}${say('Saved as <b>Opening party</b> and shared with Rye &amp; Co. You find it under Artifacts.')}${composer({ placeholder: 'Reply to Claude' })}</div>` },
  { id: 'table', name: 'From a file', text: 'A copy people can read and comment on. The file on your computer stays as it is.', app: `<div class="xc__c"><p class="xc__h">${icon('folder', 15)}<b>shop</b> / docs</p><ul>${row('list', 'opening.md')}${row('table', 'prices.csv', true)}${row('image', 'window.png')}</ul>${pop([{ label: 'Copy path' }, { label: 'Copy Happier link' }, { label: 'Attach to message' }, { label: 'Save as Artifact…', on: true }])}</div>` },
  { id: 'chart', name: 'From a visual', text: 'Any chart, table or small app in a session. Change one copy, and the others stay as they were.', app: `<div class="xc__c"><p class="xc__h">${icon('chart', 15)}<b>What sells when</b></p>${thing('chart')}${pop([{ label: 'Save as Artifact…', on: true }, { label: 'Save as your widget…' }, { label: 'Copy to another session…' }, { label: 'Share link…' }, { label: 'Pin to board' }])}</div>` },
];
const copy = (id) => `${thing(id)}<b>${THINGS[id][0]}</b><small>Version 1</small>`, START = ['picture', 'list', 'flow', 'app', 'code'];

export const html = `<div class="xc"><div class="xc__s"><div class="xc__a aui">${WAYS.map((w, i) => `<div${i ? ' inert' : ' data-on'}>${w.app}</div>`).join('')}</div>
    <div class="xc__m" aria-hidden="true"><i class="xc__w"></i><svg viewBox="0 0 360 300"><path d="M30 292h300" stroke="#000" stroke-opacity=".25" stroke-width="14" stroke-linecap="round"/><rect x="24" y="92" width="312" height="196" rx="16" fill="#dfe3e8"/><path d="M24 178h312v94a16 16 0 0 1-16 16H40a16 16 0 0 1-16-16z" fill="#c6ccd4"/><rect x="60" y="200" width="196" height="26" rx="6" fill="#aab2bd"/><rect x="60" y="240" width="196" height="26" rx="6" fill="#aab2bd"/><path d="M130 213h56M130 253h56" stroke="#eef1f4" stroke-width="6" stroke-linecap="round"/><path d="M296 132h64l-6 16h-58z" fill="#8d96a3"/><rect x="284" y="118" width="54" height="16" rx="4" fill="#3b4250"/><rect x="24" y="82" width="312" height="16" rx="7" fill="#3b4250"/><rect class="xc__x" x="40" y="80" width="246" height="8" rx="4" fill="#8fe6d6"/>
        <g class="xc__b"><rect x="196" y="112" width="70" height="38" rx="8" fill="#3b4250"/><rect x="204" y="119" width="28" height="24" rx="4" fill="#9adfd0"/><circle cx="249" cy="131" r="9" fill="#46c07a"/></g></svg>
      <span class="xc__g"></span><svg class="xc__l" viewBox="0 0 360 60"><path d="M24 46h312c0-26-10-36-30-36H54c-20 0-30 10-30 36z" fill="#eef1f4"/><path d="M24 40h312v8H24z" fill="#b4bcc7"/></svg><i class="xc__r"></i></div>
    <ol class="xc__o" aria-hidden="true">${START.map((id, i) => `<li style="--i:${i}">${copy(id)}</li>`).join('')}</ol></div>
  <div class="xc__k" role="group" aria-label="Save from">${WAYS.map((w, i) => `<button type="button" aria-pressed="${!i}">${w.name}</button>`).join('')}</div>
  <p class="xc__t ed-reserve"><span aria-live="polite">${WAYS[0].text}</span>${reserveHTML(WAYS.map((w) => w.text))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.xc'), keys = [...el.querySelectorAll('.xc__k button')], apps = [...el.querySelectorAll('.xc__a > div')], text = el.querySelector('.xc__t span'), stage = el.querySelector('.xc__s'), machine = el.querySelector('.xc__m'), ghost = el.querySelector('.xc__g'), out = el.querySelector('.xc__o'), beam = el.querySelector('.xc__r');
  let way = 0, since = -0.4, held = false, done = false, now = 0; const LEN = 5;
  const choose = (i) => { way = i; since = now; done = false; press(keys, i); apps.forEach((a, k) => { a.toggleAttribute('data-on', k === i); a.inert = k !== i; }); text.textContent = WAYS[i].text; ghost.innerHTML = thing(WAYS[i].id); };
  /** One more copy at the front of the row; the others move on towards the edge. */
  const deliver = () => { done = true; const li = document.createElement('li'); li.innerHTML = copy(WAYS[way].id); li.style.setProperty('--i', -1); out.prepend(li); if (out.children.length > 7) out.lastElementChild.remove(); requestAnimationFrame(() => [...out.children].forEach((x, i) => x.style.setProperty('--i', i))); };
  keys.forEach((b, i) => { b.onclick = () => { held = true; choose(i); if (STILL) deliver(); }; }); ghost.innerHTML = thing(WAYS[0].id);
  timeline({ el, still: 0, frame(t) {
    now = t; if (STILL) return; let u = t - since; if (u > LEN) { if (held) u = LEN; else { choose((way + 1) % WAYS.length); u = 0; } }
    const box = machine.getBoundingClientRect(), from = apps[way].querySelector('.xc__c').getBoundingClientRect(), a = [from.left - box.left + from.width * 0.6, from.top - box.top + 110], glass = [box.width * 0.45, box.height * 0.2];
    // Over to the glass, the lid shut, the light across, and out on the right.
    const over = ease((u - 0.25) / 0.6), shut = ease((u - 0.8) / 0.25) - ease((u - 2.3) / 0.35), light = clamp((u - 1.1) / 1.0), lit = u > 1.05 && u < 2.15;
    ghost.style.opacity = u > 0.2 && u < 1.0 ? 1 : 0; ghost.style.transform = `translate(${lerp(a[0], glass[0], over).toFixed(1)}px, ${(lerp(a[1], glass[1], over) - Math.sin(over * Math.PI) * 60).toFixed(1)}px) translate(-50%, -50%) scale(${lerp(0.7, 1, over).toFixed(3)}, ${lerp(0.7, 1 - shut * 0.8, over).toFixed(3)})`;
    machine.style.setProperty('--lid', `${(-27 + shut * 27).toFixed(1)}deg`); beam.style.opacity = lit ? 1 : 0; stage.style.setProperty('--x', light.toFixed(3)); stage.toggleAttribute('data-lit', lit);
    if (u > 1.9 && !done) deliver();
  } });
}
