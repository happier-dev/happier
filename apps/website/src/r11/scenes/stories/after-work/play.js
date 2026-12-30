// Stefan answers from the bus for a reader who only reads. And of two programmes only one can run.
import { STILL } from '../../scene.js';

const WAIT = 7000;
export function play(stage) {
  const all = [...stage.querySelectorAll('.pick button')]; let timer = 0;
  new MutationObserver(() => {
    clearTimeout(timer); if (stage.dataset.at === '4' && !STILL) timer = setTimeout(() => { if (!stage.dataset.prog) all[0].click(); }, WAIT);
  }).observe(stage, { attributeFilter: ['data-at'] });
  stage.querySelector('.pick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTimeout(() => { stage.dataset.prog = b.dataset.set.split('=')[1]; all.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }); });
}
