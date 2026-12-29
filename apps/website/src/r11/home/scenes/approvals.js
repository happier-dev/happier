// The note for the babysitter. On one side the two of you at dinner with the phone on the table, on the other the living room, and between
// them the note: what is fine, what they ring you about, what is simply no. Change a line and the evening changes.
import { head } from '../../scenes/markup.js';
import { STILL, set, timeline } from '../../scenes/scene.js';
import { robot } from '../../scenes/always-on/parts.js';
import { person } from '../../scenes/teams/people.js';

const RULES = ['go ahead', 'ring us', 'no'], WISHES = [['Cartoons', 'Cartoons?', 0, true], ['More ice cream', 'More ice cream?', 1, true], ['Haircuts', 'Haircut?', 2, false]];
const place = (svg, x, y, w, h, cls = '') => svg.replace(/^<svg class="([^"]*)"/, `<svg class="$1 ${cls}" x="${x}" y="${y}" width="${w}" height="${h}"`);
const KID = `<g class="sit__kid"><path class="sit__leg" d="M-15 36v24M15 36v24" stroke="#35507d" stroke-width="15" stroke-linecap="round"/><path d="M-30 40c0-40 12-46 30-46s30 6 30 46z" fill="#f4b942"/><path d="M-26 8c-14 10-14 22-6 28" fill="none" stroke="#f4b942" stroke-width="12" stroke-linecap="round"/><circle cx="-32" cy="37" r="7" fill="#e0a87e"/>
  <g class="sit__up"><path d="M25 8c16 2 20-10 20-20" fill="none" stroke="#f4b942" stroke-width="12" stroke-linecap="round"/><circle cx="45" cy="-15" r="7" fill="#e0a87e"/><g class="sit__cone"><path d="M37-24h17l-8 26z" fill="#d99a4e"/><circle cx="45.500" cy="-31" r="10.500" fill="#f7a6b8"/><circle cx="45.500" cy="-46" r="9" fill="#fff4dc"/><circle cx="45.500" cy="-59" r="7.500" fill="#8a5230"/></g></g>
  <g class="sit__long" fill="#a63f2a"><circle cx="-26" cy="-34" r="16"/><circle cx="26" cy="-34" r="16"/><circle cx="-29" cy="-14" r="13"/><circle cx="29" cy="-14" r="13"/><circle cx="-16" cy="-55" r="17"/><circle cx="14" cy="-57" r="18"/></g><circle cx="-27" cy="-28" r="6" fill="#e0a87e"/><circle cx="27" cy="-28" r="6" fill="#e0a87e"/><path d="M-27-34c0-32 54-32 54 0v6c0 34-54 34-54 0z" fill="#e0a87e"/>
  <path class="sit__long" d="M-27-36c2-32 52-32 54 0-16-8-38-8-54 0z" fill="#a63f2a"/><path class="sit__short" d="M-27-36l-5-14 10 3-3-15 12 9 2-14 9 11 9-4-3 10 16 1-9 7 12 5c-16-3-34-3-51 1z" fill="#a63f2a"/><path class="sit__short" d="M-3-51l9-2 3 8-10 1z" fill="#e0a87e"/>
  <circle cx="-10" cy="-27" r="3" fill="#221d1b"/><circle cx="10" cy="-27" r="3" fill="#221d1b"/><path class="sit__glad" d="M-9-15c4 7 14 7 18 0z" fill="#7a2c2c"/><path class="sit__sulk" d="M-6-11c3-4 9-4 12 0" fill="none" stroke="#221d1b" stroke-width="2.400" stroke-linecap="round"/></g>`;
const ROOM = `<svg viewBox="0 0 440 400" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><path d="M0 0h440v400H0z" fill="#55498c"/><path d="M0 0h440v400H0z" fill="#ffd98a" opacity=".12"/><path d="M0 330h440v70H0z" fill="#3a3166"/><rect x="24" y="96" width="78" height="96" rx="6" fill="#1f2247"/><circle cx="76" cy="126" r="12" fill="#ffe9b0"/><path d="M63 96v96M24 144h78" stroke="#8377c4" stroke-width="5"/><rect x="24" y="96" width="78" height="96" rx="6" fill="none" stroke="#8377c4" stroke-width="6"/>
  <rect x="22" y="306" width="122" height="34" rx="5" fill="#8a5a3a"/><g class="sit__tv"><path d="M64 214l-14-18M96 214l14-18" stroke="#23203a" stroke-width="4" stroke-linecap="round"/><rect x="30" y="212" width="106" height="92" rx="12" fill="#23203a"/><rect x="39" y="221" width="88" height="68" rx="8" fill="#39365a"/><g class="sit__show"><rect x="39" y="221" width="88" height="68" rx="8" fill="#8fdcf0"/><path d="M39 272q22-14 44 0t44 0v9a8 8 0 0 1-8 8H47a8 8 0 0 1-8-8z" fill="#5cc27d"/><g class="sit__cat"><path d="M70 268v-20l6 6h12l6-6v20z" fill="#f08a3c"/><circle cx="78" cy="260" r="2" fill="#23203a"/><circle cx="86" cy="260" r="2" fill="#23203a"/></g></g></g><path class="sit__beam" d="M136 226L236 200v132H136z" fill="#a9ecff"/>
  <rect x="168" y="236" width="196" height="84" rx="26" fill="#d4623a"/><rect x="156" y="270" width="34" height="68" rx="16" fill="#e9795a"/><rect x="342" y="270" width="34" height="68" rx="16" fill="#e9795a"/><g transform="translate(228 268)">${KID}</g><rect x="182" y="304" width="168" height="34" rx="13" fill="#e9795a"/><path class="sit__toes" d="M213 306v26M243 306v26" stroke="#35507d" stroke-width="15" stroke-linecap="round"/><path d="M206 336h15M236 336h15" stroke="#f6f3ec" stroke-width="11" stroke-linecap="round"/>${place(robot('claude'), 312, 184, 122, 158, 'sit__bot')}
  <g class="sit__cut" transform="translate(322 262) rotate(-24)"><path d="M0 0l30-13M0-13L30 0" stroke="#dfe4ee" stroke-width="5" stroke-linecap="round"/><circle cx="-6" cy="3" r="6" fill="none" stroke="#e0523f" stroke-width="4"/><circle cx="-6" cy="-16" r="6" fill="none" stroke="#e0523f" stroke-width="4"/></g></svg>`;
const TABLE = `<svg viewBox="0 0 440 400" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><path d="M0 0h440v400H0z" fill="#7c2f3b"/><g fill="#93414b">${[30, 130, 230, 330].map((x) => `<path d="M${x} 0h50v400h-50z"/>`).join('')}</g><path d="M220 0v84" stroke="#3b151d" stroke-width="4"/><path d="M176 118c4-46 84-46 88 0z" fill="#f4b942"/><path d="M176 118h88l70 170H106z" fill="#ffe3a1" opacity=".16"/>
  ${place(person('jonas'), 56, 150, 150, 165)}${place(person('maya'), 236, 150, 150, 165)}<path d="M20 300h400l20 100H0z" fill="#fff7e8"/><path d="M20 300h400l3 13H17z" fill="#ead9bd"/><ellipse cx="112" cy="326" rx="48" ry="12" fill="#fff"/><ellipse cx="112" cy="325" rx="31" ry="7" fill="#e8a13a"/><ellipse cx="330" cy="326" rx="48" ry="12" fill="#fff"/><ellipse cx="330" cy="325" rx="31" ry="7" fill="#7fae5a"/><rect x="213" y="268" width="13" height="46" rx="3" fill="#fffaf0"/><path class="sit__flame" d="M219.500 246c8 10 7 20 0 21-7-1-8-11 0-21z" fill="#ffb03a"/><rect x="206" y="312" width="27" height="7" rx="3.500" fill="#c98f3d"/></svg>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'You say what it may do&nbsp;alone.', p: 'Small things run, big ones ask you first, and some are simply no.' })}
  <div class="sit" data-tv="1" data-ring="1">
    <div class="sit__p sit__out">${TABLE}<div class="sit__call"><b>${WISHES[1][1]}</b><span><button type="button">Yes</button><button type="button">No</button></span></div></div>
    <div class="sit__note"><i></i><h3>For tonight</h3><ul>${WISHES.map(([what, , rule], i) => `<li${i === 1 ? ' class="is-on"' : ''}><span>${what}</span><button type="button" data-v="${rule}" aria-label="${what}: ${RULES[rule]}. Change it">${RULES[rule]}</button></li>`).join('')}</ul><p>The key is on the hook.<br>My bank card stays with me.</p></div>
    <div class="sit__p sit__in">${ROOM}<p class="sit__say sit__say--kid">${WISHES[1][1]}</p><p class="sit__say sit__say--bot">I’ll ask.</p></div>
  </div><p class="sit__s">Press an answer on the note to change&nbsp;it.</p>`;

export function mount(el) {
  const box = el.querySelector('.sit'), call = el.querySelector('.sit__call'), [yes, no] = call.querySelectorAll('button'), question = call.querySelector('b'), lines = [...el.querySelectorAll('.sit__note li')], kid = el.querySelector('.sit__say--kid'), bot = el.querySelector('.sit__say--bot');
  const rule = WISHES.map((w) => w[2]); let at = STILL ? 1 : 0, from = 0, answer = null, answered = 0, done = [STILL, false, false], patient = 2.6;
  const flag = (name, on) => { const v = on ? '1' : '0'; if (box.dataset[name] !== v) box.dataset[name] = v; }, bubble = (node, text) => { if (text) set(node, text); node.classList.toggle('is-off', !text); };
  const begin = (i, t, slow) => { at = i; from = t; answer = null; patient = slow ? 5 : 2.6; for (let k = 0; k < 3; k++) done[k] = k < i && (done[k] || rule[k] === 0); };

  const scene = timeline({ el, still: 1.8, frame(t) {
    const v = t - from, [, ask, , fine] = WISHES[at], r = rule[at], asks = r === 1 && v > 1.7; if (asks && answer === null && !STILL && v > 1.7 + patient) reply(fine);
    const said = r === 0 ? v > 1.7 : answer !== null && t - answered > 0.5, ok = r === 0 || answer; if (said && ok) done[at] = true;
    // Yes, a call, or no; and what the two of them say about it.
    bubble(kid, v < 0.15 ? '' : r !== 2 && !said ? ask : r === 2 && v < 1.9 ? ask : ok && r !== 2 ? ['Yay!', 'Yum.', 'I love it.'][at] : 'Aww.');
    bubble(bot, v < 1 ? '' : r === 0 ? (at === 2 ? 'Hold still.' : 'Sure.') : r === 2 ? 'The note says no.' : answer === null ? 'I’ll ask.' : said ? (answer ? 'They say yes.' : 'They say no.') : '');
    lines.forEach((li, i) => li.classList.toggle('is-on', i === at && v > 0.5)); set(question, ask); flag('ring', asks && answer === null); flag('tv', done[0]); flag('ice', done[1]); flag('hair', done[2]); flag('up', v > 0.15 && !said && v < 3 && r !== 2 || done[1]); flag('sad', (r === 2 && v > 1.9) || (answer === false && said)); flag('cut', at === 2 && v > 0.15 && !done[2]);
    call.inert = !(asks && answer === null);
    const over = r === 1 ? (answer === null ? 99 : answered - from + 2.6) : r === 0 ? 4 : 4.1; if (!STILL && v > over + (at === 2 && done[2] ? 2 : 0)) begin((at + 1) % 3, t);
  } });
  function reply(is) { answer = is; answered = scene.t; if (STILL) { answered -= 1; done[at] = is; scene.redraw(); } }
  yes.onclick = () => reply(true); no.onclick = () => reply(false);
  lines.forEach((li, i) => { const b = li.querySelector('button'); b.onclick = () => { rule[i] = (rule[i] + 1) % 3; b.dataset.v = rule[i]; set(b, RULES[rule[i]]); b.setAttribute('aria-label', `${WISHES[i][0]}: ${RULES[rule[i]]}. Change it`); begin(i, STILL ? scene.t - 1.8 : scene.t, true); scene.redraw(); }; });
}
