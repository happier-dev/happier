// A café you have never been to, and they say: "Nora! The usual?" That is a first morning when somebody prepared it. She signs in with the company's
// account, and what a new member gets is already on the counter. On the board behind it: the same three moments, as the app shows them.
import * as A from '../../engines/aui.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { keys, robot, say, tell } from './parts.js';

const NORA = { name: 'Nora', hair: 'curls', tint: 4, skin: 0, cloth: '#3f7fb8' };
const APRON = '<path d="M36 96h48l5 38H31z" fill="#fffaf0"/><path d="M42 96l-4-8M78 96l4-8" stroke="#fffaf0" stroke-width="4"/>';
/** What comes over the counter: [its picture, what it is]. */
const PLATES = [
  ['<path d="M8 40h40l-5 9H13z" fill="#fff"/><path d="M12 38c0-15 32-15 32 0z" fill="#d9924e"/><path d="M20 30q4 4 8 0M28 27q4 4 8 1" stroke="#a7642c" stroke-width="2.500" fill="none"/>', 'The repositories'],
  ['<path d="M14 18h28v22q0 9-9 9H23q-9 0-9-9z" fill="#fff"/><path d="M42 23q12 0 12 9t-12 9" fill="none" stroke="#fff" stroke-width="4"/><path d="M17 21h22v5H17z" fill="#7a4a2c"/><path d="M23 12q-3-4 0-8M32 12q-3-4 0-8" stroke="#fff" stroke-width="2.500" fill="none" opacity=".8"/>', 'The company’s models'],
  ['<path d="M6 42h44l-5 7H11z" fill="#fff"/><path d="M12 40l16-22 18 22z" fill="#f6d98a"/><path d="M12 40l16-22 3 4-14 18z" fill="#e8879c"/><circle cx="28" cy="16" r="4.500" fill="#c8343f"/>', 'A first task'],
];
const QUEUE = [3, 7, 11, 16, 20, 25].map((n, i) => `<li style="left:${-560 - i * 96}px">${person(somebody(n), { full: true })}</li>`).join('');
const BOARD = [
  A.sheet('Northstar', 'home.northstar.example', A.group({ rows: [A.row({ g: 'user', title: 'nora@northstar.example', sub: 'Your work account', right: A.btn('Continue with Okta', 'primary') }), A.row({ g: 'shield', title: 'Then you’re in Team Checkout', sub: 'From your company’s directory' })] })),
  A.sheet('Set up for Checkout', 'Nora’s MacBook', A.group({ rows: [A.row({ g: 'branch', title: 'shop-web', sub: 'Checked out', meta: 'Ready' }), A.row({ g: 'branch', title: 'shop-api', sub: 'Your existing clone, changes kept', meta: 'Ready' }), A.row({ g: 'key', title: 'Company account for models', sub: 'You can use it. The key stays where it is.', meta: 'Ready' })] })),
  A.sheet('A task to begin with', 'Suggested by Maya', A.group({ rows: [A.row({ g: 'chat', title: 'Read the checkout', sub: '“And tell me what confuses you.” Change it if you like', right: A.btn('Open', 'primary') }), A.row({ g: 'm:claude', title: 'Claude Code', sub: 'shop-web · the Team’s defaults' })] })),
];
const STEPS = ['She signs in', 'It’s all there', 'She begins'], AT = [0, 1.7, 4.4], END = 8.4;
const SAYS = ['<b>One sign-in, with the account she already has.</b> No form, no address to type, no ticket.', '<b>What new members get, on her own computer.</b> You chose it once and looked at it the way she will.', '<b>Ten past nine, and she’s working.</b> The first task was waiting, too.'];

export const html = `<div class="en en-us" data-s="1"><div class="en-stage" style="--h:430"><div class="en-world">
    <i class="en-us__door" aria-hidden="true"></i><ol class="en-us__q" aria-hidden="true">${QUEUE}</ol>
    <div class="en-us__bar" aria-hidden="true">${robot('claude', { up: true, on: APRON })}</div><i class="en-us__n" aria-hidden="true">${person(NORA, { full: true })}</i><i class="en-us__ct" aria-hidden="true"></i>
    <ul class="en-us__p">${PLATES.map(([art, name], i) => `<li style="--i:${i}" data-on><svg viewBox="0 0 56 52" aria-hidden="true">${art}</svg><b>${name}</b></li>`).join('')}</ul>
    <p class="en-bub en-us__b1" data-on>Nora! The usual?</p><p class="en-bub en-us__b2">It’s my first day.</p></div>
    <div class="en-us__board">${BOARD.map((sheet, i) => `<div data-i="${i}"${i === 1 ? ' data-on' : ''}>${sheet}</div>`).join('')}</div></div>
  ${keys('Her first morning', STEPS, 1)}${say(SAYS[1], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-us'), nora = el.querySelector('.en-us__n'), plates = [...el.querySelectorAll('.en-us__p li')], [hello, really] = el.querySelectorAll('.en-bub'), boards = [...el.querySelectorAll('.en-us__board > div')], buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span'); let t0 = 0, at = -1, held = false;
  const show = (i) => { if (i === at) return; at = i; el.dataset.s = i; press(buttons, i); boards.forEach((b, n) => b.toggleAttribute('data-on', n === i)); tell(told, SAYS[i]); };
  const scene = timeline({ el, still: 2.6, frame(t) {
    // It plays by itself; once somebody has pressed a moment, it stays there.
    let s = STILL ? t : t - t0 + 0.7; if (!STILL && held !== false) s = Math.min(s, (AT[held + 1] ?? END) - 0.05); else if (!STILL && s > END) { t0 = t; s = 0.7; }
    show(s < AT[1] ? 0 : s < AT[2] ? 1 : 2);
    const walk = ease((s - 0.1) / 1.2), x = lerp(-620, -318, walk), step = walk > 0 && walk < 1 && !STILL ? Math.abs(Math.sin(s * 11)) * 7 : 0; nora.style.transform = `translate(${x.toFixed(1)}px, ${(-step).toFixed(1)}px)`;
    plates.forEach((p, i) => { const k = clamp((s - AT[1] - 0.1 - i * 0.42) / 0.45); p.toggleAttribute('data-on', k > 0); p.style.transform = `translateX(${((1 - ease(k)) * 150).toFixed(1)}px)`; });
    hello.toggleAttribute('data-on', s > 0.9 && s < AT[2]); really.toggleAttribute('data-on', s > 2.1 && s < AT[2]);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = i; if (STILL) scene.t = [1.3, 3.7, 6][i]; else t0 = scene.t + 0.7 - AT[i]; scene.redraw(); }; });
}
