// What people say, in their own words and languages. Three stay in front, side by side, one a little larger; everybody else drifts by. Stop a row
// with the mouse, a finger or the keyboard, pull it along, and read any of them in English. Quiet on purpose: these are real people, so no drawn ones.
import { head } from '../../scenes/markup.js';
import { STILL, timeline } from '../../scenes/scene.js';
import { said } from '../../shared/said.js';

/** The three that stay: a store review, somebody who makes such a tool, somebody on the way to work. */
const FRONT = ['k394', 'theo', 'commute'];
/** Three rows, each with a mix of languages and lengths. They come with this module, when the scene is near (like the larger drawings, html.js): the page
 *  keeps their place, and all of them stand in /community's own HTML, for search engines and for a page without JavaScript. */
const ROWS = [
  ['hhh', 'lantictac', 'serge', 'romain', 'brophion', 'camping', 'hazem', 'walking', 'daily', 'haselmond'],
  ['louis', 'train', 'selfhost', 'fellows', 'yannik', 'away', 'mcp', 'will', 'oneplace'],
  ['unraid', 'switching', 'krzysztof', 'k394switch', 'pete', 'tinker', 'minakoto', 'loveit', 'jacob'],
];
const PAUSE = '<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><path class="sd__ii" d="M3 2h3v10H3zM8 2h3v10H8z"/><path class="sd__go" d="M3 1.500l9 5.500-9 5.500z"/></svg>';

export const html = ({ id, more }) => `${head({ id, more, h2: 'What people say.<br>In&nbsp;their&nbsp;own&nbsp;words.', p: 'On X, in the app stores, on Reddit and on GitHub. Every name leads to where it was&nbsp;said.' })}
  <div class="sd">
    <div class="sd__front">${FRONT.map((who) => said(who)).join('')}</div>
    ${ROWS.map(() => '<div class="sd__r"><ul class="sd__in"></ul></div>').join('')}
  </div>
  <div class="sd__do"><button type="button" class="sd__all" aria-pressed="false">Everything in English</button><button type="button" class="sd__stop" aria-pressed="false">${PAUSE}<span>Hold still</span></button></div>`;

/** Pixels a second, by row: neighbours go different ways. */
const PACE = [26, -22, 24];
export function mount(el) {
  const box = el.querySelector('.sd'), all = el.querySelector('.sd__all'), stop = el.querySelector('.sd__stop'); let held = false;
  const rows = [...box.querySelectorAll('.sd__r')].map((view, i) => {
    const track = view.firstElementChild; track.innerHTML = ROWS[i].map((who) => said(who, { tag: 'li' })).join(''); const first = [...track.children];
    if (STILL) return { view, track };
    // The same people once more, so a row has no end: for the eye, the mouse and a finger; the keyboard and a screen reader meet everybody once.
    for (const one of first) { const again = one.cloneNode(true); again.setAttribute('aria-hidden', 'true'); for (const part of again.querySelectorAll('a, input')) part.tabIndex = -1; track.append(again); }
    const row = { view, track, pace: PACE[i], x: 0, speed: PACE[i], over: false, drag: null, len: 0, wait: 0 };
    const measure = () => { row.len = track.children[first.length].offsetLeft - first[0].offsetLeft; };
    new ResizeObserver(measure).observe(track); measure();
    view.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') row.over = true; });
    view.addEventListener('pointerleave', () => { row.over = false; });
    // A finger can't rest on a row: touching it stops it long enough to read.
    view.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') row.wait = 9; if (e.button === 0 && !e.target.closest('a, label')) { row.drag = { at: e.clientX, x: row.x }; view.setPointerCapture(e.pointerId); } });
    view.addEventListener('pointermove', (e) => { if (row.drag) row.x = row.drag.x - (e.clientX - row.drag.at); });
    for (const end of ['pointerup', 'pointercancel']) view.addEventListener(end, () => { row.drag = null; });
    // Reached with the keyboard: the row stops and shows whoever it is.
    view.addEventListener('focusin', (e) => {
      if (!e.target.matches(':focus-visible')) return;
      view.scrollLeft = 0; row.speed = 0; row.x = Math.max(0, e.target.closest('.said').offsetLeft - Math.max(16, (view.clientWidth - 340) / 2));
    });
    return row;
  });
  // Switched one by one or all at once; the copies follow, so nobody changes language at the seam.
  box.addEventListener('change', (e) => { const who = e.target.closest('.said').dataset.said; for (const input of box.querySelectorAll(`[data-said="${who}"] input`)) input.checked = e.target.checked; tell(); });
  const boxes = () => [...box.querySelectorAll('input')], tell = () => all.setAttribute('aria-pressed', String(boxes().every((b) => b.checked)));
  all.onclick = () => { const on = all.getAttribute('aria-pressed') !== 'true'; for (const b of boxes()) b.checked = on; tell(); };
  if (STILL) { stop.hidden = true; box.dataset.still = ''; return; }
  stop.onclick = () => { held = !held; stop.setAttribute('aria-pressed', String(held)); };
  timeline({ el: box, frame(_, dt) {
    for (const row of rows) {
      row.wait -= dt;
      const rest = held || row.wait > 0 || row.over || row.drag || row.view.matches(':focus-within:has(:focus-visible)');
      row.speed += ((rest ? 0 : row.pace) - row.speed) * Math.min(1, dt * 7);
      if (!row.drag) row.x += row.speed * dt;
      if (row.len) row.track.style.transform = `translate3d(${-(((row.x % row.len) + row.len) % row.len).toFixed(2)}px, 0, 0)`;
    }
  } });
}
