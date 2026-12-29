// Solo builders: Maya builds boats, alone, in a yard by the sea. Three ideas in the morning; each gets its own copy of the boat on its own
// trestle, two others look at them, she decides which notes count, and in the evening one boat goes into her own water. What she leaves
// unfixed stays on the boat until the night (data-hole, data-name, data-big on the stage).
import { choice, person, put, robot, say, sign } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
/** The boat: its keel at 0,0 and its bow to the right, 230 long. `s` makes the real one bigger than its copies. */
const boat = (id, x, y, s = 1) => `<g class="bo bo--${id}" style="--x:${x}px;--y:${y}px;--s:${s}"><g class="bo__in"><path d="M4-46V-226" stroke="#8a5a34" stroke-width="8" stroke-linecap="round"/><path d="M4-78H104" stroke="#8a5a34" stroke-width="5" stroke-linecap="round"/>
  <g class="bo__sail"><path d="M12-216 104-86H12z" fill="#e2513f"/><path d="M12-150h46l24 34H12z" fill="#f4e9d8"/><path d="M-5-204V-86h-62z" fill="#c93f33"/></g><path class="bo__furl" d="M12-86H100" stroke="#c93f33" stroke-width="13" stroke-linecap="round"/><path d="M4-226 -108-60M4-226 120-64" stroke="#5a4636" stroke-width="1.600"/>
  <g class="bo__lamp"><path d="M4-226v-8" stroke="#3b2f2a" stroke-width="5"/><rect x="-7" y="-258" width="22" height="26" rx="6" fill="#ffd66b" stroke="#3b2f2a" stroke-width="4"/><path d="M-6-258q10-12 20 0z" fill="#3b2f2a"/></g>
  <path d="M-112-58Q-106-8-66 0H62Q106-12 124-64 20-44-112-58z" fill="#d79a5e"/><path d="M-106-34Q10-20 113-40M-94-14Q10-4 98-20" fill="none" stroke="#b67c44" stroke-width="2.400"/><path class="bo__coat" d="M-112-58Q-106-8-66 0H62Q106-12 124-64 20-44-112-58z" fill="#fbf5ea"/><path class="bo__stripe" pathLength="1" d="M-107-49Q18-35 119-55" fill="none" stroke="#2f7fa3" stroke-width="10"/>
  <text class="bo__name" x="2" y="-13" text-anchor="middle">SHIPF<tspan class="bo__sa">SA</tspan><tspan class="bo__as">AS</tspan>T</text><circle class="bo__hole" cx="20" cy="-7" r="4" fill="#33241b"/></g></g>`;
const crate = (x, i) => `<g class="cr cr--${i}" style="--x:${x}px"><path d="M-64-78H64V0H-64z" fill="#c98f52"/><path d="M-64-52H64M-64-26H64" stroke="#a06c38" stroke-width="3"/><path d="M-64-78h14V0h-14zM50-78h14V0H50z" fill="#a9743f"/><rect x="-50" y="-60" width="100" height="34" rx="4" fill="#fbf5ea"/><text x="0" y="-38" text-anchor="middle">Feature work</text><g class="cr__lid"><path d="M-70-92H70v16H-70z" fill="#b8803f"/></g></g>`;
const TOOLS = '<g><path d="M-128-6v-34M-112-6v-26M-96-6v-36" stroke="#8a5a34" stroke-width="5" stroke-linecap="round"/><path d="M-137-46h18v11h-18zM-117-36h10l-5-14z" fill="#7d8793"/><path d="M-102-54h12v16h-12z" fill="#e2513f"/></g>';
/** A trestle with a copy of the boat on it, and who works there. */
const bench = (i, x, who) => `<g class="be be--${i}" style="--x:${x}px"><g class="be__in"><path d="M-104 0l22-70M-62 0l-22-70M104 0 82-70M62 0l22-70" stroke="#9a6a3c" stroke-width="9" stroke-linecap="round"/><path d="M-146-80h292v13h-292z" fill="#c08a50"/>${TOOLS.replace('<g>', '<g transform="translate(0 -74)">')}${boat(`c${i}`, 6, -82, 0.92)}</g>${put(robot(who), 92, -106, 82, 'be__who')}</g>`;
const tree = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0v-40" stroke="#6b4a33" stroke-width="9"/><path d="M0-150 40-70 24-74 50-22H-50l26-52-16 4z" fill="var(--pine)"/></g>`;
const hut = (x, y, s, c) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0v-46l34-28 34 28V0z" fill="${c}"/><path d="M-7-42 34-78 75-42" fill="none" stroke="#4a3a40" stroke-width="7"/><path class="lit" d="M12-32h16v18H12zM42-32h16v18H42z"/></g>`;
const CUP = '<g class="cup"><path d="M104 94h20v18q0 6-6 6h-8q-6 0-6-6z" fill="#fff"/><path d="M124 99q9 0 9 6t-9 6" fill="none" stroke="#fff" stroke-width="3.400"/><path class="cup__s" d="M110 88q-5-7 0-13t0-13M118 88q-5-7 0-13t0-13" fill="none" stroke="#fff" stroke-width="2.600" stroke-linecap="round"/></g>';
const tin = (id, x, c) => `<g class="ti ti--${id}" transform="translate(${x} 0)"><path d="M-23-50H23V0H-23z" fill="#c9ced8"/><rect class="ti__v" x="-19" y="-46" width="38" height="42" fill="#2f7fa3"/><path d="M-23-50H23V0H-23z" fill="none" stroke="#8f98a6" stroke-width="4"/><ellipse cy="-50" rx="23" ry="6" fill="#e4e8ee"/><circle cy="-23" r="14" fill="#fbf5ea"/>${sign(id, -9, -32, 18, c)}</g>`;
const gull = '<g class="gu"><path d="M-22-10Q-10-32 10-28q4-14 17-12 9 2 8 11l9 4-10 3Q30-4 6-3-8-2-22-10z" fill="#fff"/><path d="M-26-12Q-6-26 14-18 4-6-12-6z" fill="#a9b6c4"/><circle cx="27" cy="-31" r="2.400" fill="#20242c"/><path d="M34-28l12 3-11 3z" fill="#f0a93c"/><path d="M2-3v9M9-3v9" stroke="#f0a93c" stroke-width="3"/></g>';

/** A row of hills down to the horizon. */
const ridge = (y, high, wide, at) => `M-3000 560V${y}${each([...Array(151)], (_, i) => { const x = i * 60 - 3000; return `L${x} ${(y - high * (Math.sin(x * wide + at) * 0.7 + Math.sin(x * wide * 0.43 + at * 3) * 0.6)).toFixed(1)}`; })}V560z`;

const world = `<defs><linearGradient id="yd-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><linearGradient id="yd-sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-3"/><stop offset="1" class="s-4"/></linearGradient><radialGradient id="yd-glow"><stop offset="0" stop-color="#ffe08a" stop-opacity=".85"/><stop offset="1" stop-color="#ffe08a" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-900" width="9000" height="1450" fill="url(#yd-sky)"/><g class="stars">${each([...Array(70)], (_, i) => `<circle cx="${(i * 397) % 3600 - 500}" cy="${(i * 211) % 560 - 220}" r="${1.4 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="46"/><g class="moon"><circle r="40" fill="#fdf3cf"/><circle cx="-13" cy="-8" r="7" fill="#eadfb4"/><circle cx="13" cy="13" r="5" fill="#eadfb4"/></g>
  <g class="clouds">${each([[240, 190, 1], [900, 120, 0.8], [1620, 210, 1.1], [2380, 130, 0.9], [-420, 150, 1]], ([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 44c-18-20 8-36 28-28 8-34 62-32 70-4 28-10 58 8 48 32z"/>`)}</g>
  <path d="${ridge(446, 58, 0.0052, 0.6)}" fill="var(--hill-2)"/><path d="${ridge(502, 30, 0.0071, 2.2)}" fill="var(--hill)"/>
  ${hut(1990, 540, 0.62, '#d98a6a')}${hut(2060, 536, 0.72, '#e8c98a')}${hut(2140, 540, 0.58, '#7fa7b5')}${hut(2580, 538, 0.66, '#c98f8a')}${hut(2650, 541, 0.56, '#e8dcc4')}
  <rect x="-3000" y="546" width="9000" height="1500" fill="url(#yd-sea)"/><g class="waves">${each([...Array(26)], (_, i) => `<path d="M${1500 + ((i * 331) % 2100)} ${576 + ((i * 47) % 300)}q18-9 36 0t36 0" />`)}${each([...Array(12)], (_, i) => `<path d="M${-900 + i * 210} ${562 + (i % 3) * 9}q14-7 28 0t28 0" />`)}</g><g class="moonway">${each([[0, 90], [18, 130], [40, 84], [62, 150], [92, 110], [124, 170], [160, 120], [200, 190]], ([y, w], i) => `<rect x="${2505 - w / 2 + (i % 2 ? 9 : -9)}" y="${560 + y}" width="${w}" height="${5 + i}" rx="${3 + i / 2}"/>`)}</g>
  <g class="jetty"><path d="M1610 612v170M1780 612v190M1960 612v196M2130 612v200" stroke="#6b4a33" stroke-width="14"/><path d="M1520 596h650v18h-650z" fill="#a9743f"/><path d="M1520 612h650v8h-650z" fill="#7a5230"/><g transform="translate(1660 596)"><path d="M0 0v-104" stroke="#6b4a33" stroke-width="9"/><rect x="-92" y="-128" width="184" height="42" rx="7" fill="#fbf5ea"/><text class="jetty__t" x="0" y="-101" text-anchor="middle">shop.example.com</text></g><g class="be__who jw">${put(robot('codex'), 1762, 490, 80)}</g></g>
  <g class="crewrow">${put(robot('claude'), 1890, 508, 74)}${put(robot('codex'), 1972, 508, 74)}${put(robot('antigravity'), 2054, 508, 74)}</g>
  <path d="M-3000 594H1430C1560 600 1640 650 1720 735S1850 960 1880 1200V2200H-3000z" fill="var(--sand)"/><path d="M-3000 700q900-26 1900 4t2300-20q220 6 420 80C1700 820 1770 960 1790 1200V2200H-3000z" fill="var(--sand-2)"/>
  ${tree(-330, 612, 1.5)}${tree(-200, 606, 1.1)}${tree(-470, 604, 1.2)}
  <g class="shed" transform="translate(-175 0)"><path d="M330 600V420l190-90 190 90v180z" fill="#3a6f8c"/><path d="M330 440h380M330 480h380M330 520h380M330 560h380" stroke="#2f5d77" stroke-width="3"/><path d="M306 432 520 326l214 106" fill="none" stroke="#25323f" stroke-width="16" stroke-linejoin="round"/><path d="M410 600V462h220v138z" fill="#fbf5ea"/><path d="M420 600V472h200v128z" fill="#26313c"/><path class="lit" d="M436 486h168v114H436z"/><path d="M470 600v-52h100v52M470 564h100" fill="none" stroke="#26313c" stroke-width="7"/><rect x="430" y="400" width="180" height="40" rx="6" fill="#fbf5ea"/><text x="520" y="427" text-anchor="middle">Maya’s boats</text></g>
  <path class="lane" d="M1190 664 1500 672 1890 770" fill="none" stroke="#8a6a4a" stroke-width="9" stroke-linecap="round"/><g class="cradle"><path d="M1236 664l26-36M1444 664l-26-36M1246 662h188" stroke="#7a5230" stroke-width="12" stroke-linecap="round"/></g>
  <g class="maya maya--sea">${put(person('maya'), -42, -118, 84)}<g transform="translate(24 -46) scale(.72) translate(-104 -94)">${CUP}</g></g>
  ${boat('real', 1340, 640, 1.18).replace(/ style="[^"]*"/, '')}
  ${each([[170, 1], [520, 2], [870, 3]], ([x, i]) => crate(x, i) + bench(i, x, ['claude', 'codex', 'claude'][i - 1]))}
  <g class="tub"><path d="M-150-84H150l-20 84H-130z" fill="#a4aeb9"/><path d="M-150-84H150l-3 14H-147z" fill="#c9d1da"/><path d="M-142-56H142M-136-26H136" stroke="#8a95a2" stroke-width="3"/><path class="tub__w" d="M-144-84q12-7 24 0t24 0 24 0 24 0 24 0 24 0 24 0 24 0 24 0 24 0 24 0 24 0v14h-288z" fill="#7cc3d8"/>${each([[14, 0], [28, 0.35], [20, 0.7], [36, 1], [8, 1.25], [26, 1.6]], ([x, d], i) => `<circle class="bub" style="--d:${d}s" cx="${x}" cy="-88" r="${4 + (i % 3) * 2}"/>`)}</g>
  <g class="looks looks--1">${put(robot('antigravity'), -42, -112, 86)}</g><g class="looks looks--2">${put(robot('opencode'), -42, -112, 86)}</g>
  <g class="tins">${tin('claude', 0, '#d9683c')}${tin('codex', 62, '#17181d')}</g>
  <g class="painter painter--1">${put(robot('claude', { arm: '<path d="M83 95 96 60" stroke="#8a5a34" stroke-width="5"/><path d="M91 60l5-16 8 15z" fill="#2f7fa3"/>' }), -44, -114, 88)}</g><g class="painter painter--2">${put(robot('codex', { arm: '<path d="M83 95 96 60" stroke="#8a5a34" stroke-width="5"/><path d="M91 60l5-16 8 15z" fill="#2f7fa3"/>' }), -44, -114, 88)}</g>
  <g class="maya maya--yard">${put(person('maya', { full: true, arm: 'hold', hold: CUP }), -42, -168, 84)}</g><g class="gull">${gull}</g>
  <g class="think"><g class="th th--1" transform="translate(1130 420)"><circle r="38"/><path d="M-4-22 22 14H-4zM-8-16V14h-14z" fill="#e2513f"/></g><g class="th th--2" transform="translate(1216 372)"><circle r="38"/><rect x="-10" y="-14" width="20" height="28" rx="6" fill="#ffd66b" stroke="#3b2f2a" stroke-width="4"/><path d="M-9-14q9-11 18 0z" fill="#3b2f2a"/></g><g class="th th--3" transform="translate(1306 414)"><circle r="38"/><text x="0" y="8" text-anchor="middle">Abc</text></g><g class="th th--0"><circle cx="1212" cy="442" r="8"/><circle cx="1206" cy="462" r="5"/></g></g>
  <rect class="night" x="-3000" y="-900" width="9000" height="3000"/><g class="visitor"><path d="M-70-24Q-60 0-36 0H38Q64-2 74-26 0-16-70-24z" fill="#8a5a34"/>${put(person('priya'), -28, -84, 60)}<path d="M-70-24Q-60 0-36 0H38Q64-2 74-26 0-16-70-24z" fill="#b07a45"/></g>
  <path class="front" d="M1716 742q30-12 60 0t60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0 60 0V2200H1892V1200C1862 960 1808 830 1716 742z" fill="url(#yd-sea)"/><g class="glow"><circle r="150" fill="url(#yd-glow)"/></g>`;

const note = (cls, x, y, set, what) => choice(`note ${cls}`, x, y, set, `${set.endsWith('fix') ? 'Fix it' : 'Leave it'}: ${what}`, `<b>${what}</b><span><i class="note__y">Fix it</i><i class="note__n">Leave it</i></span>`);
const over = [
  say('q q--bub', 640, 500, 'It bubbles.'), say('q q--typ', 1010, 470, 'It says SHIPF<b>SA</b>T.'),
  note('note--hole', 520, 604, 'hole=leave', 'A screw goes through the hull'), note('note--name', 876, 470, 'name=leave', 'The name is spelled wrong'), note('note--big', 524, 352, 'big=fix', 'The lamp could be bigger'),
  say('q q--dry', 1218, 520, 'Empty.'), say('q q--next', 1500, 520, 'I still have plenty.'),
  say('q q--is', 2640, 662, 'Is that yours?'), say('q q--mine', 2272, 630, 'All mine.'), say('q q--wet', 2272, 630, 'All mine. A bit wet.'),
].join('');

export default {
  title: 'Still just you.\nA whole crew’s work.',
  lede: 'Repeat a saved setup, keep each change on its own worktree, run the check and a second opinion, and apply only the changes you accepted. Your own subscriptions do the work.',
  alt: 'A small boatyard by the sea. Maya builds one boat, alone: helpers work on three copies of it, others check them, and in the evening the finished boat floats at her own jetty.',
  open: { focus: [1010, 322, 620, 380], phone: [1060, 330, 460, 350] },
  intro: { focus: [1000, 320, 640, 380] },
  steps: [
    { at: '9 am', focus: [0, 390, 560, 330], phone: [20, 384, 424, 344], says: 'Maya opens the crate she always opens. Bench, tools and helper stand where she likes them.' },
    { at: '9:10 am', focus: [40, 360, 1110, 370], phone: [30, 320, 1010, 420], shot: { crop: [420, 520, 720, 440] }, says: 'Two more crates. The same boat stands there three times now: one gets a sail, one a lamp, one a name.' },
    { at: '11 am', focus: [350, 380, 820, 380], phone: [350, 400, 760, 350], shot: { crop: [1865, 80, 900, 672] }, says: 'Into the tub with it. Two others come to look, with their hands behind their backs.' },
    { at: '11:30 am', focus: [350, 330, 800, 430], phone: [350, 226, 680, 520], shot: { crop: [812, 1674, 1080, 296] }, says: 'Three notes, and Maya decides. Change one: what you leave stays on the boat until tonight.' },
    { at: '3 pm', focus: [1050, 330, 620, 410], shot: { crop: [1494, 818, 1080, 668] }, says: 'What she said yes to goes on the one real boat. The first tin runs dry in the middle of the stripe. The next one carries on.' },
    { at: '7 pm', focus: [1500, 400, 760, 440], phone: [1640, 430, 520, 400], shot: { crop: [1026, 878, 726, 526] }, says: 'Down the slip it goes, into her own water, to her own jetty.' },
  ],
  end: { at: '9 pm', focus: [1840, 330, 900, 480], phone: [2060, 370, 640, 400], title: 'One builder, one day, and it floats.', text: 'Three ideas in the morning, one reviewed release in the evening. It runs on your subscriptions and on your own server, and the tea is still warm.' },
  close: 'What’s your boat?',
  world, over,
};
