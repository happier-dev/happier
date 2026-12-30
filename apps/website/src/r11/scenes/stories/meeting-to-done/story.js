// From meeting to done: a piano stands on the pavement and has to be up in the house by Friday. On Monday everybody shouts from the windows. Tilda has it
// written on the board by the door, one line each, and then somebody asks who is going to play it (data-who on the stage). It hangs in the rain on
// Wednesday, four centimetres too wide for the window, so it goes to the roof. There has been a cat in it all week.
import { person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const N = (n) => [...Array(n)].map((_, i) => i);
const TILDA = { hair: 'curls', tint: 4, skin: 3, cloth: '#f2b632' };
/** The five who live here: where their window is, and who they are. */
const LIVE = {
  novak: { hair: 'bald', tint: 5, skin: 0, cloth: '#7d5a9c', extra: 'glasses' }, ruth: { hair: 'bun', tint: 5, skin: 4, cloth: '#3f9b74' }, pip: { hair: 'beanie', tint: 0, skin: 1, cloth: '#5a78b8' },
  bo: { hair: 'swoop', tint: 3, skin: 0, cloth: '#d8574b', extra: 'beard' }, ama: { hair: 'long', tint: 1, skin: 3, cloth: '#2f9aa8' },
};
const TUNER = { hair: 'short', tint: 5, skin: 2, cloth: '#4a5568', extra: 'glasses' };
const COL = [690, 800, 910, 1020], ROW = [488, 384, 280, 194];
const AT = { ruth: [1, 0], pip: [3, 2], novak: [2, 2], bo: [0, 1], ama: [1, 2] };
/** A window; whoever lives behind it stands in a small drawing of its own, so they can duck. */
const window = (c, r) => {
  const who = Object.keys(AT).find((k) => AT[k][0] === c && AT[k][1] === r), x = COL[c], y = ROW[r];
  return `<g class="w w--${c}${r}"><rect x="${x - 38}" y="${y - 6}" width="76" height="82" rx="5" fill="var(--frame)"/><rect x="${x - 32}" y="${y}" width="64" height="70" class="pane"/>${who ? `<svg x="${x - 32}" y="${y}" width="64" height="70" viewBox="0 0 64 70"><g class="who who--${who}">${put(person(LIVE[who]), 0, 6, 64)}${who === 'novak' ? '<g class="hand"><path d="M54 74V22" stroke="#7d5a9c" stroke-width="10" stroke-linecap="round"/><circle cx="54" cy="18" r="6" fill="#f3cfb3"/></g>' : ''}</g></svg>` : `<path d="M${x} ${y}v70M${x - 32} ${y + 28}h64" stroke="var(--frame)" stroke-width="5"/>`}<path d="M${x - 62} ${y - 4}h22v78h-22zM${x + 40} ${y - 4}h22v78h-22z" fill="var(--shut)"/><path d="M${x - 58} ${y + 10}h14m-14 12h14m-14 12h14m-14 12h14m-14 12h14M${x + 44} ${y + 10}h14m-14 12h14m-14 12h14m-14 12h14m-14 12h14" stroke="#000" stroke-opacity=".16" stroke-width="3"/><rect x="${x - 42}" y="${y + 74}" width="84" height="8" rx="3" fill="var(--frame)"/></g>`;
};
const CAT = '<path d="M-24 0q-8-34 6-46l-2-20 14 10q6-2 12 0l14-10-2 20q14 12 6 46z" fill="#e8913c"/><path d="M-12-30l6 3M-12-24h6M12-30l-6 3M12-24H6" stroke="#fff" stroke-width="1.600"/><circle cx="-7" cy="-38" r="3.200" fill="#1f1c1a"/><circle cx="7" cy="-38" r="3.200" fill="#1f1c1a"/><path d="M-3-31h6l-3 3z" fill="#7a3b2c"/>';
/** An upright piano on 0,0: 132 wide, 104 high, with a pair of eyes behind its slot. */
const PIANO = `<path d="M-60 0v-96h120V0z" fill="#5a2c3c"/><path class="slot" d="M-44-84h88v30h-88z" fill="#2a141d"/><g class="eyes"><circle cx="-8" cy="-68" r="4.500" fill="#ffd34d"/><circle cx="8" cy="-68" r="4.500" fill="#ffd34d"/><path d="M-8-72v8M8-72v8" stroke="#2a141d" stroke-width="2.400"/></g><path d="M-52-38h104v32h-104z" fill="#6d3749"/><path d="M-68-50H68v13H-68z" fill="#7b4053"/><path d="M-60-47H60v8H-60z" fill="#fffaf0"/><path d="${each(N(16), (i) => `M${-56 + i * 7.4}-47v5`)}" stroke="#2a141d" stroke-width="3.200"/><path d="M-10-4v4M8-4v4" stroke="#f4c542" stroke-width="5"/><path d="M-64-37V0M64-37V0" stroke="#4a2331" stroke-width="7"/><g class="lid"><path d="M-66-104H66v10H-66z" fill="#7b4053"/></g>`;
const LINES = [['Rope', 'codex'], ['Window', 'claude'], ['Lift it', 'all'], ['Tune it', 'tuner'], ['Play it', '']];
const FACE = { codex: '#e9e4d8', claude: '#e5794e', all: '#7c9cff', tuner: '#8aa0b8' };
const board = `<g class="board"><path d="M914 548l-14 172M1076 548l14 172" stroke="#8a5f3c" stroke-width="10" stroke-linecap="round"/><rect x="898" y="516" width="194" height="190" rx="8" fill="#2f4a43"/><rect x="898" y="516" width="194" height="190" rx="8" fill="none" stroke="#a9743f" stroke-width="9"/>${each(LINES, ([t, who], i) => `<g class="ln ln--${i + 1}"><path class="bx" d="M916 ${532 + i * 33}h16v16h-16z" fill="none" stroke="#f7f2e6" stroke-width="2.600"/><path class="ok" d="M918 ${540 + i * 33}l5 6 10-14" fill="none" stroke="#9be07a" stroke-width="4.500" stroke-linecap="round" stroke-linejoin="round" pathLength="1"/><text x="942" y="${547 + i * 33}">${t}</text>${who ? `<circle cx="1068" cy="${540 + i * 33}" r="9" fill="${FACE[who]}"/>` : ''}</g>`)}<path class="out" d="M938 574h76" stroke="#ff9c86" stroke-width="4" stroke-linecap="round"/><g class="qm"><text x="1060" y="681">?</text></g><g class="p-nov"><circle cx="1068" cy="672" r="9" fill="#f3cfb3"/><path d="M1062 672h5m3 0h5" stroke="#1f1c1a" stroke-width="3"/></g><g class="p-cat" transform="translate(1068 682) scale(.36)">${CAT}</g></g>`;
const side = (x, w, h, c) => `<path d="M${x} 720V${720 - h}h${w}v${h}z" fill="${c}"/><path d="M${x - 8} ${720 - h}h${w + 16}v14H${x - 8}z" fill="#000" opacity=".12"/><path d="${each(N(Math.floor((h - 60) / 92)), (r) => each(N(Math.floor((w - 20) / 70)), (k) => `M${x + 26 + k * 70} ${720 - h + 40 + r * 92}h34v48h-34z`))}" class="pane"/>`;
const lamp = (x) => `<path d="M${x} 720V486" stroke="#3b3550" stroke-width="8" stroke-linecap="round"/><path d="M${x - 13} 486l5-34h16l5 34z" class="bulb"/><path d="M${x - 16} 452h32l-8-12h-16z" fill="#3b3550"/>`;
const small = (who, w, opt = {}) => put(person(who, { full: true, ...opt }), -w / 2, -2 * w, w);
const NOTE = (x, y) => `<path transform="translate(${x} ${y})" d="M0 0v-26l16-5v24" fill="none" stroke="currentColor" stroke-width="3.500"/><ellipse cx="${x - 5}" cy="${y}" rx="6" ry="4.500" fill="currentColor"/><ellipse cx="${x + 11}" cy="${y - 6}" rx="6" ry="4.500" fill="currentColor"/>`;

const world = `<defs><linearGradient id="pn-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient></defs>
  <rect x="-3000" y="-1400" width="9000" height="2200" fill="url(#pn-sky)"/><g class="stars">${each(N(70), (i) => `<circle cx="${((i * 397) % 3200) - 900}" cy="${((i * 211 + i * i * 13) % 760) - 420}" r="${1.4 + (i % 3) * .7}"/>`)}</g><circle class="moon" cx="1130" cy="-70" r="42" fill="#fdf3cf"/><circle class="sun" r="44"/>
  <g class="cl"><path d="M130 130q-26-2-22-22 4-18 26-16 8-28 40-24 22 2 28 22 24-4 28 18 2 20-20 22zM1500 60q-30-2-26-26 4-22 32-18 10-32 46-28 26 2 32 26 28-4 32 20 2 24-22 26zM-560 180q-26-2-22-22 4-18 26-16 8-28 40-24 22 2 28 22 24-4 28 18 2 20-20 22z" fill="#fff"/></g>
  ${side(-1100, 190, 330, 'var(--h-2)')}${side(-900, 170, 400, 'var(--h-3)')}${side(-720, 200, 300, 'var(--h-1)')}${side(-510, 180, 380, 'var(--h-2)')}${side(-320, 190, 320, 'var(--h-3)')}${side(-120, 200, 390, 'var(--h-1)')}${side(90, 180, 290, 'var(--h-2)')}${side(280, 176, 350, 'var(--h-3)')}${side(1204, 190, 360, 'var(--h-2)')}${side(1404, 180, 420, 'var(--h-1)')}${side(1594, 200, 310, 'var(--h-3)')}${side(1804, 190, 390, 'var(--h-2)')}${side(2004, 200, 330, 'var(--h-1)')}${side(2214, 190, 400, 'var(--h-3)')}
  <path d="M-3000 706h9000v54h-9000z" fill="var(--walk)"/><path d="M-3000 756h9000v1800h-9000z" fill="var(--road)"/><path d="M-3000 756h9000v7h-9000z" fill="#000" opacity=".12"/><path d="${each(N(40), (i) => `M${-2900 + i * 220} 850h110v12h-110z`)}" fill="#fff" opacity=".5"/>
  <g class="house"><path d="M604 172h502v540H604z" fill="var(--wall)"/><path d="M592 158h526v18H592z" fill="var(--frame)"/><path d="M604 588h502v10H604z" fill="var(--frame)"/><path d="M604 598h502v114H604z" fill="#000" opacity=".07"/>
    <g class="rail"><path d="M604 160v-34M1106 160v-34M700 160v-34M804 160v-34M908 160v-34M1010 160v-34M600 126h510" stroke="var(--rail)" stroke-width="6" stroke-linecap="round"/></g>
    ${each(N(4), (c) => each(N(4), (r) => (r === 3 ? '' : window(c, r))))}${each(N(4), (c) => `<g class="w4"><path d="M${COL[c] - 32} 184h64v62h-64z" class="pane"/><path d="M${COL[c]} 184v62M${COL[c] - 32} 212h64M${COL[c] - 36} 180h72v70h-72z" fill="none" stroke="var(--frame)" stroke-width="7" class="wf wf--${c}"/></g>`)}
    <path d="M800 716V620q44-40 88 0v96z" fill="#5a4a7a"/><path d="M844 606v110M812 640h22v30h-22zM854 640h22v30h-22z" stroke="#000" stroke-opacity=".2" stroke-width="3" fill="none"/><circle cx="836" cy="678" r="4" fill="#f4c542"/><path d="M790 712h108v10H790z" fill="var(--frame)"/>
    <path d="M630 620h130v66H630z" class="pane"/><path d="M620 612h150v14H620z" fill="#d8574b"/><path d="M620 626h30q0 16-15 16t-15-16M650 626h30q0 16-15 16t-15-16M680 626h30q0 16-15 16t-15-16M710 626h30q0 16-15 16t-15-16M740 626h30q0 16-15 16t-15-16" fill="#fff6ea"/></g>
  ${lamp(400)}${lamp(1160)}${board}
  <g class="beam"><path d="M660 160V54H498" fill="none" stroke="#8a5f3c" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/><path d="M660 92l-40-36" stroke="#8a5f3c" stroke-width="8"/><circle cx="516" cy="68" r="13" fill="#4a4358"/><circle cx="516" cy="68" r="5" fill="#cfc8d8"/></g>
  <g class="ghost"><path d="M560 250Q566 40 684 92m-18-20l20 21-26 12" fill="none" stroke="#fff" stroke-width="4" stroke-dasharray="3 12" stroke-linecap="round"/><path d="M700 54h132v104H700z" fill="#fff" fill-opacity=".35" stroke="#fff" stroke-width="4" stroke-dasharray="10 9"/></g>
  <g class="roof">${each(N(5), (i) => `<g class="gu gu--${i}">${[small(LIVE.ruth, 62), small(LIVE.pip, 50), small(LIVE.bo, 66), small(LIVE.ama, 62, { arm: 'up' }), small(TUNER, 64)][i]}</g>`)}<g class="lamps"><path d="M600 -40Q730 16 860 -36T1112 -46" fill="none" stroke="#3b3550" stroke-width="3"/>${each([[640, -26, '#ffd34d'], [700, -12, '#ff9c86'], [770, -14, '#9be0d2'], [850, -33, '#ffd34d'], [930, -40, '#ff9c86'], [1010, -34, '#9be0d2'], [1080, -38, '#ffd34d']], ([x, y, c]) => `<circle cx="${x}" cy="${y + 8}" r="9" fill="${c}"/>`)}</g></g>
  <g class="r r--rope"><g class="r__in">${put(robot('codex'), -40, -104, 80)}</g><g class="coil"><path d="M-26-46q26-18 52 0t-52 8 52 6" fill="none" stroke="#d8b06a" stroke-width="6" stroke-linecap="round"/></g></g>
  <g class="r r--win"><g class="r__in">${put(robot('claude'), -40, -104, 80)}</g><g class="held"><path d="M-36-70h72v70h-72zM0-70V0M-36-40h72" fill="#cfeaf6" fill-opacity=".6" stroke="#fffaf0" stroke-width="7"/></g><g class="chalk"><path d="M26-44l20-20" stroke="#fff" stroke-width="6" stroke-linecap="round"/></g></g>
  <g class="r r--ask"><g class="r__in">${put(robot('opencode'), -40, -104, 80)}</g></g>
  <g class="tuner"><path d="M-36-38h72M-26-38l-8 38M26-38l8 38" stroke="#8a5f3c" stroke-width="8" stroke-linecap="round"/><g transform="translate(0 -36)">${put(person(TUNER), -40, -88, 80)}<path d="M-20-6h40v0" stroke="#2c3242" stroke-width="16" stroke-linecap="round"/><path d="M-18-4v36M18-4v36" stroke="#2c3242" stroke-width="13" stroke-linecap="round"/></g><path d="M44-36h50V0H44z" fill="#8a4a34"/><path d="M60-36v-9h18v9" fill="none" stroke="#5f3223" stroke-width="5"/><path class="fork" d="M-30-58v-20m-7-18v14q0 8 7 8t7-8v-14" fill="none" stroke="#dfe5ee" stroke-width="4.500" stroke-linecap="round"/></g>
  <g class="tilda"><g class="tilda__in">${small(TILDA, 82, { arm: 'hold', hold: '<path d="M100 84h34v44h-34z" fill="#fffaf0"/><path d="M106 94h22M106 103h16M106 112h20" stroke="#b9ae9d" stroke-width="3"/>' })}</g></g>
  <g class="piano"><path class="rope" d="M0-150L-58-104M0-150L58-104M0-150V-900" fill="none" stroke="#d8b06a" stroke-width="5"/><g class="piano__in">${PIANO}<g class="umb"><path d="M0-104v-76" stroke="#4a4358" stroke-width="5"/><path d="M-84-168q84-84 168 0-14-12-28 0-14-12-28 0-14-12-28 0-14-12-28 0-14-12-28 0-14-12-28 0z" fill="#2f9aa8"/></g></g></g>
  <g class="top"><g class="cat"><g class="cat__in">${CAT}</g></g><g class="notes">${NOTE(-20, -120)}${NOTE(30, -150)}${NOTE(66, -112)}</g></g>
  <g class="play"><g class="play--nov"><path d="M-22-34h44M-16-34l-4 34M16-34l4 34" stroke="#8a5f3c" stroke-width="7" stroke-linecap="round"/><g transform="translate(0 -34)">${put(person(LIVE.novak), -40, -88, 80)}<path class="arm" d="M28-28q26 8 46-10" fill="none" stroke="#7d5a9c" stroke-width="12" stroke-linecap="round"/></g></g></g>
  <g class="rain">${each(N(60), (i) => `<path style="--i:${i}" d="M${((i * 173) % 1700) - 100} ${((i * 97 + i * i * 7) % 900) - 160}l-7 26"/>`)}</g>`;

const over = [
  say('q q--stairs', 800, 476, 'Up the stairs!'), say('q q--throw', 1020, 274, 'Can’t we throw it?'), say('q q--saw', 690, 372, 'Saw it in half!'),
  say('q q--wrote', 446, 540, 'Say that again, slowly.'),
  say('q q--play', 700, 594, 'And who’s going to play it?'), `<div class="st-say pick" data-xy="930 262"><b>Who plays it?</b><span><button type="button" data-set="who=nov" aria-pressed="true" aria-label="Mr Novak plays the piano">Mr Novak</button><button type="button" data-set="who=cat" aria-pressed="false" aria-label="The cat plays the piano">The cat</button></span></div>`,
  say('q q--wait', 336, 570, 'I’m waiting for a piano.'), say('q q--first', 730, 30, 'First the rope.'),
  say('q q--wide', 940, 40, 'Four centimetres too wide.'), say('q q--roof', 500, 716, 'Then the roof.'),
  say('q q--plonk', 640, -30, 'Miaow?'), say('q q--now', 1046, 10, 'Now me.'),
  say('q q--fell', 730, 546, 'And the window?'), say('q q--wed', 1010, 508, 'Fell away on Wednesday.'),
  say('q q--fifty', 690, 26, 'I’ve practised for fifty years.'), say('q q--one', 868, -14, 'She only knows one song.'),
].join('');

export default {
  title: 'Everybody has ideas.\nSomebody has a rope.',
  lede: 'Give your meeting notes to an agent as they are. They become tasks with a name on each, you see what waits for what, and on Friday you can show what became of Monday.',
  alt: 'A tall house in a city street. A piano stands on the pavement and has to go up. People lean out of their windows and all shout at once: up the stairs, throw it, saw it in half.',
  open: { focus: [380, 120, 800, 610], phone: [440, 260, 680, 460] },
  intro: { focus: [380, 120, 780, 610], phone: [440, 260, 680, 460] },
  steps: [
    { at: 'Monday, 10 am', focus: [380, 250, 760, 480], phone: [440, 420, 680, 300], says: 'The piano has to be on the top floor by Friday, and all of them know how. Tilda has everything written on the board by the door, one line each, with a name.' },
    { at: 'Monday, noon', focus: [440, 230, 700, 500], phone: [560, 150, 560, 570], says: 'Then the smallest of them asks one thing nobody has said. It gets very quiet in the house, and one hand goes up.' },
    { at: 'Tuesday', focus: [290, 10, 880, 720], phone: [290, -10, 860, 730], says: 'No rope, no piano. No piano, nothing to tune. Those who can start have started. The tuner brought a chair.' },
    { at: 'Wednesday', focus: [330, -60, 830, 790], phone: [400, -50, 740, 560], says: 'It hangs in the rain, and it doesn’t fit through the window. Somebody draws where it could go instead. They look at the drawing first.' },
    { at: 'Thursday', focus: [560, -120, 640, 480], phone: [580, -110, 560, 400], says: 'It’s up. But before anybody tunes it, Tilda presses one key herself. Something in there answers.' },
    { at: 'Friday, 5 pm', focus: [420, 250, 780, 480], phone: [560, 400, 620, 330], says: 'They all come down and look at the board from Monday. Four lines have a tick. One is crossed out, and it says when.' },
  ],
  end: { at: 'Friday, 8 pm', focus: [500, -140, 720, 540], phone: [580, -110, 560, 400], title: 'It’s Friday, and there’s music.', text: 'On Monday it was five people shouting. Now it’s a piano on a roof. The cat has decided to stay.' },
  close: 'What did you all decide on Monday?',
  world, over,
};
