// Night watch: Signe counts sheep in a bed in the meadow. In the evening she has painted the fence, and at ten past two number forty-one, a round one,
// sticks to it: the number in her dream stands still. The watch opens the old gate, finds out why, tries a second fence in the next field, and she reads
// it at breakfast. Chosen on the stage: data-night (may it wake her?) and data-yes (sheep over the new fence again). play.js counts.
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const EYES = /<g class="pp__e">.*?<\/g>/, SMILE = /<path d="M54 66c3[^>]*>/;
/** Signe from the waist up, with her nightcap: asleep, and awake (.ev). */
const SIGNE = person({ hair: 'bob', tint: 4, skin: 0, cloth: '#e9eef8' }).replace(EYES, '<g class="ez"><path d="M46 53q5 5 10 0M64 53q5 5 10 0" fill="none" stroke="#221d1b" stroke-width="2.400" stroke-linecap="round"/></g><g class="ev"><circle cx="51.500" cy="53" r="3.200" fill="#221d1b"/><circle cx="68.500" cy="53" r="3.200" fill="#221d1b"/><path class="ev__b" d="M46 60q5 3 10 0M64 60q5 3 10 0" fill="none" stroke="#9a7a8c" stroke-width="2.200" stroke-linecap="round"/></g>').replace('</svg>', '<path d="M34 38Q38 6 66 4 96 6 116 34 100 30 88 24 88 30 86 38z" fill="#5a78d8"/><path d="M31 36q29-12 58 0v9q-29-11-58 0z" fill="#fff"/><circle cx="116" cy="37" r="8" fill="#fff"/></svg>');
/** A sheep that goes to the right, its feet on 0,0, 96 long. `n` is its place in the queue; forty-one is the round one. */
const sheep = (n, fat) => `<g class="sh sh--${n}"><g class="sh__in"><g class="sh__l"><path d="M-24-24V-3M18-24V-3" stroke="#3a3340" stroke-width="7" stroke-linecap="round"/></g><g class="sh__l sh__l--2"><path d="M-12-24V-3M29-24V-3" stroke="#4a4250" stroke-width="7" stroke-linecap="round"/></g>
  <g${fat ? ' transform="translate(0 -4) scale(1.120 1.220) translate(0 5)"' : ''}><path d="M-40-34q-12-16 4-24 2-16 20-13 10-11 24-3 16-5 20 10 14 6 8 20 4 16-13 19-6 9-17 5-10 7-20 0-14 5-19-4-10-1-7-10z" fill="#fbf6ec"/><path d="M-22-58q8-7 14 0M2-62q8-6 13 1M-26-36q8 7 15 0M4-34q8 7 14 0" fill="none" stroke="#dcd3c4" stroke-width="3" stroke-linecap="round"/><g class="sh__b"><path d="M-37-33q38 15 72 3M-33-42q34 13 70 3" fill="none" stroke="#3f7fe0" stroke-width="6" stroke-linecap="round"/></g></g>
  <path d="M30-62q16-10 28 2 7 12-1 22-12 6-22-2-9-11-5-22z" fill="#3a3340"/><path d="M33-60q-13-1-15 9 11 3 17-4z" fill="#4a4250"/><path d="M27-66q8-11 20-5 2 8-8 10-9 2-12-5z" fill="#fbf6ec"/><circle cx="48" cy="-54" r="3.600" fill="#fff"/><circle cx="49" cy="-54" r="1.800" fill="#1a1620"/></g></g>`;
/** A fence as a piece, its middle on 0: seen by whoever has to get over it. `c` is what it is painted with. */
const fence = (cls, w = 1) => `<g class="fe ${cls}"><g transform="scale(${w} 1)"><path d="M-54 4v-104l9-10 9 10V4zM36 4v-104l9-10 9 10V4z" fill="var(--wood)"/><path d="M-70-88H70v18H-70zM-70-56H70v18H-70zM-70-24H70v18H-70z" fill="var(--wood-2)"/><g class="fe__p"><path d="M-54 4v-104l9-10 9 10V4zM36 4v-104l9-10 9 10V4z" fill="#3f7fe0"/><path d="M-70-88H70v18H-70zM-70-56H70v18H-70zM-70-24H70v18H-70z" fill="#5b96ee"/><g class="fe__d"><path d="M-30-70v13M12-70v9M52-38v14M-58-38v8" stroke="#5b96ee" stroke-width="7" stroke-linecap="round"/><path d="M-60-83h30M0-51h34" stroke="#b9d5ff" stroke-width="4" stroke-linecap="round"/></g></g></g></g>`;
const LAMP = '<path d="M83 95v12" stroke="#6b4a33" stroke-width="4"/><rect x="72" y="106" width="22" height="24" rx="6" fill="#ffd66b" stroke="#3b2f2a" stroke-width="4"/><path d="M72 106q11-11 22 0z" fill="#3b2f2a"/>';
const DRYER = '<g transform="translate(83 92)"><path d="M-4-6h12v22H-2z" fill="#c23a63"/><path d="M-12-22H26v18H-12q-9-9 0-18z" fill="#e0567c"/><path d="M26-20l12-3v20l-12-3z" fill="#8d2c4a"/></g>';
const FLEECE = '<path d="M20 74q-14-6-6-18 2-10 14-8M80 74q14-6 6-18-2-10-14-8" fill="none"/><path d="M16 66q-12 8-4 20-6 14 8 18 4 12 18 7 12 8 24 0 14 5 18-7 14-4 8-18 8-12-4-20-8-9-18-4-8-8-16-3-8-5-16 3-10-5-18 4z" fill="#fbf6ec"/><path d="M28 80q6 6 12 0M54 78q6 6 12 0M38 98q6 6 12 0" fill="none" stroke="#dcd3c4" stroke-width="3" stroke-linecap="round"/>';
const tree = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-6 0v-60h12V0z" fill="var(--trunk)"/><path d="M0-56q-58 6-56-40 0-40 34-44 22-36 58-8 34 10 26 46 4 42-62 46z" fill="var(--leaf)"/></g>`;
const tuft = (x, y) => `<path d="M${x} ${y}q-2-14-9-20M${x} ${y}q1-16 4-24M${x} ${y}q4-12 13-17"/>`;
const ridge = (y, high, wide, at) => `M-3000 1200V${y}${each([...Array(151)], (_, i) => { const x = i * 60 - 3000; return `L${x} ${(y - high * (Math.sin(x * wide + at) * 0.7 + Math.sin(x * wide * 0.43 + at * 3) * 0.6)).toFixed(0)}`; })}V1200z`;
const QUILT = ['#e2513f', '#f7e3c0', '#5a78d8', '#f2b632', '#3f9b74', '#e08a9c'];

const world = `<defs><linearGradient id="nw-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="nw-glow"><stop offset="0" stop-color="#ffe08a" stop-opacity=".8"/><stop offset="1" stop-color="#ffe08a" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="1900" fill="url(#nw-sky)"/><g class="stars">${each([...Array(90)], (_, i) => `<circle cx="${((i * 397) % 4600) - 1200}" cy="${((i * 211) % 700) - 260}" r="${1.4 + (i % 3) * 0.8}"/>`)}</g>
  <g class="sun"><circle r="58" fill="#ffd977"/></g><g class="moon"><circle r="56" fill="#fdf3cf"/><path d="M-26-4q8 8 16 0M8-4q8 8 16 0" fill="none" stroke="#c9b574" stroke-width="4" stroke-linecap="round"/><ellipse cx="0" cy="20" rx="7" ry="5" fill="#c9b574"/></g>
  <path d="${ridge(610, 60, 0.0042, 0.6)}" fill="var(--hill-2)"/><path d="${ridge(664, 34, 0.0061, 2.2)}" fill="var(--hill)"/>${tree(1330, 668, 1)}${tree(220, 668, 1.2)}${tree(2440, 676, 1.1)}${tree(1980, 664, 0.7)}
  <path d="M-3000 700q900-26 1900 4t2300-18q900 22 1800 0t3000 10V3000H-3000z" fill="var(--grass)"/><path d="M-3000 850q900-20 1900 6t2300-14q900 26 1800 0t3000 14V3000H-3000z" fill="var(--grass-2)"/><g class="tufts">${tuft(820, 900)}${tuft(1250, 930)}${tuft(960, 724)}${tuft(1590, 910)}${tuft(2060, 900)}${tuft(330, 910)}${tuft(1840, 736)}</g>
  <g class="pot" transform="translate(1184 752)"><path d="M-24-36H24L20 0H-20z" fill="#c9ced8"/><path d="M-24-36H24l-1 11q-8 12-14 0-7 5-13 0-8 8-18 0z" fill="#3f7fe0"/><path d="M8-34l24-30" stroke="#8a5a34" stroke-width="6" stroke-linecap="round"/><path d="M-22-36q22-34 44 0" fill="none" stroke="#8f98a6" stroke-width="3"/></g>
  ${fence('fe--a')}<g class="flock">${each([1, 2, 3, 4, 5], (n) => sheep(n))}${sheep(0, true)}</g><g class="fe-front"><g transform="translate(1062 760)"><path class="fe__c" d="M-70-24H70v18H-70z" fill="#5b96ee"/></g></g>
  <g class="gate"><path d="M984 862v-88l8-9 8 9v88zM1130 862v-88l8-9 8 9v88z" fill="var(--wood)"/><g class="gate__d"><path d="M1000 786h130v14h-130zM1000 812h130v14h-130zM1000 838h130v14h-130z" fill="var(--wood-2)"/><path d="M1006 848l118-58" stroke="var(--wood)" stroke-width="8"/></g></g>
  <g class="bed"><path d="M322 802V540q0-34 40-34h20v296z" fill="#8a5a34"/><path d="M338 790V560q0-34 28-38v268z" fill="#a9743f"/><path d="M372 700H770v66H372z" fill="#e4e8f2"/><path d="M372 744H784v30H372z" fill="#8a5a34"/><path d="M394 774v30M762 774v30" stroke="#6b4a33" stroke-width="18" stroke-linecap="round"/><path d="M762 802V664q0-14 13-14t13 14v138z" fill="#8a5a34"/><path d="M376 706q-14-96 34-112 52-10 74 26 18 40 4 90z" fill="#fff"/><path d="M392 690q-8-60 22-76" fill="none" stroke="#dfe4f0" stroke-width="5" stroke-linecap="round"/>
    <g class="signe">${put(SIGNE, 418, 556, 126)}</g><g class="quilt"><path d="M434 750q-6-78 44-84 160-14 290 6 16 30 8 84z" fill="#f7e3c0"/>${each([...Array(12)], (_, i) => `<path d="M${470 + (i % 6) * 50} ${676 + Math.floor(i / 6) * 36}h44v31h-44z" fill="${QUILT[(i * 5 + (i > 5 ? 2 : 0)) % 6]}"/>`)}<path class="toes" d="M716 672q2-20 14-20t14 20" fill="#f7e3c0"/></g></g>
  <g class="tray"><path d="M520 652h130v10H520z" fill="#8a5a34"/><path d="M536 652v-20h30v14q0 6-7 6z" fill="#fff"/><path class="steam" d="M545 626q-6-8 0-16M557 626q-6-8 0-16" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/><ellipse cx="612" cy="648" rx="28" ry="6" fill="#fff"/><path d="M594 646q4-20 18-20t18 20z" fill="#e0a45a"/></g>
  <g class="dream"><circle cx="560" cy="540" r="7"/><circle cx="584" cy="514" r="12"/><rect x="570" y="384" width="190" height="104" rx="50"/><text x="665" y="454" text-anchor="middle" class="num">12</text></g>
  <g class="watch"><circle class="watch__g" cx="83" cy="116" r="120" fill="url(#nw-glow)"/>${put(robot('claude', { arm: LAMP }), 0, 0, 92)}</g>
  <g class="sign"><path d="M-34-104l34-18 34 18" fill="none" stroke="#6b4a33" stroke-width="3"/><rect x="-46" y="-104" width="92" height="44" rx="7" fill="#fff3da"/><text y="-74" text-anchor="middle">Wet</text></g>
  <path d="M1484 880q-20-60 20-84-14-50 34-64 4-46 50-40 30-34 62 0 40-6 40 40 44 16 24 66 34 30 6 82z" fill="var(--hedge)" transform="translate(-40 0)"/>
  ${fence('fe--b')}<g class="dry">${put(robot('claude', { arm: DRYER }), 1560, 664, 92)}<g class="air"><path d="M1672 730h40M1676 746h52M1672 762h40" stroke="#fff" stroke-width="5" stroke-linecap="round"/></g></g>
  <g class="try"><g class="try__in">${put(robot('codex').replace('</svg>', `${FLEECE}</svg>`), -46, -120, 92)}<path class="try__b" d="M-34-34q34 14 68 0M-34-44q34 14 68 0" fill="none" stroke="#3f7fe0" stroke-width="6" stroke-linecap="round"/></g></g>
  <rect class="veil" x="-3000" y="-1200" width="9000" height="4200"/>`;

const over = [
  `<div class="st-say q pick" role="group" aria-label="If something goes wrong tonight" data-xy="970 560"><b>If something happens tonight?</b><span><button type="button" data-set="night=sleep" aria-pressed="true">Let me sleep</button><button type="button" data-set="night=wake" aria-pressed="false">Wake me</button></span></div>`,
  say('q q--up', 520, 540, 'Blue? What? Good.'), say('q q--um', 1096, 590, 'Um.'), say('q q--line', 846, 660, 'Is there a hold-up?'),
  say('q q--gate', 1210, 712, 'This way, please.'), say('q q--why', 1180, 622, 'Painted at ten. Still wet.'), say('q q--round', 1370, 706, 'And I’m a bit round.'),
  say('q q--stick', 1840, 560, 'Sticks, too.'), say('q q--ok', 1970, 600, 'Dry. And over.'),
  choice('yes', 960, 590, 'yes=on', 'Yes, over the new fence again', '<b>Yes, use the new fence</b>'), say('q q--who', 716, 586, 'Who are you?'),
  say('q q--slept', 860, 720, 'Slept well?'), say('q q--count', 560, 520, 'Two thousand three hundred and eighty.'), say('q q--count2', 560, 520, 'Until ten past two. Then like a log.'), say('q q--me', 1300, 690, 'Me, too? Stripes?'),
].join('');

const ALL = [392, 366, 1040, 520];
export default {
  title: 'It broke at 02:10.\nYou slept until seven.',
  lede: 'Agents look after your app while you’re asleep. They notice, find the reason, get the repair ready and try it. You read it at breakfast and say yes.',
  alt: 'A bed in a meadow at night. A woman in a nightcap counts sheep that jump over a fence, one after another. Later one sticks to the fresh paint, and an agent with a lantern goes to look.',
  open: { focus: [372, 384, 1000, 450], phone: [420, 370, 720, 500] },
  intro: { focus: ALL, phone: [420, 360, 740, 520] },
  steps: [
    { at: '10 pm', focus: ALL, phone: [430, 370, 820, 520], says: 'Signe has painted the fence, late as it is. Now she’s in bed, and somebody else sits up. May it wake her? Say it now.' },
    { at: '2:10 am', focus: [560, 372, 800, 510], phone: [430, 370, 820, 520], says: 'Number forty-one is a bit rounder than the others. It sticks. The watch gets up, and Signe doesn’t.' },
    { at: '2:12 am', focus: ALL, phone: [430, 370, 820, 520], says: 'First of all, the old gate is opened. Forty-two can go on, and Signe goes on counting.' },
    { at: '2:20 am', focus: [860, 440, 620, 450], phone: [820, 460, 600, 440], says: 'Then it looks closely, and puts a finger on it. Paint, still wet, since ten o’clock.' },
    { at: '3 am', focus: [1540, 420, 620, 460], phone: [1540, 460, 600, 430], says: 'There is a second fence in the next field, with the same paint. Somebody puts on wool and tries it, until it holds.' },
    { at: '7 am', focus: ALL, phone: [430, 370, 820, 520], says: 'Signe reads it with her coffee. One press, and they jump again. She has company, by the way.' },
  ],
  end: { at: '8 am', focus: ALL, phone: [430, 370, 900, 520], title: 'It was a bad night. Not for her.', text: 'Noticed at ten past two, everybody on their way two minutes later, repaired and tried by three. Signe knows all of it, and she has slept.' },
  close: 'Who stays up in your house?',
  world, over,
};
