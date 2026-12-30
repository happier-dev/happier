// Make it faster: Marek's small theatre for children, cut open. He plays the grandmother and the wolf, and the change takes three minutes and twenty
// seconds; so long Little Red Riding Hood has to pick flowers, and the heap is as high as she is. What has to stay on the wolf is the visitor's
// choice (data-ears, data-teeth, data-tail = off on the stage): at night the try that leaves it off counts then, and on Saturday the wolf comes out
// without it. The heap of flowers is the measurement: a long wait, a large heap.
import { person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const range = (n, draw) => each([...Array(n).keys()], draw);
const MAREK = { hair: 'short', tint: 0, skin: 0, cloth: '#8b93a6', extra: 'beard' };
const JUNA = { hair: 'bob', tint: 3, skin: 4, cloth: '#c8352f' };

/** A figure with room around it for ears and a tail: `behind` and `front` are drawn in its own 120 by 240. */
const dressed = (svg, behind, front) => svg.replace(/viewBox="[^"]+"/, 'viewBox="-46 -24 212 268"').replace('aria-hidden="true">', `aria-hidden="true">${behind}`).replace('</svg>', `${front}</svg>`);
const at = (svg, x, y, w, cls = '') => put(svg, x - w / 2, y - (w * 260) / 212, w, cls);

/* The wolf: a suit with a hood, and the face looks out from between its teeth. */
const FUR = '#7b8396', DARK = '#565d70';
const TAIL = `<g class="w-tail"><path d="M32 150q-34 6-44-14-12-24 6-40 2 20 18 26 14 6 26 2z" fill="${DARK}"/><path d="M-6 96q-14 14-9 30 4-6 11-9-3-9-2-21z" fill="#e9e4da"/></g>`;
const HEAD = `<path d="M23 66c-6-50 80-50 74 0 1 20-10 34-24 38H47C33 100 22 86 23 66z" fill="${FUR}"/>`;
const HOOD = (y = 0) => `<g transform="translate(0 ${y})"><g class="w-ears"><path d="M30 26 22-14 52 8zM90 26l8-40-30 22z" fill="${FUR}"/><path d="M31 14 27-4l15 11zM89 14l4-18-15 11z" fill="#e6a7a0"/></g><path d="M26 42c-2-40 70-40 68 0-8 5-20 6-34 6s-26-1-34-6z" fill="${FUR}"/><ellipse cx="60" cy="33" rx="23" ry="11" fill="#c9ccd6"/><ellipse cx="60" cy="25" rx="8" ry="5.500" fill="#1f1c22"/><circle cx="42" cy="17" r="5" fill="#ffd34d"/><circle cx="78" cy="17" r="5" fill="#ffd34d"/><circle cx="43" cy="18" r="2.200" fill="#1f1c22"/><circle cx="77" cy="18" r="2.200" fill="#1f1c22"/><path class="w-teeth" d="M36 41h48l-4 9-4-7-4 9-4-8-4 9-4-9-4 9-4-8-4 8-4-7-4 7z" fill="#fff"/></g>`;
const PAWS = `<path d="M36 238c0-14 28-14 28 0zM57 238c0-14 28-14 28 0z" fill="${DARK}"/>`;
const wolf = (arm) => dressed(person({ ...MAREK, cloth: FUR }, { full: true, arm }).replace('stroke="#2c3242"', `stroke="${FUR}"`), TAIL + HEAD, HOOD() + PAWS + '<path d="M42 100q18 12 36 0v44q-18 14-36 0z" fill="#c9ccd6"/>');
/* The grandmother: a long nightgown, a cap with a bobble, and Marek's beard. */
const GOWN = '<path d="M30 92q30-14 60 0l16 128q-46 12-92 0z" fill="#fbf6ee"/><path d="M60 92v124" stroke="#e2d8cb" stroke-width="2.500"/><path d="M60 108v.1M60 126v.1M60 144v.1M60 162v.1M60 180v.1M60 198v.1" stroke="#c98a94" stroke-width="7" stroke-linecap="round"/><path d="M16 206q44 12 88 0l2 14q-46 12-92 0z" fill="#e9b7bd"/>';
const CAP = '<path d="M34 46c-6-44 58-44 52 0-14-6-38-6-52 0z" fill="#fbf6ee"/><path d="M33 47c18-8 36-8 54 0" fill="none" stroke="#e9b7bd" stroke-width="7" stroke-linecap="round"/><path d="M78 14q26-6 26 20" fill="none" stroke="#fbf6ee" stroke-width="11" stroke-linecap="round"/><circle cx="104" cy="38" r="8" fill="#e9b7bd"/>';
/** In the middle of it: the cap still on, one foot in a paw, the other in the air, and the tail in the hand. */
const HALF = dressed(person({ ...MAREK, cloth: '#fbf6ee' }, { full: true, arm: 'up', hold: `<g transform="translate(150 74) rotate(24) scale(1.15)">${TAIL}</g>` }).replace(/<path d="M50 150v76M71 150v76"[^>]*><path d="M41 236[^>]*>/, `<path d="M50 140v84" stroke="#f3cfb3" stroke-width="16" stroke-linecap="round"/><path d="M42 236c0-10 20-10 20 0z" fill="#c98a94"/><path d="M72 146l40 26-10 46" fill="none" stroke="${FUR}" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/><path d="M84 236c-4-20 30-22 32-4z" fill="${DARK}"/>`), '', '<path d="M30 92q30-14 60 0l12 66q-42 14-84 0z" fill="#fbf6ee"/><path d="M60 92v68" stroke="#e2d8cb" stroke-width="2.500"/><path d="M60 108v.1M60 126v.1M60 144v.1" stroke="#c98a94" stroke-width="7" stroke-linecap="round"/><path d="M17 148q43 14 86 0l2 14q-45 14-90 0z" fill="#e9b7bd"/>' + CAP);

const HOODB = '<path d="M30 60c-10-56 70-56 60 0l10 44H20z" fill="#a92822"/>', HOODF = '<path d="M33 56c-6-46 60-46 54 0-3-22-14-30-27-30S36 34 33 56z" fill="#d8403a"/><path d="M44 88q16 12 32 0l6 60q-22 8-44 0z" fill="#fff6e6"/><path d="M56 88h8l3 8h-14z" fill="#a92822"/>';
const JUNA_ = dressed(person(JUNA, { full: true, arm: 'up' }), HOODB, HOODF);

/** One flower, its stem down to 0. */
const flower = (c, s = 1) => `<g transform="scale(${s})"><path d="M0 0v-24" stroke="#4d8a4f" stroke-width="3.400"/><path d="M0-9q8-1 10-8-8 0-10 8z" fill="#4d8a4f"/><g fill="${c}"><circle cx="-6" cy="-27" r="5.600"/><circle cx="6" cy="-27" r="5.600"/><circle cy="-34" r="5.600"/><circle cx="-4" cy="-21" r="5"/><circle cx="4" cy="-21" r="5"/></g><circle cy="-27" r="4" fill="#ffd34d"/></g>`;
const PETAL = ['#ff8fa3', '#fff6e6', '#f6b13d', '#b79cf0', '#ff6f61'];
/** The heap: 40 flowers in rows that get shorter; number i is the i-th she picks. */
const HEAP = []; for (let r = 0, left = 0; r < 8; r += 1) for (let i = 0; i < 9 - r; i += 1) HEAP.push([left + i * 21 + r * 10.5 - 84 + ((i * 7 + r * 5) % 6), -r * 15, ((i * 37 + r * 53) % 50) - 25]);
const heap = `<g class="heap" transform="translate(955 600)">${HEAP.map(([x, y, a], i) => `<g class="fl" style="--i:${i}" data-n="${i < 4 ? 's' : i < 14 ? 'm' : 'l'}"><g transform="translate(${x.toFixed(0)} ${y}) rotate(${a})"><use href="#mf-f${(i * 3) % 5}"/></g></g>`).reverse().join('')}</g>`;

/** A child in the hall, looking at the stage on the left; `y` is the bench. */
const SKIN = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636'], HAIRC = ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f', '#a63f2a'], TOP = ['#f2b632', '#3f9b74', '#5a78b8', '#e08a9c', '#8d6bd1', '#2f9aa8', '#e8804f'];
const kid = (n, x, y) => `<g class="kid" style="--i:${n}" transform="translate(${x} ${y})"><g class="kid__in"><path d="M-17 6v-30q0-14 17-14t17 14V6z" fill="${TOP[(n * 3) % 7]}"/><circle cy="-52" r="17" fill="${SKIN[(n * 5 + 1) % 4]}"/><path d="${n % 3 ? 'M-15-54q0-19 16-19t17 21q-3 8-6 12 0-14-9-16-8 4-18 2z' : 'M-14-54q-3-20 15-20 20 0 18 22l2 18h-10l1-14q-6-8-12-8-6 4-14 2z'}" fill="${HAIRC[(n * 7) % 5]}"/><path d="M-11-51v.1M-2-51v.1" stroke="#221d1b" stroke-width="4" stroke-linecap="round"/><path class="kid__m" d="M-11-42q5 3 9 0" fill="none" stroke="#221d1b" stroke-width="2.200" stroke-linecap="round"/><ellipse class="kid__o" cx="-6" cy="-42" rx="4" ry="5.500" fill="#6b2a2a"/></g></g>`;
const ROWS = [[1330, 616, 4], [1372, 550, 4], [1414, 484, 3]];
const hall = ROWS.map(([x, y, n], r) => `<path d="M${x - 40} ${y + 6}H1760V${y + (r ? 80 : 26)}H${x - 40}z" fill="${['#6d2f45', '#5e2840', '#52233a'][r]}"/>${range(n, (i) => kid(r * 4 + i + 1, x + i * 92, y))}<path d="M${x - 40} ${y}H1760v16H${x - 40}z" fill="#c98f52"/>`).reverse().join('');
const KNIT = { hair: 'bun', tint: 5, skin: 1, cloth: '#3f7f86', extra: 'glasses' };

const tree = (x, y, s, c = 'var(--leaf)') => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-8 0h16v-60H-8z" fill="#7a4d3c"/><circle cy="-104" r="56" fill="${c}"/><circle cx="-38" cy="-78" r="34" fill="${c}"/><circle cx="38" cy="-78" r="34" fill="${c}"/></g>`;
const curtain = (x, w, d) => `<path d="M${x} 176h${w}v424h-${w}z" fill="#b8322c"/><path d="${range(Math.floor(w / 22), (i) => `M${x + 11 + i * 22} 176v424`)}" stroke="#8f211f" stroke-width="7" opacity=".55"/>`;
const bulb = (x, y) => `<circle class="bulb" cx="${x}" cy="${y}" r="7"/>`;
/** The tailor's dummy on its wheels, in the wolf's suit. */
const DUMMY = `<g><path d="M0-6v-74M-26-6h52" stroke="#7a4d3c" stroke-width="7" stroke-linecap="round"/><circle cx="-26" cy="-4" r="6" fill="#2c2f45"/><circle cx="26" cy="-4" r="6" fill="#2c2f45"/><g transform="translate(-49 -196) scale(.82)">${TAIL}<path d="M30 92q30-16 60 0 10 40-8 74H38q-18-34-8-74z" fill="${FUR}"/><path d="M44 100q16 10 32 0v50q-16 10-32 0z" fill="#c9ccd6"/><ellipse cx="60" cy="62" rx="24" ry="28" fill="#d9b48c"/>${HOOD()}</g></g>`;
/** A child's scooter, left on the pavement. */
const scooter = (x, y, c, flip) => `<g transform="translate(${x} ${y}) scale(${flip ? -1 : 1} 1)"><path d="M-34 0h52l10-64" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M16-66h24" stroke="#2c2f45" stroke-width="7" stroke-linecap="round"/><circle cx="-36" cy="6" r="9" fill="#2c2f45"/><circle cx="20" cy="6" r="9" fill="#2c2f45"/><circle cx="-36" cy="6" r="3" fill="#fff"/><circle cx="20" cy="6" r="3" fill="#fff"/></g>`;
const TRIES = [['Two helpers', '2:10', 1], ['Velcro, no buttons', '1:20', 1], ['Something left off', '0:29', 0], ['Paws on already', '0:55', 1], ['All in one piece', '0:38', 1]];

const world = `<defs>${PETAL.map((c, i) => `<g id="mf-f${i}">${flower(c)}</g>`).join('')}<linearGradient id="mf-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="mf-spot"><stop offset="0" stop-color="#fff2c4" stop-opacity=".75"/><stop offset="1" stop-color="#fff2c4" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="1900" fill="url(#mf-sky)"/><circle class="sun" cx="1980" cy="250" r="54"/>
  <path d="M-3000 660V470h260v-70h180v110h240v-150h160v120h300v-90h220v80h260v-140h190v170h240v-80h1080v-40h1000v60h260v-120h200v90h280v-60h240v110h330v-150h260v130h900v230z" fill="var(--town)"/>
  ${tree(-120, 660, 1.2)}${tree(40, 664, 0.9)}${tree(1880, 662, 1.1)}${tree(2060, 664, 1.4)}<path d="M-3000 656H6000V2400H-3000z" fill="var(--street)"/><path d="M-3000 656H6000v12H-3000z" fill="#000" opacity=".12"/>
  <path d="${range(60, (i) => `M${i * 150 - 3000} 668l-40 120h-190l60 130`)}" fill="none" stroke="#000" stroke-width="3" opacity=".1"/><path d="M-3000 788H6000M-3000 918H6000" stroke="#000" stroke-width="3" opacity=".1"/>
  <path d="M104 660V150h1700v510z" fill="#e3b26a"/><path d="M84 130h1740v30H84z" fill="#b9793f"/><path d="M690 134 990 14l300 120z" fill="#e3b26a"/><path d="M664 136 990 4l326 132-14 16L990 26 678 152z" fill="#b9793f"/><circle cx="990" cy="90" r="30" fill="#fff6e6"/><path d="M976 88v.1M1004 88v.1M978 100q12 10 24 0" stroke="#8f211f" stroke-width="6" stroke-linecap="round" fill="none"/>
  <path d="M140 640V180h560v460z" fill="var(--room)"/><path d="M140 560h560v80H140z" fill="#000" opacity=".1"/><path d="M140 552h560v8H140z" fill="#fff" opacity=".35"/>
  <g><rect x="176" y="300" width="132" height="180" rx="10" fill="#8a5a3c"/><rect x="190" y="314" width="104" height="152" rx="4" fill="#cfe6ea"/><path d="M200 440l60-110M224 448l56-102" stroke="#fff" stroke-width="7" opacity=".6"/>${each([330, 372, 414, 456], (y) => bulb(183, y) + bulb(301, y))}${each([210, 242, 274], (x) => bulb(x, 307))}<path d="M160 500h176v12H160zM172 512v128M322 512v128" stroke="#8a5a3c" stroke-width="10" fill="#8a5a3c"/><path d="M196 500v-18h18v18zM224 500v-26h12v26zM290 500q-6-20 12-22 16 2 12 22z" fill="#e08a9c"/></g>
  <g class="rail"><path d="M356 640V356h180v284" fill="none" stroke="#6b4a3a" stroke-width="7"/>${each([['#d9a441', 380], ['#5a78b8', 420], ['#8d6bd1', 460], ['#3f9b74', 500]], ([c, x], i) => `<path d="M${x} 356v12M${x - 18} 384q18-22 36 0l6 ${120 + (i % 2) * 22}h-48z" fill="${c}" stroke="#6b4a3a" stroke-width="2"/>`)}</g>
  <g class="tries"><rect x="552" y="236" width="136" height="20" fill="none"/><rect x="320" y="206" width="250" height="138" rx="6" fill="#7a4d3c"/><rect x="328" y="214" width="234" height="122" fill="#24423a"/><g class="tr tr--now"><text x="340" y="234" class="ch">Today</text><text x="538" y="234" class="ch ch--n" text-anchor="end">3:20</text></g>${TRIES.map(([t, n, ok], i) => `<g class="tr tr--${i} ${ok ? '' : 'tr--off'}" style="--i:${i}"><text x="340" y="${253 + i * 18.5}" class="ch">${t}</text><text x="538" y="${253 + i * 18.5}" class="ch ch--n" text-anchor="end">${n}</text><path class="tr__y" d="M545 ${248 + i * 18.5}l4 4 7-9"/><path class="tr__x" d="M546 ${244 + i * 18.5}l9 9M555 ${244 + i * 18.5}l-9 9"/></g>`).join('')}</g>
  <path d="M724 600V176h516v424z" fill="#2f6f73"/><path d="M724 470q60-40 130-6t140-20 130 20 116-10v146H724z" fill="#24595a"/>${tree(1120, 596, 1.35, '#3f8f63')}${tree(1010, 590, 0.8, '#57a573')}<circle cx="1090" cy="250" r="26" fill="#ffe9a8"/>
  <g class="spot"><ellipse cx="1000" cy="470" rx="210" ry="190" fill="url(#mf-spot)"/></g>
  <path d="M796 600V400h136v200z" fill="#d99a62"/><path d="M776 412 864 330l88 82z" fill="#a8453c"/><rect x="826" y="470" width="66" height="130" fill="#3a2422"/><g class="door"><path d="M826 470h66v130h-66z" fill="#7a4d3c"/><circle cx="882" cy="538" r="4" fill="#ffd34d"/><text x="859" y="502" text-anchor="middle" class="tiny">Grandma</text></g>
  <g class="wolf wolf--out">${at(wolf('up'), 862, 602, 146)}</g>
  <path d="M700 600h540v44H700z" fill="#a86a3e"/><path d="M724 612h516M724 628h516" stroke="#8a5430" stroke-width="3"/>${heap}
  <g class="juna"><g class="juna__in">${at(JUNA_, 1112, 602, 142)}<g transform="translate(1148 494) rotate(14)">${flower('#ff8fa3')}</g></g></g>
  ${curtain(724, 58)}${curtain(1182, 58)}<path d="M724 170h516v40q-26 26-52 0-26 26-52 0-26 26-52 0-26 26-52 0-26 26-52 0-26 26-52 0-26 26-52 0-26 26-52 0-26 26-52 0-24 26-48 0z" fill="#d8403a"/><path d="M700 176h24v464h-24zM1240 176h24v470h-24z" fill="#8a5a3c"/>
  <g class="clock"><path d="M934 150v22M1030 150v22" stroke="#6b4a3a" stroke-width="5"/><rect x="908" y="160" width="148" height="58" rx="12" fill="#241f22"/>${each([['r0', '0:40'], ['r1', '1:20'], ['r2', '2:00'], ['r3', '2:40'], ['a', '3:20'], ['b', '0:38'], ['c', '0:29'], ['n0', '2:10'], ['n3', '0:55']], ([k, t]) => `<text class="ck ck--${k}" x="982" y="202" text-anchor="middle">${t}</text>`)}</g>
  <path d="M1264 176h516v470h-516z" fill="#7b3a52"/><path d="M1264 176h516v90h-516z" fill="#6a3048"/>${each([1360, 1500, 1640], (x) => `<path d="M${x} 236v24" stroke="#d9a441" stroke-width="5"/><circle class="bulb" cx="${x}" cy="270" r="12"/>`)}
  <g class="audience">${hall}<g class="granny">${put(person(KNIT), 1660, 378, 90)}<path d="M1672 470h64" stroke="#f1e2c0" stroke-width="5" stroke-linecap="round"/><path class="scarf" d="M1690 472h30v170h-30z" fill="#f2b632"/><path class="scarf" d="M1690 488h30M1690 516h30M1690 544h30M1690 572h30M1690 600h30M1690 628h30" stroke="#d8574b" stroke-width="9"/></g></g>
  <g class="bell"><path d="M1086 176v14" stroke="#6b4a3a" stroke-width="4"/><g class="bell__in"><path d="M1066 218q4-28 20-28t20 28z" fill="#ffd34d"/><circle cx="1086" cy="221" r="5" fill="#b9793f"/></g></g>
  <g class="marek marek--half"><g class="hop">${at(HALF, 430, 642, 152)}</g></g><g class="marek marek--gran">${at(dressed(person({ ...MAREK, cloth: '#fbf6ee' }, { full: true }), '', GOWN + CAP), 430, 642, 152)}</g><g class="marek marek--wolf">${at(wolf('down'), 430, 642, 152)}</g>
  <g class="show"><g transform="translate(610 642)">${DUMMY}</g></g>
  <g class="wheels">${scooter(1010, 770, '#d8574b')}${scooter(1120, 776, '#3f8fb0', 1)}${scooter(1230, 768, '#f2b632')}${scooter(1390, 780, '#5d9a5a', 1)}</g><g class="poster"><path d="M604 800l24-118h112l24 118" fill="none" stroke="#6b4a3a" stroke-width="9"/><rect x="622" y="676" width="124" height="104" rx="4" fill="#fff6e6"/><path d="M668 742c-7-34 39-34 32 0z" fill="#c8352f"/><circle cx="684" cy="734" r="10" fill="#e0a87e"/><text x="684" y="698" text-anchor="middle" class="post">Saturday</text><text x="684" y="768" text-anchor="middle" class="post">3:30 pm</text></g><g class="pig"><path d="M0 0q-4-20 18-20 16 0 20 8l12-2-10 12q-6 8-20 8z" fill="#7d8494"/><circle cx="6" cy="-22" r="8" fill="#6a7183"/><path d="M-2-22l-8 3 8 2z" fill="#f0a040"/><circle cx="4" cy="-23" r="1.600" fill="#1f1c22"/><path d="M14 6v9M22 5v9" stroke="#e08a6a" stroke-width="2.600"/></g>
  <g class="dk"><path d="M140 180h560v460H140z"/><path d="M724 176h516v424H724z"/><path d="M1264 176h516v470h-516z"/></g>
  <g class="run"><g transform="translate(0 642)">${DUMMY}</g>${put(robot('codex'), 26, 540, 78)}${put(robot('claude'), -108, 540, 78)}</g>
  <g class="timer">${put(robot('antigravity', { arm: '<circle cx="91" cy="82" r="12" fill="#fff" stroke="#2c2f45" stroke-width="4"/><path d="M91 82v-7M88 66h6" stroke="#2c2f45" stroke-width="3"/>' }), 0, 0, 78)}</g>`;

const pick = (k, t, y) => `<button type="button" data-set="${k}=off" aria-pressed="false" aria-label="Take ${t.toLowerCase()} off the list of what has to stay on"><i></i>${t}</button>`;
const over = [
  say('q q--where', 1420, 420, 'Where’s the wolf?'), say('q q--last', 1112, 444, 'That was the last flower.'), say('q q--one', 430, 460, 'One leg to go!'),
  say('q q--slow', 1590, 356, 'I counted. Three times.'), say('q q--good', 1112, 440, 'Under a minute would be nice.'),
  `<div class="st-say q pick" role="group" aria-label="What has to stay on the wolf" data-xy="560 440"><b>What has to stay on?</b><span>${pick('ears', 'The ears')}${pick('teeth', 'The teeth')}${pick('tail', 'The tail')}</span></div>`,
  say('q q--fast', 960, 452, 'Fastest one! Oh. No tail.'), say('q q--fastok', 960, 452, 'Fastest one! And nobody minds.'),
  say('q q--morning', 610, 440, 'Four of five helped.'), say('q q--five', 610, 440, 'All five helped.'),
  say('q q--again', 1592, 356, 'I wasn’t there last night. Go!'), say('q q--same', 960, 452, 'The same again. It holds.'),
  say('q q--ring', 1592, 356, 'Slower than a minute? I ring.'),
  say('q q--already', 1112, 444, 'Already?!'), say('q q--aah', 1460, 420, 'AAAAH!'), say('q q--notail', 1600, 470, 'Where’s his tail?'), say('q q--noears', 1440, 350, 'He can’t hear us!'), say('q q--noteeth', 1640, 350, 'He’s got no teeth!'),
].join('');

const STAGE = [330, 130, 1240, 680], HALL = [690, 130, 1080, 680];
export default {
  title: 'The wolf is late.\nLet’s make him faster.',
  lede: 'Say what’s slow and what has to stay. Your agents measure it, try one thing after another all night and keep only what helps. In the morning it’s fast, and nothing is missing.',
  alt: 'A small theatre for children, cut open. In the dressing room the grandmother is changing into the wolf and hops on one leg. On the stage Little Red Riding Hood has picked a heap of flowers as high as herself, and the children ask where the wolf is.',
  open: { focus: [330, 160, 1240, 490], phone: [760, 160, 520, 490] },
  intro: { focus: STAGE, phone: [330, 170, 940, 480] },
  steps: [
    { at: 'Friday, 4 pm', focus: HALL, phone: [760, 150, 760, 500], says: 'Marek knows it takes too long. How long? An agent sits down in the third row and counts: three minutes and twenty seconds, or thirty-odd flowers.' },
    { at: '6 pm', focus: [150, 170, 1130, 490], phone: [330, 190, 480, 460], says: 'He could be quick without half of it. So Marek hangs up what has to stay on. Take one off, if you like, and see what happens on Saturday.' },
    { at: 'All night', focus: [150, 150, 1130, 510], phone: [300, 170, 640, 480], says: 'Everybody has gone home. A dummy plays Marek, and they try one idea after the other against the clock. What helps stays, what doesn’t goes back.' },
    { at: 'Saturday, 7 am', focus: [150, 170, 900, 490], phone: [300, 180, 440, 470], says: 'Marek reads the board with his coffee. Every idea has its time beside it. The fastest one of all has a line of its own.' },
    { at: '10 am', focus: HALL, phone: [760, 150, 760, 500], says: 'Now the real Marek, the real stairs, and somebody at the clock who wasn’t there last night. Four flowers.' },
    { at: '3 pm', focus: HALL, phone: [760, 150, 760, 500], says: 'The doors are open. A bell hangs beside the clock, in case the suit shrinks in the wash one day.' },
  ],
  end: { at: 'Saturday, 4 pm', focus: [700, 150, 1080, 510], phone: [770, 120, 500, 530], title: 'The wolf is here. She’s only at flower four.', text: 'Marek has a number, a list of what helped and why, and a bell that keeps listening. The knitting in the last row won’t be finished this winter.' },
  close: 'What keeps your audience waiting?',
  world, over,
};
