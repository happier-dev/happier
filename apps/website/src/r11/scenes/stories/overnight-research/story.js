// A watermelon has to fall from the third floor of an institute and stay whole. Farid says what counts and goes to bed; all night an agent drops the
// next one, each packed another way, and a note goes up beside each result. Four tries or twelve is the visitor's choice (data-n=4 on the stage).
// What didn't work isn't lost: in spring the notes still hang there, and in August melons grow where the others burst.
import { mini } from '../crowd.js';
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const FARID = { hair: 'curls', tint: 1, skin: 5, cloth: '#e0b04a', extra: 'beard' }, SHIRT = { ...FARID, cloth: '#f4f1ea' };
const X = (i) => 440 + i * 136, SILL = 210, GROUND = 900, use = (id, x, y, more = '') => `<use href="#rs-${id}" x="${x}" y="${y}"${more}/>`;
/** A burst melon: `n` pieces of it on the ground, 0,0 in the middle below. */
const PIECES = [[-30, -4, -20], [26, -2, 14], [-6, -12, 4], [44, -8, 40], [-48, -8, -46], [10, -24, -10]];
const splat = (n) => `<path d="M-52 0q-6-10 12-11 8-9 24-5 16-9 30 1 26-4 36 8 6 7-6 7z" fill="#e2485a"/>${each(PIECES.slice(0, n), ([x, y, a]) => `<path transform="translate(${x} ${y}) rotate(${a})" d="M-15 0A15 15 0 0 1 15 0z" fill="#2f8a52"/><path transform="translate(${x} ${y}) rotate(${a})" d="M-11 0A11 11 0 0 1 11 0z" fill="#ff7a83"/>`)}`;
const FEATHERS = '<path d="M-44-16q10-8 18 0M20-22q10-8 18 0M-10-30q10-8 18 0M36-8q8-8 14 0" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/>';
/** What was round it, what came of it, how the note puts it: [note, result on the ground, pack in the air]. */
const TRIES = [
  [['Nothing', '41 pieces'], splat(6), ''],
  [['A pillow', '18 pieces'], splat(5) + FEATHERS, '<rect x="-34" y="16" width="68" height="18" rx="9" fill="#fff"/>'],
  [['An umbrella', '22 pieces'], `${splat(5)}<path d="M-8-14Q8-56 46-52 36-30 40-8 26-20 16-8 6-20-8-14z" fill="#5a78d8"/>`, '<path d="M-44-34Q-40-74 0-76 40-74 44-34 22-44 0-34-22-44-44-34z" fill="#5a78d8"/><path d="M0-34v14" stroke="#3a3350" stroke-width="4"/>'],
  [['Jelly', '9 pieces'], `<path d="M-58 0q-4-26 26-24 30-10 60 0 32-2 28 24z" fill="#7fd08a" opacity=".85"/>${splat(3)}`, '<circle r="38" fill="#7fd08a" opacity=".65"/>'],
  [['Springs', '30. It came back.'], `${splat(6)}<path d="M-34-20l12 6-12 6 12 6M30-26l12 6-12 6 12 6" fill="none" stroke="#c9ced8" stroke-width="4"/>`, '<path d="M-14 22l10 6-10 6 10 6-10 6M8 22l10 6-10 6 10 6-10 6" fill="none" stroke="#c9ced8" stroke-width="4"/>'],
  [['Balloons', 'Gone.'], '', ''],
  [['A loaf of bread', '7 pieces'], `<path d="M-46 0q-8-34 22-34h36q32 0 28 34z" fill="#d99a52"/>${splat(3)}`, '<path d="M-40 26q-10-58 40-58t40 58z" fill="#d99a52" opacity=".9"/>'],
  [['Spaghetti', '4 pieces'], `<path d="M-50 0q-8-16 14-18 20-14 44-4 40-2 38 22z" fill="#f2d36b"/>${splat(2)}`, '<path d="M-36 10q-6-44 36-44t36 44q-10 30-36 28t-36-28z" fill="#f2d36b"/><path d="M-28 0q28-30 56 0M-26 14q26-26 52 0" fill="none" stroke="#d9ae3a" stroke-width="4"/>'],
  [['A jumper', '3 pieces'], `${use('jump', 0, -24)}${splat(2)}`, use('jump', 0, 0)],
  [['A mattress', 'Whole. Too heavy.'], `<path d="M-60-20h120v20H-60z" fill="#8fb5dc"/>${use('mel', 0, -44)}`, '<rect x="-60" y="22" width="120" height="20" rx="6" fill="#8fb5dc"/>'],
  [['Popcorn', '2 pieces'], `${use('pop', 0, -10)}${splat(2)}`, use('pop', 0, 20)],
  [['9 and 11 at once', 'Whole.'], `${use('pop', 0, -4)}${use('best', 0, -38)}`, use('jump', 0, 18)],
];
const note = (i, [a, b]) => `<g class="nt" transform="translate(${X(i)} 768)"><path d="M-66 0H66V54H-66z" fill="${i === 9 ? '#ffd9d2' : '#fffaf0'}"/><circle cy="4" r="4" fill="#c9485a"/><text x="-58" y="24"><tspan class="n">${i + 1}</tspan> ${a}</text><text x="-58" y="43" class="r">${b}</text></g>`;
const STAR = (x, cls) => `<g class="star ${cls}" transform="translate(${x + 58} 756) scale(.8)"><circle r="19" fill="#ffcf4a"/><path d="M-8 0l6 7 11-13" fill="none" stroke="#5c3d12" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></g>`;
const pane = (y, h) => each([...Array(12)], (_, i) => `M${X(i) - 36} ${y}h72v${h}h-72z`);
const sprout = (x) => `<g class="${x > X(4) ? 'late' : ''}" transform="translate(${x} ${GROUND})"><path d="M0 0v-26M0-14q-18-2-20-16 18 0 20 16zM0-20q18-2 20-16-18 0-20 16z" fill="#4fa35f" stroke="#4fa35f" stroke-width="4" stroke-linejoin="round"/></g>`;
const vine = (x, i) => `<g class="${i > 3 ? 'late' : ''}" transform="translate(${x} ${GROUND})"><path d="M-62-6q30-26 62-6t64-8" fill="none" stroke="#3f8a4f" stroke-width="7" stroke-linecap="round"/><path d="M-50-14q-14-22 4-30 18 8 4 30zM40-18q-14-24 6-32 18 10 4 32zM-8-18q-10-20 6-28 14 8 4 28z" fill="#5fb06a"/>${use('mel', i % 2 ? -20 : 22, -22)}</g>`;
const PJ = '<path d="M16 38Q20-8 58-6q34 2 28 38 10-4 14 8-12 6-16-6-34-12-68 4z" fill="#7a6fd0"/><circle cx="101" cy="42" r="8" fill="#fff"/>';

const world = `<defs><linearGradient id="rs-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="rs-glow"><stop offset="0" stop-color="#ffe2a0" stop-opacity=".75"/><stop offset="1" stop-color="#ffe2a0" stop-opacity="0"/></radialGradient>
    <g id="rs-mel"><ellipse rx="33" ry="26" fill="#3f9d5c"/><path d="M-27-13q8 13 0 27M-13-23q9 23 0 47M4-26q9 26 0 52M19-21q7 21 0 42" fill="none" stroke="#23693c" stroke-width="5"/><path d="M-20-14q8-7 18-7" fill="none" stroke="#a7dcae" stroke-width="4" stroke-linecap="round"/></g>
    <g id="rs-jump"><path d="M-36-8q6-16 20-20h32q14 4 20 20l12 26-14 7-8-15v22h-54v-22l-8 15-14-7z" fill="#e0b04a"/><path d="M-27 0h54M-27 12h54" stroke="#b5564a" stroke-width="6"/><path d="M-12-28q12 9 24 0" fill="none" stroke="#b98a2c" stroke-width="5"/></g>
    <g id="rs-pop" fill="#fff6d8"><circle cx="-36" cy="4" r="10"/><circle cx="-20" cy="8" r="11"/><circle cx="-3" cy="5" r="11"/><circle cx="15" cy="8" r="11"/><circle cx="33" cy="4" r="10"/><circle cx="-29" cy="-7" r="8"/><circle cx="25" cy="-7" r="8"/></g><g id="rs-best">${use('mel', 0, 0)}${use('jump', 0, 18)}</g></defs>
  <rect x="-3000" y="-1400" width="9000" height="2400" fill="url(#rs-sky)"/><g class="stars" fill="#fff">${each([...Array(50)], (_, i) => `<circle cx="${(i * 397) % 3400 - 700}" cy="${(i * 211) % 700 - 560}" r="${1.500 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="46"/><circle class="moon" r="34" fill="#f6f0dc"/>
  <path d="M-3000 900V560h300v-90h240v130h280v-70h320v110h260v-150h230v90h250V900zM2300 900V600h260V500h240v120h300v-80h260v130h320V560h280v110h2040V900z" fill="var(--far)"/>
  <path d="M-420 900V60H120V900z" fill="var(--home)"/><path d="M-440 60h580l-40-54h-500z" fill="var(--roof)"/><path class="gl" d="M-360 130h70v96h-70zM-230 130h70v96h-70zM-360 330h70v96h-70zM-230 330h70v96h-70zM-360 560h70v96h-70zM-230 560h70v96h-70z"/><path d="M-90 440V250h110v190z" fill="#3a3350"/><path class="gl gl--f" d="M-82 440V258h94v182z"/><path d="M-120 440H190v14H-120zM-114 440V376M190 440V376M-114 376H190M-74 440v-64M-34 440v-64M6 440v-64M46 440v-64M86 440v-64M126 440v-64M160 440v-64" stroke="#3a3350" stroke-width="6" fill="none"/>
  <path d="M360 900V40H2040V900z" fill="var(--fac)"/><path d="M340 40H2060V8H340z" fill="var(--roof)"/><path d="M360 262H2040v10H360zM360 468H2040v10H360zM360 690H2040v14H360z" fill="var(--fac-2)"/><path d="${pane(300, 118)}${pane(512, 128)}" fill="#fff" opacity=".85"/><path class="gl" d="${each([...Array(12)], (_, i) => `M${X(i) - 30} 306h60v106h-60zM${X(i) - 30} 518h60v116h-60z`)}"/><path d="${pane(92, 118)}" fill="#fff"/><path d="${each([...Array(12)], (_, i) => `M${X(i) - 30} 98h60v112h-60z`)}" class="up"/><g class="shut"><path class="gl" d="M410 98h60v112h-60z"/><path d="M440 98v112M410 152h60" stroke="#fff" stroke-width="5"/></g>
  <g class="drop0">${use('mel', 0, 0)}${TRIES[4][2]}</g><g class="dropper">${put(robot('claude'), -38, -92, 76)}<g class="held">${use('mel', 0, 10)}</g></g><g class="judge">${put(robot('antigravity'), -38, -92, 76)}</g><path d="M392 ${SILL}H1984v12H392z" fill="#fff"/><path d="M392 ${SILL + 12}H1984v5H392z" fill="#00000022"/>
  <path d="M-3000 900H6000V2400H-3000z" fill="var(--yard)"/><path d="M-3000 900H6000v10H-3000z" fill="#00000014"/>
  <g class="aim"><path d="M700 470H1140V690H700z" fill="#3a3350"/><path d="M712 482H1128V678H712z" fill="#2f5a4c"/><g fill="#fff"><text x="734" y="520" class="q1">Better:</text><text x="734" y="552" class="q2">fewer pieces. Now 41.</text><text x="734" y="604" class="q1">Not allowed:</text><text x="734" y="636" class="q2">more than 1 kilo round it.</text></g></g>
  ${each(TRIES, ([n, result, pack], i) => `<g class="tr tr--${i + 1}" style="--d:${(0.3 + i * 0.42).toFixed(2)}s"><g class="fall" style="--x:${X(i)}px">${pack && i === 3 ? '' : pack}${i === 5 ? '' : use('mel', 0, 0)}${i === 3 || i > 5 ? pack : ''}</g><g class="res"><g transform="translate(${X(i)} ${GROUND})">${result}</g>${note(i, n)}</g></g>`)}
  <g class="six"><g class="six__in"><path d="M0-26L-26-96M0-26L6-112M0-26L36-92" stroke="#fff" stroke-width="2.500"/><ellipse cx="-28" cy="-120" rx="21" ry="26" fill="#e2485a"/><ellipse cx="6" cy="-138" rx="21" ry="26" fill="#5a78d8"/><ellipse cx="40" cy="-116" rx="21" ry="26" fill="#f2b632"/>${use('mel', 0, 0)}</g></g>${STAR(X(11), 'star--12')}${STAR(X(3), 'star--4')}
  <g class="again"><g transform="translate(2206 720)"><path d="M0 60v120" stroke="#5c4a58" stroke-width="7"/><path d="M-112 0H112V64H-112z" fill="#fffaf0"/><text x="-98" y="26">Once more, from the start</text><text class="r whole" x="-98" y="49">Whole. Whole. Whole.</text><text class="r nine" x="-98" y="49">Nine. Eight. Nine.</text></g><g class="ag ag--0">${use('best', 0, 0)}<g class="jl">${TRIES[3][2]}</g></g>${each([0, 1, 2], (i) => `<g class="ag2" transform="translate(${2110 + i * 96} ${GROUND})"><g class="whole">${use('pop', 0, -4)}${use('best', 0, -38)}</g><g class="nine">${TRIES[3][1]}</g></g>`)}</g>
  <g class="look"><circle cx="2320" cy="760" r="210" fill="url(#rs-glow)"/><path d="M2320 906V640" stroke="#3a3350" stroke-width="0"/><path d="M2276 910l10-66h68l10 66z" fill="#8a5a3e"/><path d="M2266 836h108v12h-108z" fill="#a9743f"/><g transform="translate(2320 836)"><g class="whole">${use('pop', 0, -4)}${use('best', 0, -38)}</g><g class="nine">${TRIES[3][1]}</g></g><path d="M2314 790V560h12v230z" fill="#7a5fa8"/><path d="M2290 552h60v12h-60z" fill="#5c4788"/><g transform="translate(2212 916)">${put(robot('codex'), -50, -130, 100)}</g><g transform="translate(2428 916)">${put(robot('opencode'), -50, -130, 100)}</g></g>
  <g class="spring">${each([0, 1, 2, 3, 4, 6, 7, 8, 10], (i) => sprout(X(i) + 30))}</g><g class="summer">${each([0, 1, 2, 3, 4, 6, 7, 8, 10], (i) => vine(X(i), i))}</g>
  <g class="guide">${put(robot('claude'), -44, -114, 88)}</g><g class="folk">${each([[1010, 2], [1180, 7], [1262, 10], [700, 5]], ([x, n]) => `<g transform="translate(${x} 996) scale(1.15)">${mini(n)}<path transform="translate(18 -40) rotate(-14)" d="M-13 0A13 13 0 0 0 13 0z" fill="#e2485a" stroke="#2f8a52" stroke-width="4"/></g>`)}</g>
  <g class="far far--home">${put(person(FARID, { full: true, arm: 'up' }), -42, -168, 84)}</g><g class="pole"><path d="M0 0L330-196" stroke="#a9743f" stroke-width="8" stroke-linecap="round"/><path d="M330-196q16-8 18 8" fill="none" stroke="#c9ced8" stroke-width="7" stroke-linecap="round"/></g><g class="bedf"><g transform="translate(-35 330)">${put(person(FARID), -42, 0, 84)}<g transform="translate(-42 0) scale(.7)">${PJ}</g></g><path d="M-114 376H190v8H-114z" fill="#3a3350"/></g>
  <g class="far far--yard">${put(person(FARID, { full: true, arm: 'up' }), -42, -168, 84)}</g><g class="far far--shirt">${put(person(SHIRT, { full: true, arm: 'up' }), -42, -168, 84)}</g>`;

const over = [
  say('q q--came', 984, 640, 'It came back.'), say('q q--mine', 120, 252, 'As if it were next door.'),
  say('q q--go', 640, 640, 'Good night.'),
  choice('many', 960, 806, 'n=4', 'Four tries tonight instead of twelve', '<b>Tonight</b><span><i class="t--12">12 tries</i><i class="t--4">4 tries</i></span>'),
  say('q q--a', 2180, 722, 'It holds.'), say('q q--b', 2460, 722, 'It holds. By a sleeve.'), say('q q--c', 2180, 722, 'Nine pieces.'), say('q q--d', 2460, 722, 'Nine. And jelly.'),
  say('q q--jump', 1868, 736, 'Is that my jumper?'), say('q q--jel', 1868, 736, 'Is that my jelly?'),
  say('q q--why', 1190, 748, 'Why not simply jelly?'), say('q q--wasp', 960, 730, 'Number 4. Nine pieces, and wasps.'),
  say('q q--six', 1470, 560, 'Number six is back!'),
].join('');

export default {
  title: 'Good night.\nIt tries twelve more.',
  lede: 'Say what better means and what mustn’t get worse, and go home. In the morning there is one answer, with all the tries behind it, and it has been measured twice.',
  alt: 'An institute with a courtyard at night. An agent drops watermelons from the third floor, each packed in something else, and hangs a note beside each result. In the morning one is whole. In summer, melons grow where the others burst.',
  open: { focus: [560, 596, 900, 366], phone: [650, 540, 560, 460] },
  intro: { focus: [380, 30, 1660, 940], phone: [380, 60, 860, 890] },
  steps: [
    { at: 'October, 5 pm', focus: [-160, 30, 860, 480], phone: [-60, 90, 580, 400], says: 'The height Farid needs is on the other side of the yard, on the third floor. He opens the window from his own balcony.' },
    { at: '6 pm', focus: [580, 440, 880, 520], phone: [600, 440, 700, 520], says: 'A melon should fall out of that window and stay in one piece. He writes on the wall what counts, and what isn’t allowed. Then he says how often. You can change that.' },
    { at: 'All night', focus: [370, 30, 1690, 940], phone: [380, 60, 860, 890], says: 'Farid sleeps. The same sill, the same fall, and every time something else round the melon. Every result gets its note.' },
    { at: '6 am', focus: [2000, 540, 640, 420], phone: [2040, 540, 560, 420], says: 'Two who weren’t there look at the best one. Neither can see the other, so neither can nod along.', shot: { crop: [1872, 78, 900, 490] } },
    { at: '6:20 am', focus: [1560, 60, 860, 900], phone: [1620, 440, 760, 500], says: 'And before Farid hears about it, somebody else drops it again. Three times, from the beginning.' },
    { at: 'April', focus: [600, 480, 880, 480], phone: [720, 520, 620, 430], says: 'Half a year later somebody asks a clever question. The notes have been through the winter, and number four knows the answer.' },
  ],
  end: { at: 'August', focus: [560, 420, 1080, 550], phone: [640, 500, 760, 460], title: 'One was the best. The others weren’t for nothing.', text: 'Farid had one answer in the morning, and a reason for everything that wasn’t it. And wherever a try burst, something has been growing since spring.' },
  close: 'What would you try if you could sleep meanwhile?',
  world, over,
};
