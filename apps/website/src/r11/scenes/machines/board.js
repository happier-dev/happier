// Isolation as a switchboard: three kinds of work on the left, three places on top. Press a crossing and that kind of work goes there from
// then on; small lights show it arriving.
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const KINDS = [['Sessions you start', 'Your own coding, on devbox'], ['Sessions started by messages', 'From Bots and channels'], ['Sessions started by Workflows', 'On a schedule, day and night']];
const PLACES = [['Directly', 'With your own tools'], ['A new sandbox each time', 'Fresh, then removed'], ['One kept sandbox', 'Installs and caches stay']];
const FIRST = [0, 2, 1], WHO = ['What you start', 'What a message starts', 'What a Workflow starts'], SAYS = ['runs straight on devbox, with your own tools.', 'gets a new sandbox each time, removed once it is unused.', 'goes to one kept sandbox, so installs and caches carry over.'];
const DRAWN = [
  '<rect x="16" y="10" width="68" height="44" rx="5"/><path d="M6 60h88"/><path class="f" d="M26 22h26M26 31h38M26 40h18"/>',
  '<path d="M50 6 88 24v30L50 72 12 54V24z"/><path d="M12 24l38 18 38-18M50 42v30"/><path class="f" d="M50 -8v8M30 -3l4 7M70 -3l-4 7"/>',
  '<path d="M50 6 88 24v30L50 72 12 54V24z"/><path d="M12 24l38 18 38-18M50 42v30"/><path class="f" d="M22 42l18 9M22 50l18 9M60 51l18-9"/>',
];

export const html = `<div class="bo"><div class="bo__g" style="--n:3"><div class="bo__t" aria-hidden="true"><span></span>${PLACES.map(([name, more], i) => `<p data-c="${i}"><svg viewBox="0 -10 100 84">${DRAWN[i]}</svg><b>${name}</b><span>${more}</span></p>`).join('')}</div>
  ${KINDS.map(([name, more], k) => `<div class="bo__r" style="--c:${FIRST[k]}" role="group" aria-label="${name}"><p><b>${name}</b><span>${more}</span></p>${PLACES.map(([place], i) => `<button type="button" aria-pressed="${i === FIRST[k]}"><i></i><span>${place}</span></button>`).join('')}<u aria-hidden="true"></u></div>`).join('')}</div>
  <p class="bo__s" role="status">Your laptop stays yours: Bots and Workflows work in sandboxes.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bo'), rows = [...el.querySelectorAll('.bo__r')], say = el.querySelector('.bo__s'), heads = [...el.querySelectorAll('.bo__t p')], picked = [...FIRST];
  const show = () => heads.forEach((h, i) => h.toggleAttribute('data-on', picked.includes(i))); show();
  rows.forEach((row, k) => { const buttons = [...row.querySelectorAll('button')]; buttons.forEach((b, i) => { b.onclick = () => { picked[k] = i; row.style.setProperty('--c', i); buttons.forEach((x, n) => x.setAttribute('aria-pressed', String(n === i))); set(say, `${WHO[k]} ${SAYS[i]}`); show(); }; }); });
  const lights = rows.map((r) => r.querySelector('u'));
  if (!STILL) timeline({ el, frame(t) { lights.forEach((light, k) => { const v = ((t + k * 1.3) % 3.9) / 1.6, u = clamp(v), first = rows[k].children[1], x0 = first.offsetLeft - 20, x1 = rows[k].children[1 + picked[k]].offsetLeft + first.offsetWidth / 2; light.style.opacity = v >= 1.15 ? 0 : Math.min(1, u * 5); light.style.transform = `translateX(${(x0 + (x1 - x0) * ease(u)).toFixed(1)}px)`; }); } });
}
