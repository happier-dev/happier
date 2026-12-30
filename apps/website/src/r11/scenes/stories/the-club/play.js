// The last line of the letter is one of two. And the bottles wait for somebody: when the reader only reads, Walter lets them go himself.
import { STILL } from '../../scene.js';
import { oneOf } from '../one-of.js';

const WAIT = 8000;
export function play(stage) {
  oneOf(stage); const go = stage.querySelector('[data-set="go=1"]'); let timer = 0;
  new MutationObserver(() => { clearTimeout(timer); if (stage.dataset.at === '3' && !STILL) timer = setTimeout(() => { if (!stage.dataset.go) go.click(); }, WAIT); }).observe(stage, { attributeFilter: ['data-at'] });
}
