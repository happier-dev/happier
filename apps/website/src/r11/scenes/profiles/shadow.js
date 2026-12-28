// A shadow play. A lit cloth, and behind it you and your agents at work. From the front you see that somebody is very busy, how many there
// are and for how long. Walk round to the back and there is everything that stays there: your words, your code, your paths, your money.
import { STILL, ease, press, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { person, sign } from '../teams/people.js';

const at = (svg, x, y, h, box = 132) => svg.replace('<svg class="', `<svg x="${(x - (h * 120) / box / 2).toFixed(0)}" y="${y - h}" width="${((h * 120) / box).toFixed(0)}" height="${h}" class="`);
const robot = (id, ink, x, y, arm) => `<g transform="translate(${x} ${y})"><path d="M-14 0v-26M14 0v-26" stroke="#4a4640" stroke-width="13" stroke-linecap="round"/><path d="M-32-24v-46q0-14 14-14h36q14 0 14 14v46z" fill="#6a645b"/><path d="M0-138v-14" stroke="#6a645b" stroke-width="4"/><circle cy="-155" r="5.500" fill="${ink}"/><rect x="-37" y="-140" width="74" height="54" rx="17" fill="#6a645b"/><rect x="-31" y="-134" width="62" height="42" rx="12" fill="#1b1a18"/>${sign(id, -14, -127, 28, ink)}${arm}</g>`;
const HAMMER = '<g class="hit"><path d="M26-66l38-26" stroke="#6a645b" stroke-width="12" stroke-linecap="round"/><path d="M58-84l16-34" stroke="#a5773f" stroke-width="7" stroke-linecap="round"/><path d="M58-128l32 14-6 14-32-14z" fill="#9aa3ad"/></g>';
const SHEET = '<g class="lift"><path d="M-26-62l-26-34M26-62l26-34" stroke="#6a645b" stroke-width="12" stroke-linecap="round"/><path d="M-66-196H66v96H-66z" fill="#fff"/><g class="in"><path d="M-66-196H66v96H-66z" fill="#1d2430"/><text x="-54" y="-172">merge(a, b) {</text><text x="-44" y="-152">if (a &gt; b)</text><text x="-34" y="-132">return a;</text><text x="-54" y="-112">}</text></g></g>';
const CARRY = '<g><path d="M26-62l34-4M-26-62l58 2" stroke="#6a645b" stroke-width="12" stroke-linecap="round"/><path d="M44-104h78l10 12v44H44z" fill="#d9b45d"/><g class="in"><text class="d" x="54" y="-70">private repo</text></g></g>';
const CAST = `<g class="psh__c"><g transform="translate(-330 0)"><path d="M-150 400v-96h300v96h-18v-78h-264v78z" fill="#8f5836"/><path d="M-158 292h316v16h-316z" fill="#a86a43"/>${at(person('priya'), -64, 296, 172)}<path d="M8 292l14-78h108l-14 78z" fill="#565b66"/><path d="M-10 286h140v8H-10z" fill="#6d727e"/><g class="type"><path d="M-30 262l44 22" stroke="#8d6bd1" stroke-width="20" stroke-linecap="round"/><circle cx="18" cy="284" r="10" fill="#cf946a"/></g><path d="M132 292v-34h26v34z" fill="#fff"/><path d="M158 266q16 8 0 18" fill="none" stroke="#fff" stroke-width="5"/></g>
  ${robot('claude', '#e58a63', -20, 400, HAMMER)}<path d="M46 400v-44h88v44z" fill="#b98455"/><path d="M40 344h100v14H40z" fill="#d09a68"/>${robot('codex', '#f2efe9', 246, 400, SHEET)}<g class="walk">${robot('antigravity', '#7c9cff', 420, 400, CARRY)}</g></g>`;
/** What only the back shows, and where it hangs. */
const HELD = [['Your words', '“Make big merges calmer.”', 24, 9], ['File paths', '~/work/tidepool/src/sync.ts', 50, 6], ['Costs', 'what every turn cost', 66, 23]], KNOWN = [['73 of 90 days', 'somebody was here'], ['Up to 7 at once', 'and never alone'], ['23-day streak', 'and still going']];
const SAYS = ['From the front: how busy, how many, how long. Shapes, never what they say.', 'From the back: words, code, paths, private repositories and money. None of it is ever part of the page.'];

export const html = `<div class="psh" data-side="front"><div class="psh__s"><div class="psh__cloth"><svg viewBox="-600 0 1200 440" aria-hidden="true"><path class="floor" d="M-900 398h1800v60h-1800z"/>${CAST}</svg>
    <ul class="psh__k">${KNOWN.map(([a, b]) => `<li><b>${a}</b><span>${b}</span></li>`).join('')}</ul><ul class="psh__h">${HELD.map(([a, b, x, y]) => `<li style="left:${x}%;top:${y}%"><b>${a}</b><span>${b}</span></li>`).join('')}</ul></div><i class="psh__rod" aria-hidden="true"></i></div>
  <div class="p-keys" role="group" aria-label="Where you stand"><button type="button" aria-pressed="true">What visitors see</button><button type="button" aria-pressed="false">Walk round to the back</button></div>
  <p class="p-told ed-reserve"><span aria-live="polite">${SAYS[0]}</span>${reserveHTML(SAYS)}</p></div>`;

const TURN = [3.6, 5];
export function mount(host) {
  const el = host.querySelector('.psh'), cloth = el.querySelector('.psh__cloth'), hit = el.querySelector('.hit'), lift = el.querySelector('.lift'), walk = el.querySelector('.walk'), type = el.querySelector('.type'), buttons = [...el.querySelectorAll('.p-keys button')], line = el.querySelector('.p-told span');
  let side = 0, began = 0, held = false, spin = 9;
  const show = (n) => { side = n; el.dataset.side = n ? 'back' : 'front'; press(buttons, n); set(line, SAYS[n]); };
  const scene = timeline({ el, still: 1.2, frame(t, dt) {
    if (!STILL && !held && t - began > TURN[side]) { began = t; spin = 0; }
    // Round it goes: the cloth narrows, and on the way back you stand on the other side.
    if (spin < 1) { spin += dt / 0.6; if (spin >= 0.5 && !el.dataset.half) { el.dataset.half = '1'; show(1 - side); } if (spin >= 1) delete el.dataset.half; }
    cloth.style.transform = spin < 1 ? `scaleX(${Math.max(0.02, Math.abs(1 - 2 * ease(spin))).toFixed(3)})` : '';
    const beat = (t * 1.7) % 1, down = beat < 0.2 ? beat / 0.2 : 1 - (beat - 0.2) / 0.8; hit.style.transform = `rotate(${(-26 + down * 46).toFixed(1)}deg)`; lift.style.transform = `translateY(${(Math.sin(t * 1.8) * 5).toFixed(1)}px)`; type.style.transform = `translateY(${(Math.abs(Math.sin(t * 11)) * -4).toFixed(1)}px)`;
    walk.style.transform = `translate(${(Math.sin(t * 0.8) * 22).toFixed(1)}px, ${(-Math.abs(Math.sin(t * 5)) * 4).toFixed(1)}px)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { if (i === side) return; held = true; if (STILL) show(i); else { delete el.dataset.half; spin = 0; } scene.redraw(); }; });
}
