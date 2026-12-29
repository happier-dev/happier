// The queue for the coffee, and a piece of news that is passed on from one to the next. By the time it has been through code, design,
// marketing and servers, Keith holds a cake. In one project everybody reads it where it happened, and says something useful.
import { STILL, press, timeline } from '../scene.js';
import { PEOPLE, person, somebody } from '../teams/people.js';
import { keys, say, tell, walker } from './parts.js';

const KEITH = { hair: 'swoop', tint: 5, skin: 4, cloth: '#5d8f5a', extra: 'glasses' };
/** Who stands there, their trade, what they make of the news, and what they say when they have read it themselves. */
const QUEUE = [
  { who: 'priya', job: 'Code', heard: 'Checkout keeps your card now.', knows: 'Checkout keeps your card now.' },
  { who: 'ana', job: 'Design', heard: 'Check out Keith’s car now!', knows: 'The new frames are in here, too.' },
  { who: 'jules', job: 'Marketing', heard: 'Keith has a new car?', knows: 'The post is ready. It waits for a yes.' },
  { who: 'ben', job: 'Servers', heard: 'A cake for Keith at four!', knows: 'It’s live, and the checks pass.' },
  { who: KEITH, job: 'Keith', heard: 'It’s not my birthday.', knows: 'Nice. Is there cake anyway?' },
];
const STEP = 196, x = (i) => (i - 2) * STEP;
const CAKE = '<g><ellipse cx="96" cy="140" rx="48" ry="8" fill="#fff"/><path d="M58 138v-26h76v26c0 7-76 7-76 0z" fill="#fff3dc"/><path d="M58 112c0-10 76-10 76 0v7c-7 9-13 0-19 0s-6 9-13 9-6-9-13-9-6 7-13 7-7-9-18-7z" fill="#ef7f9a"/><g stroke="#8fd0c4" stroke-width="4" stroke-linecap="round"><path d="M76 105V90M96 103V88M116 105V90"/></g><g fill="#ffd166"><circle cx="76" cy="84" r="4.500"/><circle cx="96" cy="82" r="4.500"/><circle cx="116" cy="84" r="4.500"/></g></g>'.replaceAll('4.500', '4.5');
const COFFEE = '<path d="M107 100h22l-4 28h-14z" fill="#fff"/><path d="M129 106c10 0 10 14-2 14" fill="none" stroke="#fff" stroke-width="4"/>';
const body = (q, i) => (i === 4 ? person(q.who, { full: true, arm: 'hold' }).replace(/<\/svg>$/, `${CAKE}</svg>`) : person(q.who, { full: true, arm: i % 2 ? 'hold' : 'down', hold: i % 2 ? COFFEE : '' }));
const SAYS = ['<b>Four people later, it’s a cake.</b> That happens to news on its way through chat threads, design links and deploy logs.', '<b>Everybody read it where it happened.</b> Code, design, launch and servers are one project, for people and agents.'];
const more = (side) => Array.from({ length: 6 }, (_, i) => { const at = side * (x(4) + (i + 1.45) * 132) - 50; return `<li style="left:${at}px">${i % 3 === 1 ? walker(['codex', 'opencode', 'claude'][(i + (side > 0)) % 3]) : person(somebody(i * 4 + (side > 0 ? 9 : 2)), { full: true })}</li>`; }).join('');

export const html = `<div class="en en-wh" data-way="0"><div class="en-stage" style="--h:424"><div class="en-world"><i class="en-wh__f" aria-hidden="true"></i><ol class="en-wh__o" aria-hidden="true">${more(-1)}${more(1)}</ol><i class="en-wh__p" aria-hidden="true"><b>Project</b>Northstar Checkout</i>
  <ol class="en-wh__q">${QUEUE.map((q, i) => `<li style="left:${x(i)}px" data-said>${body(q, i)}<b>${q.job}</b><p class="en-bub"><span>${q.heard}</span><span>${q.knows}</span></p></li>`).join('')}</ol></div></div>
  ${keys('How the news travels', ['Passed on', 'In one project'])}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-wh'), world = el.querySelector('.en-world'), folk = [...el.querySelectorAll('.en-wh__q li')], buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span'); let way = 0, since = 0, now = 0, held = false, wide = 0;
  const show = (w) => { way = w; since = now; el.dataset.way = String(w); press(buttons, w); tell(told, SAYS[w]); };
  const scene = timeline({ el, frame(t) {
    now = t; wide ||= el.offsetWidth; const u = t - since;
    if (!STILL && !held && u > (way ? 7.5 : 8.5)) show(1 - way);
    // Passed on, one hears it after the other. In a project they all have it at once.
    const gap = way ? 0.16 : 1.05, last = STILL ? 4 : Math.min(4, Math.floor((t - since - 0.35) / gap));
    folk.forEach((li, i) => { li.toggleAttribute('data-said', i <= last); const a = STILL || i !== last || way ? 0 : Math.sin(Math.min(1, (t - since - 0.35 - i * gap) / 0.4) * Math.PI); li.style.transform = `rotate(${(a * 4).toFixed(1)}deg)`; });
    const at = way ? Math.min(2, Math.max(-2, (u - 1.2) / 1.2 - 2)) : Math.max(0, last) - 2; world.style.setProperty('--cam', wide < 820 ? `${-at * STEP}px` : '0px');
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; show(i); scene.redraw(); }; });
  addEventListener('resize', () => { wide = 0; });
}
