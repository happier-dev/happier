// The app as it is while you build: the conversation on the left, the running page on the right. Press anything on the page, say one word
// about it, and the page changes under your hand. Then Claude presses it too, to see that it still works.
import { reserveHTML } from '../../engines/reserve.js';
import { head, icon } from '../../engines/aui.js';
import { mark } from '../markup.js';
import { STILL, clamp, set, timeline } from '../scene.js';
import { ICON, agentPointer, browser, shop, yourPointer } from './parts.js';

/** What can be pressed, what you can say about it, and what the page becomes: a word on the page's own element. */
const PARTS = {
  bread: { name: 'Picture', file: 'Loaf.tsx', say: [['Bigger', 'big'], ['Two of them', 'two'], ['Make it dance', 'dance']] },
  order: { name: 'Button', file: 'OrderButton.tsx', say: [['Rounder', 'round'], ['Make it red', 'red'], ['Say “Yes, please”', 'please']] },
  head: { name: 'Headline', file: 'Hero.tsx', say: [['Louder', 'loud'], ['In French', 'french'], ['More like a letter', 'letter']] },
  card: { name: 'Card', file: 'ProductCard.tsx', say: [['Put it last', 'last'], ['Half price today', 'half'], ['Sold out', 'sold']] },
  ground: { name: 'Page', file: 'theme.css', say: [['Evening', 'night'], ['Strawberry', 'pink'], ['Let it snow', 'snow']] },
};
const TEXT = { head: { loud: 'FRESH AT SEVEN!', french: 'Frais à sept heures.', '': 'Fresh at seven.' }, order: { please: 'Yes, please', '': 'Order for tomorrow' } };
const TOUR = [['bread', 0], ['order', 1], ['head', 1], ['ground', 0], ['card', 1], ['bread', 2]];
const FIRST = ['bread', 0], EVERY = 5;

const chip = (id) => `<i>${ICON.point}</i>${PARTS[id].name}`;
const done = (id) => (id === 'order' ? 'Done. I pressed it, and it still works.' : 'Done. I looked at it on the page.');
const rail = `<div class="dz__rail" aria-hidden="true"><i class="dz__logo"><svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 3h5v5h6V3h5a1 1 0 0 1 1 1v14a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V4a1 1 0 0 1 1-1z" fill="currentColor"/><path d="M7.5 13.5c1 2.4 2.6 3.6 4.5 3.6s3.5-1.2 4.5-3.6" fill="none" stroke="var(--dz-back)" stroke-width="1.7" stroke-linecap="round"/></svg></i>${['chat', 'search', 'bell', 'folder', 'clock'].map((g, i) => `<span${i ? '' : ' data-on'}>${icon(g, 18)}</span>`).join('')}</div>`;

export const html = `<div class="dz aui" data-tour>${rail}<div class="dz__talk">
    ${head({ mark: 'm:claude', title: 'Bakery website', sub: 'web · MacBook Pro' })}
    <p class="dz__old"><span>Make a page for our bakery.</span></p><p class="dz__first">It runs on <code>localhost:5173</code>. I opened it here beside us.</p>
    <div class="dz__feed"><p class="dz__you"><span class="dz__chip">${chip(FIRST[0])}</span><span class="dz__w">${PARTS[FIRST[0]].say[FIRST[1]][0]}</span></p>
      <p class="dz__tool">${icon('pencil', 14)}<b>Edited</b><span>${PARTS[FIRST[0]].file}</span></p><p class="dz__say ed-reserve"><span>${done(FIRST[0])}</span>${reserveHTML(['bread', 'order'].map(done))}</p></div>
    <div class="dz__comp"><p class="dz__in"><span class="dz__chip" hidden></span><span class="dz__ask">Press anything on the page</span></p>
      <div class="dz__say3" role="group" aria-label="Say what should change">${PARTS[FIRST[0]].say.map(([w], i) => `<button type="button" aria-pressed="${!i}">${w}</button>`).join('')}</div>
      <p class="dz__chips" aria-hidden="true"><span>${mark('claude')}Opus 5.5</span><i>${icon('arrowUp', 15)}</i></p></div>
  </div>${browser({ tab: 'Rye &amp; Co.', host: 'localhost:5173', body: shop({ press: true }) })}${yourPointer}${agentPointer}</div>`;

export function mount(host) {
  const el = host.querySelector('.dz'), page = el.querySelector('.sh'), parts = [...el.querySelectorAll('[data-el]')], keys = [...el.querySelectorAll('.dz__say3 button')], you = el.querySelector('.yz'), agent = el.querySelector('.az');
  const feed = el.querySelector('.dz__feed'), ask = el.querySelector('.dz__ask'), chips = [feed.querySelector('.dz__chip'), el.querySelector('.dz__in .dz__chip')], said = feed.querySelector('.dz__w'), file = feed.querySelector('.dz__tool span'), says = feed.querySelector('.dz__say span');
  let picked = null, job = null, touring = !STILL, step = 0, since = EVERY - 0.05;
  /** Puts a pointer on an element; the way there is a CSS transition. */
  const goTo = (pointer, node, fx = 0.6, fy = 0.62) => { const a = el.getBoundingClientRect(), b = node.getBoundingClientRect(); pointer.style.translate = `${Math.round(b.left - a.left + b.width * fx)}px ${Math.round(b.top - a.top + b.height * fy)}px`; pointer.dataset.on = ''; };
  const at = (id) => parts.find((p) => p.dataset.el === id);
  function pick(id) {
    picked = id; parts.forEach((p) => p.toggleAttribute('data-picked', p.dataset.el === id)); chips[1].hidden = false; chips[1].innerHTML = chip(id); set(ask, 'What should change?');
    keys.forEach((k, i) => { set(k, PARTS[id].say[i][0]); k.setAttribute('aria-pressed', String(page.dataset[id] === PARTS[id].say[i][1])); });
  }
  function change(id, i) {
    const word = PARTS[id].say[i][1], on = page.dataset[id] === word ? '' : word; page.dataset[id] = on;
    if (TEXT[id]) set(id === 'head' ? at(id).firstElementChild : at(id), TEXT[id][on] ?? TEXT[id]['']);
    keys.forEach((k, n) => k.setAttribute('aria-pressed', String(!!on && n === i)));
  }
  function send(id, i) {
    chips[0].innerHTML = chip(id); set(said, PARTS[id].say[i][0]); set(file, PARTS[id].file); set(says, done(id)); chips[1].hidden = true; set(ask, 'Press anything on the page');
    parts.forEach((p) => p.removeAttribute('data-picked')); keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === i)));
    if (STILL) { change(id, i); feed.dataset.s = '3'; return; } feed.dataset.s = '0'; job = { id, i, t: 0, s: 0 };
  }
  /** Sent, then edited, then looked at by the agent, then its answer. */
  function work(dt) {
    job.t += dt; const s = job.t > 1.6 ? 3 : job.t > 0.9 ? 2 : job.t > 0.25 ? 1 : 0; if (s === job.s) return; job.s = s; feed.dataset.s = s;
    if (s === 1) change(job.id, job.i);
    if (s === 2) goTo(agent, job.id === 'ground' ? at('head') : at(job.id), 0.72, 0.6);
    if (s === 3) { agent.dataset.press = ''; setTimeout(() => { delete agent.dataset.press; }, 420); job = null; }
  }
  const take = () => { if (!touring) return; touring = false; delete el.dataset.tour; delete you.dataset.on; };
  // A press beside everything means the page itself.
  page.onclick = (e) => { take(); pick(e.target.closest('[data-el]')?.dataset.el || 'ground'); };
  keys.forEach((k, i) => { k.onclick = () => { take(); send(picked || step0(), i); }; });
  const step0 = () => { picked = picked || FIRST[0]; return picked; };
  let u0 = -1;
  if (STILL) { page.dataset.bread = 'big'; feed.dataset.s = '3'; picked = 'bread'; }
  timeline({ el, frame(t, dt) {
    if (job) work(dt); if (!touring || STILL) return; since += dt;
    if (since > EVERY) { since = 0; if (step === TOUR.length) { step = 0; for (const id of Object.keys(PARTS)) { page.dataset[id] = ''; if (TEXT[id]) set(id === 'head' ? at(id).firstElementChild : at(id), TEXT[id]['']); } } goTo(you, at(TOUR[step][0]), TOUR[step][0] === 'ground' ? 0.52 : 0.4, TOUR[step][0] === 'ground' ? 0.5 : 0.6); u0 = 0; }
    const [id, i] = TOUR[clamp(step, 0, TOUR.length - 1)];
    if (u0 === 0 && since > 0.4) { u0 = 1; pick(id); }
    if (u0 === 1 && since > 0.65) { u0 = 2; goTo(you, keys[i], 0.6, 0.6); }
    if (u0 === 2 && since > 1.15) { u0 = 3; send(id, i); step += 1; }
  } });
}
