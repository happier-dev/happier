// Ola is let in and the first answer declined for a reader who only reads. And of two answers to one question only one can be pressed.
import { STILL } from '../../scene.js';

const WAIT = 7000;
export function play(stage) {
  const press = { 1: ['let', stage.querySelector('.let')], 2: ['draft', stage.querySelector('.ask--1 button')] }; let timer = 0;
  new MutationObserver(() => {
    clearTimeout(timer); const [name, b] = press[stage.dataset.at] ?? []; if (b && !STILL) timer = setTimeout(() => { if (!stage.dataset[name]) b.click(); }, WAIT);
  }).observe(stage, { attributeFilter: ['data-at'] });
  for (const group of stage.querySelectorAll('.pick')) {
    const all = [...group.querySelectorAll('button')];
    group.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTimeout(() => { const [name, value] = b.dataset.set.split('='); stage.dataset[name] = value; all.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }); });
  }
}
