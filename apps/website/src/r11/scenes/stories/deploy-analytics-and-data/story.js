// Deploy analytics and data: Ingrid's blueberry pie house on a purple heath, and the one footpath that leads there. On Tuesday she put up a prettier
// signpost; since then as many people set out and half of them arrive. The counters on the gates and two piles of plates say since when, a helper finds
// the sheep that turns the post, and Ingrid says what happens to it (data-fix on the stage). Then one number, counted twice, hangs by the door for
// everybody, and the till stays hers (data-till).
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const birch = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-7 0-4-190H5L9 0z" fill="#f7f2ea"/><path d="M-6-20h8M-1-52h9M-5-84h7M0-112h7M-5-140h6" stroke="#5b4c56" stroke-width="4"/><path d="M0-250c34 0 46 26 42 48 20 10 18 42-6 48-14 18-58 18-72 0-26-6-28-38-6-48-6-24 10-48 42-48z" fill="var(--leaf)"/><path d="M0-250c34 0 46 26 42 48 20 10 18 42-6 48-10 12-32 16-50 11 34-16 40-60 0-107z" fill="#000" opacity=".07"/></g>`;
const bush = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-60 0q-8-26 18-30 4-22 30-18 20-18 38 2 26-2 24 22 16 6 8 24z" fill="var(--heath-4)"/><path d="M-50-12q2-14 18-14 8-16 26-12 18-12 30 4 18 0 20 14-46-14-94 8z" fill="var(--bloom)"/></g>`;
const tufts = (n, seed, y0, h, s) => each([...Array(n)], (_, i) => { const x = ((i * 337 + seed * 91) % 3400) - 1000, y = y0 + ((i * 173 + seed * 37) % h); const w = Math.round(6 * s), up = Math.round(15 * s); return `M${x} ${y}l-${w}-${up}m${w} ${up}v-${up + 4}m0 ${up + 4}l${w}-${up}`; });
/** A gate over the path with the number of people who came through: before Tuesday, since Tuesday, and after. */
const gate = (id, x, y, s, nums) => `<g class="ga ga--${id}" transform="translate(${x} ${y}) scale(${s})"><path d="M-46 0v-116M46 0v-116" stroke="#7a5236" stroke-width="10" stroke-linecap="round"/><path d="M-58-112H58" stroke="#8f6242" stroke-width="12" stroke-linecap="round"/><g class="ga__p"><path d="M-14-106v14M14-106v14" stroke="#4a3528" stroke-width="3"/><rect x="-30" y="-94" width="60" height="40" rx="7" fill="#2f2733"/>${each(nums, (n, i) => `<text class="n n--${i}" x="0" y="-65" text-anchor="middle">${n}</text>`)}</g></g>`;
const pie = '<path d="M-21-4Q0-18 21-4z" fill="#e2a65a"/><path d="M-17-5Q0-15 17-5" fill="none" stroke="#6a4a9c" stroke-width="3.400" stroke-dasharray="6 4"/><path d="M-23-4H23L17 9H-17z" fill="#c9804a"/><path d="M-12-1l1 7M0-1v7M12-1l-1 7" stroke="#a9643a" stroke-width="2"/>';
const board = (dir) => { const to = dir === 'r' ? 1 : -1, tip = 132 * to, end = -24 * to; return `<g class="sg__b sg__b--${dir}"><path d="M${end}-196H${104 * to}L${tip}-168 ${104 * to}-140H${end}z" fill="#d6452f"/><path d="M${end}-196H${104 * to}L${tip}-168 ${104 * to}-140H${end}z" fill="none" stroke="#fff6e4" stroke-width="5" stroke-linejoin="round"/><g transform="translate(${2 * to} -166)">${pie}</g><text x="${62 * to}" y="-160" text-anchor="middle">Pies</text></g>`; };
/** A heath sheep: grey wool, a black face, two curled horns. */
const sheep = `<g class="sheep"><g class="sheep__in"><path d="M-30-4v-34M-14-2v-34M14-2v-34M28-4v-34" stroke="#2f2a33" stroke-width="9" stroke-linecap="round"/><path d="M-52-52q-6-16 10-22 2-16 20-14 12-12 26-2 18-6 26 8 18 4 14 22 6 16-10 22-6 14-22 8-12 10-26 2-16 6-22-6-16-2-16-18z" fill="#c9c3cc"/><path d="M-40-50q8 10 18 2 8 10 20 2 10 10 22 0M-28-72q10 8 20 0 10 8 22 2" fill="none" stroke="#a8a0ae" stroke-width="4" stroke-linecap="round"/><path d="M42-84q22-10 34 8 12 18 4 30-10 8-20 0Q46-58 42-84z" fill="#2f2a33"/><path d="M46-80q-22 0-20 18 6 14 18 6M56-88q-4-18-24-14" fill="none" stroke="#b79f7c" stroke-width="8" stroke-linecap="round"/><path class="sheep__e" d="M62-70q5 5 10 0" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/></g></g>`;
const duck = (i) => `<g class="du du--${i}"><path d="M-24-4q2-14 18-14 14 2 14-10 0-14 13-14 12 1 11 14-1 8-6 12 2 22-20 22-28 0-30-10z" fill="${['#fff4d6', '#c98f52', '#fff4d6'][i]}"/><path d="M31-30l12 3-12 5z" fill="#f0932f"/><circle cx="23" cy="-32" r="2.400" fill="#2a2230"/><path d="M-14-6q12 8 22-2" fill="none" stroke="#8a6a4a" stroke-width="2.400" opacity=".5"/></g>`;
const WALKERS = [
  [{ hair: 'curls', tint: 1, skin: 3, cloth: '#f0b23c' }, 80, 728, 902, 706], ['ben', 154, 716, 1082, 706], [{ hair: 'bob', tint: 5, skin: 0, cloth: '#3e8d8d', extra: 'glasses' }, 230, 711, 966, 706],
  [{ hair: 'swoop', tint: 0, skin: 5, cloth: '#d8574b' }, 306, 716, 1146, 706], ['ana', 376, 730, 1030, 706],
];
const EATERS = [[{ hair: 'short', tint: 6, skin: 1, cloth: '#5d8f5a', extra: 'beard' }, 1210], [{ hair: 'bun', tint: 4, skin: 4, cloth: '#4f7fae' }, 1268]];
const plates = (id, x, n, day) => `<g class="pl pl--${id}" transform="translate(${x} 652)">${each([...Array(n)], (_, i) => `<ellipse class="pl__p" style="--i:${i}" cy="${-4 - i * 5.5}" rx="27" ry="6" fill="${i % 2 ? '#f3ead9' : '#ffffff'}" stroke="#c9b79a" stroke-width="1.400"/>`)}<rect x="-41" y="16" width="82" height="24" rx="5" fill="#fff6e4"/><text class="pl__d" y="33" text-anchor="middle">${day}</text></g>`;
const table = (x, w) => `<path d="M${x + 14} 662v52M${x + w - 14} 662v52" stroke="#7a5236" stroke-width="10" stroke-linecap="round"/><rect x="${x}" y="652" width="${w}" height="14" rx="5" fill="#b27c4d"/>`;
const food = (x) => `<g transform="translate(${x} 650)"><ellipse rx="22" ry="4.500" fill="#fff"/><g transform="translate(0 -9) scale(.8)">${pie}</g><path class="st-a" d="M-6-22q-5-7 0-13t0-13M8-22q-5-7 0-13t0-13" fill="none" stroke="#fff" stroke-width="2.600" stroke-linecap="round"/></g>`;

const HOUSE = `<path d="M968 612V470h332v142z" fill="#f6e7cb"/><path d="M968 612V470h332v142" fill="none" stroke="#6b4331" stroke-width="9"/><path d="M968 540h332M1046 470v142M1156 470v142M1300 470l-34 70M968 470l34 70" stroke="#6b4331" stroke-width="8"/>
  <path class="smoke" d="M1226 330q-16-18 0-34t0-34M1244 330q-16-18 0-34t0-34" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round"/><path d="M1212 330h46v76h-46z" fill="#a8593c"/><path d="M1206 324h58v14h-58z" fill="#8c462e"/>
  <path d="M926 488Q960 390 1040 362H1228Q1308 390 1342 488 1316 474 1290 486 1262 472 1236 486 1208 472 1182 486 1154 472 1128 486 1100 472 1074 486 1046 472 1018 486 990 472 964 486 944 476 926 488z" fill="var(--thatch)"/><path d="M1040 362H1228q24 8 42 24H998q18-16 42-24z" fill="#8c6a3c" opacity=".55"/>
  <rect x="1014" y="410" width="240" height="46" rx="8" fill="#fff6e4"/><text class="sign" x="1134" y="441" text-anchor="middle">Ingrid’s pies</text>
  <path d="M1064 612v-88q0-6 6-6h62q6 0 6 6v88z" fill="#3e6b57"/><circle cx="1126" cy="568" r="4" fill="#ffd66b"/><rect class="lit" x="984" y="500" width="46" height="34" rx="3" stroke="#6b4331" stroke-width="5"/>
  <g class="bo"><rect x="1168" y="494" width="92" height="104" rx="6" fill="#7a5236"/><rect x="1175" y="501" width="78" height="90" rx="3" fill="#2f3a3a"/><text class="bo__t" x="1214" y="521" text-anchor="middle">Came to eat</text><text class="bo__n" x="1214" y="561" text-anchor="middle">84</text><g class="bo__s"><path d="M1190 577l4 4 8-9" fill="none" stroke="#9be0b0" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><text class="bo__t" x="1207" y="581">Ingrid</text></g></g>`;

const world = `<defs><linearGradient id="hh-sky" x1="0" y1="0" x2="0" y2="1"><stop offset=".66" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="hh-glow"><stop offset="0" stop-color="#ffd98a" stop-opacity=".8"/><stop offset="1" stop-color="#ffd98a" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-900" width="9000" height="1440" fill="url(#hh-sky)"/><circle class="sun" r="42"/><g class="clouds">${each([[-260, 180, 1], [300, 120, 0.8], [980, 190, 0.7], [1620, 150, 1.1]], ([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 40c-14-22 14-34 34-24 10-34 66-30 72 0 30-8 52 10 42 24z"/>`)}</g>
  <path d="M-3000 640V436q300-46 700-18t800-22 760 20 700-34 640 30 700-26 800 28 900-10 1700 8v240z" fill="var(--wood)"/><path d="M-3000 700V482q500-50 1100-26t1160-34 900 36 760-30 800 34 900-26 2380 20v240z" fill="var(--heath-1)"/>
  <path d="M-3000 800V560q700-60 1500-34t1500-24q300-70 620-42 420 40 700 38t1100 14 1300-20 2280 10v300z" fill="var(--heath-2)"/><path d="M620 470q-60 40-130 76T366 640 330 740" fill="none" stroke="var(--water)" stroke-width="22" stroke-linecap="round"/>
  <path d="M-3000 1000V640q800-40 1700-14t1400-20 900 18 800-20 1200 14 1500-10 2500 6v1800H-3000z" fill="var(--heath-3)"/>
  ${birch(-120, 560, 1)}${birch(-40, 580, 1.25)}${birch(60, 560, 0.8)}${birch(1450, 590, 1.2)}${birch(1540, 610, 1.5)}${birch(800, 520, 0.55)}${birch(846, 524, 0.7)}${birch(-420, 600, 1.3)}${birch(1840, 600, 1.1)}
  <path class="tu" d="${tufts(80, 3, 560, 70, 0.7)}"/><path class="tu" d="${tufts(110, 8, 650, 420, 1.2)}"/>
  <path d="M396 462 418 462C424 508 520 520 540 570 566 626 620 640 700 676 780 664 850 664 990 636L1010 700C860 720 780 724 700 744 640 770 560 770 470 772L300 776 300 736C420 732 520 730 590 706 540 676 508 640 496 584 480 530 396 520 396 462z" fill="var(--path)"/><path d="M420 480q100 40 112 96 20 60 140 110" fill="none" stroke="#fff" stroke-width="3" stroke-dasharray="2 14" stroke-linecap="round" opacity=".5"/>
  <g class="bus" transform="translate(352 456)"><rect x="-46" y="-44" width="84" height="36" rx="8" fill="#4f9aa8"/><path d="M-38-38h16v14h-16zM-16-38H0v14h-16zM6-38h16v14H6z" fill="#e6f4f2"/><circle cx="-28" cy="-7" r="8" fill="#2f2733"/><circle cx="20" cy="-7" r="8" fill="#2f2733"/></g>
  ${gate('hill', 407, 482, 0.72, [97, 96, 95])}<path d="M472 596q46-34 92-2l-4 18q-42-26-84 2z" fill="#a9754a"/><path d="M470 590v-26M518 574v-26M566 588v-26M466 566q50-34 104 0" fill="none" stroke="#7a5236" stroke-width="6" stroke-linecap="round"/>${gate('bridge', 536, 606, 0.86, [92, 91, 90])}
  <path d="M20 768q-10-52 110-60t230 8q90 14 84 50-6 42-190 46T20 768z" fill="var(--water)"/><path d="M60 768q40-10 80 0M220 742q34-8 68 0M300 786q30-8 60 0" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".6"/>
  ${HOUSE}
  <g class="oldsign"><path d="M-20 0q0-20 22-20t22 20z" fill="#8f8a94"/><path d="M0-14v-126" stroke="#7a5236" stroke-width="11" stroke-linecap="round"/><path d="M-26-150 78-138 96-116 74-100-28-112z" fill="#b98a5a"/><text transform="translate(26 -118) rotate(6)" text-anchor="middle">Pies</text></g>
  <g class="own"><path d="M0 0v-104" stroke="#8a5a34" stroke-width="16" stroke-linecap="round"/><rect x="-15" y="-86" width="30" height="58" rx="8" fill="#c98f52"/><path d="M-20-80h8M-20-68h8M-20-56h8M-20-44h8M12-80h8M12-68h8M12-56h8M12-44h8" stroke="#6b4331" stroke-width="3" stroke-linecap="round"/></g>
  <g class="sg"><g class="sg__in"><path d="M0 0v-214" stroke="#fff6e4" stroke-width="13" stroke-linecap="round"/><circle cy="-218" r="9" fill="#ffd66b"/><path class="wool" d="M-9-74q-10-4-6-12 2-8 10-6 8-6 14 2 8 4 2 12-6 8-20 4z" fill="#c9c3cc"/>${board('r')}${board('l')}<g class="sg__tag"><path d="M0-128l14 10" stroke="#4a3528" stroke-width="2"/><rect x="10" y="-122" width="76" height="26" rx="5" fill="#fff"/><text x="48" y="-104" text-anchor="middle">Tuesday</text></g></g></g>
  ${sheep}
  <g class="look">${put(robot('claude'), -38, -99, 76)}</g>
  <g class="ingrid">${put(person({ hair: 'bun', tint: 5, skin: 0, cloth: '#e0a63a' }, { full: true, arm: 'hold', hold: `<g transform="translate(114 98)"><ellipse cy="4" rx="28" ry="5" fill="#fff"/><g transform="translate(0 -8) scale(1.1)">${pie}</g></g>` }), -42, -168, 84)}</g>
  ${gate('table', 842, 708, 0.86, [86, 38, 84])}
  <g class="eaters">${each(EATERS, ([who, x]) => put(person(who, { full: true }), x - 31, 588, 62))}</g>
  ${each(WALKERS, ([who, px, py, tx, ty], i) => `<g class="wa" style="--i:${i};--px:${px}px;--py:${py}px;--tx:${tx}px;--ty:${ty}px">${put(person(who, { full: true }), -31, -124, 62)}</g>`)}
  <g class="count count--1">${put(robot('claude'), -38, -99, 76)}</g><g class="count count--2">${put(robot('codex'), -38, -99, 76)}</g>
  <g class="tb">${table(868, 240)}</g>${table(1126, 190)}
  ${plates('before', 936, 17, 'Sat to Mon')}${plates('since', 1040, 8, 'Tue to Thu')}${plates('now', 990, 16, 'Friday')}<g class="served">${food(902)}${food(966)}${food(1030)}${food(1082)}</g><g class="served served--2">${food(1172)}${food(1210)}${food(1268)}</g>
  <g class="till" transform="translate(1372 712)"><path d="M-44 0v-58h96V0z" fill="#b27c4d"/><path d="M-50-64H58v12H-50z" fill="#8f6242"/><g class="till__d"><path d="M-30-76h62v12h-62z" fill="#3a4a55"/><path d="M-24-74h50v5h-50z" fill="#ffd66b"/></g><path d="M-34-66v-26l12-22h44l12 22v26z" fill="#4d6473"/><rect x="-16" y="-108" width="32" height="14" rx="2" fill="#d8f0e2"/><path d="M-20-86h40M-20-77h40" stroke="#fff" stroke-width="5" stroke-dasharray="6 5"/></g>
  <g class="asker">${put(robot('antigravity'), -38, -99, 76)}</g>
  ${duck(0)}${duck(1)}${duck(2)}<path d="M20 830q14-50 6-96M34 832q20-40 24-76M10 830q-6-34-22-60M418 818q-8-40 2-80M432 820q14-34 30-54" fill="none" stroke="#6f8f55" stroke-width="6" stroke-linecap="round"/><path d="M26 738v-22M58 760v-20M420 742v-22" stroke="#7a5236" stroke-width="9" stroke-linecap="round"/>
  ${bush(410, 880, 1.5)}${bush(800, 880, 1.3)}${bush(960, 880, 1.7)}${bush(1240, 840, 1.3)}${bush(180, 890, 1.6)}${bush(-140, 820, 1.4)}${bush(1500, 800, 1.5)}${bush(720, 560, 0.5)}${bush(270, 610, 0.7)}${bush(1640, 660, 0.9)}
  <rect class="night" x="-3000" y="-900" width="9000" height="3000"/><g class="lights"><path d="M838 602Q900 640 960 586M960 586Q1040 640 1140 600T1340 600" fill="none" stroke="#3a2a3f" stroke-width="3"/>${each([[866, 614], [900, 619], [934, 608], [994, 604], [1030, 615], [1066, 616], [1102, 610], [1176, 594], [1212, 597], [1248, 603], [1284, 606], [1318, 604]], ([x, y]) => `<circle cx="${x}" cy="${y + 7}" r="6"/>`)}<circle cx="1100" cy="620" r="330" fill="url(#hh-glow)" class="lights__g"/></g>`;

const over = [
  say('q q--where', 1040, 570, 'Where is everybody?'), say('q q--ducks', 236, 584, 'No pies here.'),
  say('q q--turns', 536, 700, 'Wool. She rubs, it turns.'),
  choice('fix', 792, 576, 'fix=old', 'Put the old signpost back up instead of giving the sheep a post of its own', '<b>What now?</b><span><i class="fix__n">A post for the sheep</i><i class="fix__o">The old sign back</i></span>'),
  say('q q--c1', 916, 604, '84.'), say('q q--c2', 1068, 590, 'I get 84, too.'),
  say('q q--many', 966, 580, 'Busy today?'), say('q q--said', 1090, 526, '84 so far.'),
  `<div class="st-say q ask" data-xy="1396 590"><b class="ask__q">May I look in the till?</b><b class="ask__t">Thanks. Only looking.</b><button type="button" data-set="till=1" aria-pressed="false" aria-label="Let the helper look into the till this once"><span class="ask__y">Yes, this once</span><span class="ask__n">Close it again</span></button></div>`,
  say('q q--full', 1010, 588, 'Twelve more are coming.'), say('q q--shake', 1010, 588, 'Why is the table shaking?'),
].join('');

export default {
  title: 'Your number dropped.\nSee since when.',
  lede: 'See how far people get before and after each release. When a number falls past your limit, a session looks for the cause with the figures in front of it. And your agents answer with the numbers you have checked.',
  alt: 'A purple heath with a footpath. At the fork a sheep rubs its back on a new signpost, and the arrow turns away from the pie house. The walkers end up at a duck pond, and Ingrid stands in front of empty tables.',
  open: { focus: [120, 440, 1180, 350], phone: [440, 450, 480, 350] },
  intro: { focus: [40, 360, 1290, 470], phone: [300, 400, 640, 420] },
  steps: [
    { at: 'Tuesday, 9 am', focus: [310, 340, 1030, 460], phone: [330, 400, 640, 400], says: 'Ingrid counts who comes along her path: at the bus, on the bridge and at her tables. Then she puts up a much prettier signpost.',
      shot: { kind: 'demo', id: 'marketing/measure', ar: 1.6, w: 900, alt: 'Live visitors and a signup funnel compared between two releases.' } },
    { at: 'Friday, 10 am', focus: [250, 380, 860, 440], phone: [430, 440, 600, 380], says: 'As many set out as before, and half of them never arrive. The two piles of plates say since when. A helper goes to look at the signpost and finds wool on it.',
      shot: { id: 'data-views/ask', size: [2880, 1800], crop: [2140, 690, 730, 500], alt: 'A session that looked into a drop: it compared v1.4.1 with v1.4.2, found that a required postcode field makes the form fail in Safari, and offers to open a fix session.' } },
    { at: 'Friday, 8 pm', focus: [840, 330, 540, 410], phone: [850, 420, 440, 320], says: 'How many came to eat? Two helpers count the plates, one after the other. Both say the same, so Ingrid signs the number and hangs it by the door.',
      shot: { id: 'data-views/save', size: [2880, 1800], crop: [920, 280, 1060, 590], alt: 'Save this query: MRR by month, what it answers, who can use it, and the Verified switch turned on.' } },
    { at: 'Saturday, 1 pm', focus: [840, 330, 690, 410], phone: [1010, 430, 510, 320], says: 'Whoever asks, and whoever they ask: the number is the one by the door. For the till they have to ask Ingrid.',
      shot: { crop: [226, 238, 716, 312] } },
  ],
  end: { at: 'Saturday, 8 pm', focus: [420, 340, 940, 470], phone: [800, 400, 540, 340], title: 'The tables are full, and Ingrid knows why.', text: 'She has the day it began, the reason in writing and one number everybody trusts. The next pretty idea goes up with the counters already running.' },
  close: 'What changed on Tuesday?',
  world, over,
};
