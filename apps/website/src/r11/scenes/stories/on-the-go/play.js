// The helper goes round on the sail until somebody says yes. When the reader only reads, Kofi says it himself after a few turns.
import { STILL } from '../../scene.js';

const WAIT = 6500;
export function play(stage) {
  const yes = stage.querySelector('[data-set="yes=1"]'); let timer = 0;
  new MutationObserver(() => { clearTimeout(timer); if (stage.dataset.at === '2' && !STILL) timer = setTimeout(() => { if (!stage.dataset.yes) yes.click(); }, WAIT); }).observe(stage, { attributeFilter: ['data-at'] });
}
