// Marketing: Carmen opens her open-air bath, Monday to Saturday. One stripe for everything, big and small; the paddling pool before the big one; the
// gate that still says Closed; beach balls with the words on them that wait for her yes; and the ten-metre tower everybody climbs and nobody jumps
// from. The first thing you see is that Friday; then the story goes back to Monday. Chosen on the stage: data-look (the stripe), data-gate,
// data-kick (the balls), data-next (what is built for Saturday). play.js answers for a reader who only reads.
import { I } from '../../../useCaseDemos/marketing.js';
import { person, put, robot, say, sign } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const CARMEN = { hair: 'curls', tint: 4, skin: 4, cloth: '#2b6a78', extra: 'glasses' };
const CAP = '<path d="M35 46c-3-37 53-37 50 0-14-7-36-7-50 0z" fill="var(--br)"/><path d="M36 41c14-7 34-7 48 0" fill="none" stroke="#fff6e6" stroke-width="4"/>';
const RING = '<path d="M18 138q42 22 84 0" fill="none" stroke="#ffd34d" stroke-width="22" stroke-linecap="round"/><path d="M96 128q-2-30 14-32 14 0 14 14-2 14-12 24z" fill="#ffd34d"/><circle cx="113" cy="107" r="2.600" fill="#2a2320"/><path d="M122 108l13 4-13 5z" fill="#ee7a34"/>';
/** Somebody in an old-fashioned bathing suit and one of Carmen's caps. `oh`: has just looked down. */
const swim = (who, { arm = 'down', oh = false, cap = CAP, more = '' } = {}) => {
  const s = person(who, { full: true, arm }), skin = s.match(/rx="8" fill="(#\w+)"/)[1];
  return s.replace('stroke="#2c3242"', `stroke="${skin}"`).replace(/<path d="M41 236[^>]*>/, `<path d="M41 236c0-9 18-9 18 0zM62 236c0-9 19-9 19 0z" fill="${skin}"/>`).replaceAll(`stroke="${who.cloth}"`, `stroke="${skin}"`)
    .replace(oh ? /<path d="M54 66c3[^>]*>/ : '§', '<ellipse cx="60" cy="69" rx="3.600" ry="4.600" fill="#221d1b"/>').replace('</svg>', `${cap}${more}</svg>`);
};
const suit = (hair, tint, skin, cloth, extra) => ({ hair, tint, skin, cloth, extra });
const P = [suit('short', 1, 2, '#2f6f9f'), suit('bob', 0, 0, '#7b57a6'), suit('curls', 1, 3, '#d99a2b'), suit('long', 3, 4, '#3f8f6a'), suit('short', 5, 5, '#b3487a', 'beard'), suit('bun', 1, 1, '#38507f'), suit('swoop', 4, 0, '#4f8d99'), suit('long', 1, 3, '#a84f3c'), suit('bald', 5, 2, '#5f6f3f')];
const WALTER = suit('bald', 5, 0, '#4b5d8c');
/** A swimmer with the feet at x, y. */
const at = (who, x, y, o, cls = '', w = 62) => put(swim(who, o), x - w / 2, y - w * 1.97, w, cls);

const stripes = (x, y, w, h, n) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff6e6"/><path d="${each([...Array(Math.ceil(n / 2))], (_, i) => `M${(x + (2 * i * w) / n).toFixed(1)} ${y}h${(w / n).toFixed(1)}v${h}h-${(w / n).toFixed(1)}z`)}" fill="var(--br)"/>`;
/** What Monday finds: the same thing without a colour. The colour comes down over it like a blind. */
const painted = (i, raw, paint, y) => `<g>${raw}<g class="pt" style="--i:${i};--y:${y}px">${paint}</g></g>`;
const cabin = (i) => { const x = 660 + i * 74; return painted(i, `<rect x="${x + 5}" y="462" width="64" height="158" fill="#cfc8c0"/>`, stripes(x + 5, 462, 64, 158, 6), 462) + `<path d="M${x} 462h74l-37-34z" fill="var(--roof)"/><circle cx="${x + 58}" cy="546" r="3.600" fill="#7c5a48"/><circle cx="${x + 37}" cy="490" r="9" fill="var(--dark)"/><text x="${x + 37}" y="494.500" class="nr" text-anchor="middle">${i + 1}</text>`; };
const parasol = (x, i) => `<path d="M${x} 620V452" stroke="#8a6248" stroke-width="6"/>${painted(i, `<path d="M${x - 74} 478q74-92 148 0z" fill="#c4bcb3"/>`, `<path d="M${x - 74} 478q74-92 148 0z" fill="#fff6e6"/><path d="M${x - 74} 478q18-34 42-42-10 18-12 42zM${x - 20} 478q2-34 20-46 18 12 20 46zM${x + 74} 478q-18-34-42-42 10 18 12 42z" fill="var(--br)"/>`, 430)}`;
/** The poster: one drawing and two words, whatever its size. */
const poster = (w, h, s = 1) => `<rect width="${w}" height="${h}" fill="#fff6e6"/><path d="M0 0h${w}v${(h * 0.6).toFixed(0)}H0z" fill="var(--br)"/><circle cx="${(w * 0.74).toFixed(0)}" cy="${(h * 0.22).toFixed(0)}" r="${17 * s}" fill="#ffe08a"/><path d="M0 ${h * 0.6}q${w / 8}-${8 * s} ${w / 4} 0t${w / 4} 0 ${w / 4} 0 ${w / 4} 0V${h}H0z" fill="#46b3c4"/><g transform="translate(${w * 0.4} ${h * 0.4}) scale(${s}) rotate(38)"><path d="M-34 0H26" stroke="#fff6e6" stroke-width="13" stroke-linecap="round"/><circle cx="38" r="9" fill="#fff6e6"/><path d="M12 3l34 12" stroke="#fff6e6" stroke-width="6" stroke-linecap="round"/></g>`;
const ball = (i, mark, label) => `<g class="ba ba--${i}"><g class="ba__in"><circle r="54" fill="#fff6e6"/><path d="M0-54A54 54 0 0 1 47-27L0 0zM47 27A54 54 0 0 1 0 54L0 0zM-47 27A54 54 0 0 1-47-27L0 0z" fill="var(--br)"/><circle r="27" fill="#241f1d"/><g color="#fff6e6">${mark.replace('<svg ', '<svg x="-14" y="-14" ').replace(/width="\d+" height="\d+"/, 'width="28" height="28"')}</g></g></g>`;
const house = (x, y, s, wall, roof, lit = 2) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-52 0v-78L0-122l52 44V0z" fill="${wall}"/><path d="M-62-74 0-128 62-74" fill="none" stroke="${roof}" stroke-width="13" stroke-linejoin="round"/>${each([...Array(lit)], (_, i) => `<rect class="lit" x="${-32 + i * 38}" y="-62" width="22" height="26" rx="2"/>`)}<path d="M-10 0v-26h20V0z" fill="${roof}"/></g>`;
const cypress = (x, y, s) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 0q-34-60-2-170 34 110 2 170z" fill="var(--tree)"/>`;
const ridge = (y, high, wide, a) => `M-3000 640V${y}${each([...Array(151)], (_, i) => { const x = i * 60 - 3000; return `L${x} ${(y - high * (Math.sin(x * wide + a) * 0.7 + Math.sin(x * wide * 0.43 + a * 3) * 0.6)).toFixed(1)}`; })}V640z`;
const BASIN = 'M640 620V742L860 752 1070 900H1420V620z';

const world = `<defs><linearGradient id="ld-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><clipPath id="ld-basin"><path d="${BASIN}"/></clipPath></defs>
  <rect x="-3000" y="-1200" width="9000" height="1840" fill="url(#ld-sky)"/><g class="stars">${each([...Array(18)], (_, i) => `<circle cx="${(i * 397) % 3600 - 700}" cy="${(i * 211) % 420 - 160}" r="${1.400 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="52"/>
  <g class="clouds">${each([[-700, 150, 1], [180, 90, 0.8], [980, 30, 0.7], [2060, 130, 1.1]], ([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 44c-18-20 8-36 28-28 8-34 62-32 70-4 28-10 58 8 48 32z"/>`)}</g>
  <path d="${ridge(430, 62, 0.0043, 1.1)}" fill="var(--hill-2)"/><path d="${ridge(520, 34, 0.0061, 2.6)}" fill="var(--hill)"/>
  ${house(-960, 566, 0.9, '#f0d9b8', '#a85a4a')}<g transform="translate(-820 566)"><path d="M-34 0v-150h68V0z" fill="#f4e6cf"/><path d="M-44-148 0-250 44-148z" fill="#a85a4a"/><circle cy="-112" r="15" fill="#fffaf0"/><path d="M0-112v-9M0-112h7" stroke="#4a3a34" stroke-width="3"/><path d="M0-250v-30" stroke="#4a3a34" stroke-width="4"/><path class="cock" d="M-15-280q14 6 17-10l12 3-7 13q-10 9-20 4z" fill="#d6a23a"/></g>${house(-700, 570, 0.8, '#e7b9a0', '#8a4f45')}${house(-600, 572, 1, '#f6ead6', '#b56a4c')}${house(-470, 574, 0.74, '#d9c9e0', '#7d5a78')}${house(-385, 572, 0.92, '#f0cfa6', '#a85a4a')}
  ${cypress(-1050, 590, 1.1)}${cypress(-540, 588, 0.9)}${cypress(-290, 592, 1.2)}${cypress(-245, 596, 0.9)}${cypress(1990, 612, 1.5)}${cypress(2060, 616, 1.1)}${cypress(2190, 612, 1.700)}
  <path d="M-3000 600q1200-22 2600-6l3400 10 3000-8V2400H-3000z" fill="var(--grass)"/><path d="M470 640H6000V2400H-3000V700q1700-34 3470-60z" fill="var(--earth)"/>${each([[520, 760], [560, 900], [1500, 740], [1620, 860], [1800, 720], [2000, 820], [420, 830], [250, 740]], ([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="30" ry="16" fill="#000" opacity=".08"/>`)}
  <path d="M-60 620v-98h230v98zM340 620v-98h90v98z" fill="#f1dcc3"/><path d="M-66 514h236v14H-66zM336 514h98v14h-98z" fill="var(--roof)"/>
  <g class="frame"><rect x="2" y="396" width="104" height="112" rx="4" fill="#7c5a48"/><rect x="9" y="403" width="90" height="98" fill="#b9aca0"/><path d="M34 452h40M54 432v40" stroke="#8d8178" stroke-width="5" stroke-linecap="round"/><g class="frame__p" transform="translate(9 403)">${poster(90, 98, 0.62)}<text x="45" y="90" text-anchor="middle" class="pw">Jump in!</text></g></g>
  <g class="gate"><path d="M150 620V398h30v222zM328 620V398h30v222z" fill="#f8ead6"/><path d="M130 398q124-86 248 0v14H130z" fill="var(--roof)"/><text x="254" y="394" text-anchor="middle" class="arch">Carmen’s bath</text><g class="doors" fill="#8a6248"><path class="door door--l" d="M182 620v-128h70v128z"/><path class="door door--r" d="M256 620v-128h70v128z"/></g>
    <path d="M214 410v52M294 410v52" stroke="#6b4a3a" stroke-width="3"/><g class="tag"><rect x="192" y="458" width="124" height="46" rx="6" fill="#fffaf0"/><text class="tag__c" x="254" y="489" text-anchor="middle">CLOSED</text><text class="tag__o" x="254" y="489" text-anchor="middle">OPEN</text></g></g>
  <path d="M430 620h1590v20H430z" fill="var(--deck)"/><path d="M430 634h1590v6H430z" fill="#000" opacity=".08"/>
  ${each([0, 1, 2, 3, 4, 5, 6, 7], cabin)}
  <g><path d="M694 440V400M856 440V400" stroke="#7c5a48" stroke-width="9"/>${painted(2, '<rect x="670" y="232" width="210" height="172" rx="4" fill="#c4bcb3"/>', `<g transform="translate(670 232)">${poster(210, 172, 1.1)}<text x="105" y="157" text-anchor="middle" class="pw pw--l">Jump in!</text></g>`, 232)}</g>
  ${parasol(1010, 9)}${parasol(1200, 10)}
  <g class="tower"><path d="M1452 620V150M1546 620V150" stroke="#f8ead6" stroke-width="16"/><path d="M1452 610 1546 520M1546 520 1452 430M1452 430 1546 340M1546 340 1452 250M1452 250 1546 170" stroke="#e3cdb2" stroke-width="7"/><path d="M1280 148h290v14h-290z" fill="var(--dark)"/><path d="M1466 148v-46h104v46M1518 102v46" fill="none" stroke="#f8ead6" stroke-width="5"/><path d="M1580 620V148M1620 620V106M1580 128h40" stroke="#c9b299" stroke-width="6"/><path d="${each([...Array(16)], (_, i) => `M1580 ${600 - i * 29}h40`)}" stroke="#c9b299" stroke-width="5"/><g><rect x="1462" y="176" width="74" height="34" rx="5" fill="var(--br)"/><text x="1499" y="200" text-anchor="middle" class="ten">10 m</text></g></g>
  <g class="next next--low"><path d="M1296 556h160v12h-160z" fill="var(--br)"/><path d="M1446 562v58M1410 566l36 40" stroke="#f8ead6" stroke-width="9"/></g><g class="next next--slide"><path d="M1452 372C1360 380 1390 500 1310 560q-26 22-70 34" fill="none" stroke="#fff6e6" stroke-width="34" stroke-linecap="round"/><path d="M1452 372C1360 380 1390 500 1310 560q-26 22-70 34" fill="none" stroke="var(--br)" stroke-width="22" stroke-linecap="round"/><path d="M1400 620v-154M1330 620v-70" stroke="#e3cdb2" stroke-width="8"/></g>
  <g class="idea idea--low"><path d="M1296 562h160M1410 568l36 40"/></g><g class="idea idea--slide"><path d="M1452 372C1360 380 1390 500 1310 560q-26 22-70 34"/></g>
  <g class="folk">${at(P[3], 770, 620, { arm: 'up' })}${at(P[6], 940, 620, {})}${at(P[1], 1260, 620, {})}</g>
  <g class="climb">${at(P[8], 1602, 604, { oh: true, cap: '' }, 'cl cl--0', 54)}${at(P[4], 1602, 452, {}, 'cl cl--1', 54)}${at(P[0], 1602, 306, {}, 'cl cl--2', 54)}${at(P[1], 1508, 148, {}, 'cl cl--3', 58)}<g class="cl cl--4"><g class="brave">${put(swim(P[0], { oh: true }), -29, -114, 58)}</g></g></g>
  <g class="cat"><path d="M-30 0q-6-22 18-24 24-4 34 10 8 10-2 14z" fill="#3a3030"/><path d="M-26-10q-14 2-12-12l3-9 7 6h8l7-6 1 10q0 12-14 11z" fill="#3a3030"/><path d="M-31-14q3 2 5 0M-22-14q3 2 5 0" stroke="#ffe08a" stroke-width="1.600" fill="none"/><path class="cat__t" d="M20-2q16 2 14 16" fill="none" stroke="#3a3030" stroke-width="6" stroke-linecap="round"/></g>
  <g class="board"><path d="M1690 620 1712 420M1890 620l-22-200" stroke="#8a6248" stroke-width="10"/><rect x="1676" y="404" width="228" height="170" rx="6" fill="#8a6248"/><rect x="1684" y="412" width="212" height="154" fill="#27423c"/><g class="nums"><text x="1772" y="434" class="ch ch--q">last week</text><text x="1846" y="434" class="ch ch--q">now</text>${each([['Came in', 21, 32], ['Climbed up', 4, 7], ['Jumped', 2, 2]], ([t, a, b], i) => `<g class="nu nu--${i}"><text x="1694" y="${463 + i * 24}" class="ch">${t}</text><text x="1790" y="${463 + i * 24}" class="ch ch--q">${a}</text><text x="1852" y="${463 + i * 24}" class="ch ch--b">${b}</text></g>`)}</g><g class="learn"><path d="M1694 522h190" stroke="#7fa79a" stroke-width="2"/><text x="1694" y="540" class="ch ch--n">10 m is a lot for a first jump.</text><text x="1694" y="558" class="ch ch--n ch--g">Build something lower.</text></g></g>
  <path d="${BASIN}" fill="var(--tile)"/><path clip-path="url(#ld-basin)" d="M640 660h800M640 700h800M640 740h800M640 780h800M640 820h800M640 860h800M700 620v300M780 620v300M860 620v300M940 620v300M1020 620v300M1100 620v300M1180 620v300M1260 620v300M1340 620v300" stroke="#fff" stroke-width="3" opacity=".6"/><path d="M640 620V742L860 752 1070 900H1420V620" fill="none" stroke="#fffaf0" stroke-width="12" stroke-linejoin="round"/>
  <g class="plug"><path class="chain" d="M1384 616Q1300 760 1250 890" fill="none" stroke="#8d97a5" stroke-width="5" stroke-dasharray="3 7" stroke-linecap="round"/><path d="M1232 900h38l-6-16h-26z" fill="#3b3f49"/><circle cx="1386" cy="612" r="11" fill="none" stroke="var(--br)" stroke-width="6"/></g>
  <g class="wet" clip-path="url(#ld-basin)"><g class="bathers">${at(P[4], 800, 742, {}, 'bt bt--0')}${at(P[7], 1120, 726, { arm: 'up' }, 'bt bt--1')}<g class="sat">${at(P[0], 740, 740, { arm: 'up' }, 'bt bt--2')}${at(P[3], 1010, 730, {}, 'bt bt--5')}${at(P[8], 1370, 738, { arm: 'up', cap: '' }, 'bt bt--6')}${put(swim(WALTER, { cap: '', more: RING }), 1140, 570, 74, 'bt bt--7')}</g></g>
    <g class="water"><path class="waves" d="M560 650${each([...Array(24)], () => 'q10-9 20 0t20 0')}V960H560z"/><path class="glint" d="M700 676h46M860 690h30M1010 672h52M1180 700h40M1300 680h56M930 716h36M1230 760h60M1110 800h40" stroke="#fff" stroke-width="5" stroke-linecap="round"/></g></g>
  <g class="pour"><path d="M1420 664h-26q-12 0-12 14v8" fill="none" stroke="#6f7a88" stroke-width="13"/><path class="pour__w" pathLength="1" d="M1382 690V894"/><g class="wheel" transform="translate(1452 600)"><circle r="19" fill="none" stroke="#c8452f" stroke-width="7"/><path d="M-19 0h38M0-19v38" stroke="#c8452f" stroke-width="5"/></g></g>${put(robot('claude'), 1474, 516, 80, 'filler')}
  <g class="paddle"><path d="M478 620q-10-30 14-30h112q24 0 14 30z" fill="#46b3c4"/><path d="M474 604h148" stroke="var(--br)" stroke-width="22" stroke-linecap="round"/><path d="M474 604h148" stroke="#fff6e6" stroke-width="22" stroke-dasharray="18 18"/><g transform="translate(585 586)"><g class="duck"><path d="M-16 0q-6-12 8-12 2-14 13-12 9 2 7 11l7 3-8 3q0 8-8 8h-12z" fill="#ffd34d"/><circle cx="7" cy="-16" r="1.800" fill="#2a2320"/></g></g></g>
  <g class="splash" fill="#eafcff">${each([[-40, -40], [-20, -74], [4, -92], [28, -66], [46, -34], [-56, -16], [60, -14]], ([x, y], i) => `<circle style="--x:${x}px;--y:${y}px" r="${8 - (i % 3) * 2}"/>`)}</g>
  <g class="outside">${at(P[3], 96, 620, {}, 'ou ou--0', 68)}${at(P[6], -10, 622, {}, 'ou ou--1', 70)}</g>
  <g class="walter">${put(swim(WALTER, { cap: '', more: RING }), -37, -146, 74)}</g>
  <g class="look">${put(robot('codex', { arm: '<circle cx="92" cy="86" r="13" fill="#bfeaf2" fill-opacity=".7" stroke="#2c2f45" stroke-width="5"/>' }), -42, -109, 84)}</g>
  <g class="kickers">${put(robot('claude'), -560, 516, 80)}${put(robot('antigravity'), -390, 516, 80)}${put(robot('codex'), -220, 516, 80)}</g>
  ${ball(0, I.bluesky)}${ball(1, I.x)}${ball(2, I.linkedin)}
  <g class="crew">${put(robot('claude'), 1216, 516, 78)}${put(robot('antigravity'), 1130, 516, 78)}<g class="plan"><path d="M1190 560h100v60h-100z" fill="#fffaf0"/><path d="M1204 604h26v-24h42" fill="none" stroke="#38507f" stroke-width="4"/></g></g>
  <g class="carmen">${put(person(CARMEN, { full: true, arm: 'hold', hold: `<g class="ticket"><path d="M96 84h50v26H96z" fill="#fff6e6"/><path d="M96 84h16v26H96z" fill="var(--br)"/><path d="M118 92h20M118 101h13" stroke="#46b3c4" stroke-width="4"/></g><path class="chalk" d="M112 96l10-12" stroke="#fff" stroke-width="5" stroke-linecap="round"/>` }), -42, -168, 84)}</g><g class="carmen carmen--in">${put(swim(CARMEN, { arm: 'up' }), -36, -142, 72)}</g>`;

const over = [
  say('q q--nope', 1330, 26, 'Nope.'), say('q q--lower', 1790, 236, 'It looked lower from down there.'), say('q q--cold', 610, 470, 'It’s cold.'),
  `<div class="st-say q pick" role="group" aria-label="Carmen’s stripe" data-xy="1110 386"><b>One stripe for all of it</b><span>${[['coral', 'Coral'], ['sun', 'Sun'], ['sea', 'Sea']].map(([v, t], i) => `<button type="button" data-set="look=${v}" aria-pressed="${!i}"><i class="sw sw--${v}"></i>${t}</button>`).join('')}</span></div>`,
  say('q q--big', 776, 224, 'Big on the wall …'), say('q q--small', 610, 450, '… small on the ticket.'),
  say('q q--toe', 548, 440, 'Good. Now the big one.'), say('q q--plug', 1330, 560, 'The plug stays within reach.'),
  say('q q--closed', 96, 384, 'It says closed.'), say('q q--pity', -20, 470, 'Pity.'), `<button type="button" class="st-pick turn" data-xy="410 512" data-set="gate=open" aria-pressed="false" aria-label="Turn the sign round to Open"><b>Turn it round</b></button>`,
  `<div class="st-say q ask" data-xy="-330 470"><small>Wednesday, 9:00</small><b>“The pool is open. Jump in!”</b><button type="button" data-set="kick=yes" aria-pressed="false">Yes, kick them off</button></div>`, say('q q--off', -330, 470, 'Off they go. Exactly those words.'),
  `<div class="st-say q pick built" role="group" aria-label="What to build for Saturday" data-xy="1330 470"><b>Which one for Saturday?</b><span>${[['low', 'A low board'], ['slide', 'A slide']].map(([v, t], i) => `<button type="button" data-set="next=${v}" aria-pressed="${!i}">${t}</button>`).join('')}</span></div>`,
  say('q q--again', 770, 560, 'Again!'), say('q q--warm', 1180, 540, 'It’s not that cold.'),
].join('');

const SHOW = [1040, 0, 900, 900];
export default {
  title: 'They came. They saw.\nNow get them to jump.',
  lede: 'One launch, from the first colour to the first numbers. Your agents build the page, look at it as a stranger would and write the posts. You say when, and you see what people really did.',
  alt: 'An open-air bath in summer, cut open so you see under the water. People climb a ten-metre diving tower, look down from the board and climb back. Carmen, who runs the bath, keeps count on a blackboard.',
  open: { focus: [1130, 10, 720, 320], phone: [1230, 20, 400, 300] },
  intro: { focus: [620, 0, 1310, 900], phone: [1080, 20, 620, 700] },
  steps: [
    { at: 'Monday', focus: [450, 200, 850, 440], phone: [560, 210, 460, 420], says: 'Five days earlier the bath is grey. Carmen gives it one stripe, and everything that carries it, from the wall to the ticket, belongs together. Pick yours.' },
    { at: 'Tuesday', focus: [440, 420, 1140, 490], phone: [396, 440, 600, 380], says: 'First the paddling pool. Carmen tries it with her toe, and only then does the big one fill up. The plug stays where she can reach it.' },
    { at: 'Two minutes later', focus: [-110, 330, 640, 330], phone: [-70, 330, 460, 310], says: 'An agent walks round to the street and looks at the bath as a stranger would. The water is in. The gate still says closed, and the frame for the poster is empty.' },
    { at: 'Wednesday', focus: [-1010, 220, 1010, 440], phone: [-640, 280, 560, 380], says: 'Three balls with her words on them, ready for the village. Carmen reads every word. Not one goes over the wall before her yes.' },
    { at: 'Friday', focus: SHOW, phone: [1220, 20, 700, 580], says: 'More people came than last week, and more climbed up. But at the top they look down, say “nope” and climb back. The board has counted it.' },
    { at: 'Friday evening', focus: [1080, 330, 860, 330], phone: [1190, 360, 480, 280], says: 'Carmen writes it under the numbers. Tomorrow’s crew starts from her note.' },
  ],
  end: { at: 'Saturday', focus: [640, 90, 1060, 800], phone: [820, 380, 640, 420], title: 'Everybody’s\u00a0in. Even\u00a0Walter.', text: 'Carmen has a bath in her own colours, words that went out the way she read them, and a number that says what to try next. The ten-metre board has a cat on it.' },
  close: 'Put it out there, and see who jumps.',
  world, over,
};
