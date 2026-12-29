// Project context: the first day on Rosa's farm. Whoever is new gets bitten by the goose and loses a hat to Berta the goat, because everybody here
// knows and nobody says so. In one evening Rosa writes it on cards, and they go into the pocket of every bib on the hook, from the top, as many as
// fit. Whoever wants the tractor first (data-tractor on the stage) sees next morning what no longer fitted.
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const ROSA = { hair: 'curls', tint: 1, skin: 3, cloth: '#e3a22b' }, THEO = { hair: 'swoop', tint: 2, skin: 0, cloth: '#7fa9c9' }, INES = { hair: 'bob', tint: 5, skin: 5, cloth: '#a9568a' }, KID = { hair: 'bun', tint: 0, skin: 2, cloth: '#e8694f' }, DAD = { hair: 'bald', tint: 1, skin: 2, cloth: '#5b7fa8', extra: 'beard' };
/** The goose, looking to the right, her feet on 0,0. */
const goose = (s = 1) => `<g transform="scale(${s})"><path d="M-4-20V-2h12M12-20V-2h12" fill="none" stroke="#ef8f2f" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="M-58-62Q-34-70-6-66 26-62 42-78L62-62Q64-14 8-14-34-14-58-62z" fill="#fff"/><g class="gs__n"><path d="M42-60V-104Q42-124 59-124 76-124 76-107 76-95 63-93L62-60z" fill="#fff"/><path class="gs__b" d="M74-113l24 5-24 8z" fill="#ef8f2f"/><circle cx="64" cy="-110" r="3" fill="#20242c"/><path class="gs__a" d="M56-119l12 5" stroke="#20242c" stroke-width="3" stroke-linecap="round"/></g><path class="gs__w" d="M-40-46Q-10-66 26-48 14-22-12-26-30-30-40-46z" fill="#dfe6ea"/></g>`;
/** A goat, looking to the left. */
const goat = (coat, patch, extra = '') => `<path d="M-32-34V-4M-18-34V-4M24-34V-4M38-34V-4" stroke="${coat}" stroke-width="9"/><path d="M-32-7v7M-18-7v7M24-7v7M38-7v7" stroke="#3a2f2a" stroke-width="9"/><path d="M48-76q14-8 12-20-12 2-20 14z" fill="${coat}"/><path d="M-46-72Q-46-86-30-86H34Q50-86 50-66V-46Q50-28 32-28H-30Q-46-28-46-46z" fill="${coat}"/><path d="M4-86h30q16 0 16 20v14Q22-50 4-86z" fill="${patch}"/>
  <g class="gt__h"><path d="M-44-126q4-22 22-24M-52-126q-2-20 10-26" fill="none" stroke="#8a7a66" stroke-width="6" stroke-linecap="round"/><path d="M-20-66-30-118Q-34-130-52-128-62-126-68-114L-84-102Q-88-92-78-88L-58-90-46-62z" fill="${coat}"/><path d="M-34-120l24-4-18 16z" fill="${patch}"/><path d="M-74-88q2 14 10 20 2-10 0-20z" fill="#cbbfa9"/><path d="M-62-113h9" stroke="#20242c" stroke-width="4" stroke-linecap="round"/><path class="gt__j" d="M-84-95l14 1" stroke="#7a6a5a" stroke-width="2.400"/>${extra}</g>`;
const HAT = (c = '#e8c46a', bite = false) => `<g><ellipse rx="42" ry="9" fill="${c}"/><path d="M-22-4q2-24 22-24t22 24z" fill="${c}"/><path d="M-22-7q22 7 44 0v6q-22 6-44 0z" fill="#c23a3a"/>${bite ? '<path d="M46-12q-14 4-10 10-8 2-4 10h16z" fill="var(--bite, #fffaf0)"/>' : ''}</g>`;
const pail = (c) => `<g><path d="M-20-32h40l-5 32h-30z" fill="${c}"/><ellipse cy="-32" rx="20" ry="5" fill="#fff" opacity=".55"/><path d="M-20-32q20-32 40 0" fill="none" stroke="#5c6470" stroke-width="3"/></g>`;
const RED = '#d8483b', BLUE = '#2f7fb8', YELLOW = '#f0bd35';
/** One card on the line: 72 by 88, its peg at 0,0. */
const card = (i, x, pic) => `<g class="cd cd--${i}" style="--x:${x}px"><g class="cd__in"><rect x="-36" y="-2" width="72" height="88" rx="5" fill="#fffaf0"/>${pic}<path d="M-4-10h8v20h-8z" fill="#b98350"/></g></g>`;
const PICS = [
  `<path d="M-33 16h66v68h-66z" fill="#cfe6ea"/><g transform="translate(-6 80)">${goose(0.46)}</g><text x="-14" y="36" text-anchor="middle">Hi!</text>`,
  each([[RED, -20, 50], [BLUE, 20, 50], [YELLOW, 0, 78]], ([c, x, y]) => `<g transform="translate(${x} ${y}) scale(.74)">${pail(c)}</g>`),
  `<g transform="translate(6 82) scale(.32)">${goat('#c98f5a', '#fff')}</g><text x="0" y="28" text-anchor="middle">Baby</text>`,
  `<g transform="translate(-2 56) scale(.68)">${HAT('#e8c46a', true)}</g><path d="M-24 74 24 24" stroke="${RED}" stroke-width="6" stroke-linecap="round"/>`,
];
const TINT = ['#cfe6ea', '#f6c7bd', '#f3dfae', '#e8c46a'];
/** Bib overalls on a hook, 88 wide, with the pocket everything goes into. What sticks out of it is what somebody will know. */
const bib = (cls = '') => `<g class="bib ${cls}"><path d="M-22 0-30 40M22 0l8 40" stroke="#2f5680" stroke-width="10" stroke-linecap="round"/><path d="M-42 36q42-10 84 0v112q-42 14-84 0z" fill="#3f6ea3"/><g class="bib__c">${each(TINT, (c, i) => `<g transform="rotate(${-12 + i * 8} 0 150)"><rect x="${-34 + i * 16}" y="${58 - (i % 2) * 5}" width="20" height="50" rx="2" fill="#fffaf0"/><rect x="${-34 + i * 16}" y="${58 - (i % 2) * 5}" width="20" height="12" rx="2" fill="${c}"/></g>`)}</g><g class="bib__t"><path d="M-24 90V40q0-16 16-16H6q14 0 14 14t14 14 12 14v26" fill="none" stroke="#fffaf0" stroke-width="20"/><path d="M-32 70h16M-32 58h16M-32 46h16M4 34v14M-6 20v-6M30 58l10-8" stroke="#8d8577" stroke-width="2.400"/></g><path d="M-34 84h68v42q-34 12-68 0z" fill="#5686bd"/><path d="M-30 89h60v34" fill="none" stroke="#a9c6e6" stroke-width="2" stroke-dasharray="4 4"/><circle cx="-29" cy="42" r="4" fill="#f0bd35"/><circle cx="29" cy="42" r="4" fill="#f0bd35"/></g>`;
const worn = (x, y, s) => `<g class="worn" transform="translate(${x} ${y}) scale(${s})">${bib()}</g>`;
const hat = (x, y, s) => `<g class="hat" transform="translate(${x} ${y}) scale(${s})">${HAT()}</g>`;
const helper = (i, id) => `<g class="nu nu--${i}"><g class="nu__b">${put(robot(id), -42, -109, 84)}${worn(0, -61, 0.36)}${hat(0, -96, 0.86)}</g></g>`;
const hen = (x, y, c) => `<g transform="translate(${x} ${y})"><path d="M-3-8V0M5-8V0" stroke="#ef8f2f" stroke-width="3"/><path d="M-22-30q2 24 24 24 20 0 18-26l-4-14q-8-4-10 4-2 10-14 8-8-2-14 4z" fill="${c}"/><path d="M12-46q2-8 6-2 4-6 5 2z" fill="${RED}"/><path d="M20-40l9 3-9 3z" fill="#ef8f2f"/><circle cx="16" cy="-39" r="1.800" fill="#20242c"/></g>`;
const tree = (x, y, s, c = 'var(--tree)') => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0v-60" stroke="#6b4a33" stroke-width="12"/><circle cy="-104" r="50" fill="${c}"/><circle cx="-36" cy="-78" r="32" fill="${c}"/><circle cx="36" cy="-80" r="34" fill="${c}"/></g>`;
const sheep = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-8 0v-8M8 0v-8" stroke="#3a3236" stroke-width="4"/><path d="M-20-14a9 9 0 0 1 6-14 11 11 0 0 1 20-3 10 10 0 0 1 14 12q0 12-12 12h-20q-8 0-8-7z" fill="#fff"/><ellipse cx="22" cy="-20" rx="7" ry="9" fill="#3a3236"/></g>`;
/** Grass and flowers in front. */
const TUFTS = [...Array(46)].map((_, i) => [-500 + ((i * 167) % 2900), 826 + ((i * 59) % 170)]);

const world = `<defs><linearGradient id="fm-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="fm-lamp"><stop offset="0" stop-color="#ffdf94" stop-opacity=".9"/><stop offset=".5" stop-color="#ffd27a" stop-opacity=".34"/><stop offset="1" stop-color="#ffd27a" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1000" width="9000" height="1600" fill="url(#fm-sky)"/><g class="stars">${each([...Array(70)], (_, i) => `<circle cx="${(i * 397) % 3600 - 700}" cy="${(i * 211) % 560 - 260}" r="${1.4 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="44"/><g class="moon"><circle r="36" fill="#fdf3cf"/><circle cx="-11" cy="-8" r="6" fill="#eadfb4"/><circle cx="12" cy="11" r="5" fill="#eadfb4"/></g>
  <path d="M-3000 620V420Q-2300 260-1600 400T-300 370Q300 230 1000 380T2300 330Q3000 220 3700 380T6000 340V620z" fill="var(--far)"/><path d="M-3000 660V520Q-2000 380-1100 500T500 470Q1200 380 1900 500T3300 470Q4400 400 6000 500V660z" fill="var(--mid)"/>
  ${sheep(80, 520, 0.8)}${sheep(170, 506, 0.7)}${sheep(1320, 470, 0.7)}${sheep(1440, 478, 0.8)}${sheep(2020, 520, 0.8)}${tree(-280, 600, 1)}${tree(-130, 610, 0.75)}${tree(1840, 606, 1.050)}${tree(1980, 612, 0.750)}${tree(2220, 610, 1)}
  <path class="mist" d="M-3000 560q900-40 1800 0t1800-8 1800 8 1800-6 1800 6v70H-3000z"/>
  <path d="M-3000 632Q-1400 590 200 620T3000 612 6000 620V2400H-3000z" fill="var(--grass)"/><path d="M-3000 706Q-900 676 300 690T1900 684 6000 700V796Q3600 770 1900 768T300 782-3000 800z" fill="var(--lane)"/><path d="M-3000 820Q-800 790 700 800T3000 796 6000 820V2400H-3000z" fill="var(--grass-2)"/><path d="${each(TUFTS, ([x, y], i) => `M${x} ${y}v-18${i % 3 ? `M${x} ${y}q-2-12-8-16M${x} ${y}q2-12 8-16` : ''}`)}" fill="none" stroke="var(--mid)" stroke-width="3" stroke-linecap="round"/>${each(TUFTS, ([x, y], i) => (i % 3 ? '' : `<circle cx="${x}" cy="${y - 20}" r="6" fill="${['#fff', '#f0bd35', '#e58aa8'][(i / 3) % 3]}"/>`))}
  <g class="barn"><path d="M470 700V372L620 226H930L1080 372V700z" fill="#b4463c"/><path d="M470 440h610M470 508h610M470 576h610M470 644h610" stroke="#9c3a32" stroke-width="3"/><path d="M448 384 612 214H938L1102 384" fill="none" stroke="#4c3530" stroke-width="20" stroke-linejoin="round" stroke-linecap="round"/><path d="M470 700V366M1080 700V366" stroke="#fbf1e0" stroke-width="10"/><path d="M718 246h114v84H718z" fill="#3a2622"/><path d="M724 330q6-44 28-36 8-22 28-10 26-12 30 14 16 4 16 32z" fill="#e6bd55"/><path d="M718 246h114v84H718z" fill="none" stroke="#fbf1e0" stroke-width="8"/><g class="hayhen">${hen(790, 306, '#fff')}</g></g>
  <path d="M506 392Q770 410 1042 392" fill="none" stroke="#fbf1e0" stroke-width="3.400"/><g class="hooks">${each([590, 726, 862], (x) => `<path d="M${x - 20} 500v-10M${x + 20} 500v-10" stroke="#3a2622" stroke-width="5" stroke-linecap="round"/>`)}</g>
  ${each([590, 726, 862], (x, i) => `<g class="hung" transform="translate(${x} 496)">${bib()}</g>`)}
  ${each([[1, 546], [2, 634], [3, 722], [4, 810]], ([i, x]) => card(i, x, PICS[i - 1]))}
  <g class="roll" transform="translate(62 0)"><path class="roll__p" d="M898 392h68V700q0 16 16 16h196q14 0 14 14t-14 14H966q-68 0-68-52z" fill="#fffaf0"/><path class="roll__l" d="M910 446h44M910 460h38M910 474h44M910 488h30M910 502h44M910 516h40M910 530h44M910 544h34M910 558h44M910 572h42M910 586h44M910 600h36M910 614h44M910 628h40M910 642h44M910 656h32M990 728h40M1040 728h28M1080 728h46" stroke="#b5ab98" stroke-width="3"/><text x="932" y="430" text-anchor="middle">Tractor</text><path d="M928 382h8v20h-8z" fill="#b98350"/><circle cx="1184" cy="726" r="17" fill="#fffaf0"/><circle cx="1184" cy="726" r="10" fill="none" stroke="#b5ab98" stroke-width="3"/></g>
  <g class="env" transform="translate(902 432)"><rect x="-38" y="-24" width="76" height="52" rx="4" fill="#f3d9a6"/><path d="M-38-24 0 8 38-24" fill="none" stroke="#c39a55" stroke-width="3"/><circle cy="6" r="9" fill="${RED}"/><path d="M-3-34h6v16h-6z" fill="#b98350"/><g transform="translate(-20 18)"><path d="M-10-4l9-7 11 7v7h-20z" fill="#c9824a"/></g></g>
  <path d="M1080 350h30v18" fill="none" stroke="#3a2622" stroke-width="5"/><path d="M1096 368h28l6 18h-40z" fill="#3a2622"/><circle class="bulb" cx="1110" cy="392" r="9"/><circle class="glow" cx="1110" cy="392" r="460" fill="url(#fm-lamp)"/>
  <g class="fence" stroke="#fbf1e0" stroke-linecap="round"><path d="M1240 646H1640M1240 676H1640" stroke-width="9"/><path d="M1252 624v76M1330 624v76M1410 624v76M1490 624v76M1570 624v76M1636 624v76" stroke-width="12"/></g>
  <g class="post"><path d="M1262 712V566" stroke="#7a5230" stroke-width="16"/><path d="M1240 562h44v10h-44z" fill="#7a5230"/></g>
  <g class="high">${each([558, 542, 526], (y) => `<g transform="translate(1262 ${y}) scale(.8)">${HAT()}</g>`)}</g>
  <g class="kids"><g transform="translate(1530 706) scale(.52)">${goat('#c98f5a', '#fff')}</g><g transform="translate(1596 712) scale(-.46 .46)"><g class="hop">${goat('#fff', '#6f5a4c')}</g></g></g>
  <g class="sign" transform="translate(1690 716)"><path d="M0 0v-150" stroke="#7a5230" stroke-width="11"/><path d="M-92-166H74l22 22-22 22H-92z" fill="#fffaf0"/><text class="sign__a" x="-8" y="-137" text-anchor="middle">Juvenile caprines</text><path class="sign__x" pathLength="1" d="M-82-146q40 8 74 0t74 2" fill="none" stroke="${RED}" stroke-width="6" stroke-linecap="round"/><text class="sign__b" x="-8" y="-135" text-anchor="middle">Baby goats</text></g>
  <g class="guests">${put(person(DAD, { full: true }), 1776, 552, 84)}${put(person(KID, { full: true, arm: 'up' }), 1742, 622, 54)}</g>
  <g class="pails"><g class="pl pl--1" transform="translate(1186 800)">${pail(RED)}</g><g class="pl pl--2" transform="translate(1306 738)">${pail(BLUE)}</g><g class="pl pl--3" transform="translate(1476 736)">${pail(YELLOW)}</g></g>
  <g class="hens">${hen(1130, 802, '#b5652f')}${hen(1236, 808, '#fff')}</g>
  <g class="oops">${put(robot('opencode'), 1220, 460, 82)}<g class="worn" transform="translate(1261 510) scale(.36)">${bib()}</g></g>
  <g class="berta"><g class="berta__in">${goat('#f3ece0', '#8a6248', `<g class="mo mo--hat" transform="translate(-92 -88) rotate(-20) scale(.8)">${HAT('#e8c46a', true)}</g><g class="mo mo--sock" transform="translate(-86 -94)"><path d="M-8 0h16v28q0 6-6 7l-20 3q-8 0-4-9l14-5z" fill="#fff"/><path d="M-8 4h16M-8 12h16" stroke="${RED}" stroke-width="4"/></g><g class="mo mo--brush" transform="translate(-84 -93) rotate(18)"><path d="M0 0h-34" stroke="#b98350" stroke-width="6" stroke-linecap="round"/><path d="M-34-7h-18q-6 7 0 14h18z" fill="${BLUE}"/></g><g class="mo mo--flower" transform="translate(-84 -93)"><path d="M0 0q-14 2-26-6" fill="none" stroke="#4f8a4a" stroke-width="4"/><circle cx="-30" cy="-8" r="9" fill="#fff"/><circle cx="-30" cy="-8" r="4" fill="#f0bd35"/></g>`)}</g></g>
  <g class="goose">${goose(0.94)}</g>
  <g class="ines">${put(person(INES, { full: true, arm: 'hold', hold: '<g class="ines__e"><path d="M96 92h40v28H96z" fill="#f3d9a6"/><path d="M96 92l20 16 20-16" fill="none" stroke="#c39a55" stroke-width="2.400"/></g>' }), -42, -168, 84)}</g>
  <g class="rosa">${put(person(ROSA, { full: true, arm: 'hold', hold: '<g class="pen"><path d="M112 112 126 82" stroke="#d8483b" stroke-width="7" stroke-linecap="round"/></g><g class="tea"><path d="M110 94h20v18q0 6-6 6h-8q-6 0-6-6z" fill="#fff"/><path d="M130 99q9 0 9 6t-9 6" fill="none" stroke="#fff" stroke-width="3.400"/></g>' }), -42, -168, 84)}</g>
  ${helper(1, 'claude')}<g class="nu nu--2"><g class="nu__b">${put(person(THEO, { full: true }), -42, -168, 84)}${worn(0, -112, 0.42)}${hat(0, -146, 0.84)}</g></g>${helper(3, 'codex')}
  <rect class="night" x="-3000" y="-1000" width="9000" height="3400"/>`;

const over = [
  say('q q--told', 1261, 448, 'Nobody told me!'), say('q q--honk', 1186, 584, 'HONK!'), say('q q--everybody', 1010, 536, 'But everybody knows that.'),
  say('q q--hello', 1010, 536, 'Good morning, Gertrude.'), say('q q--blue', 980, 536, 'Blue is Berta’s. Always.'), say('q q--where', 1800, 540, 'Where are the baby goats?'),
  choice('trac', 994, 684, 'tractor=1', 'Put the paper about the tractor first', '<b class="trac__a">Tractor first?</b><b class="trac__b">No, tractor last</b>'), say('q q--shut', 1186, 536, 'It won’t open.'), say('q q--yours', 1050, 546, 'Here’s one for you.'),
  say('q q--morn', 1030, 596, 'Good morning, Gertrude.'), say('q q--gears', 726, 520, 'It has four gears!'), say('q q--ow', 1030, 560, 'Ow! Who’s that?'),
  say('q q--way', 1640, 536, 'Baby goats? This way!'), say('q q--word', 1050, 540, 'I haven’t said a word.'), say('q q--1987', 1640, 536, 'It was built in 1987.'), say('q q--well', 1060, 540, 'Well. They know the tractor.'),
].join('');

export default {
  title: 'First day here.\nKnows the ropes.',
  lede: 'Save the brand kit, design system, SEO kit and Project Memory once, in the order and budget you choose. Every associated coding session starts with the Project Context it can access.',
  alt: 'A small farm in green hills. A newcomer has climbed a post to get away from the goose, and the goat is eating his hat. In one evening Rosa writes down what everybody here knows, on cards that go into the pocket of every bib. The next morning three newcomers greet the goose by name.',
  open: { focus: [900, 396, 720, 358], phone: [960, 390, 480, 370] },
  intro: { focus: [900, 380, 640, 390], phone: [960, 380, 480, 380] },
  steps: [
    { at: '5 pm', focus: [500, 360, 740, 400], phone: [506, 372, 710, 390], says: 'Gertrude the goose wants a proper good morning. Everybody here knows that, so nobody says it. Rosa puts it on a card and hangs it up.' },
    { at: '6 pm', focus: [880, 370, 660, 390], phone: [926, 380, 520, 440], says: 'Second card. Red is for the hens, blue is Berta’s, yellow is for the little ones. Mix them up once, and you never will again.' },
    { at: '7 pm', focus: [1290, 380, 580, 380], phone: [1420, 390, 440, 370], says: 'No visitor has ever asked for a juvenile caprine. Rosa writes down the words people really use. Whoever minds the gate gets that card, too.' },
    { at: '9 pm', focus: [490, 350, 720, 410], phone: [520, 376, 520, 370], says: 'Card four: why hats come off near Berta. Then into every pocket, from the top, as many as fit. All about the tractor doesn’t. Unless you want it first.' },
    { at: '9:30 pm', focus: [640, 350, 640, 410], phone: [900, 370, 360, 390], says: 'The apple cake recipe hangs there, too, in an envelope. Ines from next door can see it, but it stays shut for her. Rosa gives her one of her own.' },
    { at: '6 am', focus: [500, 350, 740, 410], phone: [672, 380, 570, 380], says: 'Three bibs from the hook, and three who have never been here say good morning to Gertrude. One only paints the fence. He leaves a card behind.' },
  ],
  end: { at: '8 am', focus: [990, 420, 860, 400], phone: [1240, 430, 600, 400], title: 'Rosa hasn’t said a word all morning.', text: 'She wrote it down once, in one evening. Whoever comes tomorrow finds it in the pocket, and when something changes, Rosa changes one card.' },
  close: 'What does everybody know at your place?',
  world, over,
};
