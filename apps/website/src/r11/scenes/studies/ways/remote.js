// The evening film. Two remote controls on the table: one of them it is. Two hundred and two: the lawn mower starts.
import { STILL, body, hash, move, n, on, pose, says, shadow, ways } from './ways.js';

const H = 610, F = 530, COL = ['#2c2f45', '#3c4052', '#59627a', '#1f2130', '#7d8494', '#c9ced8'];
const remote = (c, k = 0) => `<rect x="-13" y="-38" width="26" height="76" rx="8" fill="${c}"/><circle cy="-25" r="5" fill="#d8443a"/><g fill="#fff" opacity=".75"><circle cx="-5" cy="-8" r="2.600"/><circle cx="5" cy="-8" r="2.600"/><circle cx="-5" cy="2" r="2.600"/><circle cx="5" cy="2" r="2.600"/>${k ? '' : '<circle cx="-5" cy="12" r="2.600"/><circle cx="5" cy="12" r="2.600"/>'}</g>`;
const HEAP = Array.from({ length: 202 }, (_, i) => { const r = hash(i, 1), a = hash(i, 2) - 0.5, y = Math.sqrt(hash(i, 3)) * 168, w = 290 * (1 - (y / 190) ** 1.6) + 20; return [a * 2 * w, -y * 0.96 - 8, r * 360, COL[Math.floor(hash(i, 5) * 6)]]; }).sort((a, b) => b[1] - a[1]);

export const scene = ways({
  name: 'skills', h: H, label: 'What lies on the table', names: ['Two remote controls', 'Two hundred and two'], when: [1.7, 2.2],
  verdicts: [['yes', '88 of 100 took the right ones'], ['no', '53 of 100 took the right ones']],
  lines: ['<b>Two or three good skills.</b> They brought 19 points more, if somebody who knows the job had written them.', '<b>The right one is in there, too.</b> But with 202 to choose from, more than a third of the runs used none at all.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><path d="M-1000 ${F - 40}h2000v${H}h-2000z" fill="var(--floor)"/><g transform="translate(360 ${F - 40})"><path d="M-150-44h300v44h-300z" fill="var(--wood)"/><path d="M-176-262h352v212h-352z" fill="#15161f"/><path class="rm-tv" d="M-164-250h328v188h-328z" fill="#23242f"/><g class="rm-film" opacity="0"><path d="M-164-250h328v188h-328z" fill="#f2a04a"/><circle cx="60" cy="-150" r="40" fill="#ffe08a"/><path d="M-164-118q80-40 164-10t164-16v82h-328z" fill="#7a3f6a"/><path d="M-60-112l10-44 10 44zM-46-112l14-60 14 60z" fill="#3d2040"/></g></g>
    <g transform="translate(-520 110)"><path d="M-90-60h180v200h-180z" fill="var(--frame)"/><path d="M-78-48h156v176h-156z" fill="var(--sky)"/><path d="M-78 66q80-20 156 0v62h-156z" fill="#5fae78"/><g class="rm-mow"><path d="M-26 78h40v20h-40z" fill="#d8443a"/><circle cx="-18" cy="102" r="7" fill="#221c1a"/><circle cx="8" cy="102" r="7" fill="#221c1a"/><path d="M14 80l22-24" stroke="#221c1a" stroke-width="5"/></g></g>
    <g transform="translate(-60 ${F + 34})">${shadow(0, 6, 300)}<path d="M-310-62h620v20h-620z" fill="var(--wood)"/><path d="M-280-42v48M280-42v48" stroke="var(--wood)" stroke-width="18"/></g>${body('claude', -60, F - 6, 'rm-w')}
    <g class="s0" transform="translate(-60 ${F - 40})"><g transform="translate(-60 0) rotate(74)">${remote(COL[0])}</g></g><g class="s1" transform="translate(-60 ${F - 26})">${HEAP.map(([x, y, a, c], i) => `<g transform="translate(${n(x)} ${n(y)}) rotate(${n(a)})">${remote(c, i % 3)}</g>`).join('')}</g><g class="rm-hand">${remote('#3f62d8')}</g>`,
  words: `${says('That was the lawn mower.', -440, 300, 'wy-q rm-q0')}${says('Not this one either …', -10, 226, 'wy-q rm-q1')}`,
  refs: (g) => ({ who: g('.rm-w')[0], held: g('.rm-hand')[0], film: g('.rm-film')[0], mower: g('.rm-mow')[0], q: [0, 1].map((i) => g(`.rm-q${i}`)[0]) }),
  frame({ t, at, since, who, held, film, mower, q }) {
    const go = at === 0 && since > 1, x = -60, dig = at === 1 && !STILL, a = dig ? Math.sin(t * 7) : 0, hand = at === 0 ? (since > 0.4 ? [88, -140] : [50, -70]) : [52 + a * 26, -176 - Math.abs(a) * 24]; move(who, `translate(${x} ${F - (at ? 80 : 6)})`); pose(who, at ? [-54 - a * 24, -96 + a * 20] : [-46, -40], hand);
    move(held, `translate(${n(x + hand[0] + 6)} ${n(F - (at ? 80 : 6) + hand[1] - 22)}) rotate(${at ? n(20 + a * 18) : 64}) scale(${at ? 0.9 : 1})`); film.setAttribute('opacity', go ? 1 : 0); const mow = at === 1 && since > 1.1; move(mower, `translate(${n(mow && !STILL ? Math.sin(t * 1.6) * 44 : 0)} ${n(mow && !STILL ? Math.sin(t * 40) * 1.5 : 0)})`);
    on(q[0], 'data-on', at === 1 && since > 1.2); on(q[1], 'data-on', at === 1 && !STILL && since > 2.7);
  },
});
