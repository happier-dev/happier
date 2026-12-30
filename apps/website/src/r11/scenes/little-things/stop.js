// An evening bus stop. Somewhere a phone rings. When they all have the same tone, twelve hands go to twelve pockets. With a tone of their own,
// only one looks. The people are the App's Bots, all 35 of them if you wait for the third bus; the tones are the App's twelve, played when pressed.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';
import { BODIES, paintBody } from './bodies.js';
import { SOUNDS, play } from './sound.js';

/** The town behind them: [width, height] of every house, and who is still up. */
const HOUSES = [[90, 96], [70, 150], [60, 100], [90, 140], [80, 90], [110, 190], [50, 124], [76, 196], [90, 100], [60, 144], [110, 108], [84, 168], [70, 100], [120, 196], [60, 126], [100, 160], [70, 120], [80, 184], [130, 104]];
const CITY = (() => {
  let x = 0, wall = '', lights = ''; HOUSES.forEach(([w, h], i) => { wall += `M${x} 220v-${h}h${w}v${h}z`; for (let k = 0; k < 4; k++) if ((i * 7 + k * 5) % 3) lights += `M${x + 12 + ((i * 5 + k * 23) % (w - 30))} ${220 - h + 14 + ((i + k * 3) % 4) * 20}h8v11h-8z`; x += w; });
  return `<svg viewBox="0 0 1600 220" preserveAspectRatio="xMidYMax slice"><path d="${wall}"/><g><path d="${lights}"/></g></svg>`;
})();
const SAME = 'Everybody has Soft. Twelve pockets.', ONE = (name) => `${name}. Only one of them looks.`, ASKS = ['Mine?', 'Me?', 'Not me.', 'Is it?', 'Mine?', 'Hello?'];
export const html = `<div class="bs" data-same><div class="bs__sky" aria-hidden="true">${CITY}</div>
  <div class="bs__sign" aria-hidden="true"><b>BUS</b><i></i></div>
  <ul class="bs__q">${SOUNDS.map(([id, name], i) => `<li style="--i:${i}"><button type="button" data-sound="${id}" aria-label="Play ${name}"><u aria-hidden="true"></u><canvas width="96" height="96" aria-hidden="true"></canvas><i class="bs__ph" aria-hidden="true"></i><span>${name}</span></button></li>`).join('')}</ul>
  <div class="bs__bus" aria-hidden="true"><b>35 Happier Street</b><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><u></u><u></u></div><div class="bs__road" aria-hidden="true"></div>
  <p class="bs__t ed-reserve"><span aria-live="polite">${SAME}</span>${reserveHTML([SAME, ONE('Flutter')])}</p>
  <div class="bs__k"><span role="group" aria-label="Who has which tone"><button type="button" aria-pressed="true">All the same</button><button type="button" aria-pressed="false">Their own</button></span><button type="button" data-bus>Next bus</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.bs'), people = [...el.querySelectorAll('.bs__q li')], text = el.querySelector('.bs__t > span'), modes = [...el.querySelectorAll('.bs__k [aria-pressed]')], bus = el.querySelector('.bs__bus');
  let from = 0, same = true, held = false, ringing = 0, next = 0.2, beat = 0, driving = false, painted = false, queue = [];
  const paint = () => { painted = true; queue = people.map((li, i) => [li, from + i]); };
  const paintOne = () => { const job = queue.shift(); if (job) paintBody(job[0].querySelector('canvas'), job[1], { size: 96, theme: 'dark' }); };
  const say = (w) => { if (text.textContent !== w) text.textContent = w; };
  const ring = (n, loud) => { people.forEach((li, i) => { const on = same || i === n; li.toggleAttribute('data-ring', false); if (on) { void li.offsetWidth; li.toggleAttribute('data-ring', true); li.style.setProperty('--late', `${same && i !== n ? 0.12 + Math.abs(i - n) * 0.05 : 0}s`); li.dataset.says = same ? (i % 2 === n % 2 ? ASKS[i % ASKS.length] : '') : 'It’s me.'; } }); ringing = 2.3; say(same ? SAME : ONE(SOUNDS[n][1])); if (loud) play(same ? 'soft' : SOUNDS[n][0], { alone: true }); };
  const mode = (on) => { same = on; el.toggleAttribute('data-same', on); press(modes, on ? 0 : 1); };
  people.forEach((li, i) => { li.firstElementChild.onclick = () => { held = true; mode(false); ring(i, true); }; });
  modes.forEach((b, i) => { b.onclick = () => { held = true; mode(!i); ring(4, true); }; });
  /** The bus covers the pavement; when it leaves, somebody else is standing there. */
  const drive = () => {
    if (driving) return; const swap = () => { from = (from + 12) % BODIES.length; if (from > 24) from = 0; people.forEach((li) => li.toggleAttribute('data-ring', false)); paint(); while (queue.length) paintOne(); };
    if (STILL || !bus.animate) { swap(); return; }
    driving = true; const W = el.clientWidth, w = bus.offsetWidth; bus.style.visibility = 'visible';
    const at = (x) => ({ transform: `translateX(${x}px)` }), mid = (W - w) / 2;
    const come = bus.animate([at(W + 40), at(mid)], { duration: 1000, easing: 'cubic-bezier(.16,.8,.3,1)', fill: 'forwards' });
    come.onfinish = () => { swap(); setTimeout(() => { bus.animate([at(mid), at(-w - 60)], { duration: 1100, easing: 'cubic-bezier(.6,0,.85,.4)', fill: 'forwards' }).onfinish = () => { driving = false; bus.style.visibility = ''; }; }, 420); };
  };
  el.querySelector('[data-bus]').onclick = () => { held = true; drive(); };
  if (STILL) { paint(); while (queue.length) paintOne(); mode(false); people[7].dataset.says = 'It’s me.'; people[7].toggleAttribute('data-ring', true); say(ONE('Flutter')); return; }
  new IntersectionObserver((es, me) => { if (es.at(-1).isIntersecting && !painted) { me.disconnect(); paint(); } }, { rootMargin: '700px 0px' }).observe(el);
  const work = () => { paintOne(); if (queue.length || !painted) requestAnimationFrame(work); }; requestAnimationFrame(work);
  // Alone, it shows both ways without a sound.
  timeline({ el, frame(t, dt) {
    if (ringing > 0) { ringing -= dt; if (ringing <= 0) people.forEach((li) => li.toggleAttribute('data-ring', false)); }
    if (!held && t > next && !driving) { const n = beat % 5; if (n === 0) { mode(true); ring(4, false); } else if (n < 4) { mode(false); ring([0, 7, 2, 10][n], false); } else drive(); next = t + (n === 4 ? 3 : 2.7); beat += 1; }
  } });
}
