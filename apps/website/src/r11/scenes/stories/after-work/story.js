// After work: Stefan drives a bus by day and builds a big wheel in his garden from nine to ten. For the rest of the day an old washing machine pulls,
// a crane that is paid until Thursday lifts, and helpers screw. His bus goes past behind the hedge, and each time the wheel is further. At noon
// they ask him which programme (data-prog on the stage): wool, or spin. On Friday evening he sits in it.
import { person, put, robot, say } from '../parts.js';
import { mini } from '../crowd.js';

const each = (list, draw) => list.map(draw).join('');
const STEFAN = { hair: 'short', tint: 2, skin: 4, cloth: '#3f6fae', extra: 'beard' };
/** His cap, in the figure's own 120 by 240 units. */
const CAP = '<path d="M35 38q-3-26 25-26t25 26z" fill="#26364f"/><path d="M33 37h54q8 3 6 8-34-7-60 0-4-4 0-8z" fill="#18243a"/><circle cx="60" cy="25" r="5" fill="#f2b632"/>';
const marek = (opts, w = 84, cls = 'cap') => { const k = w / 120, h = opts.full ? 240 : 132; return `${put(person(STEFAN, opts), -w / 2, -h * k, w)}<g transform="translate(${-w / 2} ${-h * k}) scale(${k})"><g class="${cls}">${CAP}</g></g>`; };
const bot = (id, cls, arm) => `<g class="${cls}">${put(robot(id, arm ? { arm } : {}), -42, -110, 84)}</g>`;

/* The wheel: its axle at 1060, 330, its rim 230 away. Everything that hangs on it hangs from 0,0 and stays upright. */
const X = 1060, Y = 330, R = 230;
const hang = '<path d="M0 0-34 34M0 0 34 34" stroke="#5a4636" stroke-width="4"/><circle r="7" fill="#3b3340"/>';
const CAT = '<g class="cat"><path d="M-18 0q-6-24 14-26 24 0 22 26z" fill="#e8933b"/><path d="M-20-24-18-42-8-34H6l10-8 2 18q-4 16-18 16t-20-16z" fill="#e8933b"/><path d="M-10-26v3M7-26v3" stroke="#2b1c14" stroke-width="4" stroke-linecap="round"/><path d="M18-4q18 0 16-18" fill="none" stroke="#e8933b" stroke-width="7" stroke-linecap="round"/><path d="M-2-20l2 2 2-2" fill="none" stroke="#2b1c14" stroke-width="2"/></g>';
const RIDERS = [`<g class="rider"><g transform="translate(0 66)">${marek({}, 62, 'cap cap--m')}</g></g>`, `<g transform="translate(0 66)">${CAT}</g>`, '', ...[[70, 4], [78, 6], [84, 1]].map(([y, n]) => `<g class="rider" transform="translate(0 ${y}) scale(.72)">${mini(n, 1)}</g>`)];
/** Each seat is [behind who sits in it, in front]. */
const SEATS = [
  ['', `<path d="M-52 34H52q6 0 6 6-2 40-34 42h-48q-32-2-34-42 0-6 6-6z" fill="#fff"/><path d="M-56 44H56" stroke="#d5dde6" stroke-width="5"/><path d="M-28 82l-6 9M28 82l6 9" stroke="#c98a20" stroke-width="7" stroke-linecap="round"/><path d="M44 34v-14h-12" fill="none" stroke="#c98a20" stroke-width="5"/>`],
  ['<path d="M-34 32q34-14 68 0v36h-68z" fill="#8d4a5f"/>', `<path d="M-46 50q0-9 9-9t9 9v16h56V50q0-9 9-9t9 9v34h-92z" fill="#a85c74"/><path d="M-36 84v8M36 84v8" stroke="#5a3a26" stroke-width="6"/>`],
  ['', `<g class="barrow"><path d="M-46 40H40l-16 38h-46z" fill="#3f9b74"/><path d="M24 44l44-8M-20 78l-10 14" stroke="#5a4636" stroke-width="6" stroke-linecap="round"/><circle cx="-34" cy="84" r="12" fill="#3b3340"/><circle cx="-34" cy="84" r="4" fill="#c9ced8"/><g class="spuds" fill="#c9a05c"><ellipse cx="-24" cy="38" rx="12" ry="9"/><ellipse cx="-2" cy="34" rx="13" ry="10"/><ellipse cx="20" cy="38" rx="11" ry="9"/></g></g>`],
  ['', `<path d="M-44 36H44l-8 40h-72z" fill="#d9a45b"/><path d="M-41 50h82M-38 63h76" stroke="#b67f3a" stroke-width="4"/>`],
  ['<path d="M-30 30h60v34h-60z" fill="#f2b632"/>', `<path d="M-38 64h76v12h-76z" fill="#e0a22a"/><path d="M-32 76v16M32 76v16" stroke="#a5721a" stroke-width="6"/>`],
  ['', `<path d="M-42 40h80l-8 34h-64z" fill="none" stroke="#7d8793" stroke-width="4"/><path d="M-22 40l4 34M-2 40v34M18 40l-4 34M-38 56h72M38 40l14-10" stroke="#7d8793" stroke-width="3.400"/><circle cx="-22" cy="86" r="6" fill="#3b3340"/><circle cx="22" cy="86" r="6" fill="#3b3340"/>`],
];
const sat = (i) => hang + SEATS[i][0] + RIDERS[i] + SEATS[i][1], bare = (i) => SEATS[i].join('');
const spot = (i, r = R) => { const t = ((i * 60 - 90) * Math.PI) / 180; return [(X + Math.cos(t) * r).toFixed(1), (Y + Math.sin(t) * r).toFixed(1)]; };
const WHEEL = `<g class="legs"><path d="M${X} ${Y} 930 706M${X} ${Y} 1190 706" stroke="#8a5a34" stroke-width="17" stroke-linecap="round"/><path d="M972 590H1148" stroke="#8a5a34" stroke-width="10"/></g>
  <g class="turn"><g class="rim"><circle cx="${X}" cy="${Y}" r="${R}" fill="none" stroke="#d8574b" stroke-width="13"/><circle cx="${X}" cy="${Y}" r="${R - 26}" fill="none" stroke="#fbf0da" stroke-width="6"/></g>
    ${each([0, 1, 2, 3, 4, 5], (i) => `<path class="sp sp--${i}" d="M${X} ${Y}L${spot(i).join(' ')}" stroke="#fbf0da" stroke-width="8"/>`)}
    <g class="bulbs">${each([...Array(24)], (_, i) => { const t = (i * 15 * Math.PI) / 180; return `<circle class="bu bu--${i % 3}" cx="${(X + Math.cos(t) * R).toFixed(1)}" cy="${(Y + Math.sin(t) * R).toFixed(1)}" r="7"/>`; })}</g><g class="lit">${each([0, 1, 2], (k) => `<circle class="lit__c lit__c--${k}" cx="${X}" cy="${Y}" r="${R}" fill="none" stroke="#fff3c2" stroke-width="12" stroke-linecap="round" stroke-dasharray="0 180.6" stroke-dashoffset="${-k * 60.2}"/>`)}</g>
    ${each([0, 1, 2, 3, 4, 5], (i) => `<g transform="translate(${spot(i).join(' ')})"><g class="seat seat--${i}"><g class="up">${sat(i)}</g></g></g>`)}</g>
  <circle class="legs" cx="${X}" cy="${Y}" r="20" fill="#3b3340"/><circle class="legs" cx="${X}" cy="${Y}" r="8" fill="#f2b632"/>`;

const WASHER = `<g class="washer"><g class="washer__b"><rect x="-58" y="-134" width="116" height="134" rx="10" fill="#f4f6f8"/><path d="M-58-108H58" stroke="#cfd8e0" stroke-width="4"/><circle cx="-38" cy="-121" r="6" fill="#8f98a6"/><rect x="2" y="-129" width="46" height="16" rx="4" fill="#26364f"/><text class="pr pr--wool" x="25" y="-116" text-anchor="middle">Wool</text><text class="pr pr--spin" x="25" y="-116" text-anchor="middle">1400</text><circle cy="-54" r="40" fill="#c3ced8"/><circle cy="-54" r="30" fill="#3a5a78"/><g class="drum"><path d="M-22-64q14-16 30-8t10 22q-12 18-28 12T-22-64z" fill="#e2513f"/><path d="M-6-40q14 6 24-8" stroke="#fbf0da" stroke-width="7" stroke-linecap="round" fill="none"/></g><path d="M-22-66q8-12 20-14" stroke="#fff" stroke-width="4" stroke-linecap="round" fill="none" opacity=".7"/></g></g>`;

/** His bus: it goes past behind the hedge, so only its upper half is ever seen. The front, with Stefan in it, is on the right. */
const BUS = `<g class="bus"><rect x="-210" y="-176" width="420" height="176" rx="22" fill="#e9b43a"/><path d="M-196-86H198" stroke="#c98f1e" stroke-width="7"/><rect x="-190" y="-156" width="258" height="62" rx="7" fill="#33485e"/><path d="M-126-156v62M-62-156v62M2-156v62" stroke="#e9b43a" stroke-width="8"/><g transform="translate(-158 -76) scale(.62)">${mini(2, 1)}</g><g transform="translate(-28 -76) scale(.62)">${mini(7, 1)}</g><rect x="88" y="-160" width="106" height="78" rx="10" fill="#4d6883"/><svg x="96" y="-156" width="88" height="74" viewBox="0 0 88 74"><g transform="translate(44 100)">${marek({}, 84)}</g></svg><rect x="-120" y="-200" width="210" height="28" rx="6" fill="#26364f"/><text x="-15" y="-180" text-anchor="middle">9 Garden Street</text></g>`;
const CRANE = `<g class="crane"><path d="M-20 0V-70H150V0z" fill="#f2b632"/><path d="M96-70v-54h48l16 54z" fill="#4d6883" stroke="#f2b632" stroke-width="9" stroke-linejoin="round"/><circle cx="16" cy="2" r="24" fill="#3b3340"/><circle cx="118" cy="2" r="24" fill="#3b3340"/><circle cx="16" cy="2" r="9" fill="#c9ced8"/><circle cx="118" cy="2" r="9" fill="#c9ced8"/><g class="boom"><path d="M26-70-300-620l22-10L62-70z" fill="#e0a22a"/><path d="M36-90-10-126M10-150-52-196M-30-212-98-272M-74-288-140-342M-118-360-186-416M-160-436-230-490M-204-506-276-560" stroke="#b97f14" stroke-width="5"/><path d="M-289-624V-560" stroke="#3b3340" stroke-width="4"/></g><rect x="-8" y="-58" width="96" height="38" rx="4" fill="#fff"/><text class="crane__t" x="40" y="-42" text-anchor="middle">Paid until</text><text class="crane__t" x="40" y="-27" text-anchor="middle">Thu 9:00</text></g>`;
const pigeon = '<g class="pigeon"><path d="M-16 0Q-22-18-4-20 0-34 12-30q8 4 4 14 0 14-14 16l-6 6-2-6z" fill="#8fa0b4"/><circle cx="8" cy="-25" r="2" fill="#221d1b"/><path d="M15-26l8 3-8 2z" fill="#f2b632"/></g>';

const tree = (x, y, s, c = 'var(--leaf)') => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0v-70" stroke="#7a5230" stroke-width="13"/><path d="M-62-70q-22-40 16-58 4-46 46-42 44-6 50 38 40 16 18 58-30 30-66 16-36 16-64-12z" fill="${c}"/></g>`;
const home = (x, s, c, r) => `<g transform="translate(${x} 566) scale(${s})"><path d="M-70 0v-90L0-150 70-90V0z" fill="${c}"/><path d="M-84-82 0-154 84-82" fill="none" stroke="${r}" stroke-width="15" stroke-linejoin="round"/><path class="win" d="M-44-72h30v32h-30zM14-72h30v32H14z"/></g>`;
const world = `<defs><linearGradient id="aw-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="aw-glow"><stop offset="0" stop-color="#ffdf8f" stop-opacity=".85"/><stop offset="1" stop-color="#ffdf8f" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="1900" fill="url(#aw-sky)"/><g class="stars">${each([...Array(70)], (_, i) => `<circle cx="${(i * 397) % 3600 - 700}" cy="${(i * 211) % 800 - 360}" r="${1.4 + (i % 3) * 0.7}"/>`)}</g><circle class="sun" r="46"/><g class="moon"><circle r="34" fill="#fdf3cf"/><circle cx="-10" cy="-6" r="6" fill="#eadfb4"/><circle cx="11" cy="11" r="4" fill="#eadfb4"/></g>
  <g class="clouds">${each([[240, 60, 1], [760, -40, 0.8], [1520, 30, 1.1], [2200, -10, 0.9], [-420, 20, 1]], ([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 44c-18-20 8-36 28-28 8-34 62-32 70-4 28-10 58 8 48 32z"/>`)}</g>
  ${each([[-560, 1, '#d9a08a', '#7a4a44'], [-330, 0.86, '#e8cf9f', '#8a5a44'], [-90, 0.95, '#a8bfc9', '#4d6883'], [170, 0.82, '#e0b0a8', '#8a4a4f'], [1640, 0.9, '#e8cf9f', '#8a5a44'], [1880, 1, '#a8bfc9', '#4d6883'], [2130, 0.84, '#d9a08a', '#7a4a44'], [2370, 0.95, '#e8dcc4', '#6b5a55']], ([x, s, c, r]) => home(x, s, c, r))}
  <path d="M-3000 566H6000V760H-3000z" fill="var(--road)"/>${BUS}
  <path d="M-3000 760V604${each([...Array(150)], (_, i) => `q15-${i % 2 ? 22 : 15} 30 0t30 0`)}V760z" fill="var(--hedge)"/>
  ${tree(300, 660, 1.3)}${tree(1690, 664, 1.5)}${tree(2060, 664, 1.1)}${tree(-160, 664, 1.2)}
  <path d="M-3000 652H6000V2200H-3000z" fill="var(--lawn)"/><path d="M-3000 730Q-600 706 700 726T2400 736 6000 726V2200H-3000z" fill="var(--lawn-2)"/><g class="tufts">${each([...Array(26)], (_, i) => `<path d="M${-300 + ((i * 331) % 2600)} ${746 + ((i * 47) % 150)}l5-13 4 13 5-10 3 10"/>`)}</g>
  <g class="shed"><path d="M420 690V500l110-66 110 66v190z" fill="#7d5a44"/><path d="M400 510l130-80 130 80" fill="none" stroke="#4a342a" stroke-width="15" stroke-linejoin="round" stroke-linecap="round"/><path d="M462 690V528h136v162z" fill="#2f3b40"/><g class="chalk" fill="none" stroke="#f4f1e8" stroke-width="3" stroke-linecap="round"><circle pathLength="1" class="ch ch--1" cx="530" cy="590" r="38"/><path pathLength="1" class="ch ch--2" d="M530 552v76M497 571l66 38M563 571l-66 38"/><path pathLength="1" class="ch ch--3" d="M530 590l-26 68M530 590l26 68M494 658h72"/><path class="ch__sq" d="M524 545h12v9h-12zM556 566h12v9h-12zM556 604h12v9h-12zM524 625h12v9h-12zM492 604h12v9h-12zM492 566h12v9h-12z"/></g></g>
  <g class="dream" fill="none" stroke="#fff8e2" stroke-width="5" stroke-linecap="round" stroke-dasharray="4 15"><circle cx="${X}" cy="${Y}" r="${R}"/><path d="M${each([0, 1, 2], (i) => `M${spot(i).join(' ')}L${spot(i + 3).join(' ')}`).slice(1)}M${X} ${Y} 930 706M${X} ${Y} 1190 706"/></g>
  <g class="pile"><g transform="translate(884 618)">${bare(0)}</g><g transform="translate(1012 612)">${bare(1)}</g><g transform="translate(1196 610)">${bare(2).replace(' class="barrow"', '')}</g></g>
  <g class="glow"><circle cx="${X}" cy="${Y}" r="430" fill="url(#aw-glow)"/></g>
  ${CRANE}<g class="load"><path d="M0-70V0" stroke="#3b3340" stroke-width="4"/>${hang}${bare(4)}</g>${pigeon}
  ${WHEEL}<path class="belt" d="M750 646 ${X - 14} ${Y - 14}M790 640 ${X + 12} ${Y + 14}" stroke="#3b3340" stroke-width="5"/>${WASHER}
  <g class="rain" fill="#c9a05c">${each([0, 1, 2, 3, 4, 5, 6], (i) => `<ellipse class="po po--${i}" cx="${1240 + ((i * 29) % 70)}" cy="0" rx="12" ry="9"/>`)}</g><g class="fallen" fill="#c9a05c">${each([0, 1, 2, 3, 4], (i) => `<ellipse cx="${1216 + i * 31}" cy="${716 + (i % 2) * 14}" rx="12" ry="9"/>`)}</g>
  ${bot('claude', 'w1')}${bot('antigravity', 'w3')}${bot('codex', 'w2', '<path d="M83 95V24" stroke="#3b3340" stroke-width="4"/><path d="M20 26Q30-26 83-28t63 54q-10-9-21 0-11-9-21 0-10-9-21 0-11-9-21 0-11-9-21 0-10-9-21 0z" fill="#d8574b"/><path d="M62 26q4-36 21-54 17 18 21 54-10-9-21 0-11-9-21 0z" fill="#fbf0da"/>')}
  <g class="queue">${each([...Array(6)], (_, i) => `<g transform="translate(${1330 + i * 66} ${706 + (i % 2) * 8}) scale(1.160)"><g class="qu qu--${i % 3}">${mini(i * 3 + 2)}</g></g>`)}</g>
  <g class="marek">${marek({ full: true, arm: 'hold', hold: '<path d="M92 104h34v14H92z" fill="#d8574b"/><path d="M96 104v-10h26v10" fill="none" stroke="#a83a30" stroke-width="5"/>' })}</g>
  <rect class="night" x="-3000" y="-1200" width="9000" height="3400"/>`;

const over = [
  say('q q--hour', 694, 516, 'I’ve got an hour.'), say('q q--six', 540, 476, 'Six seats. No more.'), say('q q--off', 1270, 356, 'Off to work.'),
  say('q q--three', 1330, 500, 'Three days, and I built a nest.'),
  `<div class="st-say q pick" role="group" aria-label="Which programme for the wheel?" data-xy="1330 420"><b>Which programme?</b><span>${[['wool', 'Wool'], ['spin', 'Spin']].map(([v, t]) => `<button type="button" data-set="prog=${v}" aria-pressed="false">${t}</button>`).join('')}</span></div>`,
  say('q q--up', 1290, 556, 'That one hangs upside down.'), say('q q--done', 560, 510, 'It’s… turning.'), say('q q--cat', 1404, 560, 'The cat was here first.'),
].join('');

export default {
  title: 'You’ve got one hour.\nIt’s got all day.',
  lede: 'You have a job, a family, or both, and one hour that’s yours. Use it to say what you want and to decide. Your agents do the rest while you’re at work, and put it in front of you when you come home.',
  alt: 'A garden at nine in the evening. Stefan, still in his bus driver’s cap, stands in front of a bathtub, an armchair, a wheelbarrow and an old washing machine, and a dotted big wheel as high as a house appears above them.',
  open: { focus: [660, 60, 760, 680], phone: [640, 60, 640, 690] },
  intro: { focus: [660, 60, 760, 680] },
  steps: [
    { at: 'Monday, 9 pm', focus: [410, 400, 760, 360], phone: [420, 420, 480, 330], says: 'He draws it on the shed door. The helpers ask, he rubs out four of the ten seats, and at ten he goes to bed.' },
    { at: 'Tuesday, 6 am', focus: [670, 60, 860, 680], phone: [700, 80, 640, 660], says: 'His bus goes past behind the hedge. The old washing machine from the cellar has a job again: it pulls, all day.' },
    { at: 'Wednesday, 10 pm', focus: [700, 40, 900, 700], phone: [860, 40, 640, 700], says: 'The crane is paid until Thursday morning and has stood about for three days. A pigeon has moved in. So tonight it works.' },
    { at: 'Thursday, noon', focus: [770, 60, 760, 680], phone: [1040, 320, 440, 400], says: 'One question over the hedge, at the red light: which programme should the washing machine run? Stefan has a sandwich and an answer.' },
    { at: 'Thursday, 4 pm', focus: [700, 60, 780, 680], phone: [900, 80, 560, 660], says: 'Somebody else tries it, with potatoes. At the top it rains. The wheelbarrow hangs upside down, and nobody has got in yet.' },
    { at: 'Friday, 9 pm', focus: [420, 60, 960, 680], phone: [500, 60, 820, 690], says: 'He gets off the bus and it’s there, higher than the house. One thing waits for him: the switch.' },
  ],
  end: { at: 'Friday, 10 pm', focus: [780, 50, 860, 700], phone: [790, 60, 640, 690], title: 'Five evenings, one wheel.', text: 'He had an hour a day, and he used it for deciding. The rest was done by a washing machine, a crane that was paid for anyway, and helpers who don’t mind Tuesdays.' },
  close: 'What’s in your cellar?',
  world, over,
};
