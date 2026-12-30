// The sunbed by the pool. You come back with your towel, and somebody else's is on it already. Nobody's towel ends in the water: a second bed is
// put beside the first, both towels lie there with what is on them, and you decide.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { robot, tile } from './parts.js';

const TOWELS = ['#e2537c', '#3f8f8a', '#5b82f2', '#e98a3c', '#8d6bd1', '#2f9e64'];
/** A bed from above: its frame, and a towel up to the chin of whoever sleeps on it. */
const bed = (who, hue, text = '', cls = '') => `<div class="pl-bed ${cls}"><svg viewBox="0 0 130 250" aria-hidden="true"><rect x="6" y="6" width="118" height="238" rx="16" fill="#fff"/><path d="M14 56h102M14 82h102M14 108h102M14 134h102M14 160h102M14 186h102M14 212h102" stroke="#d9d2c4" stroke-width="7"/></svg>${who ? `<i class="pl-who">${who}</i>` : ''}${hue ? `<p class="pl-towel" style="--t:${hue}">${text}</p>` : ''}</div>`;
const parasol = (x, y, a, b) => `<g transform="translate(${x} ${y})"><circle r="74" fill="#000" opacity=".1" cx="10" cy="14"/>${Array.from({ length: 8 }, (_, i) => `<path d="M0 0L${(72 * Math.cos(i * 0.7854)).toFixed(1)} ${(72 * Math.sin(i * 0.7854)).toFixed(1)}A72 72 0 0 1 ${(72 * Math.cos((i + 1) * 0.7854)).toFixed(1)} ${(72 * Math.sin((i + 1) * 0.7854)).toFixed(1)}z" fill="${i % 2 ? a : b}"/>`).join('')}<circle r="6" fill="#fff"/></g>`;
const POOL = `<svg class="pl-bg" viewBox="-1300 0 2600 520" aria-hidden="true"><path d="M-1300 0h2600v104h-2600z" fill="var(--water)"/><path d="M-1300 104h2600v14h-2600z" fill="var(--rim)"/>${Array.from({ length: 14 }, (_, i) => `<path class="pl-wave" d="M${-1280 + i * 190} ${22 + (i % 3) * 28}q14-9 28 0t28 0 28 0" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".55"/>`).join('')}
  <g class="pl-ring" transform="translate(-560 52)"><circle r="40" fill="none" stroke="#fff" stroke-width="22"/><path d="M-40 0A40 40 0 0 1 0-40M40 0A40 40 0 0 1 0 40" fill="none" stroke="#e2537c" stroke-width="22"/></g><g transform="translate(610 54)"><path class="pl-lilo" d="M-92-24h150q22 0 22 24t-22 24H-92q-12 0-12-24t12-24z" fill="#f4b942"/><path d="M-60-24v48M-24-24v48M12-24v48" stroke="#d8952a" stroke-width="4"/></g></svg>`;
const SLEEP = [[-740, robot('codex'), TOWELS[1]], [-590, person(somebody(5)), TOWELS[3]], [-440, robot('antigravity'), TOWELS[2]], [420, person(somebody(11)), TOWELS[4]], [570, robot('claude'), TOWELS[5]], [720, person(somebody(8)), TOWELS[0]], [-890, person(somebody(14)), TOWELS[4]], [870, robot('opencode'), TOWELS[1]], [1020, person(somebody(3)), TOWELS[3]], [-1040, person(somebody(9)), TOWELS[0]]];
const SAYS = { both: '<b>Nobody’s towel is in the pool.</b> Look at both, then choose.', mine: '<b>€19 it is.</b> And you knew about Sam’s €21 when you chose.', theirs: '<b>€21 stays.</b> Nothing was written over it.', copy: '<b>Two beds, two files.</b> The copy has your €19 in it.' };

export const html = `<div class="pl" data-s="both"><div class="pl__s"><div class="pl__w">${POOL}${SLEEP.map(([x, who, hue]) => `<div class="pl__o" style="left:${x - 65}px">${bed(who, hue)}</div>`).join('')}<svg class="pl-sun" viewBox="-1300 0 2600 520" aria-hidden="true">${parasol(-665, 190, '#e2537c', '#fff')}${parasol(645, 190, '#3f8f8a', '#fff')}${parasol(-965, 190, '#f4b942', '#fff')}${parasol(945, 190, '#5b82f2', '#fff')}</svg>
    <div class="pl__a">${bed(person('sam'), '#3f8f8a', '<b>€21</b><small>Sam</small>', 'pl-bed--sam')}</div><div class="pl__b">${bed('', '#f4b942', '<b>€19</b><small>You</small>', 'pl-bed--you')}</div><i class="pl__me">${person('maya', { full: true, arm: 'hold', hold: '<g transform="translate(92 96)"><rect width="52" height="34" rx="5" fill="#f4b942"/><path d="M0 12h52M0 23h52" stroke="#d8952a" stroke-width="3"/></g>' })}</i>
    <div class="pl__n"><p>${tile('x')}<span><b>Sam changed this file.</b> What you typed is kept.</span></p><div><button type="button" data-a="mine" aria-pressed="false">Use €19</button><button type="button" data-a="theirs" aria-pressed="false">Use €21</button><button type="button" data-a="copy" aria-pressed="false">Save mine as a copy</button></div></div></div></div>
  <p class="of-say ed-reserve"><span aria-live="polite">${SAYS.both}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

/** Seconds: you arrive, you see it, the second bed comes, your towel is on it; then what somebody might choose. */
const T = { here: 1.1, bed: 1.35, laid: 2.1, pick: 4.6, end: 7.4 }, PLAY = ['mine', 'copy', 'theirs'];
export function mount(host) {
  const el = host.querySelector('.pl'), $ = (s) => el.querySelector(s), me = $('.pl__me'), a = $('.pl__a'), b = $('.pl__b'), note = $('.pl__n'), text = $('.of-say > span'), buttons = [...el.querySelectorAll('.pl__n button')];
  let since = 0, turn = 0, mode = 'both', hold = 0;
  const to = (m) => { if (m === mode) return; mode = m; el.dataset.s = m; text.innerHTML = SAYS[m]; buttons.forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.a === m))); };
  buttons.forEach((x) => { x.onclick = () => { since = T.pick; hold = 5; to(x.dataset.a); if (STILL) draw(9, 0); }; });
  let away = 0, gone = 0, apart = 0;
  function draw(t, dt) {
    const k = STILL ? 1 : clamp(dt * 8), walk = ease(since / T.here), up = ease((since - T.bed) / (T.laid - T.bed)), swap = since > T.laid;
    away += ((mode === 'theirs' ? 1 : 0) - away) * k; gone += ((mode === 'mine' ? 1 : 0) - gone) * k; apart += ((mode === 'copy' ? 1 : 0) - apart) * k;
    me.style.transform = `translate(${((1 - walk) * 620 + apart * 78).toFixed(1)}px, ${walk < 1 ? (-Math.abs(Math.sin(t * 11)) * 7).toFixed(1) : 0}px)`; me.toggleAttribute('data-empty', swap);
    a.style.transform = `translate(${(-76 * up + 76 * away - apart * 60 - gone * 26).toFixed(1)}px, 0) scale(${(1 - gone * 0.12).toFixed(3)})`; a.style.opacity = 1 - gone * 0.55;
    b.style.transform = `translate(${(76 * up + (1 - up) * 90 - gone * 60 + apart * 60).toFixed(1)}px, ${((1 - up) * 330 + away * 330).toFixed(1)}px)`; b.style.opacity = clamp(up * 3) * (1 - away);
    note.toggleAttribute('data-on', since > T.here + 0.1);
  }
  if (STILL) since = T.pick;
  timeline({ el, frame(t, dt) {
    if (STILL) { draw(9, 0); return; } since += dt; if (since < T.pick) to('both'); else if (mode === 'both') { to(PLAY[turn % 3]); turn += 1; } if (since > T.end + hold) { since = 0; hold = 0; }
    draw(t, dt);
  } });
}
