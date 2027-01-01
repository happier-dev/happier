// Rain, and three black umbrellas in the stand. One is yours, one is broken, one is a child's. Whoever picks by looking is often wrong. With a ribbon on it, never.
import { STILL, body, clamp, hash, move, n, on, outExpo, pose, says, ways } from './ways.js';

const H = 620, F = 540, X = [-62, 0, 62];
const closed = '<path d="M-5-150h10v150h-10z" fill="#2c2d38"/><path d="M-14-128l9-20h10l9 20-7 118h-14z" fill="#3a3c4a"/><path d="M-4-150q0-26 16-26t14 18" fill="none" stroke="#9a6a3c" stroke-width="8" stroke-linecap="round"/>';
const good = '<path d="M-4-10h8v128h-8z" fill="#2c2d38"/><path d="M-190 0q6-130 190-138 184 8 190 138-26-26-62-6-34-26-64-2-32-26-64 0-30-24-64 2-36-20-62 6z" fill="#3a3c4a"/><path d="M0-138q-60 50-64 136M0-138q60 50 64 136" fill="none" stroke="#565a70" stroke-width="4"/>';
const bad = '<path d="M-4-10h8v128h-8z" fill="#2c2d38"/><path d="M-120-34q20-76 120-90 78 4 104 40l-44 14 30 34q-60-34-108-14-38-20-102 16z" fill="#3a3c4a"/><path d="M0-122l118 60M0-122l94 108M0-122l-126 74" stroke="#8a94a8" stroke-width="4"/>';

export const scene = ways({
  name: 'attempts', h: H, label: 'How the right one is found', names: ['Somebody picks', 'It has a ribbon'], when: [1.9, 1.7],
  verdicts: [['no', 'Picked the wrong one'], ['yes', 'The right one']],
  lines: ['<b>The right one was there.</b> But the model that had to choose was no better than a single try, at 3.5 times the price.', '<b>A mark that can’t be wrong.</b> For code that’s a test that has to pass, or your own eyes. Then several tries are worth it.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><path d="M-1000 ${F - 40}h2000v${H}h-2000z" fill="var(--street)"/><path d="M-560 90h400v${F - 130}h-400z" fill="var(--door)"/><path d="M-536 114h170v230h-170zM-356 114h172v230h-172z" fill="var(--light)"/><path d="M-620 60h520l-26 62q-32 26-64 0-32 26-64 0-32 26-65 0-32 26-64 0-32 26-65 0-32 26-64 0-30 24-62 0z" fill="#d8443a"/><path d="M-546 60h65v72q-32 20-64-10zM-417 60h65v66q-32 20-65 0zM-288 60h65v66q-32 20-65 0z" fill="#fff6e6"/>
    <g transform="translate(-40 ${F + 8})">${X.map((x, i) => `<g class="um-s" transform="translate(${x} -34) rotate(${(i - 1) * 6})">${closed}${i === 2 ? '<g class="s1"><path d="M-16-92h32v10h-32zM8-84l22 24-10 4-16-22z" fill="#ffd34d"/></g>' : ''}</g>`).join('')}<path d="M-104-82h208l-16 86h-176z" fill="var(--pot)"/><path d="M-112-92h224v16h-224z" fill="var(--pot-2)"/></g>
    ${body('maya', 290, F + 18, 'um-w')}<g class="um-o"><g class="um-bad">${bad}</g><g class="um-good">${good}</g></g><g class="um-r" stroke="var(--rain)" stroke-width="4" stroke-linecap="round">${Array.from({ length: 70 }, () => '<path d="M0 0l-8 26"/>').join('')}</g>`,
  words: `${says('This one … I think.', 262, 268, 'wy-q ac-r um-q0')}${says('That’s not mine.', 352, 300, 'wy-q um-q1')}`,
  refs: (g) => ({ who: g('.um-w')[0], open: g('.um-o')[0], good: g('.um-good')[0], bad: g('.um-bad')[0], stand: g('.um-s'), rain: [...g('.um-r')[0].children], q: [0, 1].map((i) => g(`.um-q${i}`)[0]) }),
  frame({ t, at, since, who, open, good, bad, stand, rain, q }) {
    const took = clamp((since - 0.5) / 0.35), up = outExpo((since - 1.05) / 0.5), pick = at ? 2 : 0; stand.forEach((s, i) => { s.style.opacity = i === pick && took > 0.4 ? 0 : 1; }); good.style.opacity = at ? 1 : 0; bad.style.opacity = at ? 0 : 1;
    const hx = -58 + up * 54, hy = -98 - up * 62; pose(who, [n(hx) * 1, hy], [40 - up * 30, -78 - up * 62]); move(open, `translate(${n(290 + hx + 4)} ${n(F + 18 + hy - 104)}) scale(${n((0.1 + up * 0.9) * 100) / 100} ${n((0.3 + up * 0.7) * 100) / 100})`); open.style.opacity = up > 0.02 ? 1 : 0;
    rain.forEach((r, i) => { const x = -1000 + hash(i) * 2000, u = STILL ? hash(i, 2) : (t * (0.9 + hash(i, 3) * 0.3) + hash(i, 2)) % 1, y = u * H, dry = at === 1 && up > 0.6 && Math.abs(x - u * 40 - 290) < 180 && y > 290; r.setAttribute('transform', `translate(${n(x - u * 40)} ${n(y - 20)})`); r.setAttribute('opacity', dry ? 0 : 0.75); });
    on(q[0], 'data-on', at === 0 && since > 0.1 && since < 1.2 && !STILL); on(q[1], 'data-on', at === 0 && since > 1.7);
  },
});
