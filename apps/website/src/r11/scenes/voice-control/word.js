// A poster in Design that follows single words: "Bigger." "Warmer." "Too much." Every word is a change on the layer you have open, and the list
// beside it takes any of them back, the last one first.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, set, timeline } from '../scene.js';
import { keys, paintVoice } from '../voice/parts.js';
import { app, bar } from '../voice/shell.js';

const TITLES = ['Warm bread, every Saturday morning', 'Warm bread on Saturday', 'Warm bread'], MAX = { big: 3, warm: 3, short: 2, snow: 2 };
/** A word, what it changes, and what Voice says each time you say it again. */
const WORDS = [
  { word: 'Bigger.', on: 'big', says: ['One size up.', 'Bigger still.', 'Now it fills the poster.'] }, { word: 'Warmer.', on: 'warm', says: ['A little cream.', 'Like a lit window.', 'Like the oven itself.'] },
  { word: 'Shorter.', on: 'short', says: ['I took out “morning”.', 'Two words. That’s all of it.'] }, { word: 'Let it snow.', on: 'snow', says: ['A few flakes.', 'It’s really coming down.'] }, { word: 'Too much.', says: ['One step back.'] },
];
const FULL = 'That’s as far as it goes.', FIRST = 'That’s how it was.', SHOW = [0, 0, 1, 2, 3, 3, 4], EVERY = 2.1;
const LOAF = '<svg viewBox="0 0 220 120" aria-hidden="true"><path d="M8 82q0-66 102-66t102 66q0 30-28 30H36Q8 112 8 82z" fill="#b8692a"/><path d="M20 72q14-44 90-46" fill="none" stroke="#e2a865" stroke-width="9" stroke-linecap="round"/><path d="M62 34l18 30M104 26l18 34M148 32l16 30" stroke="#f7e2bb" stroke-width="10" stroke-linecap="round"/></svg>';
const PAGE = `<div class="vwo__a"><div class="vwo__p"><i class="vwo__f" aria-hidden="true">${Array.from({ length: 34 }, (_, i) => `<s style="left:${(hash(i, 1) * 100).toFixed(0)}%;--s:${(2.6 + hash(i, 2) * 3.4).toFixed(1)}px;--t:${(3.5 + hash(i, 3) * 4).toFixed(1)}s;--l:-${(hash(i, 4) * 8).toFixed(1)}s"${i > 13 ? ' data-more' : ''}></s>`).join('')}</i><b>${TITLES[0]}</b>${LOAF}<small>Rye &amp; Co.</small></div></div>`;
const SIDE = '<aside class="vwo__s"><p>Changed by Voice</p><ol></ol><button type="button" class="vx-btn">Undo</button></aside>';

export const html = `<div class="vwo">${app({ tab: ['pencil', 'Winter poster'], list: 'Layers', items: [['hash', 'Poster', ''], ['tag', 'Title', ''], ['image', 'Loaf', ''], ['sparkle', 'Background', '']], on: 1, rail: 2, page: PAGE, side: SIDE })}
  ${bar('Bigger.', `<p class="vx-bar__a ed-reserve"><span aria-live="polite">${WORDS[0].says[0]}</span>${reserveHTML([FULL, FIRST, ...WORDS.flatMap((w) => w.says)])}</p>`)}</div>
  ${keys('Say one word', WORDS.map((w) => `“${w.word}”`), -1)}`;

export function mount(host) {
  const el = host.querySelector('.vwo'), poster = el.querySelector('.vwo__p'), title = poster.querySelector('b'), list = el.querySelector('ol'), undo = el.querySelector('.vwo__s button'), says = el.querySelector('.vx-bar__a span'), you = el.querySelector('.vx-bar__you span'), buttons = [...host.querySelectorAll('.v-keys button')];
  let done = [], next = 0.5, step = 0, now = 0; paintVoice(el); const level = (on) => done.filter((i) => WORDS[i].on === on).length;
  function paint(text) {
    for (const on of ['big', 'warm', 'short', 'snow']) poster.dataset[on] = level(on); set(title, TITLES[level('short')]); list.replaceChildren(...done.map((i, k) => { const li = document.createElement('li'); li.textContent = WORDS[i].word.slice(0, -1); li.toggleAttribute('data-new', k === done.length - 1); return li; }).slice(-6)); undo.disabled = !done.length; if (text) set(says, text);
  }
  function speak(i) { const w = WORDS[i]; set(you, w.word); if (!w.on) { const had = done.pop(); paint(had === undefined ? FIRST : w.says[0]); return; } if (level(w.on) === MAX[w.on]) { set(says, FULL); return; } done.push(i); paint(w.says[level(w.on) - 1]); }
  const flash = (i) => { buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); };
  timeline({ el, frame(t) { now = t; if (STILL || t < next) return; if (step >= SHOW.length) { step = 0; done = []; paint(FIRST); flash(-1); next = t + 1.4; return; } flash(SHOW[step]); speak(SHOW[step++]); next = t + (step === SHOW.length ? EVERY * 2 : EVERY); } });
  const mine = (i) => { step = SHOW.length; next = now + 9; flash(i); speak(i); }; buttons.forEach((b, i) => { b.onclick = () => mine(i); }); undo.onclick = () => mine(4);
  if (STILL) [0, 1, 1].forEach(speak); else paint();
}
