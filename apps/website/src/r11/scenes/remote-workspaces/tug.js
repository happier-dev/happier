// Tug-of-war with a heavy job. The laptop alone doesn't stand a chance. Call the pool: your other computers run in, take the rope, and
// the job comes over the line.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const JOBS = [{ name: 'yarn test:e2e', done: '38 passed' }, { name: 'docker build', done: 'Built from cache' }, { name: 'tsc --noEmit', done: '0 errors' }];
const POOL = [{ name: 'linux-build-1', hue: '#4d7fa8' }, { name: 'linux-build-2', hue: '#3f8f6b' }, { name: 'gpu-box', hue: '#8a5fa8' }, { name: 'mac-mini', hue: '#c08a2e' }];
/** A computer with arms and legs; it leans back when it pulls. */
const puller = (hue, laptop = false) => `<svg viewBox="0 0 150 170" aria-hidden="true"><g class="legs"><path d="M62 118L38 160M92 118l14 42" stroke="#2b2a33" stroke-width="12" stroke-linecap="round"/><path d="M26 164h18M98 164h20" stroke="#2b2a33" stroke-width="9" stroke-linecap="round"/></g>${laptop ? `<rect x="26" y="34" width="98" height="70" rx="9" fill="${hue}"/><rect x="34" y="42" width="82" height="54" rx="4" fill="#1b2029"/><path d="M14 104h122l6 16H8z" fill="#dfe3e9"/>` : `<rect x="34" y="14" width="82" height="108" rx="12" fill="${hue}"/><rect x="43" y="26" width="64" height="44" rx="7" fill="#1b2029"/><path d="M48 84h54M48 97h54M48 110h34" stroke="rgba(0,0,0,.3)" stroke-width="6" stroke-linecap="round"/>`}
  <g transform="translate(75 ${laptop ? 68 : 47})"><g class="eyes"><circle cx="-14" cy="-4" r="4.5" fill="#fff"/><circle cx="14" cy="-4" r="4.5" fill="#fff"/></g><path class="mouth" d="M-8 9q8 6 16 0" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/><path class="ouch" d="M-9 12q9-9 18 0" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/></g>
  <path d="M96 82C70 96 40 92 14 96M66 88c-16 8-30 8-44 8" fill="none" stroke="#2b2a33" stroke-width="11" stroke-linecap="round"/>${laptop ? '<g class="sweat" fill="#8fd0f0"><path d="M122 28c-7 9-8 16 0 16s8-7 0-16zM136 48c-6 8-7 13 0 13s7-5 0-13z"/></g>' : ''}</svg>`;
const ROCK = '<svg viewBox="0 0 300 240" aria-hidden="true"><path d="M20 232L6 150 40 70l70-54 96 10 66 64 22 82-20 60z" class="a"/><path d="M40 70l70-54 96 10-34 54-78 14z" class="b"/><path d="M94 94l78-14 34 74-60 60-66-38z" class="c"/><path d="M262 118c26 0 26 34 0 34" fill="none" stroke="#2b2a33" stroke-width="11"/></svg>';
const says = { alone: 'Alone, your laptop sweats, and the job doesn’t move.', pool: 'The pool takes the rope: each worker has its own synced copy of the code.', won: (j) => `${j.name}: ${j.done}. The result is on your laptop, which stayed cool.` };
export const html = `<div class="rtu" data-at="won"><div class="rtu__w"><i class="rtu__line" aria-hidden="true"></i><div class="rtu__m"><div class="rtu__rock"><span aria-hidden="true">${ROCK}</span><b data-job>${JOBS[0].name}</b></div><i class="rtu__rope" aria-hidden="true"></i><i class="rtu__flag" aria-hidden="true"></i>
    <ol><li class="is-me"><span>${puller('#8a94a3', true)}</span><b>Your laptop</b></li>${POOL.map((p, i) => `<li style="--i:${i}"><span>${puller(p.hue)}</span><b>${p.name}</b></li>`).join('')}</ol></div></div>
  <div class="rtu__k"><button type="button"><span>Next job</span></button></div>
  <p class="rw-say ed-reserve"><span aria-live="polite">${says.won(JOBS[0])}</span>${reserveHTML([says.alone, says.pool, ...JOBS.map(says.won)])}</p></div>`;

/** Seconds: alone, running in, pulling, and the cheer. */
const ALONE = 2.6, RUN = 0.8, PULL = 1.6, CHEER = 3;
export function mount(host) {
  const el = host.querySelector('.rtu'), all = el.querySelector('.rtu__m'), folk = [...el.querySelectorAll('li')], job = el.querySelector('[data-job]'), say = el.querySelector('.rw-say span'), go = el.querySelector('.rtu__k button');
  let at = 0, since = 0, called = STILL ? 0 : null, W = 0;
  const begin = (now) => { at = (at + 1) % JOBS.length; since = now; called = null; };
  const scene = timeline({ el, frame(t) {
    W ||= el.clientWidth; if (called === null && t - since > ALONE) called = t;
    const v = STILL ? 60 : called === null ? -1 : t - called, run = ease(v / RUN), pull = ease((v - RUN * 0.8) / PULL), won = v > RUN * 0.8 + PULL, wide = Math.min(230, W * 0.15);
    if (!STILL && v > RUN + PULL + CHEER) { begin(t); return; }
    const state = v < 0 ? 'alone' : won ? 'won' : 'pool'; if (el.dataset.at !== state) el.dataset.at = state; set(job, JOBS[at].name); set(say, state === 'won' ? says.won(JOBS[at]) : says[state]); set(go.firstElementChild, state === 'won' ? 'Next job' : 'Call the pool'); go.disabled = state === 'pool';
    // Alone it slips towards the stone; together the stone comes over the line.
    const slip = v < 0 ? Math.min(1, (t - since) / ALONE) * -26 + Math.sin(t * 22) * 2 : -26 * (1 - pull) + wide * pull + (won ? 0 : Math.sin(t * 13) * 3); all.style.transform = `translateX(${(STILL ? wide : slip).toFixed(1)}px)`;
    folk.forEach((f, i) => { const body = f.firstElementChild, mine = i === 0, here = mine ? 1 : clamp(run * 1.5 - (i - 1) * 0.16), hop = won && !STILL ? Math.abs(Math.sin(t * 7 + i)) * 12 : here < 1 && here > 0 ? Math.abs(Math.sin(t * 20 + i)) * 9 : 0; if (!mine) { f.style.transform = `translateX(${((1 - ease(here)) * Math.max(320, W * 0.4)).toFixed(0)}px)`; f.style.opacity = here > 0 ? 1 : 0; } body.style.transform = `translateY(${(-hop).toFixed(1)}px) rotate(${won ? 0 : (10 + Math.sin(t * 13 + i) * 3).toFixed(1)}deg)`; });
  } });
  go.onclick = () => { if (el.dataset.at === 'won') { if (STILL) { at = (at + 1) % JOBS.length; } else begin(scene.t); } else called = scene.t; scene.redraw(); };
  addEventListener('resize', () => { W = 0; });
}
