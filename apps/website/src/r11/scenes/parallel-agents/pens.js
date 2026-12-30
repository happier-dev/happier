// Lines to write after school, and the oldest trick there is: four pens tied to one ruler. What goes into your exercise book goes into the other three,
// too, letter by letter. The visitor may write a line. The note under the desk is nobody's business and isn't copied. (Workers run from a copy of your
// folder as it is, edits you haven't committed included; keys, .git and Happier's own files stay behind.)
import { STILL, clamp, timeline } from '../scene.js';
import { T, at, bot, line, put, quote, say, stage } from './parts.js';

const BOOKS = ['your laptop', 'studio', 'build-1', 'in the cloud'], X = [-465, -155, 155, 465], TOP = 232, ROW = 30, ROWS = 5, LINE = 'I will run the tests first.', LETTER = 7.7;
const SAYS = '<b>Four books, one pen.</b> Also what you haven’t committed. The note under the desk stays there.';
const paper = `<svg viewBox="0 0 270 206" aria-hidden="true"><path d="M4 10q130-14 262 0v192H4z" fill="#3a62a8"/><path d="M10 6q125-12 250 0v190H10z" fill="#fffdf5"/>${Array.from({ length: 6 }, (_, i) => `<path d="M10 ${40 + i * 30}h250" stroke="#bcd3ea" stroke-width="1.500"/>`).join('')}<path d="M36 2v194" stroke="#f0a5a0" stroke-width="1.500"/></svg>`;
const PEN = (c) => `<svg viewBox="-14 -124 40 128" aria-hidden="true"><path d="M0 0l3-13 9 4z" fill="#2b2622"/><path d="M3-13L22-116l11 4L12-9z" fill="${c}"/><path d="M20-92l12 3" stroke="#fff6dc" stroke-width="9" stroke-linecap="round"/><path d="M17-96q9 8 17 6M18-88q8 6 15 4" fill="none" stroke="#b98a4f" stroke-width="2.600" stroke-linecap="round"/></svg>`;
const BACK = `<path d="M-1300-60h2600v360h-2600z" fill="var(--wall)"/><path d="M-1180-60h2360v214h-2360z" fill="#7a5138"/><path d="M-1164-60h2328v200h-2328z" fill="var(--board)"/><path d="M-1180 154h2360v12h-2360z" fill="#966238"/>
  ${[0, 1, 2].map((r) => [-900, -300, 300, 900].map((x) => T(x, 34 + r * 42, LINE, { size: 26, weight: 400, fill: `rgba(255,255,255,${r === 2 ? (x > 0 ? 0 : 0.55) : 0.8})` })).join('')).join('')}
  <path d="M-520 150h34v8h-34z" fill="#fff"/><path d="M-470 146h60v12h-60z" fill="#c8553d"/>
  <path d="M-1300 200h2600v262h-2600z" fill="var(--desk)"/><path d="M-1300 200h2600v7h-2600z" fill="var(--desk-3)"/>${Array.from({ length: 9 }, (_, i) => `<path d="M${-1240 + i * 310} 200v262" stroke="var(--desk-2)" stroke-width="3"/>`).join('')}`;
const FRONT = `<path d="M-1300 462h2600v20h-2600z" fill="var(--desk-2)"/><path d="M-1300 482h2600v100h-2600z" fill="var(--dark)"/>${[-1120, -400, 340, 1080].map((x) => `<path d="M${x} 482h26v100h-26z" fill="#5a6172"/>`).join('')}
  <g transform="translate(-700 482)"><path d="M0-4q-4 26 20 34" fill="none" stroke="#e5794e" stroke-width="14" stroke-linecap="round"/><g transform="rotate(-7 60 34)"><path d="M26 8h82v52H26z" fill="#f6b6c4"/><path d="M26 8l41 30 41-30" fill="none" stroke="#d98298" stroke-width="3"/><path d="M67 48c-14-10-12-20-6-20 4 0 6 4 6 6 0-2 2-6 6-6 6 0 8 10-6 20z" fill="#d8483b"/></g><circle cx="24" cy="34" r="9" fill="#2c2f45"/>${T(150, 40, '.env', { size: 17, at: 'middle', fill: '#fff', font: "'JetBrains Mono', ui-monospace, monospace" })}</g>`;

export const html = `<div class="pn">${stage(552, BACK, `${put('pn__me', -690, 474, 140, bot('claude'))}
    ${X.map((x, i) => put('pn__b', x, TOP + 206, 270, `${paper}<span class="pn__l">${Array.from({ length: ROWS }, () => `<span>${LINE}</span>`).join('')}</span><b>${BOOKS[i]}</b>`)).join('')}
    <div class="pn__pens">${X.map((x, i) => put('pn__pen', x - 95, 0, 40, PEN(['#d8483b', '#2f7d5b', '#e0a93c', '#4f5fae'][i]))).join('')}<svg class="pa-v pn__rod" viewBox="-1300 0 2600 552" aria-hidden="true"><path d="M-626-104h1036v18h-1036z" fill="#e6c88a"/><path d="M-626-104h1036v5h-1036z" fill="#f6e2b6"/>${Array.from({ length: 50 }, (_, i) => `<path d="M${-590 + i * 20}-104v${i % 5 ? 6 : 10}" stroke="#8a6a35" stroke-width="2"/>`).join('')}</svg></div>
    ${quote('pn__q', -738, 276, 'Ninety-six to go.')}`, FRONT)}
  <form class="pn__f"><label for="pn-line">Write a line</label><input id="pn-line" type="text" maxlength="28" autocomplete="off" spellcheck="false" placeholder="What you type is in all four"></form>${line(SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.pn'), books = [...el.querySelectorAll('.pn__b')].map((b) => [...b.querySelectorAll('.pn__l > span')]), pens = el.querySelector('.pn__pens'), field = el.querySelector('input'), form = el.querySelector('form'), me = el.querySelector('.pn__me'), quoteAt = el.querySelector('.pn__q');
  let page = Array.from({ length: ROWS }, () => (STILL ? LINE : '')), row = STILL ? ROWS - 1 : 0, typed = STILL ? LINE.length : 0, mine = false, px = 0, py = 0, idle = 0;
  if (!STILL) { page = [LINE, LINE, '', '', '']; row = 2; }
  const write = () => books.forEach((b) => b.forEach((s, i) => { if (s.textContent !== page[i]) s.textContent = page[i]; }));
  const next = () => { row += 1; if (row === ROWS) { page = [...page.slice(1), '']; row = ROWS - 1; } typed = 0; };
  field.onfocus = () => { if (!mine) { mine = true; if (page[row]) next(); write(); } }; field.oninput = () => { page[row] = field.value; typed = field.value.length; idle = 0; write(); if (STILL) frame(0, 1); };
  form.onsubmit = (e) => { e.preventDefault(); if (field.value) { next(); field.value = ''; write(); } }; field.onblur = () => { if (!field.value) mine = false; };
  function frame(t, dt) {
    if (!STILL && !mine) { const was = Math.floor(typed); typed += dt * 21; if (typed > LINE.length + 5) next(); else if (Math.floor(typed) !== was) page[row] = LINE.slice(0, Math.floor(typed)); write(); }
    // The pens hang on one ruler, so they make one movement.
    const k = STILL ? 1 : 1 - Math.exp(-dt * 22), end = Math.min(typed, mine ? 28 : LINE.length), going = !STILL && (mine ? (idle += dt) < 0.25 : typed < LINE.length); px += (end * LETTER - px) * k; py += (row * ROW - py) * k;
    at(pens, `translate(${(px + (going ? Math.sin(t * 47) * 2 : 0)).toFixed(1)}px, ${(TOP + 38 + py + (going ? Math.sin(t * 61) * 3 : 0)).toFixed(1)}px)`); at(me, `rotate(${(Math.sin(t * 1.3) * 1.6 + px * 0.018).toFixed(2)}deg)`); quoteAt.toggleAttribute('data-on', STILL || (!mine && t % 7 < 3.4));
  }
  write(); frame(0, 1); timeline({ el, frame });
}
