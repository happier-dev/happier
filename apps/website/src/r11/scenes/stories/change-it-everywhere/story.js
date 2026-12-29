// One change, everywhere: a carnival dragon on an old viaduct. The hooks its 240 scales hang on are no longer made, so every scale gets a new one.
// Eight pieces with thirty scales each: a piece turns from grey to red in three goes, and all of them together are the picture of how far it is.
// Three things on it are not scales at all; what is said about the frying pan (data-pan) is seen, and heard, at night.
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const N = 8, W = 160, X = 470, COLS = 5, ROWS = 6;
/** Thirty scales of one piece, or every third of them: rows of half rounds that overlap like tiles. */
const scales = (third) => each([...Array(ROWS)], (_, k) => { const r = ROWS - 1 - k; return each([...Array(COLS)], (_, c) => ((r + c * 2) % 3 === third || third < 0 ? `M${c * 32 + (r % 2) * 8 - 4} ${r * 17}h32v10a16 15 0 0 1-32 0z` : '')); });
const defs = `<g id="dr-old"><path d="M-4-6H${W + 4}V112H-4z" fill="#5d6673"/><path d="${scales(-1)}" fill="#98a1ad" stroke="#737d8a" stroke-width="2.500"/></g>${['#ef5a3c', '#e8452f', '#f7b13c'].map((c, t) => `<path id="dr-new${t}" d="${scales(t)}" fill="${c}" stroke="#a82a1c" stroke-width="2.500"/>`).join('')}<path id="dr-fin" d="M-4-4Q14-46 34-50 34-22 48-4 60-46 84-50 82-22 98-4 112-46 136-50 134-20 ${W + 4}-4z" fill="#1f8a86"/><path id="dr-belly" d="M-4 108H${W + 4}v10Q${W / 2} 140-4 118z" fill="#f6e2b8"/>`;
const NEST = '<path d="M-26 0Q-22 22 0 22T26 0z" fill="#8a5f3c"/><path d="M-28-2l14 8M-8-3l12 9M12-3l16 7M-22 12l40-4" stroke="#b98a5c" stroke-width="4" stroke-linecap="round"/><circle cx="-7" cy="-8" r="11" fill="#5b8fd0"/><path d="M-18-9l-9 3 9 3z" fill="#f2b431"/><circle cx="-10" cy="-10" r="2.200" fill="#1d1a19"/><path d="M8-2q0-9 6-9t6 9z" fill="#fff"/>';
const PAINT = '<path d="M-20-16H20V6a20 18 0 0 1-40 0z" fill="#fffaf0"/><circle cx="6" cy="-4" r="7" fill="#f2b431"/><path d="M6-15v-1M17-4h1M-3-12l-1-1M15-12l1-1" stroke="#f2b431" stroke-width="3" stroke-linecap="round"/><path d="M-14 10q6-9 12 0t12 0" fill="none" stroke="#3f8fd0" stroke-width="4" stroke-linecap="round"/><path d="M-12-6v8M-16-2h8" stroke="#e23c7f" stroke-width="4" stroke-linecap="round"/>';
const PAN = '<path d="M18 8l30 20" stroke="#2a2d33" stroke-width="9" stroke-linecap="round"/><circle r="25" fill="#2a2d33"/><circle r="18" fill="#4a4f59"/><path d="M-9-6q8-8 16-4" fill="none" stroke="#a9b0bb" stroke-width="4" stroke-linecap="round"/>';
const ODD = { 2: ['nest', 78, 18, NEST], 4: ['paint', 84, 44, PAINT], 6: ['pan', 74, 48, PAN] };
/** One piece of the body, its upper left corner at 0,0, on a stick that somebody carries. */
const piece = (i) => `<g class="pc pc--${i}" style="--i:${i}"><g transform="translate(${X + i * W} 424)"><path class="stick" d="M${W / 2} 118v52" stroke="#c98f52" stroke-width="9"/><use href="#dr-fin"/><use href="#dr-belly"/><use href="#dr-old"/>${[0, 1, 2].map((t) => `<use href="#dr-new${t}" class="nw nw--${t}"/>`).join('')}${i ? '' : '<path class="one" d="M72 34h32v12a16 16 0 0 1-32 0z" fill="#ef5a3c" stroke="#a82a1c" stroke-width="2.500"/>'}${ODD[i] ? `<g class="odd odd--${ODD[i][0]}" transform="translate(${ODD[i][1]} ${ODD[i][2]})">${ODD[i][3]}</g>` : ''}</g></g>`;
const head = `<g class="pc pc--h" style="--i:-1"><g transform="translate(472 424)"><path class="stick" d="M-70 100v70" stroke="#c98f52" stroke-width="9"/><path d="M4-10Q-40-60-96-46-120-44-138-14L-196 14q-24 14-14 40 10 20 44 20l60-6Q-60 108 4 112z" fill="#1f8a86"/><path class="jaw" d="M-200 62Q-150 92-96 74L-70 100q-60 26-112 0-20-12-18-38z" fill="#17706d"/><path d="M-196 60l8 14 9-13 9 14 9-14 9 13 9-14 9 12" fill="#fff"/><path d="M-60-50q-6-46 26-66-2 30 16 62zM-20-42q8-42 44-52-10 28-4 58z" fill="#f7b13c"/><circle cx="-92" cy="-6" r="22" fill="#fff"/><circle class="eye" cx="-98" cy="-3" r="10" fill="#1d1a19"/><path d="M-120-32q22-14 48-2" fill="none" stroke="#f7b13c" stroke-width="9" stroke-linecap="round"/><circle cx="-194" cy="26" r="5" fill="#0f4a48"/><path d="M-204 34q-40 4-52 40M-190 40q-30 18-28 54" fill="none" stroke="#f7b13c" stroke-width="6" stroke-linecap="round"/><path d="M-40 0q30 14 44 50M-30 40q20 12 34 40" fill="none" stroke="#17706d" stroke-width="7" stroke-linecap="round"/></g></g>`;
const tail = `<g class="pc pc--t" style="--i:${N}"><g transform="translate(${X + N * W} 424)"><path d="M-4-6Q70 0 120 50 150 78 196 70 150 104 96 90 60 110-4 118z" fill="#1f8a86"/><path d="M190 72q26-34 52-30-18 16-12 28 14 6 10 24-26-2-50-22z" fill="#f7b13c"/></g></g>`;

const hut = (x, c, name) => `<g class="hut hut--${name}" transform="translate(${x} 560)"><path d="M-62 0v-196h124V0z" fill="${c}"/><path d="M-78-190 0-252l78 62z" fill="#4b3f52"/><path class="hut__w" d="M-34-172h68v52h-68z"/><path d="M0-172v52M-34-146h68" stroke="#fffaf0" stroke-width="5"/><path d="M36-222v-40h20v56z" fill="#4b3f52"/></g>`;
const helper = (i, x, id) => `<g class="hp hp--${i}" style="--d:${(i * 0.18).toFixed(2)}s" transform="translate(${x} 0)"><g class="hp__in"><path d="M-22 566V440M22 566V440M-22 545h44M-22 515h44M-22 485h44M-22 455h44" stroke="#c98f52" stroke-width="6" stroke-linecap="round"/><use href="#dr-${id}" x="-44" y="378"/></g></g>`;
const tariq = { hair: 'swoop', tint: 1, skin: 2, cloth: '#3f7fb0', extra: 'beard' };
const treeRow = (y, n, s, at) => each([...Array(n)], (_, i) => `<circle cx="${at + i * 97 + ((i * 53) % 41)}" cy="${y + ((i * 31) % 26)}" r="${s + ((i * 17) % 14)}" fill="${['#c8743a', '#d9a03f', '#a85a3c', '#8c8f4a'][i % 4]}"/>`);
const arches = `<pattern id="dr-arch" width="320" height="620" patternUnits="userSpaceOnUse" x="0" y="560"><path d="M0 0H320V620H286V250Q286 90 160 90T34 250V620H0z" fill="var(--stone)"/><path d="M34 250Q34 90 160 90T286 250" fill="none" stroke="var(--stone-2)" stroke-width="14"/><path d="M0 40H320" stroke="var(--stone-2)" stroke-width="5"/></pattern>`;

const world = `<defs>${defs}${arches}<linearGradient id="dr-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><linearGradient id="dr-fog" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".62"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><radialGradient id="dr-glow"><stop offset="0" stop-color="#ffdf9a" stop-opacity=".9"/><stop offset="1" stop-color="#ffdf9a" stop-opacity="0"/></radialGradient>
    ${['claude', 'codex', 'antigravity', 'opencode'].map((id) => `<g id="dr-${id}">${robot(id).replace('<svg ', '<svg width="88" height="114" ')}</g>`).join('')}</defs>
  <rect x="-3000" y="-1200" width="9000" height="2700" fill="url(#dr-sky)"/><g class="stars">${each([...Array(40)], (_, i) => `<circle cx="${(i * 397) % 2900 - 300}" cy="${(i * 211) % 560 - 240}" r="${1.8 + (i % 3) * 0.8}"/>`)}</g><circle class="sun" r="52"/>
  <path class="m-1" d="M-3000 1400V620l700-220 500 160 620-300 560 260 480-190 640 280 560-330 620 300 700-240 900 260 1720-160v960z"/><path class="m-2" d="M-3000 1400V800l800-160 700 120 800-210 700 190 760-170 700 180 900-200 1200 190 1440-80v740z"/>
  <path class="land" d="M-3000 1010Q-600 930 900 1010T6000 980V2400H-3000z"/>${treeRow(992, 46, 22, -1000)}<path class="water" d="M-3000 1120Q400 1080 1400 1130T6000 1110v70Q3000 1150 1400 1196T-3000 1180z"/>${each([[380, '#d9c3a8'], [470, '#c98a74'], [1500, '#d8b98a'], [1590, '#b8a9b8'], [1690, '#d9c3a8']], ([x, c], i) => `<path d="M${x} 1096v-44h64v44z" fill="${c}"/><path d="M${x - 8} 1054l40-30 40 30z" fill="#6b4650"/><path class="lit" d="M${x + 12} ${1064 + (i % 2) * 4}h14v14h-14zM${x + 38} 1066h14v14h-14z"/>`)}
  <rect class="fog" x="-3000" y="720" width="9000" height="360" fill="url(#dr-fog)"/>
  <g class="huts">${hut(760, '#d9c3a8', 'a')}${hut(1130, '#c98a74', 'b')}${hut(1480, '#9fb0b8', 'c')}<text class="zz" x="1552" y="300">z z z</text></g>
  <rect x="-3000" y="560" width="9000" height="620" fill="url(#dr-arch)"/><path d="M-3000 548H6000v30H-3000z" fill="var(--stone-2)"/>
  ${tail}${each([...Array(N)], (_, i) => piece(N - 1 - i))}${head}
  <g class="drop">${each([[690, 0], [1010, 0.5], [1330, 0.25]], ([x, d]) => `<path class="fall" style="--d:${d}s" d="M${x} 520h32v10a16 15 0 0 1-32 0z" fill="#98a1ad" stroke="#737d8a" stroke-width="2.500"/>`)}</g>
  <g class="tags">${each([...Array(N)], (_, i) => `<g class="tag" style="--i:${i}"><path d="M${X + i * W + 46} 456h68v34h-68z" fill="#fffaf0"/><text x="${X + i * W + 80}" y="480" text-anchor="middle">30</text></g>`)}</g>
  ${each([[620, 'codex'], [760, 'claude'], [900, 'opencode'], [1080, 'codex'], [1240, 'antigravity'], [1420, 'claude'], [1590, 'codex']], ([x, id], i) => helper(i, x, id))}
  <g class="carry">${each([['claude', 400], ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => [['codex', 'antigravity', 'opencode', 'claude'][i % 4], X + i * W + W / 2])], ([id, x], i) => `<g class="cr" style="--i:${i - 1}"><use href="#dr-${id}" x="${x - 44}" y="448"/></g>`)}</g>
  <g class="plate"><path d="M286 562v-60h170v60z" fill="#8a5f3c"/><path d="M270 494h202v14H270z" fill="#c98f52"/>${[[312, NEST], [372, PAINT], [428, PAN]].map(([x, d]) => `<g transform="translate(${x} 470) scale(.92)">${d}</g>`).join('')}</g>
  <g class="who first">${put(robot('codex', { arm: '<path d="M83 95l8-20" stroke="#c9d1da" stroke-width="5" stroke-linecap="round"/><path d="M91 75q10-4 8-12" fill="none" stroke="#c9d1da" stroke-width="5" stroke-linecap="round"/>' }), -44, -114, 88)}</g><g class="who tar">${put(person(tariq, { full: true, arm: 'up' }), -44, -176, 88)}</g>
  <g class="bench"><path d="M-130 20H170v16H-130zM-110 36v44M150 36v44" fill="#8a5f3c" stroke="#8a5f3c" stroke-width="12"/><g transform="translate(-86 -150)">${put(person(tariq, { arm: 'down' }), 0, 0, 160)}</g><path d="M60 6l46-34 14 36z" fill="#f0d9a8"/><path d="M58 6h64v10H58z" fill="#7fae5a"/><path d="M58 14h64v8H58z" fill="#f0d9a8"/></g>
  <path class="night" d="M-3000-1200H6000V2400H-3000z"/><g class="lamps">${each([...Array(9)], (_, i) => `<circle cx="${250 + i * 210}" cy="600" r="72" fill="url(#dr-glow)"/><path d="M${250 + i * 210} 556v18" stroke="#2a2433" stroke-width="4"/><path d="M${236 + i * 210} 574h28l-4 34h-20z" fill="#ffd977"/>`)}</g>
  <g class="bits">${each([...Array(26)], (_, i) => `<path d="M${280 + ((i * 197) % 1560)} ${200 + ((i * 83) % 230)}l12 5-5 12-12-5z" fill="${['#f7b13c', '#5b8fd0', '#ef5a3c', '#fff'][i % 4]}"/>`)}</g>`;

const over = [
  say('q q--again', 236, 366, 'Not again.'), say('q q--hook', 236, 366, 'Nobody makes these hooks any more.'),
  say('q q--count', 236, 366, 'All of them.'), say('q q--240', 1180, 392, 'That’s 240.'),
  say('q q--shake', 200, 366, 'Now shake it.'), say('q q--holds', 566, 398, 'It holds. The others can come.'),
  say('q q--three', 200, 366, 'What are these?'),
  choice('note', 440, 662, 'pan=keep', 'The frying pan stays', '<b>One is a frying pan.</b><span><i class="note__y">A real scale</i><i class="note__n">It stays</i></span>'),
  say('q q--belly', 620, 282, 'Belly first? B comes before H.'), say('q q--head', 200, 366, 'Head first.'),
  say('q q--dong', 1510, 280, 'Dong.'), say('q q--all', 200, 366, 'Not one fell off.'),
].join('');

export default {
  title: 'Say it once.\nChange it 240 times.',
  lede: 'An old library has to go, and your app uses it everywhere. One place goes first, the others follow side by side, somebody else checks each of them, and you look at the three that don’t fit.',
  alt: 'A carnival dragon lies along an old viaduct in the autumn mist. Its 240 scales get new hooks: one goes first, then helpers work all along it, three things on it turn out not to be scales, and at night it dances without losing one.',
  open: { focus: [150, 300, 900, 300], phone: [190, 300, 560, 330] },
  intro: { focus: [120, 220, 1300, 480], phone: [190, 300, 560, 330] },
  steps: [
    { at: '8 am', focus: [140, 220, 1760, 480], phone: [150, 290, 800, 420], says: 'The hooks its scales hang on are no longer made. Tariq says it once, and somebody walks along the whole dragon and counts.' },
    { at: '9 am', focus: [130, 290, 720, 370], phone: [150, 310, 560, 370], says: 'One scale gets a new hook. Then they shake the dragon. Old ones fall off left and right, the new one doesn’t.' },
    { at: '10 am', focus: [420, 240, 1420, 440], phone: [560, 250, 760, 420], says: 'Helpers all along it, from every workshop where a light is on. One is still asleep, and nobody knocks there.' },
    { at: 'Noon', focus: [100, 150, 1820, 1180], phone: [380, 320, 1240, 1020], says: 'Tariq sits down in the valley with a sandwich. From here he sees all of it at once: red is done, grey isn’t.' },
    { at: '3 pm', focus: [130, 290, 720, 430], phone: [150, 310, 560, 440], says: 'Two hundred and thirty-seven were scales. The other three come to him, together, on one table. One of them has a tenant.' },
    { at: '5 pm', focus: [140, 210, 1760, 480], phone: [150, 230, 800, 440], says: 'It gets up piece by piece, and he looks at each one. Head first, not in the order of the alphabet.' },
  ],
  end: { at: '9 pm', focus: [140, 130, 1760, 620], phone: [240, 230, 760, 440], title: 'Two hundred and forty, and none was forgotten.', text: 'He said it once and decided three times. Each place was changed, and looked at by somebody who hadn’t changed it.' },
  close: 'What’s hanging on an old hook?',
  world, over,
};
