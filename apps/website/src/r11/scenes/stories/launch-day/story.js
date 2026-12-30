// Launch day: Eleni has painted a board you put your head through, on the quay of a very small island. She tries it with a tall one and a small
// one, three birds take the news out to sea at nine, and at twenty to ten a ship as wide as the bay turns round. The board stands there eight times
// then, one of them hangs upside down, somebody asks about a photo on paper, and in the evening it's her turn (data-face, data-gran on the stage).
import { choice, person, put, robot, say, sign, somebody } from '../parts.js';
import { mini } from '../crowd.js';
import { MARKS } from '../../../engines/marks-r11.js';

const each = (list, draw) => list.map(draw).join('');
const ELENI = { hair: 'curls', tint: 1, skin: 4, cloth: '#e0523f' };
/** Everything a board has round its hole, and nothing where the face is. */
const HOLE = 'M-17.500-133a17.500 21 0 1 0 35 0a17.500 21 0 1 0-35 0z';
const around = (d, fill, more = '') => `<path d="${d}${HOLE}" fill="${fill}" fill-rule="evenodd"${more}/>`;
const FACES = {
  mermaid: `${around('M-31-96C-52-190 52-190 31-96L38-62Q28-74 22-96h-44Q-28-74-38-62z', '#e8743b')}<path d="M-22-96Q0-104 22-96l-5 28h-34z" fill="#f3cfb3"/><circle cx="-9" cy="-86" r="8" fill="#8d6bd1"/><circle cx="9" cy="-86" r="8" fill="#8d6bd1"/><path d="M-17-70Q0-62 17-70 24-46 46-50 40-36 18-38-14-40-17-70z" fill="#2f9f8b"/><path d="M40-46q6-20 18-20-2 12-6 18 8 2 6 14-14 2-18-12z" fill="#2f9f8b"/><path d="M-10-61q5 5 10 0t10 0M-3-51q6 5 12 0t10 1" fill="none" stroke="#7cd0bd" stroke-width="2.400"/><path d="M-50-52q8-9 16 0t-8 12-8-12z" fill="#f2b632"/>`,
  crab: `<path d="M-34-126Q-54-140-46-160M34-126Q54-140 46-160" fill="none" stroke="#d8483b" stroke-width="7" stroke-linecap="round"/><path d="M-58-166q2-18 18-16l-6 11 10 4q-2 12-12 10-10 0-10-9zM58-166q-2-18-18-16l6 11-10 4q2 12 12 10 10 0 10-9z" fill="#d8483b"/><path d="M-10-158v-14M10-158v-14" stroke="#d8483b" stroke-width="4"/><circle cx="-10" cy="-176" r="6" fill="#fff"/><circle cx="10" cy="-176" r="6" fill="#fff"/><circle cx="-9" cy="-175" r="2.600" fill="#221d1b"/><circle cx="11" cy="-175" r="2.600" fill="#221d1b"/>${around('M-46-128C-46-176 46-176 46-128S24-88 0-88-46-80-46-128z', '#e2513f')}<path d="M-30-94l-20 16-4 16M-18-88l-12 20-2 16M30-94l20 16 4 16M18-88l12 20 2 16" fill="none" stroke="#d8483b" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
  strong: `<path d="M-50-172H50" stroke="#3b3340" stroke-width="5"/><circle cx="-48" cy="-172" r="11" fill="#3b3340"/><circle cx="48" cy="-172" r="11" fill="#3b3340"/><path d="M-20-96Q-44-100-40-128L-33-168M20-96Q44-100 40-128L33-168" fill="none" stroke="#e0a87e" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>${around('M-20-120C-20-164 20-164 20-120S-20-84-20-120z', '#7a4a26')}<path d="M-26-98Q0-110 26-98L20-62H-20z" fill="#e0a87e"/><path d="M-20-88Q-12-100-14-104h8Q0-90 6-104h8Q12-100 20-88l1 28q-10 8-21 8t-21-8z" fill="#fbf5ea"/><path d="M-20-83h41M-21-72h42M-21-61h42" stroke="#d8483b" stroke-width="5"/><path d="M-12-54v12M12-54v12" stroke="#e0a87e" stroke-width="11"/>`,
};
/** The board: its feet on 0,0, 118 wide. The three pictures hang in every one of them, and the stage shows the chosen one. */
const DEFS = `<g id="ld-board"><path d="M-46-40V2M46-40V2" stroke="#8a5a34" stroke-width="8" stroke-linecap="round"/>${around('M-59-192H59V-34H-59z', '#8fd3dc')}<path d="M-56-60q10-7 20 0t20 0 18 0 18 0 18 0 18 0v23H-56z" fill="#5cb9c9"/><path d="M-59-192H59V-34H-59z" fill="none" stroke="#fbf5ea" stroke-width="6"/></g>${each(Object.entries(FACES), ([k, d]) => `<g id="ld-${k}">${d}</g>`)}
  ${each([0, 1, 2, 3, 4, 5, 6, 7], (n) => `<g id="ld-m${n}">${mini(n + 1)}</g>`)}`;
const board = `<use href="#ld-board"/>${each(Object.keys(FACES), (k) => `<g class="fc fc--${k}"><use href="#ld-${k}"/></g>`)}`;
/** Where the eight stand, and who looks out of each. */
const STEP = 128, AT = [...Array(8)].map((_, i) => 700 + i * STEP);
const flash = '<path class="fl" d="M0-30 7-9 28-16 13 1 28 18 7 11 0 32-7 11-28 18-13 1-28-16-7-9z" fill="#fff"/>';
const place = (i) => `<g class="bd bd--${i}"><g class="hd">${put(person(i ? somebody(i * 3 + 1) : { hair: 'beanie', tint: 5, skin: 5, cloth: '#3f6f8c', extra: 'beard' }, { full: true }), -42, -169, 84)}</g>${i ? '' : `<g class="hd hd--bot">${put(robot('codex'), -34, -158, 68)}</g><g class="hd hd--me">${put(person(ELENI, { full: true }), -42, -169, 84)}</g>`}${i === 2 ? '<g class="gpa"><path d="M-22-158h44v58h-44z" fill="#cfae86"/><path d="M-22-100q22-22 44 0z" fill="#5a4636"/><circle cy="-134" r="13" fill="#f0d9bd"/><path d="M-13-137q0-13 13-13t13 13q-6-7-13-7t-13 7z" fill="#8d7f70"/><path d="M-5-134v.1M5-134v.1" stroke="#4a3a2c" stroke-width="3" stroke-linecap="round"/><path d="M-7-127q7-4 14 0-3 4-7 2-4 2-7-2z" fill="#8d7f70"/></g>' : ''}<g class="bd__s">${board}</g><g transform="translate(-62 -206)">${flash}</g></g>`;

/** Photographers: an agent behind a camera on three legs. */
const camera = (id, cls) => `<g class="cam ${cls}">${put(robot(id), -84, -108, 82)}<path d="M0-70 -16 0M0-70 16 0M0-70V0" stroke="#5a4636" stroke-width="5" stroke-linecap="round"/><rect x="-19" y="-98" width="38" height="28" rx="5" fill="#3b3340"/><rect x="16" y="-92" width="13" height="16" rx="3" fill="#221d28"/><rect x="-10" y="-106" width="16" height="9" rx="3" fill="#3b3340"/></g>`;
const bird = (i, id) => `<g class="gl gl--${i}"><g class="gl__b"><path d="M-24-2Q-8-20 14-14q10-10 20-4 5 4 3 9l9 3-10 3Q20 10-2 8-16 8-24-2z" fill="#fff"/><path class="gl__w" d="M-8-6Q-14-40 12-46 22-22 12-4z" fill="#dfe8ee"/><circle cx="29" cy="-11" r="2" fill="#221d28"/><path d="M4 8v10" stroke="#8a93a0" stroke-width="2"/><rect x="-14" y="17" width="38" height="28" rx="3" fill="#fbf5ea"/><svg x="-3" y="23" width="16" height="16" viewBox="0 0 24 24" fill="#26334a">${id}</svg></g></g>`;
const net = (k) => MARKS[k].markup.replaceAll('currentColor', '#26334a');

/** The ship, 2300 wide at full size, its waterline on 0 and its bow to the left. */
const SHIP = `<g class="ship"><g class="ship__in"><path d="M-960-150H930L900-40H-880z" fill="#fff"/><path d="M-780-300H860v80H-800zM-700-376H800v78H-720zM-600-448H700v74H-620z" fill="#fff"/><path d="M-820-224H890v80H-850z" fill="#f4f1ea"/>
  <path d="M-740-262H840M-660-338H780M-560-412H680M-800-186H870" stroke="#4c86a8" stroke-width="26" stroke-dasharray="30 16"/><path d="M-1130-150Q-1040-20-960 0H960Q1000-60 1010-150z" fill="#24557a"/><path d="M-1002-30Q-980-12-960 0H960Q976-14 984-30z" fill="#e0523f"/>
  <path d="M120-448v-96h120v96zM330-448v-96h120v96z" fill="#e0523f"/><path d="M120-520h120v24H120zM330-520h120v24H330z" fill="#fff"/><path d="M-560-448v-46h150v46z" fill="#dfe8ee"/><path d="M-548-478h126" stroke="#4c86a8" stroke-width="18"/><path d="M-480-494v-64" stroke="#8a93a0" stroke-width="7"/><path class="ship__f" d="M-480-558h50l-10 14 10 14h-50z" fill="#f2b632"/>
  <g class="ship__sm" fill="#fff"><circle cx="190" cy="-580" r="26"/><circle cx="226" cy="-612" r="34"/><circle cx="398" cy="-584" r="26"/><circle cx="440" cy="-620" r="36"/></g><text x="-820" y="-76">PETITE</text><path d="M-700-20H900" stroke="#1b4260" stroke-width="7" stroke-dasharray="6 34" stroke-linecap="round"/></g></g>`;

const CARDS = [...Array(26)].map((_, i) => i);
const world = `<defs><linearGradient id="ld-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><linearGradient id="ld-sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-3"/><stop offset="1" class="s-4"/></linearGradient><clipPath id="ld-face"><ellipse cy="-133" rx="19" ry="23"/></clipPath>${DEFS}</defs>
  <rect x="-3000" y="-900" width="9000" height="1360" fill="url(#ld-sky)"/><circle class="sun" r="44"/><g class="stars">${each([...Array(50)], (_, i) => `<circle cx="${(i * 397) % 3400 - 700}" cy="${(i * 211) % 620 - 300}" r="${1.4 + (i % 3) * 0.7}"/>`)}</g>
  <g class="clouds">${each([[180, 150, 1], [860, 90, 0.8], [1520, 170, 1.1], [2300, 110, 0.9], [-520, 110, 1]], ([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 44c-18-20 8-36 28-28 8-34 62-32 70-4 28-10 58 8 48 32z"/>`)}</g>
  <path d="M-3000 444 -900 444-760 392-610 424-470 366-300 444M2050 444l170-52 130 26 150-58 190 84H6000" fill="var(--far)"/><rect x="-3000" y="440" width="9000" height="900" fill="url(#ld-sea)"/>
  ${SHIP}<g class="waves">${each([...Array(30)], (_, i) => `<path d="M${-500 + ((i * 331) % 3200)} ${470 + ((i * 47) % 110)}q18-9 36 0t36 0"/>`)}</g>
  <g class="skiff"><path d="M-46-14Q-38 6-20 6H24Q42 4 48-16 20-8-46-14z" fill="#d8a13a"/><path d="M-4-14V-66" stroke="#5a4636" stroke-width="4"/><path d="M0-64 30-22H0z" fill="#fbf5ea"/></g>
  <path d="M-3000 590H6000V2200H-3000z" fill="var(--quay)"/><path d="M-3000 590H6000v16H-3000z" fill="var(--edge)"/><path d="M-3000 652H6000M-3000 736H6000M-3000 850H6000" stroke="var(--seam)" stroke-width="3"/><path d="M-3000 694H6000" stroke="var(--seam)" stroke-width="84" stroke-dasharray="3 157"/>
  ${each([-260, 40, 340, 1060, 1840, 2160], (x) => `<g transform="translate(${x} 600)"><path d="M-14 0v-22h28V0z" fill="#3b4a5a"/><path d="M-19-28h38v10h-38z" fill="#2c3846"/></g>`)}
  <g class="gang"><path d="M1652 420 1790 640l34-14L1690 408z" fill="#e8dcc4"/><path d="M1660 392 1800 612M1700 380 1838 600" stroke="#8a93a0" stroke-width="5"/></g>
  <g class="crowd">${each([...Array(22)], (_, i) => `<g class="cw cw--${i % 4}" transform="translate(${1690 + ((i * 97) % 560)} ${640 + ((i * 37) % 118)}) scale(1.220)"><g class="cw__b"><use href="#ld-m${(i * 3) % 8}"/></g></g>`)}</g><g class="line">${each([...Array(9)], (_, i) => `<g transform="translate(${800 + i * 118} 640) scale(1.080)"><g class="cw__b"><use href="#ld-m${(i * 5 + 2) % 8}"/></g></g>`)}</g>
  <g class="hut"><path d="M40 690V470H290V690z" fill="#f4e4c4"/><path d="M40 690V640H290v50z" fill="#3f8fae"/><path d="M66 494H264v112H66z" fill="#31424f"/><path d="M58 606H272v16H58z" fill="#8a5a34"/>${each([0, 1, 2, 3, 4, 5], (i) => `<path d="M${20 + i * 48.4} 470l8-52h${i === 5 ? 40 : 40.4}l${i > 2 ? 8 : 0} 52q-24 22-48 0z" fill="${i % 2 ? '#fbf5ea' : '#e0523f'}"/>`)}<rect x="64" y="354" width="202" height="50" rx="7" fill="#fbf5ea"/><text x="165" y="387" text-anchor="middle">You, on a postcard</text><path d="M92 404v16M238 404v16" stroke="#8a5a34" stroke-width="6"/>
    ${each([0, 1, 2, 3], (i) => `<g transform="translate(${92 + i * 42} ${520 + (i % 2) * 8}) rotate(${i % 2 ? 5 : -4})"><rect width="34" height="44" rx="2" fill="#fbf5ea"/><rect x="3" y="3" width="28" height="30" fill="${['#8fd3dc', '#f2b632', '#e8a0ac', '#9ad0a4'][i]}"/></g>`)}</g>
  <g class="pole"><path d="M392 690V330" stroke="#fbf5ea" stroke-width="9" stroke-linecap="round"/><circle cx="392" cy="326" r="8" fill="#f2b632"/><g class="flag"><path class="flag__c" d="M396 340q26-12 52 0t52 0v52q-26 12-52 0t-52 0z" fill="#e0523f"/><text x="448" y="375" text-anchor="middle">Open</text></g></g>
  <g class="pc"><path class="pc__l" d="M392 450Q1100 540 1790 440V690" fill="none" stroke="#8a5a34" stroke-width="4"/><path d="M1790 440V690" stroke="#8a5a34" stroke-width="9" stroke-linecap="round"/>${each(CARDS, (i) => { const x = 424 + i * 52, y = 450 + 90 * (1 - ((x - 1090) / 700) ** 2) * 0.52; return `<g class="pc__c" transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) rotate(${(i * 7) % 9 - 4})"><rect x="-19" y="0" width="38" height="50" rx="2" fill="#fbf5ea"/><rect x="-15" y="4" width="30" height="34" fill="${['#8fd3dc', '#7cc3b0', '#8fd3dc', '#a8d8e8'][i % 4]}"/><circle cy="18" r="6" fill="${['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636'][(i * 3) % 4]}"/><path d="M-8 38q8-20 16 0z" fill="${['#e8743b', '#2f9f8b', '#8d6bd1'][i % 3]}"/><rect x="-3" y="-6" width="6" height="12" rx="2" fill="#c98f52"/></g>`; })}</g>
  <g class="crate"><path d="M-40-46H40V0H-40z" fill="#c98f52"/><path d="M-40-30H40M-40-15H40" stroke="#a06c38" stroke-width="3"/></g><g class="kid"><g transform="scale(1.340)">${mini(3)}</g></g>
  ${each([7, 6, 5, 4, 3, 2, 1, 0], place)}
  ${camera('claude', 'cam--1')}${camera('codex', 'cam--2')}
  <g class="helper">${put(robot('antigravity', { arm: '<path d="M80 92 118 74V118z" fill="#f2b632"/><path d="M118 70v52" stroke="#c98a20" stroke-width="5" stroke-linecap="round"/>' }), -42, -110, 84)}</g><g class="fixer">${put(robot('opencode'), -42, -110, 84)}</g>
  <g class="gran">${put(person({ hair: 'bun', tint: 5, skin: 0, cloth: '#5a78b8', extra: 'glasses' }, { full: true, arm: 'hold', hold: '<rect x="96" y="82" width="30" height="38" rx="2" fill="#fbf5ea" transform="rotate(8 111 101)"/><rect x="100" y="86" width="22" height="26" fill="#cfae86" transform="rotate(8 111 101)"/><circle cx="111" cy="97" r="6" fill="#f0d9bd"/>' }), -42, -169, 84)}</g>
  <g class="eleni">${put(person(ELENI, { full: true, arm: 'down' }), -42, -169, 84)}</g>
  <g class="pinch"><path d="M-14-6l-13-4-3-9M14-6l13-4 3-9M-10-2l-10 4M10-2l10 4M-6 0l-5 7M6 0l5 7" fill="none" stroke="#c43c30" stroke-width="3.400" stroke-linecap="round" stroke-linejoin="round"/><ellipse cy="-6" rx="15" ry="10" fill="#e2513f"/><path d="M-5-14v-7M5-14v-7" stroke="#c43c30" stroke-width="2.600"/><circle cx="-5" cy="-22" r="3.600" fill="#fff"/><circle cx="5" cy="-22" r="3.600" fill="#fff"/><circle cx="-4" cy="-22" r="1.700" fill="#221d1b"/><circle cx="6" cy="-22" r="1.700" fill="#221d1b"/><path class="pinch__h" d="M0-34c-9-7-14-12-9-18 4-4 8-1 9 3 1-4 5-7 9-3 5 6 0 11-9 18z" fill="#e8537a"/></g>
  ${bird(0, net('x'))}${bird(1, net('linkedin'))}${bird(2, net('bluesky'))}
  <rect class="night" x="-3000" y="-900" width="9000" height="3000"/><g class="card"><rect x="-150" y="-120" width="300" height="236" rx="6" fill="#fffaf0"/><rect x="-138" y="-108" width="276" height="176" fill="#8fd3dc"/><path d="M-138 34q23-14 46 0t46 0 46 0 46 0 46 0 46 0V68h-276z" fill="#5cb9c9"/><g transform="translate(0 100) scale(.98)"><g clip-path="url(#ld-face)">${put(person(ELENI), -42, -169, 84)}</g>${each(Object.entries(FACES), ([k, d]) => `<g class="fc fc--${k}">${d}</g>`)}</g><text x="0" y="98" text-anchor="middle">From the first one here</text></g>`;

const over = [
  say('q q--ten', 474, 508, 'Maybe ten come.'), say('q q--low', 700, 470, 'I only see wood.'), say('q q--fits', 700, 470, 'Fits!'),
  `<div class="st-say q pick" role="group" aria-label="What the board shows" data-xy="1000 520"><b>What are they today?</b><span>${[['mermaid', 'Mermaid'], ['crab', 'Crab'], ['strong', 'Strongman']].map(([v, t], i) => `<button type="button" data-set="face=${v}" aria-pressed="${!i}">${t}</button>`).join('')}</span></div>`,
  say('q q--one', 700, 470, 'I came for bait.'), say('q q--more', 474, 508, 'More than ten.'),
  say('q q--when', 1440, 444, 'When do I get it?'), say('q q--when2', 1052, 456, 'When do I get it?'), say('q q--tom', 1240, 632, 'Tomorrow!'), say('q q--paper', 520, 500, 'He’s on paper. Will that do?'),
  choice('always', 600, 424, 'gran=yes', 'Tell the helper: yes, from now on', '<b>Yes, always</b>'), say('q q--oh', 520, 500, 'Him first, then.'),
  say('q q--up', 1340, 462, 'Is it just me?'), say('q q--good', 1340, 462, 'Oh. Hello!'),
  say('q q--you', 610, 470, 'Now you, please.'),
].join('');

export default {
  title: 'Everybody came.\nNobody waited.',
  lede: 'Try it like a stranger, let the news go out at nine, and let your server make copies of your app when everybody comes. Agents answer the questions and have a repair ready while the others carry on.',
  alt: 'A quay on a very small island. Eleni has painted a board you put your head through. An agent stands ready with a camera, the sea is empty, and far out there is a very small ship.',
  open: { focus: [360, 330, 700, 390], phone: [420, 380, 440, 340] },
  intro: { focus: [360, 330, 700, 390] },
  steps: [
    { at: '8 am', focus: [440, 380, 740, 350], phone: [520, 400, 440, 330], says: 'Eleni has it tried out before anybody comes. For the small one the hole is much too high, so there’s a crate now. And then she decides what people are today.' },
    { at: '9 am', focus: [360, 240, 1000, 480], phone: [350, 300, 560, 420], says: 'Up goes the flag, and three birds take the news out to sea. She read every card last night. The first guest came for bait.' },
    { at: '9:40', focus: [430, 40, 1420, 700], phone: [900, 220, 900, 500], says: 'The ship turns round. It is a very large ship. There was one board, and now there are eight, all with the same picture.' },
    { at: '10:30', focus: [420, 130, 1240, 700], phone: [400, 390, 700, 340], says: 'Everybody asks the same thing, and the helper knows it by heart. Only the lady with a photo on paper is new. Eleni answers her once.' },
    { at: '11:05', focus: [940, 380, 800, 410], phone: [1140, 380, 420, 340], says: 'One of the eight hangs upside down. A helper turns it round while the other seven go on. Nobody notices but him.' },
    { at: '6 pm', focus: [360, 130, 1480, 700], phone: [380, 390, 560, 340], says: 'The ship is a small dot again, and one board is enough. What the day brought hangs on the line.' },
  ],
  end: { at: '8 pm', focus: [360, 230, 800, 500], phone: [600, 250, 560, 470], title: 'And one of her, too.', text: 'It was online at nine, there were eight at a quarter to ten, and one again in the evening. Nobody stood in line for long, and she saw her own launch.' },
  close: 'Who’s on the horizon?',
  world, over,
};
