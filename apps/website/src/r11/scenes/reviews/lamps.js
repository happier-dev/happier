// Every problem is a warning light. After the fixes everybody reads again: most lights go out,
// one stays on, one is new, and one only glows, because nobody mentioned it again and nobody checked.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';

/** `drop` is how far a light hangs down, in hundredths; `after` is what round two says when the problem isn't simply gone. */
const LAMPS = [
  { text: 'Two coupons, a negative total', drop: 34 }, { text: 'Card number in the log', drop: 62 }, { text: 'Empty basket crashes', drop: 46 }, { text: 'Price without a currency', drop: 78 },
  { text: 'Pay button works twice', drop: 28, after: 'Still there' }, { text: 'Wrong day after midnight', drop: 58 }, { text: 'No message when a card fails', drop: 86 }, { text: 'Long names break the receipt', drop: 40, after: 'New' },
  { text: 'Old price after a change', drop: 68 }, { text: 'Refund forgets the tip', drop: 30, after: 'Not reported again' }, { text: 'Keyboard skips a field', drop: 74 }, { text: 'Total rounds the wrong way', drop: 50 },
];
const FIRST = LAMPS.filter((l) => l.after !== 'New').length;
const ROUNDS = [
  { says: `<b>${FIRST} problems.</b> You choose the fixes, and your agent makes them.`, on: (l) => l.after !== 'New' },
  { says: `<b>${FIRST - 2} are fixed.</b> One nobody mentioned again. One is still there, and one is new.`, on: (l) => !!l.after },
  { says: '<b>Nothing found.</b> You decide when it’s done.', on: () => false },
];
/** What a light says under its name in a round. */
const mark = (l, round) => (!round ? '' : round === 1 && l.after ? l.after : 'Fixed');
const lamp = (l, round) => (round === 1 && l.after === 'Not reported again' ? 'dim' : ROUNDS[round].on(l) ? 'on' : round || l.after !== 'New' ? 'off' : 'none');

export const html = `<div class="lm"><ul>${LAMPS.map((l, i) => `<li style="--drop: ${l.drop}; --late: ${((i * 7) % 12) / 10}s" data-s="${lamp(l, 1)}"${l.after ? ` data-after="${l.after === 'New' ? 'new' : 'still'}"` : ''}><i></i><b>${l.text}</b><span>${mark(l, 1)}</span></li>`).join('')}</ul>
  <div class="lm__f"><div class="lm__k" role="group" aria-label="Round">${ROUNDS.map((_, i) => `<button type="button" aria-pressed="${i === 1}">Round ${i + 1}</button>`).join('')}</div><p class="ed-reserve"><span>${ROUNDS[1].says}</span>${reserveHTML(ROUNDS.map((r) => r.says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.lm'), lamps = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('button')], says = el.querySelector('.lm__f p span'); let round = 1, held = false;
  const go = (next) => {
    if (next === round) return; round = next; press(keys, round); says.innerHTML = ROUNDS[round].says;
    lamps.forEach((node, i) => { node.dataset.s = lamp(LAMPS[i], round); set(node.lastElementChild, mark(LAMPS[i], round)); });
  };
  keys.forEach((key, i) => { key.onclick = () => { held = true; says.setAttribute('aria-live', 'polite'); go(i); }; });
  timeline({ el, len: 9.8, frame(t) { if (!STILL && !held) go(t < 0.45 ? 0 : t < 5.8 ? 1 : 2); } });
}
