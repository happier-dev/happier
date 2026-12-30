// Connect your assistant: in the hall of Hana's big old house hang portraits with ruffs and a lot to say, and no legs. The rooms along the hall are
// noisy, and nobody knows what goes on in there. She puts a ladder under one frame, and it climbs out: ropes say which rooms it may enter (data-room
// opens hers, with consequences for her slippers), it goes round and reports, it shows her what it is about to say before it says it (data-ok;
// play.js answers when nobody does), and one press puts it back into its frame (data-back). The other frames can have a ladder, too.
import { choice, person, put, robot, say, sign } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
/** An assistant: a head with its logo, a ruff, a velvet coat and a beret. `legs` only for the one that has climbed out. */
const noble = (id, coat, ink, legs = '') => `<svg viewBox="-10 -24 120 ${legs ? 180 : 130}" aria-hidden="true">${legs ? '<path class="nb__l" d="M40 104v42" stroke="#f3ecdf" stroke-width="10" stroke-linecap="round"/><path class="nb__l nb__l--2" d="M60 104v42" stroke="#f3ecdf" stroke-width="12" stroke-linecap="round"/><path d="M29 153q0-10 13-10h5v10zM71 153q0-10-13-10h-5v10z" fill="#2b2233"/><g class="slip" transform="translate(0 23)"><path d="M24 132q0-15 16-15h8v15zM76 132q0-15-16-15h-8v15z" fill="#f59ab5"/><path d="M29 118q-5-12 1-13 5 4 5 12M39 116q-1-12 5-12 3 6 1 12M71 118q5-12-1-13-5 4-5 12M61 116q1-12-5-12-3 6-1 12" fill="#f59ab5" stroke="#d9708f" stroke-width="1.400"/></g>' : ''}
  <path d="M22 ${legs ? 112 : 108}q-4-42 14-48h28q18 6 14 48-28 8-56 0z" fill="#4a2a52"/><path d="M50 66v46" stroke="#e8c074" stroke-width="3"/><path d="M43 76h14M43 86h14M43 96h14" stroke="#e8c074" stroke-width="2.600" stroke-linecap="round"/>
  ${legs ? '<path d="M27 74q-12 8-9 22" fill="none" stroke="#4a2a52" stroke-width="10" stroke-linecap="round"/><circle cx="18" cy="98" r="5.500" fill="#2b2233"/><g class="nb__a"><path d="M73 74q12 8 9 22" fill="none" stroke="#4a2a52" stroke-width="10" stroke-linecap="round"/><circle cx="82" cy="98" r="5.500" fill="#2b2233"/></g>' : ''}
  <path d="M14 62q3-8 9-4 4-8 10-3 4-7 9-1 4-6 8-1 4-5 8 1 5-6 9 1 6-5 10 3 6-4 9 4 2 8-6 9-4 7-11 3-5 6-10 1-5 5-9 1-4 4-9-1-5 5-10-1-7 4-11-3-8-1-6-9z" fill="#fff"/><path d="M26 60l3 10M38 57l2 13M50 56v14M62 57l-2 13M74 60l-3 10" stroke="#cfc6d6" stroke-width="1.800"/>
  <rect x="19" y="8" width="62" height="47" rx="15" fill="${coat}"/><rect x="25" y="13.500" width="50" height="36" rx="10" fill="#1a1c2e"/>${id ? sign(id, 37, 18.5, 26, ink) : '<circle cx="41" cy="28" r="3.400" fill="#ffd98a"/><circle cx="59" cy="28" r="3.400" fill="#ffd98a"/><path d="M41 37q9 7 18 0" fill="none" stroke="#ffd98a" stroke-width="3.200" stroke-linecap="round"/>'}
  <path d="M13 9Q10-10 44-12q42-2 44 16-2 8-14 7-30-6-52 1-8 3-9-3z" fill="#2b2233"/><path class="nb__f" d="M76-4q22-2 26-18-22-4-32 14z" fill="#f7f1e6"/><path d="M76-4q12-6 22-15" stroke="#cbbfa8" stroke-width="1.600" fill="none"/></svg>`;
/** A gold frame on the wall. */
const frame = (x, y, w, h, inner, cls = '') => `<g class="fr ${cls}"><path d="M${x + w / 2 - 16} ${y}L${x + w / 2} ${y - 22} ${x + w / 2 + 16} ${y}" fill="none" stroke="#5b4633" stroke-width="3"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="#d9a441"/><rect x="${x + 5}" y="${y + 5}" width="${w - 10}" height="${h - 10}" rx="3" fill="#f0c766"/><rect x="${x + 13}" y="${y + 13}" width="${w - 26}" height="${h - 26}" fill="#5d4a38"/>${each([[x + 4, y + 4], [x + w - 4, y + 4], [x + 4, y + h - 4], [x + w - 4, y + h - 4]], ([a, b]) => `<circle cx="${a}" cy="${b}" r="8" fill="#d9a441"/>`)}${inner}</g>`;
const bust = (id, coat, ink, x, y, w, h) => frame(x, y, w, h, put(noble(id, coat, ink), x + 13, y + h - 13 - ((w - 26) * 130) / 120, w - 26));
const ladder = (x, y, h) => `<path d="M${x - 26} ${y}L${x - 16} ${y - h}M${x + 26} ${y}L${x + 16} ${y - h}" stroke="#b27c4d" stroke-width="8" stroke-linecap="round"/>${each([0.16, 0.38, 0.6, 0.82], (k) => `<path d="M${x - 25 + 10 * k} ${y - h * k}H${x + 25 - 10 * k}" stroke="#d3a06c" stroke-width="7" stroke-linecap="round"/>`)}`;

const ROOMS = [['kitchen', 700, 'Kitchen', '#f3c766'], ['music', 860, 'Music', '#e9a08c'], ['shop', 1020, 'Workshop', '#a9c4b0'], ['hana', 1210, 'Hana', '#f4b8c4']];
const INSIDE = {
  kitchen: `${put(robot('codex', { arm: '<path d="M83 95V58" stroke="#8a5a34" stroke-width="5" stroke-linecap="round"/>' }), 18, 118, 84)}<path d="M62 206h54v26q0 8-8 8H70q-8 0-8-8z" fill="#c8452f"/><path d="M58 204h62v7H58z" fill="#8f2f22"/><path class="puff" d="M78 196q-8-12 0-22t0-22M98 196q-8-12 0-22t0-22" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/>`,
  music: `${put(robot('antigravity'), 14, 122, 84)}<path d="M60 178h34l22-14v40l-22-14H60z" fill="#ffd66b" stroke="#c8963c" stroke-width="2.400"/><g class="notes" fill="#4a2a52"><path d="M92 140a7 5.500 0 1 1-7-6V108l18 5v8l-13-4v23z"/><circle cx="34" cy="104" r="6"/><path d="M38 104V82" stroke="#4a2a52" stroke-width="3.400"/></g>`,
  shop: `<path d="M10 40h100v8H10zM18 26h10v14H18zM36 18h8v22h-8zM56 24h22v16H56z" fill="#6b5a4c"/>${put(robot('opencode', { arm: '<path d="M83 95 98 70" stroke="#8a5a34" stroke-width="5" stroke-linecap="round"/><path d="M92 68l10-12 5 10-7 8z" fill="#f7f1e6"/>' }), 20, 126, 84)}`,
  hana: '<rect x="12" y="150" width="98" height="16" rx="6" fill="#fff"/><path d="M8 166h104v52H8z" fill="#d9708f"/><path d="M8 170q20 14 36 2t38 8 30-6v44H8z" fill="#f59ab5"/><path d="M14 218v18M106 218v18" stroke="#7a5236" stroke-width="8"/><rect x="66" y="142" width="36" height="16" rx="7" fill="#fbeef2" transform="rotate(14 84 150)"/><path d="M26 60h46v46H26z" fill="#bfe3f0" stroke="#fff" stroke-width="6"/>',
};
const door = ([id, x, name, c]) => `<g class="dr dr--${id}" transform="translate(${x} 400)"><rect x="-14" y="-14" width="148" height="256" fill="#fffaf0"/><rect width="120" height="240" fill="${c}"/><svg x="0" y="0" width="120" height="240" viewBox="0 0 120 240">${INSIDE[id]}</svg><g class="dr__leaf"><rect width="120" height="240" fill="var(--door)"/><path d="M14 16h40v84H14zM66 16h40v84H66zM14 118h40v104H14zM66 118h40v104H66z" fill="none" stroke="#000" stroke-width="3" opacity=".16"/><circle cx="108" cy="128" r="6" fill="#f0c766"/></g><rect x="14" y="-44" width="92" height="25" rx="5" fill="#fffaf0"/><text x="60" y="-26" text-anchor="middle">${name}</text></g>`;
const post = (x) => `<path d="M${x} 654v-66" stroke="#d9a441" stroke-width="6"/><circle cx="${x}" cy="584" r="7" fill="#f0c766"/><path d="M${x - 14} 656q14-10 28 0z" fill="#b98630"/>`;
const rope = ([id, x]) => `<g class="ro ro--${id}">${post(x - 12)}${post(x + 132)}<path class="ro__on" d="M${x - 12} 596Q${x + 60} 660 ${x + 132} 596" fill="none" stroke="#8f2447" stroke-width="10" stroke-linecap="round"/><path class="ro__off" d="M${x - 12} 596q-10 30 2 58" fill="none" stroke="#8f2447" stroke-width="10" stroke-linecap="round"/></g>`;

/** Black and white tiles that run towards one point behind the wall. */
const floor = () => { const ys = [640, 668, 708, 766, 850, 980, 1500], at = (n, y) => (700 + (n * 92 * (y - 300)) / 340).toFixed(0); let d = ''; for (let r = 0; r < 6; r++) for (let n = -21; n < 22; n += 2) { const m = n + (r % 2); d += `M${at(m, ys[r])} ${ys[r]}H${at(m + 1, ys[r])}L${at(m + 1, ys[r + 1])} ${ys[r + 1]}H${at(m, ys[r + 1])}z`; } return d; };
const FRUIT = [['#d8574b', 0, 0], ['#e8963c', 20, 3], ['#9dbb5a', -18, 3], ['#c8402f', 10, -14], ['#e8b23c', -8, -14]];
const window_ = (x) => `<rect x="${x}" y="190" width="150" height="330" rx="75" fill="#fffaf0"/><rect class="pane" x="${x + 12}" y="202" width="126" height="306" rx="63"/><path d="M${x + 75} 196v318M${x + 6} 300h138M${x + 6} 404h138" stroke="#fffaf0" stroke-width="8"/>`;
const sconce = (x) => `<path d="M${x} 372q0 22 18 22" fill="none" stroke="#d9a441" stroke-width="6" stroke-linecap="round"/><path d="M${x + 12} 392h12v-26h-12z" fill="#fffaf0"/><path class="flame" d="M${x + 18} 364q-8-8 0-20 8 12 0 20z"/><circle class="sc" cx="${x + 18}" cy="360" r="120" fill="url(#hl-glow)"/>`;

const world = `<defs><pattern id="hl-paper" width="68" height="92" patternUnits="userSpaceOnUse"><path d="M34 8q14 14 0 30-14-16 0-30zM34 38q20-4 22 14-16 4-22-14zM34 38q-20-4-22 14 16 4 22-14zM0 54q14 14 0 30-14-16 0-30zM68 54q14 14 0 30-14-16 0-30z" fill="var(--pat)"/></pattern><radialGradient id="hl-glow"><stop offset="0" stop-color="#ffd98a" stop-opacity=".6"/><stop offset="1" stop-color="#ffd98a" stop-opacity="0"/></radialGradient><clipPath id="hl-in"><path d="M313 249h154v224H313z"/></clipPath></defs>
  <rect x="-3000" y="-1200" width="9000" height="1850" fill="var(--wall)"/><rect x="-1500" y="130" width="4600" height="410" fill="url(#hl-paper)"/><path d="M-3000-1200h9000V104h-9000z" fill="var(--ceil)"/><path d="M-3000 100h9000v14h-9000zM-3000 122h9000v9h-9000z" fill="#fffaf0"/>
  <path d="M-3000 528h9000v114h-9000z" fill="var(--wain)"/><path d="M-3000 522h9000v10h-9000zM-3000 628h9000v14h-9000z" fill="#fffaf0"/><path d="${each([-560, -400, -240, -80, 80, 240, 400, 560, 1370, 1530, 1690, 1850], (x) => `M${x + 8} 548h136v64H${x + 8}z`)}" fill="none" stroke="#000" stroke-width="3" opacity=".1"/>
  ${window_(-300)}${window_(1530)}
  <path d="M-3000 640h9000v2000h-9000z" fill="var(--tile)"/><path d="${floor()}" fill="var(--tile2)"/>
  ${bust('', '#c69a63', '', -70, 300, 116, 138)}${bust('openai', '#23a47f', '#fff', 122, 296, 126, 148)}${bust('grok', '#cfc8ba', '#fff', 536, 318, 112, 132)}${bust('cursor', '#6377ea', '#fff', 1384, 300, 118, 140)}
  <g><path d="M540 214h104v76H540z" fill="#d9a441"/><path d="M549 223h86v58h-86z" fill="#e9dcc3"/><g transform="translate(592 256)">${each(FRUIT, ([c, x, y], i) => `<circle class="fruit fruit--${i}" cx="${x}" cy="${y}" r="10" fill="${c}"/>`)}<path d="M-32 6h64q-6 16-32 16T-32 6z" fill="#3f6b8a"/></g></g>
  ${frame(300, 236, 180, 250, `<g clip-path="url(#hl-in)"><path d="M313 249h154v224H313z" fill="#6d5842"/><path d="M313 430q80-50 154-10v53H313z" fill="#54432f"/><g class="hang">${put(noble('claude', '#e5794e', '#f09a72'), 317, 318, 146)}</g><g class="out"><path d="M356 330h68v40h-68z" fill="#fffaf0" transform="rotate(-4 390 350)"/><text x="390" y="357" text-anchor="middle" transform="rotate(-4 390 350)">Out.</text></g></g>`, 'fr--main')}
  <g class="plate" transform="translate(0 48)"><rect x="278" y="496" width="224" height="84" rx="6" fill="#d9a441"/><rect x="283" y="501" width="214" height="74" rx="4" fill="#f0c766"/><g class="p-live" text-anchor="middle"><text x="390" y="521">May look and pass on</text><text x="390" y="537">messages. Asks first.</text><text x="390" y="553"><tspan class="p-3">3 rooms</tspan><tspan class="p-4">Every room</tspan> · until 11 January</text><text x="390" y="569">Last out: 4 min ago</text></g><g class="p-gone" text-anchor="middle"><text x="390" y="535">May do nothing now.</text><text x="390" y="555">Last out: today, 6 pm</text></g></g>
  ${each(ROOMS, door)}<g class="under">${each(ROOMS.slice(0, 3), ([, x], i) => `<path style="--i:${i}" d="M${x + 4} 634h112v8H${x + 4}z"/>`)}</g><g class="smoke">${each([0, 1, 2], (i) => `<circle style="--i:${i}" cx="${730 + i * 30}" cy="640" r="${20 + i * 4}"/>`)}</g><g class="bang"><path d="M860 396l-14-16M920 388v-20M982 396l14-16" stroke="#fff" stroke-width="5" stroke-linecap="round"/></g>
  ${sconce(262)}${sconce(664)}${sconce(1346)}
  <g class="lad lad--main">${ladder(390, 662, 172)}</g><g class="lads">${ladder(-12, 660, 218)}${ladder(185, 660, 212)}${ladder(592, 660, 206)}${ladder(1443, 660, 216)}</g>
  <g class="beams"><path d="M-300 220l900 420h360L-150 220z"/><path d="M-300 380l520 260h300L-150 380z"/></g>
  <g class="ropes">${each(ROOMS, rope)}</g>
  <g class="chair" transform="translate(1176 668)"><path d="M-26-46v-62M22-46v-62M-26-96h48M-26-78h48M-26-46h52M-24-46V0M22-46V0" stroke="var(--ch)" stroke-width="9" stroke-linecap="round" fill="none"/></g><g class="pots"><path d="M1108 676v-26h28v26zM1216 680v-26h28v26z" fill="#cfd5dd"/><ellipse cx="1122" cy="650" rx="14" ry="4.500" fill="#d8402f"/><ellipse cx="1230" cy="654" rx="14" ry="4.500" fill="#2f6fc0"/></g>
  <path class="seat" d="M640 672v-92q0-30 30-30h64q30 0 30 30v92z" fill="#e0a83e"/>
  <g class="hana">${put(person({ hair: 'bob', tint: 1, skin: 0, cloth: '#f2b63e' }, { full: true }), -42, -168, 84)}</g><g class="hana hana--sit">${put(person({ hair: 'bob', tint: 1, skin: 0, cloth: '#f2b63e' }), -42, -92, 84)}</g><path class="seat" d="M628 676v-58q0-14 14-14t14 14v26h92v-26q0-14 14-14t14 14v58z" fill="#c98f2c"/><g class="seat"><path d="M716 640h20v16q0 6-6 6h-8q-6 0-6-6z" fill="#fff"/></g>
  <g class="nob"><g class="nob__in">${put(noble('claude', '#e5794e', '#f09a72', 'l'), -56, -165, 112)}<g class="tray"><g transform="translate(0 -20)"><path d="M10-52h70v5H10z" fill="#dfe5ee"/><path d="M24-86h44v32H24z" fill="#fffaf0"/><path d="M30-76h32M30-68h32M30-61h20" stroke="#8a7f74" stroke-width="2.600"/></g></g></g></g>
  <g class="dangle"><path d="M366 480v44M412 480v44" stroke="#f3ecdf" stroke-width="15" stroke-linecap="round"/><path d="M352 540q0-12 15-12h8v12zM398 540q0-12 15-12h8v12z" fill="#2b2233"/><g class="slip"><path d="M348 544q0-18 18-18h10v18zM394 544q0-18 18-18h10v18z" fill="#f59ab5"/></g></g>
  <rect class="night" x="-3000" y="-1200" width="9000" height="3800"/>`;

const over = [
  say('q q--what', 640, 496, 'What are they doing in there?'), say('q q--legs', 390, 288, 'I’d go and look. No legs.'),
  say('q q--me', 186, 290, 'Is there a ladder for me?'),
  choice('mine', 1270, 344, 'room=open', 'Let the assistant into Hana’s own room, too', '<b>Hana’s room?</b><span><i class="mine__n">Stays shut</i><i class="mine__o">Go in</i></span>'),
  say('q q--rules', 560, 506, 'Knock. Look. Tell me.'), say('q q--two', 640, 490, 'Two are working. One needs you.'), say('q q--bed', 640, 446, 'And your bed isn’t made.'), say('q q--which', 1108, 348, 'Red or blue?'),
  `<div class="st-say q ask" data-xy="884 470"><b class="ask__t">To the workshop: “Blue, please.”</b><b class="ask__d">Told them.</b><button type="button" data-set="ok=1" aria-pressed="false" aria-label="Allow the message once"><span class="ask__y">Allow once</span></button></div>`,
  choice('back', 604, 470, 'back=1', 'Put the assistant back into its frame and take its access away', '<b class="back__a">Back into the frame</b><b class="back__b">Ladder up again</b>'),
  say('q q--tale', 390, 288, 'And now the chair is blue.'), say('q q--tom', 390, 288, 'Ladder tomorrow?'),
].join('');

export default {
  title: 'Your assistant talks.\nNow let it walk.',
  lede: 'Any assistant that speaks MCP can do this: ChatGPT, Claude, Grok Bot, Cursor or your own. Choose what it may use. Then it can tell you what your coding agents are doing and pass on your answers.',
  alt: 'The hall of a big old house. Portraits of assistants in ruffs hang on the wall, and it is noisy behind the doors of the kitchen, the music room and the workshop. One of the portraits would like to go and look, but it has no legs.',
  open: { focus: [170, 226, 690, 420], phone: [290, 216, 420, 460] },
  intro: { focus: [110, 206, 1050, 480], phone: [290, 216, 440, 460] },
  steps: [
    { at: '10 am', focus: [110, 210, 700, 480], phone: [110, 230, 540, 450], says: 'Hana has an answer to that. She puts a ladder under the frame.',
      shot: { crop: [1410, 540, 1090, 480] } },
    { at: '10:05 am', focus: [560, 290, 830, 410], phone: [840, 290, 540, 400], says: 'Not every room, though. In front of three doors she unhooks the rope. Her own stays shut, unless you see it differently.', caption: 'Three to choose from. Hana takes Limited.',
      shot: { id: 'cli-sdk/connect-a-read', size: [2880, 2080], crop: [930, 768, 1016, 544], alt: 'Connect Claude? Three choices: Read only, Full access and Limited. Approving permission requests is off: they wait for you.' } },
    { at: '10:10 am', focus: [500, 270, 870, 420], phone: [560, 290, 620, 400], says: 'It gets the rules of the house and goes round once. For the first time Hana knows what the noise is about.' },
    { at: '10:20 am', focus: [650, 290, 660, 400], phone: [760, 300, 480, 390], says: 'The workshop wants to know: red or blue? “Blue,” says Hana. Before it passes that on, it shows her the exact words.' },
    { at: '6 pm', focus: [110, 210, 700, 480], phone: [270, 220, 440, 460], says: 'Under the frame it says what it may do, until when, and when it was last out. One press, and it hangs there again.', caption: 'This one may only read.',
      shot: { id: 'cli-sdk/connect-phone-manage', size: [972, 942], crop: [6, 24, 960, 640], alt: 'Claude’s access on a phone: read-only actions, on every session and machine.' } },
  ],
  end: { at: '9 pm', focus: [90, 210, 740, 480], phone: [280, 220, 520, 470], title: 'Now somebody tells her what goes on in there.', text: 'Hana asks from her armchair. It knows which rooms it may enter, and it asks before it says something in her name. And there is a ladder for every frame.' },
  close: 'Who hangs on your wall?',
  world, over,
};
