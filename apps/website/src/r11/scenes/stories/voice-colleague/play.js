// Rosa’s question waits for somebody. If the reader only reads, Zola answers it herself, so the bowls and the evening go on. "Yes" and "No" answer
// the same question: pressing one lets go of the other.
import { STILL } from '../../scene.js';

const WAIT = 7000;
export function play(stage) {
  const [yes, no] = stage.querySelectorAll('.ask button'); let timer = 0;
  yes.addEventListener('click', () => no.setAttribute('aria-pressed', 'false')); no.addEventListener('click', () => yes.setAttribute('aria-pressed', 'false'));
  new MutationObserver(() => { clearTimeout(timer); if (stage.dataset.at === '4' && !STILL) timer = setTimeout(() => { if (!stage.dataset.glaze) yes.click(); }, WAIT); }).observe(stage, { attributeFilter: ['data-at'] });
}
