// Answer customers: Sofia's old carousel got a new cog yesterday, and since then the horse goes backwards, the swan squeaks, the pig is stuck at the
// top and the giraffe has hiccups. Two people write a letter, two call from the chat; all of it hangs on one board, and threads from all four notes
// lead to one missing tooth. Chosen on the stage: data-let (somebody new is let in), data-draft (the first answer was declined), data-free (a free
// ride for all four), which brings a longer queue on Sunday. play.js presses for a reader who only reads.
import { person, put, robot, say, sign } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const SOFIA = { hair: 'long', tint: 6, skin: 4, cloth: '#2f64a8' };
const BLUM = { hair: 'bun', tint: 5, skin: 0, cloth: '#8d6bd1', extra: 'glasses' }, KOFI = { hair: 'short', tint: 1, skin: 3, cloth: '#ef8a3a' }, LARS = { hair: 'swoop', tint: 3, skin: 0, cloth: '#3f8f6a', extra: 'beard' }, MEI = { hair: 'bob', tint: 1, skin: 5, cloth: '#e0567d' }, OLA = { hair: 'curls', tint: 2, skin: 2, cloth: '#1f8a83' };

const legs = (c, xs, y = 12, h = 44) => `<path d="${each(xs, (x) => `M${x} ${y}v${h}`)}" stroke="${c}" stroke-width="13" stroke-linecap="round"/>`;
/** Four animals, their saddle at 0,0 and looking to the right. */
const HORSE = `${legs('#e9dfd2', [-34, -20, 26, 40])}<path d="M-46-14Q-70-6-66 34" fill="none" stroke="#c9554a" stroke-width="11" stroke-linecap="round"/><path d="M-48-10Q-46-26 0-22 30-24 44-58L66-50Q60 8 34 22-20 32-44 18-52 6-48-10z" fill="#fff8ef"/><path d="M42-60q8-26 30-26 26 6 34 26 0 14-14 14-18-2-24-8l-10 12z" fill="#fff8ef"/><path d="M52-82l4-16 10 14z" fill="#fff8ef"/><path d="M50-86Q28-60 32-26" fill="none" stroke="#c9554a" stroke-width="12" stroke-linecap="round"/><circle cx="78" cy="-66" r="3.600" fill="#2a2028"/><path d="M-26-22q26 12 48 0v20q-24 12-48 0z" fill="#1f8a83"/>`;
const SWAN = `<path d="M-64-20Q-76-44-50-34-30-30 10-30 40-30 46-8 44 34-6 36-52 34-64-20z" fill="#fff"/><path d="M34 6Q70-10 60-50 52-88 78-90 98-88 98-72" fill="none" stroke="#fff" stroke-width="17" stroke-linecap="round"/><path d="M96-78l24 6-23 8z" fill="#f0a030"/><circle cx="84" cy="-86" r="3.400" fill="#2a2028"/><path d="M-50-16Q-10-34 24-8 10 20-26 18-46 10-50-16z" fill="#f3d9e6"/>`;
const PIG = `${legs('#ef9db0', [-36, -20, 18, 34], 14, 30)}<path d="M-56-8q-18-2-14-16t10 0" fill="none" stroke="#ef9db0" stroke-width="6" stroke-linecap="round"/><ellipse cx="-4" cy="0" rx="58" ry="32" fill="#f6b3c2"/><circle cx="56" cy="-14" r="27" fill="#f6b3c2"/><path d="M38-34l4-18 14 12zM64-40l12-12 4 18z" fill="#ef9db0"/><ellipse cx="78" cy="-8" rx="11" ry="14" fill="#ef8aa1"/><path d="M75-12v5M81-12v5" stroke="#8a3f52" stroke-width="3.400" stroke-linecap="round"/><circle cx="58" cy="-20" r="3.600" fill="#2a2028"/><path d="M-28-30q24 10 48 0v18q-24 12-48 0z" fill="#f2c14e"/>`;
const GIRAFFE = `${legs('#e8b34c', [-32, -18, 20, 34], 12, 48)}<path d="M-44-16Q-10-30 26-22L46-118l24 4Q62-10 40 14-10 30-42 14-52 0-44-16z" fill="#f2c96a"/><path d="M46-116q4-20 24-20 24 2 32 18 0 12-12 12H56z" fill="#f2c96a"/><path d="M56-134v-16M70-136v-14" stroke="#b9793a" stroke-width="5" stroke-linecap="round"/><circle cx="78" cy="-122" r="3.600" fill="#2a2028"/><g fill="#c98a3c"><circle cx="52" cy="-84" r="7"/><circle cx="58" cy="-58" r="7"/><circle cx="48" cy="-34" r="8"/><circle cx="-28" cy="2" r="9"/><circle cx="34" cy="0" r="8"/></g><path d="M-24-24q22 10 44 0v20q-22 12-44 0z" fill="#e0567d"/>`;
const ride = (cls, who, animal, dy = 0) => `<g class="an an--${cls}"><path d="M0-330V230" stroke="#e9b23e" stroke-width="9"/><path d="M0-330V230" stroke="#fff" stroke-opacity=".5" stroke-width="2.600"/><g class="an__b"><g class="an__a">${put(person(who), -34, -92 + dy, 66)}${animal}</g></g></g>`;

/** A cog wheel, round 0,0. The one from yesterday lacks a tooth. */
const cog = (n, r, c, gap = -1) => `<path d="${each([...Array(n)], (_, i) => (i === gap ? '' : `M0 0L${(Math.cos((i / n) * 6.283) * (r + 9)).toFixed(1)} ${(Math.sin((i / n) * 6.283) * (r + 9)).toFixed(1)}`))}" stroke="${c}" stroke-width="13"/><circle r="${r}" fill="${c}"/><circle r="${r * 0.42}" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="5"/><circle r="6" fill="#2a2433"/>`;
/** A note on the board: how it came, who wrote it, what it says. */
const note = (i, x, y, by, name, a, b) => `<g class="no no--${i}" transform="translate(${x} ${y})"><g><path d="M0 0h146v92H0z" fill="${by ? '#eef0ff' : '#fffaf0'}"/>${by ? sign('discord', 9, 10, 20, '#5865f2') : '<path d="M9 13h21v15H9zM9 13l10.500 9L30 13" fill="none" stroke="#c9554a" stroke-width="2.600" stroke-linejoin="round"/>'}<text x="37" y="26" class="nm">${name}</text><rect class="tape" x="34" y="10" width="${name.length * 8 + 12}" height="21" fill="#2a2433"/><text x="10" y="55">${a}</text><text x="10" y="76">${b}</text><circle cx="73" cy="0" r="5" fill="#c9554a"/></g></g>`;
const NOTES = [[264, 300, 0, 'H. Blum', 'My swan', 'squeaks.'], [430, 300, 1, 'Kofi', 'My horse goes', 'backwards!'], [264, 412, 0, 'L. Holm', 'I’m stuck up', 'here.'], [430, 412, 1, 'Mei', 'Mine has the', 'hiccups.']];
const TIPS = [[337, 392], [503, 392], [337, 504], [503, 504]];
const guest = (who, x, y, cls, w = 78, arm = 'down') => `<g class="${cls}">${put(person(who, { full: true, arm }), x - w / 2, y - w * 2, w)}</g>`;
const LINE = [{ hair: 'bald', tint: 5, skin: 3, cloth: '#7a5aa8' }, { hair: 'long', tint: 3, skin: 1, cloth: '#ef8a3a' }, { hair: 'curls', tint: 1, skin: 2, cloth: '#2f64a8' }, { hair: 'bun', tint: 0, skin: 4, cloth: '#3f8f6a' }];
const tree = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0v-120" stroke="#8a6250" stroke-width="16"/><circle cx="0" cy="-170" r="74" fill="var(--leaf)"/><circle cx="-52" cy="-130" r="50" fill="var(--leaf)"/><circle cx="54" cy="-126" r="52" fill="var(--leaf)"/></g>`;
const ticket = (x, y, i) => `<g class="ti" style="--i:${i}" transform="translate(${x} ${y}) rotate(-8)"><path d="M-20-12h40v24h-40z" fill="#f2c14e"/><path d="M-8-12v24" stroke="#fff" stroke-width="2.600" stroke-dasharray="4 3"/></g>`;

const world = `<defs><linearGradient id="kr-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><clipPath id="kr-in"><path d="M640 230H1500V612H640z"/></clipPath></defs>
  <rect x="-3000" y="-1200" width="9000" height="1900" fill="url(#kr-sky)"/><circle class="sun" r="54"/><g fill="#fff" opacity=".7">${each([[-300, 170, 1], [330, 110, 0.8], [1650, 150, 1], [2300, 110, 0.9]], ([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 44c-18-20 8-36 28-28 8-34 62-32 70-4 28-10 58 8 48 32z"/>`)}</g>
  ${tree(-620, 660, 1.300)}${tree(-250, 650, 1)}${tree(180, 640, 0.900)}${tree(1640, 650, 1.200)}${tree(1900, 660, 0.900)}${tree(2260, 660, 1.300)}
  <path d="M-3000 640q1200-24 2600-6t3400-4 3000 6V2400H-3000z" fill="var(--lawn)"/><path d="M-3000 716H6000V2400H-3000z" fill="var(--path)"/><path d="M-3000 716H6000v7H-3000z" fill="#000" opacity=".07"/>
  <g class="flag"><path d="M1060 96V24" stroke="#c9554a" stroke-width="6"/><path d="M1060 26q30-10 44 4t38 2v30q-22 10-38-2t-44-4z" fill="#f2c14e"/></g>
  <path d="M1000 238h120v380h-120z" fill="#fff3dc"/><path d="M1016 262h88v92h-88zM1016 374h88v92h-88zM1016 486h88v92h-88z" fill="#ffd9dc"/><path d="M1030 340l40-64M1040 452l36-60M1030 566l44-68" stroke="#fff" stroke-width="7" stroke-linecap="round"/>
  <g clip-path="url(#kr-in)">${ride('swan', BLUM, SWAN)}${ride('horse', KOFI, HORSE)}${ride('pig', LARS, PIG)}${ride('giraffe', MEI, GIRAFFE)}</g>
  <path d="M640 244Q820 110 1060 92 1300 110 1480 244z" fill="#fff3dc"/><path d="M640 244Q820 110 1060 92 940 130 880 244zM1000 244Q1010 130 1060 92 1110 130 1120 244zM1480 244Q1300 110 1060 92 1180 130 1240 244z" fill="#1f8a83"/><path d="M632 240h856v34q-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-31 26-61 0-32 26-63 0z" fill="#c9554a"/><g class="bulbs">${each([...Array(15)], (_, i) => `<circle style="--i:${i % 2}" cx="${660 + i * 57}" cy="256" r="7"/>`)}</g>
  <path d="M652 600h816v22H652z" fill="#f2c14e"/><path d="M668 622h784v98H668z" fill="#2a2433"/><g class="cogs"><g transform="translate(900 672)"><g class="cg">${cog(9, 32, '#8d97a5')}</g></g><g transform="translate(990 672)"><g class="cg cg--r">${cog(9, 32, '#a9b2be')}</g></g><g transform="translate(1080 672)"><g class="cg bad"><g class="cg__bad">${cog(9, 32, '#f2a33a', 7)}</g><g class="cg__good">${cog(9, 32, '#6fc3a0')}</g></g></g><g transform="translate(1170 672)"><g class="cg cg--r">${cog(9, 32, '#8d97a5')}</g></g></g>
  <g class="skirt"><path d="M668 622h784v98H668z" fill="#c9554a"/><path d="${each([...Array(8)], (_, i) => `M${684 + i * 98} 634h66v72h-66z`)}" fill="#fff3dc" fill-opacity=".9"/><path d="${each([...Array(8)], (_, i) => `M${717 + i * 98} 646l18 24-18 24-18-24z`)}" fill="#1f8a83"/></g>
  <ellipse class="ring" cx="1080" cy="672" rx="56" ry="54"/><g class="mender">${put(robot('claude', { arm: '<path d="M80 92h14v10H80z" fill="#2c2f45"/><path d="M94 90l6-3v16l-6-3z" fill="#ffe27a"/>' }), 1236, 626, 72)}</g>
  <g class="room"><path d="M276 716V270M570 716V270" stroke="#8a6250" stroke-width="13"/><rect x="246" y="252" width="354" height="364" rx="9" fill="#1f8a83"/><rect x="258" y="284" width="330" height="320" rx="5" fill="#d9a878"/><text x="423" y="275" text-anchor="middle" class="bt">What people write</text>${each(NOTES, (n, i) => note(i, ...n))}<g class="no no--ola" transform="translate(332 520)"><g><path d="M0 0h182v76H0z" fill="#fff"/><text x="10" y="26" class="nm">Ola</text><text x="10" y="54">Open on Sunday?</text><circle cx="91" cy="0" r="5" fill="#c9554a"/><g class="glass" transform="translate(26 -4)"><path d="M118 10h22M118 38h22M121 10q0 10 8 14-8 4-8 14M137 10q0 10-8 14 8 4 8 14" fill="none" stroke="#8a6250" stroke-width="3" stroke-linejoin="round"/><path d="M123 37q6-8 12 0z" fill="#d98a1f"/></g></g></g></g>
  <g class="threads" fill="none">${each(TIPS, ([x, y], i) => `<path pathLength="1" d="M${x} ${y}C${x + 60} ${620 + i * 14} ${820 - i * 20} ${700 + i * 6} 1050 ${662 + i * 7}"/>`)}</g>
  <g class="post"><path d="M150 716v-76" stroke="#6b4a3a" stroke-width="12"/><path d="M108 640v-54q0-30 42-30t42 30v54z" fill="#f2c14e"/><path d="M124 594h52" stroke="#6b4a3a" stroke-width="7" stroke-linecap="round"/><path d="M136 612h28v18h-28zM136 612l14 11 14-11" fill="none" stroke="#6b4a3a" stroke-width="3"/></g>
  <g class="clerk">${put(robot('codex'), 176, 632, 72)}<g transform="translate(252 662)"><path d="M-17-24h38v52h-38z" fill="#fff"/><path d="M-10-13H14M-10-3H14M-10 7H14M-10 17H6" stroke="#8d97a5" stroke-width="3.400"/></g></g>
  ${guest(OLA, 60, 722, 'ola')}
  <g class="drafter">${put(robot('antigravity'), 676, 632, 72)}<g transform="translate(724 636)"><path d="M-6 44V8" stroke="#8a6250" stroke-width="5"/><path d="M-30-46h66V8h-66z" fill="#fff"/><path d="M-20-32h46M-20-20h38M-20-8h42" stroke="#8d97a5" stroke-width="4" stroke-linecap="round"/></g></g>
  <g class="sofia">${put(person(SOFIA, { full: true, arm: 'hold' }), -42, -168, 84)}</g>
  <g class="desk"><path d="M-52 0h104v11H-52zM-40 11v46M40 11v46" fill="#8a6250" stroke="#8a6250" stroke-width="9"/><g class="ding"><path d="M-22-2q0-24 22-24t22 24z" fill="#f2c14e"/><path d="M-27 0h54" stroke="#c98a25" stroke-width="6" stroke-linecap="round"/><circle cy="-29" r="5" fill="#c98a25"/></g></g>
  <g class="queue">${LINE.map((who, i) => guest(who, 1524 + i * 62, 722, `qu qu--${i}`, 76, i % 2 ? 'up' : 'down')).join('')}${LINE.map((_, i) => ticket(1556 + i * 62, i % 2 ? 596 : 668, i)).join('')}</g><g class="tix">${ticket(780, 330, 0)}${ticket(1005, 330, 1)}${ticket(1192, 330, 2)}${ticket(1350, 330, 3)}</g>`;

const two = (cls, x, y, title, name, list, label) => `<div class="st-say q pick ${cls}" role="group" aria-label="${label}" data-xy="${x} ${y}"><b>${title}</b><span>${list.map(([v, t], i) => `<button type="button" data-set="${name}=${v}" aria-pressed="${!i}">${t}</button>`).join('')}</span></div>`;
const over = [
  say('q q--back', 960, 366, 'Backwards?!'), say('q q--squeak', 760, 372, 'Squeak!'), say('q q--hic', 1390, 320, 'Hic!'), say('q q--up', 1200, 322, 'Hello? Down there?'),
  say('q q--not', 214, 618, 'You aren’t on the list yet.'), `<button type="button" class="st-pick let" data-xy="120 520" data-set="let=in" aria-pressed="false" aria-label="Add Ola to the list"><b>Let her in</b></button>`, say('q q--thanks', 70, 552, 'Thank you!'),
  `<div class="st-say q ask ask--1" data-xy="735 566"><small>To Mrs Blum</small><b>“All swans squeak.”</b><button type="button" data-set="draft=no" aria-pressed="false">Decline</button></div>`, `<div class="st-say q ask ask--2" data-xy="735 566"><small>To Mrs Blum</small><b>“I’m sorry, you’re right. I’m looking.”</b><i>Posted</i></div>`,
  say('q q--one', 1080, 600, 'All four lead here.'), say('q q--tooth', 1210, 596, 'A tooth is missing. Since Tuesday.'),
  two('free', 423, 238, 'And a ride on the house?', 'free', [['yes', 'Yes, for all four'], ['no', 'Not this time']], 'Whether the four get a free ride'), say('q q--quiet', 770, 372, 'Quiet again!'), say('q q--fwd', 1010, 372, 'Forwards!'),
  say('q q--ding', 700, 600, 'Ding!'), say('q q--since', 560, 520, 'Ola has been waiting since yesterday.'), say('q q--sunday', 640, 540, 'Oh! Yes, we’re open.'),
  say('q q--came', 560, 540, 'You wrote back!'), say('q q--long', 1610, 540, 'We heard it’s free.'),
].join('');

const ROOM = [-10, 200, 800, 540], ALL = [230, 60, 1290, 680];
export default {
  title: 'Four complaints.\nOne missing tooth.',
  lede: 'Mail and chat land in one room. You read every answer before it goes out, find out that four people have the same problem, and tell each of them when it’s fixed.',
  alt: 'An old carousel in a park. The horse goes backwards, the swan squeaks, the pig is stuck at the top and the giraffe has hiccups. Beside it stands a board with a note from each of the four riders.',
  open: { focus: [630, 230, 860, 380], phone: [650, 200, 820, 520] },
  intro: { focus: ALL, phone: [650, 200, 820, 520] },
  steps: [
    { at: 'Wednesday, 9:00', focus: ROOM, phone: [20, 250, 580, 480], says: 'Two put a letter in the box, two call it over from the chat. All of it hangs on one board. Ola is new and has to be let in first.' },
    { at: '9:10', focus: [230, 200, 860, 540], phone: [420, 330, 480, 410], says: 'A helper has written an answer to Mrs Blum. Nobody sees it but Sofia. Good that she reads it.' },
    { at: '9:30', focus: ALL, phone: [640, 240, 840, 500], says: 'Four notes about four animals. Follow the threads: they all end at the same place under the floor.' },
    { at: '10:15', focus: [240, 210, 1240, 530], phone: [820, 430, 480, 310], says: 'The helper down there knows what is wrong and where. The names on the notes are taped over: it doesn’t need them to count teeth.' },
    { at: '11:40', focus: ALL, phone: [640, 200, 840, 540], says: 'The right cog is in. Everybody hears it where they wrote, by letter or by a call across the fence, each in words of their own.' },
    { at: 'Thursday, 9:00', focus: ROOM, phone: [250, 290, 540, 450], says: 'The board is empty but for one note, and that one has hung there for a day. So the bell on the desk rings, once.' },
  ],
  end: { at: 'Sunday', focus: [420, 60, 1290, 680], phone: [500, 330, 620, 410], title: 'Open on Sunday. Everybody came.', text: 'Four people were angry on Wednesday and are back on Sunday. Sofia mended one thing, wrote four answers, and forgot nobody.' },
  close: 'Write back today.',
  world, over,
};
