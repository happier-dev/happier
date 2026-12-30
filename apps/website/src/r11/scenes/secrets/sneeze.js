// Agents with a cold. Every so often one has to sneeze, and a key flies out with it. Happier holds a tissue in front: what arrives in the
// sentence is [redacted]. The four sentences are the four places it does that in: text, tool output, runs and voice.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, timeline } from '../scene.js';
import { attr, pose, robot, tell } from './parts.js';

const OUT = '<mark>[redacted]</mark>';
const SICK = [
  { id: 'claude', place: 'In text', line: ['I signed in with ', ' again.'] }, { id: 'codex', place: 'In tool output', line: ['STRIPE_KEY=', ''], code: true },
  { id: 'antigravity', place: 'In a run', line: ['Step 3 used ', ' to sign in.'] }, { id: 'opencode', place: 'In voice', line: ['“The key is ', '.”'] },
];
const RED = '<circle class="sn__r" cx="60" cy="63" r="8.500" fill="#ef6a5b"/>'.replace('8.500', '8.5');
const TISSUE = '<svg class="sn__t" viewBox="0 0 120 110" aria-hidden="true"><path d="M8 18C30 4 46 22 64 12c16-9 36-4 50 6-10 20 2 40-6 62-14 18-34 6-50 20C40 108 22 96 10 84 18 62-2 40 8 18z" fill="#fff"/><path d="M22 30c20 12 30 4 46 14M18 62c18-6 34 10 54 0M44 88c10-14 30-10 44-22" fill="none" stroke="#cfd8e2" stroke-width="4" stroke-linecap="round"/></svg>';
const LETTERS = '••••••••••';
/** Seconds: the tickle, the sneeze, the letters caught, and the next agent. */
const T = { tickle: 0.7, sneeze: 1.35, caught: 1.95, next: 3.6 };
const text = (s, mid) => `${s.line[0]}${mid}${s.line[1]}`;

export const html = `<div class="sn"><ul>${SICK.map((s, i) => `<li data-s="${i ? 'done' : 'sneeze'}"><p class="sn__b${s.code ? ' sn__b--c' : ''} ed-reserve"><span>${text(s, OUT)}</span>${reserveHTML([text(s, OUT)])}</p><button type="button" aria-label="Make ${s.place.toLowerCase()} sneeze"><span class="sn__a">${robot(s.id, { arms: ['down', 'wave'], face: RED })}<i class="sn__h">${i ? '' : 'Achoo!'}</i><i class="sn__l" aria-hidden="true">${[...LETTERS].map((c) => `<u>${c}</u>`).join('')}</i>${TISSUE}</span><b>${s.place}</b></button></li>`).join('')}</ul></div>
  <div class="sx-f"><p>A value echoed by accident is blanked out <b>before it is stored.</b></p></div>`;

export function mount(host) {
  const el = host.querySelector('.sn'), sick = [...el.querySelectorAll('li')].map((li, i) => ({ li, s: SICK[i], bot: li.querySelector('.rb'), says: li.querySelector('.sn__b span'), noise: li.querySelector('.sn__h'), letters: [...li.querySelectorAll('u')], tissue: li.querySelector('.sn__t') }));
  let at = 0, start = 0, now = 0; const dots = '<s>…</s>';
  /** Without movement: the moment after the sneeze. */
  const caught = () => sick.forEach((x, i) => { attr(x.li, 'data-s', i === at ? 'sneeze' : 'done'); tell(x.noise, i === at ? 'Achoo!' : ''); x.tissue.style.opacity = i === at ? 1 : 0; pose(x.bot, 'down', i === at ? 'shut' : 'open'); });
  sick.forEach((x, i) => { x.li.querySelector('button').onclick = () => { at = i; start = now; if (STILL) caught(); }; });
  if (STILL) { caught(); return; }
  timeline({ el, frame(t) {
    now = t; if (t - start > T.next) { at = (at + 1) % sick.length; start = t; } const u = t - start;
    sick.forEach((x, i) => {
      const on = i === at, tickle = on && u < T.sneeze, blow = on && u >= T.sneeze && u < T.caught;
      attr(x.li, 'data-s', !on ? 'done' : tickle ? 'tickle' : blow ? 'sneeze' : 'caught'); pose(x.bot, tickle && u > 0.2 ? 'wave' : 'down', !on ? 'open' : tickle || blow ? 'shut' : 'glad');
      tell(x.says, on && u < T.caught ? text(x.s, dots) : text(x.s, OUT)); tell(x.noise, on ? (u < 0.25 ? '' : u < T.tickle ? 'Ah…' : u < T.sneeze ? 'Ah… ah…' : u < 2.7 ? 'Achoo!' : '') : '');
      const back = tickle ? ease(u / T.sneeze) * -11 : blow ? 15 * (1 - ease((u - T.sneeze - 0.12) / 0.45)) : 0; x.bot.style.transform = `rotate(${(-back).toFixed(1)}deg)`;
      x.letters.forEach((l, k) => { const q = on ? clamp((u - T.sneeze - k * 0.022) / 0.34) : 0; l.style.opacity = q > 0 && q < 1 ? 1 : 0; if (q > 0 && q < 1) l.style.transform = `translate(${(-q * (86 + hash(k, 2) * 22)).toFixed(1)}px, ${((hash(k, 5) - 0.5) * 70 * Math.sin(q * 2.6) + q * 8).toFixed(1)}px) rotate(${(q * 200).toFixed(0)}deg)`; });
      const came = on ? ease((u - T.sneeze + 0.5) / 0.35) * (1 - ease((u - 3) / 0.4)) : 0, hit = on ? clamp((u - T.sneeze - 0.3) / 0.35) : 0; x.tissue.style.opacity = came; x.tissue.style.transform = `translate(${(-(1 - came) * 60 - Math.sin(hit * Math.PI) * 12).toFixed(1)}px, ${((1 - came) * 46).toFixed(1)}px) scale(${(1 + Math.sin(hit * Math.PI) * 0.12).toFixed(3)})`;
    });
  } });
}
