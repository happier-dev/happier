// Agents for everyone: the airship Halcyon and its crew of sixty, the gondola cut open as wide as the ship: kitchen, laundry, post, palm garden, band
// and engine room. Everybody gets a helper, all of them run on the ship's own current, and one key turns it on; it hangs round Agnes's neck. When the
// band takes everything the ship sags, until each room has a fuse of its own. How much the band gets is the visitor's choice (data-band=more on the
// stage): then the lights flicker again in the evening. The sixty deck chairs on its back are the count of who is in.
import { mini } from '../crowd.js';
import { person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const range = (n, draw) => each([...Array(n).keys()], draw);
const AGNES = { hair: 'bun', tint: 5, skin: 2, cloth: '#2f4a68', extra: 'glasses' };
const wear = (svg, more) => svg.replace('viewBox="0 0 120 240"', 'viewBox="0 0 120 240" overflow="visible"').replace('</svg>', `${more}</svg>`);
/** A captain's cap, and on some of them the cap of their trade. */
const CAPT = '<path d="M34 42c0-30 52-30 52 0z" fill="#fff6e6"/><path d="M32 42h56v7q-28 8-56 0z" fill="#2f4a68"/><circle cx="60" cy="32" r="5" fill="#ffd34d"/>';
const KEY = '<path d="M46 84q14 26 14 34M74 84Q60 110 60 118" fill="none" stroke="#ffd34d" stroke-width="3"/><g class="key"><circle cx="60" cy="126" r="9" fill="none" stroke="#ffd34d" stroke-width="5"/><path d="M60 134v28M60 150h10M60 159h8" stroke="#ffd34d" stroke-width="5" stroke-linecap="round"/></g>';

/** The six rooms: where each begins, how wide it is, its wall. The floor is on 640. */
const ROOMS = [['Kitchen', 60, 300, '#e9b44c'], ['Laundry', 372, 238, '#7fb7c9'], ['Post', 622, 238, '#d98a72'], ['Palm garden', 872, 258, '#8fbf83'], ['Band', 1142, 278, '#a88ac9'], ['Engine', 1432, 208, '#7f8a99']];
const F = 640, T = 452;
const crew = (n, x, cls = '', hat = '') => `<g class="cw ${cls}" transform="translate(${x} ${F})"><g class="cw__in" style="--i:${n}">${mini(n)}${hat}</g></g>`;
const CHEF = '<path d="M-13-76h26v-8q10-4 6-14-6-8-14-4-6-8-14 0-10-2-12 6-2 8 8 12z" fill="#fff"/>', POSTCAP = '<path d="M-13-74h26q0-12-13-12t-13 12zM-14-74h22v4h-22z" fill="#2f4a68"/>', STRAW = '<ellipse cy="-76" rx="20" ry="4" fill="#f2d27a"/><path d="M-11-77q0-12 11-12t11 12z" fill="#f2d27a"/>';
const bot = (id, x, i, prop = '') => `<g class="bot" style="--i:${i}"><g transform="translate(${x - 26} ${F - 68})">${prop}${put(robot(id), 0, 0, 52)}</g></g>`;
const bulb = (x) => `<path d="M${x} ${T}v18" stroke="#4a3a34" stroke-width="3"/><circle class="bulb" cx="${x}" cy="${T + 26}" r="9"/><circle class="halo" cx="${x}" cy="${T + 40}" r="78" fill="url(#as-glow)"/>`;

const FURN = [
  // Kitchen: a stove, pots, a board with the menu
  `<path d="M80 640v-62h108v62z" fill="#5d6676"/><path d="M74 572h120v10H74z" fill="#3b4250"/><circle cx="112" cy="612" r="13" fill="#ffb648"/><circle cx="156" cy="612" r="13" fill="#ffb648"/><path d="M92 572v-24h44v24zM88 548h52" fill="#c8523f" stroke="#c8523f" stroke-width="5"/><path class="puff" d="M104 540q-6-10 2-18t0-16M124 540q-6-10 2-18t0-16" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M212 466h110M230 466v18M262 466v18M296 466v18" stroke="#7a4d3c" stroke-width="4"/><path d="M218 484h24v15q-12 6-24 0zM250 484h24v15q-12 6-24 0zM284 484h24v15q-12 6-24 0z" fill="#b9793f"/>`,
  // Laundry: two drums, a line of washing
  `${each([412, 478], (x) => `<rect x="${x - 29}" y="574" width="58" height="66" rx="6" fill="#fff6e6"/><circle cx="${x}" cy="610" r="21" fill="#4a5a70"/><g class="drum" style="--x:${x}px"><path d="M${x - 14} 612q14-18 28 0-14 10-28 0z" fill="#ff9ab0"/></g><circle cx="${x + 18}" cy="582" r="3" fill="#d8574b"/>`)}<path d="M384 486q110 20 216 0" fill="none" stroke="#fff" stroke-width="3"/><path d="M402 490h26v30h-26zM440 493l10-2h18l10 2-4 12-6-2v26h-18v-26l-6 2zM500 495h30v26h-30zM548 492h12v32h-12zM566 491h12v32h-12z" fill="#fff6e6"/>`,
  // Post: pigeon holes and a sack
  `<rect x="636" y="482" width="96" height="104" fill="#7a4d3c"/>${range(16, (i) => `<rect x="${641 + (i % 4) * 22.500}" y="${487 + Math.floor(i / 4) * 24.500}" width="18" height="20" fill="#4a2f26"/>${i % 3 ? `<path class="ltr" style="--i:${i}" d="M${643 + (i % 4) * 22.500} ${496 + Math.floor(i / 4) * 24.500}h14v10h-14z" fill="#fff6e6"/>` : ''}`)}<path d="M640 640q-8-44 26-44t28 44z" fill="#c9a56a"/><path d="M652 598h28" stroke="#8a6a3c" stroke-width="5"/>`,
  // Palm garden
  `<path d="M898 640l-7-40h54l-7 40z" fill="#b5613f"/><path d="M918 600q-8-50 8-88" fill="none" stroke="#7a5236" stroke-width="10"/><path d="M926 512q-40-22-56 14 30-14 56-14zM926 512q38-26 58 10-32-14-58-10zM926 512q-12-34-40-26 24 6 40 26zM926 512q14-34 42-24-26 6-42 24z" fill="#3f8a55"/><path d="M1080 640l-6-30h44l-6 30z" fill="#b5613f"/><path d="M1096 610q-26-6-30-40 24 4 30 40zM1096 610q26-6 30-44-24 6-30 44zM1096 610q-8-30 2-56 10 26-2 56z" fill="#4f9f62"/>`,
  // Band: a drum, a tuba, an amplifier as high as the room
  `<circle cx="1184" cy="612" r="29" fill="#fff6e6" stroke="#c8523f" stroke-width="7"/><rect x="1366" y="500" width="48" height="140" rx="5" fill="#2c2734"/><circle class="amp" cx="1390" cy="536" r="16" fill="#5a5266"/><circle class="amp" cx="1390" cy="592" r="20" fill="#5a5266"/>`,
  // Engine: the box behind the lock, and a wheel
  `<rect x="1452" y="488" width="78" height="96" rx="6" fill="#4d5a68"/><rect x="1459" y="495" width="64" height="82" rx="4" fill="#66768a"/><circle cx="1491" cy="532" r="11" fill="#2a2420"/><path d="M1488 536h6l3 18h-12z" fill="#2a2420"/><g class="turned"><circle cx="1491" cy="532" r="7" fill="none" stroke="#ffd34d" stroke-width="4"/><path d="M1491 539v14h7" stroke="#ffd34d" stroke-width="4" fill="none"/></g><g class="cog"><circle cx="1592" cy="566" r="26" fill="none" stroke="#3b4250" stroke-width="10"/><path d="M1592 526v80M1552 566h80M1564 538l56 56M1620 538l-56 56" stroke="#3b4250" stroke-width="6"/><circle cx="1592" cy="566" r="9" fill="#ffd34d"/></g>`,
];
/** One wire along the ceiling, and a fuse for each room on it. */
const fuse = (i) => { const [, x, w] = ROOMS[i]; return `<g class="fuse fuse--${i}" style="--i:${i}" transform="translate(${x + w - 34} ${T + 16})"><rect x="-17" y="-13" width="34" height="42" rx="5" fill="#fff6e6"/><rect class="fuse__b" x="-10" y="-6" width="20" height="28" rx="2"/></g>`; };
const TASKS = [['210', 'Menu: no nuts', 556], ['490', '19 pairs. 1 left.', 556], ['738', 'Rose St or Hose St?', 556], ['1000', 'Water: 11 of 14', 556], ['1262', 'Song 4, softer', 556]];
const chairs = `<g class="deck">${range(60, (i) => `<g class="dc" style="--i:${i}" data-late="${i < 47 ? 0 : 1}" transform="translate(${270 + i * 19.700} ${(196 - Math.sqrt(Math.max(0, 1 - ((270 + i * 19.700 - 850) / 730) ** 2)) * 150 + 6).toFixed(1)}) scale(1.6)"><path d="M-7 0L2-11M7 0L-6-13" stroke="#7a4d3c" stroke-width="2"/><path d="M-7-13L5-3" stroke="${['#d8574b', '#ffd34d', '#3f8f86', '#fff6e6'][i % 4]}" stroke-width="4"/><circle cx="-2" cy="-15" r="4.600" fill="${['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636'][(i * 7) % 4]}"/><path d="M-1-10l5 6" stroke="${['#5a78b8', '#e08a9c', '#3f9b74', '#8d6bd1', '#f2b632'][(i * 3) % 5]}" stroke-width="6" stroke-linecap="round"/></g>`)}</g>`;
const cloud = (x, y, s, c = 'cl') => `<path class="${c}" transform="translate(${x} ${y}) scale(${s})" d="M0 44c-18-20 8-36 28-28 8-34 62-32 70-4 28-10 58 8 48 32z"/>`;
const NEW = 14;

const world = `<defs><linearGradient id="as-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="as-glow"><stop offset="0" stop-color="#ffe9ad" stop-opacity=".6"/><stop offset="1" stop-color="#ffe9ad" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="3600" fill="url(#as-sky)"/><g class="stars">${range(60, (i) => `<circle cx="${((i * 397) % 3800) - 900}" cy="${((i * 211) % 1000) - 400}" r="${1.500 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="56"/>
  <g class="drift">${cloud(-700, 240, 1.4)}${cloud(-260, 560, 1)}${cloud(1840, 180, 1.3)}${cloud(2240, 480, 1.1)}${cloud(1960, 700, 0.8)}${cloud(-900, 700, 1.2)}${cloud(2800, 280, 1.5)}</g>
  <path d="M-3000 1010q400-70 900-20t1000-30 900 34 1100-24 1200 30 1900-20V2400H-3000z" fill="var(--hill)"/><path d="M-3000 1080q700-50 1500-10t1600-16 1700 20 1700-10 1500 14V2400H-3000z" fill="var(--field)"/>${range(9, (i) => `<g transform="translate(${-500 + i * 330} ${1070 + (i * 37) % 30}) scale(${0.6 + (i % 3) * 0.16})"><path d="M-24 0v-30l24-20 24 20V0z" fill="#fff6e6"/><path d="M-32-26L0-56l32 30" fill="none" stroke="#b5573f" stroke-width="9"/></g>`)}
  <g class="ship"><g class="ropes"><path d="M200 330L90 446M480 350V446M850 356V446M1220 350V446M1500 330l130 116" stroke="#6b5148" stroke-width="7"/></g>
  <path d="M1540 110l170-96q26 40 6 122-6 40-40 62 34 24 40 62 20 82-6 122l-170-96z" fill="#c8523f"/><path d="M1560 196h150" stroke="#8f3428" stroke-width="6"/>
  <ellipse cx="850" cy="196" rx="730" ry="150" fill="#f4e6cb"/><path d="M850 46C400 60 200 130 120 196c80 66 280 136 730 150C520 306 420 250 420 196S520 86 850 46z" fill="#d8574b"/><path d="M850 46c450 14 650 84 730 150-80 66-280 136-730 150 330-40 430-96 430-150S1180 86 850 46z" fill="#d8574b"/><path d="M850 46C700 90 640 140 640 196s60 106 210 150c150-44 210-94 210-150S1000 90 850 46z" fill="#f4e6cb"/><path d="M160 252q330 94 690 94t690-94q-90 78-690 94-600-16-690-94z" fill="#000" opacity=".12"/><text x="850" y="218" text-anchor="middle" class="name">HALCYON</text>${chairs}
  <path d="M20 436h1660l-50 230q-10 34-60 34H130q-50 0-60-34z" fill="#7a4634"/><path d="M40 436h1620v16H40z" fill="#5a3226"/><path d="M34 652h1632l-6 22H40z" fill="#ffd34d" opacity=".85"/>
  ${each(ROOMS, ([, x, w, c], i) => `<rect x="${x}" y="${T}" width="${w}" height="${F - T}" fill="${c}"/><path d="M${x} 606h${w}v34h-${w}z" fill="#000" opacity=".1"/>${FURN[i]}`)}
  ${each(ROOMS, ([t, x, w]) => `<g><rect x="${x + 10}" y="${T + 8}" width="${t.length * 9 + 18}" height="24" rx="5" fill="#5a3226"/><text x="${x + 19}" y="${T + 25}" class="rm">${t}</text></g>`)}
  ${each([210, 540, 790, 1010, 1300, 1560], bulb)}<path class="wire" d="M66 ${T + 5}H1630" stroke="#2a2420" stroke-width="5"/><g class="flow"><path pathLength="1" d="M1491 ${T + 5}H66" fill="none" stroke="#ffd34d" stroke-width="6"/></g>${range(5, fuse)}
  ${crew(1, 176, 'c--k', CHEF)}${crew(4, 326, '', CHEF)}${crew(2, 556, 'c--l')}${crew(5, 780, 'c--p', POSTCAP)}${crew(9, 1040, 'c--g', STRAW)}${crew(3, 1230, 'c--b')}${crew(11, 1330, 'c--b2')}
  <g class="horn"><path d="M1238 584q30-10 40-44l26 8q-4 50-56 52z" fill="#ffcf5c"/><path d="M1274 540q14-14 36 0l-4 12q-16-6-28 0z" fill="#e0a52c"/></g><g class="notes"><path d="M0 0v-26l16-5v24" fill="none" stroke="#fff" stroke-width="4"/><circle cx="-4" r="6" fill="#fff"/><circle cx="12" cy="-7" r="6" fill="#fff"/></g>
  ${bot('codex', 268, 0)}${bot('claude', 494, 1, '<path d="M54 30l12-22 14 6-4 30-14 2z" fill="#ff9ab0"/>')}${bot('antigravity', 708, 2, '<path d="M50 28h34v24H50zM50 28l17 14 17-14" fill="#fff6e6" stroke="#b59a7a" stroke-width="2.500"/>')}${bot('opencode', 980, 3, '<path d="M52 34h22v18H52zM74 38l14-10M52 38q-10 0-8 8t8 4" fill="#5aa0b8" stroke="#5aa0b8" stroke-width="3"/>')}${bot('claude', 1282, 4)}
  <g class="tasks">${each(TASKS, ([x, t, y], i) => `<g class="tk" style="--i:${i}" transform="translate(${x} ${y})"><rect x="${-(t.length * 4.300 + 12)}" y="-44" width="${t.length * 8.600 + 24}" height="27" rx="6" fill="#fffaf0"/><text y="-25" text-anchor="middle" class="tkt">${t}</text></g>`)}</g>
  <g class="agnes">${put(wear(person(AGNES, { full: true, arm: 'up' }), CAPT + KEY), 0, 0, 74)}</g>
  <g class="xmas">${range(33, (i) => `<circle style="--i:${i % 3}" cx="${50 + i * 50}" cy="${444 + (i % 2) * 5}" r="6" fill="${['#ffd34d', '#ff7a5c', '#7fdc9f', '#fff6e6'][i % 4]}"/>`)}</g>
  <g class="petals">${range(26, (i) => `<g style="--x:${((i * 67) % 380) - 190}px;--i:${i}"><ellipse cx="1010" cy="680" rx="10" ry="6" transform="rotate(${(i * 47) % 90} 1010 680)" fill="${['#ff8fa3', '#ffd34d', '#fff6e6', '#ff6f61'][i % 4]}"/></g>`)}</g></g>
  <g class="dock"><path d="M-3000 740H30v26H-3000z" fill="#8a5a3c"/><path d="M-3000 740H30v8H-3000z" fill="#000" opacity=".12"/>${range(9, (i) => `<path d="M${-40 - i * 160} 766V1400" stroke="#6b4434" stroke-width="16"/>`)}<path class="plank" d="M20 740L120 690" stroke="#8a5a3c" stroke-width="16" stroke-linecap="round"/>
    <g class="queue">${range(NEW, (i) => `<g class="qu" style="--i:${i}"><g transform="translate(${-30 - i * 62} 740)"><g class="cw__in" style="--i:${i}">${mini(i * 3 + 2)}${[CHEF, '', POSTCAP, STRAW][i % 4]}</g></g></g>`)}</g>
    <g class="reader"><path d="M-4 740v-96" stroke="#5a3226" stroke-width="10"/><rect x="-32" y="600" width="58" height="46" rx="6" fill="#27303e"/><circle class="ok" cx="-3" cy="623" r="10"/></g></g>
  <g class="gull"><path d="M-20-6q10-16 26-8l18-4-10 10q-8 14-28 10z" fill="#fff"/><circle cx="18" cy="-17" r="8" fill="#fff"/><path d="M25-18l12 4-12 3z" fill="#f0a040"/><circle cx="20" cy="-19" r="1.800" fill="#1f1c22"/><path d="M-2 6v9M6 6v9" stroke="#f0a040" stroke-width="3"/></g>`;

const over = [
  say('q q--me', 176, 542, 'Me, too!'), say('q q--me2', 780, 542, 'And us?'), say('q q--me3', 1040, 530, 'Can I have the key?'), say('q q--no', 1580, 484, 'No.'),
  say('q q--click', 1560, 480, 'Click. The key stays with me.'), say('q q--hello', 494, 548, 'Hello. What needs folding?'),
  say('q q--card', -30, 590, 'The card I always use?'), say('q q--which', 150, 540, 'Kitchen? First left.'),
  say('q q--dark', 494, 548, 'Who took the light?'), say('q q--band', 1240, 536, 'Is this on?'),
  `<div class="st-say q pick" role="group" aria-label="How much the band gets" data-xy="1250 430"><b>The band’s own fuse</b><button type="button" data-set="band=more" aria-pressed="false" aria-label="Give the band more"><span class="no">Give them more</span><span class="yes">They get more</span></button></div>`,
  say('q q--six', 1230, 536, 'Three songs. Then Monday.'), say('q q--sixmore', 1230, 536, 'Encore!'),
  say('q q--sort', 760, 444, 'I’ve wondered about that for years.'), say('q q--sock', 540, 444, 'We never find the last one.'),
  say('q q--jump', 1040, 530, 'May I drop some petals on the town?'), say('q q--ask', 1580, 484, 'Outside? Ask first. … Yes.'),
  say('q q--47', 760, 8, '47 are up there.'), say('q q--13', 1400, 44, 'What do the other 13 need?'),
  say('q q--60', 850, 6, 'All sixty.'), say('q q--encore', 1250, 440, 'Just one more song!'), say('q q--tea', 1580, 484, 'I’ve still got it.'),
].join('');

const SHIP = [20, 20, 1700, 690];
export default {
  title: 'Everyone gets help.\nNobody gets the key.',
  lede: 'Cooks, gardeners, the post office and the band. They sign in with the card they have, find a first task that fits their work and stay inside a limit you set. The key stays with you.',
  alt: 'An airship with a long gondola, cut open: kitchen, laundry, post office, palm garden, a band and the engine room. Everybody holds up a hand for a helper. Agnes in the engine room has the only key round her neck and says no.',
  open: { focus: [40, 330, 1640, 380], phone: [880, 400, 780, 310] },
  intro: { focus: SHIP, phone: [860, 300, 800, 410] },
  steps: [
    { at: '8 am', focus: [600, 390, 1070, 320], phone: [1130, 420, 540, 290], says: 'One key, one turn, and there is current in every room. Agnes hangs the key back round her neck. Nobody in the laundry has to know what a volt is.' },
    { at: '8:30 am', focus: [-620, 430, 1300, 370], phone: [-390, 470, 640, 330], says: 'The crew comes on board with the card that opens the canteen, too. The list knows who belongs where, and the new cook finds the kitchen without asking.' },
    { at: '10 am', focus: [380, 350, 1290, 360], phone: [1090, 330, 580, 380], says: 'The band plugs in the big amplifier, the laundry goes dark, and the ship sinks a little. From now on every room has a fuse of its own. How much does the band get?' },
    { at: '11 am', focus: [360, 430, 1080, 270], phone: [600, 440, 560, 260], says: 'Nobody stands in front of an empty helper. In each room it already holds something from the work of that room.' },
    { at: '3 pm', focus: [860, 400, 820, 520], phone: [860, 400, 800, 480], says: 'Inside the ship they may try what they like. What goes over the rail needs somebody’s yes. Then it rains petals.' },
    { at: 'A month later', focus: [120, -40, 1500, 470], phone: [480, -20, 940, 380], says: 'Agnes counts the deck chairs on the roof: 47 of 60 are taken by people who have an hour to spare. She doesn’t ask what they talk about. She asks the other thirteen what they need.' },
  ],
  end: { at: 'Christmas', focus: [60, -40, 1620, 760], phone: [420, -20, 900, 460], title: 'Sixty on board. One key. Everybody’s up.', text: 'The menu knows about the nuts, the letters go to the right street, and Agnes still has the only key. The laundry is one sock short.' },
  close: 'Who gets the first helper?',
  world, over,
};
