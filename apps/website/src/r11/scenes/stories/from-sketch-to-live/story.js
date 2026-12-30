// From sketch to live: Lou has an empty plot on a desert road, a napkin and a pencil, and her cup leaves a ring on the drawing. Three agents draw it
// properly, each its own way and each with a doughnut on the roof, because they take the ring seriously. She picks one, it is built, held beside the
// drawing, and at night the lorries stop. Chosen on the stage: data-look (which of the three) and data-ring (the doughnut stays, or hangs on the cactus).
import { person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const LOU = { hair: 'bun', tint: 4, skin: 1, cloth: '#2f9aa8' };
const doughnut = (r = 58) => `<g transform="scale(${(r / 58).toFixed(2)})"><path fill-rule="evenodd" d="M0-58A58 58 0 1 1 0 58 58 58 0 1 1 0-58zM0-20A20 20 0 1 0 0 20 20 20 0 1 0 0-20z" fill="#e0a45a"/><path fill-rule="evenodd" d="M0-50Q30-54 42-28 58-8 46 14 42 40 16 42-4 54-24 40-50 34-46 6-56-20-34-34-22-52 0-50zM0-25A25 25 0 1 0 0 25 25 25 0 1 0 0-25z" fill="#ef6a9a"/><path d="M-34-14l8 8M-12-42l10 4M22-36l2 10M36-6l-8 7M28 26l-10-3M-6 34l9 5M-34 18l10-4M10-32l8-6" stroke="#fff3da" stroke-width="5" stroke-linecap="round"/></g>`;
/** What the three drew, standing on 0,0 and 360 wide: red stripes, a silver train, a pink house. The same window, door and counter in all of them. */
const LOOKS = {
  a: { body: '<path d="M-162-14V-176H162V-14z" fill="#fff3da"/><path d="M-162-46H162v32H-162z" fill="#d8473c"/><path d="M-178-190H178v18H-178z" fill="#b8362e"/>', aw: (i) => (i % 2 ? '#fff' : '#d8473c'), sign: '#d8473c', ink: '#fff' },
  b: { body: '<path d="M-168-14V-134q0-46 46-46H122q46 0 46 46V-14z" fill="#8fd0cf"/><path d="M-168-52H168v10H-168zM-168-34H168v8H-168z" fill="#e9f4f4"/><path d="M-168-134q0-46 46-46H122q46 0 46 46v6H-168z" fill="#dfe8ea"/>', aw: (i) => (i % 2 ? '#fff3da' : '#23767d'), sign: '#23767d', ink: '#fff3da' },
  c: { body: '<path d="M-160-14V-170H160V-14z" fill="#f4a9bd"/><path d="M-180-166L-120-214H120L180-166z" fill="#8a4fae"/><path d="M-150-32l7 5 7-5-3 8 7 5h-8l-3 8-3-8h-8l7-5zM120-32l7 5 7-5-3 8 7 5h-8l-3 8-3-8h-8l7-5z" fill="#ffd34d"/>', aw: (i) => (i % 2 ? '#ffd34d' : '#8a4fae'), sign: '#ffd34d', ink: '#5b2f78' },
};
const bar = (k, ring = true) => { const l = LOOKS[k]; return `<g class="b-body">${l.body}</g><g class="b-win"><path class="glass" d="M-118-132H52v70H-118z" fill="#33424e"/><path d="M-118-62H52M-34-132v70" stroke="#fff" stroke-width="5"/><path d="M-132-62H66v13H-132z" fill="#8a5a34"/><path d="M82-128h48v114H82z" fill="#6b4634"/><path class="glass" d="M90-118h32v42H90z" fill="#33424e"/></g><g class="b-aw">${each([0, 1, 2, 3, 4, 5, 6], (i) => `<path d="M${-132 + i * 28}-146h28v24q-14 14-28 0z" fill="${l.aw(i)}"/>`)}</g><g class="b-sign"><rect x="-92" y="-236" width="184" height="50" rx="9" fill="${l.sign}"/><text y="-201" text-anchor="middle" fill="${l.ink}">LOU’S SOUP</text></g>${ring ? `<g class="b-ring"><g transform="translate(0 -294)">${doughnut()}</g></g>` : ''}`; };
/** Her own drawing: what a pencil and six in the morning allow. */
const SCRAWL = '<path d="M-78 34L-74-20 72-26 80 36M-88-18Q-10-30 88-28M-58-2H6V20H-58zM30 36V4H54V34M-60-20l8 12 10-13 9 13 10-14 9 13 11-14" pathLength="1"/><path d="M-32-32V-52H34V-33M-22-40q6-6 8 0t8 0 8 0 8 0 8 0" pathLength="1"/>';
const ringOf = '<ellipse cx="4" cy="-74" rx="24" ry="17"/><path d="M26-66q8 3 9 8"/>';
const easel = (k, x, who) => `<g class="ea ea--${k}" style="--x:${x}px"><g class="ea__in"><path d="M-60 0l24-190M60 0L36-190M0-20v-170" stroke="#8a5a34" stroke-width="8" stroke-linecap="round"/><rect x="-100" y="-216" width="200" height="176" rx="5" fill="#fff8ea"/><rect x="-92" y="-208" width="184" height="160" fill="#bfe3ee"/><path d="M-92-76H92v28H-92z" fill="#efcf96"/><g transform="translate(0 -64) scale(.4)">${bar(k)}</g><path d="M-106-40H106v9H-106z" fill="#a9743f"/></g>${put(robot(who, { arm: '<path d="M83 95l10-30" stroke="#8a5a34" stroke-width="5"/><path d="M88 62l5-15 8 14z" fill="#ef6a9a"/>' }), 66, -104, 80, 'ea__who')}</g>`;
const cactus = '<path d="M-22 0V-190q0-22 22-22t22 22V0z" fill="var(--cactus)"/><path d="M-20-70h-26q-22 0-22-22v-36q0-14 13-14t13 14v26h24zM20-96h22q22 0 22-22v-30q0-14-13-14t-13 14v24H20z" fill="var(--cactus)"/><path d="M-8-180V-10M8-180V-10M-56-128v30M50-148v22" stroke="#fff" stroke-opacity=".28" stroke-width="3" stroke-linecap="round"/>';
/** A lorry that goes to the right, its wheels on 0; the trailer behind it. */
const lorry = (cls, c, cargo) => `<g class="lo ${cls}"><g class="lo__in"><path d="M-300-126H36V-30H-300z" fill="${c}"/><path d="M-300-44H36v14H-300z" fill="#000" opacity=".16"/>${cargo}<path d="M44-30V-108q0-8 8-8h50q8 0 12 8l22 40v38z" fill="#fff3da"/><path d="M96-106h6l18 34H96z" fill="#33424e"/><path d="M-306-34H138v12H-306z" fill="#3b3f4c"/><path class="beam" d="M134-52l220 62H134z" fill="#ffe08a"/><rect x="128" y="-56" width="10" height="14" rx="3" fill="#ffe08a"/></g>${each([-250, -200, 4, 98], (x) => `<g transform="translate(${x} -20)"><circle r="22" fill="#23242c"/><g class="wh"><circle r="9" fill="#c9ced8"/><path d="M0-9V9" stroke="#23242c" stroke-width="3"/></g></g>`)}</g>`;
const mesa = (x, y, w, h) => `M${x} ${y}l${w * 0.12}-${h * 0.5} ${w * 0.05}-${h * 0.5}h${w * 0.62}l${w * 0.06} ${h * 0.45} ${w * 0.15} ${h * 0.55}z`;
const LIZARD = '<path class="tail" d="M-20-6q-24 6-30-8" fill="none" stroke="#4f9e62" stroke-width="7" stroke-linecap="round"/><path d="M-22-4q6-14 24-13 8-10 20-6 10 5 6 11-4 6-16 6-6 6-20 6z" fill="#5cb072"/><path d="M-12 0l-5 7M6 0l4 7" stroke="#4f9e62" stroke-width="5" stroke-linecap="round"/><path d="M10-19h10v7H10zM21-19h9v7h-9z" fill="#23242c"/>';

const world = `<defs><linearGradient id="ds-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="ds-glow"><stop offset="0" stop-color="#ffd98a" stop-opacity=".75"/><stop offset="1" stop-color="#ffd98a" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="1900" fill="url(#ds-sky)"/><g class="stars">${each([...Array(80)], (_, i) => `<circle cx="${((i * 397) % 4600) - 1200}" cy="${((i * 211) % 720) - 260}" r="${1.4 + (i % 3) * 0.8}"/>`)}</g><circle class="sun" r="54"/>
  <path d="${each([[-2600, 640, 900, 170], [-1300, 640, 700, 230], [-420, 640, 620, 150], [420, 640, 380, 200], [1520, 640, 760, 210], [2700, 640, 900, 170], [4100, 640, 1000, 230]], (m) => mesa(...m))}" fill="var(--mesa)"/><path d="${each([[-1900, 640, 620, 90], [-120, 640, 480, 80], [980, 640, 520, 96], [2300, 640, 640, 100], [3700, 640, 600, 80]], (m) => mesa(...m))}" fill="var(--mesa-2)"/>
  <rect x="-3000" y="636" width="9000" height="2400" fill="var(--sand)"/><path d="M-3000 700q900-18 1900 2t2300-10q900 16 1800 0t3000 6v2400H-3000z" fill="var(--sand-2)"/>${each([[430, 690, 0.5], [1640, 706, 1], [2020, 684, 0.6], [-60, 700, 0.8]], ([x, y, s], i) => `<g class="cac cac--${i}" transform="translate(${x} ${y}) scale(${s})">${cactus}</g>`)}<g class="hung"><g transform="translate(1640 512)">${doughnut(50)}</g></g>
  <g class="stake"><path d="M1040 740v-46M1340 740v-46" stroke="#8a5a34" stroke-width="7" stroke-linecap="round"/><path d="M1040 704Q1190 724 1340 704" fill="none" stroke="#fff3da" stroke-width="3"/><path d="M1190 712l-16 24h32z" fill="#e8743a"/></g>
  <ellipse class="glow" cx="1190" cy="600" rx="420" ry="260" fill="url(#ds-glow)"/>${each(['a', 'b', 'c'], (k) => `<g class="real real--${k}"><g transform="translate(1190 744)"><path d="M-190-14H190V0H-190z" fill="#a9743f"/>${bar(k)}</g></g>`)}
  <g class="workers">${put(robot('claude', { arm: '<path d="M83 95V66" stroke="#8a5a34" stroke-width="6" stroke-linecap="round"/><path d="M70 56h28v14H70z" fill="#7d8793"/>' }), 946, 646, 84)}${put(robot('codex', { arm: '<path d="M83 95V66" stroke="#8a5a34" stroke-width="6" stroke-linecap="round"/><path d="M70 56h28v14H70z" fill="#7d8793"/>' }), 1370, 646, 84)}</g>
  ${easel('a', 1010, 'claude')}${easel('b', 1270, 'codex')}${easel('c', 1530, 'antigravity')}
  <g class="road"><path d="M-3000 792H6000V930H-3000z" fill="var(--road)"/><path d="M-3000 861H6000" stroke="#fff3da" stroke-width="7" stroke-dasharray="70 54" opacity=".8"/></g>
  <g class="post"><path d="M0 0v-150" stroke="#8a5a34" stroke-width="10" stroke-linecap="round"/><rect x="-118" y="-182" width="236" height="52" rx="8" fill="#fff3da"/><text y="-148" text-anchor="middle">lous.example.com</text><path d="M118-156l26 0-12-13M144-156l-12 13" fill="none" stroke="#d8473c" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g>
  <g class="judge">${put(robot('claude'), 0, 0, 86)}</g><g class="held"><rect x="-92" y="-70" width="184" height="142" rx="3" fill="#fff"/><path d="M-92-70l18-8 18 8 18-8 18 8 18-8 18 8 18-8 18 8 18-8 22 8" fill="#fff"/><g class="pen" transform="translate(0 24) scale(.94)">${SCRAWL}</g><g class="stain" transform="translate(0 24) scale(.94)">${ringOf}</g></g>
  <g class="lou">${put(person(LOU, { full: true, arm: 'hold' }), -42, -168, 84)}</g>
  <g class="desk"><g class="lou--sit">${put(person(LOU), 612, 500, 136)}</g><path d="M548 640H836L884 742H500z" fill="#c98f52"/><path d="M500 742H884v16H500z" fill="#9a6a3c"/><path d="M520 756l-12 74M864 756l12 74" stroke="#7a5230" stroke-width="11" stroke-linecap="round"/>
    <g transform="translate(686 694)"><path d="M-116-42H98L122 36H-134z" fill="#fff"/><path d="M-116-42H98L122 36H-134z" fill="none" stroke="#e4dccf" stroke-width="3"/><g class="pen" transform="scale(1.020 .62) translate(0 16)">${SCRAWL}</g><g class="stain" transform="scale(1.020 .62) translate(0 16)">${ringOf}</g></g>
    <g class="cupp"><path d="M-20-30H20v20q0 13-13 13H-7Q-20 3-20-10z" fill="#e2513f"/><path d="M20-24q14 0 14 9T20-6" fill="none" stroke="#e2513f" stroke-width="6"/><ellipse cy="-30" rx="20" ry="6" fill="#6b3f26"/><path class="steam" d="M-5-40q-6-8 0-16M7-40q-6-8 0-16" fill="none" stroke="#fff" stroke-width="3.400" stroke-linecap="round"/></g><g class="hand"><circle r="11" fill="#e0a87e"/><path d="M-4-6L-30-52" stroke="#f2b632" stroke-width="8" stroke-linecap="round"/><path d="M-4-6l-3-6 6-3 3 10z" fill="#33241b" transform="translate(4 8)"/></g></g>
  <g class="liz">${LIZARD}</g>
  ${lorry('lo--1', '#5a78b8', '<path d="M-250-100h60M-250-84h36" stroke="#fff" stroke-opacity=".7" stroke-width="7" stroke-linecap="round"/>')}${lorry('lo--2', '#3f9b74', '<path d="M-180-108q-20 26 0 48 20-22 0-48z" fill="#fff" opacity=".7"/>')}
  <rect class="dusk" x="-3000" y="-1200" width="9000" height="4200"/>`;

const pick = (cls, x, y, title, name, list, on) => `<div class="st-say q pick ${cls}" role="group" aria-label="${title}" data-xy="${x} ${y}"><b>${title}</b><span>${list.map(([v, t]) => `<button type="button" data-set="${name}=${v}" aria-pressed="${v === on}">${t}</button>`).join('')}</span></div>`;
const over = [
  say('q q--nice', 682, 496, 'That’s it. More or less.'), say('q q--past', 1420, 740, 'Nothing here.'),
  say('q q--same', 1140, 500, 'Mine has stripes.'), say('q q--dough', 1530, 500, 'Mine, too. And a doughnut?'),
  pick('pick--look', 1260, 490, 'Which one, Lou?', 'look', [['a', 'Stripes'], ['b', 'Silver'], ['c', 'Pink']], 'b'),
  say('q q--up', 1380, 420, 'Up a bit. Stop.'),
  say('q q--was', 700, 500, 'The ring? That was my cup.'), pick('pick--ring', 1190, 372, 'So, the doughnut?', 'ring', [['on', 'It’s fine so'], ['off', 'Take it off']], 'on'),
  say('q q--open', 700, 560, 'Then switch it on.'),
  say('q q--one', 1630, 752, 'One doughnut. That one.'), say('q q--soup', 1630, 752, 'Soup, please. Nice cactus.'), say('q q--closed', 1500, 566, 'You, too? Behind the others.'),
].join('');

export default {
  title: 'Draw it badly.\nOpen it tonight.',
  lede: 'A napkin is enough. Agents draw it properly, several ways, you pick one, and it gets built, held beside the drawing and put online at your own address. The same day.',
  alt: 'An empty plot on a road through the desert. A woman at a folding table draws a snack bar on a napkin, and her coffee cup leaves a ring exactly above the roof. A lorry drives past.',
  open: { focus: [470, 440, 960, 460], phone: [500, 470, 420, 400] },
  intro: { focus: [470, 380, 1080, 560], phone: [500, 460, 440, 420] },
  steps: [
    { at: '7 am', focus: [480, 440, 700, 440], phone: [500, 470, 420, 390], says: 'The plot is hers since yesterday, and so far nobody stops. Lou draws what she sees there. Her cup has an idea of its own.' },
    { at: '8 am', focus: [880, 430, 780, 440], phone: [884, 430, 780, 420], says: 'Three of them take the napkin seriously. Three pictures, each its own way, and on every roof the ring has become a doughnut.' },
    { at: '9 am', focus: [860, 380, 800, 470], phone: [884, 380, 780, 460], says: 'You choose for her. And “Lou’s soup” on the sign, please, with a window for two.' },
    { at: 'Noon', focus: [880, 350, 640, 500], phone: [900, 370, 580, 440], says: 'Walls, window, stripes, sign. The heaviest part comes last and has to go right to the top.' },
    { at: '3 pm', focus: [600, 280, 860, 560], phone: [640, 260, 780, 540], says: 'Napkin and house, side by side. The sign hung crooked, and that was put right before Lou came. Only she knows about the ring.' },
    { at: '6 pm', focus: [600, 370, 860, 480], phone: [700, 380, 700, 440], says: 'A name by the road, and the light goes on. The switch is hers.' },
  ],
  end: { at: '9 pm', focus: [730, 370, 960, 560], phone: [960, 380, 730, 550], title: 'At seven it was a napkin.', text: 'One bad drawing, three good ones, one snack bar. And the lorries that drove past in the morning have to queue.' },
  close: 'What’s on your napkin?',
  world, over,
};
