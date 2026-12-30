// The lady with the photo on paper gets her answer for a reader who only reads. And of three pictures only one can be on the board.
import { STILL } from '../../scene.js';

const WAIT = 7000;
export function play(stage) {
  const yes = stage.querySelector('[data-set="gran=yes"]'); let timer = 0;
  new MutationObserver(() => {
    clearTimeout(timer); if (stage.dataset.at === '4' && !STILL) timer = setTimeout(() => { if (!stage.dataset.gran) yes.click(); }, WAIT);
  }).observe(stage, { attributeFilter: ['data-at'] });
  const all = [...stage.querySelectorAll('.pick button')];
  stage.querySelector('.pick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTimeout(() => { stage.dataset.face = b.dataset.set.split('=')[1]; all.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }); });
}
