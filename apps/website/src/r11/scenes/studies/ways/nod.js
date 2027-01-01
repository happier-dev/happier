// The nodding dogs in the back window of a car. The one in front says "Left", and five heads go up and down. Ask each of them alone, and there are five answers.
import { STILL, n, move, on, says, ways } from './ways.js';

const H = 600, Y = 430, FUR = ['#c98f52', '#f3ead8', '#8a6a4c', '#e0b877', '#5d6573'], X = [-496, -248, 0, 248, 496], ANSWER = ['Left', 'Right!', 'Stop!', 'Left', 'Wait!'];
const dog = (fur) => `<path d="M-62 0c-4-52 10-78 62-78s66 26 62 78z" fill="${fur}"/><path d="M-28-66h56v16h-56z" fill="#d8443a"/><circle cy="-50" r="8" fill="#ffd34d"/><g class="nd-h"><path d="M-44-142q-38 8-30 64 22 6 34-22zM44-142q38 8 30 64-22 6-34-22z" fill="${fur}"/><path d="M-44-142q-38 8-30 64 22 6 34-22zM44-142q38 8 30 64-22 6-34-22z" fill="#000" opacity=".18"/><ellipse cy="-118" rx="50" ry="44" fill="${fur}"/><ellipse cy="-98" rx="27" ry="20" fill="#fff" opacity=".6"/><ellipse cy="-108" rx="11" ry="8" fill="#221c1a"/><circle cx="-18" cy="-128" r="6" fill="#221c1a"/><circle cx="18" cy="-128" r="6" fill="#221c1a"/><path d="M-10-90q10 8 20 0" fill="none" stroke="#221c1a" stroke-width="4" stroke-linecap="round"/></g>`;

export const scene = ways({
  name: 'nod', h: H, label: 'How they are asked', names: ['The lead speaks first', 'Each one alone'], when: [1.6, 1.9],
  verdicts: [['no', 'Everybody agrees. Nobody thought.'], ['yes', 'Five real answers']],
  lines: ['<b>“Good idea!”</b> With a lead in the group, helpers opened with agreement in about 61% of sessions. In under 1%, somebody opened with an objection.', '<b>Now you hear what each of them thinks.</b> Then compare, and decide.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--sky)"/><g class="nd-road"><path d="M-1400 250q200-60 420-20t460-10 480 10 440-20 600 20v200h-2400z" fill="var(--hill)"/>${Array.from({ length: 12 }, (_, i) => `<g transform="translate(${-1300 + i * 230} ${262 + (i % 3) * 14})"><path d="M-7 0h14v40h-14z" fill="#7a5233"/><circle cy="-18" r="34" fill="var(--tree)"/></g>`).join('')}</g>
    <path d="M-1000 0h2000v96q-500-44-1000-44t-1000 44z" fill="var(--car)"/><path d="M-1000 0h120l90 420h-210zM1000 0h-120l-90 420h210z" fill="var(--car)"/><path d="M-1000 ${Y - 8}h2000v${H}h-2000z" fill="var(--car)"/><path d="M-1000 ${Y - 8}h2000v34h-2000z" fill="var(--shelf)"/><path d="M-700 ${Y + 90}h1400v${H}h-1400z" fill="var(--seat)"/>
    ${X.map((x, i) => `<g class="nd-c" transform="translate(${x} ${Y + 10})"><g class="s1"><path d="M-118-206h236v212h-236z" fill="var(--box)"/><path d="M-118-206h22v212h-22zM96-206h22v212h-22z" fill="var(--box-2)"/></g>${dog(FUR[i])}</g>`).join('')}`,
  words: `${says('I think we turn left.', -40, Y - 176, 'wy-q nd-q')}${X.map((x, i) => (i === 2 ? '' : says('Good idea!', x - 14, Y - 168, `wy-q nd-y nd-y${i}`))).join('')}${X.map((x, i) => `<p class="nd-a" style="--x:${x};--y:${Y - 222}" aria-hidden="true">${ANSWER[i]}</p>`).join('')}`,
  refs: (g) => ({ heads: g('.nd-h'), road: g('.nd-road')[0], lead: g('.nd-q')[0], yes: g('.nd-y'), cards: g('.nd-a') }),
  frame({ t, at, since, heads, road, lead, yes, cards }) {
    move(road, `translate(${n(STILL ? 0 : -((t * 60) % 230))} 0)`); on(lead, 'data-on', at === 0 && (STILL || since > 0.2)); yes.forEach((y, i) => on(y, 'data-on', at === 0 && (STILL ? i === 3 : since > 0.9 + i * 0.13 && since < 4.6))); cards.forEach((c, i) => on(c, 'data-on', at === 1 && since > 0.4 + i * 0.22));
    heads.forEach((h, i) => { const nod = at === 0 && since > 0.7 && i !== 2 ? Math.max(0, Math.sin(t * 9)) * 15 : 0, own = at === 1 ? Math.sin(t * 1.4 + i * 2) * 5 : 0; move(h, `translate(0 ${n(STILL ? 0 : nod * 0.5)}) rotate(${n(STILL ? (at ? (i - 2) * 3 : 0) : own)}) scale(1 ${n((1 - (STILL ? 0 : nod) * 0.006) * 1000) / 1000})`); });
  },
});
