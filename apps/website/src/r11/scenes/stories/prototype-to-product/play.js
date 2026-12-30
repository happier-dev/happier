// Frida says yes to Bruno for a reader who only reads. And of two answers only one can be given.
import { STILL } from '../../scene.js';

const WAIT = 7000;
export function play(stage) {
  const all = [...stage.querySelectorAll('.pick button')]; let timer = 0;
  new MutationObserver(() => {
    clearTimeout(timer); if (stage.dataset.at === '2' && !STILL) timer = setTimeout(() => { if (!stage.dataset.bruno) all[0].click(); }, WAIT);
  }).observe(stage, { attributeFilter: ['data-at'] });
  stage.querySelector('.pick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTimeout(() => { stage.dataset.bruno = b.dataset.set.split('=')[1]; all.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }); });
}
