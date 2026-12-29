// A high five left hanging. Everybody holds up a hand, somebody runs along and claps them all but one. The sun goes down and comes up again, and
// Maya still stands there with her arm in the air, until a bird builds its nest on it. That is a message without an answer. Press, and she gets it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { robot } from '../always-on/parts.js';
import { person } from '../teams/people.js';
import { BELL } from './count.js';

const LINE = ['sam', 'ana', 'ben', 'maya', 'priya', 'jonas'], MAYA = 3, RUN = 2.6, NIGHT = RUN + 0.5, DAWN = NIGHT + 2.6, LEN = 13;
const ASK = ['Can I change the size?', 'It arrived. Thank you!', 'Do you deliver on Friday?', 'Can I still change the address?', 'Is the blue one back?', 'Two of them, please.'];
const SAYS = ['Five answers in one go. One message slipped through.', '<b>One message has waited for a day.</b> It didn’t need another one to come in: the time was up, so you were told.', '<b>Clap.</b> Maya has her answer, and it’s quiet again.'];
const NEST = '<svg class="hf__nest" viewBox="0 0 110 90" aria-hidden="true"><path d="M14 56h82c-2 24-18 32-41 32S16 80 14 56z" fill="#7a5230"/><path d="M8 58l94-6M12 68l86-10M18 78l74-8" stroke="#a8753f" stroke-width="4" stroke-linecap="round"/><g class="hf__bird"><path d="M28 54c0-24 16-32 32-32 20 0 28 14 28 32z" fill="#d8574b"/><circle cx="72" cy="22" r="15" fill="#d8574b"/><path d="M85 19l14 5-14 5z" fill="#f2b632"/><circle cx="76" cy="19" r="3" fill="#1d1a1c"/><path d="M36 46q12 10 24 0" fill="none" stroke="#a83c32" stroke-width="4" stroke-linecap="round"/></g></svg>';
const WEB = '<svg class="hf__web" viewBox="0 0 80 80" aria-hidden="true"><path d="M78 2L4 10M78 2L14 40M78 2L40 70M78 2L72 78M52 5q-2 14 6 16t12 14M30 8q-2 22 14 28t26 20M8 10q-2 34 26 46t38 14" fill="none" stroke="currentColor" stroke-width="1.600"/></svg>';
/** The runner's raised arm reaches as high as theirs. It comes from the right, so its hand meets the hand they hold up. */
const REACH = '<path d="M27 74Q8 62 9 26" fill="none" stroke="#e5794e" stroke-width="9" stroke-linecap="round"/><circle cx="9" cy="22" r="7" fill="#2c2f45"/>';
const STAR = '<svg class="hf__clap" viewBox="0 0 100 100" aria-hidden="true"><path d="M50 2l9 27 24-15-12 26 27 8-27 9 14 25-26-13-7 28-10-27-24 15 12-27L2 49l28-8-14-26 26 14z" fill="#ffb524"/></svg>';

export const html = `<div class="hf" data-s="wait"><div class="hf__sky" aria-hidden="true"><i class="hf__sun"></i><i class="hf__moon"></i>${Array.from({ length: 40 }, (_, i) => `<i class="hf__st" style="left:${(hash(i, 1) * 100).toFixed(1)}%;top:${(hash(i, 2) * 62).toFixed(1)}%"></i>`).join('')}</div>
  <div class="hf__row" aria-hidden="true">${LINE.map((who, i) => `<div class="hf__p" data-i="${i}"${i === MAYA ? ' data-up' : ''}><span class="hf__b">${ASK[i]}</span><i class="hf__a">${person(who, { full: true, arm: 'up' })}</i><i class="hf__c">${person(who, { full: true })}</i>${i === MAYA ? `${WEB}${NEST}<span class="hf__note">${BELL}<span>No answer since yesterday, 09:12</span></span>` : ''}${STAR}</div>`).join('')}<i class="hf__r">${robot('claude', { arm: '' }).replace(/<\/svg>$/, `${REACH}</svg>`)}</i></div><i class="hf__grass" aria-hidden="true"></i><i class="hf__dim" aria-hidden="true"></i>
  <div class="hf__k"><button type="button" class="go">High five her</button></div>
  <p class="tw-s ed-reserve"><span aria-live="polite">${SAYS[1]}</span>${reserveHTML(SAYS)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.hf'), row = el.querySelector('.hf__row'), folk = [...el.querySelectorAll('.hf__p')], runner = el.querySelector('.hf__r'), sun = el.querySelector('.hf__sun'), moon = el.querySelector('.hf__moon'), go = el.querySelector('.go'), says = el.querySelector('.tw-s > span');
  let from = 0, clap = -1, said = -1;
  const say = (i) => { if (said !== i) { said = i; says.innerHTML = SAYS[i]; } };
  const scene = timeline({ el, still: LEN - 1, frame(now) {
    if (!STILL && now - from > LEN && (clap < 0 || now - clap > 4)) { from = now; clap = -1; }
    const t = STILL ? DAWN + 2 : now - from, W = row.offsetWidth, d = clap < 0 ? -1 : STILL ? 9 : now - clap, run = clamp((t - 0.25) / (RUN - 0.25)), spot = folk.map((p) => p.offsetLeft + p.offsetWidth * 0.89);
    const x = d >= 0 ? lerp(W + 40, spot[MAYA], ease(d / 0.55)) : lerp(W + 40, -200, run);
    runner.style.transform = `translate(${x.toFixed(1)}px, ${(-Math.abs(Math.sin((d >= 0 ? d : t) * 13)) * 16 * (d > 0.55 ? 0 : 1)).toFixed(1)}px)`; 
    folk.forEach((p, i) => { const done = i === MAYA ? d > 0.55 : x < spot[i] || t > RUN || d >= 0, since = i === MAYA ? d - 0.55 : t - 0.25 - ((W + 40 - spot[i]) / (W + 240)) * (RUN - 0.25); p.toggleAttribute('data-up', !done); p.toggleAttribute('data-clap', since > 0 && since < 0.5); });
    // Night comes, and morning.
    const night = clamp((t - NIGHT) / 0.7) * (1 - clamp((t - DAWN + 0.4) / 0.8)), sink = t < NIGHT + 0.7 ? ease((t - NIGHT + 0.6) / 1.2) : 1 - ease((t - DAWN + 0.6) / 1.1); el.style.setProperty('--night', night.toFixed(2)); sun.style.transform = `translateY(${(sink * 420).toFixed(1)}px)`; moon.style.transform = `translate(${(clamp((t - NIGHT) / (DAWN - NIGHT)) * W * 0.5).toFixed(1)}px, ${(420 - Math.sin(clamp((t - NIGHT) / (DAWN - NIGHT)) * Math.PI) * 420).toFixed(1)}px)`;
    const waits = t > DAWN && d < 0; el.dataset.s = d >= 0.55 ? 'done' : waits ? 'wait' : t > NIGHT + 0.8 ? 'night' : 'day'; say(d >= 0.55 ? 2 : t > DAWN ? 1 : 0);
  } });
  go.onclick = () => { if (clap >= 0 && scene.t - clap < 1) return; if (scene.t - from < DAWN && !STILL) from = scene.t - DAWN - 0.1; clap = scene.t; scene.redraw(); };
}
