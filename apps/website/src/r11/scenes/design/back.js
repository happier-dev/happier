// "Build this", and what comes back into the conversation: two small pictures of the same place, the design and the running page. The first pair shows
// what was wrong, the second how it is after the repair. Press the pictures, and both go to the next place.
import { composer, head, say, tools, you } from '../../engines/aui.js';
import { page } from '../built-as-designed/compare.js';
import { STILL, timeline } from '../scene.js';

const PLACES = [['The button', 'was grey', 74, 73], ['The headline', 'fell onto three lines', 74, 27], ['The loaf', 'was cut off', 26, 60]];
const text = (i, done) => `<b>${PLACES[i][0]}</b> ${PLACES[i][1]}. ${done ? 'It’s right now.' : 'I’m repairing it.'}`;
export const html = `<div class="dbk" data-s="done" data-at="0" style="--x:74%;--y:73%"><div class="aui dbk__w">${head({ mark: 'm:claude', title: 'Build “The Sunday loaf”', sub: 'rye-web' })}<div class="aui-body">
    ${you('Build this.')}${tools([{ g: 'pencil', name: 'Edit', detail: 'ProductPage.tsx, PayButton.tsx' }, { g: 'globe', name: 'Browser', detail: 'Took a picture, Desktop and Mobile' }])}
    <div class="dbk__a">${say(`<span aria-live="polite">${text(0, true)}</span>`)}<button type="button" class="dbk__p" aria-label="Show the next place in both pictures"><span><i>${page(false, false)}</i><small>Design</small></span><span><i><u data-d="bad">${page(true, false)}</u><u data-d="good">${page(false, false)}</u></i><small data-n>Built 2</small></span></button></div></div>
    ${composer({ placeholder: 'Reply to Claude…', chips: [{ g: 'm:claude', label: 'Claude Code' }] })}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.dbk'), line = el.querySelector('.dbk__a .aui-say span'), n = el.querySelector('[data-n]'), button = el.querySelector('.dbk__p'); let i = 0, v = STILL ? 9 : 3.6, hold = 0, shown = '';
  const show = () => { const done = v > 1.3, key = `${i}${done}`; if (key === shown) return; shown = key; el.dataset.s = done ? 'done' : 'work'; el.style.setProperty('--x', `${PLACES[i][2]}%`); el.style.setProperty('--y', `${PLACES[i][3]}%`); line.innerHTML = text(i, done); n.textContent = done ? 'Built 2' : 'Built 1'; };
  button.onclick = () => { i = (i + 1) % 3; v = STILL ? 9 : 0; hold = 3; shown = ''; show(); };
  show(); timeline({ el, frame(t, dt) { if (STILL) return; v += dt; if (v > 3.8 + hold) { i = (i + 1) % 3; v = 0; hold = 0; } show(); } });
}
