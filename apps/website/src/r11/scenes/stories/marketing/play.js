// Carmen reads the words on the balls and says yes, and the agent turns the sign round, for a reader who only reads. And of a few answers to one
// question only one can be pressed.
import { STILL } from '../../scene.js';

const WAIT = 7000;
export function play(stage) {
  const press = { 3: stage.querySelector('[data-set="gate=open"]'), 4: stage.querySelector('[data-set="kick=yes"]') }; let timer = 0;
  new MutationObserver(() => {
    clearTimeout(timer); const b = press[stage.dataset.at]; if (b && !STILL) timer = setTimeout(() => { if (b.getAttribute('aria-pressed') !== 'true') b.click(); }, WAIT);
  }).observe(stage, { attributeFilter: ['data-at'] });
  for (const group of stage.querySelectorAll('.pick')) {
    const all = [...group.querySelectorAll('button')];
    group.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTimeout(() => { const [name, value] = b.dataset.set.split('='); stage.dataset[name] = value; all.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }); });
  }
}
