// Cut the cloud bill: Femke's riding stable behind the dike. Six horses, and hay for nineteen: the bill is as long as the yard. She hangs a slate on
// every door and piles up what each one eats, and behind the last door, which nobody remembers, lives an elephant from a circus that left in June.
// Whether he goes home is the visitor's choice (data-ele=stay on the stage): then he goes on eating, the bell rings, and at the end he does the washing.
import { person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const range = (n, draw) => each([...Array(n).keys()], draw);
const FEMKE = { hair: 'bun', tint: 3, skin: 4, cloth: '#d8574b' };

/** A horse's head and neck, looking right; the neck ends on 0. `fringe` hangs over the pony's eyes. */
const head = (c, m, { blaze = '', fringe = false } = {}) => `<path d="M-36 4C-44-48-34-92-2-106l5-20 14 17c20 6 34 26 48 48 9 15-1 26-14 25-12 0-20-8-34-18 0 18 4 34 8 58z" fill="${c}"/><path d="M-40 4c-14-50-4-104 34-122l8 8C-22-94-30-54-26 4z" fill="${m}"/>${blaze ? `<path d="M22-101c14 8 26 26 38 45l-9 5C41-68 31-84 18-94z" fill="${blaze}"/>` : ''}<circle cx="17" cy="-82" r="4.600" fill="#1f1716"/><circle cx="18.500" cy="-83.500" r="1.400" fill="#fff"/><path d="M57-54v.1" stroke="#1f1716" stroke-width="6" stroke-linecap="round"/><path d="M44-44q8 6 16 3" fill="none" stroke="#1f1716" stroke-width="2.600" stroke-linecap="round"/>${fringe ? `<path d="M-6-122c16-6 40 14 40 36-8-2-12-6-15-11-2 6-6 10-12 12 0-6-1-10-3-14-3 5-7 8-12 9 0-14 0-24 2-32z" fill="${m}"/>` : ''}`;
/** The whole animal, looking right, its hooves on 0. */
const horse = (c, m, dark, o) => `<g><path d="M-92-116q-34 8-24 78" fill="none" stroke="${m}" stroke-width="15" stroke-linecap="round"/><g class="leg leg--b"><path d="M-56-86V-6M48-86V-6" stroke="${dark}" stroke-width="20"/><path d="M-66 0v-14h20V0zM38 0v-14h20V0z" fill="#2c2420"/></g><path d="M-96-104q0-36 42-38h76q44 0 44 38 0 40-40 42h-82q-40 0-40-42z" fill="${c}"/><g class="leg leg--a"><path d="M-76-86V-6M30-86V-6" stroke="${c}" stroke-width="20"/><path d="M-86 0v-14h20V0zM20 0v-14h20V0z" fill="#2c2420"/></g><g class="nod"><g transform="translate(50 -92)">${head(c, m, o)}</g></g></g>`;
const cart = `<g><path d="M-60-34h72" stroke="#7a4d3c" stroke-width="6" stroke-linecap="round"/><path d="M-116-56h62v26h-62z" fill="#d8574b"/><path d="M-108-56l-4-16M-96-56l2-18M-82-56l-2-16M-70-56l5-15" stroke="#ef8a3c" stroke-width="9" stroke-linecap="round"/><path d="M-112-74l-4-9M-94-76l2-9M-84-74l-3-9M-65-73l5-8" stroke="#5d9a5a" stroke-width="4" stroke-linecap="round"/><g class="wh"><circle cx="-85" cy="-15" r="15" fill="none" stroke="#3a2a24" stroke-width="5"/><path d="M-85-28v26M-98-15h26" stroke="#3a2a24" stroke-width="3"/></g></g>`;

const bale = (x, y, cls = '', st = '') => `<g${cls ? ` class="${cls}"` : ''}${st ? ` style="${st}"` : ''}><use href="#hb-bale" x="${x}" y="${y}"/></g>`;
/** What each of them eats in a day, piled up in front of the door. */
const EATS = [1, 2, 1, 3, 1, 1, 10], DOOR = [460, 625, 790, 955, 1120, 1285, 1478];
const pile = (k) => range(EATS[k], (i) => { const wide = k === 6, col = wide ? Math.floor(i / 5) : 0, row = wide ? i % 5 : i; return bale(DOOR[k] - 27 + (wide ? col * 58 - 29 : 0), 574 - row * 25, `pb pb--${k}`, `--i:${i};--k:${k}`); });

const COAT = [['#8a4b2f', '#3b2018', '#6b3823', { blaze: '#f6ecdf' }], ['#efe3cf', '#b98d5a', '#d8c8ae', { fringe: true }], ['#4c3a38', '#1f1716', '#3a2b2a', {}], ['#a9683c', '#f2e2c4', '#87502c', { blaze: '#f6ecdf' }], ['#d9d5d0', '#8f8b8a', '#bdb8b3', {}], ['#c58a4a', '#4a2f22', '#9c6a35', {}]];
const SIZE = [0.94, 0.66, 1, 1.34, 0.96, 1];
const stall = (k) => { const x = DOOR[k], [c, m, , o] = COAT[k]; return `<path d="M${x - 58} 600V372q0-16 16-16h84q16 0 16 16v228z" fill="#3a2a2c"/><g class="inn inn--${k}"><g transform="translate(${x - 8} ${k === 1 ? 520 : 504}) scale(${SIZE[k]})"><g class="nod" style="--i:${k}">${head(c, m, o)}</g></g></g><path d="M${x - 62} 492h124v108h-124z" fill="#3f8f86"/><path d="M${x - 56} 498l112 96M${x + 56} 498l-112 96" stroke="#2f746d" stroke-width="7"/><path d="M${x - 62} 492h124v10h-124z" fill="#f4ead8"/>`; };
/** What three of them eat when it's over: Olli finishes his net, Bruno's cart is Olli's now, and the last door is empty. */
const LESS = { 1: 1, 3: 1, 6: 0 };
const slate = (k) => `<g class="sl sl--${k}" style="--k:${k}" transform="translate(${DOOR[k] + (k === 6 ? 118 : 82)} ${k === 6 ? 400 : 420})"><path d="M0-36v-14" stroke="#4a3a34" stroke-width="3"/><rect x="-19" y="-38" width="38" height="40" rx="5" fill="#27423c" stroke="#8a6248" stroke-width="4"/><text y="-9" text-anchor="middle" class="num">${LESS[k] == null ? EATS[k] : `<tspan class="was">${EATS[k]}</tspan>`}</text>${LESS[k] == null ? '' : `<text y="-9" text-anchor="middle" class="num now">${LESS[k]}</text>`}</g>`;

const GREY = '#9ba7b8', SHADE = '#808d9f';
const trunk = '<path d="M0 0C-34-62-116-58-138 6q-8 26 6 42" fill="none" stroke="#9ba7b8" stroke-width="30" stroke-linecap="round"/><path d="M-20-24l13-20M-50-41l5-24M-84-39l-6-23M-114-18l-19-14" stroke="#808d9f" stroke-width="4" stroke-linecap="round"/>';
/** The guest: a small hat, a ruff, and very friendly. */
const ELE = `<g><path class="ear ear--l" d="M-34-40C-90-86-124-40-112 14c6 34 44 40 74 16z" fill="${SHADE}"/><path class="ear ear--r" d="M34-40C90-86 124-40 112 14c-6 34-44 40-74 16z" fill="${SHADE}"/><path d="M-60 130V40Q-60-66 0-66T60 40v90z" fill="${GREY}"/><path d="M-24 34q-6 26-20 30M24 34q6 26 20 30" fill="none" stroke="#fffaf0" stroke-width="11" stroke-linecap="round"/><path class="ele__t" d="M0 6C2 50-2 78-8 100q-8 26-34 18" fill="none" stroke="${GREY}" stroke-width="32" stroke-linecap="round"/><path d="M-13 38q14 5 28 0M-15 60q14 5 28 0M-19 82q14 5 27 2" fill="none" stroke="${SHADE}" stroke-width="4" stroke-linecap="round"/><circle cx="-28" cy="-10" r="6" fill="#1f1c22"/><circle cx="28" cy="-10" r="6" fill="#1f1c22"/><circle cx="-26" cy="-12" r="2" fill="#fff"/><circle cx="30" cy="-12" r="2" fill="#fff"/><path d="M-26-62L4-112 28-60q-28-10-54-2z" fill="#d8574b"/><path d="M-12-86l28-4" stroke="#ffd34d" stroke-width="6"/><circle cx="4" cy="-114" r="9" fill="#ffd34d"/></g>`;
/** On his way: small, from behind the dike's lorry. */
const LORRY = `<g><path d="M-190-22V-150h230V-22z" fill="#f2b632"/><path d="M-190-150h230v20h-230z" fill="#d8574b"/><path d="M50-22v-104h52l34 48v56z" fill="#d8574b"/><path d="M62-114h36l24 36H62z" fill="#cfe6ea"/><path d="M-166-112h182v62h-182z" fill="#3a2a2c"/><g transform="translate(-76 -56) scale(.52)">${ELE}</g><path d="M-190-54h230v32h-230z" fill="#f2b632"/><text x="-75" y="-31" text-anchor="middle" class="circ">Circus</text>${each([-140, -20, 92], (x) => `<circle cx="${x}" cy="-16" r="21" fill="#2c2420"/><circle cx="${x}" cy="-16" r="8" fill="#e9e4da"/>`)}</g>`;
const HEN = '<g><path d="M-22 0q-14-30 4-34l6 12q10 4 18-6 2-16 14-16 10 2 9 13l8 4-8 4q0 22-26 24z" fill="#fff6e6"/><path d="M10-44q2-9 7-5 5-6 7 2z" fill="#d8403a"/><circle cx="20" cy="-33" r="2.200" fill="#1f1716"/><path d="M-6 0v11M6 0v11" stroke="#e39a3c" stroke-width="3.400"/></g>';
const sheep = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-14 0v-16M12 0v-16" stroke="#3a3030" stroke-width="5"/><path d="M-26-20a11 11 0 0 1 8-18 14 14 0 0 1 24-4 12 12 0 0 1 20 10 11 11 0 0 1-6 16z" fill="#fffaf0"/><path d="M22-34q14-2 14 10t-12 6z" fill="#3a3030"/></g>`;
const cloud = (x, y, s) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 44c-18-20 8-36 28-28 8-34 62-32 70-4 28-10 58 8 48 32z" fill="#fff" class="cloud"/>`;
/** The bill: from her hand along the whole yard, and further. */
const LINES = range(22, (i) => `<text x="${934 - i * 176}" y="668" text-anchor="end">1 bale of hay  €9</text><path d="M${778 - i * 176} 647v28" stroke="#8a8178" stroke-width="2.600" stroke-dasharray="3 6"/>`);

const world = `<defs><linearGradient id="hb-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="hb-glow"><stop offset="0" stop-color="#ffe2a0" stop-opacity=".8"/><stop offset="1" stop-color="#ffe2a0" stop-opacity="0"/></radialGradient>
    <g id="hb-bale"><rect width="54" height="25" rx="5" fill="#e8bd4f"/><path d="M4 8h20M30 6h18M8 17h26M40 18h10" stroke="#c8952c" stroke-width="2.600" stroke-linecap="round"/><path d="M17 0v25M37 0v25" stroke="#a8453c" stroke-width="2.400"/></g></defs>
  <rect x="-3000" y="-1200" width="9000" height="1700" fill="url(#hb-sky)"/><g class="stars">${range(50, (i) => `<circle cx="${((i * 397) % 3400) - 900}" cy="${((i * 211) % 560) - 330}" r="${1.500 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="46"/>${cloud(-420, 60, 1.1)}${cloud(260, 20, 0.8)}${cloud(1240, -20, 1)}${cloud(1900, 90, 1.2)}
  <path d="M-3000 430H6000v90H-3000z" fill="var(--sea)"/><g class="sails"><path d="M60 424h54l-12 14H72zM86 420v-52l26 46zM80 420v-40l-18 34z" fill="#fff6e6"/><path d="M1790 420h40l-9 11h-22zM1809 418v-40l20 36z" fill="#fff6e6"/></g>
  <path d="M-3000 470q800-44 1700-30t1500 10 1500-8 1400 20 2900-20V700H-3000z" fill="var(--dike)"/><path d="M-3000 520q900-30 2000-14t2000 0 2000-10 3000 10V720H-3000z" fill="var(--grass)"/>${sheep(-180, 480, 1.1)}${sheep(120, 492, 0.9)}${sheep(1720, 478, 1)}${sheep(1880, 500, 1.2)}${sheep(-460, 500, 1)}
  <g class="graze"><g transform="translate(200 580) scale(1.15)"><g class="eat">${horse(...COAT[3])}</g></g></g>
  <path d="M-3000 600H6000V2400H-3000z" fill="var(--yard)"/><path d="M-3000 600H6000v10H-3000z" fill="#000" opacity=".1"/>${range(26, (i) => `<ellipse cx="${((i * 733) % 3200) - 700}" cy="${640 + (i * 97) % 330}" rx="${12 + (i % 4) * 5}" ry="${4 + (i % 3)}" fill="#000" opacity=".07"/>`)}
  <path d="M-3000 860q500-14 1200-6t1400-6 1500 8 1600-6 2300 4V2400H-3000z" fill="var(--grass)"/><path d="M-3000 846H6000M-3000 812H6000" stroke="var(--rail)" stroke-width="9"/><path d="${range(64, (i) => `M${i * 140 - 3000} 880v-88`)}" stroke="var(--rail)" stroke-width="13" stroke-linecap="round"/>
  <path d="M380 600V330h1220v270z" fill="#b8503f"/><path d="${range(9, (i) => `M380 ${352 + i * 28}h1220`)}" stroke="#a04334" stroke-width="3"/><path d="M340 336L420 206h1140l80 130z" fill="#5a4a52"/><path d="${range(5, (i) => `M${410 - i * 16} ${226 + i * 24}h${1160 + i * 32}`)}" stroke="#4a3c44" stroke-width="4"/><path d="M340 330h1300v14H340z" fill="#f4ead8"/>
  <g class="loft"><path d="M862 330V196l93-62 93 62v134z" fill="#b8503f"/><path d="M846 206l109-76 109 76-9 13-100-68-100 68z" fill="#5a4a52"/><path d="M890 326V214h130v112z" fill="#3a2a2c"/><g class="stock">${range(8, (i) => bale(898 + (i % 2) * 58, 300 - Math.floor(i / 2) * 25, `sb sb--${i}`))}</g><path class="mark" d="M886 288h138" stroke="#d8403a" stroke-width="5" stroke-dasharray="10 7"/><path d="M880 326h150v10H880z" fill="#f4ead8"/><path d="M955 150v-16h74" fill="none" stroke="#4a3a34" stroke-width="9"/><g class="ding"><path d="M1024 134v10" stroke="#4a3a34" stroke-width="4"/><g class="ding__in"><path d="M1004 172q4-28 20-28t20 28z" fill="#ffd34d"/><circle cx="1024" cy="176" r="5.500" fill="#b9793f"/></g></g></g>
  ${range(6, stall)}
  <g class="last"><path d="M1384 600V362q0-18 18-18h152q18 0 18 18v238z" fill="#2c2022"/><g class="guest"><g transform="translate(1478 456)">${ELE}</g></g><g class="card"><rect x="1420" y="392" width="116" height="80" rx="4" fill="#fffaf0" transform="rotate(-4 1478 432)"/><g transform="translate(1462 442) rotate(-4) scale(.3)">${ELE}</g><path d="M1494 418h28M1493 430h26M1494 442h20" stroke="#8a7f78" stroke-width="3"/><circle cx="1476" cy="396" r="5" fill="#d8403a"/></g><path d="M1380 486h196v114h-196z" fill="#3f8f86"/><path d="M1388 494l180 98M1568 494l-180 98" stroke="#2f746d" stroke-width="7"/><path d="M1380 486h196v10h-196z" fill="#f4ead8"/><g class="flap"><path d="M1380 344h196v124h-196z" fill="#3f8f86"/><path d="M1388 352l180 108M1568 352l-180 108" stroke="#2f746d" stroke-width="7"/><path d="M1386 366q30-8 52 4-24 16-52 2zM1500 350q-6 30 20 34 14-22-4-34z" fill="#e8e2dc" opacity=".55"/><path d="M1384 348q46 12 60-4M1384 366q28 4 42-22M1384 388q30-10 58-44" fill="none" stroke="#e8e2dc" stroke-width="2" opacity=".7"/><text x="1478" y="418" text-anchor="middle" class="ask-m">?</text></g></g>
  ${range(6, slate)}${slate(6)}
  <g class="net" transform="translate(18 84)"><path d="M684 400q-22 4-20 34 2 26 24 26t24-26q2-30-28-34z" fill="#e8bd4f"/><path d="M668 416l36 36M704 412l-38 34M686 402v58M664 432h48" stroke="#7a4d3c" stroke-width="3"/><path d="M684 362v40" stroke="#7a4d3c" stroke-width="4"/></g>
  <g class="barrow"><path d="M1250 590h150l22-52" fill="none" stroke="#7a4d3c" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><circle cx="1262" cy="596" r="19" fill="#2c2420"/><circle cx="1262" cy="596" r="6" fill="#e9e4da"/><path d="M1378 592v24" stroke="#7a4d3c" stroke-width="8"/>${bale(1272, 562)}${bale(1330, 562)}${bale(1302, 537)}${bale(1312, 512, 'take')}</g>
  <g class="reach" transform="translate(1476 478)"><g class="reach__in">${trunk}<g class="held"><use href="#hb-bale" x="-154" y="42"/></g></g></g>
  <g class="piles">${range(7, pile)}</g>
  <g class="night-row">${range(6, (i) => `<g transform="translate(${470 + i * 96} 660)"><use href="#hb-bale"/><g class="bite" style="--i:${i}"><path d="M30-3q4 16 22 14l6-16z" fill="var(--yard)"/><path d="M34 12l8 6M46 11l4 8" stroke="#e8bd4f" stroke-width="3" stroke-linecap="round"/></g></g>`)}</g>
  <g class="olli olli--night"><g transform="translate(0 690) scale(.62)">${horse(...COAT[1])}</g></g>
  <g class="race race--big"><g transform="translate(0 652)"><g transform="translate(66 0) scale(1.15)">${horse(...COAT[3])}</g>${cart}</g></g><g class="race race--small"><g transform="translate(0 768)"><g transform="translate(40 0) scale(.62)">${horse(...COAT[1])}</g>${cart}</g></g>
  <g class="flag"><path d="M1160 780V560" stroke="#4a3a34" stroke-width="7" stroke-linecap="round"/><path d="M1163 562h64l-14 20 14 20h-64z" fill="#fff6e6"/><path d="M1163 562h21v13h-21zM1205 562h22l-9 13h-13zM1184 575h21v13h-21zM1163 588h21v14h-21zM1205 588h13l9 14h-22z" fill="#2c2420"/></g>
  <g class="lorry"><g transform="translate(0 720)">${LORRY}</g></g>
  <g class="bill"><path d="M1062 566q-26 10-40 42-16 38-62 38H-3000v30H964q62 0 84-54 10-26 26-32z" fill="#fffdf6"/><path d="M-3000 676H960q62 0 84-54" fill="none" stroke="#000" stroke-width="3" opacity=".14"/>${LINES}</g>
  <g class="helper helper--a">${put(robot('claude', { arm: '<rect x="80" y="72" width="26" height="32" rx="3" fill="#fffaf0" stroke="#2c2f45" stroke-width="3"/><path d="M86 82h14M86 89h14M86 96h8" stroke="#8a8178" stroke-width="2.600"/>' }), 0, 0, 84)}</g><g class="helper helper--b">${put(robot('codex'), 0, 0, 84)}<g class="lamp"><circle cx="70" cy="80" r="90" fill="url(#hb-glow)"/><rect x="62" y="72" width="17" height="22" rx="4" fill="#ffd34d" stroke="#2c2f45" stroke-width="4"/></g></g>
  <g class="femke">${put(person(FEMKE, { full: true, arm: 'hold', hold: '<g class="slip"><path d="M100 92h30v36l-6-5-5 5-5-5-5 5-4-5-5 5z" fill="#fffdf6"/><path d="M106 101h17M106 109h12" stroke="#8a8178" stroke-width="3"/></g>' }).replace(/<path d="M41 236[^>]*>/, '<path d="M40 196h20v40h-20zM61 196h20v40h-20z" fill="#2f746d"/><path d="M38 238c0-12 24-12 24 0zM60 238c0-12 24-12 24 0z" fill="#2f746d"/>'), -44, -176, 88)}</g>
  <g class="shower"><path d="M1372 372q-120-60-190 40" fill="none" stroke="#bfeaf2" stroke-width="9" stroke-dasharray="4 18" stroke-linecap="round"/><path d="M1376 380q-90-30-140 50" fill="none" stroke="#e4f8fb" stroke-width="7" stroke-dasharray="3 16" stroke-linecap="round"/></g>
  <g class="hen">${HEN}</g>`;

const over = [
  say('q q--19', 1086, 412, 'Nineteen?!'), say('q q--count', 1010, 460, 'You have six horses.'), say('q q--nine', 720, 330, 'That makes nine.'), say('q q--ten', 1478, 330, 'And ten in there.'),
  say('q q--june', 1240, 466, 'The circus left in June.'), say('q q--days', 1090, 566, 'On for 46 days. About €54.'),
  '<div class="st-say q ask" data-xy="1478 322"><b>Nobody’s missing him?</b><button type="button" data-set="ele=stay" aria-pressed="false" aria-label="Let the elephant stay"><span class="no">He can stay</span><span class="yes">He stays</span></button></div>',
  say('q q--bite', 800, 470, 'One bite. From every one.'), say('q q--net', 684, 356, 'This one is yours.'),
  say('q q--same', 1190, 540, 'Same time. A third of the hay.'), say('q q--sunday', 700, 440, 'He moves on Sunday. If you say so.'),
  say('q q--line', 1130, 250, 'Below the line, it rings.'), say('q q--ring', 1180, 250, 'Ding! Sixteen again. Is that him?'),
  say('q q--six', 1086, 412, 'Six horses. Hay for six.'), say('q q--guest', 1086, 412, 'Six horses. And one guest.'), say('q q--wash', 1340, 330, 'He does the washing.'),
].join('');

const ROW = [540, 170, 1080, 600];
export default {
  title: 'Six horses. So who\neats all that hay?',
  lede: 'Your agents, servers and rented computers send a bill, too. See what each one costs, find the one nobody remembers, and get a call before the next surprise.',
  alt: 'A riding stable behind a dike by the sea. Femke holds a bill that runs along the whole yard. Behind her a trunk reaches out of the last stable door, which should be empty, and takes a bale of hay.',
  open: { focus: [800, 250, 830, 440], phone: [1030, 260, 560, 420] },
  intro: { focus: [620, 130, 1000, 660], phone: [900, 200, 720, 520] },
  steps: [
    { at: 'Tuesday, 8 am', focus: ROW, phone: [1060, 260, 560, 440], says: 'Femke has six horses, and the bill says nineteen. So everybody gets a slate, and what they eat in a day is piled up at their door.' },
    { at: '8:20 am', focus: [860, 160, 760, 600], phone: [1090, 170, 520, 470], says: 'Nobody has opened the last door since summer. She opens it. Should he go home, or may he stay? You say.' },
    { at: 'Wednesday, 2 am', focus: [390, 280, 760, 500], phone: [450, 300, 520, 420], says: 'One of them eats for two. An agent sits in the yard with a lamp and finds out: Olli takes one bite from every bale and leaves the rest.' },
    { at: 'Thursday, 3 pm', focus: [390, 330, 960, 470], phone: [720, 420, 560, 400], says: 'Bruno is the size of a barn and pulls a cart of carrots. Now Olli tries it, on the same way, against the same clock.' },
    { at: '6 pm', focus: [620, 90, 960, 640], phone: [800, 100, 480, 460], says: 'Up in the hayloft Femke draws a line and hangs up a bell. If the hay goes below it, she hears it that day, and not on the first of the month.' },
  ],
  end: { at: 'The first of the month', focus: [620, 130, 1000, 660], phone: [900, 230, 700, 460], title: 'This month’s bill fits in one hand.', text: 'Femke knows who eats what, Bruno has the whole dike to himself, and the last door is one she remembers. The hen says she always knew.' },
  close: 'What lives behind your last door?',
  world, over,
};
