// One conversation that becomes two. The ground splits at the message you press: on the left everything stays as it was, on the
// right the same message comes back, you write it differently, and another page grows out of it.
import { icon } from '../../engines/aui.js';
import { mark } from '../markup.js';
import { STILL, clamp, set, timeline, typed } from '../scene.js';

/** What you said, what the agent did, and the same message written differently with what came of that. */
const TURNS = [
  { you: 'Let people order a cake.', agent: 'The page is up, with your four cakes.', other: 'Let people call us for a cake.', then: 'One big button that calls the shop.' },
  { you: 'Ask which day they want it.', agent: 'Days added. Mondays you’re closed.', other: 'Just ask for a name and a day.', then: 'Two fields. It fits on a small phone.' },
  { you: 'Make it feel like our shop.', agent: 'Warm colours, and the cake on top.', other: 'Make it feel like a magazine.', then: 'Big type, one cake a page.' },
];
const SETTLED = 1, EVERY = 8;
const CAKE = '<svg viewBox="0 0 120 92" aria-hidden="true"><path class="k1" d="M10 44h100v34q0 8-8 8H18q-8 0-8-8z"/><path class="k2" d="M10 58h100v9H10z"/><path class="k3" d="M10 44q0-14 14-14h72q14 0 14 14v6q-6 9-12 0t-13 0-13 0-13 0-13 0-13 0-12 0-11 0z"/><g class="k4"><circle cx="38" cy="25" r="6.5"/><circle cx="60" cy="22" r="6.5"/><circle cx="82" cy="25" r="6.5"/></g></svg>';
/** The four pages: the one you had, and the one each fork leads to. */
const PAGES = [
  `<b>A cake for Saturday?</b>${CAKE}<p class="fk__dy"><i>Thu</i><i>Fri</i><i data-on>Sat</i><i>Sun</i></p><p class="fk__bt">Order</p>`,
  `<b>Cake? Give us a ring.</b>${CAKE}<p class="fk__bt fk__bt--big">Call the bakery</p>`,
  '<b>Your cake</b><p class="fk__fd">Name</p><p class="fk__fd">Day</p><p class="fk__bt">Order</p>',
  `<b>No. 7<br>The Berry</b>${CAKE}<p>Baked at five. Gone by noon.</p>`,
];
const page = (n, on = true) => `<div class="fk__pg" data-n="${n}"${on ? ' data-on' : ''}><p class="fk__br">Rye &amp; Co.</p>${PAGES[n]}</div>`;

export const html = `<div class="fk" style="--at:${SETTLED}"><div class="fk__g" aria-hidden="true"><i></i><i></i></div>
  <ol class="fk__o">${TURNS.map((t, i) => `<li style="--i:${i}"${i >= SETTLED ? ' data-off' : ''}><button type="button" aria-pressed="${i === SETTLED}" aria-label="Fork from: ${t.you}">${t.you}<span>${icon('branch', 16)}</span></button><p>${mark('claude')}${t.agent}</p></li>`).join('')}</ol>
  <div class="fk__n" aria-live="polite"><p class="fk__you">${TURNS[SETTLED].other}</p><p class="fk__re">${mark('claude')}<span>${TURNS[SETTLED].then}</span></p></div>
  <div class="fk__r" data-w="a"><div aria-hidden="true">${page(0)}</div><p><b>Cake orders</b><span>Exactly as it was</span></p></div>
  <div class="fk__r" data-w="b"><div aria-hidden="true">${TURNS.map((_, i) => page(i + 1, i === SETTLED)).join('')}</div><p><b>Cake orders (fork 1)</b><span data-from>Forked at message ${SETTLED + 1}</span></p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.fk'), turns = [...el.querySelectorAll('.fk__o li')], keys = [...el.querySelectorAll('.fk__o button')], said = el.querySelector('.fk__you'), reply = el.querySelector('.fk__re'), then = reply.querySelector('span'), pages = [...el.querySelectorAll('[data-w="b"] .fk__pg')], from = el.querySelector('[data-from]'); let at = SETTLED, since = -9, next = EVERY - 2;
  const go = (i, t) => {
    at = i; since = t; next = t + EVERY; el.style.setProperty('--at', i); set(from, `Forked at message ${i + 1}`);
    turns.forEach((n, k) => { n.toggleAttribute('data-off', k >= i); keys[k].setAttribute('aria-pressed', String(k === i)); }); if (STILL) show(9);
  };
  /** Your own message first, as it was; then it is taken back and written again, the agent answers, and the page appears. */
  const show = (k) => {
    const { you, other, then: answer } = TURNS[at]; let same = 0; while (you[same] === other[same]) same++;
    const back = clamp((k - 1.3) / 0.6), on = clamp((k - 2) / 1.2), done = k > 3.6;
    if (k < 1.9) typed(said, you, 1 - back * (1 - same / you.length)); else typed(said, other, (same + (other.length - same) * on) / other.length);
    el.toggleAttribute('data-writing', !done && k > 1.2); reply.toggleAttribute('data-on', done); if (done) set(then, answer); pages.forEach((p, n) => p.toggleAttribute('data-on', k > 4 && n === at));
  };
  const scene = timeline({ el, frame(t) { if (STILL) return show(9); if (t > next) go((at + 1) % 3, t); show(t - since); } });
  keys.forEach((key, i) => { key.onclick = () => { go(i, scene.t); next = scene.t + 20; scene.redraw(); }; });
}
