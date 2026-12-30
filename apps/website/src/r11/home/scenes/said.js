// What people say, in their own words and languages. The maker of T3 Code stands in the middle and stays; everybody else drifts by behind. Stop a row
// with the mouse, a finger or the keyboard, pull it along, and read any of them in English. Quiet on purpose: these are real people, so no drawn ones.
import { head } from '../../scenes/markup.js';
import { STILL, timeline } from '../../scenes/scene.js';
import { said } from '../../shared/said.js';

/** Four rows, each with a mix of languages and lengths. The first two pass behind the big one. */
const ROWS = [
  ['commute', 'lantictac', 'romain', 'brophion', 'camping', 'hazem', 'walking'],
  ['hhh', 'louis', 'haselmond', 'fellows', 'yannik', 'daily', 'inception'],
  ['oneplace', 'k394', 'mcp', 'selfhost', 'tinker', 'will', 'minakoto'],
  ['train', 'unraid', 'switching', 'krzysztof', 'k394switch', 'loveit', 'jacob'],
];
const PAUSE = '<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><path class="sd__ii" d="M3 2h3v10H3zM8 2h3v10H8z"/><path class="sd__go" d="M3 1.500l9 5.500-9 5.500z"/></svg>';

export const html = ({ id, more }) => `${head({ id, more, h2: 'What people say.<br>In&nbsp;their&nbsp;own&nbsp;words.', p: 'On X, in the app stores, on Reddit and on GitHub. Every name leads to where it was&nbsp;said.' })}
  <div class="sd">
    <div class="sd__front">${said('theo', { cls: 'sd__top' })}</div>
    ${ROWS.map((row, i) => `<div class="sd__r sd__r--${i + 1}"><ul class="sd__in">${row.map((who) => said(who, { tag: 'li' })).join('')}</ul></div>`).join('\n    ')}
  </div>
  <div class="sd__do"><button type="button" class="sd__all" aria-pressed="false">Everything in English</button><button type="button" class="sd__stop" aria-pressed="false">${PAUSE}<span>Hold still</span></button></div>`;

/** Pixels a second, by row: neighbours go different ways. */
const PACE = [26, -20, 22, -28];
export function mount(el) {
  const box = el.querySelector('.sd'), all = el.querySelector('.sd__all'), stop = el.querySelector('.sd__stop'); let held = false;
  const rows = [...box.querySelectorAll('.sd__r')].map((view, i) => {
    const track = view.firstElementChild, first = [...track.children];
    if (STILL) return { view, track };
    // The same people once more, only for the eye, so a row has no end.
    for (const one of first) { const again = one.cloneNode(true); again.inert = true; again.setAttribute('aria-hidden', 'true'); track.append(again); }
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
      view.scrollLeft = 0; row.x = e.target.closest('.said').offsetLeft - Math.max(16, (view.clientWidth - 340) / 2);
      // The first two rows pass behind the big one: show them beside it.
      if (view.matches('.sd__r--1, .sd__r--2') && innerWidth >= 820) row.x = e.target.closest('.said').offsetLeft - 24;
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
