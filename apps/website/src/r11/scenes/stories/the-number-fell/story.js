// The number fell: Olga keeps a guesthouse for small birds in her winter garden, breakfast only, forty seats. On Monday twelve come. Everybody else gets
// as far as the perch at the door, and there sits a pigeon. At night three ideas are tried with a sock full of stones; two of them go to the real guests:
// a table of its own for the pigeon at one door, a perch that tips at the other. The pigeon thinks that one is a slide. Which one stays (data-keep) is
// what the garden looks like on Sunday, and how many come.
import { person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const OLGA = { hair: 'bun', tint: 5, skin: 0, cloth: '#8d6bd1', extra: 'glasses' };
const COAT = ['#e2643f', '#4f97d6', '#e8b83a', '#7a5a48', '#8dbb5a', '#d9798f'];
/** A small bird that looks to the right, 28 wide, feet on 0. */
const BIRD = '<g id="gb-b"><path d="M-4 0v-5M3 0v-5" stroke="#5a4636" stroke-width="2"/><path d="M-10-10l-10-5 2 8z" fill="currentColor"/><path d="M-12-11q1-9 9-12 3-5 9-4 7 1 7 8 0 16-14 16-10 0-11-8z" fill="currentColor"/><path d="M-3-4Q8-4 12-17q-10-1-15 5z" fill="#fff6e6"/><path d="M-9-13q6-3 11 1-4 6-11-1z" fill="#000" opacity=".22"/><circle cx="7" cy="-21" r="1.900" fill="#1f1a18"/><path d="M12-21l7 2-6 3z" fill="#f2a53c"/></g>';
const bird = (x, y, i, left) => `<use href="#gb-b" color="${COAT[(i * 7 + (i >> 2)) % 6]}" ${left ? `transform="translate(${x} ${y}) scale(-1 1)"` : `x="${x}" y="${y}"`}/>`;
/** The pigeon, 120 wide, feet on 0, looking to the left. */
const PIGEON = '<g class="pg__in"><path d="M-10 0v-9M12 0v-9M-17 0h12M5 0h12" stroke="#d9704f" stroke-width="5" stroke-linecap="round"/><path d="M48-46l36 8-8 16-34 0z" fill="#6f7f99"/><path d="M-46-58Q-54-14-4-8q56 2 62-34 2-34-46-44-40-4-58 28z" fill="#93a2ba"/><path d="M4-62q42-6 52 20-22 26-50 6-10-14-2-26z" fill="#7888a3"/><path d="M20-52l26 16M12-42l24 14" stroke="#586782" stroke-width="5" stroke-linecap="round"/><path d="M-48-52q-4-24 6-40l30 2q8 18 0 34-16 18-36 4z" fill="#4f9d86"/><path d="M-50-56q14 12 38 2" fill="none" stroke="#b06fa8" stroke-width="7" stroke-linecap="round"/><circle cx="-27" cy="-96" r="19" fill="#7888a3"/><path d="M-44-98l-16 6 15 5z" fill="#e9dccb"/><circle cx="-31" cy="-100" r="5" fill="#ffae42"/><circle cx="-31.500" cy="-100" r="2.300" fill="#1f1a18"/></g>';
const pigeon = (cls) => `<g class="pg ${cls}">${PIGEON}</g>`;
/** The sock that plays the pigeon at night: as heavy, and with a beak drawn on it. */
const SOCK = '<path d="M-26-74h30v40q22 2 26 16 2 18-16 18h-30q-14-2-14-18z" fill="#c9576e"/><path d="M-26-74h30v13h-30z" fill="#fff3da"/><path d="M-26-50h30M-28-34h34" stroke="#fff3da" stroke-width="5"/><circle cx="-16" cy="-42" r="3.400" fill="#1f1a18"/><path d="M-27-38l-10 4 10 4z" fill="#f2a53c"/><path d="M-22-6q6 6 12 0t12 0 12 0" fill="none" stroke="#8d3048" stroke-width="3"/>';
const seat = (i) => { const k = (i * 17) % 40; return k < 12 ? 'a' : k < 33 ? 'b' : 'c'; };
const seats = (g) => `<g class="se se--${g}">${each([...Array(40)].map((_, i) => i).filter((i) => seat(i) === g), (i) => bird(1058 + (i % 10) * 28, 494 + Math.floor(i / 10) * 48, i, i % 3 === 1))}</g>`;
/** Who doesn't get in sits on the branches. */
const TWIGS = [...Array(28)].map((_, i) => { const r = i % 3, n = Math.floor(i / 3); return [1520 + n * 28 + r * 12, [430, 524, 612][r] + (r - 1) * n * 2.4 - n * 2, i]; });
const waiting = (g, from, to) => `<g class="wa wa--${g}">${each(TWIGS.filter((_, i) => (i * 11) % 28 >= from && (i * 11) % 28 < to), ([x, y, i]) => bird(x, Math.round(y), i + 3, i % 4 !== 2))}</g>`;
/** What Olga draws with her finger on the frozen window: how many came, day by day. */
const frost = (cls, list) => `<g class="fr ${cls}">${each(list, (n, i) => `<path d="M${732 + i * 19} 632v-${Math.round(n * 2.7)}h13v${Math.round(n * 2.7)}z"/>`)}<text x="${738 + (list.length - 1) * 19}" y="${620 - Math.round(list.at(-1) * 2.7)}" text-anchor="middle">${list.at(-1)}</text></g>`;
const flag = (cls, x, y, n, t) => `<g class="fg ${cls}" transform="translate(${x} ${y})"><path d="M0 0v-62" stroke="#6b4a33" stroke-width="5" stroke-linecap="round"/><path d="M0-62h76l-12 17 12 17H0z" fill="#fff"/><text x="32" y="-36" text-anchor="middle">${n}</text><text class="fg__t" x="0" y="18" text-anchor="middle">${t}</text></g>`;
const fir = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-8 0v-34H8V0z" fill="var(--trunk)"/><path d="M0-230L46-150H26L72-86H40L92-24H-92l52-62h-32l46-64h-20z" fill="var(--fir)"/><path d="M0-230l22 38q-20 14-44 0zM-46-86q40 20 84 0l12 14q-50 22-108 0z" fill="#fff" opacity=".9"/></g>`;
const stand = (n, x, who, body) => `<g class="ts ts--${n}" transform="translate(${x} 806)">${put(robot(who), -92, -100, 74)}<path d="M-14 0V-86h14V0z" fill="#8a5f3e"/>${body}</g>`;
const TICK = '<path d="M-12 0l8 9 17-20" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>', NO = '<path d="M-10-10L10 10M10-10L-10 10" stroke="#fff" stroke-width="7" stroke-linecap="round"/>';
const mark = (cls, x, y, ok) => `<g class="mk ${cls}" transform="translate(${x} ${y})"><circle r="24" fill="${ok ? '#1f7a4d' : '#a8463a'}"/>${ok ? TICK : NO}</g>`;
/** A table for a pigeon: cloth, plate with corn, candle. */
const TABLE = '<g><path d="M-54-6v44M54-6v44" stroke="#6b4a33" stroke-width="8" stroke-linecap="round"/><path d="M-70-12H70l8 30-16-6-16 8-16-8-16 8-16-8-16 8-16-8-16 8-16-8-14 6z" fill="#ef8f7a"/><path d="M-70-12H70l2 9H-73z" fill="#d9705c"/><ellipse cx="-10" cy="-14" rx="30" ry="7" fill="#e4e8f2"/><path d="M-30-16q20-20 40 0z" fill="#f2b632"/><path d="M42-14v-24" stroke="#f4e3c0" stroke-width="8"/><path class="flame" d="M42-40q-9-10 0-22 9 12 0 22z" fill="#ffb03a"/></g>';

const world = `<defs>${BIRD}<linearGradient id="gb-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="gb-glow"><stop offset="0" stop-color="#ffe08a" stop-opacity=".7"/><stop offset="1" stop-color="#ffe08a" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="1950" fill="url(#gb-sky)"/><g class="stars">${each([...Array(70)], (_, i) => `<circle cx="${((i * 397) % 4600) - 900}" cy="${((i * 211) % 640) - 240}" r="${1.4 + (i % 3) * 0.8}"/>`)}</g><circle class="sun" r="50" fill="#fff3c9"/><circle class="moon" r="46" fill="#fdf3cf"/>
  <path d="M-3000 660Q-2200 560-1400 640T100 620 1100 640 2100 610 3300 640 6000 600V1400H-3000z" fill="var(--hill)"/>${each([[960, 700, 0.7], [1330, 690, 0.9], [1880, 712, 1.2], [2060, 700, 0.8], [2360, 716, 1.3], [2620, 700, 0.9], [2900, 712, 1.1], [-160, 700, 1.1], [-420, 706, 0.8], [-700, 710, 1.2], [3240, 706, 1]], (f) => fir(...f))}
  <path d="M-3000 712q900-24 1900 2t2300-10q900 18 1800 0t3000 8V3000H-3000z" fill="var(--snow)"/>
  <g class="house"><path d="M120 760V400H880V760z" fill="#e3ac45"/><path d="M120 440H880M120 480H880M120 520H880M120 560H880M120 600H880M120 640H880M120 680H880M120 720H880" stroke="#cf9835" stroke-width="3"/><path d="M60 412L170 250H830L940 412z" fill="#6d5a68"/><path d="M52 416L168 246H832L948 416q-14 14-30 2-20 18-42 2-24 16-46 0-26 14-50 0-24 14-48 0-26 16-50 0-24 14-50 0-26 14-50 0-24 14-50 0-26 14-50 0-24 16-50 0-26 14-50 0-24 14-50 0-26 14-48 0-20 12-30 0z" fill="#fff"/><path d="M250 760V560h110v200z" fill="#8d4a3c"/><circle cx="342" cy="664" r="6" fill="#f2c14b"/><path d="M864 420h22v340h-22z" fill="#fff"/>
    <rect x="554" y="446" width="304" height="204" rx="6" fill="#fff"/><rect x="568" y="460" width="134" height="176" class="pane"/><rect x="712" y="460" width="134" height="176" fill="#5b7fa6"/><g class="olga">${put(person(OLGA, {}), 584, 512, 113)}</g><g class="mug"><path d="M664 616h26v14q0 7-7 7h-12q-7 0-7-7z" fill="#e2643f"/><path class="steam" d="M672 608q-5-7 0-13M682 608q-5-7 0-13" fill="none" stroke="#fff" stroke-width="2.600" stroke-linecap="round"/></g>
    <g class="ice"><path d="M712 460h134v176H712z" fill="#dcebf7"/><path d="M712 460l30 24M846 460l-34 30M712 520l18 6M846 540l-16 10" stroke="#fff" stroke-width="4"/>${frost('fr--1', [40, 41, 39, 40, 12, 12])}${frost('fr--2', [39, 40, 12, 12, 33, 33])}${frost('fr--3', [12, 12, 33, 33, 44, 44])}${frost('fr--4', [12, 12, 33, 33, 27, 28])}<path class="limit" d="M718 551h122"/></g><path d="M542 646h328v16H542z" fill="#fff"/><path d="M538 640q80-16 166-6t170-2l6 12H536z" fill="#fff"/></g>
  <g class="bell"><path d="M880 446h40v10" fill="none" stroke="#4a3d48" stroke-width="7" stroke-linecap="round"/><g class="bell__in"><path d="M896 498q4-8 5-22 2-20 19-20t19 20q1 14 5 22z" fill="#e8b33d"/><circle cx="920" cy="503" r="6" fill="#b9812a"/></g></g>
  <g class="tree"><path d="M1790 800q-22-150-8-320 6-90-10-220h56q-6 130 2 220 8 170 26 320z" fill="var(--bark)"/><path d="M1800 430Q1660 440 1494 434M1800 540Q1660 536 1492 528M1800 624Q1640 640 1496 616M1820 330q80-60 150-70M1826 470q90-30 170-20" fill="none" stroke="var(--bark)" stroke-width="16" stroke-linecap="round"/><path d="M1790 422Q1660 432 1500 426M1790 532Q1660 528 1500 520M1790 616Q1640 632 1504 608" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/></g>
  <g class="inn"><path d="M1172 650h26v150h-26z" fill="#7a5230"/><path d="M1130 652l42 60M1240 652l-42 60" stroke="#7a5230" stroke-width="12" stroke-linecap="round"/><path d="M1026 436h318v216h-318z" fill="#b8405e"/><rect x="1040" y="450" width="290" height="194" class="room"/><path d="M1040 498H1330M1040 546H1330M1040 594H1330M1040 642H1330" stroke="#a9743f" stroke-width="7"/>${seats('a')}${seats('b')}${seats('c')}<path d="M1014 648h342v16h-342z" fill="#8a5f3e"/>
    <path d="M990 444L1185 320L1380 444z" fill="#8d2c4a"/><path d="M978 450L1185 312L1392 450q-14 12-28 0-18-14-34-12L1185 348 1040 438q-18 0-32 12-14 12-30 0z" fill="#fff"/><rect x="1096" y="392" width="178" height="38" rx="6" fill="#fff3da"/><text x="1185" y="418" text-anchor="middle">Breakfast only</text>
    <g class="d d--r"><path d="M1322 540h34v78h-34z" fill="#8d2c4a"/><path d="M1330 548h26v62h-26z" fill="#3a1f2c"/></g><g class="d d--l"><path d="M1014 540h34v78h-34z" fill="#8d2c4a"/><path d="M1014 548h26v62h-26z" fill="#3a1f2c"/></g></g>
  <g class="perch perch--r"><path d="M1340 616H1450" stroke="#8a5f3e" stroke-width="12" stroke-linecap="round"/><g class="hinge"><circle cx="1344" cy="616" r="9" fill="#cfd6e2"/><circle cx="1344" cy="616" r="3" fill="#4a3d48"/></g></g><g class="perch perch--l"><path d="M1030 616H940" stroke="#8a5f3e" stroke-width="12" stroke-linecap="round"/></g>
  <g class="roof">${each([[1100, 380], [1150, 348], [1226, 350], [1280, 384]], ([x, y], i) => bird(x, y, i + 1, i > 1))}</g>
  <path class="heap" d="M1420 812q40-34 92-32t86 32z"/><path class="heap heap--l" d="M790 812q34-32 86-32t92 32z"/>${waiting('b', 0, 21)}${waiting('c', 21, 28)}
  <g class="fly">${each([0, 1, 2, 3, 4, 5], (i) => `<g class="fl fl--${i % 2 ? 'l' : 'r'}" style="--i:${i}">${bird(0, 0, i * 2 + 1, true)}</g>`)}</g>
  <g class="flags">${flag('fg--1', 1720, 420, 40, '')}${flag('fg--2', 1512, 420, 40, '')}${flag('fg--3', 1190, 640, 12, '')}</g>
  ${pigeon('pg--2')}${pigeon('pg--1')}<g transform="translate(944 776)"><g class="tb tb--l">${TABLE}</g></g><g transform="translate(1440 776)"><g class="tb tb--r">${TABLE}</g></g>
  <g class="line">${each([1570, 1672, 1774, 1876], (x, i) => `<g transform="translate(${x} ${808 + (i % 2) * 6})">${PIGEON}</g>`)}</g>
  <path d="M-3000 806q900-14 1900 4t2300-8q900 14 1800 0t3000 6V3000H-3000z" fill="var(--snow-2)"/>
  <g class="look">${put(robot('claude', { arm: '<g transform="translate(83 95) rotate(-128)"><rect x="-12" y="-6" width="24" height="30" rx="6" fill="#3b3f55"/><rect x="-15" y="20" width="13" height="16" rx="5" fill="#e8b33d"/><rect x="2" y="20" width="13" height="16" rx="5" fill="#e8b33d"/></g>' }), 0, 0, 92)}</g>
  <g class="guide">${put(robot('codex', { arm: '<path d="M83 95V58" stroke="#6b4a33" stroke-width="5" stroke-linecap="round"/><path d="M83 60h36l-8 12 8 12H83z" fill="#e2643f"/>' }), 1139, 716, 92)}</g>
  <g class="nightly">${stand(1, 1100, 'opencode', `<rect x="-60" y="-178" width="100" height="44" rx="6" fill="#fff3da"/><text x="-10" y="-150" text-anchor="middle">No, thanks</text><path d="M-6-86V-134" stroke="#6b4a33" stroke-width="5"/><path d="M-6-84H72" stroke="#8a5f3e" stroke-width="11" stroke-linecap="round"/><g class="sk sk--1"><g transform="translate(48 -90) scale(.8)">${SOCK}</g></g>`)}
    ${stand(2, 1290, 'claude', `<g class="tip"><path d="M-6-84H72" stroke="#8a5f3e" stroke-width="11" stroke-linecap="round"/></g><circle cx="-6" cy="-84" r="8" fill="#cfd6e2"/><g class="sk sk--2"><g transform="translate(48 -90) scale(.8)">${SOCK}</g></g>`)}
    ${stand(3, 1530, 'codex', `<path d="M-6-84H60" stroke="#8a5f3e" stroke-width="11" stroke-linecap="round"/>${bird(34, -90, 2, true)}<g transform="translate(110 -26) scale(.8)">${TABLE}</g><g class="sk sk--3"><g transform="translate(112 -46) scale(.72)">${SOCK}</g></g>`)}${mark('mk--1', 1186, 660)}${mark('mk--2', 1310, 662, 1)}${mark('mk--3', 1580, 662, 1)}</g>
  <g class="score">${[[1032, '19 of 20', '#1f7a4d'], [1212, '14 of 20', '#4a3530']].map(([x, t, c]) => `<path d="M${x + 24} 664v26M${x + 102} 664v26" stroke="#6b4a33" stroke-width="4"/><rect x="${x}" y="688" width="126" height="50" rx="8" fill="#fff3da"/><text x="${x + 63}" y="721" text-anchor="middle" style="fill:${c}">${t}</text>`).join('')}</g>
  <g class="painter"><path d="M822 806l22-128M890 806l-22-128M830 770h54M838 730h40" stroke="#8a5f3e" stroke-width="7" stroke-linecap="round"/><g transform="translate(902 578) scale(-1 1)">${put(robot('claude', { arm: '<path d="M83 95l12-16" stroke="#6b4a33" stroke-width="5" stroke-linecap="round"/>' }), 0, 0, 84)}</g></g>
  <g class="sq"><path class="sq__t" d="M24-6q34 4 34-28 0-24-20-26 12 16 0 26-8 6-14 10z" fill="#b5613a"/><path d="M-16 0q-8-26 12-36 22-2 26 22 0 14-8 14z" fill="#c9703f"/><circle cx="-12" cy="-44" r="14" fill="#c9703f"/><path d="M-18-55l-3-12 11 7z" fill="#b5613a"/><path d="M-10 0q-6-18 4-28 10 8 6 28z" fill="#fff3da"/><circle cx="-17" cy="-46" r="2.600" fill="#1f1a18"/><circle cx="-26" cy="-41" r="2.600" fill="#1f1a18"/><path class="sq__n" d="M-22-34l22 0-8 20z" fill="#e2643f"/></g>
  <g class="flakes">${each([...Array(26)], (_, i) => `<circle style="--i:${i % 7}" cx="${560 + ((i * 197) % 1400)}" cy="${280 + ((i * 89) % 420)}" r="${3 + (i % 3)}"/>`)}</g>`;

const over = [
  say('q q--coo', 1352, 470, 'Coo.'), say('q q--sorry', 1560, 392, 'Excuse me?'), say('q q--twelve', 640, 496, 'Twelve again.'),
  say('q q--here', 1530, 694, 'All of them get this far.'),
  say('q q--sock', 1300, 640, 'Now be a pigeon.'), say('q q--zz', 1185, 262, 'zzz'),
  say('q q--sis', 944, 636, 'Table for one.'), say('q q--again', 1540, 690, 'Again!'),
  `<div class="st-say q pick" role="group" aria-label="What stays" data-xy="1185 300"><b>Olga, which one stays?</b><span><button type="button" data-set="keep=table" aria-pressed="true">The table</button><button type="button" data-set="keep=slide" aria-pressed="false">The slide</button></span></div>`,
  say('q q--higher', 1000, 590, 'I’ll put the line higher.'), say('q q--me', 1560, 700, 'And me?'),
  say('q q--full', 650, 496, 'Forty-four.'), say('q q--fun', 650, 496, 'Twenty-eight. But look!'), say('q q--next', 1500, 560, 'Next!'), say('q q--cosy', 944, 620, 'Is there more corn?'),
].join('');

const ALL = [578, 236, 1090, 540];
export default {
  title: 'It fell on Monday.\nBack up by Friday.',
  lede: 'You hear that a number has dropped. An agent finds out where people turn back, tries ideas overnight, your visitors choose the better one, and somebody goes on watching.',
  alt: 'A guesthouse for small birds in a snowy garden, with forty seats for breakfast. A fat pigeon lands on the perch at the door, most seats are empty, and everybody else waits in the tree.',
  open: { focus: [900, 300, 900, 540], phone: [1010, 300, 560, 520] },
  intro: { focus: ALL, phone: [1010, 300, 560, 520] },
  steps: [
    { at: 'Tuesday, 10 am', focus: ALL, phone: [560, 330, 620, 420], says: 'Forty guests came to breakfast, every morning. Yesterday twelve, today twelve. One bad day is weather. After two, the bell at Olga’s window rings.' },
    { at: 'Tuesday, 10:10 am', focus: [1010, 290, 830, 540], phone: [1100, 340, 640, 480], says: 'Forty in the tree, forty on the branch, twelve through the door. In between is a perch, and on it sits somebody.' },
    { at: 'Tuesday night', focus: [990, 270, 720, 560], phone: [990, 480, 700, 360], says: 'A sock full of stones is as heavy as a pigeon and has more time. A sign? It can’t read. The other two ideas work.' },
    { at: 'Wednesday to Friday', focus: [860, 270, 820, 560], phone: [870, 400, 740, 440], says: 'One door each, for real guests. The pigeon has brought her sister. One dines, the other has found out that the perch is a slide.' },
    { at: 'Friday, 10 am', focus: [860, 230, 800, 610], phone: [960, 150, 660, 680], says: 'Nineteen of twenty got in where the table is. Fourteen where somebody keeps sliding. You choose for Olga.' },
    { at: 'Saturday', focus: ALL, phone: [560, 400, 680, 430], says: 'The line on the window goes up a bit, and the bell stays. Good, because the next guest is waiting already.' },
  ],
  end: { at: 'Sunday', focus: ALL, phone: [900, 300, 760, 540], title: 'Nobody had to be chased away.', text: 'She heard it on the second day, knew the reason ten minutes later, and let the guests decide the rest. And if it falls again, it rings.' },
  close: 'Which number would you hang a bell on?',
  world, over,
};
