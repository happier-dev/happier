// Let visitors decide: Amara runs boat trips through a cave full of glowworms, and her three colleagues want three different things. So a coin sends
// each boat left, where it stays quiet, or right, where everybody hums (or an agent in a bed sheet tells a ghost story). Who liked it rings the bell.
// The bats must stay asleep; when they wake up, a lever sends everybody the quiet way. Chosen on the stage: data-idea, data-stop. play.js pulls the
// lever for a reader who only reads.
import { person, put, robot, say, sign } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const AMARA = { hair: 'long', tint: 1, skin: 3, cloth: '#f2a33a' };
const BERND = { hair: 'bald', tint: 2, skin: 0, cloth: '#5b6f9c', extra: 'beard' }, JUNO = { hair: 'curls', tint: 4, skin: 4, cloth: '#c5507e' }, HIRO = { hair: 'short', tint: 1, skin: 5, cloth: '#3f8f7a', extra: 'glasses' };
const SMILE = /<path d="M54 66c3[^>]*>/, OPEN = '<ellipse class="la" cx="60" cy="69" rx="4.600" ry="5.600" fill="#3a1d22"/>';
/** A rowing boat with a lantern at its bow, two visitors and an agent at the oars. Its middle stands on 0,0; it goes to the right. */
const boat = (cls, c, riders, by, loud) => `<g class="bo ${cls}"><g class="bo__in">${by ? `<g transform="translate(-78 -92)">${put(robot(by), 0, 0, 52)}</g>` : ''}${riders.map((r, i) => { const s = person(r); return put(loud ? s.replace(SMILE, OPEN) : s, (by ? -30 : -80) + i * 46, -84, 58); }).join('')}
  <path d="M-96-28H96Q82 20 54 20H-54Q-82 20-96-28z" fill="${c}"/><path d="M-92-16H92" stroke="#fff" stroke-opacity=".45" stroke-width="4"/><path d="M-44-26l-34 50" stroke="#e0b887" stroke-width="6" stroke-linecap="round"/><path d="M88-28v-40" stroke="#6b4a3a" stroke-width="5"/><rect x="78" y="-92" width="20" height="24" rx="5" fill="#ffd97a"/><path d="M76-92q12-12 24 0z" fill="#6b4a3a"/></g></g>`;
const note = (x, y, s, i) => `<g class="no" style="--i:${i}"><g transform="translate(${x} ${y}) scale(${s})"><ellipse cx="0" cy="0" rx="9" ry="7" transform="rotate(-20)"/><path d="M8-2V-36q16 4 14 20" fill="none" stroke-width="4.500" stroke-linecap="round"/></g></g>`;
/** A bat at 0,0: asleep, hanging head down with its wings round itself, and awake. */
const bat = (x, y, i) => `<g class="ba ba--${i}" transform="translate(${x} ${y})"><g class="ba__z"><path d="M-6 0v8M6 0v8" stroke="#4a3551" stroke-width="3"/><path d="M0 6q20 6 15 34-4 14-15 14T-15 40Q-20 12 0 6z" fill="#6b4c74"/><path d="M0 10q-4 20 0 34M-14 20q10 8 12 24M14 20q-10 8-12 24" fill="none" stroke="#4a3551" stroke-width="2"/><circle cy="58" r="10" fill="#7d5a87"/><path d="M-8 64l-4 11 10-5zM8 64l4 11-10-5z" fill="#7d5a87"/><path d="M-6 57q2 3 4 0M2 57q2 3 4 0" fill="none" stroke="#221528" stroke-width="1.800"/></g>
  <g class="ba__f"><path d="M0 34Q-16 8-52 16q12 8 10 20 10-6 18 2 8-8 16 0zM0 34Q16 8 52 16q-12 8-10 20-10-6-18 2-8-8-16 0z" fill="#6b4c74"/><circle cy="34" r="13" fill="#7d5a87"/><path d="M-11 26l-3-13 11 7zM11 26l3-13-11 7z" fill="#7d5a87"/><circle cx="-5" cy="33" r="4.400" fill="#fff"/><circle cx="5" cy="33" r="4.400" fill="#fff"/><circle cx="-5" cy="33" r="2" fill="#221528"/><circle cx="5" cy="33" r="2" fill="#221528"/><path d="M-4 41q4-3 8 0" fill="none" stroke="#221528" stroke-width="2"/></g></g>`;
/** Glowworms on the ceiling of a cave: scattered, denser at the top. */
const chance = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
const worms = (cx, n, seed) => each([...Array(n)], (_, i) => { const a = Math.PI * (1.08 + chance(i + seed) * 0.84), r = 0.6 + chance(i * 3.7 + seed) * 0.36; return `<circle class="wo" style="--i:${i % 6}" cx="${(cx + Math.cos(a) * 262 * r).toFixed(0)}" cy="${(452 + Math.sin(a) * 286 * r).toFixed(0)}" r="${(2.400 + (i % 4)).toFixed(1)}"/>`; });
const stal = (x, y, h, w = 16) => `<path d="M${x - w} ${y}Q${x - 3} ${y + h * 0.4} ${x} ${y + h}Q${x + 3} ${y + h * 0.4} ${x + w} ${y}z"/>`;
const arch = (x) => `M${x} 700V430Q${x + 6} 300 ${x + 70} 222 ${x + 140} 158 ${x + 262} 160 ${x + 400} 158 ${x + 462} 230 ${x + 524} 310 ${x + 524} 430V700z`;
const bell = (x, cls) => `<g class="be ${cls}" transform="translate(${x} 470)"><path d="M0-190v90" stroke="#8a6a4a" stroke-width="5"/><g class="be__in"><path d="M-30 0q4-10 6-34Q-20-72 0-72T24-34q2 24 6 34z" fill="#f0b63f"/><path d="M-34 0h68" stroke="#c98a25" stroke-width="8" stroke-linecap="round"/><circle cy="10" r="8" fill="#c98a25"/><path d="M0 14v62" stroke="#e8d9c0" stroke-width="4"/><circle cy="80" r="6" fill="#c5507e"/></g></g>`;
const SHEET = `<g class="gh"><g class="gh__in"><path d="M0-136V-150" stroke="#2c2f45" stroke-width="4"/><circle cy="-154" r="6" fill="#e5794e"/><path d="M-50 20V-76Q-48-136 0-136T50-76V20l-17-14L16 20 0 6-16 20-33 6z" fill="#f4f1ff"/><rect x="-30" y="-108" width="60" height="42" rx="13" fill="#1a1c2e"/>${sign('claude', -14, -101, 28, '#f09a72')}<path d="M-42-40q-24-6-26-34M42-40q24-6 26-34" fill="none" stroke="#f4f1ff" stroke-width="20" stroke-linecap="round"/></g></g>`;
const plank = (x, cls, t, w = 168) => `<g class="pl ${cls}" transform="translate(${x} 0)"><path d="M${-w / 2 + 22} 130v180M${w / 2 - 22} 130v180" stroke="#a98763" stroke-width="4"/><rect x="${-w / 2}" y="302" width="${w}" height="48" rx="7" fill="#fff3da"/><text y="333" text-anchor="middle" class="sg">${t}</text></g>`;
const stand = (who, x, cls = '', o = {}) => put(person(who, { full: true, ...o }), x - 41, 632, 82, cls);

const world = `<defs><linearGradient id="gw-air" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="gw-lamp"><stop offset="0" stop-color="#ffd98a" stop-opacity=".55"/><stop offset="1" stop-color="#ffd98a" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1200" width="9000" height="4000" fill="var(--rock)"/><g fill="var(--rock-2)">${each([[-520, 200, 300], [-260, 520, 240], [-900, 460, 320], [-1500, 260, 400], [1560, 240, 300], [1820, 520, 280], [2300, 300, 420], [700, -90, 420], [180, -160, 300], [1240, -140, 330]], ([x, y, r]) => `<path d="M${x - r} ${y}q${r * 0.3}-${r * 0.5} ${r}-${r * 0.42}t${r} ${r * 0.44}q-${r * 0.4} ${r * 0.36}-${r} ${r * 0.3}t-${r}-${r * 0.32}z"/>`)}</g>
  <g class="far">${each([...Array(46)], (_, i) => `<circle cx="${-1500 + ((i * 397) % 4300)}" cy="${-120 + ((i * 211) % 420)}" r="${1.600 + (i % 3)}"/>`)}</g>
  <path d="${arch(106)}" fill="url(#gw-air)"/><path d="${arch(770)}" fill="url(#gw-air)"/><g fill="var(--rock)">${stal(230, 176, 70)}${stal(300, 158, 44, 12)}${stal(470, 166, 76, 18)}${stal(548, 214, 56, 14)}${stal(880, 196, 60)}${stal(1010, 158, 36, 12)}${stal(1140, 164, 64)}${stal(1226, 222, 58, 14)}</g>
  <g class="worms wa">${worms(368, 34, 0.13)}</g><g class="worms wb">${worms(1032, 34, 0.41)}</g>
  ${plank(368, 'pl--a', 'Quiet, please', 176)}${plank(1032, 'pl--sing', 'Hum along', 160)}${plank(1032, 'pl--tale', 'A ghost story', 176)}${plank(368, 'pl--sing2', 'Hum along', 160)}${plank(368, 'pl--tale2', 'A ghost story', 176)}
  ${bell(160, 'be--a')}${bell(1240, 'be--b')}
  <g class="bats">${each([[862, 250], [918, 204], [968, 178], [1098, 176], [1156, 206], [1206, 258]], ([x, y], i) => bat(x, y, i))}</g>
  <path d="M-3000 606H6000V2800H-3000z" fill="var(--water)"/><g class="shine">${each([[170, 634, 90], [330, 660, 150], [540, 640, 70], [860, 640, 80], [1010, 664, 160], [1180, 636, 90], [250, 712, 120], [1090, 716, 130]], ([x, y, w]) => `<path d="M${x} ${y}h${w}" stroke-width="5" stroke-linecap="round"/>`)}</g>
  <g class="notes">${note(930, 470, 1, 0)}${note(1010, 430, 1.300, 1)}${note(1090, 476, 0.9, 2)}${note(1160, 420, 1.100, 3)}</g><g class="notes notes--2">${note(300, 480, 1.200, 1)}${note(400, 440, 1, 2)}</g>
  ${boat('bo--a1', '#d9564a', [{ hair: 'bob', tint: 3, skin: 0, cloth: '#4f7fae' }, { hair: 'short', tint: 1, skin: 2, cloth: '#e0b04a' }], 'codex')}${boat('bo--a2', '#e0a030', [{ hair: 'long', tint: 0, skin: 5, cloth: '#7a6fb5' }, { hair: 'swoop', tint: 5, skin: 4, cloth: '#5d8f5a' }], 'antigravity')}${boat('bo--we', '#e0a030', [HIRO, JUNO, BERND], '', true)}
  ${SHEET}${boat('bo--b1', '#4c9a6a', [{ hair: 'bun', tint: 5, skin: 3, cloth: '#c9764f' }, { hair: 'curls', tint: 0, skin: 4, cloth: '#3e8d8d' }], 'claude', true)}${boat('bo--b2', '#8d6bd1', [{ hair: 'bald', tint: 5, skin: 2, cloth: '#b58a35', extra: 'glasses' }, { hair: 'bob', tint: 4, skin: 1, cloth: '#4f7fae' }], 'opencode', true)}
  <path d="M-3000 330Q-600 300-60 420 40 470 84 560 112 640 96 730T150 860Q160 960 120 1100L-3000 1400z" fill="var(--rock)"/><path d="M4400 330Q2000 300 1460 420 1360 470 1316 560 1288 640 1304 730T1250 860Q1240 960 1280 1100L4400 1400z" fill="var(--rock)"/>
  <path d="M606 700Q588 400 640 250 700 180 760 250 812 400 794 700 780 724 700 724T606 700z" fill="var(--rock)"/><path d="M640 640Q630 430 668 300M752 660Q772 470 742 320" fill="none" stroke="var(--rock-2)" stroke-width="16" stroke-linecap="round"/>
  <g class="board"><rect x="596" y="300" width="208" height="226" rx="9" fill="#8a5f3e"/><rect x="606" y="310" width="188" height="206" rx="5" fill="#fff3da"/><g class="bd bd--1"><text x="700" y="346" text-anchor="middle" class="hd">What we’ll see</text><text x="622" y="382">Every second boat</text><text x="622" y="404" class="dim">goes the new way</text><text x="622" y="436">Who rings the bell</text><text x="622" y="458" class="dim">is what counts</text><text x="622" y="490">The bats sleep on</text></g>
    <g class="bd bd--2"><text x="654" y="344" text-anchor="middle" class="hd">Quiet</text><text x="746" y="344" text-anchor="middle" class="hd bd__s">Hum</text><text x="746" y="344" text-anchor="middle" class="hd bd__t">Ghost</text><path d="M700 324v150" stroke="#d9c4a0" stroke-width="3"/>${each([0, 1, 2], (i) => `<circle class="dt" style="--i:${i}" cx="654" cy="${458 - i * 22}" r="8"/>`)}${each([0, 1, 2, 3, 4], (i) => `<circle class="dt dt--b" style="--i:${i}" cx="746" cy="${458 - i * 22}" r="8"/>`)}<text x="700" y="500" text-anchor="middle" class="dim">rang, of a hundred</text></g>
    <g class="cloth"><path d="M590 296q110-14 220 0l6 226q-24 14-44 0-22 14-44 0-24 14-46 0-22 14-46 0-22 14-50 0z" fill="#c5507e"/><path d="M640 306q-10 100 0 206M720 300q8 100-2 212M780 306q10 90 2 204" fill="none" stroke="#a23c64" stroke-width="5"/><text x="702" y="420" text-anchor="middle" class="ny">Not yet</text></g></g>
  <g class="jetty"><path d="M470 806v400M620 806v400M790 806v400M940 806v400" stroke="#5d3f2d" stroke-width="18"/><path d="M430 786h550v24h-550z" fill="#a9743f"/><path d="M430 804h550v8h-550z" fill="#7a5230"/><path d="M500 792v16M580 792v16M660 792v16M740 792v16M820 792v16M900 792v16" stroke="#7a5230" stroke-width="3"/><circle cx="450" cy="664" r="120" fill="url(#gw-lamp)"/><path d="M450 790V676" stroke="#6b4a3a" stroke-width="7"/><rect x="434" y="640" width="32" height="38" rx="7" fill="#ffd97a"/><path d="M430 642q20-22 40 0z" fill="#6b4a3a"/></g>
  <g class="log"><path d="M842 790l20-164M978 790l-20-164" stroke="#8a5f3e" stroke-width="9"/><rect x="836" y="600" width="148" height="150" rx="6" fill="#fff3da"/><text x="850" y="628" class="hd">Tried so far</text>${each([['Humming', 'stays', 1], ['Cocoa', 'no difference', 0], ['A disco ball', 'bats', 0]], ([a, b, y], i) => `<g class="lo lo--${i}"><text x="850" y="${656 + i * 34}" class="${i ? '' : 'lo__s'}">${a}</text>${i ? '' : '<text x="850" y="656" class="lo__t">Ghost story</text>'}<text x="850" y="${671 + i * 34}" class="dim ${y ? 'yes' : ''}">${b}</text></g>`)}</g>
  <g class="lever" transform="translate(968 786)"><path d="M-26 0h52l-8-26h-36z" fill="#3b3f55"/><g class="lever__a"><path d="M0-20V-104" stroke="#cfd6e2" stroke-width="9" stroke-linecap="round"/><circle cy="-108" r="13" fill="#e0483c"/></g></g>
  ${stand(BERND, 640, 'co co--bernd')}${stand(JUNO, 730, 'co co--juno', { arm: 'up' })}${stand(HIRO, 818, 'co co--hiro')}
  <g class="tosser">${put(robot('antigravity'), 526, 684, 80)}</g><g class="coin"><g class="coin__in"><circle r="19" fill="#ffd34d" stroke="#c98a25" stroke-width="4"/><path d="M-11 3H11L7 9H-7zM0 0V-12L9 0z" fill="#c98a25"/></g></g>
  <g class="amara">${put(person(AMARA, { full: true, arm: 'hold' }), -42, -168, 84)}</g><g class="writer">${put(robot('claude'), -40, -104, 80)}</g><g class="maker">${put(robot('claude', { arm: '<path d="M76 90l20-30" stroke="#8a5f3e" stroke-width="7" stroke-linecap="round"/><path d="M86 48h26v14H86z" fill="#cfd6e2"/>' }), 1070, 502, 80)}</g>`;

const over = [
  say('q q--1', 640, 628, 'Silence!'), say('q q--2', 742, 590, 'They should hum!'), say('q q--3', 850, 628, 'A ghost story!'), say('q q--enough', 566, 560, 'Then let’s ask them.'),
  `<div class="st-say q pick" role="group" aria-label="What the second cave does" data-xy="1000 420"><b>And in the other cave?</b><span><button type="button" data-set="idea=hum" aria-pressed="true">Everybody hums</button><button type="button" data-set="idea=tale" aria-pressed="false">A ghost story</button></span></div>`,
  say('q q--left', 380, 520, 'Left again, like yesterday.'),
  say('q q--up', 1032, 280, 'They’re up!'), `<button type="button" class="st-pick stop" data-xy="968 650" data-set="stop=yes" aria-pressed="false" aria-label="Stop: from the next boat on, everybody goes the quiet way"><b>Stop</b></button>`, say('q q--all', 380, 500, 'Everybody this way again.'),
  say('q q--win', 742, 590, 'We’re ahead! Can I look?'), say('q q--last', 1010, 500, 'The last boat is still out.'),
  say('q q--five', 566, 560, 'Five of a hundred. It was three.'), say('q q--zzz', 1196, 312, 'zzz'),
  say('q q--next', 742, 590, 'And cushions? Could we try cushions?'),
  say('q q--la', 360, 520, 'La la laaa!'), say('q q--boo', 360, 520, 'Booooo!'),
].join('');

const ALL = [106, 150, 1190, 700];
export default {
  title: 'Can’t agree? Good.\nAsk your visitors.',
  lede: 'Show two versions of your page, each to half of your visitors. If something breaks, the original is back. At the end you read one plain sentence, and you choose.',
  alt: 'A cave full of glowworms, with an arch on the left and one on the right. An agent on a jetty tosses a coin for every rowing boat: left, where it is quiet, or right, where the visitors hum. A bell hangs at each end.',
  open: { focus: [390, 470, 620, 336], phone: [430, 400, 560, 420] },
  intro: { focus: ALL, phone: [430, 380, 620, 440] },
  steps: [
    { at: 'Monday', focus: ALL, phone: [610, 330, 690, 480], says: 'Amara’s colleagues want three different things. One cave stays as it is, an agent gets the other ready, and nobody goes in yet.' },
    { at: 'Tuesday', focus: ALL, phone: [440, 280, 620, 530], says: 'Every second boat goes the new way. Whoever liked the trip rings the bell, and that counts. And the bats must sleep on.' },
    { at: 'Wednesday', focus: ALL, phone: [760, 180, 540, 630], says: 'It was a bit loud. The bats are awake. Pull the lever: from the next boat on, everybody goes the quiet way.' },
    { at: 'Friday, a softer try', focus: ALL, phone: [590, 280, 660, 530], says: 'The last new boat has left, and its people get as long as the first ones had. Until then a cloth hangs over the numbers.' },
    { at: 'Friday evening', focus: ALL, phone: [500, 270, 560, 540], says: 'Five of a hundred rang the bell, and not three. The bats didn’t move an ear. Amara decides that it stays.' },
    { at: 'Friday, a little later', focus: ALL, phone: [520, 480, 500, 340], says: 'All of it goes on the list, also what brought nothing. Then somebody has the next idea, and for once nobody argues.' },
  ],
  end: { at: 'Saturday', focus: ALL, phone: [170, 330, 640, 490], title: 'The meeting is over.', text: 'All three are in the boat, and the one who wanted silence is the loudest. Amara has a trip her visitors like better, a number everybody believes, and a list to start the next one from.' },
  close: 'Stop arguing. Toss a coin.',
  world, over,
};
