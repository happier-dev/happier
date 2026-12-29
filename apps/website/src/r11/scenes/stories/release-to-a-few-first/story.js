// A steep harbour town on a Friday: 300 steps down to the fish festival and, beside them, a new run for wicker sledges, finished and shut. Jamal goes
// first, then one in ten, two land in the fountain and the gate shuts by itself; mended, it opens for everybody. At night the steps are flower beds,
// unless you keep them (data-steps=keep on the stage). An octopus leaves its stall, a little further in every step.
import { mini } from '../crowd.js';
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const JAMAL = { hair: 'short', tint: 1, skin: 3, cloth: '#2f7fd0', extra: 'beard' };
/* The slope: the steps start at 380, the run at 660; both fall half as fast as they go right. */
const S = (x) => 260 + (x - 380) / 2, R = (x) => 260 + (x - 660) / 2;
const straw = '<path d="M14 18h72v6H14z" fill="#e8c25c"/><path d="M28 18q0-22 22-22t22 22z" fill="#f4d67c"/><path d="M28 13h44v6H28z" fill="#c23b4a"/>';
const crew = (id, w = 74) => `${put(robot(id), -w / 2, -w * 1.3, w)}<g transform="translate(${-w / 2} ${-w * 1.3}) scale(${w / 100})">${straw}</g>`;
/** A wicker sledge, its runners on 0 and its nose to the right; who sits in it, and who stands behind. */
const sledge = (rider, pusher = '') => `<g transform="rotate(26.565)">${pusher ? `<g transform="translate(-58 -6) rotate(-26.565)">${pusher}</g>` : ''}<g transform="translate(-2 -10) rotate(-26.565)">${rider}</g><path d="M-50-8H46q12 0 14-14" fill="none" stroke="#6b4a36" stroke-width="7" stroke-linecap="round"/><path d="M-44-12L-50-46Q-50-54-42-54-36-36-18-34H34q14 0 10 22z" fill="#d9a55c"/><path d="M-40-44l12 32M-26-35l8 23M-10-34v22M8-34l-2 22M26-34l-8 22M-47-26H46" stroke="#b07c3a" stroke-width="3"/></g>`;
const house = (x, w, h, c, k) => { const y = R(x + w / 2) + 12; return `<path d="M${x} ${y + 60}V${y - h}h${w}V${y + 60}z" fill="${c}"/><path d="M${x - 9} ${y - h}l16-34h${w - 14}l16 34z" fill="${k % 2 ? 'var(--tile)' : 'var(--tile-2)'}"/>${each([0, 1], (i) => `<path class="gl" d="M${x + 20 + i * (w - 68)} ${y - h + 24}h28v40h-28z"/><path d="M${x + 11 + i * (w - 68)} ${y - h + 24}h9v40h-9zM${x + 48 + i * (w - 68)} ${y - h + 24}h9v40h-9z" fill="${['#3f8fa8', '#5f8f6a', '#c98a3a'][k % 3]}"/>`)}`; };
const bough = (x, y, s, c) => `<g transform="translate(${x} ${y}) scale(${s})" fill="${c}"><circle r="26"/><circle cx="-30" cy="10" r="20"/><circle cx="30" cy="8" r="22"/><circle cx="6" cy="24" r="20"/></g>`;
const pot = (x, c) => `<g transform="translate(${x} ${S(x).toFixed(0)})"><path d="M-9 2h18l-3-17H-6z" fill="#c8653f"/><circle cy="-22" r="12" fill="#4c9b63"/><circle cx="-7" cy="-27" r="5" fill="${c}"/><circle cx="7" cy="-25" r="5" fill="${c}"/><circle cy="-33" r="5" fill="${c}"/></g>`;
const stall = (x, c, more) => `<g transform="translate(${x} 810)"><path d="M-66 0V-118M66 0V-118" stroke="#7a5236" stroke-width="8"/><path d="M-76 0V-46H76V0z" fill="#8f6242"/><path d="M-82-54H82v10H-82z" fill="#fbf3e0"/><path d="M-84-112l16-34H68l16 34z" fill="#fbf3e0"/><path d="M-84-112l16-34h23l-8 34zM-22-112l5-34h23l1 34zM40-112l-6-34h23l12 34z" fill="${c}"/>${more}</g>`;
const FISH = '<path d="M0 0q14-14 30-2l10-8v18l-10-6Q14 14 0 0z" fill="#8fb3c4"/><circle cx="8" cy="-2" r="1.800" fill="#1d2338"/>';
const OCTO = '<path d="M-16-10q-4-34 16-34t16 34z" fill="#e2683f"/><path d="M-14-12q-2 12-14 11M-6-12q0 14-8 12M6-12q0 14 8 12M14-12q2 12 14 11" fill="none" stroke="#e2683f" stroke-width="6" stroke-linecap="round"/><circle cx="-6" cy="-26" r="4.500" fill="#fff"/><circle cx="6" cy="-26" r="4.500" fill="#fff"/><circle cx="-4.500" cy="-26" r="2" fill="#1d2338"/><circle cx="7.500" cy="-26" r="2" fill="#1d2338"/>';
const WALK = 9;

const world = `<defs><linearGradient id="rf-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient></defs>
  <rect x="-3000" y="-1400" width="9000" height="2100" fill="url(#rf-sky)"/><g class="stars" fill="#fff">${each([...Array(44)], (_, i) => `<circle cx="${(i * 397) % 3300 - 300}" cy="${(i * 211) % 700 - 340}" r="${1.500 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="46"/>
  <rect x="-3000" y="640" width="9000" height="1700" fill="var(--sea)"/><path d="M2060 676q16-8 32 0t32 0M2280 660q16-8 32 0t32 0M2480 700q16-8 32 0t32 0M2700 672q16-8 32 0t32 0M2900 716q16-8 32 0t32 0M2150 724q16-8 32 0t32 0" fill="none" stroke="#fff" stroke-width="4" opacity=".55"/><path d="M2300 640q90-60 200-40 90-50 210 40z" fill="var(--isle)"/>
  <g class="boat"><path d="M-54-22H58l-16 26H-38z" fill="#d8574b"/><path d="M-54-22H58l-4 7H-50z" fill="#fbf3e0"/><path d="M2-26V-104l44 74z" fill="#fff"/><path d="M-4-30V-92l-32 60z" fill="#fbf3e0"/></g>
  <path d="M-3000 2400V230Q-600 40 -100 120T700 60 1500 400L1900 690V2400z" fill="var(--hill)"/>
  <path d="M-3000 260H665L1770 812V2400H-3000z" fill="var(--rock)"/>
  <g class="tower"><path d="M-60 262V-20h110v282z" fill="#fff"/><path d="M-72-20L-5-100 62-20z" fill="var(--tile)"/><path d="M-30 40a25 25 0 0 1 50 0v44h-50z" fill="#5c4a58"/><path d="M-18 74q2-28 13-28t13 28z" fill="#f2b632"/></g><path d="M80 262V110h150v152z" fill="#fbe3c4"/><path d="M70 110l18-32h134l18 32z" fill="var(--tile-2)"/><path class="gl" d="M108 140h30v42h-30zM172 140h30v42h-30z"/><path d="M-420 262V130h210v132z" fill="#fff"/><path d="M-432 130l20-34h186l20 34z" fill="var(--tile)"/><path class="gl" d="M-384 160h30v42h-30zM-280 160h30v42h-30z"/>
  ${each([[742, 132, 190, '#fff'], [886, 120, 150, '#fbe3c4'], [1018, 140, 200, '#fff'], [1170, 124, 160, '#f6cfc0'], [1306, 136, 190, '#fff'], [1454, 120, 160, '#fbe3c4'], [1586, 140, 180, '#fff']], ([x, w, h, c], k) => house(x, w, h, c, k))}
  ${bough(876, R(876) - 44, 0.9, 'var(--bloom)')}${bough(1162, R(1162) - 50, 1.1, 'var(--bloom)')}${bough(1446, R(1446) - 40, 0.9, 'var(--bloom)')}
  <path d="M-3000 260H660V290H-3000z" fill="var(--pave)"/><path d="M660 260L1760 810H2700V2400H1480L380 1850V260z" fill="var(--pave)"/><path d="M660 260L1760 810" stroke="#fff" stroke-width="6"/><path d="M600 296L1700 846" stroke="#fff" stroke-width="0"/>
  <path d="M596 294H652L1700 818H1540L560 328z" fill="#fff"/><path d="M596 294H652L1700 818" fill="none" stroke="#d9cdbb" stroke-width="5"/>
  <g class="steps"><path d="M380 260${'h25v12.5'.repeat(44)}V2400H380z" fill="var(--step)"/><path d="M380 260${'h25v12.5'.repeat(44)}" fill="none" stroke="#fff" stroke-width="5"/></g><path d="M380 292L1420 812V2400H380z" fill="var(--wall)"/><path d="M-3000 290H380V2400H-3000z" fill="var(--wall)"/>
  <path d="M1400 810H2440V2400H1400z" fill="var(--quay)"/><path d="M1400 810H2440v12H1400z" fill="#fff"/><path d="M2440 822V2400H2420V822z" fill="#00000022"/>
  ${bough(470, 420, 1.5, 'var(--bloom)')}${bough(780, 610, 1.700, 'var(--bloom)')}${bough(1080, 740, 1.300, 'var(--bloom)')}${bough(60, 380, 1.200, 'var(--bloom)')}
  <g class="beds">${each([440, 540, 640, 740, 840, 940, 1040, 1140, 1240, 1340, 1430], (x, i) => pot(x, ['#e2513f', '#ffd166', '#e08ab8'][i % 3]))}</g>
  <g class="lights"><path d="M1500 560Q1700 640 1900 560T2300 560" fill="none" stroke="#5c4a58" stroke-width="3"/>${each([[1560, 583], [1640, 598], [1720, 600], [1800, 588], [1980, 548], [2060, 556], [2140, 570], [2220, 572]], ([x, y], i) => `<circle class="lt" cx="${x}" cy="${y + 13}" r="13" fill="${['#ffd166', '#ff9a6b', '#f7a8c0', '#8fd9c4'][i % 4]}"/>`)}</g>
  ${stall(2100, '#e2513f', `<g transform="translate(-50 -60)">${FISH}</g><g transform="translate(-2 -58)">${FISH}</g>`)}${stall(2310, '#3f8fa8', '<path d="M-50-54q0-16 16-16t16 16zM-10-54q0-16 16-16t16 16zM28-54q0-14 14-14t14 14z" fill="#f2b632"/>')}
  <g class="bus"><path d="M1492 810V690" stroke="#5c4a58" stroke-width="7"/><rect x="1446" y="672" width="92" height="32" rx="6" fill="#2f7fd0"/><text class="wt" x="1492" y="693" text-anchor="middle">Up: bus 5</text></g>
  <g class="walk">${each([...Array(WALK)], (_, i) => { const x = 420 + i * 118; return `<g class="wk wk--${i}" style="--x:${x}px;--y:${(S(x) + 6).toFixed(0)}px">${mini(i + 1)}</g>`; })}</g>
  <g class="old"><path d="M20-40V0" stroke="#6b4a36" stroke-width="5" stroke-linecap="round"/>${mini(4)}</g>
  <g class="gate"><path d="M690 268V70" stroke="#5c4a58" stroke-width="9" stroke-linecap="round"/><g class="gate__a"><path d="M690 176L792 227M690 214L792 265M724 193v38M758 210v38" stroke="#d8574b" stroke-width="8" stroke-linecap="round"/></g><rect x="624" y="52" width="132" height="42" rx="7" fill="#2f7fd0"/><text class="wt" x="690" y="79" text-anchor="middle">The new run</text></g>
  <g class="sign3"><path d="M372 262V160" stroke="#5c4a58" stroke-width="7"/><rect x="306" y="142" width="104" height="34" rx="6" fill="#fff"/><text x="358" y="165" text-anchor="middle">300 steps</text></g>
  <g class="bales"><path d="M1764 806v-46h62v46zM1776 760v-42h50v42zM1826 806v-46h34v46z" fill="#e8c25c"/><path d="M1764 783h96M1776 739h50M1794 760v46M1844 760v46" stroke="#c99a34" stroke-width="4"/></g>
  <g class="sl sl--1">${sledge(mini(3, true), crew('codex'))}</g><g class="sl sl--2">${sledge(mini(8, true))}</g><g class="sl sl--3">${sledge(mini(5, true), crew('claude'))}</g><g class="sl sl--4">${sledge(mini(10, true))}</g>
  <g class="sl sl--j">${sledge(`<g class="jr">${put(person(JAMAL), -31, -84, 62)}</g>`, crew('claude'))}</g>
  <g class="font"><path d="M1884 812V700q0-14 14-14t14 14v112z" fill="#fff"/><path class="jet" d="M1898 690q-26-44-44-6M1898 690q26-44 44-6M1898 690v-44" fill="none" stroke="#8fd3e6" stroke-width="7" stroke-linecap="round"/><g class="wetones"><g class="wet wet--1">${mini(8, true)}<path d="M-16-79q6 9 16 5t17-2l2-9q-8-13-21-12-13 2-14 18z" fill="#5a9a78"/></g><g class="wet wet--2">${mini(5, true)}</g><g transform="translate(1846 762) rotate(-34)"><path d="M-44-12L-50-46Q-50-54-42-54-36-36-18-34H34q14 0 10 22z" fill="#d9a55c"/><path d="M-26-35l8 23M8-34l-2 22M-47-26H46" stroke="#b07c3a" stroke-width="3"/></g></g><path d="M1790 812q-8-44 0-50h216q8 6 0 50z" fill="#fff"/><path d="M1782 754h232v14H1782z" fill="#efe3d2"/><path d="M1794 760q14-7 28 0t28 0 28 0 28 0 28 0 28 0 28 0" fill="none" stroke="#8fd3e6" stroke-width="7"/><g class="drops" fill="#8fd3e6">${each([[1812, 700], [1834, 676], [1960, 690], [1984, 712], [1930, 664]], ([x, y]) => `<path d="M${x} ${y}q9 12 0 18-9-6 0-18z"/>`)}</g></g>
  <g class="meter" transform="translate(0 -84)"><path d="M1640 896V672" stroke="#5c4a58" stroke-width="7"/><rect x="1556" y="632" width="168" height="62" rx="7" fill="#fff"/><text x="1570" y="655">Wet: 1 in 100 is fine</text><text class="m m--0" x="1570" y="680">So far: none</text><text class="m m--3" x="1570" y="680">Today: 3 in 100</text></g>
  <g class="hand">${crew('antigravity', 80)}</g><g class="gard">${crew('codex', 80)}<g transform="translate(46 -30)"><path d="M0 0h26v20H0zM26 6l16-10" fill="#5f8fa8" stroke="#5f8fa8" stroke-width="5"/></g></g>
  <g class="jam">${put(person(JAMAL, { full: true, arm: 'up' }), -42, -168, 84)}</g><g class="feast">${each([0, 1, 2, 3], (i) => `<g transform="translate(${2006 + i * 52 + (i > 1 ? 66 : 0)} 822)">${mini(i + 2)}</g>`)}</g><g class="oct">${OCTO}</g>`;

const over = [
  say('q q--fri', 520, 166, 'On a Friday? Again?'), say('q q--off', 520, 92, 'It’s finished. It’s shut.'),
  say('q q--jam', 1812, 676, 'Dry. My turn is over.'), say('q q--one', 600, 164, 'You: this way, please.'),
  say('q q--cold', 1962, 668, 'Cold!'), say('q q--steps', 1500, 716, 'Everybody back to the steps.'),
  say('q q--again', 1846, 676, 'Straw. Now it stops here.'),
  choice('stay', 1230, 236, 'steps=keep', 'Keep the old steps instead of taking them out', '<b>The old steps</b><span><i class="k--n">Take them out</i><i class="k--y">Keep them</i></span>'),
  say('q q--like', 1010, 470, 'I like my steps.'), say('q q--fin', 1660, 654, 'And nobody’s knees hurt.'),
].join('');

export default {
  title: 'You go first.\nThen a few. Then all.',
  lede: 'Put the new version online switched off, give it to yourself, to ten in a hundred and to everybody, and let it go back by itself when something goes wrong.',
  alt: 'A steep harbour town with 300 steps down to a fish festival. Beside the steps is a new run for wicker sledges. Jamal tries it first, then one person in ten, and when two land in the fountain a gate shuts and everybody takes the steps again. At night everyone rides.',
  open: { focus: [500, 66, 900, 330], phone: [560, 80, 620, 560] },
  intro: { focus: [330, 50, 1160, 720], phone: [380, 70, 720, 600] },
  steps: [
    { at: 'Friday, 4 pm', focus: [280, 40, 900, 560], phone: [340, 70, 560, 400], says: 'The new run is finished, right beside the steps, and the gate is shut. Jamal has said when it shuts again: if more than one in a hundred gets wet.' },
    { at: '4:10 pm', focus: [860, 200, 1180, 660], phone: [1290, 430, 720, 430], says: 'The gate opens for one man. Jamal goes first, and one agent steers. Everybody else notices nothing and walks.' },
    { at: '4:20 pm', focus: [400, 60, 1080, 680], phone: [400, 80, 700, 560], says: 'Now one in ten gets a sledge, and nine walk. Who has had a ride rides again; nobody is sent from one to the other.' },
    { at: '5:12 pm', focus: [1400, 470, 800, 390], phone: [1530, 480, 560, 390], says: 'Three in a hundred end up in the fountain. Nobody has to run up the hill: the gate shuts by itself, and everybody takes the steps, like this morning.' },
    { at: '8:05 pm', focus: [700, 140, 1240, 730], phone: [1140, 330, 860, 540], says: 'One look at the fountain, a few bales of straw, and again from the start: ten, fifty, everybody.' },
    { at: '9 pm', focus: [420, 100, 1180, 700], phone: [520, 160, 760, 560], says: 'Nobody uses the steps any more, so they’re only in the way. Take them out, or keep them because somebody likes them.' },
  ],
  end: { at: '10 pm', focus: [1440, 420, 1120, 470], phone: [1850, 500, 760, 370], title: 'Everybody got down, and it was a Friday.', text: 'Three people got wet, and three hundred didn’t. The old way was still there when Jamal needed it. And if you look at the harbour: somebody else has released himself.' },
  close: 'What would you like to try on ten in a hundred?',
  world, over,
};
