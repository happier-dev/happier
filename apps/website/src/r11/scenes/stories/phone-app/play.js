// Fix the end or leave it: one of two. And the rope waits for somebody: when the reader only reads, Zuri opens it herself.
import { STILL } from '../../scene.js';
import { oneOf } from '../one-of.js';

const WAIT = 7500;
export function play(stage) {
  oneOf(stage); const open = stage.querySelector('[data-set="in=1"]'); let timer = 0;
  new MutationObserver(() => { clearTimeout(timer); if (stage.dataset.at === '6' && !STILL) timer = setTimeout(() => { if (!stage.dataset.in) open.click(); }, WAIT); }).observe(stage, { attributeFilter: ['data-at'] });
}
