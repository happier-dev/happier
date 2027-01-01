// The queue at the till. He changes to the other one, because it looks faster. It feels faster, too. Then the one who stood behind him walks out with the shopping.
import { STILL, body, clamp, ease, move, n, on, pose, says, ways } from './ways.js';

const H = 620, F = 540, CART = '<path d="M-58-92h20l16 66h74" fill="none" stroke="#8a94a8" stroke-width="7" stroke-linejoin="round"/><path d="M-32-84h100l-14 48h-76z" fill="var(--cart)"/><path d="M-22-112h24v28h-24z" fill="#e0a02c"/><path d="M6-122q14-8 26 0v38h-26z" fill="#5aa889"/><circle cx="48" cy="-94" r="13" fill="#d8443a"/><circle cx="-14" cy="-8" r="9" fill="#2c2f45"/><circle cx="44" cy="-8" r="9" fill="#2c2f45"/>';
const till = (x, c) => `<g transform="translate(${x} ${F + 20})"><path d="M-120-96h240v96h-240z" fill="${c}"/><path d="M-128-108h256v16h-256z" fill="#2c2f45"/><path d="M58-166h56v44h-56z" fill="#2c2f45"/><path d="M64-160h44v30h-44z" fill="#9fe0c0"/><path d="M82-122h8v16h-8z" fill="#2c2f45"/></g>`;
const LANES = [[-330, 0], [170, 0]];

export const scene = ways({
  name: 'faster', h: H, label: 'How it went', names: ['How it felt', 'How it was'], when: [1.5, 2.4], len: 6,
  verdicts: [['ask', 'Feels 20% faster'], ['no', 'Took 19% longer']],
  lines: ['<b>“Good thing I changed!”</b> Something is always moving, so it feels quick. Asked afterwards, they were sure it had helped.', '<b>He would have been out by now.</b> Sixteen people, 246 tasks. Newer data look better, but they aren’t certain. So measure, and don’t go by the feeling.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/>${[90, 210, 330].map((y, r) => `<path d="M-1000 ${y + 66}h2000v12h-2000z" fill="var(--shelf)"/>${Array.from({ length: 44 }, (_, i) => `<path d="M${-990 + i * 46} ${y + 66}v-${34 + ((i * 7 + r * 5) % 5) * 6}h${26 + ((i * 3) % 3) * 5}v${34 + ((i * 7 + r * 5) % 5) * 6}z" fill="${['#d8443a', '#e0a02c', '#5aa889', '#3f7d9a', '#8f7ae6', '#f3ead8'][(i * 5 + r * 2) % 6]}" opacity=".62"/>`).join('')}`).join('')}<path d="M-1000 ${F - 70}h2000v${H}h-2000z" fill="var(--floor)"/>
    ${till(-420, '#d9776b')}${body('ana', -470, F - 46, 'qu-t')}${till(90, '#5a8fb8')}${body('ben', 40, F - 46, 'qu-t')}
    <g class="qu-other">${body('priya', 0, F + 34)}<g transform="translate(-84 ${F + 34})" class="qu-oc">${CART}</g></g><g class="qu-front">${body('sam', 0, F + 34)}<g transform="translate(-84 ${F + 34})">${CART}</g></g><g class="qu-me">${body('jonas', 0, F + 40, 'qu-j')}<g transform="translate(-84 ${F + 40})">${CART}</g></g>`,
  words: `${says('Good thing I changed!', 450, 236, 'wy-q ac-r qu-q0')}${says('Just a second, I’ve got coupons.', 316, 252, 'wy-q qu-q1')}${says('Bye!', -560, 250, 'wy-q qu-q2')}`,
  refs: (g) => ({ me: g('.qu-me')[0], jonas: g('.qu-j')[0], other: g('.qu-other')[0], front: g('.qu-front')[0], tills: g('.qu-t'), q: [0, 1, 2].map((i) => g(`.qu-q${i}`)[0]) }),
  frame({ t, at, since, me, jonas, other, front, tills, q }) {
    const hop = at ? 1 : ease((since - 0.25) / 0.8), away = at ? ease((since - 0.5) / 1.6) : 0, walk = !STILL && hop > 0 && hop < 1 ? Math.abs(Math.sin(t * 13)) * 12 : 0;
    move(me, `translate(${n(-60 + hop * 560)} ${n(-walk)})`); move(other, `translate(${n(-130 - away * 560)} ${n(!STILL && away > 0 && away < 1 ? -Math.abs(Math.sin(t * 11)) * 9 : 0)})`); move(front, 'translate(318 0)');
    pose(jonas, [-58, -96], at === 0 && since > 1 ? [54, -196 + (STILL ? 0 : Math.sin(t * 8) * 10)] : [-30, -96]); tills.forEach((b, i) => { const a = STILL || (i === 1 && at) ? 0 : Math.sin(t * 9 + i) * 22; pose(b, [-46 + a, -104], [46 + a * 0.6, -104]); });
    on(q[0], 'data-on', at === 0 && since > 1.1); on(q[1], 'data-on', at === 1 && since > 0.3); on(q[2], 'data-on', at === 1 && since > 1.2 && since < 3.6 && !STILL);
  },
});
