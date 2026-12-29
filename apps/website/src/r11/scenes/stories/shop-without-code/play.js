// The sheet waits for somebody to open it. When the reader only reads, Dolores does it herself after a while.
import { STILL } from '../../scene.js';

const WAIT = 6500;
export function play(stage) {
  const open = stage.querySelector('[data-set="open=1"]'); let timer = 0;
  new MutationObserver(() => { clearTimeout(timer); if (stage.dataset.at === '1' && !STILL) timer = setTimeout(() => { if (!stage.dataset.open) open.click(); }, WAIT); }).observe(stage, { attributeFilter: ['data-at'] });
}
