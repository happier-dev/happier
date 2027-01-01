// Two scarecrows for the same field. One agent built the left one, a whole team the right one. Look for the difference: it has one more button. The bill hasn't.
import { STILL, body, move, n, on, pose, says, shadow, ways } from './ways.js';

const H = 610, F = 530;
const crow = '<path d="M-60 6l-34-10 30-10zM-66-4q26-34 66-26 24-22 46-4l22 8-20 6q-8 30-52 34-40 2-62-18z" fill="#23222b"/><path class="sc-wing" d="M-30-14q-6-52-54-62 14 44 30 66z" fill="#3b3a48"/><circle cx="32" cy="-26" r="4" fill="#fff"/><path d="M44-28l26 7-24 7z" fill="#f2b632"/>';
const doll = (buttons) => `${shadow(0, 4, 60)}<path d="M-7 0h14v-250h-14z" fill="#8a5a34"/><path d="M-138-214h276v14h-276z" fill="#8a5a34"/><path d="M-132-220l62-10h140l62 10v34l-66-4v110h-132v-110l-66 4z" fill="#c9573f"/><path d="M-132-186l-22 8 20 4-16 10 24-2M132-186l22 8-20 4 16 10-24-2M-66-76l-8 26 16-10 6 18 12-14 12 18 10-18 14 16 8-20 16 8-8-24z" fill="#f0c95a"/><circle cy="-262" r="38" fill="#f3dcae"/><path d="M-12-268v7M12-268v7" stroke="#3a2a20" stroke-width="7" stroke-linecap="round"/><path d="M-16-246q16 12 32 0" fill="none" stroke="#3a2a20" stroke-width="4" stroke-dasharray="6 4"/><path d="M-62-288h124v12h-124z" fill="#5b4a8a"/><path d="M-36-336h72v50h-72z" fill="#6d5aa3"/><path d="M-36-300h72v10h-72z" fill="#f2b632"/>${Array.from({ length: buttons }, (_, i) => `<circle cy="${-204 + i * 30}" r="8.500" fill="#fff6e6"/><path d="M-3-${204 - i * 30}h6" stroke="#3a2a20" stroke-width="2.500"/>`).join('')}`;
const tag = (price) => `<path d="M0 0l20 16" stroke="#8a5a34" stroke-width="3"/><path d="M14 8l112-2q8 0 8 8v34q0 8-8 8l-112-2-16-22z" fill="#fffaf0"/><circle cx="16" cy="32" r="5" fill="#8a5a34"/><text x="78" y="41" style="font-size:25px">${price}</text>`;

export const scene = ways({
  name: 'cost', h: H, label: 'Who built it', names: ['One agent', 'An agent with helpers'], when: 1.1, len: 4.8,
  verdicts: [['yes', 'Does the job for $5.69'], ['same', 'One more button, for $18.32']],
  lines: ['<b>76.2% of the tests passed.</b> It took 39 minutes.', '<b>77.4% of the tests passed.</b> It took 40 minutes, and cost three times as much. On some jobs that’s worth it. On this one?'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--sky)"/><circle cx="-420" cy="130" r="48" fill="var(--sun)"/><path d="M-1000 350q260-70 560-30t620-20 820 40v${H}h-2000z" fill="var(--hill)"/><path d="M-1000 400h2000v${H}h-2000z" fill="var(--field)"/>${Array.from({ length: 46 }, (_, i) => `<path class="sc-g" d="M${-1000 + i * 44} 420v-66m0 20q-14-6-12-20 12 4 12 20 0-16 12-20 2 14-12 20" fill="var(--ear)" stroke="var(--ear)" stroke-width="5"/>`).join('')}
    <g class="sc-a"><g transform="translate(-250 ${F})">${doll(3)}</g><g transform="translate(-112 ${F - 190})">${tag('$5.69')}</g>${body('kimi', -470, F + 20, 'sc-w')}</g>
    <g class="sc-b"><g transform="translate(190 ${F})">${doll(4)}</g><g transform="translate(328 ${F - 190})">${tag('$18.32')}</g>${body('claude', 360, F + 26, 'sc-w', 0.86)}${body('codex', 440, F + 10, 'sc-w', 0.8)}${body('gemini', 520, F + 30, 'sc-w', 0.86)}${body('copilot', 600, F + 12, 'sc-w', 0.8)}</g><g class="sc-crow">${crow}</g>`,
  words: says('Spot the difference.', 372, 318, 'wy-q sc-q'),
  refs: (g) => ({ who: g('.sc-w'), one: g('.sc-a')[0], team: g('.sc-b')[0], bird: g('.sc-crow')[0], q: g('.sc-q')[0] }),
  frame({ t, at, since, who, one, team, bird, q }) {
    one.style.opacity = at === 0 ? 1 : 0.42; team.style.opacity = at === 1 ? 1 : 0.42; on(q, 'data-on', at === 1 && since > 0.5);
    who.forEach((w, i) => { const mine = (i === 0) === (at === 0), wave = mine && !STILL ? Math.sin(t * 7 + i) * 14 : 0; pose(w, [-46, -30], mine ? [56, -150 + wave] : [46, -30]); });
    const u = (t * 0.16) % 1, a = u * Math.PI * 2; move(bird, `translate(${n(STILL ? 40 : Math.cos(a) * 330)} ${n(STILL ? 120 : 128 + Math.sin(a * 2) * 34)}) scale(${!STILL && Math.sin(a) > 0 ? -1 : 1} ${n(STILL ? 1 : 0.8 + Math.abs(Math.sin(t * 9)) * 0.3)})`);
  },
});
