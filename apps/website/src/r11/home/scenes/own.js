// One command, and the whole product runs on a computer of yours.
import { head } from '../../scenes/markup.js';
import { STILL, ease, press, set, timeline, typed } from '../../scenes/scene.js';

const PLACES = [['Your server', 'happier home create --ssh shop.example.com', 'shop.example.com'], ['Your laptop', 'happier home create', 'maya-macbook'], ['Somewhere new', 'happier home relocate', 'new.example.com', 'Sessions and people came along']], CONNECTED = 'Phone and laptop connected';

export const html = ({ id, more }) => `<div class="ow sc__two">${head({ id, more, left: true, h2: 'It’s yours.<br>Take it.', p: 'Happier is open source and free to run. Put all of it on your own server with one command, and move it whenever you like.',
    extra: `<div class="eng" role="group" aria-label="Where it runs">${PLACES.map(([name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div>` })}
  <div class="ow__t card"><p class="ow__c"><i>$</i><span>${PLACES[0][1]}</span></p><ul><li>Stored on your own computer</li><li>Private address, no open ports</li><li>${CONNECTED}</li></ul><p class="ow__d"><b>${PLACES[0][2]}</b><span>Your Home is running</span></p></div></div>`;

export function mount(el) {
  const command = el.querySelector('.ow__c span'), facts = [...el.querySelectorAll('.ow__t li')], result = el.querySelector('.ow__d'), buttons = [...el.querySelectorAll('.eng button')]; let at = 0, was = 0;
  const pick = (i) => { at = i; press(buttons, i); set(result.firstElementChild, PLACES[i][2]); set(facts[2], PLACES[i][3] ?? CONNECTED); };
  const scene = timeline({ el, len: 9, still: 7, frame(t) {
    if (t < was && was > 8) pick((at + 1) % PLACES.length); was = t; typed(command, PLACES[at][1], (t + 0.2) / 1.3); result.style.opacity = ease((t - 3) / 0.5);
    facts.forEach((x, i) => { const v = ease((t - 1.3 - i * 0.45) / 0.4); x.style.opacity = v; x.style.transform = `translateX(${((1 - v) * -8).toFixed(1)}px)`; });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { pick(i); if (!STILL) { was = 0; scene.t = 0; } scene.redraw(); }; });
}
