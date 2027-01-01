// "Could we have giraffes?" Nobody sells that cutter, so an agent bends one. The neck breaks off the first cookie, it bends the cutter again, and then
// everybody along the table has it. A plugin of your own goes the same way: asked for, tried, looked at, and put in the company's catalogue.
import * as A from '../../engines/aui.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { agent, person, somebody } from '../teams/people.js';
import { keys, robot, say, tell, wear } from './parts.js';

const THIN = 'M14 92q0-20 22-20h30l7-46q-3-13 9-16l3-9 5 8 6-6 1 9q13 3 14 11l-3 7-14 2-5 40 4 18-3 48H76l-2-30H44l-3 30H27l-2-32q-11-5-11-14z', THICK = 'M14 92q0-20 20-22l18-4 12-40q-1-14 12-17l3-8 6 7 7-6 2 9q14 3 15 12l-3 8-14 3-3 40 3 17-3 48H76l-2-30H44l-3 30H27l-2-32q-11-5-11-14z';
const SPOTS = '<g fill="#a35a2a"><circle cx="36" cy="88" r="5"/><circle cx="56" cy="84" r="6"/><circle cx="72" cy="96" r="5"/><circle cx="46" cy="101" r="4"/><circle cx="77" cy="66" r="4"/><circle cx="82" cy="48" r="3.500"/></g><circle cx="98" cy="19" r="2.600" fill="#3a1d0c"/>';
const cookie = (d, more = '') => `<path d="${d}" fill="#dd9a50" stroke="#b9722f" stroke-width="3" stroke-linejoin="round"/>${SPOTS}${more}`;
const COOKIE = `<svg viewBox="0 0 120 144" aria-hidden="true">${cookie(THICK)}</svg>`;
const cutter = (d) => `<svg viewBox="0 0 120 144" aria-hidden="true"><path d="${d}" fill="none" stroke="#8d97a6" stroke-width="9" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="#e3e9f0" stroke-width="4" stroke-linejoin="round"/></svg>`;
const BROKEN = `<svg viewBox="0 0 120 144" aria-hidden="true"><defs><clipPath id="en-ck-a"><path d="M0 52l58 4 12-6 14 7 36-4v100H0z"/></clipPath><clipPath id="en-ck-b"><path d="M0 0h120v53l-36 4-14-7-12 6-58-4z"/></clipPath></defs><g clip-path="url(#en-ck-a)">${cookie(THIN)}</g><g class="en-ck__h" clip-path="url(#en-ck-b)">${cookie(THIN)}</g></svg>`;
const HAT = '<path d="M36 34c-16-2-14-24 3-22 3-15 23-16 30-6 11-7 25 1 21 12 11 5 7 17-3 16z" fill="#fffdf8"/><path d="M36 24h52v13H36z" fill="#efe7da"/>';
const SEATS = [-7, -6, -5, -4, -3, -2, 2, 3, 4, 5, 6, 7], NAMED = { '-2': 'ana', 2: 'maya', 3: 'jules', '-3': 'ben', 4: 'priya' }, BOTS = { '-4': 'codex', 5: 'claude', '-6': 'opencode' };
const seat = (s) => `<li data-s="${Math.abs(s)}" style="left:${s * 122 + (s < 0 ? 34 : -34)}px"><i>${BOTS[s] ? agent(BOTS[s]) : person(NAMED[s] ?? somebody(s + 20))}</i><b>${COOKIE}</b></li>`;
const STEPS = ['Ask for it', 'Try it', 'Give it to everybody'], AT = [0, 2.1, 6.6], END = 11.4;
const SAYS = [
  '<b>Say what your people are missing.</b> An agent writes the plugin: a button, a page, a tool for the agents, or a connection to your own systems.',
  '<b>The neck broke. Good that it was tried first.</b> The agent tests its own work, and you read what a plugin may do before it is installed.',
  '<b>Now everybody has it.</b> Put it in your catalogue, say whether it is offered or required, and it arrives on every computer you manage.',
];
const CARDS = [
  A.sheet('New session', 'Create a plugin · Northstar tools', `<p class="en-ck__m">“Book a meeting room from the chat. Our room list is at rooms.northstar.example.”</p>${A.group({ rows: [A.row({ g: 'm:claude', title: 'Claude Code', sub: 'Writes it, builds it and tries it', right: A.btn('Send', 'primary') })] })}`),
  A.sheet('Install Meeting rooms?', 'Waiting for your yes', `${A.group({ rows: [A.row({ g: 'check', title: 'Its own tests', sub: 'The second try holds', meta: 'Passed' }), A.row({ g: 'sparkle', title: 'What it adds', sub: 'One page and one action: Book a room' }), A.row({ g: 'globe', title: 'What it talks to', sub: 'rooms.northstar.example', right: A.btn('Install', 'primary') })] })}`),
  A.sheet('Northstar plugins', 'In the Store, on every computer you manage', A.group({ rows: [A.row({ g: 'clock', title: 'Meeting rooms', sub: 'Our own · version 1.0', right: A.locked('Required', 'Northstar') }), A.row({ g: 'box', title: 'Ticket desk', sub: 'Our own', right: A.locked('Required', 'Northstar') }), A.row({ g: 'pencil', title: 'Tone of voice', sub: 'Our own', right: A.btn('Install') })] })),
];

export const html = `<div class="en en-ck" data-s="2"><div class="en-stage" style="--h:372"><div class="en-world"><i class="en-ck__w" aria-hidden="true"></i><ul class="en-ck__p" aria-hidden="true">${SEATS.map(seat).join('')}</ul>
    <i class="en-ck__r" aria-hidden="true">${wear(robot('claude', { up: true }), HAT)}</i><i class="en-ck__tb" aria-hidden="true"></i>
    <i class="en-ck__c" aria-hidden="true">${cutter(THIN)}${cutter(THICK)}</i><i class="en-ck__k en-ck__k--1" aria-hidden="true">${BROKEN}</i><i class="en-ck__k en-ck__k--2" aria-hidden="true">${COOKIE}</i>
    <p class="en-bub en-ck__b1">Could we have giraffes?</p><p class="en-bub en-ck__b2">Oh. Once more.</p></div></div>
  ${keys('How a plugin of your own comes about', STEPS, 2)}${say(SAYS[2], SAYS)}<div class="en-ck__a">${CARDS.map((c, i) => `<div data-i="${i}"${i === 2 ? ' data-on' : ''}>${c}</div>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.en-ck'), seats = [...el.querySelectorAll('.en-ck__p li')], [thin, thick] = el.querySelectorAll('.en-ck__c svg'), tool = el.querySelector('.en-ck__c'), first = el.querySelector('.en-ck__k--1'), head = el.querySelector('.en-ck__h'), second = el.querySelector('.en-ck__k--2'), [ask, oh] = el.querySelectorAll('.en-bub'), cards = [...el.querySelectorAll('.en-ck__a > div')], buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span');
  let t0 = 0, at = -1, held = false;
  const show = (i) => { if (i === at) return; at = i; el.dataset.s = i; press(buttons, i); cards.forEach((c, k) => c.toggleAttribute('data-on', k === i)); tell(told, SAYS[i]); };
  const scene = timeline({ el, still: 10, frame(t) {
    let s = STILL ? t : t - t0 + 0.35; if (!STILL && held !== false) s = Math.min(s, (AT[held + 1] ?? END) - 0.05); else if (!STILL && s > END) { t0 = t; s = 0.35; }
    show(s < AT[1] ? 0 : s < AT[2] ? 1 : 2); const u = s - AT[1], again = u > 2.3;
    ask.toggleAttribute('data-on', s < AT[1]); oh.toggleAttribute('data-on', u > 0.9 && u < 2.4);
    // The cutter: bent while they ask, pressed down twice.
    thin.style.opacity = again ? 0 : clamp(s * 3); thick.style.opacity = again ? 1 : 0; const bend = s < AT[1] && !STILL ? Math.sin(s * 9) * 5 : u > 1.5 && u < 2.3 ? Math.sin(u * 16) * 6 : 0, down = u < 0 ? 0 : again ? Math.sin(clamp((u - 2.3) / 0.7) * Math.PI) : Math.sin(clamp(u / 0.6) * Math.PI);
    tool.style.transform = `translateY(${(down * 96).toFixed(1)}px) rotate(${bend.toFixed(1)}deg)`;
    const gone = clamp((u - 1.9) / 0.4), snap = ease((u - 0.7) / 0.35); first.style.opacity = u > 0.3 ? 1 - gone : 0; head.style.transform = `translate(${(snap * 26).toFixed(1)}px, ${(snap * 44).toFixed(1)}px) rotate(${(snap * 74).toFixed(1)}deg)`;
    second.style.opacity = u > 2.65 ? 1 : 0; second.style.transform = `scale(${lerp(0.8, 1, ease((u - 2.65) / 0.25)).toFixed(3)})`;
    seats.forEach((x) => { const v = s - AT[2] - (x.dataset.s - 2) * 0.17; x.toggleAttribute('data-has', v > 0); x.style.setProperty('--hop', `${STILL || v < 0 || v > 0.5 ? 0 : (-Math.sin((v / 0.5) * Math.PI) * 14).toFixed(1)}px`); });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = i; if (STILL) scene.t = [1.4, 3.7, 10][i]; else t0 = scene.t + 0.35 - AT[i]; scene.redraw(); }; });
}
