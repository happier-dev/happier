// From prototype to product: Frida built a snow house on a Sunday, for fun, and Mr Abel wants to pay for a night in it. The key hangs outside, a fox
// lies in the bed, the guest book falls into a fishing hole (a seal has it), and nobody finds white in white. Whether Bruno may come, too, is
// decided on Monday and seen a week later (data-bruno on the stage).
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const scarf = (c) => `<path d="M37 82q23 14 46 0v13q-23 14-46 0z" fill="${c}"/><path d="M68 94h13v34H68z" fill="${c}"/><path d="M68 120h13" stroke="#fff" stroke-width="3" opacity=".6"/>`;
const FRIDA = { hair: 'beanie', tint: 3, skin: 0, cloth: '#3f7f6b' }, ABEL = { hair: 'swoop', tint: 5, skin: 5, cloth: '#7a4f8c', extra: 'glasses' };
const CASE = '<path d="M84 158v-8q0-6 6-6h10q6 0 6 6v8" fill="none" stroke="#5a3a26" stroke-width="5"/><rect x="66" y="158" width="58" height="42" rx="6" fill="#b5703c"/><path d="M80 158v42M110 158v42" stroke="#8a5229" stroke-width="5"/>';
const bot = (id, cls, arm) => `<g class="${cls}">${put(robot(id, arm ? { arm } : {}), -42, -110, 84)}</g>`;

/* The house: its middle at 800, its floor at 700. Cut open towards you; the front wall comes back when nobody can find it. */
const ring = (r, k, a) => { const t = (a * Math.PI) / 180; return `${(800 - Math.cos(t) * r).toFixed(1)} ${(700 - Math.sin(t) * r * k).toFixed(1)}`; };
const DOME = 'M560 700A240 236 0 0 1 1040 700z';
const joints = each([12, 27, 42, 57, 72, 87, 102, 117, 132, 147, 162], (a) => `M${ring(240, 0.983, a)}L${ring(198, 0.97, a + 1.5)}`);
const rows = 'M576 616H1024M612 544H988M676 488H924M650 700v-84M740 700v-84M830 700v-84M920 700v-84M694 616v-72M786 616v-72M876 616v-72M740 544v-56M830 544v-56M800 488v-24';
const HOUSE = `<path d="${DOME}" class="sn"/><path d="M602 700A198 192 0 0 1 998 700z" class="in"/><path d="${joints}" class="jo"/>
  <g class="bed"><path d="M634 700v-46M786 700v-34" stroke="#8a5a34" stroke-width="9" stroke-linecap="round"/><path d="M630 668h162v18H630z" fill="#a9713f"/><rect x="638" y="640" width="150" height="30" rx="12" fill="#fff"/><path d="M682 640h94q12 0 12 14v18H682z" fill="#d8483b"/><path d="M704 640v32M730 640v32M756 640v32M682 656h106" stroke="#f0897a" stroke-width="4"/><rect x="636" y="628" width="44" height="22" rx="10" fill="#e8eef5"/></g>
  <g class="desk"><path d="M900 700v-36M960 700v-36" stroke="#8a5a34" stroke-width="7" stroke-linecap="round"/><path d="M888 658h84v9h-84z" fill="#b8804a"/><g class="candle"><rect x="946" y="634" width="11" height="24" rx="3" fill="#fbf5ea"/><path class="flame" d="M951.500 634q-9-9 0-22 9 13 0 22z" fill="#ffb84a"/></g></g>
  <path d="M1000 700V640Q1004 556 1084 556T1168 640V700z" class="sn"/><path d="M1004 646Q1008 560 1084 560" class="jo"/><path d="M1040 700v-60a44 44 0 0 1 88 0v60z" fill="#33507a"/>`;
const DOOR = '<g class="door"><path d="M1044 700v-58a40 40 0 0 1 80 0v58z" fill="#b5703c"/><path d="M1064 700v-92M1084 700v-98M1104 700v-92" stroke="#945627" stroke-width="3"/><circle cx="1084" cy="638" r="8" fill="#ffe7ad" stroke="#5a3a26" stroke-width="4"/><circle cx="1112" cy="664" r="5" fill="#3b2f2a"/></g>';
const KEY = '<g class="key"><path d="M0-10V2" stroke="#5a3a26" stroke-width="4" stroke-linecap="round"/><g class="key__k"><circle cy="10" r="10" fill="none" stroke="#f2b632" stroke-width="6"/><path d="M0 20v30M0 38h11M0 48h9" stroke="#f2b632" stroke-width="6" stroke-linecap="round"/></g></g>';
const BOOK = '<g class="book"><path d="M-20-14H20V2H-20z" fill="#fff"/><path d="M-22-17H22v5H-22zM-22 1H22v5H-22z" fill="#2f6f9a"/></g>';

const foxHead = '<path d="M-22-12-19-37-6-24H6l13-13 3 25Q18 6 0 8-18 6-22-12z" fill="#e8743b"/><path d="M-21-9Q-10-8-3 6L0 8l3-2Q10-8 21-9 17 7 0 9-17 7-21-9z" fill="#fff"/><circle cy="5" r="3.600" fill="#221d1b"/><path class="eye" d="M-9-9v2M9-9v2" stroke="#221d1b" stroke-width="4.400" stroke-linecap="round"/>';
const FOX = `<g class="fox"><g class="fox__sit"><path d="M16-4Q58 2 54-40 64-18 52 0 38 14 12 2z" fill="#e8743b"/><path d="M54-40q8 14 2 28-8-10-8-20z" fill="#fff"/><path d="M-20 0Q-24-46 0-52 24-46 20 0z" fill="#e8743b"/><path d="M-9 0Q-13-32 0-38 13-32 9 0z" fill="#fff"/><path d="M-9-2V2M9-2V2" stroke="#3b2a24" stroke-width="9" stroke-linecap="round"/><g transform="translate(0 -56)">${foxHead}</g></g>
  <g class="fox__lie"><path d="M-40 0Q-48-34 0-36 48-34 44 0z" fill="#e8743b"/><path d="M44-2Q40-30 6-14-20-4-34 0q40 10 78-2z" fill="#cf5f2b"/><path d="M-34 0q-8-4-2-12 14-2 22 4-8 8-20 8z" fill="#fff"/><g transform="translate(-30 -14) rotate(-8) scale(.92)"><path d="M-22-12-19-37-6-24H6l13-13 3 25Q18 6 0 8-18 6-22-12z" fill="#e8743b"/><path d="M-21-9Q-10-8-3 6L0 8l3-2Q10-8 21-9 17 7 0 9-17 7-21-9z" fill="#fff"/><circle cy="5" r="3.600" fill="#221d1b"/><path d="M-13-8q4 4 8 0M5-8q4 4 8 0" fill="none" stroke="#221d1b" stroke-width="3" stroke-linecap="round"/></g></g></g>`;
const SEAL = '<g class="seal"><g class="seal__b"><path d="M-40 10V-44q0-46 40-46t40 46v54z" fill="#6d7f95"/><path d="M-26 10V-30q0-22 26-22t26 22v40z" fill="#8fa0b4"/><path d="M-22-62q22 16 44 0-4 18-22 18t-22-18z" fill="#a9b7c7"/><ellipse cy="-62" rx="7" ry="5" fill="#26303c"/><g fill="none" stroke="#26303c" stroke-width="3"><circle cx="-14" cy="-72" r="9"/><circle cx="14" cy="-72" r="9"/><path d="M-5-72H5"/></g><circle cx="-14" cy="-71" r="3" fill="#26303c"/><circle cx="14" cy="-71" r="3" fill="#26303c"/><path d="M-24-52-44-56M-24-48l-20 4M24-52l20-4M24-48l20 4" stroke="#4d5b6c" stroke-width="2"/><path d="M-46-26Q-22-36 0-26 22-36 46-26V6Q22-4 0 6-22-4-46 6z" fill="#fff"/><path d="M0-26V6M-36-18q12-5 26 0M-36-9q12-5 26 0M10-18q12-5 26 0M10-9q12-5 26 0" fill="none" stroke="#9fb3c6" stroke-width="2.600"/><path d="M-50-28q8 0 10 10M50-28q-8 0-10 10" stroke="#5b6b80" stroke-width="13" stroke-linecap="round" fill="none"/></g></g>';
/** Bruno, 400 long, lying with his head on his paws, chin at the left. He is somebody's dog. */
const BRUNO = '<g class="bruno"><path d="M176-24q44-8 40-52 20 40-6 66-22 16-44 6z" fill="#b5703c"/><path d="M-120 0Q-140-110-20-126 150-140 186-60 200-16 180 0z" fill="#fbf7f0"/><path d="M-10-126Q150-142 186-60q6 22 2 34-60 10-100-18-54-36-98-82z" fill="#b5703c"/><path d="M-176 0q-10-26 18-26h76q22 0 20 26z" fill="#fbf7f0"/><path d="M-160-4v-10M-146-4v-10M96 0q-8-28 24-28h50q24 0 20 28z" fill="#fbf7f0" stroke="#d9cfc2" stroke-width="3"/><path d="M-190-34Q-200-112-128-116-54-116-58-46-62-14-124-14-184-14-190-34z" fill="#fbf7f0"/><path d="M-128-116q-58 0-62 60 24 4 38-20 6-20 24-40zM-120-116q60 0 62 62-26 2-40-22-8-20-22-40z" fill="#b5703c"/><path d="M-176-100q-30 10-24 66 20 8 30-10 6-40-6-56zM-76-104q32 8 28 70-22 10-32-10-6-42 4-60z" fill="#8a4f26"/><path d="M-154-44q30-16 62 0 4 26-30 28-36-2-32-28z" fill="#fff"/><ellipse cx="-124" cy="-48" rx="13" ry="9" fill="#2c2422"/><path d="M-124-40v10q-10 8-20 2M-124-30q10 8 20 2" fill="none" stroke="#2c2422" stroke-width="3" stroke-linecap="round"/><path d="M-158-68q8 7 16 0M-106-68q8 7 16 0" fill="none" stroke="#2c2422" stroke-width="4" stroke-linecap="round"/><path d="M-60-34q12 20 34 26" fill="none" stroke="#d8483b" stroke-width="12"/><circle cx="-38" cy="-8" r="10" fill="#f2b632"/></g>';

const pine = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0v-30" stroke="#6b4a33" stroke-width="10"/><path d="M0-170 40-96 24-100 52-54 32-58 58-20H-58l26-38-20 4 28-46-16 4z" fill="var(--pine)"/><path d="M0-170 22-130Q8-138 0-126-8-138-22-130zM-26-58l-16 4 18-30q10 14 26 4 14 10 22-4l18 30-20-4q-22 12-48 0z" fill="#fff" opacity=".9"/></g>`;
const ridge = (y, high, wide, at) => `M-3000 760V${y}${each([...Array(151)], (_, i) => { const x = i * 60 - 3000; return `L${x} ${(y - high * (Math.sin(x * wide + at) * 0.7 + Math.sin(x * wide * 0.43 + at * 3) * 0.6)).toFixed(1)}`; })}V760z`;
const lantern = (x, i) => `<g class="lt lt--${i}" transform="translate(${x} 716)"><circle r="46" cy="-22" fill="url(#ig-glow)"/><path d="M-9-34H9V-4H-9z" fill="#ffd66b" stroke="#3b2f2a" stroke-width="4"/><path d="M-12-36 0-46l12 10z" fill="#3b2f2a"/></g>`;

const world = `<defs><linearGradient id="ig-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="ig-glow"><stop offset="0" stop-color="#ffdf8f" stop-opacity=".9"/><stop offset="1" stop-color="#ffdf8f" stop-opacity="0"/></radialGradient><radialGradient id="ig-in" cy=".7"><stop offset="0" class="s-5"/><stop offset="1" class="s-6"/></radialGradient></defs>
  <rect x="-3000" y="-900" width="9000" height="1700" fill="url(#ig-sky)"/><g class="stars">${each([...Array(70)], (_, i) => `<circle cx="${(i * 397) % 3600 - 700}" cy="${(i * 211) % 700 - 260}" r="${1.4 + (i % 3) * 0.7}"/>`)}</g>
  <g class="aur"><path d="M-700 160Q-200-20 300 140T1300 90 2300 150V20Q1800-90 1300-30T300 0-700 10z" fill="#5fe0b0"/><path d="M-500 260Q0 90 500 240T1500 170 2400 250V170Q1900 60 1500 90T500 140-500 170z" fill="#7aa9f5"/></g><circle class="sun" r="42"/>
  <g class="far"><path d="${ridge(520, 74, 0.0042, 0.9)}" fill="var(--hill)"/>${each([[-420, 632, 1.2], [-330, 640, 0.9], [420, 628, 0.8], [486, 634, 1.05], [1236, 630, 0.75], [1300, 636, 1], [2420, 640, 1.2], [2520, 644, 0.9]], ([x, y, s]) => pine(x, y, s))}
  <g class="cabin"><path d="M70 652V500H300V652z" fill="#a83a30"/><path d="M70 530H300M70 562H300M70 594H300M70 626H300" stroke="#8c2f27" stroke-width="3"/><path d="M44 512 185 408 326 512" fill="none" stroke="#fff" stroke-width="26" stroke-linejoin="round" stroke-linecap="round"/><path d="M80 500 185 422 290 500z" fill="#a83a30"/><path d="M246 440v-58h30v80z" fill="#6b5a55"/><rect x="100" y="532" width="66" height="62" fill="#fff"/><rect class="cabin__w" x="107" y="539" width="52" height="48"/><path d="M133 539v48M107 563h52" stroke="#fff" stroke-width="4"/><path d="M212 652v-96h58v96z" fill="#fff"/><path d="M219 652v-89h44v89z" fill="#3b5468"/><g class="smoke" fill="#fff"><circle cx="262" cy="362" r="12"/><circle cx="276" cy="338" r="17"/><circle cx="298" cy="312" r="22"/></g></g></g>
  <path d="M-3000 640Q-1000 622 400 640T2600 636 6000 640V2200H-3000z" class="gr"/>
  <g class="lake"><ellipse cx="1800" cy="684" rx="470" ry="40" fill="var(--ice)"/><path d="M1450 676q80 10 160 0M1700 700q120 10 240-2M1880 666q90 8 190 0" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".7"/><ellipse cx="1560" cy="690" rx="66" ry="12" fill="#23466b"/></g>
  <g class="boat"><path d="M2130 660V560l70-44 70 44v100z" fill="#2f6f9a"/><path d="M2112 566l88-56 88 56" fill="none" stroke="#fff" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/><path d="M2152 660v-78h96v78z" fill="#1f3d57"/><path d="M2158 622h84" stroke="#8fb3cc" stroke-width="5"/>${each([0, 1, 2, 3, 4, 5], (i) => `<rect x="${2162 + (i % 3) * 27}" y="${i < 3 ? 594 : 630}" width="20" height="${i < 3 ? 26 : 28}" rx="2" fill="${['#e8743b', '#f2b632', '#fff', '#8fd3dc', '#e08a9c', '#fff'][i]}"/>`)}</g>
  <path d="M-3000 730Q-600 706 700 722T2400 734 6000 722V2200H-3000z" class="gr-2"/>
  <g class="glow glow--in"><circle cx="800" cy="600" r="330" fill="url(#ig-glow)"/></g>
  <g class="house">${HOUSE}<g class="abel-in">${put(person(ABEL), -40, -80, 76)}<path d="M-46-14Q0-34 46-14V20H-46z" fill="#d8483b"/><path d="M-16-22v40M14-22v40M-46 0h92" stroke="#f0897a" stroke-width="4"/></g><g class="book-in" transform="translate(918 656)">${BOOK}</g></g>
  <g class="wall"><path d="${DOME}" class="sn"/><path d="${rows}" class="jo jo--w"/><path d="M1000 700V640Q1004 556 1084 556T1168 640V700z" class="sn"/><path d="M1040 700v-60a44 44 0 0 1 88 0v60z" fill="#33507a"/></g>${DOOR}
  <g transform="translate(1016 612)">${KEY}</g>
  <g class="lamp"><circle cx="1084" cy="556" r="120" fill="url(#ig-glow)" class="lamp__g"/><path d="M1084 512v14" stroke="#3b2f2a" stroke-width="5"/><path d="M1070 528h28v30h-28z" class="lamp__l" stroke="#3b2f2a" stroke-width="5"/><path d="M1064 528l20-16 20 16z" fill="#3b2f2a"/></g>
  <g class="post"><path d="M1252 724V474" stroke="#8a5a34" stroke-width="13" stroke-linecap="round"/><path d="M1192 480h238l34 33-34 33H1192z" fill="#d8483b"/><path d="M1204 492h221l22 21-22 21H1204z" fill="none" stroke="#fff" stroke-width="4"/><text x="1318" y="522" text-anchor="middle">The snow house</text><path d="M1188 480q60-22 120-6t124 4l-4 8H1192z" fill="#fff"/></g>
  ${lantern(1200, 0)}${lantern(1330, 1)}${lantern(1460, 2)}${lantern(1590, 3)}
  <g class="bits"><path d="M0 0l22-8 14 16-18 14-22-6z" class="sn"/><path d="M34 22l14-4 6 12-14 6z" class="sn"/></g>
  ${SEAL}${bot('antigravity', 'skate')}<g class="skates"><path d="M-34 0h28M6 0h28" stroke="#7d8793" stroke-width="5" stroke-linecap="round"/><g transform="translate(46 -44)">${BOOK}</g></g>
  ${BRUNO}${bot('claude', 'w1')}${bot('codex', 'w2')}${FOX}
  <g class="abel">${put(person(ABEL, { full: true, hold: scarf('#f2b632') + CASE }), -42, -168, 84)}</g><g class="frida">${put(person(FRIDA, { full: true, hold: scarf('#d8483b') }), -42, -168, 84)}</g>
  <rect class="night" x="-3000" y="-900" width="9000" height="3200"/>
  <g class="round">${put(robot('opencode', { arm: '<path d="M83 95v14" stroke="#3b2f2a" stroke-width="4"/><path d="M72 109h22v24H72z" fill="#ffd66b" stroke="#3b2f2a" stroke-width="4"/>' }), -42, -110, 84)}<circle cx="28" cy="-6" r="90" fill="url(#ig-glow)"/></g>
  <g class="flakes" fill="#fff">${each([...Array(46)], (_, i) => `<circle cx="${(i * 283) % 2700 - 300}" cy="${(i * 173) % 700 + 40}" r="${3 + (i % 3)}"/>`)}</g>`;

const over = [
  say('q q--sat', 1290, 500, 'How much for Saturday?'), say('q q--what', 1172, 440, 'For… this?'),
  say('q q--key', 1016, 580, 'The key hangs outside.'), say('q q--bed', 700, 590, 'Somebody’s in the bed.'), say('q q--one', 924, 512, 'One book. No second one.'),
  `<div class="st-say q pick" role="group" aria-label="May Bruno come, too?" data-xy="1330 500"><b>“Can Bruno come, too?”</b><span>${[['yes', 'Of course'], ['no', 'Better not']].map(([v, t]) => `<button type="button" data-set="bruno=${v}" aria-pressed="false">${t}</button>`).join('')}</span></div>`,
  say('q q--rude', 900, 634, 'Rude.'), say('q q--oh', 1420, 506, 'My book!'), say('q q--nice', 1560, 560, 'Page four is good.'), say('q q--copy', 1700, 540, 'Last night’s. All in it.'),
  say('q q--hold', 1206, 500, 'It holds.'), choice('two', 560, 470, 'jump=two', 'Let both of them jump', '<b>Both at once</b>'),
  say('q q--here', 1480, 500, 'Somewhere here…'), say('q q--ah', 1480, 500, 'Ah.'),
  say('q q--zzz', 134, 520, 'Zzz.'), say('q q--again', 838, 500, 'Same again next week?'),
].join('');

export default {
  title: 'Built for fun.\nBooked for Saturday.',
  lede: 'It works on your screen, and somebody wants to pay for it. Find out what’s missing, give it a sign-in, copies of its data, tests and an address of its own, and let somebody look after it at night.',
  alt: 'A snow house in a white field, cut open so you see the bed in it. Frida built it on a Sunday, for fun. A man with a suitcase stands in front of it and wants to sleep there on Saturday.',
  open: { focus: [560, 380, 880, 370], phone: [880, 400, 500, 350] },
  intro: { focus: [560, 380, 880, 370] },
  steps: [
    { at: 'Sunday, 5 pm', focus: [540, 330, 820, 420], phone: [580, 400, 640, 330], says: 'Two helpers walk round it once. The key hangs beside the door, a fox lies in the bed, and there’s one single book with everybody’s name in it.' },
    { at: 'Monday', focus: [780, 360, 820, 390], phone: [950, 420, 560, 320], says: 'A door goes in, the key goes into Frida’s pocket, and the fox has to go. Only one question is left, and it’s a good one.' },
    { at: 'Wednesday', focus: [1290, 370, 760, 380], phone: [1380, 430, 440, 300], says: 'The book falls into the fishing hole. A seal has it. Across the lake is a shed with a copy of every night, and somebody’s already on the ice.' },
    { at: 'Thursday', focus: [540, 270, 800, 480], phone: [560, 330, 640, 400], says: 'One of them jumps on the roof, the other rattles at the door and says it’s his room. It isn’t, and the roof holds.' },
    { at: 'Friday, 4 pm', focus: [760, 360, 860, 390], phone: [1000, 400, 580, 340], says: 'Mr Abel comes to see where it is and walks past it twice. White, in white. A lamp and a sign, and it’s the first thing you see.' },
    { at: 'Saturday, 2:10 am', focus: [60, 340, 1240, 410], phone: [880, 400, 470, 340], says: 'The lamp goes out. Somebody is on his round anyway, and at 2:16 it’s on again. Frida reads about it with her porridge.' },
  ],
  end: { at: 'Sunday, 9 am', focus: [450, 340, 800, 420], phone: [560, 380, 600, 360], title: 'He came, he slept, he paid.', text: 'The thing from last Sunday has a door, a copy of its book, an address and a night watch. It’s still the same snow house, and there’s somebody who wants to come back.' },
  close: 'Who has asked you for Saturday?',
  world, over,
};
