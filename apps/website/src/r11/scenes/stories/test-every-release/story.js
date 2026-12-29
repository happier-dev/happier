// Test every release: a ghost castle, the day before it opens again. One long hall in bright work light: Kim has a list of 84 frights, an agent
// walks through like a visitor, opens the chest twice, and then there are two ghosts (data-ghost keeps the second one until opening night).
// A clockwork mouse walks the same footprints and is afraid of nothing; at two in the morning five of them set everything off for nobody.
import { choice, person, put, robot, say, somebody } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const BOT = (id, arm = '') => robot(id, { arm });
const ghost = (cls) => `<g class="gh ${cls}"><g class="gh__in"><path d="M-40 0V-62Q-40-108 0-108T40-62V0q-10 12-20 0t-20 0-20 0-20 0z" fill="var(--ghost)"/><path d="M-40-54q-20 4-24-16M40-54q20 4 24-16" stroke="var(--ghost)" stroke-width="15" stroke-linecap="round" fill="none"/><ellipse cx="-13" cy="-70" rx="6" ry="9" fill="#26303a"/><ellipse cx="13" cy="-70" rx="6" ry="9" fill="#26303a"/><ellipse class="gh__m" cx="0" cy="-44" rx="9" ry="12" fill="#26303a"/></g></g>`;
const SKULL = '<path d="M-22-14Q-26-48 0-48T22-14L13-6V4H-13V-6z" fill="#f7f1df"/><circle cx="-9" cy="-24" r="6.500" fill="#2a2430"/><circle cx="9" cy="-24" r="6.500" fill="#2a2430"/><path d="M-3-12L0-18l3 6zM-6-2v6M0-2v6M6-2v6" stroke="#2a2430" stroke-width="2.400" fill="#2a2430"/>';
const skeleton = `<g class="sk"><g transform="translate(0 -150)">${SKULL}</g><path d="M0-146V-78M-24-130H24M-20-114H20M-16-98H16M-14-76H14" stroke="#f7f1df" stroke-width="8" stroke-linecap="round"/><path d="M-24-130l-16 34 8 30M24-130l30-16 22 16M-10-76l-5 38 2 38M10-76l5 38-2 38" fill="none" stroke="#f7f1df" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M-11-140l11 6 11-6v14l-11-6-11 6z" fill="#d8574b"/></g>`;
const armour = `<path d="M-62 0H62V-22H-62z" fill="#6d4c3a"/><path d="M-20-22V-94M20-22V-94" stroke="#98a5b3" stroke-width="25"/><path d="M-36-22h32M4-22h32" stroke="#76838f" stroke-width="13" stroke-linecap="round"/><path d="M-46-206Q0-222 46-206L36-92H-36z" fill="#b3bfcb"/><path d="M0-212V-94M-38-128H38" stroke="#8c99a6" stroke-width="4"/><path d="M-50-196q-24 40-10 84M50-196q30 30 22 76" fill="none" stroke="#98a5b3" stroke-width="20" stroke-linecap="round"/><path d="M76-20V-300" stroke="#6d4c3a" stroke-width="8"/><path d="M76-344l16 44H60z" fill="#dfe6ec"/><path d="M-26-216V-262q0-30 26-30t26 30v46z" fill="#2a2430"/><g class="eyes"><circle cx="-9" cy="-246" r="6" fill="#ffe27a"/><circle cx="9" cy="-246" r="6" fill="#ffe27a"/></g><g class="visor"><path d="M-30-216V-262q0-34 30-34t30 34v46z" fill="#b3bfcb"/><path d="M-18-250H18M-18-238H18" stroke="#2a2430" stroke-width="4"/></g><path d="M0-296q-6-30 30-34-10 16-14 36z" fill="#d8574b"/>`;
const mouse = '<g id="ca-mouse"><path d="M-34-8q-22 4-30-12" fill="none" stroke="#e59a9a" stroke-width="4" stroke-linecap="round"/><path d="M-36-4Q-36-36-2-36 26-34 40-6L38-2H-34z" fill="#9aa3b5"/><circle cx="8" cy="-36" r="12" fill="#b9c1cf"/><circle cx="8" cy="-36" r="6" fill="#e59a9a"/><circle cx="24" cy="-20" r="3" fill="#241f2a"/><circle cx="41" cy="-7" r="4" fill="#e59a9a"/><circle cx="-18" cy="0" r="7" fill="#4b4453"/><circle cx="18" cy="0" r="7" fill="#4b4453"/><path d="M-16-36v-16" stroke="#e6b23c" stroke-width="5"/></g>';
const KEY = '<path class="key" d="M-16-52m-13-6a7 7 0 1 1 13 4 7 7 0 1 1 13-4 7 7 0 1 1-13 6 7 7 0 1 1-13-6z" fill="#e6b23c"/>';
const mouseAt = (cls, x) => `<g class="mo ${cls}" style="--x:${x}px"><g class="mo__in"><use href="#ca-mouse"/>${KEY}</g></g>`;
const chestPic = (n) => `<path d="M-20 16h40v16h-40z" fill="#8a5a3a"/>${each([...Array(n)], (_, i) => `<path d="M${-9 + i * 13 - (n - 1) * 6} 16V-4q0-12 9-12t9 12v20z" fill="#e8f6f0"/><path d="M${-3 + i * 13 - (n - 1) * 6}-3h.1M${3 + i * 13 - (n - 1) * 6}-3h.1" stroke="#26303a" stroke-width="4" stroke-linecap="round"/>`)}${n ? '<path d="M-22 14l4-12h36l4 12" fill="none" stroke="#6d4c3a" stroke-width="4"/>' : '<path d="M-22 16q0-14 22-14t22 14z" fill="#a56d46"/>'}`;
const FRAMES = [[300, 0, '0:15'], [404, 1, '1:01'], [508, 0, '1:44'], [612, 2, '2:18']];
const frame = ([x, n, at], i) => `<g class="fr fr--${i}" transform="translate(${x} 244)"><path d="M-44-54H44V48H-44z" fill="#c9963c"/><path d="M-36-46H36V40H-36z" fill="var(--paint)"/>${chestPic(n)}<g class="fr__t"><path d="M-27 54H27v24H-27z" fill="#fffaf0"/><text y="72" text-anchor="middle">${at}</text></g></g>`;
const win = (x) => `<g transform="translate(${x} 0)"><path d="M-46 330V190q46-70 92 0v140z" fill="#fff" opacity=".25"/><path class="pane" d="M-38 324V194q38-58 76 0v130z"/><path d="M0 160v164M-38 246H38" stroke="var(--oak)" stroke-width="7"/><path d="M-46 330V190q46-70 92 0v140z" fill="none" stroke="var(--oak)" stroke-width="10"/></g>`;
const FEET = each([...Array(17)], (_, i) => `M${330 + i * 62} ${i % 2 ? 668 : 682}h15`);
const kim = { hair: 'bob', tint: 1, skin: 4, cloth: '#3f6fb5' };

const world = `<defs>${mouse}<pattern id="ca-paper" width="96" height="112" patternUnits="userSpaceOnUse"><path d="M0 0h48v112H0z" fill="#fff" opacity=".07"/><path d="M14 34q5-9 10-2 5-7 10 2-5-2-7 3l-3 4-3-4q-2-5-7-3zM62 90q5-9 10-2 5-7 10 2-5-2-7 3l-3 4-3-4q-2-5-7-3z" fill="#000" opacity=".1"/></pattern><radialGradient id="ca-glow"><stop offset="0" stop-color="#ffd98a" stop-opacity=".85"/><stop offset="1" stop-color="#ffd98a" stop-opacity="0"/></radialGradient><radialGradient id="ca-green"><stop offset="0" stop-color="#8ff0c4" stop-opacity=".6"/><stop offset="1" stop-color="#8ff0c4" stop-opacity="0"/></radialGradient></defs>
  <path class="wall" d="M-3000-1200H6000V700H-3000z"/><path d="M-3000-1200H6000V700H-3000z" fill="url(#ca-paper)"/><path class="oak" d="M-3000 76H6000v26H-3000zM-3000 480H6000v14H-3000z"/><path class="panel" d="M-3000 494H6000v150H-3000z"/><path class="oak" d="${each([...Array(60)], (_, i) => `M${-3000 + i * 150} 494h10v150h-10z`)}"/>
  <path class="floor" d="M-3000 640H6000V2200H-3000z"/><path d="M-3000 640H6000v10H-3000z" fill="#000" opacity=".18"/><path class="carpet" d="M-3000 700H6000v34H-3000z"/>
  ${each([-420, -40, 850, 1840, 2240], win)}<path d="M20 100q40 60 120 50M1700 100q-40 54-110 46" fill="none" stroke="#fff" stroke-width="2.500" opacity=".45"/>
  <g class="work">${each([300, 700, 1100, 1500], (x) => `<path d="M${x - 70} 102v34M${x + 70} 102v34" stroke="#4b4453" stroke-width="4"/><path d="M${x - 92} 136h184v14h-184z" fill="#fffdf2"/>`)}</g>
  <g class="cans">${each([180, 760, 1250, 1640], (x) => `<circle cx="${x}" cy="330" r="120" fill="url(#ca-glow)"/><path d="M${x - 6} 372h12v-30h-12z" fill="#fff3d0"/><path d="M${x} 340q-9-12 0-24 9 12 0 24z" fill="#ffb02e"/><path d="M${x - 20} 372h40l-8 12h-24z" fill="#c9963c"/>`)}</g>
  ${each(FRAMES, frame)}
  <g class="cup" transform="translate(720 644)"><path d="M-72 0V-250H72V0z" fill="var(--oak)"/><path d="M-60-10V-238H60V-10z" fill="#241b26"/>${skeleton}<path class="cup__d" d="M-60-10V-238H60V-10z" fill="#8a5a3a"/><path d="M-84-250H84v-16H-84z" fill="var(--oak)"/></g>
  <g transform="translate(1010 644)">${armour}</g>
  <g class="gate" transform="translate(1540 644)"><path d="M-96 0V-230q96-110 192 0V0z" fill="var(--oak)"/><path class="gate__in" d="M-78 0V-222q78-88 156 0V0z"/><clipPath id="ca-arch"><path d="M-78 0V-222q78-88 156 0V0z"/></clipPath><g clip-path="url(#ca-arch)"><g class="grid"><path d="M-60-300V0M-30-300V0M0-300V0M30-300V0M60-300V0M-80-220H80M-80-150H80M-80-80H80M-80-20H80" stroke="#59616e" stroke-width="8"/></g></g></g>
  <g class="cord"><path d="M1392 102V516" stroke="#c9963c" stroke-width="5"/><path class="tassel tassel--red" d="M1378 516h28l6 46h-40z" fill="#d8383a"/><path class="tassel tassel--green" d="M1378 516h28l6 46h-40z" fill="#2f9e64"/><path d="M1380 508h24v14h-24z" fill="#c9963c"/></g>
  <circle class="halo" cx="430" cy="470" r="190" fill="url(#ca-green)"/>
  <g class="chest" transform="translate(430 644)"><g class="lid"><path d="M-78-70q0-44 40-44h76q40 0 40 44z" fill="#a56d46"/><path d="M-12-114h24v44h-24z" fill="#c9963c"/></g><path d="M-70-72h140v10h-140z" fill="#241b26"/>${ghost('gh--2')}${ghost('gh--1')}<path d="M-78-70H78V0H-78z" fill="#8a5a3a"/><path d="M-78-70H78v11H-78z" fill="#6d4c3a"/><path d="M-60-70h13V0h-13zM47-70h13V0H47z" fill="#c9963c"/><path d="M-12-70h24v26h-24z" fill="#c9963c"/></g>
  <path class="feet" d="${FEET}"/>
  <g class="who kim"><path class="list" d="M34-62l30 4-6 60H-60q-34 0-34 12t34 12H-150l0-24H-74q-12-24 14-24H20z" fill="#fffaf0"/><path class="list" d="M36-46l20 3M34-34l20 3M32-22l18 2M-56 8h40M-4 8h40M-120 10h30" stroke="#b7a98f" stroke-width="3"/>${put(person(kim, { full: true, arm: 'hold', hold: '<path d="M102 66l26 6-8 40-26-6z" fill="#fffaf0"/><path d="M106 78l14 3M104 88l14 3M102 98l14 3" stroke="#b7a98f" stroke-width="2.600"/>' }), -46, -184, 92)}</g>
  <g class="who tester">${put(BOT('claude'), -46, -120, 92)}</g>
  <g class="four">${[['codex', 1190, 1.36], ['opencode', 1322, 1.02], ['claude', 1420, 0.74], ['antigravity', 1484, 0.44]].map(([id, x, s], i) => `<g class="fo" style="--d:${0.4 + i * 0.3}s" transform="translate(${x} 700)"><g class="fo__in">${put(BOT(id), -50 * s, -128 * s, 100 * s)}</g></g>`).join('')}</g>
  <g class="who mender">${put(BOT('claude', '<path d="M83 95l6-26" stroke="#c9d1da" stroke-width="5" stroke-linecap="round"/><circle cx="91" cy="60" r="9" fill="none" stroke="#c9d1da" stroke-width="5"/>'), -46, -120, 92)}</g>
  ${mouseAt('mo--0', 1330)}${each([1258, 1186, 1114, 1042], (x, i) => mouseAt(`mo--${i + 1}`, x))}
  <g class="crowd">${each([[21, 930, 700, 84], [4, 850, 712, 84], [9, 1150, 706, 84], [13, 1250, 716, 60], [6, 1340, 704, 84]], ([n, x, y, w], i) => `<g class="cw" style="--d:${i * 0.2}s">${put(person(somebody(n), { full: true, arm: i === 1 || i === 4 ? 'up' : 'down' }), x - w / 2, y - w * 2, w)}</g>`)}</g><g class="child">${put(person({ hair: 'curls', tint: 1, skin: 3, cloth: '#f0b93a' }, { full: true, arm: 'up' }), -27, -108, 54)}</g>
  <path class="night" d="M-3000-1200H6000V2200H-3000z"/>`;

const over = [
  say('q q--line', 214, 442, 'One of 84.'), say('q q--boo', 430, 372, 'Boo.'),
  say('q q--aah', 566, 520, 'Aaah!'), say('q q--right', 214, 442, 'Correct.'),
  say('q q--even', 1010, 330, 'Good evening.'), say('q q--shoes', 1484, 634, 'Nice shoes.'),
  say('q q--twice', 580, 512, 'I opened it twice.'), choice('note', 262, 434, 'ghost=two', 'Both ghosts stay', '<b>Now there are two.</b><span><i class="note__y">Keep one</i><i class="note__n">Leave both</i></span>'),
  say('q q--jump', 214, 442, 'It didn’t even blink.'),
  say('q q--boo2', 430, 372, 'Boo?'), say('q q--even2', 1010, 330, 'Good … hello?'),
  say('q q--red', 1130, 520, 'They look for the red one.'), say('q q--green', 978, 442, 'Green is right.'),
  say('q q--scarf', 594, 584, 'You’re cold. Scarf?'), say('q q--85', 214, 442, 'Line 85: what if they like him?'),
].join('');

export default {
  title: 'Tried like a customer.\nBefore the customers.',
  lede: 'You have a list, and before every release somebody goes through it by hand. Let an agent do it once, like a customer. What it did stays as a test, and you look for what nobody has thought of.',
  alt: 'The hall of a ghost castle in bright work light, the day before it opens again. An agent walks through it like a visitor, a clockwork mouse repeats its path at night, and in the evening the real visitors come.',
  open: { focus: [110, 330, 760, 370], phone: [150, 340, 480, 370] },
  intro: { focus: [110, 170, 1000, 560], phone: [150, 340, 480, 370] },
  steps: [
    { at: 'Thursday, 1 pm', focus: [90, 250, 720, 460], phone: [150, 350, 500, 370], says: 'Tomorrow the castle opens again, and every fright has to work. Kim reads out a line, and somebody tries it, like a visitor.' },
    { at: '1:30 pm', focus: [900, 230, 660, 490], phone: [930, 300, 600, 410], says: 'Visitors come in all sizes, so four go at once. What makes three of them jump may be something else for the smallest.' },
    { at: '2:18 pm', focus: [140, 150, 660, 560], phone: [220, 170, 480, 550], says: 'The pictures on the wall have seen it all. The last one shows the second it went wrong, and Kim says what’s to be done.' },
    { at: '4 pm', focus: [120, 130, 1330, 590], phone: [150, 350, 720, 370], says: 'A clockwork mouse gets the same footprints. Chest, cupboard, knight. It needs no courage, and nobody who thinks for it.' },
    { at: 'Friday, 2 am', focus: [120, 130, 1520, 600], phone: [330, 330, 800, 390], says: 'Everybody is asleep. Five mice run their rounds, and the whole castle haunts at the top of its voice, for nobody.' },
    { at: '9 am', focus: [900, 250, 760, 480], phone: [930, 340, 590, 390], says: 'Five mice, one queue. Somebody has hung up a new tassel. Kim says it’s meant to be green, and all five go on.' },
  ],
  end: { at: '8 pm', focus: [110, 110, 1330, 620], phone: [150, 330, 560, 390], title: 'Eighty-four lines, done before breakfast.', text: 'So Kim had the day for line 85, the one that wasn’t on any list.' },
  close: 'What’s on line 85 of your list?',
  world, over,
};
