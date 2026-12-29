// The cord at the end is the visitor's to pull. When nobody does, Samir pulls it, so that somebody who only reads sees the window, too.
import { STILL } from '../../scene.js';

const WAIT = 6000;
export function play(stage) {
  const cord = stage.querySelector('[data-set="open=1"]'); let timer = 0, asked = false; cord.addEventListener('click', () => { asked = true; });
  new MutationObserver(() => {
    clearTimeout(timer); if (stage.dataset.at !== '6') return;
    if (!asked) timer = setTimeout(() => cord.click(), STILL ? 0 : WAIT);
  }).observe(stage, { attributeFilter: ['data-at'] });
}
