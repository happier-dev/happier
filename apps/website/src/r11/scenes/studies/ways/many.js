// A strawberry field, and everybody has a row of their own. A telephone box, and four want to help with one call.
import { COATS, STILL, figure, hash, mini, move, n, says, ways } from './ways.js';

const H = 620, ROWS = Array.from({ length: 7 }, (_, r) => { const k = 0.62 + r * 0.17; return { y: 250 + r * r * 5.4 + r * 22, k, gap: 74 * k }; });
const crew = ROWS.flatMap(({ y, k, gap }, r) => Array.from({ length: Math.ceil(2100 / gap / 1.35) }, (_, i) => [-1020 + i * gap * 1.35 + (r % 2) * gap * 0.6, y, k, COATS[Math.floor(hash(i, r + 2) * 7)]]));
const plants = ({ y, k }, r) => `<path d="M-1000 ${n(y - 2)}h2000v${n(13 * k)}h-2000z" fill="var(--soil)"/>${Array.from({ length: Math.ceil(2000 / (30 * k)) }, (_, i) => { const x = -1000 + i * 30 * k; return `<path d="M${n(x)} ${n(y + 3)}q${n(7 * k)}-${n(17 * k)} ${n(15 * k)}-${n(2 * k)}q${n(8 * k)}-${n(15 * k)} ${n(13 * k)} ${n(2 * k)}z" fill="var(--leaf)"/>${hash(i, r) > 0.45 ? `<path d="M${n(x + 11 * k)} ${n(y - 5 * k)}q${n(6 * k)}-${n(3 * k)} ${n(10 * k)} 0q0 ${n(8 * k)}-${n(5 * k)} ${n(10 * k)}q-${n(5 * k)}-${n(3 * k)}-${n(5 * k)}-${n(10 * k)}z" fill="#e0334a"/>` : ''}`; }).join('')}`;
const INSIDE = [['codex', -44, 20, -16], ['copilot', 46, 6, 15], ['gemini', -30, -98, 12], ['kimi', 40, -118, -20]];

export const scene = ways({
  name: 'how-many', h: H, label: 'The place they work in', names: ['A whole field', 'One telephone box'], when: [1.3, 1.3],
  verdicts: [['yes', 'Room for hundreds'], ['no', 'Four are worse than two']],
  lines: ['<b>Hundreds of separate things to do.</b> Each one more gets on with something. It adds a little less each time, but it adds.', '<b>Everybody in the same place.</b> With two agents, 69 of 100 tasks worked out. With four, 30.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--sky)"/><g class="s0"><circle cx="360" cy="130" r="52" fill="var(--sun)"/><path d="M-1000 250q300-90 620-50t640-30 740 60v${H}h-2000z" fill="var(--hill)"/><path d="M-1000 238h2000v${H}h-2000z" fill="var(--field)"/>${ROWS.map((row, r) => `<g>${crew.filter((c) => c[1] === row.y).map(([x, y, k, coat]) => `<g class="mn-a">${mini(x, y - 1, coat, k * 1.15)}</g>`).join('')}${plants(row, r)}</g>`).join('')}</g>
    <g class="s1"><path d="M-1000 500h2000v${H}h-2000z" fill="var(--street)"/><path d="M-1000 500h2000v10h-2000z" fill="var(--kerb)"/>${[-760, -470, 470, 760].map((x) => `<path d="M${x - 105} 130h210v370h-210z" fill="var(--house)"/>${[0, 1, 2].map((r) => [-58, 22].map((d) => `<path d="M${x + d} ${170 + r * 100}h38v56h-38z" fill="var(--pane)"/>`).join('')).join('')}`).join('')}<ellipse cy="568" rx="150" ry="15" fill="#000" opacity=".22"/><g transform="translate(0 74) scale(.87)"><g class="mn-box"><path d="M-118 120h236v442h-236z" fill="#c8303c"/><path d="M-130 104h260v26h-260z" fill="#a8222e"/><path d="M-96 66q96-36 192 0v40h-192z" fill="#c8303c"/><path d="M-84 74h168v24h-168z" fill="#fff6e6"/><text y="93" style="font-size:19px">TELEPHONE</text><path d="M-92 146h184v386h-184z" fill="#bfe0ea"/><svg x="-92" y="146" width="184" height="386" viewBox="-92 146 184 386">${INSIDE.map(([w, x, y, a]) => `<g class="mn-in" data-a="${a}" data-x="${x}" data-y="${y + 520}">${figure(w)}</g>`).join('')}</svg><g stroke="#c8303c" stroke-width="9">${[-31, 31].map((x) => `<path d="M${x} 146v386"/>`).join('')}${[242, 338, 434].map((y) => `<path d="M-92 ${y}h184"/>`).join('')}</g></g></g></g>`,
  words: `${says('You’re on my foot!', 86, 292, 'wy-q mn-q0')}${says('Who has the receiver?', -92, 382, 'wy-q ac-r mn-q1')}`,
  refs: (g) => ({ agents: g('.mn-a'), box: g('.mn-box')[0], inside: g('.mn-in'), q: [0, 1].map((i) => g(`.mn-q${i}`)[0]) }),
  frame({ t, at, since, agents, box, inside, q }) {
    if (at === 0) { agents.forEach((a, i) => { const late = hash(i, 8) * 1.3, v = STILL ? 1 : Math.min(1, Math.max(0, (since - late) / 0.3)); a.style.opacity = v ? 1 : 0; move(a, `translate(0 ${n((1 - v) * 26 - (STILL ? 0 : Math.max(0, Math.sin(t * 3 + i * 1.7)) * 4))})`); }); }
    const push = STILL ? 0 : Math.sin(t * 13) * (Math.sin(t * 1.9) > 0.2 ? 2.2 : 0.4); move(box, `translate(${n(push)} 0) rotate(${n(push * 0.3)} 0 560)`);
    inside.forEach((f, i) => move(f, `translate(${f.dataset.x} ${f.dataset.y}) rotate(${n(+f.dataset.a + (STILL ? 0 : Math.sin(t * 5 + i * 2) * 4))}) scale(.9)`)); q.forEach((b, i) => b.toggleAttribute('data-on', at === 1 && since > 0.5 + i * 1.1));
  },
});
