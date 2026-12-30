// "What's the Wi-Fi password?" Everybody knows this afternoon: one of them lies under the cupboard and reads the back of the box aloud, and
// twenty-four characters go through the living room. Then the other way: they are all on, and nobody has seen it. The box is the computer that
// holds the key: what they want goes there, the work is done there, and only the answer comes back.
import { head, logo as treeMark } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../../scenes/scene.js';
import { person, sign } from '../../scenes/teams/people.js';
import { arm, arms, at, figure, isAgent, stage } from './crew/parts.js';

const H = 480, FLOOR = 432, SEAT = 356;
const GRAN = { hair: 'bun', tint: 5, skin: 0, cloth: '#8d6bd1', extra: 'glasses' };
/** [who, x, y of what they sit on, what they hold] */
const GUESTS = [['maya', 178, SEAT, 'phone'], ['codex', 296, SEAT, 'laptop'], ['ben', 416, SEAT, 'phone'], [GRAN, -520, SEAT, 'tablet'], ['priya', 720, FLOOR, 'up'], ['gemini', -720, FLOOR, 'tablet'], ['sam', 880, FLOOR, 'phone'], ['kimi', -880, FLOOR, 'phone']];
const bars = '<g class="wif__no"><path d="M-6-6L6 6M6-6L-6 6" stroke="#ff8a7a" stroke-width="4" stroke-linecap="round"/></g><g class="wif__yes" fill="none" stroke="#7ee2b0" stroke-width="3.500" stroke-linecap="round"><path d="M-11-3q11-10 22 0M-6 2.500q6-5 12 0"/><circle cy="7" r="1.500" fill="#7ee2b0"/></g>';
/** A device in somebody's hands; its screen looks at us, so that you see whether it is on. */
const DEVICE = { phone: [34, 54], up: [34, 54], tablet: [70, 52], laptop: [84, 54] };
function guest([who, x, y, what], i) {
  const sits = y === SEAT, bot = isAgent(who), look = arms(who), foot = sits ? y + (bot ? 8 : 68) : y, sy = foot + look.dy, [w, h] = DEVICE[what], hx = what === 'up' ? 40 : w / 2 - 2, dx = what === 'up' ? 46 : 0, dy = what === 'up' ? sy - 118 : sy + (bot ? 30 : 34);
  const hands = [-1, 1].map((s) => { const px = what === 'up' ? (s > 0 ? hx : -38) : s * hx, py = what === 'up' ? (s > 0 ? dy + 26 : sy + 72) : dy + 8; return [`<path d="${arm(s * look.dx, sy, px, py, look.long, s * (what === 'up' ? 0 : 1))}" fill="none" stroke="${look.sleeve}" stroke-width="${look.w}" stroke-linecap="round"/>`, `<circle cx="${px}" cy="${py}" r="${look.w * 0.54}" fill="${look.hand}"/>`]; });
  const shins = sits ? (bot ? `<path d="M-14 ${y + 4}v26M14 ${y + 4}v26" stroke="#2c2f45" stroke-width="16" stroke-linecap="round"/>` : `<path d="M-15 ${y + 6}v58M15 ${y + 6}v58" stroke="#2c3242" stroke-width="19" stroke-linecap="round"/><path d="M-27 ${FLOOR}c0-13 24-13 24 0zM3 ${FLOOR}c0-13 24-13 24 0z" fill="#17161a"/>`) : '';
  return `<g class="wif__g" transform="translate(${x} 0)"><g class="wif__b" style="--i:${i}"><g transform="translate(0 ${foot})">${figure(who, { legs: !sits })}</g>${hands.map((a) => a[0]).join('')}<g transform="translate(${dx} ${dy})"><rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="7" fill="#12131c" stroke="#c4c9d4" stroke-width="3"/>${bars}</g>${hands.map((a) => a[1]).join('')}</g>${sits ? `<g class="wif__s">${shins}</g>` : ''}</g>`;
}
const SOFA = '<path d="M96 264q0-34 34-34h332q34 0 34 34v100H96z" fill="var(--sofa)"/>', SEATS = `<rect x="84" y="${SEAT - 8}" width="424" height="44" rx="16" fill="var(--sofa-2)"/><rect x="62" y="296" width="46" height="112" rx="22" fill="var(--sofa-2)"/><rect x="484" y="296" width="46" height="112" rx="22" fill="var(--sofa-2)"/><path d="M96 404v24M496 404v24" stroke="#8a5a3a" stroke-width="10" stroke-linecap="round"/>`;
const CHAIR = '<path d="M-590 270q0-40 40-40h60q40 0 40 40v96h-140z" fill="#d8a24a"/>', CHAIR_2 = `<rect x="-592" y="${SEAT - 8}" width="144" height="46" rx="16" fill="#c28a34"/><rect x="-610" y="304" width="36" height="100" rx="18" fill="#c28a34"/><rect x="-466" y="304" width="36" height="100" rx="18" fill="#c28a34"/><path d="M-580 402v26M-460 402v26" stroke="#8a5a3a" stroke-width="10" stroke-linecap="round"/>`;
/** What is shared: [the button, its logo, who says what once they are on]. */
const THINGS = [['AI Gateway key', 'vercel', [['low', 'You’re all on? Already?'], ['maya', 'Every model. Nice.'], ['ben', '30 a day? I’m at four.']]], ['Model plan', 'claude', [['low', 'And the password?'], ['maya', 'It’s already answering.'], ['ben', 'What password?']]], ['Deploy account', 'cloudflare', [['low', 'Wait, I’m still reading!'], ['maya', 'My page is live.'], ['ben', 'Mine, too.']]]];
/** The box under the cupboard, with its light, and the one who reads it. */
const BOX = `<path class="wif__torch" d="M-272 416L-330 392v38z" fill="#ffe9a8"/><g transform="translate(-338 ${FLOOR})"><g class="wif__box"><path d="M-30-46v-22M30-46v-22" stroke="#e8e6e0" stroke-width="6" stroke-linecap="round"/><rect x="-46" y="-50" width="92" height="50" rx="9" fill="#f2f0ea"/>${THINGS.map(([, logo], i) => `<g class="wif__m wif__m--${i}">${sign(logo, -36, -40, 30, ['#17161a', '#d9683f', '#f38020'][i])}</g>`).join('')}<circle class="wif__lamp" cx="12" cy="-25" r="6"/><circle class="wif__lamp" cx="30" cy="-25" r="6"/></g></g>`;
const LIES = `<g class="wif__lies"><g class="wif__kick"><path d="M24 402q46-2 62-6" stroke="#2c3242" stroke-width="24" stroke-linecap="round" fill="none"/><g class="wif__shin"><path d="M88 396l6-56" stroke="#2c3242" stroke-width="20" stroke-linecap="round"/><path d="M80 332q-4-24 13-27 15-1 13 27z" fill="#d8574b"/></g></g><path d="M20 416q60 4 100 4" stroke="#363d50" stroke-width="22" stroke-linecap="round" fill="none"/><path d="M118 409q32-14 32 14v8h-32z" fill="#d8574b"/>
  <path d="M-168 ${FLOOR - 1}c-14-20-6-52 26-56 46-4 104 0 158 6 32 4 36 50 6 50z" fill="#3f9b74"/><g transform="rotate(-16 -190 392)"><svg x="-228" y="350" width="76" height="76" viewBox="24 10 72 72">${person('jules').replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg></g><path d="M-140 408q-30 26-86 14" fill="none" stroke="#358563" stroke-width="16" stroke-linecap="round"/><circle cx="-232" cy="418" r="9.500" fill="#b97a50"/><rect x="-262" y="409" width="34" height="13" rx="4" fill="#3a3f4c"/><path d="M-262 406v19l-12 4v-27z" fill="#5a6070"/></g>`;
const CUPBOARD = `<path d="M-392 346v84M-150 346v84" stroke="#7d4a2c" stroke-width="13" stroke-linecap="round"/><g transform="translate(0 -28)"><rect x="-410" y="262" width="278" height="112" rx="9" fill="#a8683f"/><rect x="-398" y="276" width="122" height="84" rx="5" fill="#94582f"/><rect x="-266" y="276" width="122" height="84" rx="5" fill="#94582f"/><circle cx="-288" cy="318" r="5" fill="#f0c25a"/><circle cx="-254" cy="318" r="5" fill="#f0c25a"/>
  <path d="M-372 262l-6-34h44l-6 34z" fill="#f2f0ea"/><path d="M-356 230c-30-10-32-46-26-60 18 10 26 30 26 60zm0 0c0-34 12-60 34-68 6 26-6 58-34 68zm0 0c-6-36-2-66 4-82 14 22 12 60-4 82z" fill="#4f9a62"/><rect x="-250" y="196" width="60" height="66" rx="4" fill="#f0c25a"/><rect x="-242" y="204" width="44" height="50" fill="#8fd0e8"/><path d="M-242 254v-14q22-20 44-4v18z" fill="#5cae70"/><circle cx="-210" cy="218" r="6" fill="#fff4c8"/><rect x="-176" y="240" width="30" height="22" rx="4" fill="#d8574b"/></g>`;
const LAMP = '<path d="M590 428V210" stroke="#b5b1a8" stroke-width="6"/><path d="M560 430h60" stroke="#b5b1a8" stroke-width="9" stroke-linecap="round"/><path d="M548 212l20-58h44l20 58z" fill="#ffd884"/><path d="M548 212h84l70 218H478z" fill="#ffd884" opacity=".09"/>';
/** Those who sit: their bodies behind the front of the seat, their legs before it. */
const cut = GUESTS.filter((g) => g[2] === SEAT).map((g, i) => guest(g, i + 3).match(/^([\s\S]*?)(<g class="wif__s">[\s\S]*<\/g>)<\/g>$/)), seated = [cut.map((m) => `${m[1]}</g>`).join(''), cut.map((m, i) => `<g transform="translate(${GUESTS.filter((g) => g[2] === SEAT)[i][1]} 0)">${m[2]}</g>`).join('')];
/** Whose wishes go to the box: from where. */
const ASKS = [[178, 262], [296, 286], [416, 262], [-520, 262]];
/** Which is which? That is the whole trouble. */
const KEY = [...'kX7vO0lI1sQ9rnmW5S2zB8uV'];

export const html = ({ id, more }) => `${head({ id, more, h2: 'Everybody’s on.<br>Nobody saw the&nbsp;key.', p: 'Share your AI Gateway key, your model plan or your deploy account. The team works with it, and the computer that holds the key does the&nbsp;work.' })}
  ${stage('wif', H, `<path d="M-1000 ${FLOOR}H1000" stroke="var(--skirt)" stroke-width="3"/><ellipse cx="150" cy="${FLOOR + 12}" rx="520" ry="26" fill="var(--rug)"/>${LAMP}${SOFA}${CHAIR}${GUESTS.filter((g) => g[2] !== SEAT).map(guest).join('')}${seated[0]}${SEATS}${CHAIR_2}${seated[1]}${BOX}${LIES}${CUPBOARD}<g class="wif__air">${KEY.map((c) => `<text>${c}</text>`).join('')}</g><g class="wif__post">${ASKS.map(() => '<g><path class="wif__ask" d="M-17-11l34 11-34 11 7-11z" fill="#ffd75e"/><g class="wif__ans"><rect x="-13" y="-17" width="26" height="34" rx="4" fill="#fffaf0" stroke="#35c47d" stroke-width="2.500"/><path d="M-6 0l4 5 8-10" fill="none" stroke="#1f8a52" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></g></g>').join('')}</g>`,
    `<p class="wif__say" style="${at(-160, 330)}">You’re all on? Already?</p>`)}
  <div class="wif__do" role="group" aria-label="Let them on to">${THINGS.map(([name, logo], i) => `<button type="button" aria-pressed="${!i}">${treeMark(logo)}${name}</button>`).join('')}</div>
  <p class="wif__l">You set a limit for each person. When somebody leaves, their next request is refused, and nobody needs a new key.</p>`;

const READS = [[0.1, 'low', 'Capital O…'], [1.35, 'low', '…or a zero.'], [2.5, 'ben', 'Is that an l or a 1?']], ON = 3.7, DONE = 4.6, END = 11.2, HOLD = 1.55;
const PLACE = { low: [-160, 330], ben: [416, 174], maya: [178, 174] };
export function mount(el) {
  const box = el.querySelector('.wif'), air = [...el.querySelectorAll('.wif__air text')], post = [...el.querySelectorAll('.wif__post > g')], say = el.querySelector('.wif__say'), buttons = [...el.querySelectorAll('.wif__do button')];
  let from = 0, said = '', on = null, thing = 0;
  const speak = (who, text = '') => { if (text === said) return; said = text; say.toggleAttribute('data-on', !!text); if (text) { set(say, text); say.style.setProperty('--x', PLACE[who][0]); say.style.setProperty('--y', PLACE[who][1]); } };
  const choose = (i) => { thing = i; box.dataset.thing = i; press(buttons, i); }; choose(0);
  /** Where a character is: out from under the cupboard, up, and in a long wave over everybody's head. */
  const way = (s) => { const u = ease(clamp(s / 0.16)); return [-338 + s * 1440, 404 + (92 - 404) * u + Math.sin(s * 15) * 24 * u]; };
  const scene = timeline({ el: box, still: DONE + 2.4, frame(t) {
    let v = t - from; if (v > END) { from = t; v = 0; choose((thing + 1) % THINGS.length); }
    const now = v > DONE - 0.35; if (now !== on) { on = now; box.toggleAttribute('data-ok', on); } const back = clamp((v - ON) / (DONE - ON));
    air.forEach((n, i) => { const s = Math.min(0.92, (v + 1.6 - i * 0.2) * 0.21) * (1 - ease(clamp(back * 1.6 - (1 - i / 24) * 0.5))), shown = back >= 1 ? 0 : clamp(s * 14) * clamp((0.9 - s) * 12); const [x, y] = way(Math.max(0, s)); n.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(Math.sin(v * 2.2 + i * 2) * 14).toFixed(1)})`); n.style.opacity = shown.toFixed(2); });
    // Once they are on: a wish flies to the box, the work is done there, and the answer flies back.
    post.forEach((g, i) => { const w = v - DONE - 0.25 - i * 0.42, u = w < 0 || v > END - 0.5 ? -1 : (w % 1.9) / 1.9, k = u < 0.4 ? u / 0.4 : u < 0.5 ? 1 : (1 - u) / 0.5, [x, y] = ASKS[i], e = ease(k), high = 150; g.style.opacity = u < 0 || (u > 0.4 && u < 0.5) ? 0 : clamp(k * 6) * clamp((1.04 - k) * 9); g.toggleAttribute('data-back', u >= 0.5); g.setAttribute('transform', `translate(${lerp(x, -330, e).toFixed(1)} ${(lerp(y, 404, e) - Math.sin(e * Math.PI) * high).toFixed(1)}) rotate(${u < 0.4 ? (x > -330 ? 180 + lerp(28, -44, e) : lerp(-40, 40, e)).toFixed(0) : 0})`); });
    const line = v < ON ? READS.findLast(([a]) => v >= a) : null, lines = THINGS[thing][2], n = Math.floor((v - DONE - 0.3) / (HOLD + 0.35)), done = v > DONE + 0.3 && lines[n] && (v - DONE - 0.3) % (HOLD + 0.35) < HOLD ? lines[n] : null;
    if (line && v - line[0] < 1.15) speak(line[1], line[2]); else speak(done?.[0], done?.[1]);
  } });
  buttons.forEach((b, i) => b.addEventListener('click', () => { choose(i); from = scene.t - (STILL ? DONE + 2.4 : ON); said = null; scene.redraw(); }));
  return scene;
}
