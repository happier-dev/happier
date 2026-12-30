// One-person company: Ines wants the whole town square under flowers by six in the evening, and there is only her. The square is seen like a
// picture book, a little from above: her drawing becomes chalk, one patch goes first, then the lead brings everybody, small questions stay with it
// and three reach her at her coffee. A black cat sleeps exactly where the fish’s eye goes. What she decides about the cat (data-cat) and the blue
// (data-blue) is what the whole town sees from the tower.
import { choice, person, put, robot, say } from '../parts.js';
import { mini } from '../crowd.js';

const each = (list, draw) => list.map(draw).join('');
const INES = { hair: 'bob', tint: 1, skin: 4, cloth: '#e0567c' };
const BODY = 'M470 640C520 480 740 380 960 380 1180 380 1330 500 1420 610V670C1330 790 1180 900 960 900 740 900 520 800 470 640z';
const TAIL = 'M1404 604Q1500 590 1590 470 1680 390 1768 424 1722 560 1652 640 1704 740 1716 838 1630 834 1562 762 1490 692 1404 680z';
const FIN = ['M800 404Q900 262 1130 288 1096 350 1180 424z', 'M850 886Q890 1006 1090 996 1060 930 1110 866z'];
/** One colour of petals. A patch is empty until its crew has been there. */
const patch = (id, c, d) => `<g class="pt pt--${id}"><path d="${d}" fill="${c}"/></g>`;
const band = (x, w) => `M${x} 340Q${x + 46} 640 ${x} 940H${x + w}Q${x + w + 46} 640 ${x + w} 340z`;
const sea = (x, w) => `M${x} 240h${w}v820h-${w}z`;
/** Somebody small with a basket, 40 wide, feet on 0. The coat is `color`. */
const SMALL = '<g id="sq-r"><path d="M-7 0v-9M7 0v-9" stroke="#2c2f45" stroke-width="7" stroke-linecap="round"/><rect x="-13" y="-30" width="26" height="24" rx="7" fill="currentColor"/><rect x="-17" y="-54" width="34" height="25" rx="8" fill="currentColor"/><rect x="-13" y="-51" width="26" height="18" rx="6" fill="#1a1c2e"/><path d="M-5-44v5M5-44v5" stroke="currentColor" stroke-width="3.400" stroke-linecap="round"/></g><g id="sq-k"><use href="#sq-r"/><path d="M8-22h22l-4 15H12z" fill="#b9814a"/><ellipse cx="19" cy="-22" rx="11" ry="5" fill="#ffd1df"/></g>';
const COATS = ['#e5794e', '#e9e4d8', '#6f92f5', '#cdbf9f'];
/** Everybody at work on the picture, spread evenly like seeds; nobody steps on the cat. `n` of five crews. */
const crowd = [...Array(150)].map((_, i) => { const r = Math.sqrt((i + 0.5) / 150), a = i * 2.39996; return [Math.round(1080 + 800 * r * Math.cos(a)), Math.round(672 + 372 * r * Math.sin(a)), i]; }).filter(([x, y]) => Math.hypot(x - 640, y - 600) > 120).sort((a, b) => a[1] - b[1]);
const crew = (n) => `<g class="cw cw--${n}">${each(crowd.filter((c) => c[2] % 5 === n), ([x, y, i]) => `<use href="#sq-${i % 3 ? 'k' : 'r'}" x="${x}" y="${y}" color="${COATS[(i * 7) % 4]}"/>`)}</g>`;
/** The same ones afterwards, in a ring round it. */
const RING = [...Array(84)].map((_, i) => { const a = (i / 84) * Math.PI * 2; return [Math.round(1080 + 872 * Math.cos(a)), Math.round(676 + 432 * Math.sin(a)), i]; });
const rim = (back) => each(RING.filter(([, y]) => (y < 676) === back).sort((a, b) => a[1] - b[1]), ([x, y, i]) => (i % 3 === 1 && !back ? `<g class="tw" transform="translate(${x} ${y})">${mini(i)}</g>` : `<use href="#sq-r" x="${x}" y="${y}" color="${COATS[(i * 5) % 4]}"/>`));
/** Five houses, set down again and again round the square; the wall is `color`. */
const HOUSES = each([196, 236, 178, 252, 214], (h, i) => `<g id="sq-h${i}"><path d="M0 0V-${h}H168V0z" fill="currentColor"/><path d="M-10-${h - 6}l16-46h156l16 46z" fill="${i % 2 ? '#c9674a' : '#b9573f'}"/><path fill="var(--win)" d="M22-${h - 34}h26v40h-26zM70-${h - 34}h26v40h-26zM118-${h - 34}h26v40h-26z${i % 3 ? 'M22-86h26v34H22zM120-86h26v34h-26z' : 'M20-20v-62h128v62z'}"/><path d="${i % 3 ? 'M64 0v-62q20-22 40 0V0z' : 'M12-92h144l10 24H2z'}" fill="${i % 3 ? '#6d5a4d' : '#3f8f7a'}"/></g>`);
const house = (x, i) => `<use href="#sq-h${i % 5}" x="${x}" y="176" color="${['#f3e3c6', '#eebf9f', '#f7efe0', '#d8e2cf', '#f0d79b', '#e9b7a8'][(i * 7) % 6]}"/>`;
const CAT = '<g class="ca__z"><ellipse cx="0" cy="4" rx="62" ry="47" fill="#201c26"/><path d="M-50 22Q-10 62 44 30" fill="none" stroke="#3a3442" stroke-width="5" stroke-linecap="round"/><path d="M-44-14l-6-27 23 13zM-6-28l17-21 7 26z" fill="#201c26"/><ellipse cx="-20" cy="-8" rx="32" ry="26" fill="#2b2632"/><g class="ca__s"><path d="M-37-8q7 6 13 0M-14-9q7 6 13 0" fill="none" stroke="#8d8598" stroke-width="3" stroke-linecap="round"/></g><g class="ca__o"><circle cx="-31" cy="-9" r="10" fill="#ffd84a"/><circle cx="-7" cy="-10" r="10" fill="#ffd84a"/><path d="M-31-17v16M-7-18v16" stroke="#201c26" stroke-width="4.500" stroke-linecap="round"/></g></g>';
const SIT = '<path d="M-22 0q-6-40 14-54 22-6 30 14 10 24 4 40z" fill="#201c26"/><circle cx="-6" cy="-62" r="19" fill="#201c26"/><path d="M-23-68l-1-23 16 12zM0-80l12-13 2 22z" fill="#201c26"/><path d="M-12-64v.1M0-64v.1" stroke="#ffd84a" stroke-width="6" stroke-linecap="round"/><path class="ca__t" d="M22-4q26-4 24-34" fill="none" stroke="#201c26" stroke-width="9" stroke-linecap="round"/>';
const crate = (x, c, i) => `<g class="kr kr--${i}" transform="translate(${x} 262)"><path d="M-36-34H36L30 0H-30z" fill="#b9814a"/><path d="M-34-20H34" stroke="#96643a" stroke-width="3"/><ellipse class="kr__p" cy="-34" rx="33" ry="13" fill="${c}"/><ellipse class="kr__e" cy="-34" rx="33" ry="9" fill="#5e3f26"/></g>`;
const fish = `<g class="fish"><path d="${TAIL}" transform="rotate(0)" fill="#f2762e"/><path d="${BODY}" fill="#f7c531"/><path d="${FIN[0]}" fill="#ef6a9a"/><path d="M470 640Q560 460 740 410 790 640 740 870 560 820 470 640z" fill="#f2762e"/><circle cx="640" cy="590" r="50" fill="#201c26"/></g>`;

const world = `<defs>${SMALL}${HOUSES}<clipPath id="sq-c"><ellipse cx="1080" cy="650" rx="840" ry="404"/></clipPath><clipPath id="sq-b"><path d="${BODY}"/></clipPath><linearGradient id="sq-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient>
  <pattern id="sq-stone" width="120" height="64" patternUnits="userSpaceOnUse"><path d="M0 32h120M0 0h120M30 0v32M92 32v32" fill="none" stroke="var(--joint)" stroke-width="3"/></pattern><pattern id="sq-pet" width="46" height="34" patternUnits="userSpaceOnUse"><g fill="#fff" opacity=".34"><ellipse cx="9" cy="8" rx="8" ry="4" transform="rotate(24 9 8)"/><ellipse cx="33" cy="21" rx="8" ry="4" transform="rotate(-30 33 21)"/></g><g fill="#3b1530" opacity=".13"><ellipse cx="30" cy="6" rx="8" ry="4" transform="rotate(60 30 6)"/><ellipse cx="11" cy="25" rx="8" ry="4" transform="rotate(-12 11 25)"/></g></pattern></defs>
  <rect x="-3000" y="-1600" width="9000" height="1700" fill="url(#sq-sky)"/><path d="M-3000 60V-90Q-2200-190-1500-110T-100-130 900-110 1900-160 2900-110 4200-150 6000-110V60z" fill="var(--hill)"/>
  <rect x="-3000" y="170" width="9000" height="3000" fill="var(--floor)"/><rect x="-3000" y="170" width="9000" height="3000" fill="url(#sq-stone)"/>
  ${each([...Array(46)], (_, i) => { const x = -2900 + i * 180 + (i > 21 ? 90 : 0) + (i > 24 ? 110 : 0); return x > 1650 && x < 1900 ? '' : house(x, i); })}
  <g class="chalk"><ellipse cx="1080" cy="650" rx="840" ry="404" pathLength="1"/><path d="${BODY}" pathLength="1"/><path d="${TAIL}" pathLength="1"/><path d="${FIN[0]}" pathLength="1"/><path d="${FIN[1]}" pathLength="1"/><path d="M740 410Q790 640 740 870M900 384Q946 640 900 898M1060 390Q1106 640 1060 890M1220 440Q1266 640 1220 848" pathLength="1"/><circle cx="640" cy="590" r="56" pathLength="1"/></g>
  <g class="nums">${each([[350, 660, 1], [560, 720, 2], [828, 650, 3], [988, 650, 4], [1150, 650, 5], [1320, 650, 6], [1580, 640, 7], [1010, 340, 8], [1500, 940, 9]], ([x, y, n]) => `<text x="${x}" y="${y}" text-anchor="middle">${n}</text>`)}</g>
  <g clip-path="url(#sq-c)">${patch('s1', '#4f7ddb', sea(240, 400))}${patch('s2', '#6590ea', sea(640, 440))}${patch('s3', 'var(--sea-3)', sea(1080, 420))}${patch('s4', 'var(--sea-4)', sea(1500, 420))}</g>
  ${patch('f1', '#ef6a9a', FIN[0])}${patch('f2', '#ef6a9a', FIN[1])}<g class="bare"><path d="M1010 996q40 4 80 0-16-40-10-70-46 26-70 70z" fill="var(--floor)"/></g>
  <g clip-path="url(#sq-b)">${patch('b2', '#f7c531', band(740, 160))}${patch('b3', '#ef6a9a', band(900, 160))}${patch('b4', '#fff3e2', band(1060, 160))}${patch('b5', '#d9343f', band(1220, 220))}${patch('b1', '#f2762e', 'M440 340H740Q786 640 740 940H440z')}</g>
  <g class="pt pt--t"><g class="turn"><path d="${TAIL}" fill="#f2762e"/><path d="M1462 594Q1560 540 1640 420L1700 410Q1640 560 1560 640L1650 830 1600 806 1500 680z" fill="#f7c531"/></g></g>
  <g class="pt pt--m"><path d="M474 652q58 34 96 14" fill="none" stroke="#8d2f1a" stroke-width="12" stroke-linecap="round"/><path d="M706 470Q756 640 706 812" fill="none" stroke="#fff3e2" stroke-width="14" stroke-linecap="round"/></g>
  <g class="pt pt--e"><circle cx="640" cy="590" r="58" fill="#fff3e2"/><circle cx="640" cy="590" r="42" fill="#33204a"/><circle cx="624" cy="574" r="12" fill="#fff3e2"/></g>
  <g class="petals"><ellipse cx="1080" cy="650" rx="840" ry="404" fill="url(#sq-pet)"/></g><g class="pt pt--g"><ellipse cx="1080" cy="650" rx="840" ry="404" fill="none" stroke="#2f8a57" stroke-width="30"/><ellipse cx="1080" cy="650" rx="840" ry="404" fill="none" stroke="#fff3e2" stroke-width="16" stroke-dasharray="4 44" stroke-linecap="round"/></g>
  ${each([['#f2762e', 0], ['#f7c531', 1], ['#ef6a9a', 2], ['#fff3e2', 3], ['#4f7ddb', 4], ['#8d5fd0', 5]], ([c, i]) => crate(1010 + i * 84, c, i))}
  <g class="tower"><path d="M1746 330V-150h170v480z" fill="#f7efe0"/><path d="M1746 330V-150h30v480z" fill="#e6d8bf"/><path d="M1804 330v-70q28-34 56 0v70z" fill="#6d5a4d"/><path class="win" d="M1806 90h50v70h-50z"/><path d="M1722-40h218v-16h-218z" fill="#b9a688"/><path d="M1746-150v-10h170v10z" fill="#e6d8bf"/><path d="M1734-160l97-112 97 112z" fill="#b9573f"/><path d="M1786-56V-134q45-40 90 0v78z" fill="#4a3d38"/><g class="bell"><path d="M1812-86q4-6 5-22 2-20 14-20t14 20q1 16 5 22z" fill="#e8b33d"/><circle cx="1831" cy="-82" r="5" fill="#b9812a"/></g><circle cx="1831" cy="30" r="32" fill="#fff"/><path class="hand" d="M1831 30V8" stroke="#3b3330" stroke-width="5" stroke-linecap="round"/><path class="hand hand--h" d="M1831 30V16" stroke="#3b3330" stroke-width="7" stroke-linecap="round"/></g>
  <g class="up up--ines">${put(person(INES, { arm: 'up' }), 1722, -136, 76)}</g><g class="up up--spy">${put(robot('codex', { arm: '<path d="M80 62l38-14" stroke="#b9812a" stroke-width="12" stroke-linecap="round"/>' }), 1722, -146, 74)}</g><g class="rail"><path d="M1722-40v-34M1758-40v-34M1904-40v-34M1940-40v-34M1716-76h52M1896-76h52" stroke="#6d5a4d" stroke-width="6" stroke-linecap="round"/></g>
  <g class="cafe"><path d="M470 250V60" stroke="#8a5a34" stroke-width="8"/><path d="M340 84Q470-24 600 84z" fill="#fff3e2"/><path d="M384 84Q420 20 470 30 440 50 432 84zM508 84Q500 50 470 30 520 20 556 84z" fill="#e0567c"/><g class="sit">${put(person(INES), 372, 146, 84)}</g><path d="M434 222h112v11H434z" fill="#fff"/><path d="M490 230v52M462 282h56" stroke="#4a3d38" stroke-width="7" stroke-linecap="round"/><g class="cup"><path d="M500 206h24v10q0 7-7 7h-10q-7 0-7-7z" fill="#fff" stroke="#c9bda8" stroke-width="2"/><path class="cup__s" d="M507 200q-5-7 0-13M517 200q-5-7 0-13" fill="none" stroke="#a39787" stroke-width="2.600" stroke-linecap="round"/></g></g>
  <g class="rim rim--b">${rim(true)}</g>
  <g class="cat cat--sit">${SIT}</g><g class="cat cat--zzz">${CAT}</g>
  <g class="lead">${put(robot('claude', { arm: '<path d="M70 84h32v40H70z" fill="#8a5a34"/><path d="M74 90h24v30H74z" fill="#fff"/><path d="M78 97h16M78 104h16M78 111h9" stroke="#b9a688" stroke-width="2.400"/>' }), -44, -114, 88)}</g>
  <g class="line">${each([['codex', 790, 346], ['antigravity', 880, 352], ['opencode', 970, 346], ['claude', 1060, 354], ['codex', 1150, 346]], ([w, x, y]) => put(robot(w), x - 36, y - 94, 72))}</g>
  <g class="one">${put(robot('codex', { arm: '<path d="M78 84h30l-5 22H83z" fill="#b9814a"/><ellipse cx="93" cy="84" rx="15" ry="6" fill="#f7c531"/>' }), 846, 556, 84)}</g>
  ${each([0, 1, 2, 3, 4], crew)}
  <g class="ines">${put(person(INES, { full: true, arm: 'hold', hold: '<g class="pot"><path d="M100 98h30l-5 26h-20z" fill="#c9674a"/><path d="M115 98v-20" stroke="#2f8a57" stroke-width="4"/><circle cx="115" cy="72" r="6" fill="#f7c531"/><g fill="#f2762e"><circle cx="115" cy="60" r="7"/><circle cx="126" cy="70" r="7"/><circle cx="122" cy="82" r="7"/><circle cx="108" cy="82" r="7"/><circle cx="104" cy="70" r="7"/></g></g><g class="plan"><path d="M88 74h62v50H88z" fill="#fff"/><path d="M98 100q18-20 34-2l10-10v24l-10-9q-16 16-34-3z" fill="#f2762e"/></g>' }), -42, -168, 84)}</g>
  <g class="fall">${each([[0, 0], [34, -16], [-28, -10], [62, 8], [10, 16]], ([x, y], i) => `<ellipse class="fa fa--${i}" cx="${1068 + x}" cy="${748 + y}" rx="10" ry="6" fill="${['#f2762e', '#f7c531', '#f2762e', '#ef6a9a', '#f7c531'][i]}"/>`)}</g>
  <g class="idea" transform="translate(30 -222)"><circle cx="1040" cy="520" r="9"/><circle cx="1066" cy="486" r="14"/><rect x="1040" y="250" width="380" height="220" rx="100"/><g transform="translate(1012 192) scale(.205)" >${fish.replace('class="fish"', 'transform="translate(-30 200) scale(1.02)"')}</g></g>
  <g class="rim rim--f">${rim(false)}</g><g class="kid"><g transform="translate(880 1150) scale(1.150)">${mini(4)}</g><g transform="translate(946 1160) scale(.8)">${mini(9)}</g><g transform="translate(1210 1154) scale(1.150)">${mini(7)}</g></g>
  <g class="hat"><g transform="translate(1160 1034) scale(1.900)"><use href="#sq-r" color="#6f92f5"/><path d="M-20-46H20L13-72H-13z" fill="#b9814a"/><path d="M-18-54h36M-16-62h32" stroke="#96643a" stroke-width="2"/></g></g><rect class="glowy" x="-3000" y="-1600" width="9000" height="4800"/>`;

const over = [
  say('q q--alone', 1196, 372, 'All of it? You?'), say('q q--six', 940, 330, 'By six.'),
  say('q q--first', 940, 540, 'Does it hold?'),
  say('q q--up', 822, 236, 'Petals up?'), say('q q--yes', 690, 296, 'Up.'), say('q q--pink', 1010, 226, 'Is this pink?'), say('q q--yes2', 690, 296, 'Pink.'),
  `<div class="st-say q pick pick--cat" role="group" aria-label="A cat is asleep where the eye goes" data-xy="640 520"><b>There’s a cat in the way.</b><span><button type="button" data-set="cat=stay" aria-pressed="true">Go round her</button><button type="button" data-set="cat=move" aria-pressed="false">Move her</button></span></div>`,
  `<div class="st-say q pick pick--blue" role="group" aria-label="The blue petals have run out" data-xy="1190 320"><b>We’re out of blue.</b><span><button type="button" data-set="blue=violet" aria-pressed="true">Take violet</button><button type="button" data-set="blue=wait" aria-pressed="false">Wait for the van</button></span></div>`,
  say('q q--back', 1690, -150, 'The tail is on backwards.'), say('q q--right', 1420, 560, 'Every petal is right.'),
  say('q q--hat', 1160, 886, 'I’ve looked everywhere.'),
  say('q q--eye', 890, 1052, 'It’s looking at me.'), say('q q--tail', 1220, 1056, 'What’s that on its tail?'),
].join('');

const ALL = [230, -150, 1720, 1240];
export default {
  title: 'One of you.\nHundreds of hands.',
  lede: 'Say the thing you’d need a whole company for. One agent takes the lead, brings as many as the work needs, answers the small questions, and comes to you with three.',
  alt: 'An empty town square with one woman in it who holds a single pot of flowers. By the evening hundreds of helpers have laid a giant fish of petals over the whole square.',
  open: { focus: [660, 30, 1000, 520], phone: [880, 10, 540, 560] },
  intro: { focus: ALL, phone: [760, 230, 760, 620] },
  steps: [
    { at: '6:30 am', focus: ALL, phone: [360, 160, 1420, 940], says: 'She shows her drawing once. An agent chalks it on the stones, in nine numbered parts.' },
    { at: '8 am', focus: ALL, phone: [240, 180, 1680, 900], shot: { crop: [40, 84, 830, 480] }, says: 'One patch goes first, and it holds. Then they come out of every street, as many as the square has room for.' },
    { at: '10 am', focus: [330, 20, 900, 520], phone: [380, 80, 740, 460], says: '“Petals up?” “Is this pink?” They ask the one with the clipboard. Ines has a coffee.' },
    { at: 'Noon', focus: [330, 20, 960, 720], phone: [380, 130, 900, 640], says: 'A cat asleep where the eye goes, no more blue, and when do people come? “At six.” The other two are yours.' },
    { at: '3 pm', focus: [1000, -330, 960, 1230], phone: [1130, -330, 830, 1200], says: 'Every part has been looked at, and every part is right. Then somebody climbs the tower and looks at all of it.' },
    { at: '5:30 pm', focus: ALL, phone: [760, -170, 1240, 1240], says: 'She goes up herself and looks. One corner of a fin is bare: somebody can’t find his basket.' },
  ],
  end: { at: '6 pm', focus: ALL, phone: [260, 170, 1640, 1040], title: 'It was her idea. Now it’s everybody’s.', text: 'Nine parts, hundreds of hands and three questions at lunch. The whole town walks round it, and Ines didn’t carry a single basket.' },
  close: 'What would you do with hundreds?',
  world, over,
};
