// The number in Signe's dream: one more for every sheep, except at ten past two, when forty-one stays where it is. In the morning somebody presses yes
// for a reader who only reads.
import { STILL } from '../../scene.js';
import { oneOf } from '../one-of.js';

const FROM = [12, 27, 41, 42, 388, 1204, 2380, 2380], EVERY = 1100, WAIT = 7000;
export function play(stage) {
  const num = stage.querySelector('.num'), yes = stage.querySelector('.yes'); let at = -1, n = 0, timer = 0; oneOf(stage);
  const show = (v) => { n = v; num.textContent = v.toLocaleString('en'); };
  const step = () => { const now = +stage.dataset.at; if (now === at) return; at = now; show(FROM[at]); clearTimeout(timer); if (at === 6 && !STILL) timer = setTimeout(() => { if (!stage.dataset.yes) yes.click(); }, WAIT); };
  new MutationObserver(step).observe(stage, { attributeFilter: ['data-at'] }); step();
  if (!STILL) setInterval(() => { if (at !== 2 && at < 6 && !document.hidden && !stage.hasAttribute('data-off')) show(n + 1); }, EVERY);
}
