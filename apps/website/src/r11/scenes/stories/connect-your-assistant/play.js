// The assistant shows Hana what it is about to say, and waits. When nobody answers, she does, so that the chair gets its colour for a reader, too.
import { STILL } from '../../scene.js';

const WAIT = 7000;
export function play(stage) {
  const allow = stage.querySelector('[data-set="ok=1"]'); let timer = 0;
  new MutationObserver(() => { clearTimeout(timer); if (stage.dataset.at === '4' && !STILL) timer = setTimeout(() => { if (!stage.dataset.ok) allow.click(); }, WAIT); }).observe(stage, { attributeFilter: ['data-at'] });
}
