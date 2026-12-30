// An app for your phone: Zuri has built a slide with two lanes at the waterhole, and it fits her. Before the animals get it, helpers dress up as them (the
// giraffe takes two) and try both lanes, by day and by night. The giraffe hits its head on the sign, a strip of film shows the moment, the sign goes up.
// Whether the end still throws you off (data-kick on the stage) is up to the visitor; the animals wait behind a rope until it is opened (data-in).
import { choice, INK, person, put, robot, say, sign } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const N = (n) => [...Array(n)].map((_, i) => i);
const ZURI = { hair: 'bun', tint: 1, skin: 3, cloth: '#2f9aa8' };
const HELMET = '<path d="M33 40q2-28 27-28t27 28z" fill="#f4c542"/><path d="M28 38h64v7H28z" fill="#dba92c"/>', BELT = '<path d="M27 136h66v11H27z" fill="#7a4a2c"/><path d="M34 140h12v20H34z" fill="#93603c"/><path d="M80 134v26" stroke="#d6dbe4" stroke-width="5"/>';
const zuri = (opt = {}) => person(ZURI, opt).replace('</svg>', `${opt.full ? BELT : ''}${HELMET}</svg>`);
/** The hole in a costume, and who looks out of it. */
const peep = (id, x, y, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})"><circle r="16" fill="#1a1c2e"/>${sign(id, -9, -9, 18, INK[id])}</g>`;
const eye = (x, y) => `<circle cx="${x}" cy="${y}" r="3.600" fill="#221d1b"/><circle cx="${x + 1}" cy="${y - 1}" r="1.200" fill="#fff"/>`;
const zip = (d) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="3" stroke-dasharray="4 4"/>`;
/** The four that slide, sitting on 0,0 and looking right. With agents in them they are costumes: a hole to look out of, a zip, and rubber feet. */
const BEAST = {
  mouse: (a) => `<path d="M-20-8q-34 6-38-16" fill="none" stroke="#d99aa8" stroke-width="4" stroke-linecap="round"/><ellipse cy="-20" rx="24" ry="20" fill="#a7a3b5"/><circle cx="-6" cy="-48" r="12" fill="#a7a3b5"/><circle cx="-6" cy="-48" r="7" fill="#e6b3bf"/><circle cx="24" cy="-48" r="12" fill="#a7a3b5"/><circle cx="24" cy="-48" r="7" fill="#e6b3bf"/><path d="M-10-34q18-16 36-2 12 6 14 10-6 8-22 8-24 0-28-16z" fill="#b8b4c5"/>${a ? `${peep(a[0], 8, -24, .8)}${zip('M-14-34v26')}` : `${eye(10, -34)}${eye(24, -34)}`}<circle cx="41" cy="-26" r="4" fill="#e6b3bf"/>`,
  croc: (a) => `<path d="M-120-6q30-26 60-22h90q20 0 30 6l52 4q8 10-2 14H-60q-34 6-60-2z" fill="#5f9e4c"/><path d="M-70-28l10-12 10 12 10-12 10 12 10-12 10 12 10-12 10 12z" fill="#477d3a"/><path d="M52-14h58l-5 6-5-6-6 6-5-6-6 6-5-6-6 6-5-6-6 6z" fill="#fff"/><path d="M20-28q4-18 20-16 14 2 14 18z" fill="#6fb05a"/>${a ? `${peep(a[0], 10, -18, .84)}${zip('M-60-14h46')}` : ''}${eye(42, -34)}<path d="M-30-4v8M-6-4v8" stroke="#477d3a" stroke-width="12" stroke-linecap="round"/>`,
  hippo: (a) => `<ellipse cx="-8" cy="-40" rx="62" ry="40" fill="#9585ad"/><path d="M20-74q34-20 58 8 26 6 26 28 0 24-32 24-40 0-52-24z" fill="#a797be"/><circle cx="30" cy="-84" r="9" fill="#9585ad"/><circle cx="56" cy="-86" r="9" fill="#9585ad"/><ellipse cx="94" cy="-44" rx="5" ry="6" fill="#6f6087"/><path d="M62-20q20 6 40-6" fill="none" stroke="#6f6087" stroke-width="4" stroke-linecap="round"/><path d="M80-20v9h9v-11z" fill="#fff"/>${a ? `${peep(a[0], 2, -44, 1.2)}${zip('M-46-66q-12 26 0 50')}` : ''}${eye(48, -64)}<path d="M-38-4v6M0-4v6" stroke="#7b6c93" stroke-width="20" stroke-linecap="round"/>`,
  giraffe: (a) => `<path d="M-44-40q-20 10-16 32" fill="none" stroke="#c98a34" stroke-width="5" stroke-linecap="round"/><ellipse cx="-4" cy="-38" rx="46" ry="34" fill="#f0bd52"/><path d="M8-56L22-190l24 4L38-40z" fill="#f0bd52"/><path d="M16-200q4-22 28-20 30 4 44 22 4 14-14 14H40q-24 0-24-16z" fill="#f4c866"/><path d="M28-218v-20M42-220v-20" stroke="#c98a34" stroke-width="5" stroke-linecap="round"/><circle cx="28" cy="-241" r="5" fill="#8a5a2c"/><circle cx="42" cy="-243" r="5" fill="#8a5a2c"/><path d="M14-208l-20-8 16 18z" fill="#f0bd52"/><path d="M24-172l12 2-2 14-12-2zM22-138l10 6-4 12-10-4zM24-100l10-2 2 14-12 2zM-30-54l14-4 4 14-14 6zM14-40l12 0 0 12-14 2zM-34-26l14 4-4 10-12-2zM-14-62l12 0-2 10-10 0z" fill="#b9762c"/>${a ? `${peep(a[0], -2, -32, 1)}${peep(a[1], 28, -116, .74)}${zip('M14-70l-4 50')}` : ''}${eye(52, -204)}<path d="M74-192q8 2 12-2" fill="none" stroke="#8a5a2c" stroke-width="3" stroke-linecap="round"/><path d="M-28-6v8M20-6v8" stroke="#d99f3c" stroke-width="13" stroke-linecap="round"/>`,
};
const ride = (cls, art) => `<g class="rd ${cls}"><g class="rd__s">${art}</g></g>`;
const LANE = 'M680 404C784 404 800 470 880 560S1040 690 1120 694', KICK = 'Q1162 696 1192 668', FLAT = 'H1206';
const lane = (c, c2) => `${each([['k', KICK], ['f', FLAT]], ([k, d]) => `<g class="ln--${k}"><path d="${LANE}${d}" fill="none" stroke="${c2}" stroke-width="34" stroke-linecap="round"/><path d="${LANE}${d}" fill="none" stroke="${c}" stroke-width="20" stroke-linecap="round" transform="translate(2 -7)"/></g>`)}`;
const palm = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0q-14-90 10-176" fill="none" stroke="#a8764a" stroke-width="17" stroke-linecap="round"/><path d="M10-176q-70-50-120 4 62-20 120-4zM10-176q-40-74-100-60 64 14 100 60zM10-176q70-50 120 4-62-20-120-4zM10-176q40-74 100-60-64 14-100 60zM10-176q-2-76 26-96-2 50-26 96z" class="leaf"/><circle cx="2" cy="-168" r="9" fill="#7a4a2c"/><circle cx="20" cy="-166" r="9" fill="#8a5a34"/></g>`;
const acacia = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0v-70M0-60l-44-44M0-64l46-46" stroke="#8a6244" stroke-width="10" stroke-linecap="round"/><path d="M-96-104q-8-26 40-30 52-20 100 0 52 2 48 30z" class="leaf-2"/></g>`;
const FRAMES = [[-90, 0], [-8, 0], [12, 10], [40, 62]];
const film = `<g class="film"><path d="M-330-74H330V74H-330z" fill="#211d2c"/><path d="${each(N(27), (i) => `M${-322 + i * 24.5}-68h12v9h-12zM${-322 + i * 24.5} 59h12v9h-12z`)}" fill="#fff6ea"/>${each(FRAMES, ([x, r], i) => `<svg x="${-318 + i * 160}" y="-54" width="150" height="108" viewBox="0 0 150 108"><path d="M0 0h150v108H0z" fill="#bfe6ee"/><path d="M0 84h150v24H0z" fill="#e0a25a"/><g transform="translate(${66 + x * .5} 90) rotate(${-r * .6}) scale(.36)"><use href="#sl-gir"/></g><path d="M64 14h60v17H64z" fill="#fff6ea" stroke="#c4563f" stroke-width="3"/>${i > 1 ? '<path d="M84 6l5 9 10-3-6 9 7 7-10-1-4 9-4-9-10 1 7-7-6-9 10 3z" fill="#ffd34d" stroke="#c4563f" stroke-width="2"/>' : ''}</svg>`)}<rect class="hit" x="0" y="-57" width="156" height="114" rx="6" fill="none" stroke="#ff5a43" stroke-width="7"/></g>`;

const world = `<defs><linearGradient id="sl-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="sl-g"><stop offset="0" stop-color="#ffe08a" stop-opacity=".8"/><stop offset="1" stop-color="#ffe08a" stop-opacity="0"/></radialGradient><g id="sl-gir">${BEAST.giraffe(['claude', 'opencode'])}</g></defs>
  <rect x="-3000" y="-1300" width="9000" height="2000" fill="url(#sl-sky)"/><g class="stars">${each(N(70), (i) => `<circle cx="${((i * 397) % 3200) - 900}" cy="${((i * 211 + i * i * 13) % 760) - 360}" r="${1.4 + (i % 3) * .7}"/>`)}</g><circle class="sun" r="56"/><circle class="moon" cx="1240" cy="150" r="40" fill="#fdf3cf"/>
  <path d="M-3000 640V560l500-70 380 40 500-120 300 90 420-60 380 80 460-150 200 60 320-40 380 110 480-130 260 70 420-40 500 110 520-120 380 90 620-40v200z" class="far"/><path d="M-3000 640v-60q900-50 1900-10t1900-20 1900 30 3300-30v90z" class="mid"/>
  ${acacia(140, 612, 1)}${acacia(1420, 604, .8)}${acacia(1980, 612, 1.1)}${acacia(-560, 612, 1.2)}${palm(1560, 660, 1)}${palm(1640, 672, .8)}${palm(-160, 668, 1.1)}
  <path d="M-3000 606h9000v2000h-9000z" class="sand"/><path d="M-3000 716q900-16 2200 0t2300-8 4500 4v1800h-9000z" class="sand-2"/><path d="M1290 640q180-30 420-8t240 34q-120 34-380 30t-280-56z" class="water"/><path d="M1400 652h60M1560 668h80M1700 646h50" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".6"/>
  <path d="M1120 716q120-30 260 0 60 18 10 32-160 26-280 4-60-16 10-36z" class="pit"/>
  <g class="lamps"><circle cx="630" cy="250" r="230" fill="url(#sl-g)"/><circle cx="1000" cy="560" r="230" fill="url(#sl-g)"/><path d="M552 214h16v18h-16zM980 552h16v18h-16z" fill="#fff2b8"/></g>
  <g class="tower"><path d="M556 404L520 720M690 404l34 316M590 404l-10 316M660 404l10 316" stroke="#a9643f" stroke-width="14" stroke-linecap="round"/><path d="M530 620h186M544 512h156" stroke="#8a4f30" stroke-width="9"/></g>
  <g class="lane-b" transform="translate(44 -38)">${lane('#4aa3df', '#2f7fb4')}<path d="M684 404h-60" stroke="#2f7fb4" stroke-width="20"/>${ride('b--climb', `<g class="run">${put(robot('codex'), -33, -84, 66)}</g>`)}${ride('b--mouse', BEAST.mouse(['codex']))}${ride('b--croc', BEAST.croc(['opencode']))}${ride('b--real1', BEAST.croc())}${ride('b--real2', BEAST.mouse())}</g>
  <g class="lane-a">${lane('#ff7d5e', '#d8573b')}</g><path d="M540 396h172v20H540z" fill="#c98850"/><path d="M400 720L536 404M446 720L566 404" stroke="#8a4f30" stroke-width="11" stroke-linecap="round"/><path d="${each(N(7), (i) => `M${418 + i * 18} ${682 - i * 41}h${44 - i * 2}`)}" stroke="#c98850" stroke-width="10" stroke-linecap="round"/>
  <g class="prints">${each(N(9), (i) => `<ellipse cx="${170 + i * 28}" cy="${742 + (i % 2) * 13}" rx="9" ry="5" fill="#fff" opacity=".9"/>`)}</g>
  <g class="rds">${ride('a--zuri', put(zuri(), -40, -92, 80))}${ride('a--claude', put(robot('claude'), -36, -90, 72))}${ride('a--hippo', BEAST.hippo(['antigravity']))}${ride('a--gir', '<use href="#sl-gir"/>')}${ride('a--real1', BEAST.hippo())}${ride('a--real2', BEAST.giraffe())}</g>
  <g class="gate"><g class="posts"><path d="M560 404V250M694 404V250" stroke="#8a4f30" stroke-width="10" stroke-linecap="round"/></g><g class="sg"><path class="sg__b" d="M536 268h182v42H536z" fill="#fff6ea" stroke="#c4563f" stroke-width="6"/><text class="sg__s" x="627" y="297" text-anchor="middle">One at a time</text><g class="sg__l"><path d="M536 268h182v160H536z" fill="#fff6ea" stroke="#c4563f" stroke-width="6"/><text x="627" y="322" text-anchor="middle">One</text><text x="627" y="368" text-anchor="middle">at a</text><text x="627" y="414" text-anchor="middle">time</text></g></g><g class="bonk"><path d="M690 196l10 22 24-10-10 24 24 8-24 10 12 22-24-8-8 24-10-22-22 12 8-24-24-8 24-10-12-22 24 8z" fill="#ffd34d" stroke="#c4563f" stroke-width="4"/></g></g>
  ${film}
  <g class="cam"><path d="M0-66L-26 0M0-66L26 0M0-66V0" stroke="#4a4358" stroke-width="7" stroke-linecap="round"/><path d="M-30-104h54v38h-54z" fill="#3b3550"/><path d="M24-96l20-8v38l-20-8z" fill="#57506e"/><circle cx="-14" cy="-114" r="12" fill="#57506e"/><circle cx="12" cy="-114" r="12" fill="#57506e"/><circle class="rec" cx="-20" cy="-94" r="4.500" fill="#ff5a43"/></g>
  <g class="r r--cam"><g class="r__in">${put(robot('codex'), -38, -99, 76)}</g></g><g class="r r--list"><g class="r__in">${put(robot('claude'), -38, -99, 76)}</g><path d="M22-52h32v40H22z" fill="#fff6ea" stroke="#a9743f" stroke-width="4"/><path d="M29-42h18M29-33h18M29-24h12" stroke="#a9743f" stroke-width="3"/></g>
  <g class="wait"><g class="wq wq--3"><g transform="translate(118 724)">${BEAST.giraffe()}</g></g><g class="wq wq--2"><g transform="translate(236 726)">${BEAST.hippo()}</g></g><g class="wq wq--1"><g transform="translate(352 728) scale(1.05)">${BEAST.mouse()}</g></g><g class="wq wq--4"><g transform="translate(20 738) scale(.9)">${BEAST.croc()}</g></g></g>
  <g class="rope"><path d="M404 730v-70M424 760v-74" stroke="#7a4a2c" stroke-width="9" stroke-linecap="round"/><path class="rope__l" d="M404 668Q240 730 60 676" fill="none" stroke="#c9302c" stroke-width="7" stroke-linecap="round"/></g>
  <g class="zuri"><g class="zuri__in">${put(zuri({ full: true, arm: 'hold' }), -42, -168, 84)}</g></g>
  <g class="puff"><path d="M0 0q30-26 70-12 34-10 40 12 24 4 14 22-14 18-42 8-26 14-46-2-40 2-36-28z" fill="#fff" opacity=".9"/></g><rect class="veil" x="-3000" y="-1300" width="9000" height="4000"/>`;

const over = [
  say('q q--fits', 900, 440, 'It fits!'), say('q q--hm', 156, 474, 'Does it?'),
  say('q q--up', 1010, 512, 'Is this the way up?'), say('q q--fly', 1296, 560, 'Nobody told me!'),
  say('q q--two', 520, 384, 'I can’t see.'), say('q q--bonk', 716, 176, 'Bonk.'),
  say('q q--big', 520, 494, 'Can’t get in.'),
  `<div class="st-say pick" data-xy="1230 560"><b>The end throws you off.</b><span><button type="button" data-set="kick=leave" aria-pressed="true">Leave it</button><button type="button" data-set="kick=fix" aria-pressed="false">Fix it</button></span></div>`,
  say('q q--same', 470, 372, 'Same steps, once more.'), say('q q--free', 800, 200, 'No bonk.'),
  `<div class="st-say ask" data-xy="560 560"><b>Tried on both lanes, day and night.</b><button type="button" data-set="in=1" aria-pressed="false" aria-label="Open the rope and let the animals in">Let them in</button></div>`, say('q q--go', 560, 560, 'Slowly! One at a…'),
  say('q q--whee', 1330, 560, 'Again!'), say('q q--ha', 730, 130, 'Haa… haa…'),
].join('');

export default {
  title: 'It fits you.\nBut you’re no giraffe.',
  lede: 'Let agents try your app in an iPhone simulator and an Android emulator like somebody who has never seen it: small and large, in the dark, with huge letters. Your testers get it when you say so.',
  alt: 'A slide with two lanes at a waterhole in the savannah. Zuri, who built it, slides down and is happy. A mouse, a hippo, a giraffe and a crocodile look at it and are not so sure.',
  open: { focus: [60, 236, 1320, 520], phone: [100, 250, 1000, 510] },
  intro: { focus: [60, 170, 1320, 600], phone: [470, 236, 760, 510] },
  steps: [
    { at: '9 am', focus: [500, 180, 920, 590], phone: [560, 330, 860, 440], says: 'Two lanes, a red one and a blue one. Two helpers who have never seen a slide in their lives. One goes down the red one. The other is still looking for the beginning.' },
    { at: '11 am', focus: [420, 140, 940, 630], phone: [470, 150, 780, 590], says: 'Then the costumes. A mouse, a crocodile, a hippo. The giraffe takes two of them, and it’s the one that doesn’t fit.' },
    { at: 'At night', focus: [400, 170, 880, 590], phone: [430, 220, 660, 540], says: 'Zuri switches off the sun and makes the letters as large as they go. Now everybody can read the sign. Nobody can get past it.' },
    { at: '2 pm', focus: [500, 100, 930, 660], phone: [560, 90, 870, 660], says: 'Nobody has to explain what happened. It’s on film. The third picture, you can almost hear it. And there’s one more small thing.' },
    { at: '4 pm', focus: [400, 40, 960, 730], phone: [440, 60, 800, 680], says: 'The sign hangs higher. The same helper in the same costume takes the same steps, in the same order. And comes out at the bottom.' },
    { at: '5 pm', focus: [40, 220, 900, 560], phone: [180, 400, 540, 370], says: 'The real ones have been standing there since the morning. Everything has been tried. But the rope only opens when Zuri says so.' },
  ],
  end: { at: '6 pm', focus: [420, 40, 1040, 730], phone: [520, 60, 880, 690], title: 'Now it fits them, too.', text: 'Two lanes, four animals, no bump on the head. What the testers find now, nobody could have known. Giraffes sneeze.' },
  close: 'Who doesn’t fit yours?',
  world, over,
};
