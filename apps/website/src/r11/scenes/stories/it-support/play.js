// Two questions wait for somebody: may it start, and may it see the screen. If the reader only reads, her father answers after a while, so the
// story goes on. A Decline sends the box away and nothing else happens; then he remembers the match, and the box asks again.
import { STILL } from '../../scene.js';

const WAIT = 7000, REMEMBERS = 4500;
export function play(stage) {
  const allow = stage.querySelector('[data-set="ok=1"]'), decline = stage.querySelector('[data-set="ok=no"]'), curtain = stage.querySelector('[data-set="cur=1"]'); let timer = 0;
  /** What happens when nobody presses anything, in the state the stage is in now. */
  const next = ({ at, ok, cur }) => (at === '2' ? (ok === 'no' ? [decline, REMEMBERS] : !ok && [allow, WAIT]) : at === '4' && !cur && [curtain, WAIT]);
  allow.addEventListener('click', () => decline.setAttribute('aria-pressed', 'false'));
  new MutationObserver(() => { clearTimeout(timer); const [button, ms] = next(stage.dataset) || []; if (button && !STILL) timer = setTimeout(() => button.click(), ms); }).observe(stage, { attributeFilter: ['data-at', 'data-ok', 'data-cur'] });
}
