// Read the contract: the frog at the well wants a kiss, and first a signature. Flora hangs his forty pages on a washing line across the palace garden, and
// three helpers read them, each with a glass and a question of its own. Page 12 brings his mother. In his second version she is gone, and one kiss has
// quietly become three. Whether he may snore (data-snore on the stage) is up to the visitor, and shows at the end.
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const N = (n) => [...Array(n)].map((_, i) => i);
const CROWN = (x, y, s = 1) => `<path transform="translate(${x} ${y}) scale(${s})" d="M-17 0l-4-21 11 9L0-27l10 15 11-9-4 21z" fill="#f4c542" stroke="#c9962a" stroke-width="1.500" stroke-linejoin="round"/>`;
const SKIRT = (c) => `<path d="M38 142h44l26 88q-48 14-96 0z" fill="${c}"/><path d="M12 222q48 14 96 0l2 9q-50 14-100 0z" fill="#fff" opacity=".55"/>`;
const dress = (who, opt = {}) => person(who, { full: true, ...opt }).replace('</svg>', `${SKIRT(who.cloth)}${CROWN(60, 25, .9)}</svg>`);
const FLORA = { hair: 'long', tint: 4, skin: 0, cloth: '#c9487f' };
const QUILL = '<path d="M112 114q4-34 26-52-2 32-22 50z" fill="#fff"/><path d="M110 120l22-46" stroke="#b7a78f" stroke-width="2.500"/>';
/** The frog, sitting on 0,0. `ma` is his mother: the same frog, with a hat, pearls and a handbag. */
const frog = (ma) => `<g class="fr__b"><path d="M-54 0q-14-34 14-44 40-22 80 0 28 10 14 44z" fill="${ma ? '#8fae4a' : '#69b04c'}"/><path d="M-26 0q-6-34 26-36 32 2 26 36z" fill="${ma ? '#d9e3a8' : '#cfe79a'}"/><path d="M-44-54q4-34 44-34t44 34q-2 24-44 24t-44-24z" fill="${ma ? '#9cbb55' : '#78bf58'}"/><circle cx="-25" cy="-84" r="15" fill="${ma ? '#9cbb55' : '#78bf58'}"/><circle cx="25" cy="-84" r="15" fill="${ma ? '#9cbb55' : '#78bf58'}"/><g class="fr__e"><circle cx="-25" cy="-86" r="9.500" fill="#fff"/><circle cx="25" cy="-86" r="9.500" fill="#fff"/><g class="fr__p"><circle cx="-24" cy="-86" r="4.600" fill="#1f1c1a"/><circle cx="26" cy="-86" r="4.600" fill="#1f1c1a"/></g></g><path class="fr__m" d="M-26-54q26 16 52 0" fill="none" stroke="#2c4a22" stroke-width="3.500" stroke-linecap="round"/><path d="M-50 0q-6-8 2-12h16q8 6 2 12zM50 0q6-8-2-12H32q-8 6-2 12z" fill="${ma ? '#7f9c40' : '#5a9c40'}"/>
  ${ma ? '<path d="M-28-38q28 18 56 0" fill="none" stroke="#fff" stroke-width="6" stroke-dasharray="0 8" stroke-linecap="round"/><path d="M-42-96q42-14 84 0l-4 7q-38-12-76 0z" fill="#7a4a9c"/><path d="M-22-99q0-26 22-26t22 26q-22-7-44 0z" fill="#8d5ab3"/><circle cx="14" cy="-108" r="7" fill="#f4c542"/><g><path d="M52-2h40l-4-30H56z" fill="#8a4a34"/><path d="M62-32q10-18 20 0" fill="none" stroke="#8a4a34" stroke-width="4"/><path d="M68-22h8" stroke="#f4c542" stroke-width="4"/></g>' : CROWN(0, -94, .85)}</g>`;
const GLASS = '<g transform="translate(83 90) rotate(28)"><path d="M0 0v-22" stroke="#6b4a33" stroke-width="6" stroke-linecap="round"/><circle cy="-40" r="18" fill="#dff3fb" fill-opacity=".75" stroke="#f4c542" stroke-width="5"/></g>';
const OPERA = '<g><path d="M30 34h40" stroke="#c9962a" stroke-width="5"/><circle cx="38" cy="35" r="11" fill="#f1e2b8" stroke="#c9962a" stroke-width="4"/><circle cx="62" cy="35" r="11" fill="#f1e2b8" stroke="#c9962a" stroke-width="4"/><path d="M73 40l14 40" stroke="#c9962a" stroke-width="4" stroke-linecap="round"/></g>';
const DIVE = '<g><path d="M17 34h66" stroke="#23252f" stroke-width="6"/><rect x="26" y="22" width="48" height="26" rx="12" fill="#a9e3f2" fill-opacity=".8" stroke="#ff8a3c" stroke-width="5"/><path d="M84 50V4q0-8 8-8" fill="none" stroke="#ff8a3c" stroke-width="7" stroke-linecap="round"/></g>';
const reader = (id, thing) => put(robot(id).replace(/<\/svg>$/, `${thing}</svg>`).replace('viewBox="0 0 100 130"', 'viewBox="0 -12 110 142"'), -44, -114, 88);
/** Forty pages on two lines between two poles. */
const X0 = 470, DX = 47, at = (i) => { const c = i % 20, r = i < 20 ? 0 : 1; return [X0 + 26 + c * DX, 318 + r * 112 + Math.round(22 * Math.sin((c / 19) * Math.PI))]; };
const page = (i) => { const [x, y] = at(i); return `<g class="pg${[3, 11, 30, 37].includes(i) ? ` pg--${i + 1}` : ''}" transform="translate(${x} ${y})"><g class="pg__s" style="--i:${i}"><path d="M-19 0h38v60h-38z" class="pg__p"/><path d="M-12 14h24M-12 22h20M-12 30h24M-12 38h22M-12 46h14" stroke="#b9ae9d" stroke-width="2.600"/><path d="M-10-7v12M10-7v12" stroke="#c98a4a" stroke-width="5" stroke-linecap="round"/></g></g>`; };
const flag = (n, c, cls) => { const [x, y] = at(n - 1); return `<g class="fl ${cls}" transform="translate(${x} ${y})"><path d="M-19 0h38v60h-38z" fill="${c}"/><text y="40" text-anchor="middle">${n}</text><path d="M-10-7v12M10-7v12" stroke="#7a3b2c" stroke-width="5" stroke-linecap="round"/></g>`; };
const rope = (r) => `M${X0 - 8} ${304 + r * 112}Q${X0 + 470} ${362 + r * 112} ${X0 + 948} ${304 + r * 112}`;
const cloud = (x, y, s) => `<path transform="translate(${x} ${y}) scale(${s})" d="M-60 0q-18 0-18-16t20-18q4-26 32-26 22 0 30 18 6-8 18-8 20 0 20 20 18 2 18 16t-16 14z" fill="#fff"/>`;
const bush = (x, y, s, c = 'var(--leaf)') => `<path transform="translate(${x} ${y}) scale(${s})" d="M-70 0q-22-6-16-28 4-18 24-16 2-28 32-28 20 0 28 16 22-16 40 4 24-2 26 22 14 20-8 30z" fill="${c}"/>`;
const cone = (x, y) => `<path d="M${x - 24} ${y}q24-150 24-150t24 150z" fill="var(--leaf-2)"/><path d="M${x - 18} ${y}h36l-5 22h-26z" fill="#c9764f"/>`;
const tower = (x, w, h, roof) => `<path d="M${x} 640v-${h}h${w}v${h}z" fill="var(--wall)"/><path d="M${x - 9} ${641 - h}l${w / 2 + 9}-${w * 1.3} ${w / 2 + 9} ${w * 1.3}z" fill="${roof}"/><path d="M${x + w / 2} ${641 - h - w * 1.3}v-26" stroke="#8a7f95" stroke-width="3"/><path d="M${x + w / 2} ${615 - h - w * 1.3}l26 8-26 8z" fill="#c9487f"/><path d="M${x + w / 2 - 9} ${676 - h}q9-14 18 0v22h-18z" fill="var(--pane)"/>`;
const OLD = { hair: 'bun', tint: 5, skin: 0, cloth: '#7d8fc9' }, GRAMP = { hair: 'bald', tint: 5, skin: 0, cloth: '#6b9c55', extra: 'beard' };

const world = `<defs><linearGradient id="fk-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="1900" fill="url(#fk-sky)"/><circle class="sun" r="46"/><g class="cl">${cloud(180, 150, 1)}${cloud(1240, 120, 1.300)}${cloud(1900, 210, .9)}${cloud(-620, 200, 1.200)}${cloud(760, 60, .8)}</g>
  <path d="M-3000 640V560q700-70 1500-20t1400-30 1400 30 1500-34 1700 30 1500-10v114z" fill="var(--hill)"/>
  <g>${tower(700, 76, 250, '#7a6aa8')}${tower(1090, 86, 300, '#7a6aa8')}<path d="M760 640V470h350v170z" fill="var(--wall)"/><path d="M752 474l24-40h318l24 40z" fill="#8f7fbd"/>${tower(900, 64, 270, '#8f7fbd')}<path d="${each(N(7), (i) => `M${790 + i * 44} 510h20v34h-20zM${790 + i * 44} 566h20v34h-20z`)}" fill="var(--pane)"/></g>
  <path d="M-3000 634h9000v2000h-9000z" fill="var(--lawn)"/><path d="M-3000 742q900-14 2400-2t2400-6 4200 4v1900h-9000z" fill="var(--lawn-2)"/><path d="M820 640q-20 60-260 120T-160 1300H620q20-260 260-460T960 640z" fill="var(--path)"/>
  ${each(N(9), (i) => bush(-900 + i * 120, 646, .9 + (i % 3) * .14))}${each(N(9), (i) => bush(1500 + i * 130, 648, .9 + (i % 2) * .2))}${cone(620, 640)}${cone(1290, 640)}${cone(1420, 644)}${cone(20, 646)}
  <g class="flow">${each(N(46), (i) => `<circle cx="${-420 + ((i * i * 71 + i * 337) % 2700)}" cy="${772 + ((i * i * 29 + i * 53) % 300)}" r="${4 + (i % 3)}" fill="${['#fff', '#f4c542', '#e98bb0'][i % 3]}"/>`)}</g>
  <g class="bench"><path d="M1500 720v-44M1690 720v-44" stroke="#5f4635" stroke-width="10" stroke-linecap="round"/><path d="M1480 600h230v14H1480zM1480 624h230v14H1480z" fill="#a9743f"/><g class="gran">${put(person(OLD).replace('</svg>', `${CROWN(60, 7, .8)}</svg>`), 1492, 566, 92)}</g><g class="gramp">${put(person(GRAMP).replace('</svg>', `${CROWN(60, 25, .9)}</svg>`), 1602, 564, 94)}</g><path d="M1476 664h238v14h-238z" fill="#b9824a"/></g>
  <g class="fly"><g class="fly__in"><ellipse cx="-5" cy="-5" rx="7" ry="4" fill="#fff" opacity=".85" transform="rotate(30 -5 -5)"/><ellipse cx="5" cy="-5" rx="7" ry="4" fill="#fff" opacity=".85" transform="rotate(-30 5 -5)"/><circle r="5" fill="#2a2530"/></g></g><path class="tongue" d="M1649 612L1649 560" stroke="#ef6f8c" stroke-width="7" stroke-linecap="round" pathLength="1"/>
  <g class="line"><path d="M462 708V286M1418 708V286" stroke="#8a5f3c" stroke-width="13" stroke-linecap="round"/><path d="M440 300h44M1396 300h44M440 412h44M1396 412h44" stroke="#8a5f3c" stroke-width="9" stroke-linecap="round"/><path d="${rope(0)}${rope(1)}" fill="none" stroke="#f7f1e4" stroke-width="3.500"/><g class="pgs">${each(N(40), page)}</g>
    ${flag(12, '#f7b7a3', 'fl--a')}${flag(31, '#f7b7a3', 'fl--a')}${flag(38, '#ffe08a', 'fl--a fl--sn')}${flag(4, '#f7b7a3', 'fl--b')}
    <g class="tag"><path d="M352 300l110 14" stroke="#f7f1e4" stroke-width="0"/><path d="M500 236h116v38H500l-16-19z" fill="#fffaf0"/><circle cx="496" cy="255" r="4" fill="#8a5f3c"/><text class="v1" x="560" y="262" text-anchor="middle">Version 1</text><text class="v2" x="560" y="262" text-anchor="middle">Version 2</text></g></g>
  <g class="well"><path d="M168 560V430M352 560V430" stroke="#8a5f3c" stroke-width="13"/><path d="M146 440L260 366l114 74z" fill="#c4563f"/><path d="M146 440L260 366l114 74-10 8-104-66-104 66z" fill="#a8432f"/><path d="M168 462h184" stroke="#6b4a33" stroke-width="9"/><g class="mum"><g transform="translate(222 590) scale(.92)">${frog(true)}</g></g>
    <path d="M150 566h220v148q-110 26-220 0z" fill="var(--stone)"/><path d="M150 604h220M150 644h220M150 684h220M204 566v38M286 566v38M178 604v40M250 604v40M322 604v40M210 644v40M290 644v40M182 684v36M260 684v36M330 684v36" stroke="#000" stroke-opacity=".13" stroke-width="4"/><rect x="138" y="552" width="244" height="24" rx="10" fill="var(--stone-2)"/><g class="frog"><g transform="translate(300 554)">${frog(false)}</g></g></g>
  <g class="case"><path d="M-30-40h60v40h-60z" fill="#8a4a34"/><path d="M-12-40v-9h24v9" fill="none" stroke="#5f3223" stroke-width="5"/><path d="M-18-40V0M18-40V0" stroke="#f4c542" stroke-width="4"/></g>
  <g class="r r--1">${reader('claude', GLASS)}</g><g class="r r--2">${reader('codex', OPERA)}</g><g class="r r--3">${reader('antigravity', DIVE)}</g>
  <g class="lens"><path d="M0 62v64" stroke="#6b4a33" stroke-width="16" stroke-linecap="round"/><circle r="92" fill="#fffaf0" stroke="#f4c542" stroke-width="12"/><text y="-22" text-anchor="middle" class="lens__n">Page 12</text><text y="8" text-anchor="middle">The prince brings</text><text y="34" text-anchor="middle">his mother.</text></g>
  <g class="two"><g transform="rotate(-3)"><path d="M-206-104h190V74h-190z" fill="#fffaf0"/><text x="-111" y="-72" text-anchor="middle" class="lens__n">Version 1, page 4</text><text x="-111" y="-22" text-anchor="middle">For</text><text x="-111" y="18" text-anchor="middle" class="big">one kiss</text><path d="M-176 46h130" stroke="#b9ae9d" stroke-width="3"/></g><g class="two__b"><g transform="rotate(3)"><path d="M16-104h190V74H16z" fill="#fffaf0"/><text x="111" y="-72" text-anchor="middle" class="lens__n">Version 2, page 4</text><text x="111" y="-22" text-anchor="middle">For</text><text x="111" y="18" text-anchor="middle" class="big red">three kisses</text><path d="M46 63h130" stroke="#b9ae9d" stroke-width="3"/><path class="strike" d="M30 12q80-16 164-6" pathLength="1" fill="none" stroke="#d13a2f" stroke-width="7" stroke-linecap="round"/><text class="one" x="111" y="54" text-anchor="middle">one kiss</text></g></g></g>
  <g class="flora"><g class="flora__in">${put(dress(FLORA, { arm: 'hold', hold: QUILL }), -42, -168, 84)}</g></g><g class="ball"><circle r="15" fill="#f4c542"/><path d="M-8-6a11 11 0 0 1 9-6" stroke="#fff" stroke-width="3" stroke-linecap="round" fill="none"/></g>
  <g class="prince"><g class="prince__up">${put(person({ hair: 'swoop', tint: 2, skin: 4, cloth: '#5a9c40' }, { full: true }).replace('</svg>', `${CROWN(60, 28, .85)}</svg>`), -42, -168, 84)}</g></g>
  <g class="hammock"><path d="M1130 700V500M1400 700V500" stroke="#8a5f3c" stroke-width="13" stroke-linecap="round"/><g class="ham__in"><path d="M1134 520q130 120 262 0-20 116-131 116T1134 520z" fill="#e98bb0"/><g transform="translate(1152 524) rotate(-58) scale(1.2)">${put(person({ hair: 'swoop', tint: 2, skin: 4, cloth: '#5a9c40' }).replace(/<g class="pp__e">.*?<\/g>/, '<path d="M47 54q4 4 9 0M64 54q4 4 9 0" fill="none" stroke="#221d1b" stroke-width="2.600" stroke-linecap="round"/>').replace('</svg>', `${CROWN(60, 28, .85)}<g class="peg"><path d="M54 48h12v26H54z" fill="#e0a25a"/><path d="M60 48v26M54 60h12" stroke="#8a5f3c" stroke-width="2"/></g></svg>`), -42, -10, 84)}</g><path d="M1134 520q130 156 262 0-14 124-131 124T1134 520z" fill="#d9729c"/></g><g class="zz"><text x="1160" y="480">z</text><text x="1186" y="452">Z</text><text x="1218" y="418" class="zz__b">Z</text></g></g>
  <g class="kiss"><path d="M0 8C-26-14-16-34 0-20 16-34 26-14 0 8z" fill="#e0416e"/><path transform="translate(34 -34) scale(.6)" d="M0 8C-26-14-16-34 0-20 16-34 26-14 0 8z" fill="#ef7f9f"/><path transform="translate(-30 -40) scale(.5)" d="M0 8C-26-14-16-34 0-20 16-34 26-14 0 8z" fill="#ef7f9f"/></g>`;

const over = [
  say('q q--kiss', 296, 446, 'One kiss. Just sign here.'), say('q q--forty', 452, 520, 'Forty pages?'),
  say('q q--std', 292, 446, 'It’s all quite normal.'), say('q q--hang', 420, 530, 'Then I’ll read it first.'),
  say('q q--c1', 640, 578, 'What does it cost?'), say('q q--c2', 940, 578, 'How do you get out?'), say('q q--c3', 1230, 578, 'What’s missing?'),
  say('q q--mum', 222, 456, 'And I bring my cat.'),
  choice('pick', 1130, 420, 'snore=no', 'Page 38: he may not snore', '<b>Page 38: “The prince snores.”</b><span><i class="pick__y">Leave it</i><i class="pick__n">Fix it</i></span>'),
  say('q q--gran', 1538, 556, 'One is enough. Look at mine.'),
  say('q q--three', 300, 440, 'Three? Oh. A typo.'), say('q q--fine', 300, 440, 'All right. One.'),
  say('q q--loud', 860, 520, 'I did leave that in.'), say('q q--quiet', 860, 520, 'Page 38. He signed it.'),
].join('');

export default {
  title: 'First the small print.\nThen the kiss.',
  lede: 'Give a contract to three readers with three different questions. Every remark hangs at its own sentence, and in the next version you see what else has changed. What to sign, you decide.',
  alt: 'A palace garden. A frog with a crown sits on a well and wants a kiss, and first a signature. His contract has forty pages, and they hang on a washing line right across the garden.',
  open: { focus: [120, 262, 900, 470], phone: [130, 340, 470, 390] },
  intro: { focus: [120, 250, 880, 480], phone: [130, 340, 470, 390] },
  steps: [
    { at: '9 am', focus: [120, 220, 900, 510], phone: [130, 226, 700, 500], says: 'Her golden ball is in the well, and the frog will fetch it. For a kiss, and a signature. Flora hangs his forty pages up, one by one, exactly as he gave them to her.' },
    { at: '10 am', focus: [440, 226, 1010, 510], phone: [560, 300, 780, 430], says: 'One takes a magnifying glass, one takes opera glasses, and one looks underneath. Each of them wants to know something else.' },
    { at: 'Noon', focus: [120, 220, 1080, 510], phone: [150, 360, 730, 370], says: 'Page twelve. One small sentence between two long ones. And down in the well somebody is packing already.' },
    { at: '2 pm', focus: [960, 220, 780, 510], phone: [1000, 330, 740, 400], says: 'The mother has to go. The snoring she could live with, perhaps. And whether one is enough, she asks somebody who has kissed a frog herself.' },
    { at: '4 pm', focus: [130, 220, 900, 510], phone: [150, 300, 790, 430], says: 'Version two. The mother is gone, as agreed. Then they hold both page fours beside each other, and the frog looks at the sky.' },
    { at: 'Quarter to 5', focus: [130, 220, 900, 510], phone: [150, 300, 790, 430], says: 'She doesn’t write a letter about it. She takes the red pen, on his page, at that one word. Then she signs.' },
  ],
  end: { at: '5 pm', focus: [640, 250, 860, 480], phone: [740, 370, 700, 360], title: 'One kiss, and no surprises.', text: 'She got her ball back, and she knows what she signed, down to page 38. He’s really quite nice. His mother comes on Sundays.' },
  close: 'What’s on your page twelve?',
  world, over,
};
