// Two people on one small round planet, seven hours apart: Ana in Lisbon and Wen in Singapore sew a whale of sailcloth from both ends. The planet turns
// so that whoever is awake stands on top; the dark half stays where the night is. Wen's belly is gold and says why (data-belly=blue on the stage
// makes it blue), and at the end the whale is blown up and swims round. A duck carries its deckchair after the sunset.
import { choice, person, put, robot, say } from '../parts.js';

const each = (list, draw) => list.map(draw).join('');
const CX = 800, CY = 1020, RAD = 520, D = Math.PI / 180;
/** A point over the planet: degrees from the top, clockwise, and how far from its middle. */
const pt = (deg, r) => `${(CX + r * Math.sin(deg * D)).toFixed(1)} ${(CY - r * Math.cos(deg * D)).toFixed(1)}`;
/** Something that stands on the planet at `deg`, its foot on 0. */
const stand = (deg, inner, cls = '', s = 1) => `<g${cls ? ` class="${cls}"` : ''} transform="rotate(${deg} ${CX} ${CY}) translate(${CX} ${CY - RAD})${s === 1 ? '' : ` scale(${s})`}">${inner}</g>`;
const WEN = { hair: 'short', tint: 1, skin: 4, cloth: '#e2683f', extra: 'glasses' };
/* The whale: ten pieces of cloth from its tail (14 degrees) to its nose (98). `high` is how tall it is there. */
const FROM = 14, TO = 98, N = 10, high = (t) => 18 + 150 * Math.sin(Math.min(1, t * 1.16) * 1.52) ** 1.25 * (t > 0.86 ? Math.sqrt(Math.max(0, 1 - ((t - 0.86) / 0.14) ** 2)) : 1), LOW = RAD + 8;
const edge = (a, b, r) => each([0, 1, 2, 3, 4], (i) => { const t = a + ((b - a) * i) / 4; return `${i ? 'L' : ''}${pt(FROM + (TO - FROM) * t, r(t))}`; });
const piece = (a, b, lo, hi) => `M${edge(a, b, hi)}L${edge(b, a, lo)}z`;
const CLOTH = ['#3f8fb8', '#5fb0cf', '#2f7499', '#7fc3d6', '#3f8fb8', '#e08a5a', '#5fb0cf', '#2f7499', '#7fc3d6', '#3f8fb8'];
const strip = (i) => { const a = i / N, b = (i + 1) / N; return `<g class="st-p st-p--${i}"><path d="${piece(a, b, () => LOW, (t) => LOW + high(t))}" fill="${CLOTH[i]}"/><path class="belly" d="${piece(a, b, () => LOW, (t) => LOW + high(t) * 0.36)}"/><path d="M${pt(FROM + (TO - FROM) * b, LOW)}L${pt(FROM + (TO - FROM) * b, LOW + high(b))}" stroke="#fff" stroke-width="3" stroke-dasharray="7 6" opacity=".75"/></g>`; };
const EYE = pt(90, LOW + 92).split(' '), chalk = `M${each([...Array(41)], (_, i) => `${i ? 'L' : ''}${pt(FROM + ((TO - FROM) * i) / 40, LOW + high(i / 40))}`)}`;
const bed = (deg, c) => stand(deg, `<path d="M-20 0h40v-9h-40z" fill="#6b4a36"/><path d="M0-9v-40" stroke="#6b4a36" stroke-width="5"/><circle cy="-58" r="21" fill="${c}"/>`);
const tree = (deg, s, c = 'var(--leaf)') => stand(deg, `<path d="M0 0v-40" stroke="#6b4a36" stroke-width="9"/><circle cy="-70" r="34" fill="${c}"/><circle cx="-24" cy="-52" r="21" fill="${c}"/><circle cx="24" cy="-54" r="22" fill="${c}"/>`, '', s);
const window_ = (x, y) => `<path class="gl" d="M${x} ${y}h24v32h-24z"/>`;
const LISBON = `<path d="M-52 0V-116H52V0z" fill="#f7d36b"/><path d="M-60-114L0-158 60-114z" fill="#d9693f"/>${window_(-36, -96)}${window_(12, -96)}<path d="M-14 0v-44h28V0z" fill="#3f8fa8"/><path d="M-52-52H52" stroke="#fff" stroke-width="5"/>`;
const SINGAPORE = `<path d="M-46 0V-150H46V0z" fill="#8fd0b8"/><path d="M-54-148l10-22h88l10 22z" fill="#c9562f"/>${window_(-32, -132)}${window_(8, -132)}<path d="M-32-86h64v10h-64z" fill="#fff"/><path d="M-32 0v-58h26V0zM6 0v-58h26V0z" fill="#4d7f8c"/>`;
const NEEDLE = '<path d="M83 95l20-34" stroke="#c9ced8" stroke-width="4" stroke-linecap="round"/><path d="M103 61q16 12 4 30" fill="none" stroke="#fff" stroke-width="2.500"/>';
const boots = '<path d="M-20-7h18v9h-22q0-8 4-9zM3-7h18v9H-1q0-8 4-9z" fill="#ffd166"/>', bot = (id, w = 62, more = '') => `${put(robot(id, { arm: NEEDLE }), -w / 2, -w * 1.3, w)}${more}`;
const DUCK = '<path d="M-26 0l12-34M2 0l-22-20M-30-34l30 20" stroke="#c23b4a" stroke-width="5" fill="none" stroke-linecap="round"/><g transform="translate(-10 -22)"><path d="M-14 2q-4-18 14-18 4-16 16-14 10 3 7 14l8 3-9 4q-2 14-18 14-14 0-18-3z" fill="#fff"/><path d="M22-19l11 3-9 4z" fill="#f0a93c"/><circle cx="15" cy="-21" r="2" fill="#1d2338"/></g>';
const LAMP = '<path d="M0 0V-96" stroke="#5c4a58" stroke-width="5"/><path d="M-17-92L0-116 17-92z" fill="#5c4a58"/><circle class="gl" cy="-88" r="9"/><circle class="halo" cy="-84" r="74"/>';

const globe = `${tree(-34, 1)}${tree(-46, 0.8, '#d9b23f')}${tree(-72, 0.9)}${tree(-84, 1.150)}${tree(146, 1.250)}${tree(158, 0.9)}${bed(-26, '#f2c12e')}${bed(134, '#5fa06a')}${stand(-104, '<path d="M-26 0q0-30 26-30t26 30z" fill="#eef4f8"/><path d="M-9 0q0-17 9-17t9 17z" fill="#7f95ab"/>')}
  <circle cx="${CX}" cy="${CY}" r="${RAD}" fill="var(--grass)"/><circle cx="${CX}" cy="${CY}" r="${RAD - 22}" fill="var(--soil)"/><path d="M${pt(172, RAD + 1)}A${RAD + 1} ${RAD + 1} 0 0 1 ${pt(240, RAD + 1)}Q${pt(206, RAD - 190)} ${pt(172, RAD + 1)}z" fill="var(--sea)"/>${each([[-20, 420, 34], [24, 380, 46], [70, 430, 30], [118, 400, 40], [-66, 410, 40], [-112, 390, 30], [40, 250, 50], [150, 330, 26], [-30, 220, 36]], ([a, r, s]) => { const [x, y] = pt(a, r).split(' '); return `<ellipse cx="${x}" cy="${y}" rx="${s}" ry="${(s * 0.6).toFixed(0)}" fill="#000" opacity=".07" transform="rotate(${a} ${x} ${y})"/>`; })}
  ${stand(-17, LISBON)}${stand(119, SINGAPORE)}${stand(-9, '<path d="M-3 0V-60" stroke="#6b4a36" stroke-width="5"/><path d="M-3-60h58l10 13-10 13H-3z" fill="#fff"/><text x="6" y="-42">Lisbon</text>', 'pl')}${stand(130, '<path d="M0 0V-60" stroke="#6b4a36" stroke-width="5"/><path d="M-56-60H34l10 13-10 13h-90z" fill="#fff"/><text x="-47" y="-42">Singapore</text>', 'pl')}
  <g class="whale"><path d="${chalk}" fill="none" stroke="#fff" stroke-width="4" stroke-dasharray="4 12" stroke-linecap="round" class="chalk"/><g class="fluke">${stand(13, '<path d="M4-8q-10-14-10-40-22 6-34-8 30 0 40-10 10 22 28 26-14 14-14 40z" fill="#2f7499"/>')}</g>${each([...Array(N)], (_, i) => strip(i))}<g class="face"><circle cx="${EYE[0]}" cy="${EYE[1]}" r="10" fill="#fff"/><circle cx="${EYE[0]}" cy="${EYE[1]}" r="5" fill="#1d2338"/><path d="M${pt(96.5, LOW + 66)}Q${pt(93, LOW + 34)} ${pt(87, LOW + 52)}" fill="none" stroke="#1d2338" stroke-width="4" stroke-linecap="round"/></g><g class="spout">${stand(82, '<path d="M0-168q-4-34-24-34M0-168q4-34 24-34M0-168v-44" fill="none" stroke="#cfeaf5" stroke-width="7" stroke-linecap="round"/>')}</g></g>
  <g class="tag">${stand(54, '<path d="M0-54v18" stroke="#fff" stroke-width="3"/><g transform="translate(0 -36) rotate(-5)"><path d="M-62 0H62V50H-62z" fill="#fffaf0"/><path d="M-62 0H62v7H-62z" fill="#e2683f"/><text x="-52" y="24" class="tag__g">Gold, on purpose.</text><text x="-52" y="24" class="tag__b">Blue, on purpose.</text><text x="-52" y="41">You see it from below.</text></g>', '', 1.25)}</g>
  ${stand(-1, `<g class="lamp">${LAMP}</g>`)}${stand(55, `<g class="lamp lamp--n">${LAMP}</g>`)}
  <g class="ana">${stand(0, put(person('ana', { full: true, arm: 'up' }), -36, -144, 72))}</g><g class="ana2">${stand(-22, put(person('ana', { full: true }), -36, -144, 72))}</g>
  <g class="b b--a">${stand(6, bot('claude'))}</g><g class="b b--n">${stand(59, bot('claude'))}</g><g class="b b--w1">${stand(99, bot('codex', 62, boots))}</g><g class="b b--w2">${stand(76, bot('antigravity', 62, boots))}</g><g class="b b--w3">${stand(68, bot('codex', 62, boots))}</g>
  <g class="wen">${stand(106, put(person(WEN, { full: true, arm: 'up' }), -36, -144, 72))}</g>
  <g class="nap">${stand(103, `<path d="M-74 0V-86M74 0V-86" stroke="#6b4a36" stroke-width="8" stroke-linecap="round"/><g transform="translate(-34 -62) rotate(-76)"><g transform="translate(-30 -34)">${put(person(WEN), 0, 0, 60)}<path d="M17 22h26v8H17z" fill="#33406b"/></g></g><path d="M-72-82Q0-12 72-82 40-6 0-6T-72-82z" fill="#f2f0e6"/><path d="M-72-82Q0-12 72-82" fill="none" stroke="#d9d2bd" stroke-width="4"/>`)}${stand(94.5, '<rect x="-13" y="-46" width="26" height="46" rx="5" fill="#1d2338"/><rect class="ph" x="-10" y="-42" width="20" height="36" rx="2"/><path d="M4-38a10 10 0 1 0 0 18 12 12 0 0 1 0-18z" fill="#ffe9a8" transform="translate(-1 -1) scale(.8)"/>')}<g class="mails">${stand(88.5, each([0, 1], (i) => `<g transform="translate(${i * 5 - 4} ${-i * 15})"><path d="M-19-15h38V0h-38z" fill="#fff"/><path d="M-19-15L0-3 19-15" fill="none" stroke="#c9b8a0" stroke-width="2.500"/></g>`))}</g></g>
  <g class="duck">${stand(0, DUCK)}</g>`;

const world = `<defs><linearGradient id="tz-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-1"/><stop offset="1" class="s-2"/></linearGradient><radialGradient id="tz-halo"><stop offset="0" stop-color="#ffe2a0" stop-opacity=".8"/><stop offset="1" stop-color="#ffe2a0" stop-opacity="0"/></radialGradient></defs>
  <rect x="-3000" y="-1400" width="9000" height="4400" fill="url(#tz-sky)"/><g class="stars" fill="#fff">${each([...Array(60)], (_, i) => `<circle cx="${(i * 397) % 3000 - 700}" cy="${(i * 211) % 1500 - 260}" r="${1.500 + (i % 3) * 0.8}"/>`)}</g><circle class="sun" r="52" fill="#ffe9a0"/><g class="moon"><circle r="34" fill="#f6f0dc"/><circle cx="-10" cy="-7" r="6" fill="#ddd3b4"/><circle cx="11" cy="10" r="4.500" fill="#ddd3b4"/></g>
  <g class="clouds" fill="#fff">${each([[180, 250, 1], [1320, 190, 1.2], [760, 120, 0.8], [-300, 520, 1.1], [1720, 560, 0.9]], ([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 44c-18-20 8-36 28-28 8-34 62-32 70-4 28-10 58 8 48 32z"/>`)}</g>
  <g class="globe">${globe}</g><g class="shade"><path d="M${CX - RAD} ${CY}A${RAD} ${RAD} 0 0 0 ${CX + RAD} ${CY}z"/></g>`;

const over = [
  say('q q--w', 1344, 566, 'I’ve got the head.'), say('q q--a', 262, 566, 'Then I take the tail.'),
  say('q q--bye', 596, 350, 'Six o’clock. It’s Wen’s now.'),
  say('q q--zz', 1040, 424, 'Zzz.'), say('q q--sh', 552, 440, 'Shh.'),
  say('q q--mine', 930, 342, 'My two know how I like it.'),
  choice('col', 560, 320, 'belly=blue', 'Make the belly blue instead of gold', '<b>The belly</b><span><i class="c--g">Gold</i><i class="c--b">Blue</i></span>'),
  say('q q--ah', 262, 566, 'Ah. On purpose.'), say('q q--up', 1344, 566, 'Up it goes!'),
].join('');

export default {
  title: 'Lisbon stops.\nSingapore goes on.',
  lede: 'Hand a running session to a colleague seven hours away. It keeps its conversation, its files and the reasons for everything, and nobody’s phone rings at night.',
  alt: 'A small round planet, day on one side and night on the other. Ana in Lisbon and Wen in Singapore sew a whale of sailcloth that lies round it, she from the tail and he from the head. When it is evening for her he goes on, and in the end the whale swims round the planet.',
  open: { focus: [330, 300, 940, 480], phone: [240, 380, 1120, 860] },
  intro: { focus: [200, 320, 1200, 900], phone: [250, 390, 1100, 700] },
  steps: [
    { at: 'Lisbon, Tuesday 9 am', focus: [150, 380, 1330, 700], phone: [190, 410, 1240, 560], says: 'In Singapore it’s four in the afternoon, and Wen is sitting on the head. So Ana begins with the tail.' },
    { at: 'Lisbon, 6 pm', focus: [420, 300, 860, 480], phone: [470, 286, 540, 490], says: 'Ana stops. She folds nothing up and writes no report. Everything stays where it lies, and from now on it’s Wen’s.' },
    { at: 'Singapore, 1 am', focus: [420, 330, 860, 450], phone: [500, 350, 700, 430], says: 'Wen doesn’t know that yet. His hours are his: two letters wait beside the hammock, and nothing rings.' },
    { at: 'Singapore, 9 am', focus: [420, 300, 880, 480], phone: [560, 296, 620, 480], says: 'He goes on at the stitch where it stopped. For the big pieces he brings his own two helpers. You can tell by the boots.' },
    { at: 'Singapore, 11 am', focus: [420, 270, 900, 510], phone: [470, 218, 660, 540], says: 'Which colour for the belly? Ana is asleep, so Wen decides, and he writes down why. Decide with him: she’ll read it in the morning.' },
  ],
  end: { at: 'Lisbon, Wednesday 9 am', focus: [160, 190, 1280, 1000], phone: [180, 270, 1240, 720], title: 'One long day, and it took two people.', text: 'Ana comes back and it’s finished. She reads the tag and leaves the belly as it is. In the two hours when both are awake they do the only thing that needs both of them: they watch.' },
  close: 'Who is awake when you go to bed?',
  world, over,
};
