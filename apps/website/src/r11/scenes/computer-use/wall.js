// The wall of screens in an electronics shop, as wide as the page. An agent tries what was just built on every one of them at the same
// moment. On one small phone the order button hangs off the bottom; it says so, has it mended, and that screen gets its tick too.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, set, timeline } from '../scene.js';
import { LOAF } from '../deployments/bakery.js';
import { NAMES, pointer } from './parts.js';

/** [shape, what the tag says, its maker's mark, who tries it]. The sizes are the ones Browser Preview has; `bad` is where it breaks. */
const SHELVES = [
  [['laptop', 'Windows', 'windows', 'codex'], ['desk', 'Full HD', '', 'opencode'], ['imac', 'Mac', 'apple', 'claude'], ['laptop', 'MacBook Air 13″', 'apple', 'claude'], ['desk', 'Windows', 'windows', 'codex'], ['laptop', 'Linux', 'linux', 'antigravity'], ['imac', 'Mac', 'apple', 'claude']],
  [['phone', 'Phone', '', 'codex'], ['tablet', 'Tablet', '', 'antigravity'], ['laptop', 'Linux', 'linux', 'opencode'], ['phone', 'iPhone simulator', 'apple', 'claude'], ['tablet', 'Galaxy Tab S4', '', 'codex'], ['small', 'Galaxy S5', '', 'claude', 'bad'], ['phone', 'Pixel 7', '', 'antigravity'], ['laptop', 'MacBook Air 13″', 'apple', 'claude'], ['phone', 'iPhone simulator', 'apple', 'opencode'], ['tablet', 'Tablet', '', 'codex'], ['phone', 'Pixel 7', '', 'claude']],
];
const STEPS = [[0, 'open', 'It opens the page you just changed, on every screen.'], [0.4, 'add', 'It puts a loaf in the basket.'], [1.5, 'order', 'It presses “Order for tomorrow”.'], [2.5, 'found', 'Galaxy S5: the order button is off the screen. A picture and the steps go to your agent.'], [5.8, 'fixed', 'Fixed, and tried again: every screen takes the order.']];
const touch = (s) => s === 'phone' || s === 'small' || s === 'tablet';
const page = `<div class="cuw__p"><p class="cuw__n"><b>Rye &amp; Co.</b><span>Basket</span></p><p class="cuw__h">Fresh at seven.</p>${LOAF}<span class="cuw__b">Order for tomorrow</span><p class="cuw__ok"><b>Ordered.</b>See you at seven.</p></div>`;
const device = ([shape, tag, os, by, bad], i) => `<li class="cuw__d is-${shape}"${bad ? ' data-bad' : ''} style="--late:${((i * 37) % 10) * 0.02}s"><div class="cuw__s">${page}${touch(shape) ? '<i class="cuw__t"></i>' : pointer(by)}</div><i class="cuw__k"></i><p class="cuw__g">${os ? logo(os) : ''}<span>${tag}</span><i title="${NAMES[by]}">${logo(by)}</i></p></li>`;

export const html = `<div class="cuw" data-step="fixed"><div aria-hidden="true">${SHELVES.map((s) => `<ul class="cuw__r">${s.map(device).join('')}</ul>`).join('')}</div>
  <p class="cuw__say ed-reserve"><span aria-live="polite">${STEPS[4][2]}</span>${reserveHTML(STEPS.map((s) => s[2]))}</p><div class="cu-keys"><button type="button">Try it again</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cuw'), say = el.querySelector('.cuw__say span'), button = el.querySelector('button');
  const api = timeline({ el, len: 10.8, still: 10.5, frame(t) { const step = STEPS.findLast((s) => t >= s[0]); el.dataset.step = step[1]; set(say, step[2]); set(button, step[1] === 'found' ? 'Fix it' : 'Try it again'); } });
  button.onclick = () => { api.t = el.dataset.step === 'found' ? STEPS[4][0] : STILL ? STEPS[3][0] : 0; api.redraw(); };
  return api;
}
