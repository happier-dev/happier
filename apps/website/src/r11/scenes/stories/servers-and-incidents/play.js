// The torch: the agent carries it by itself (its walk is in the CSS) until somebody's hand takes it over. And when nobody answers the agent's
// question, Jonas does, so the light doesn't stay out for a reader who only reads.
import { STILL } from '../../scene.js';

const WAIT = 7000;
export function play(stage) {
  const svg = stage.querySelector('.st__world'), torch = svg.querySelector('.torch'), yes = stage.querySelector('[data-set="yes=1"]'); let timer = 0;
  const take = (e) => {
    if (stage.dataset.at !== '4') return; const m = svg.getScreenCTM(); if (!m) return; const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    if (p.x < 154 || p.x > 886 || p.y < 242 || p.y > 790) return; stage.setAttribute('data-hand', ''); torch.style.setProperty('--x', `${p.x.toFixed(0)}px`); torch.style.setProperty('--y', `${p.y.toFixed(0)}px`);
  };
  addEventListener('pointermove', take, { passive: true }); addEventListener('pointerdown', take, { passive: true });
  new MutationObserver(() => { clearTimeout(timer); if (stage.dataset.at !== '4') stage.removeAttribute('data-hand'); if (stage.dataset.at === '5' && !STILL) timer = setTimeout(() => { if (!stage.dataset.yes) yes.click(); }, WAIT); }).observe(stage, { attributeFilter: ['data-at'] });
}
