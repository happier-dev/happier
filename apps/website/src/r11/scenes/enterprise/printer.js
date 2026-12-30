// The office printer. Only Jonas knows how to treat it, and Jonas is on a lilo in the sea. Everybody tries something. Then they ask the Bot he
// has taught: hold the flap, a pat on the left, and somebody has to hum. It works, and nobody knows why.
import { STILL, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, robot, say, tell, walker } from './parts.js';

const SAYS = ['<b>Everybody has an idea. Nobody has Jonas.</b>', '<b>He taught it once.</b> The Bot tells everybody, also while he is in the sea.'];
const PRINTER = `<svg class="en-pr__x" viewBox="0 0 320 260" aria-hidden="true"><path d="M70 60L92 8h136l22 52z" fill="#fff"/><path d="M106 22h108M100 36h120" stroke="#d3d7e0" stroke-width="4"/><g class="en-pr__flap"><path d="M40 62h240l-14-26H54z" fill="#8b93a7"/></g><rect x="20" y="60" width="280" height="150" rx="18" fill="#e6e8ee"/><rect x="20" y="60" width="280" height="42" rx="16" fill="#cfd3dd"/><rect x="44" y="120" width="232" height="26" rx="6" fill="#23252d"/><rect x="206" y="70" width="74" height="24" rx="6" fill="#23252d"/><g class="en-pr__bad"><path d="M222 88l9-15 9 15z" fill="#ffb347"/><circle cx="262" cy="82" r="6" fill="#ff5f4c"/></g><g class="en-pr__ok"><path d="M222 82l6 6 11-12" fill="none" stroke="#5fd08a" stroke-width="4"/><circle cx="262" cy="82" r="6" fill="#5fd08a"/></g><rect x="44" y="160" width="232" height="38" rx="8" fill="#d6dae3"/><path d="M130 178h60" stroke="#a7aebd" stroke-width="7" stroke-linecap="round"/><path d="M40 210h26v44H40zM254 210h26v44h-26z" fill="#8b93a7"/>
  <g transform="rotate(-5 90 176)"><path d="M52 150h92v52H52z" fill="#ffe27a"/><text x="98" y="173" text-anchor="middle" font-size="17" font-weight="500" fill="#4a3d12">Broken? Ask</text><text x="98" y="193" text-anchor="middle" font-size="17" font-weight="500" fill="#4a3d12">Jonas.</text></g></svg>`;
const CARD = `<div class="en-pr__c"><svg viewBox="0 0 230 150" aria-hidden="true"><path d="M0 0h230v150H0z" fill="#9fd8ea"/><circle cx="188" cy="30" r="17" fill="#ffd94d"/><path d="M0 66h230v84H0z" fill="#3d9fc0"/><path d="M0 84q14-8 28 0t28 0 28 0 28 0 28 0 28 0 28 0 28 0M0 128q14-8 28 0t28 0 28 0 28 0 28 0 28 0 28 0 28 0" fill="none" stroke="#7cc6dc" stroke-width="4"/></svg><i class="en-pr__j">${person('jonas')}</i><svg class="en-pr__li" viewBox="0 0 120 34" aria-hidden="true"><rect y="6" width="120" height="24" rx="12" fill="#ef6f8a"/><path d="M22 6v24M44 6v24M66 6v24M88 6v24" stroke="#fff" stroke-width="5"/></svg><p>Hello from the sea! Everything all right with the printer?</p></div>`;
const both = (id, arm) => person(id, { full: true, arm });
/** [who, where, what they try, what the Bot has them do] */
const CREW = [[both('ben', 'up'), -258, 'Off and on again?', 'Flap. Held.'], [both('ana', 'hold'), -172, 'I said please.', '♪ Hmm, hmm ♪'], [both('maya', 'hold'), 172, 'More paper?', 'Pat, pat.'], [both('sam', 'up'), 262, 'Kick it!', 'It likes me!']];
const page = '<svg viewBox="0 0 60 78"><path d="M0 0h60v78H0z" fill="#fff"/><path d="M9 14h42M9 25h42M9 36h30" stroke="#c4c9d4" stroke-width="4"/><path d="M9 48h42v20H9z" fill="#f2c46a"/></svg>', ball = '<svg viewBox="0 0 60 60"><path d="M10 14l18-10 20 8 8 20-10 20-24 4L4 38z" fill="#fff"/><path d="M10 14l20 14 18-16M30 28l-4 28M30 28l26 4" stroke="#c4c9d4" stroke-width="3" fill="none"/></svg>';

export const html = `<div class="en en-pr" data-way="0"><div class="en-stage" style="--h:408"><div class="en-world"><i class="en-pr__w" aria-hidden="true"></i><i class="en-pr__f" aria-hidden="true"></i>${CARD}
  <i class="en-pr__a" style="left:-420px" aria-hidden="true">${walker('codex')}</i><i class="en-pr__a" style="left:366px" aria-hidden="true">${walker('antigravity')}</i>${PRINTER}<i class="en-pr__o" aria-hidden="true">${Array.from({ length: 7 }, (_, i) => `<i style="--i:${i}">${ball}${page}</i>`).join('')}</i>
  <ul>${CREW.map(([svg, x, tries, does], i) => `<li style="left:${x}px;--i:${i}">${svg}<p class="en-bub"><span>${tries}</span><span>${does}</span></p></li>`).join('')}</ul>
  <div class="en-pr__b"><i aria-hidden="true">${robot('claude', { up: true })}</i><p class="en-bub">Hold the flap. A pat on the left. And somebody has to hum.</p></div></div></div>
  ${keys('Who do you ask?', ['Ask around', 'Ask the Bot'])}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-pr'), modes = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span'), crew = [...el.querySelectorAll('ul > li')]; let way = 0, since = -0.3, now = 0, held = false;
  const be = (w) => { way = w; since = now; el.dataset.way = w; press(modes, w); tell(told, SAYS[w]); };
  const scene = timeline({ el, frame(t) {
    now = t; const u = t - since; if (!STILL && !held && u > (way ? 6.5 : 4.2)) be(1 - way);
    // Asking around: one after the other says what comes to mind. With the Bot they all do their part at once.
    const talks = STILL ? 0 : Math.floor(t / 1.05) % CREW.length; crew.forEach((li, i) => li.toggleAttribute('data-says', way ? STILL || u > 1.1 + i * 0.35 : i === talks));
  } });
  modes.forEach((b, i) => { b.onclick = () => { held = true; be(i); scene.redraw(); }; });
}
