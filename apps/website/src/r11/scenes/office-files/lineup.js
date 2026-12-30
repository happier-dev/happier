// A police line-up. Seven files say they are the final one, and nobody knows which of them went to the customer. Then they line up properly: one file,
// with every earlier version standing behind it. Press a number and that one steps out.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { file, lines, words } from './parts.js';

const page = (price, i) => `${words(38, 142, 'Your quote', { size: 19, weight: 600, font: 'Georgia, serif' })}${lines(162, [[150, 132, 96], [146, 150, 110], [150, 120, 132], [140, 152, 84]][i % 4])}<path d="M38 212h156" stroke="#d9d2c4" stroke-width="2"/>${words(38, 238, 'Total', { size: 17 })}${words(194, 238, price, { size: 19, weight: 700, at: 'end' })}${lines(258, [80])}`;
/** What each calls itself, what it says, how tall it is, and which version it really is. */
const LOT = [
  { name: 'Quote.docx', price: '€310', extra: ['bald'], tall: 0.86, when: 'Monday, 9:12', what: 'the first draft' },
  { name: 'Quote_final.docx', price: '€284', extra: ['tash', 'side'], tall: 1, when: 'Monday, 17:40', what: 'with the discount' },
  { name: 'Quote_final_v2.docx', price: '€284', extra: ['curls', 'glasses'], tall: 0.92, when: 'Tuesday, 8:55', what: 'with Anna’s name in it' },
  { name: 'Quote_final_v2 (1).docx', price: '€284', extra: ['curls', 'glasses', 'plaster'], tall: 0.92, when: 'Tuesday, 8:56', what: 'the same again' },
  { name: 'Quote_FINAL_Jonas.docx', price: '€259', extra: ['cap', 'tash'], tall: 1.06, when: 'Tuesday, 14:20', what: 'with Jonas’s changes' },
  { name: 'Quote_really_final.docx', price: '€259', extra: ['tuft', 'shades'], tall: 0.96, when: 'Wednesday, 10:03', what: 'the one with €91 for delivery' },
  { name: 'Quote_USE_THIS_ONE.docx', price: '€187', extra: ['tuft', 'bow'], tall: 1, when: 'Today, 11:47', what: 'the one you sent' },
];
const N = LOT.length, GAP = 214, ASK = '<b>Which one did we send?</b> They all say they’re the final one.', ONE = '<b>One file.</b> The other six stand behind it, in order.', says = (i) => (i === N - 1 ? '<b>Version 7,</b> today, 11:47: the one you sent.' : `<b>Version ${i + 1},</b> ${LOT[i].when.replace(/^./, (c) => c.toLowerCase()).replace('monday', 'Monday').replace('tuesday', 'Tuesday').replace('wednesday', 'Wednesday')}: ${LOT[i].what}.`);
export const html = `<div class="lu"><div class="lu__s"><div class="lu__h">${[180, 170, 160, 150, 140].map((h) => `<i><b>${h}</b><b>${h}</b></i>`).join('')}</div><div class="lu__w">
    ${LOT.map((x, i) => `<div class="lu__f" data-m="so" style="--x:${(i - 3) * 214}px;--z:${i};--s:${x.tall};transform:translateX(var(--x)) scale(var(--s))">${file('w', page(x.price, i), x.extra)}<p><span>${x.name}</span></p></div>`).join('')}<i class="lu__me">${person('maya')}</i><i class="lu__cop">${person('ben')}</i><p class="lu__q" data-on>It was one of these.</p></div></div>
  <div class="of-k lu__k" role="group" aria-label="Open a version">${LOT.map((_, i) => `<button type="button" aria-pressed="false" aria-label="Version ${i + 1}">${i + 1}</button>`).join('')}</div>
  <p class="of-say ed-reserve"><span aria-live="polite">${ASK}</span>${reserveHTML([ASK, ONE, ...LOT.map((_, i) => says(i))])}</p></div>`;

/** Seconds: they stand there, they line up, two of them step out, and it starts again. */
const T = { line: 2.6, first: 5, second: 7.6, end: 10.4 };
export function mount(host) {
  const el = host.querySelector('.lu'), $ = (s) => el.querySelector(s), files = [...el.querySelectorAll('.lu__f')], names = files.map((f) => f.querySelector('p span')), buttons = [...el.querySelectorAll('.lu__k button')], text = $('.of-say > span'), quote = $('.lu__q');
  const now = LOT.map((x, i) => ({ x: (i - 3) * GAP, y: 0, s: x.tall })); let since = 0, out = -1, hold = 0, was = '';
  const say = (h) => { if (h !== was) { was = h; text.innerHTML = h; } };
  buttons.forEach((b, i) => { b.onclick = () => { out = i; since = T.first; hold = 6; if (STILL) draw(9, 1); }; });
  function draw(t, k) {
    const one = since > T.line, step = out < 0 || out === N - 1 ? -1 : out, wide = innerWidth >= 820;
    files.forEach((f, i) => {
      const p = now[i], front = i === N - 1, to = !one ? { x: wide ? (i - 3) * GAP : ((i % 4) - (i > 3 ? 1 : 1.5)) * 170, y: wide ? 0 : i > 3 ? 40 : -120, s: wide ? LOT[i].tall : 0.7 } : i === step ? { x: wide ? 330 : 150, y: 0, s: 1 } : front ? { x: step < 0 ? (wide ? 90 : 60) : wide ? 10 : -60, y: 0, s: 1 } : { x: (step < 0 ? (wide ? 90 : 60) : wide ? 10 : -60) - (N - 1 - i) * 34, y: -(N - 1 - i) * 7, s: 1 - (N - 1 - i) * 0.03 };
      for (const q of ['x', 'y', 's']) p[q] += (to[q] - p[q]) * k; f.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) scale(${p.s.toFixed(3)}) rotate(${one ? 0 : (Math.sin(t * 1.3 + i * 2.1) * 1.3).toFixed(2)}deg)`; f.style.zIndex = i === step ? 9 : i; f.dataset.m = front || i === step ? (one ? 'ok' : 'so') : 'so'; f.toggleAttribute('data-behind', one && !front && i !== step); f.toggleAttribute('data-real', one && front);
      set(names[i], !one ? LOT[i].name : front ? 'Quote.docx' : `Version ${i + 1}`);
    });
    quote.toggleAttribute('data-on', !one); press(buttons, one ? (out < 0 ? N - 1 : out) : -1); say(!one ? ASK : out < 0 ? ONE : says(out));
  }
  if (STILL) { since = T.first; out = -1; }
  timeline({ el, frame(t, dt) {
    if (STILL) { draw(9, 1); return; } since += dt; if (!hold) out = since > T.second ? 1 : since > T.first ? 4 : -1; if (since > T.end + hold) { since = 0; hold = 0; out = -1; }
    draw(t, clamp(dt * 6.5));
  } });
}

