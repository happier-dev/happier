// On the go: Kofi turns the long skipping rope at his granddaughter's birthday, on a flat roof, and must not let go. Across the city, on the roof
// of his minigolf, the windmill of hole seven spits every ball back out. He has it repaired with the one thumb that is free: he asks, says yes
// (data-yes on the stage), listens, has a look, writes the sign himself (data-sign), leaves the paint for Monday, and then he can jump, too.
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
/** A guest's left arm hangs in the shared drawing. Here it goes up in the air, or is drawn beside the figure because it holds a phone. */
const HANGS = /<path d="M31 106c-7 16-8 30-5 46"([^>]*)\/><circle cx="26" cy="154"/;
const armUp = (svg) => svg.replace(HANGS, '<path d="M30 106c-14-6-18-26-16-46"$1/><circle cx="14" cy="58"');
const noArm = (svg) => svg.replace(HANGS, '<path d=""$1/><circle cx="-90" cy="154"');
const HOLDS = '<path d="M21 74Q5 88-3 70" fill="none" stroke="#1f7a72" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><g transform="rotate(-8 -8 48)"><rect x="-21" y="26" width="25" height="44" rx="5" fill="#17181d"/><rect class="tel" x="-18" y="30" width="19" height="36" rx="2.500"/></g><circle cx="-4" cy="66" r="6" fill="#8a5636"/><path d="M-2 64L-7 53" stroke="#8a5636" stroke-width="6" stroke-linecap="round"/>';

const KOFI = { hair: 'short', tint: 5, skin: 3, cloth: '#1f7a72', extra: 'beard' };
const GUESTS = {
  esi: [{ hair: 'curls', tint: 1, skin: 3, cloth: '#ffcf4a' }, 0.64], teen: [{ hair: 'long', tint: 1, skin: 2, cloth: '#e85d75', extra: 'phones' }, 0.92], uncle: [{ hair: 'bald', tint: 1, skin: 3, cloth: '#3e6fc4' }, 1, 1.24],
  gran: [{ hair: 'bun', tint: 5, skin: 3, cloth: '#8b4fa8', extra: 'glasses' }, 0.9], sam: ['sam', 1], priya: ['priya', 0.96],
};
/** Somebody who can jump: the outer group is where they stand, the inner one leaves the ground each time the rope comes by. */
const guest = (id) => { const [who, tall, wide = 1] = GUESTS[id], w = 78 * tall * wide, h = 156 * tall; return `<g class="gst gst--${id}"><ellipse cy="1" rx="${(w * 0.38).toFixed(0)}" ry="5" class="shade"/><g class="hop"><g transform="scale(${wide} 1)">${put(armUp(person(who, { full: true, arm: 'up' })), -39 * tall, -h, 78 * tall)}</g>${id === 'esi' ? '<path d="M-15-95l4-16 7 10 6-13 6 13 7-10 3 16z" fill="#ffcf4a" stroke="#c98a1e" stroke-width="2"/>' : ''}</g></g>`; };

const HOUSES = [[-900, 330, 190], [-690, 400, 150], [-520, 300, 130], [-370, 420, 200], [-150, 350, 120], [-10, 430, 150], [160, 380, 110], [290, 440, 170], [1060, 380, 140], [1220, 300, 170], [1410, 410, 190], [1620, 340, 130], [1770, 430, 210], [2000, 360, 160]];
const FAR = [[-1000, 260, 120], [-840, 210, 80], [-600, 240, 90], [-420, 190, 70], [-260, 270, 130], [-60, 230, 80], [60, 300, 120], [210, 250, 70], [330, 330, 140], [480, 270, 90], [1040, 230, 90], [1160, 290, 120], [1330, 220, 80], [1540, 270, 110], [1700, 200, 90], [1900, 290, 150]];
const panes = (x, y, w, i) => each([0, 1, 2], (r) => each([...Array(Math.floor((w - 20) / 32))], (_, c) => ((r * 5 + c * 3 + i) % 4 ? '' : `M${x + 14 + c * 32} ${y + 24 + r * 44}h16v22h-16z`)));
const tank = (x, y) => `<path d="M${x - 16} ${y}v-20M${x + 16} ${y}v-20" class="b2l"/><path class="b2" d="M${x - 24} ${y - 62}h48v44h-48zM${x - 28} ${y - 62}L${x} ${y - 82}l28 20z"/>`;
const lamps = (x0, x1, y) => `<path d="M${x0} ${y}Q${(x0 + x1) / 2} ${y + 90} ${x1} ${y}" fill="none" stroke="#5c2b34" stroke-width="3"/>${each([...Array(7)], (_, i) => { const t = (i + 0.5) / 7, x = x0 + (x1 - x0) * t; return `<g transform="translate(${x.toFixed(0)} ${(y + 180 * t * (1 - t)).toFixed(0)})"><circle class="lan__g" cy="16" r="32"/><path class="lan lan--${i % 3}" d="M-11 6h22l3 10-3 11h-22l-3-11z"/></g>`; })}`;

/** The windmill of hole seven, on the other roof. Its sails turn round 800, 222. */
const SAIL = '<path d="M-3 0h6v-96h-6z" fill="#6b3b34"/><path d="M4-92h24v74H4z" fill="#fff6e6"/><path d="M4-74h24M4-56h24M4-38h24M16-92v74" stroke="#d9b9a0" stroke-width="2.400"/>';
const mill = `<g class="mill"><path d="M722 400v-28q0-10 10-10h136q10 0 10 10v28z" fill="#e8c7a2"/><path d="M722 400v-14a13 13 0 0 1 13 14zM878 400v-14a13 13 0 0 0-13 14z" fill="#3a2028"/><path d="M768 200h64l22 164H746z" fill="#d8503f"/><path d="M766 214h68l4 26H762zM756 292h88l4 26h-96z" fill="#fff0dc"/><path d="M762 202q4-46 38-46t38 46z" fill="#7a2f33"/><path d="M786 364v-34q0-14 14-14t14 14v34z" fill="#7a2f33"/>
  <g class="sails"><g class="spin">${each([0, 90, 180, 270], (a) => `<g transform="rotate(${a})">${SAIL}</g>`)}<g class="rider">${put(robot('codex'), -26, -104, 52)}</g></g></g><circle cx="800" cy="222" r="9" fill="#ffcf4a"/></g>`;
const cog = (r, n) => `<path d="${each([...Array(n * 2)], (_, i) => { const a = (i * Math.PI) / n, b = a + Math.PI / n, R = i % 2 ? r : r * 1.24; return `${i ? 'L' : 'M'}${(R * Math.cos(a)).toFixed(1)} ${(R * Math.sin(a)).toFixed(1)}L${(R * Math.cos(b)).toFixed(1)} ${(R * Math.sin(b)).toFixed(1)}`; })}z"/><circle r="${(r * 0.36).toFixed(1)}" fill="#2a1a2c"/>`;
const mark = (x, y, w, t) => `<g transform="translate(${x} ${y})"><rect x="${-w / 2}" y="-15" width="${w}" height="28" rx="14" fill="#fff"/><text y="5" text-anchor="middle">${t}</text></g>`;

/** What Kofi sees on his phone, as large as the sky: first the inside of the mill, then the sign and his own thumb. */
const lens = `<g class="lens"><rect x="-186" y="-112" width="372" height="224" rx="34" fill="#17181d"/><rect x="-174" y="-100" width="348" height="200" rx="24" fill="#3b2440"/><rect x="-6" y="-105" width="12" height="4" rx="2" fill="#3b3b44"/>
  <g class="lens__in"><g transform="translate(-92 14)"><g class="turn" fill="#d9a441">${cog(46, 11)}</g></g><g transform="translate(6 -20)"><g class="turn turn--back" fill="#e0785a">${cog(38, 9)}</g></g><g class="nw" transform="translate(102 22)"><g class="turn" fill="#7fc4b4">${cog(44, 10)}</g></g>${mark(-92, 82, 92, 'changed')}${mark(6, -76, 92, 'changed')}${mark(108, 86, 60, 'new')}</g>
  <g class="lens__sign"><rect x="-150" y="-62" width="300" height="118" rx="12" fill="#fff6e6"/><text class="big" y="-26" text-anchor="middle">Hole 7</text><g class="wd"><text class="huge wd--shut" y="28" text-anchor="middle">SHUT</text><text class="huge wd--open" y="28" text-anchor="middle">OPEN</text><text class="huge wd--jump" y="28" text-anchor="middle">GONE JUMPING</text></g><g class="thumb"><path d="M0 0q-22-6-24 16-2 20 14 40l22 40 62-26L58 30Q38 4 0 0z" fill="#8a5636"/><path d="M-20 12q2-12 16-10 12 2 20 14-6 10-20 8-12-2-16-12z" fill="#c99a7c"/><path d="M4 92l74-32q8-3 12 5l16 36q3 8-5 12l-68 29q-8 3-12-5L0 104q-3-8 4-12z" fill="#1f7a72"/></g></g></g>`;

const world = `<defs><linearGradient id="rf-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="rf-l"><stop offset="0" stop-color="#ffd27a" stop-opacity=".75"/><stop offset="1" stop-color="#ffd27a" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="1800" fill="url(#rf-sky)"/><g class="stars">${each([...Array(60)], (_, i) => `<circle cx="${((i * 397) % 3000) - 900}" cy="${((i * 211) % 620) - 420}" r="${1.300 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="54"/>
  <path class="b1" d="M-3000 700V330H3000V700z"/><g class="b1">${each(FAR, ([x, y, w]) => `<path d="M${x} 700V${y}h${w}v${700 - y}z"/>`)}<path d="M-330 270v-30q40-60 80 0v30zM-291 214v-26M1580 270l40-90 40 90z"/></g>
  <g class="b2">${each(HOUSES, ([x, y, w]) => `<path d="M${x} 700V${y}h${w}v${700 - y}z"/>`)}</g>${tank(-440, 300)}${tank(1300, 300)}${tank(30, 430)}<path class="pane" d="${each(HOUSES, ([x, y, w], i) => panes(x, y, w, i))}"/>
  <path d="M548 700V414h470v286z" class="b3"/><path d="M536 398h494v18H536z" fill="#f3d7b0"/><path d="M548 392h470v8H548z" fill="#4f9a5b"/><path class="pane" d="M572 520h26v36h-26zM622 520h26v36h-26zM902 520h26v36h-26zM952 520h26v36h-26zM722 520h26v36h-26zM802 520h26v36h-26z"/>
  <path d="M944 393v-58" stroke="#fff6e6" stroke-width="5"/><path class="flag" d="M946 336l36 13-36 14z" fill="#ffcf4a"/><ellipse cx="944" cy="393" rx="13" ry="3.500" fill="#1f3a24"/><path d="M560 392v-26h34" stroke="#f3d7b0" stroke-width="5" fill="none"/>
  <g class="tent"><path d="M582 392v-40M650 392v-40" stroke="#f3d7b0" stroke-width="4"/><path d="M572 354q44-34 88 0z" fill="#ffcf4a"/><path d="M596 392h40M600 392v-16h32v16" stroke="#7a2f33" stroke-width="5" fill="none"/></g>
  ${mill}<circle class="ball" r="7"/><g class="fixer"><g class="fix__in">${put(robot('codex', { arm: '<path d="M74 94h24v16H74z" fill="#ffcf4a"/><path d="M80 94v-6h12v6" fill="none" stroke="#2c2f45" stroke-width="3"/>' }), -27, -70, 54)}</g></g>
  <g class="tins">${each([['#d8503f', 0], ['#3e6fc4', 24], ['#4f9a5b', 48]], ([c, x]) => `<path d="M${x} -20h19v20h-19z" fill="#fff6e6"/><path d="M${x} -14h19v9h-19z" fill="${c}"/>`)}<g class="sheet"><path d="M-8 2q-2-26 8-28 34-8 68 0 10 4 8 28-10-6-20 0t-22 0-22 0-20 0z" fill="#fff"/><text x="34" y="-6" text-anchor="middle">Mon</text></g></g>
  <g class="board"><rect x="686" y="424" width="228" height="74" rx="8" fill="#fff6e6"/><text class="mid" x="800" y="450" text-anchor="middle">Hole 7</text><g class="wd"><text class="big wd--shut" x="800" y="482" text-anchor="middle">SHUT</text><text class="big wd--open" x="800" y="482" text-anchor="middle">OPEN</text><text class="big wd--jump" x="800" y="482" text-anchor="middle">GONE JUMPING</text></g></g>
  ${lens}
  <path d="M-3000 612H6000V2400H-3000z" class="floor"/><path d="M-3000 578H6000v52H-3000z" class="wall"/><path d="M-3000 566H6000v14H-3000z" class="edge"/><path class="tile" d="M-3000 690H6000M-3000 790H6000M-3000 920H6000${each([...Array(26)], (_, i) => `M${-700 + i * 110} 630L${-1160 + i * 146} 1000`)}"/>
  ${each([-520, 60, 1000, 1580], (x) => `<path d="M${x} 640V446" stroke="#5c2b34" stroke-width="8" stroke-linecap="round"/>`)}${lamps(-520, 60, 452)}${lamps(1000, 1580, 452)}
  <g class="table"><path d="M36 672v54M150 672v54" stroke="#5c2b34" stroke-width="8"/><path d="M20 662h146v12H20z" fill="#fff6e6"/><path d="M20 672h146v14l-12-6-12 6-12-6-13 6-12-6-12 6-12-6-13 6-12-6-12 6-12-6-12 6z" fill="#e85d75"/>${each([0, 1, 2, 3, 4, 5], (i) => `<g class="sl sl--${i}" transform="translate(${36 + i * 19} 0)"><path d="M0 622h19v40H0z" fill="#f7dcae"/><path d="M0 652h19" stroke="#e85d75" stroke-width="4"/><path d="M0 621h19v18q-3 6-7 0-3 5-6 0-3 4-6 0z" fill="#fff"/><circle cx="9.500" cy="617" r="4.500" fill="#d8323f"/></g>`)}</g>
  ${each(['gran', 'sam', 'priya'], guest)}<g class="turner"><circle cx="838" cy="702" r="30" fill="none" stroke="#2c3242" stroke-width="6"/><circle cx="838" cy="702" r="5" fill="#2c3242"/><path d="M806 676h50v-46M806 676l-14 42h-14" stroke="#2c3242" stroke-width="7" fill="none" stroke-linejoin="round" stroke-linecap="round"/><path d="M838 672h-38v44" stroke="#46506a" stroke-width="17" fill="none" stroke-linejoin="round" stroke-linecap="round"/><path d="M790 722h16" stroke="#17161a" stroke-width="9" stroke-linecap="round"/>${put(person({ hair: 'bun', tint: 1, skin: 3, cloth: '#f08a4b' }), 793, 580, 84)}<path d="M822 646q-22 10-34-4" stroke="#f08a4b" stroke-width="11" fill="none" stroke-linecap="round"/><circle cx="786" cy="640" r="6" fill="#8a5636"/></g>
  <path class="rope rope--back" d="M262 640C380 760 668 760 786 640"/>
  ${each(['uncle', 'teen', 'esi'], guest)}<g class="kofi kofi--jump"><ellipse cy="1" rx="30" ry="5" class="shade"/><g class="hop">${put(armUp(person(KOFI, { full: true, arm: 'up' })), -41, -164, 82)}</g></g>
  <path class="rope rope--front" d="M262 640C380 760 668 760 786 640"/><g class="kofi kofi--turn"><ellipse cx="40" cy="165" rx="30" ry="5" class="shade"/>${put(noArm(person(KOFI, { full: true, arm: 'hold' })), 0, 0, 82)}<circle class="buzz" cx="-8" cy="48" r="26"/>${HOLDS}</g>
  <rect class="veil" x="-3000" y="-1200" width="9000" height="3600"/>`;

const over = [
  say('q q--dont', 524, 588, 'Grandpa, don’t stop!'), say('q q--look', 232, 548, 'Hole seven. Have a look?'), say('q q--way', 660, 306, 'On my way.'),
  `<div class="st-say q ask" data-xy="232 548"><b>I have to stop the mill for ten minutes. All right?</b><button type="button" data-set="yes=1" aria-pressed="false" aria-label="Yes, stop the mill">Yes</button></div>`, say('q q--thx', 690, 160, 'Thank you!'),
  say('q q--brief', 232, 548, '“It turns the right way now.”'), say('q q--slow', 232, 548, 'Good. And now slower!'),
  choice('pk', 290, 482, 'sign=jump', 'Write Gone jumping on the sign instead of Open', '<b>What should the sign say?</b><span><i class="pk__y">Open</i><i class="pk__n">Gone jumping</i></span>'),
  say('q q--paint', 676, 300, 'Red, blue or green?'), say('q q--mon', 232, 548, 'Monday.'),
  say('q q--last', 74, 606, 'One slice left. His.'),
].join('');

export default {
  title: 'Stay at the party.\nFix it with a thumb.',
  lede: 'Start a fix on your own machine from your phone, answer what it asks, hear what changed, correct one line yourself, and leave what can wait for later.',
  alt: 'A birthday on a flat roof above the city. Kofi turns a long skipping rope with one hand and holds his phone in the other. On a roof far across the city, the windmill of his minigolf is being repaired while more and more people jump in.',
  open: { focus: [120, 120, 900, 640], phone: [138, 130, 882, 620] },
  intro: { focus: [20, 116, 1000, 646], phone: [138, 130, 862, 620] },
  steps: [
    { at: '3:05 pm', focus: [20, 116, 1000, 646], phone: [540, 130, 480, 380], says: 'Hole seven sends every ball back. Kofi can’t let go of the rope, so his free thumb asks somebody who is over there already.' },
    { at: '3:20 pm', focus: [20, 116, 1000, 646], phone: [138, 100, 822, 640], says: 'The helper wants to open the mill, and for that it has to stand still. It doesn’t just do it. It asks.' },
    { at: '4 pm', focus: [20, 116, 1000, 646], phone: [138, 100, 822, 640], says: 'Kofi has it told to him, between two turns of the rope. The right way round, but like an aeroplane. He says so.', shot: { crop: [1054, 870, 880, 504], alt: 'The spoken brief written down: the nightly release failed at Publish, and two sessions are ready, with 18 and 24 tests passed.' } },
    { at: '4:20 pm', focus: [20, 116, 1000, 646], phone: [90, 120, 400, 330], says: 'Told is good, seen is better. He looks into the mill himself: two wheels changed, one is new.', shot: { crop: [0, 190, 782, 350] } },
    { at: '5 pm', focus: [20, 116, 1000, 646], phone: [90, 120, 640, 560], says: 'The sign still says “Shut”. That’s one word, so he does it himself. Choose what it should say tonight.', shot: { crop: [0, 744, 780, 330] } },
    { at: '6 pm', focus: [20, 116, 1000, 646], phone: [540, 130, 480, 380], says: 'Which colour should the door be? A good question. For Monday.' },
  ],
  end: { at: '9 pm', focus: [20, 116, 1000, 646], phone: [170, 420, 700, 340], title: 'Both hands free.', text: 'The mill turns, the ball goes in, and Kofi was there the whole time. The rope never stopped. Now somebody else can turn it.' },
  close: 'Stay where you are.',
  world, over,
};
