// One price in the spreadsheet: Linh is on a ferry in a swell, one hand on the rail, and brings a captain the ship in a bottle he ordered. One of its
// six flags is last year's. She points at it, an agent as small as a thumb goes in through the neck and changes that one (data-flag on the stage: she
// may keep the new or the old), then the little picture behind the ship; nothing else in there moves. On the quay stand four captains, all alike.
import { choice, person, put, robot, say, somebody } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const HANGS = /<path d="M31 106c-7 16-8 30-5 46"([^>]*)\/><circle cx="26" cy="154"/;
/** Her left hand is on the rail. */
const holdsOn = (svg) => svg.replace(HANGS, '<path d="M31 106c-14 4-24 14-30 26"$1/><circle cx="-1" cy="134"');
const LINH = { hair: 'bob', tint: 1, skin: 0, cloth: '#f4c13d' };
const COAT = '<path d="M27 146h66l6 44H21z" fill="#f4c13d"/><path d="M60 84v104" stroke="#d39c22" stroke-width="3"/><circle cx="66" cy="104" r="2.600" fill="#8a5a14"/><circle cx="66" cy="126" r="2.600" fill="#8a5a14"/><path d="M34 40c0-34 52-34 52 0l-6 6c-10-12-30-12-40 0z" fill="#f4c13d"/><path d="M36 42q24-16 48 0" fill="none" stroke="#d39c22" stroke-width="3"/>';
const HAND = '<rect x="100" y="78" width="22" height="38" rx="5" fill="#17181d" transform="rotate(12 111 97)"/><rect class="tel" x="103" y="82" width="16" height="30" rx="2.500" transform="rotate(12 111 97)"/>';
const linh = put(holdsOn(person(LINH, { full: true, arm: 'hold', hold: HAND })).replace('</svg>', `${COAT}</svg>`), 0, 0, 104);
const AART = { hair: 'bald', tint: 5, skin: 0, cloth: '#24365c', extra: 'beard' };
const CAP = '<path d="M34 36q0-24 26-24t26 24z" fill="#fff"/><path d="M33 33h54v9H33z" fill="#1c2f52"/><path d="M36 42h48q-4 8-24 8t-24-8z" fill="#14233f"/><path d="M55 25h10v7H55z" fill="#d9b25a"/><path d="M52 92v50M68 92v50" stroke="#d9b25a" stroke-width="4" stroke-dasharray="4 10"/>';
const captain = (skin, opt = {}) => put(person({ ...AART, skin }, { full: true, ...opt }).replace('</svg>', `${CAP}</svg>`), -44, -176, 88);

/** Six flags on a line over the masts of the little ship. The third is the wrong one: `n` says which pattern hangs there. */
const FLAG = [
  '<path d="M0 0h24v18H0z" fill="#e2513f"/><path d="M0 0h12v18H0z" fill="#fff"/>', '<path d="M0 0h24v18H0z" fill="#2f6fb4"/><path d="M6 5h12v8H6z" fill="#fff"/>', '', '<path d="M0 0h24v18H0z" fill="#ffd34d"/><circle cx="12" cy="9" r="5" fill="#1d2f3a"/>', '<path d="M0 0h24v18H0z" fill="#fff"/><path d="M0 0h24v6H0zM0 12h24v6H0z" fill="#2f6fb4"/>', '<path d="M0 0h24v18H0z" fill="#e2513f"/><path d="M0 0l24 18M24 0L0 18" stroke="#fff" stroke-width="5"/>',
];
const OLD = '<path d="M0 0h24v18l-5-4-5 5-5-5-5 4-4-3z" fill="#a79f8d"/><path d="M4 5h6v4H4zM14 9h5v3h-5z" fill="#8b8372"/>', NEW = '<path d="M0 0h24v18H0z" fill="#2fa36b"/><path d="M12 0v18M0 9h24" stroke="#fff" stroke-width="5"/>';
const AT = [[-128, -98], [-84, -120], [-38, -136], [12, -134], [58, -118], [102, -94]];
const ship = `<g class="ship"><path d="M-138-104Q-14-176 138-86" fill="none" stroke="#5a4636" stroke-width="2"/><path d="M-70-24V-138M4-24V-152M74-24V-124" stroke="#6b4630" stroke-width="6" stroke-linecap="round"/>
  <path d="M-104-112q34 14 34 0v44q-22 12-40 0zM-60-120q-4 24 0 54 30 10 44-2 4-26-4-50-20 10-40-2zM14-130q-4 28 0 62 30 10 46-2 4-30-4-56-20 10-42-4zM84-108q-4 20 0 42 24 8 36-2 2-20-4-38-16 8-32-2z" fill="#fff6e6"/><path d="M-60-92q22 10 44 0M14-98q22 10 46 0" stroke="#e3d4b8" stroke-width="3" fill="none"/>
  <path d="M-146-34q60 12 150 10t140-22l-16 30Q112 6 90 8H-94q-30-2-52-42z" fill="#8a4a32"/><path d="M-138-22Q0 4 136-30" fill="none" stroke="#ffd34d" stroke-width="5"/>${each([-90, -50, -10, 30, 70], (x) => `<circle cx="${x}" cy="-6" r="4.500" fill="#2a1a18"/>`)}<path d="M136-46l34-20" stroke="#6b4630" stroke-width="5" stroke-linecap="round"/>
  ${each(AT, ([x, y], i) => (i === 2 ? `<g transform="translate(${x} ${y})"><g class="fl fl--old">${OLD}</g><g class="fl fl--new">${NEW}</g></g>` : `<g transform="translate(${x} ${y})"><g class="fl" style="--i:${i}">${FLAG[i]}</g></g>`))}</g>`;
/** The picture behind the ship: the palm beach that was there by mistake, and his own lighthouse. Same frame. */
const PICTURE = `<g class="pic"><path d="M-46-34h92v68h-92z" fill="#8a5a34"/><g class="pic__a"><path d="M-40-28h80v56h-80z" fill="#9fdcec"/><path d="M-40 10q40-12 80 0v18h-80z" fill="#f0d79a"/><path d="M4 14q-4-22 6-34" stroke="#8a5a34" stroke-width="4" fill="none"/><path d="M10-20q-16-10-22 4 10-6 22-4 14-8 22 6-12-6-22-6z" fill="#3f9a62"/></g><g class="pic__b"><path d="M-40-28h80v56h-80z" fill="#f2c9a0"/><path d="M-40 12h80v16h-80z" fill="#4f8f98"/><path d="M-6 14l4-34h12l4 34z" fill="#fff"/><path d="M-4-4h16l1 8H-5zM-2-20h12v-8H-2z" fill="#d8413f"/><path d="M12-24l28-8v14z" fill="#fff6cf" opacity=".9"/></g><path class="pic__m" d="M-52-40h104v80h-104z" fill="none"/></g>`;
const TINY = put(robot('claude'), -16, -42, 32), TINY2 = put(robot('codex'), -16, -42, 32);
const bottle = `<g class="bot"><path d="M-206 30h40v-30h-24zM166 30h40l-16-30h-24z" fill="#8a5a34"/><path d="M-196 24H196v12H-196z" fill="#a9743f"/><path class="glass" d="M-196-96q0-104 104-104H128q56 0 84 44 14 22 44 24h38v72h-38q-30 2-44 24-28 44-84 44H-92q-104 0-104-104z"/>
  <path d="M-190-66q18 72 98 72H128q52 0 78-40 8-14 20-20Q160-70 100-56T-20-54-130-60-190-66z" fill="#2f8f98"/><g transform="translate(142 -118)">${PICTURE}</g><g transform="translate(-20 -36)">${ship}</g><path d="M-184-46q30-12 60 0t60 0 60 0 60 0 60 0 60 0 32 6l-2 8Q160 4 128 6H-92q-72 0-92-52z" fill="#3fa5ab" opacity=".9"/><path class="wv" d="M-150-22q14-7 28 0t28 0M-30-12q14-7 28 0t28 0M90-22q14-7 28 0t28 0" fill="none" stroke="#d5f0ee" stroke-width="3"/>
  <g class="t1">${TINY}</g><g class="t2">${TINY2}</g><path d="M294-134h26q10 0 10 10v52q0 10-10 10h-26z" fill="#c98f52"/><path d="M-170-120q4-56 62-60h70" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" opacity=".75"/><path d="M60-182h40" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity=".6"/><path d="M-196-96q0-104 104-104H128q56 0 84 44 14 22 44 24h38v72h-38q-30 2-44 24-28 44-84 44H-92q-104 0-104-104z" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="4"/>
  <circle class="ring" cx="-46" cy="-164" r="26"/></g>`;
/** An earlier state of the ship, in a small bottle of its own. */
const early = (x, sails, label) => `<g transform="translate(${x} 0)"><path d="M-46-8q-8-22 0-44 6-12 20-12h44q14 0 18 12h18v32H36q-4 12-18 12z" fill="#dff1f0" fill-opacity=".55" stroke="#fff" stroke-width="3"/><path d="M-40-20h76l-6 10h-64z" fill="#3fa5ab"/><path d="M-28-24h44l-8 10h-28z" fill="#8a4a32"/><path d="M-14-24v-28M4-24v-24" stroke="#6b4630" stroke-width="3"/>${sails ? '<path d="M-12-50h13v20h-13zM6-46h12v18H6z" fill="#fff6e6"/>' : ''}<rect x="-40" y="6" width="80" height="24" rx="4" fill="#fff6e6"/><text y="24" text-anchor="middle">${label}</text></g>`;

const swell = (y, a, w, cls) => { let d = `M-3000 ${y}`; for (let x = -3000; x < 6000; x += w) d += `q${w / 4}-${a} ${w / 2} 0t${w / 2} 0`; return `<path class="${cls}" d="${d}V2600H-3000z"/>`; };
const world = `<defs><linearGradient id="fe-s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="fe-l"><stop offset="0" stop-color="#ffe2a0" stop-opacity=".85"/><stop offset="1" stop-color="#ffe2a0" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="2000" fill="url(#fe-s)"/><circle class="sun" r="50"/><g class="cl">${each([[-300, 40, 1.300], [180, -60, 1.100], [620, 60, 1], [1080, -40, 1.300], [1560, 60, 1.100]], ([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 60c-30-30 10-56 44-42 12-50 98-46 108-4 44-14 88 12 74 46z"/>`)}</g>
  <g class="coast" transform="translate(500 0)"><path d="M-900 440q160-70 330-40 120-60 260-10 150-30 330 50z"/><g transform="translate(-318 392) scale(1.500)"><path d="M0 20V-14l22-18 22 18V20z" fill="#e9dcc4"/><path d="M-6-12l28-24 28 24" fill="none" stroke="#7a4a3c" stroke-width="6"/><rect class="off" x="14" y="-6" width="16" height="16"/></g></g>${swell(440, 16, 260, 'swl-1')}${swell(500, 20, 320, 'swl-2')}
  <g class="quay"><path d="M1290 520h2400v600H1290z" fill="#b9a68a"/><path d="M1290 520h2400v22H1290z" fill="#d9c8a8"/><path d="M1310 560v300M1420 560v300M1530 560v300" stroke="#9a886c" stroke-width="10"/><g transform="translate(2010 520)"><path d="M-34 0l12-230h44L34 0z" fill="#fff"/><path d="M-30-70h60l-4-60h-52zM-24-190h48l-2-40h-44z" fill="#d8413f"/><path d="M-26-232h52v-34h-52z" fill="#2a3a42"/><path d="M-32-266l32-26 32 26z" fill="#d8413f"/><circle class="lh" cy="-249" r="90" fill="url(#fe-l)"/></g>${each([[1800, 150, '#c98f8a'], [2110, 180, '#9fbfae'], [2300, 140, '#e3a68c']], ([x, h, c]) => `<path d="M${x} 520v-${h}h130v${h}z" fill="${c}"/><path d="M${x - 10} ${522 - h}l75-60 75 60z" fill="#6d4a52"/><path class="win" d="M${x + 24} ${552 - h}h24v32h-24zM${x + 80} ${552 - h}h24v32h-24z"/>`)}
    ${each([[1376, 0], [1470, 3], [1564, 2], [1658, 1]], ([x, s], i) => `<g class="cpt cpt--${i}" transform="translate(${x} 522)"><g>${captain(s, { arm: i === 2 ? 'down' : 'up' })}${i === 2 ? '<rect x="6" y="-92" width="30" height="13" rx="2" fill="#fff"/><text x="21" y="-82" text-anchor="middle" class="tg">Aart</text>' : ''}</g></g>`)}<g class="cpt--he">${put(person({ ...AART, skin: 2 }, { full: true, arm: 'hold' }).replace('</svg>', `${CAP}</svg>`), 1520, 346, 88)}</g><path d="M1290 508h26v26h-26z" fill="#5a4a3c"/></g>
  <g class="ferry"><path d="M-900 470H140V720H-900z" fill="#f4f1e8"/><path d="M-900 440H170v32H-900z" fill="#d8413f"/>${each([-560, -420, -280, -140, 0], (x) => `<circle cx="${x}" cy="566" r="36" fill="#cfc9ba"/><circle class="port" cx="${x}" cy="566" r="28"/>`)}<g transform="translate(-330 440)"><path d="M-60 0l10-170h110l10 170z" fill="#d8413f"/><path d="M-51-150h112l2 34h-116z" fill="#fff"/><path d="M-50-170h110v-18H-50z" fill="#2a3a42"/><g class="smk">${each([0, 1, 2], (i) => `<circle style="--i:${i}" cx="6" cy="-206" r="22"/>`)}</g></g><path d="M96 500h30v196H96z" fill="#cfc9ba"/>
    <path d="M140 596H1240M140 640H1240" stroke="#fff" stroke-width="8"/><path d="${each([...Array(8)], (_, i) => `M${180 + i * 150} 590V712`)}" stroke="#fff" stroke-width="9"/><path d="M140 588H1262" stroke="#c98f52" stroke-width="12" stroke-linecap="round"/>
    <path d="M-900 708H1290v30H-900z" fill="#b98a56"/><path d="M-900 736H1330q-20 130-110 220H-900z" fill="#f4f1e8"/><path d="M-900 780H1320l-14 34H-900z" fill="#d8413f"/><text x="560" y="880" class="nm">MARGRIET</text><g transform="translate(1170 640)"><circle r="34" fill="none" stroke="#fff" stroke-width="15"/><circle r="34" fill="none" stroke="#d8413f" stroke-width="15" stroke-dasharray="26 27.400"/></g>
    <g class="folk">${put(person(somebody(9), { full: true }), 1010, 540, 84)}</g><g class="gull"><path d="M-22-10Q-10-32 10-28q4-14 17-12 9 2 8 11l9 4-10 3Q30-4 6-3-8-2-22-10z" fill="#fff"/><path d="M-26-12Q-6-26 14-18 4-6-12-6z" fill="#a9b6c4"/><circle cx="27" cy="-31" r="2.400" fill="#20242c"/><path d="M34-28l12 3-11 3z" fill="#f0a93c"/></g>
    <path d="M430 676v34M850 676v34" stroke="#6b4630" stroke-width="14"/><path d="M396 662H890v16H396z" fill="#8a5a34"/><g class="linh">${linh}</g>
    <g class="olds"><path d="M900 676h210v14H900z" fill="#8a5a34"/><path d="M920 690v20M1090 690v20" stroke="#6b4630" stroke-width="10"/><g transform="translate(0 646)">${early(956, false, 'Monday')}${early(1056, true, 'Tuesday')}</g></g><g class="b-at"><g class="lev">${bottle}</g></g></g>
  ${swell(900, 22, 380, 'swl-3')}${swell(980, 26, 460, 'swl-4')}`;

const over = [
  say('q q--sick', 330, 474, 'Nobody move.'), say('q q--msg', 330, 474, 'Aart: the third flag is last year’s!'), say('q q--third', 330, 474, 'That one. Only that one.'),
  say('q q--careful', 640, 388, 'I’m not touching anything.'), choice('fk', 860, 388, 'flag=old', 'Undo: put the old flag back', '<b>The new flag?</b><span><i class="fk__n">Undo</i><i class="fk__y">Keep</i></span>'),
  say('q q--palm', 330, 474, 'He has never seen a palm tree.'), say('q q--fits', 700, 388, 'Same frame.'), say('q q--tue', 330, 474, 'Tuesday’s is still there, too.'),
  say('q q--which', 330, 474, 'Which one of you is Aart?'), say('q q--me', 1510, 330, 'Me!'), say('q q--here', 1658, 330, 'Here.'), say('q q--oh', 1564, 330, 'That’s it. To the flag.'), say('q q--old', 1564, 330, 'Last year’s flag. That was a good year.'),
].join('');

export default {
  title: 'Change one thing.\nOnly one thing.',
  lede: 'One price in the offer is last year’s, and you’re on your way with one hand free. Point at it on your phone, say what should be there, and the rest of the file stays as it was.',
  alt: 'A ferry in a heavy swell. Linh, in a yellow raincoat, holds on to the rail with one hand. Before her on a table lies a ship in a bottle, a present for a captain, and one of its six flags is the wrong one.',
  open: { focus: [150, 372, 1000, 400], phone: [230, 330, 720, 430] },
  intro: { focus: [140, 290, 1000, 480], phone: [230, 330, 720, 430] },
  steps: [
    { at: '3:10 pm', focus: [180, 320, 860, 440], phone: [240, 360, 640, 380], says: 'Linh brings a captain the ship in a bottle he ordered. Then her phone buzzes: one of the six flags is last year’s.' },
    { at: '3:14 pm', focus: [250, 390, 720, 320], phone: [262, 390, 520, 320], says: 'One hand belongs to the rail. With the other she points through the glass: the third.' },
    { at: '3:16 pm', focus: [250, 390, 720, 320], phone: [410, 380, 560, 330], says: 'Somebody very small goes in through the neck and changes that one flag. No sail moves, no rope, no mast.' },
    { at: '3:25 pm', focus: [250, 390, 720, 320], phone: [410, 380, 560, 330], says: 'And the picture behind it: he sails the North Sea, not the Caribbean. Another one, in the same frame.' },
    { at: '3:40 pm', focus: [110, 320, 1060, 440], phone: [160, 330, 970, 400], says: 'How was it on Tuesday? The earlier ones lie beside it, as they were. At home, the light in her workshop is off.' },
    { at: '4:30 pm', focus: [250, 250, 1460, 500], phone: [1120, 270, 620, 330], says: 'On the quay stand four captains, and three of them shout. She reads the name first, and then she lets go.' },
  ],
  end: { at: '5 pm', focus: [700, 190, 1360, 560], phone: [1280, 240, 600, 340], title: 'Everything else is where it was.', text: 'The masts, the sails, the ropes. One flag and one picture are different, and the right captain has it. Linh still had one hand on the rail.' },
  close: 'What’s the one thing in yours?',
  world, over,
};
