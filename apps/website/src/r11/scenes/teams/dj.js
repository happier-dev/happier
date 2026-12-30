// Rented by the hour: a house cut open, with a party behind every window. In one of them everybody went home nineteen days ago, and the DJ
// is still playing, for a spider. The caretaker goes round once an hour with a list of who booked what, and this name isn't on it.
// A DJ is a cloud computer; the logo on its desk is where it is rented.
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { figure } from '../../home/scenes/crew/parts.js';
import { sign } from './people.js';

const H = 562, FLOOR = 316, W = 300, WAY = 542;
/** [who booked it, how long it has been on, where it is rented, the room's colour, who dances] */
const ROOMS = [['Ben', '3 h', 'fly', '#31549a', ['codex', 'sam']], ['Priya', '2 h', 'hetzner', '#7a3f8f', ['claude', 'jules']], ['Jonas', '50 min', 'e2b', '#2b7a78', ['ana', 'antigravity']], [null, '19 days', 'e2b', '#6b5b63', []], ['Ana', '4 h', 'daytona', '#b56a25', ['maya', 'opencode']], ['Sam', '1 h', 'modal', '#4b7a34', ['claude', 'alex']], ['Maya', '5 h', 'hetzner', '#5a4aa8', ['priya', 'codex']]];
const LOST = 3, X = (i) => (i - LOST) * W;
const AT = { found: 1.5, off: 4.3, on: 6.3, end: 9.4 };
const SAYS = { walk: 'Once an hour, Happier goes round and looks at what is still running.', found: 'Nobody booked this one any more. It costs money all the same.', off: 'Deleted. Only this one: the others play on.' };
const DARK = '#1a1720', LAMP = ['#ffd45e', '#7fe3ff', '#ff8fc7'];

const dj = (coat, tired) => `<g class="dj__b"><path d="M-30-84h60l8 84h-76z" fill="${coat}"/><rect x="-48" y="-168" width="96" height="76" rx="14" fill="#e9edf2"/><rect x="-39" y="-159" width="78" height="56" rx="9" fill="${DARK}"/>${tired ? '<g class="dj__zz"><path d="M-28-136h18M10-136h18" stroke="#f6f3ec" stroke-width="5" stroke-linecap="round"/><path d="M-9-116h18" stroke="#f6f3ec" stroke-width="4" stroke-linecap="round"/></g><g class="dj__yay"><circle cx="-19" cy="-136" r="6.500" fill="#f6f3ec"/><circle cx="19" cy="-136" r="6.500" fill="#f6f3ec"/><path d="M-12-122h24q-2 14-12 14t-12-14z" fill="#f6f3ec"/></g>' : '<circle cx="-19" cy="-134" r="6" fill="#f6f3ec"/><circle cx="19" cy="-134" r="6" fill="#f6f3ec"/><path d="M-10-120q10 9 20 0" fill="none" stroke="#f6f3ec" stroke-width="4" stroke-linecap="round"/>'}
  <path d="M-52-128v-14c0-54 104-54 104 0v14" fill="none" stroke="#26222d" stroke-width="8"/><rect x="-62" y="-146" width="20" height="38" rx="9" fill="#ff5d5d"/><rect x="42" y="-146" width="20" height="38" rx="9" fill="#ff5d5d"/>${tired ? '<path d="M-44-168q10-12 24-8 10-9 22-1 14-5 26 4 8-2 16 5z" fill="#cfc8c0"/>' : ''}</g>`;
const desk = (logo) => `<path d="M-82-62H82V0H-82z" fill="#221e29"/><path d="M-90-72H90v12H-90z" fill="#3a3445"/><g><ellipse cx="-46" cy="-75" rx="32" ry="7" fill="#0f0d13"/><ellipse class="dj__disc" cx="-46" cy="-76" rx="12" ry="3" fill="#ff5d5d"/><ellipse cx="46" cy="-75" rx="32" ry="7" fill="#0f0d13"/><ellipse class="dj__disc" cx="46" cy="-76" rx="12" ry="3" fill="#7fe3ff"/></g>${sign(logo, -15, -46, 30, '#f2efe9')}`;
const dancer = (id, x, i) => `<g transform="translate(${x} ${FLOOR - 4}) scale(.58)"><g class="dj__d" style="--i:${i}"><path d="M-30-104l-34-52M30-104l34-52" stroke="${{ claude: '#e5794e', codex: '#e9e4d8', antigravity: '#6f92f5', opencode: '#cdbf9f', sam: '#e07a6a', jules: '#3f9b74', ana: '#2f9aa8', maya: '#e8a13a', alex: '#c05f8a', priya: '#8d6bd1' }[id]}" stroke-width="15" stroke-linecap="round"/>${figure(id)}</g></g>`;
const beams = (i) => LAMP.map((c, k) => `<path class="dj__ray" style="--i:${i * 0.7 + k}" d="M0 62L-26 ${FLOOR}H60z" fill="${c}"/>`).join('');
const web = (x, y, sx) => `<g transform="translate(${x} ${y}) scale(${sx} 1)" fill="none" stroke="#e9e4e0" stroke-width="2" opacity=".6"><path d="M0 0l78 10M0 0l60 48M0 0l12 74M30 4q-2 14-8 20-8 4-18 4M56 8q-4 26-14 36-14 8-34 8"/></g>`;
function room([name, , logo, wall, who], i) {
  const lost = !name;
  return `<g transform="translate(${X(i)} 0)" class="dj__r${lost ? ' dj__r--lost' : ''}"><path d="M${-W / 2} 40h${W}v${FLOOR - 40}h${-W}z" fill="${wall}"/><g clip-path="url(#dj-clip)"><g class="dj__rays">${beams(i)}</g>${lost ? '' : `<path d="M-150 66q38 30 75 0 37 30 75 0 38 30 75 0 37 30 75 0" fill="none" stroke="#fff" stroke-width="2" opacity=".6"/>${[-112, -37, 38, 112].map((x, k) => `<path d="M${x - 12} ${k % 2 ? 77 : 79}h24l-12 22z" fill="${LAMP[k % 3]}"/>`).join('')}`}
    ${lost ? `<path d="M-150 66q30 34 62 40l26 116" fill="none" stroke="#fff" stroke-width="2" opacity=".6"/>${[[-128, 88], [-98, 104], [-84, 132], [-74, 172]].map(([x, y], k) => `<path d="M${x - 10} ${y}h20l-10 20z" fill="${LAMP[k % 3]}" opacity=".7"/>`).join('')}` : ''}
    <g transform="translate(0 ${FLOOR - 6}) scale(.94)" class="dj__desk">${dj(['#33405f', '#5c2e6b', '#1f5a58', '#6b2725', '#7c4413', '#2f5220', '#3a2e78'][i], lost)}${desk(logo)}</g>
    ${lost ? `<path d="M-128 ${FLOOR - 6}c-14-2-16-16-2-18 16-2 24 14 2 18zM100 ${FLOOR - 4}c-12-2-14-13-2-15 14-2 20 12 2 15zM128 ${FLOOR - 5}q8-10 14 0z" fill="#ff9db0" opacity=".9"/><path d="M96 ${FLOOR - 3}l-16 2" stroke="#fff" stroke-width="1.500"/><path d="M-134 ${FLOOR - 6}v-52M-104 ${FLOOR - 6}v-52M-140 ${FLOOR - 58}h42M-132 ${FLOOR - 61}v-34h26v34M-132 ${FLOOR - 95}v-22M-106 ${FLOOR - 95}v-22" stroke="#3a2f36" stroke-width="6" stroke-linecap="round" fill="none"/>${web(-150, 40, 1)}${web(150, 40, -1)}<g class="dj__sp"><path d="M98 40v112" stroke="#e9e4e0" stroke-width="2"/><g transform="translate(98 164)"><path d="M-8-4l-14-9-5 9M-8 1l-17 2-3 9M8-4l14-9 5 9M8 1l17 2 3 9" fill="none" stroke="${DARK}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle r="12" fill="${DARK}"/><circle cx="-4" cy="-2" r="3" fill="#fff"/><circle cx="4" cy="-2" r="3" fill="#fff"/><path d="M-12-3c0-16 24-16 24 0" fill="none" stroke="#ff5d5d" stroke-width="3"/></g></g>` : who.map((id, k) => dancer(id, k ? 104 : -106, i * 2 + k)).join('')}</g>
    <circle class="dj__ball" cy="64" r="20" fill="#d9dfe8"/><path d="M-19 58h38M-20 66h40M-16 76h32M-8 46v36M8 46v36" stroke="#8d97a6" stroke-width="2"/><path d="M0 40v6" stroke="#8d97a6" stroke-width="4"/><path class="dj__dark" d="M${-W / 2} 40h${W}v${FLOOR - 40}h${-W}z" fill="#0c0b12"/></g>`;
}
const KEEPER = `<g transform="translate(0 0) scale(.66)">${figure('jonas')}<path d="M-28-128q-20 34 6 50" fill="none" stroke="#5b6b7d" stroke-width="15" stroke-linecap="round"/><path d="M28-128l34 26" stroke="#5b6b7d" stroke-width="15" stroke-linecap="round"/><g transform="translate(-20-84) rotate(-8)"><path d="M-22-26h44v56h-44z" fill="#c58a4e"/><path d="M-18-20h36v46h-36z" fill="#fffaf0"/><path d="M-12-11h24M-12-2h24M-12 7h24M-12 16h16" stroke="#8d8577" stroke-width="3"/></g><circle cx="66" cy="-100" r="8" fill="#f3cfb3"/><path d="M60-108l30 8-3 11-30-8z" fill="#2a2735"/>
  <path d="M-27-205c2-30 52-30 54 0z" fill="#22304f"/><path d="M-30-207h70l-6 9h-64z" fill="#17213a"/><g transform="translate(-9-226)"><rect width="18" height="16" rx="4" fill="#fff"/><path d="M4.500 8q4.500 4.500 9 0" fill="none" stroke="#17213a" stroke-width="2.400" stroke-linecap="round"/><path d="M6.500 0h5v4h-5z" fill="#22304f"/></g></g>`;

export const html = `<div class="dj" data-s="found"><div class="dj__v"><svg class="dj__s" viewBox="-1000 0 2000 ${H}" aria-hidden="true"><clipPath id="dj-clip"><path d="M${-W / 2} 40h${W}v${FLOOR - 40}h${-W}z"/></clipPath>
    <path d="M-1050 0h2100v44h-2100z" fill="var(--roof)"/>${ROOMS.map(room).join('')}${Array.from({ length: 8 }, (_, i) => `<path d="M${X(i) - W / 2 - 9} 40h18v${FLOOR - 40}h-18z" fill="var(--roof)"/>`).join('')}
    <path d="M-1050 ${FLOOR}h2100v18h-2100z" fill="var(--roof)"/><path d="M-1050 ${FLOOR + 18}h2100v${H}h-2100z" fill="var(--hall)"/><path d="M-1050 ${WAY - 6}h2100v60h-2100z" fill="var(--rug)"/>
    <g class="dj__k"><path class="dj__torch" d="M58-68L300-150V-4z" fill="#ffe9a0"/><g class="dj__kb">${KEEPER}</g></g></svg>
    <ul>${ROOMS.map(([name, time], i) => `<li style="--x:${X(i)}" data-i="${i}"${name ? ' data-ok' : ''}><b>${name ? `${name}’s` : 'Whose?'}</b><span>${name ? `on for ${time}` : 'on for 19 days, about $41'}</span></li>`).join('')}</ul><b class="dj__y">Finally!</b></div>
  <button type="button">Delete this one</button><p class="dj__a ed-reserve"><span aria-live="polite">${SAYS.found}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.dj'), keeper = el.querySelector('.dj__k'), walk = el.querySelector('.dj__kb'), tags = [...el.querySelectorAll('li')], lost = el.querySelector('.dj__r--lost'), desk = lost.querySelector('.dj__desk'), dark = lost.querySelector('.dj__dark'), yay = el.querySelector('.dj__y'), button = el.querySelector('button'), line = el.querySelector('.dj__a > span');
  const flag = (n, k, on) => { if (n.hasAttribute(k) !== on) n.toggleAttribute(k, on); };
  let now = STILL ? AT.found + 1 : 0;
  const scene = timeline({ el, frame(t, dt) {
    now += dt; if (now >= AT.end) now = 0;
    const state = now < AT.found ? 'walk' : now < AT.off ? 'found' : 'off'; if (el.dataset.s !== state) { el.dataset.s = state; set(line, SAYS[state]); set(button, state === 'off' ? 'Go round again' : 'Delete this one'); }
    // From door to door: a tick at everyone who booked, a stop where nobody did.
    const halt = -168, x = now < AT.found ? -760 + (halt + 760) * clamp(now / AT.found) : now < AT.on ? halt : halt + (now - AT.on) * 410, moves = !STILL && (now < AT.found || now >= AT.on);
    keeper.style.transform = `translate(${x.toFixed(1)}px, ${WAY}px)`; walk.style.transform = moves ? `translateY(${(-Math.abs(Math.sin(t * 11)) * 7).toFixed(1)}px) rotate(${(Math.sin(t * 11) * 2.6).toFixed(1)}deg)` : 'none';
    tags.forEach((li, i) => { if (i !== LOST) flag(li, 'data-ok', STILL || x + 170 > X(i)); }); flag(tags[LOST], 'data-ask', state === 'found'); flag(tags[LOST], 'data-gone', state === 'off');
    const u = now - AT.off, out = STILL ? Number(u >= 0) : clamp((u - 0.05) / 0.12), leave = STILL ? Number(u >= 0) : ease((u - 1.15) / 0.5); dark.style.opacity = state === 'off' ? (out * 0.62).toFixed(2) : now < 0.4 && !STILL ? ((1 - now / 0.4) * 0.62).toFixed(2) : 0; flag(lost, 'data-off', state === 'off'); flag(yay, 'data-on', u > 0.3 && u < 1.5);
    desk.style.opacity = state === 'off' ? 1 - leave : 1; desk.style.transform = `translate(0px, ${(FLOOR - 6 + (state === 'off' ? leave * 70 - Math.abs(Math.sin(clamp((u - 0.3) / 0.7) * Math.PI * 2)) * 20 : 0)).toFixed(1)}px) scale(.94)`;
  } });
  button.onclick = () => { now = now < AT.off ? AT.off : 0; if (STILL && !now) now = AT.found + 1; scene.redraw(); };
}
