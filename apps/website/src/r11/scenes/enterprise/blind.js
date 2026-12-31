// The blind in front of your window at work, and the cord is on your side. Outside, in the window cleaner's cradle, whoever runs the Team would like
// to know what the agents are used for. You open it as far as you like, and one thing never shows: what you wrote.
import * as A from '../../engines/aui.js';
import { STILL, lerp, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, say, tell } from './parts.js';

const HOW = ['Nothing', 'Totals', 'Projects', 'Projects and titles'], OPEN = [0, 0.34, 0.66, 0.94], SLATS = 15, START = 1;
/** What the person outside reads, line by line; the first `n` are open at each step. */
const SEES = [['activity', 'This week', '$41 · 6.2M tokens', 1], ['folder', 'Checkout', 'northstar/shop-web · $29', 2], ['folder', 'Docs', 'northstar/handbook · $12', 2], ['stack', '“Tax rounding in the cart”', '$6', 3]];
const SAYS = [
  '<b>This is how everybody starts.</b> The Team sees that you don’t share, and no numbers.',
  '<b>Cost, tokens and which agents,</b> as a total for each finished day. Today shows tomorrow.',
  '<b>And which projects it went to:</b> their names and repositories.',
  '<b>And the titles of your sessions,</b> with what each one used.',
];
const THINKS = ['Hm. A blind.', 'Forty-one dollars. Fine.', 'Checkout! Good.', 'Ah, the taxes.'];
const VIEW = A.sheet('Priya Nair', 'What the Team’s owners see', `${A.group({ rows: SEES.map(([g, title, sub, n]) => A.row({ g, title, sub, attrs: `data-n="${n}"` })) })}${A.group({ rows: [A.row({ g: 'lock', title: 'Prompts, messages, code', sub: 'Never shown, whatever you choose' })] })}`);

export const html = `<div class="en en-bl" data-n="${START}"><div class="en-stage" style="--h:506"><div class="en-world">
    <div class="en-bl__win" aria-hidden="true"><i class="en-bl__sky"></i><div class="en-bl__cr"><i></i>${person({ hair: 'short', tint: 5, skin: 0, cloth: '#46506b', extra: 'glasses' })}<b></b></div><p class="en-bub">${THINKS[START]}</p><div class="en-bl__sl">${'<i></i>'.repeat(SLATS)}</div><u></u></div>
    <i class="en-bl__cord" aria-hidden="true"></i><i class="en-bl__desk" aria-hidden="true"></i><i class="en-bl__p" aria-hidden="true">${person('priya')}</i><i class="en-bl__lap" aria-hidden="true"></i></div>
    <div class="en-bl__v">${VIEW}</div></div>
  ${keys('What Priya shares with her Team', HOW, START)}${say(SAYS[START], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-bl'), slats = [...el.querySelectorAll('.en-bl__sl i')], boss = el.querySelector('.en-bl__cr'), thinks = el.querySelector('.en-bub'), cord = el.querySelector('.en-bl__cord'), rows = [...el.querySelectorAll('.en-bl__v [data-n]')], buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span');
  let n = START, open = OPEN[START], since = 0, held = false;
  const pick = (i, t) => { n = i; since = t; el.dataset.n = i; press(buttons, i); rows.forEach((r) => { const on = +r.dataset.n <= i; r.toggleAttribute('data-shut', !on); r.setAttribute('aria-hidden', String(!on)); }); tell(told, SAYS[i]); thinks.textContent = THINKS[i]; };
  const scene = timeline({ el, frame(t, dt) {
    if (!STILL && !held && t - since > (since ? 3.3 : 0.9)) pick([1, 2, 3, 0][n], t); open = STILL ? OPEN[n] : lerp(open, OPEN[n], 1 - Math.exp(-dt * 6));
    slats.forEach((s) => { s.style.transform = `scaleY(${(1 - open * 0.88).toFixed(3)})`; }); cord.style.transform = `translateY(${(open * 70).toFixed(1)}px)`;
    boss.style.transform = STILL ? '' : `translate(${(Math.sin(t * 0.9) * 26).toFixed(1)}px, ${(Math.sin(t * 1.4) * 5).toFixed(1)}px) rotate(${(Math.sin(t * 0.9 + 0.6) * 1.6).toFixed(2)}deg)`; thinks.style.transform = STILL ? '' : `translateX(${(Math.sin(t * 0.9) * 26).toFixed(1)}px)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i, scene.t); scene.redraw(); }; }); pick(START, 0); scene.redraw();
}
